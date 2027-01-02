require('dotenv').config();
const http = require('http');
const cron = require('node-cron');
const logger = require('./utils/logger');
const config = require('./utils/config');
const db = require('./db/database');
const ListingMonitor = require('./collectors/listingMonitor');
const TechnicalScanner = require('./collectors/technicalScanner');
const { STOCK_TOKENS } = require('./collectors/technicalScanner');
const OnchainTracker = require('./collectors/onchainTracker');
const OnchainScanner = require('./collectors/onchainScanner');
const FlowScanner = require('./collectors/flowScanner');
const LiquidationScanner = require('./collectors/liquidationScanner');
const MarketIntel = require('./collectors/marketIntel');
const SocialScanner = require('./collectors/socialScanner');
const SignalEngine = require('./engine/signalEngine');
const SignalTracker = require('./engine/signalTracker');
const TradeExecutor = require('./engine/tradeExecutor');
const UserPaperEngine = require('./engine/userPaperEngine');
const SwingScanner = require('./collectors/swingScanner');
const { trackSignalOutcomes } = require('./collectors/signalOutcomeTracker');
const { PUMP_RULES, channelLevels, measureTop, measureRun7d, entryVerdict, followUpCheck } = require('./collectors/pumpSignalCheck');
const TelegramBot = require('./bot/telegramBot');
const { PumpAutoTrader } = require('./engine/pumpAutoTrader');
const { crowdReading, bybitRetailNow } = require('./collectors/coinFlow');
const { PumpRunnerPaper } = require('./engine/pumpRunnerPaper');
const { PumpSwitchPaper, measureRun7dClosed } = require('./engine/pumpSwitchPaper');
const { PumpDayOffPaper } = require('./engine/pumpDayOffPaper');
const { PumpChannelTracker } = require('./engine/pumpChannelTracker');
const { measureSpotShare, measureKoreaShare, measureBuyerSigns, measureAltMarket } = require('./collectors/spotShare');
const { generateSetupChart } = require('./utils/chartGenerator');

let dbReady = false;
let exchangeRef = null;

// Alert cooldown — skip duplicate symbol+direction within 30 min
const alertCooldowns = new Map();
const ALERT_COOLDOWN_MS = 30 * 60 * 1000;

// Spot signal tracker — first long alert per coin after midnight UTC reset
// Uses DB check instead of in-memory map to survive restarts/deploys
async function isSpotEligible(symbol, direction) {
  const now = new Date();
  const utcHour = now.getUTCHours();
  if (direction !== 'long') return false;
  if (utcHour < 6 || utcHour >= 17) return false;
  const { rows } = await db.query(
    `SELECT 1 FROM spot_signals WHERE symbol = $1 AND created_at >= (NOW() AT TIME ZONE 'UTC')::date LIMIT 1`,
    [symbol]
  );
  return rows.length === 0;
}
function shouldLogAlert(type, symbol, direction) {
  const key = `${type}:${symbol}:${direction}`;
  const last = alertCooldowns.get(key);
  if (last && Date.now() - last < ALERT_COOLDOWN_MS) return false;
  alertCooldowns.set(key, Date.now());
  return true;
}

// Same coin under two exchange tickers (BEAMX / BEAM, 1000PEPE / PEPE): one name starts with the other once a
// 1000… multiplier prefix is removed, and the prices (per 1 coin) are within 3%
function sameCoin(symA, priceA, symB, priceB) {
  if (symA === symB) return true;
  const split = (s, p) => { const m = /^(1000+)(.+)$/.exec(s); return m ? [m[2], p / +m[1]] : [s, p]; };
  const [a, pa] = split(symA, priceA), [b, pb] = split(symB, priceB);
  if (a.length < 3 || b.length < 3 || !(a.startsWith(b) || b.startsWith(a))) return false;
  return pa > 0 && pb > 0 && Math.abs(pa / pb - 1) <= 0.03;
}

async function main() {
  logger.info('=== CryptoSignal Bot Starting ===');

  // Start health check + dashboard server
  const dashboardHtml = require('./dashboard');
  const simApi = require('./web/simApi');
  const tradeApi = require('./web/tradeApi');
  // ReplayDesk: public landing page, accounts (paper only) and the admin sign-in in front of /dashboard (src/web/site).
  // Loaded defensively: if it fails, the bot and the old key-gated dashboard run exactly as before.
  let site = null;
  try { site = require('./web/site'); site.init(); } catch (e) { logger.error(`[web] site not loaded: ${e.message}`); site = null; }
  const { SmcAlerts } = require('./collectors/smcAlerts');
  let aplusWatch = null;   // the desk's A+ Watchlist alerts (src/collectors/aplusWatch.js), set once the bot is up
  let botAlerts = null;    // the desk's Bot coins price alerts (src/collectors/botCoinAlerts.js), set once the bot is up
  let deskAuto = null;     // the desk's auto-trade (src/engine/deskAuto.js), set once the bot is up
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const key = (url.searchParams.get('key') || '').trim();
    let authed = key && key === (process.env.DASHBOARD_KEY || '').trim();

    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'ok', dbReady, uptime: process.uptime() }));
    }

    // site routes (/, /signin, /dashboard gate, /auth/*, /assets/*, …); false = not a site route, or accounts offline
    if (site && await site.handle(req, res, url, { dashboardHtml, newsEvents: simApi.newsEvents })) return;
    // a signed-in admin (admin account or dashboard-key session) may use /api/* without ?key= (cross-site POSTs refused)
    if (!authed && site && url.pathname.startsWith('/api/')) authed = await site.isAdminRequest(req);


    if (url.pathname === '/' || url.pathname === '/dashboard' || url.pathname === '/dashboard/classic') {
      logger.info(`[DASHBOARD] Page loaded from ${req.headers['user-agent'] ? (req.headers['user-agent'].includes('Mobile') ? 'MOBILE' : 'DESKTOP') : 'unknown'}`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
      return res.end(dashboardHtml);
    }

    if (url.pathname.startsWith('/api/') && !authed) {
      const dk = process.env.DASHBOARD_KEY;
      logger.warn(`[AUTH FAIL] path=${url.pathname} keyProvided=${!!key} keyLen=${key.length} envSet=${!!dk} envLen=${dk ? dk.length : 0} match=${key === dk} trimMatch=${(key||'').trim() === (dk||'').trim()}`);
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Invalid dashboard key' }));
    }

    if (url.pathname === '/api/signals' && authed) {
      logger.info(`[AUTH OK] /api/signals request authenticated`);

      try {
        const hours = parseInt(url.searchParams.get('hours')) || 24;
        const minScore = parseInt(url.searchParams.get('minScore')) || 30;
        const result = await db.query(`
          WITH raw_alerts AS (
            SELECT symbol, data->>'direction' as direction,
              (data->>'score')::int as score,
              (data->>'price')::numeric as price,
              data->>'fundingBias' as funding_bias,
              data->'exchangeFlow'->>'bias' as flow_bias,
              (data->>'oiChange4h')::numeric as oi_4h,
              (data->>'oiChange1h')::numeric as oi_1h,
              (data->>'priceChange')::numeric as price_change,
              (data->>'fundingRate')::numeric as funding_rate,
              data->'lsData' as ls_data,
              (data->>'tp1')::numeric as tp1,
              (data->>'tp2')::numeric as tp2,
              (data->>'tp3')::numeric as tp3,
              (data->>'stopLoss')::numeric as stop_loss,
              (data->>'atr')::numeric as atr,
              (data->>'confidence')::int as confidence,
              data->>'exchange' as exchange,
              data->>'pair' as pair,
              alert_type,
              created_at,
              LAG(created_at) OVER (PARTITION BY symbol ORDER BY created_at) as prev_at,
              LAG((data->>'price')::numeric) OVER (PARTITION BY symbol ORDER BY created_at) as prev_price
            FROM alert_log
            WHERE alert_type = 'ONCHAIN'
              AND (data->>'score')::int >= $1
              AND created_at >= NOW() - INTERVAL '1 hour' * $2
          ),
          sessioned AS (
            SELECT *,
              SUM(CASE WHEN prev_at IS NULL
                OR EXTRACT(EPOCH FROM (created_at - prev_at)) > 14400
                OR (prev_price > 0 AND ABS((price - prev_price) / prev_price) > 0.10)
                THEN 1 ELSE 0 END)
              OVER (PARTITION BY symbol ORDER BY created_at) as sess
            FROM raw_alerts
          ),
          first_alert AS (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY symbol, sess ORDER BY created_at ASC) as rn
            FROM sessioned
          ),
          best_score AS (
            SELECT DISTINCT ON (symbol, sess)
              symbol, sess,
              score as max_score,
              price as best_price,
              created_at as best_at
            FROM sessioned
            ORDER BY symbol, sess, score DESC, created_at ASC
          ),
          latest_alert AS (
            SELECT DISTINCT ON (symbol, sess)
              symbol, sess,
              score as latest_score
            FROM sessioned
            ORDER BY symbol, sess, created_at DESC
          )
          SELECT f.*, COALESCE(b.max_score, f.score) as best_score,
            b.best_price, b.best_at,
            COALESCE(l.latest_score, f.score) as current_score
          FROM first_alert f
          LEFT JOIN best_score b ON f.symbol = b.symbol AND f.sess = b.sess
          LEFT JOIN latest_alert l ON f.symbol = l.symbol AND f.sess = l.sess
          WHERE f.rn = 1
          ORDER BY COALESCE(b.max_score, f.score) DESC
        `, [minScore, hours]);
        const flowResult = await db.query(`
          WITH ranked AS (
            SELECT symbol, data->>'direction' as direction,
              0 as score,
              (data->>'price')::numeric as price,
              NULL as funding_bias, NULL as flow_bias,
              NULL as oi_4h, NULL as oi_1h,
              NULL as price_change, NULL as funding_rate,
              NULL as ls_data,
              alert_type,
              message,
              created_at,
              ROW_NUMBER() OVER (PARTITION BY symbol, data->>'direction', alert_type ORDER BY created_at DESC) as rn
            FROM alert_log
            WHERE alert_type IN ('FLOW','SUPPLY_MOVE')
              AND data->>'direction' IS NOT NULL
              AND created_at >= NOW() - INTERVAL '1 hour' * $1
          )
          SELECT * FROM ranked WHERE rn = 1 ORDER BY created_at DESC
        `, [hours]);
        const allSignals = result.rows;
        if (allSignals.length && listingMonitor?.exchanges) {
          const byExchange = {};
          for (const s of allSignals) {
            const ex = s.exchange || 'bybit';
            const pair = s.pair || s.symbol + '/USDT:USDT';
            if (!byExchange[ex]) byExchange[ex] = [];
            byExchange[ex].push({ sig: s, pair });
          }
          for (const [exName, items] of Object.entries(byExchange)) {
            const ex = listingMonitor.exchanges[exName];
            if (!ex) continue;
            try {
              const pairs = [...new Set(items.map(i => i.pair))];
              const tickers = await ex.fetchTickers(pairs);
              for (const item of items) {
                const t = tickers[item.pair];
                if (t && t.last) {
                  const entry = parseFloat(item.sig.price);
                  const ratio = t.last / entry;
                  if (ratio < 10 && ratio > 0.1) item.sig.current_price = t.last;
                }
              }
            } catch (_) {}
          }
          // Fetch 4H OHLCV candles for peak/trough watermark (TP hit detection)
          const candleCache = {};
          const candleWindow = Math.min(hours, 168);
          const since48h = Date.now() - candleWindow * 60 * 60 * 1000;
          for (const [exName, items] of Object.entries(byExchange)) {
            const ex = listingMonitor.exchanges[exName];
            if (!ex) continue;
            const uniquePairs = [...new Set(items.map(i => i.pair))];
            try {
              await Promise.all(uniquePairs.map(pair =>
                ex.fetchOHLCV(pair, '4h', since48h, Math.ceil(candleWindow / 4))
                  .then(c => { if (c?.length) candleCache[pair] = c; })
                  .catch(() => {})
              ));
            } catch (_) {}
          }
          for (const s of allSignals) {
            const pair = s.pair || s.symbol + '/USDT:USDT';
            const candles = candleCache[pair];
            if (!candles) continue;
            const sigTime = new Date(s.created_at).getTime();
            const relevant = candles.filter(c => c[0] >= sigTime);
            if (relevant.length) {
              s.peak_price = Math.max(...relevant.map(c => c[2]));
              s.trough_price = Math.min(...relevant.map(c => c[3]));
            }
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ signals: allSignals, flow_alerts: flowResult.rows, ts: Date.now() }));
      } catch (e) {
        res.writeHead(500);
        return res.end(JSON.stringify({ error: e.message }));
      }
    }

    if (url.pathname === '/api/patterns' && authed) {
      try {
        const result = await db.query(`
          WITH scored AS (
            SELECT symbol, data->>'direction' as dir,
              (data->>'score')::int as score,
              (data->>'price')::numeric as price,
              data->>'fundingBias' as funding,
              data->'exchangeFlow'->>'bias' as flow_bias,
              (data->>'oiChange4h')::numeric as oi_4h,
              created_at
            FROM alert_log WHERE alert_type = 'ONCHAIN' AND (data->>'score')::int >= 60
          ),
          with_out AS (
            SELECT a.*,
              (SELECT (d.data->>'price')::numeric FROM alert_log d
               WHERE d.symbol = a.symbol AND d.alert_type = 'ONCHAIN'
               AND d.created_at BETWEEN a.created_at + INTERVAL '3 hours' AND a.created_at + INTERVAL '12 hours'
               ORDER BY d.created_at LIMIT 1) as later_price
            FROM scored a
          )
          SELECT dir as direction,
            COUNT(*) as total,
            COUNT(*) FILTER (WHERE later_price IS NOT NULL AND
              ((dir='long' AND later_price > price) OR (dir='short' AND later_price < price))) as correct,
            COUNT(*) FILTER (WHERE later_price IS NOT NULL) as with_data,
            COUNT(*) FILTER (WHERE funding = dir AND later_price IS NOT NULL AND
              ((dir='long' AND later_price > price) OR (dir='short' AND later_price < price))) as fund_aligned_correct,
            COUNT(*) FILTER (WHERE funding = dir AND later_price IS NOT NULL) as fund_aligned_total,
            COUNT(*) FILTER (WHERE score >= 80 AND later_price IS NOT NULL AND
              ((dir='long' AND later_price > price) OR (dir='short' AND later_price < price))) as high_score_correct,
            COUNT(*) FILTER (WHERE score >= 80 AND later_price IS NOT NULL) as high_score_total
          FROM with_out GROUP BY dir
        `);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ patterns: result.rows, ts: Date.now() }));
      } catch (e) {
        res.writeHead(500);
        return res.end(JSON.stringify({ error: e.message }));
      }
    }

    if (url.pathname === '/api/trades' && authed) {
      try {
        const page = Math.max(1, parseInt(url.searchParams.get('page')) || 1);
        const limit = Math.min(100, Math.max(10, parseInt(url.searchParams.get('limit')) || 25));
        const period = url.searchParams.get('period') || 'all';
        const source = url.searchParams.get('source') || 'all';
        const offset = (page - 1) * limit;
        let dateFilter = '';
        if (period === 'today') dateFilter = "AND closed_at >= CURRENT_DATE";
        else if (period === 'week') dateFilter = "AND closed_at >= CURRENT_DATE - INTERVAL '7 days'";
        else if (period === 'month') dateFilter = "AND closed_at >= CURRENT_DATE - INTERVAL '30 days'";
        const validSources = ['onchain', 'demandzone', 'main', 'swing'];
        const sourceFilter = validSources.includes(source) ? `AND source = '${source}'` : '';
        const result = await db.query(`
          SELECT symbol, direction, entry_price, exit_price, position_size, source,
            ROUND(pnl_pct::numeric, 2) as pnl_pct, ROUND((pnl_usd + COALESCE(realized_pnl, 0))::numeric, 2) as pnl_usd,   -- + TP partial closes (as the stats)
            ROUND(COALESCE(realized_pnl, 0)::numeric, 2) as realized_pnl,
            leverage, close_reason, mode, hit_tp1, hit_tp2, hit_tp3,
            (onchain_context->>'score')::int as score,
            onchain_context->>'fundingBias' as funding,
            onchain_context->'exchangeFlow'->>'bias' as flow_bias,
            (onchain_context->>'oiChange4h')::numeric as oi_4h,
            (onchain_context->>'priceChange')::numeric as price_change,
            created_at, closed_at
          FROM trades WHERE status = 'closed' ${sourceFilter} ${dateFilter}
          ORDER BY closed_at DESC LIMIT $1 OFFSET $2
        `, [limit, offset]);
        const countRes = await db.query(
          `SELECT COUNT(*) as total FROM trades WHERE status = 'closed' ${sourceFilter} ${dateFilter}`
        );
        const open = await db.query(`
          SELECT symbol, direction, entry_price, leverage, position_size, mode, source,
            (onchain_context->>'score')::int as score,
            onchain_context->>'fundingBias' as funding,
            tp1, tp2, tp3, stop_loss, peak_price, created_at
          FROM trades WHERE status = 'open' ${sourceFilter}
        `);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          closed: result.rows, open: open.rows,
          total: parseInt(countRes.rows[0].total),
          page, limit, ts: Date.now()
        }));
      } catch (e) {
        res.writeHead(500);
        return res.end(JSON.stringify({ error: e.message }));
      }
    }

    if (url.pathname === '/api/trade-stats' && authed) {
      try {
        const source = url.searchParams.get('source') || 'all';
        const validSources = ['onchain', 'demandzone', 'main', 'swing'];
        const srcFilter = validSources.includes(source) ? `AND source = '${source}'` : '';
        const stats = await db.query(`
          SELECT
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE) as today_count,
            COALESCE(SUM(pnl_usd) FILTER (WHERE closed_at >= CURRENT_DATE), 0) as today_pnl,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE AND pnl_usd > 0) as today_wins,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE AND pnl_usd <= 0) as today_losses,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '7 days') as week_count,
            COALESCE(SUM(pnl_usd) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '7 days'), 0) as week_pnl,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '7 days' AND pnl_usd > 0) as week_wins,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '7 days' AND pnl_usd <= 0) as week_losses,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '30 days') as month_count,
            COALESCE(SUM(pnl_usd) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '30 days'), 0) as month_pnl,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '30 days' AND pnl_usd > 0) as month_wins,
            COUNT(*) FILTER (WHERE closed_at >= CURRENT_DATE - INTERVAL '30 days' AND pnl_usd <= 0) as month_losses,
            COUNT(*) as all_count,
            COALESCE(SUM(pnl_usd), 0) as all_pnl,
            COUNT(*) FILTER (WHERE pnl_usd > 0) as all_wins,
            COUNT(*) FILTER (WHERE pnl_usd <= 0) as all_losses,
            COALESCE(MAX(pnl_usd), 0) as best_trade,
            COALESCE(MIN(pnl_usd), 0) as worst_trade,
            COALESCE(AVG(pnl_usd) FILTER (WHERE pnl_usd > 0), 0) as avg_win,
            COALESCE(AVG(pnl_usd) FILTER (WHERE pnl_usd <= 0), 0) as avg_loss,
            COALESCE(AVG(EXTRACT(EPOCH FROM (closed_at - created_at)) / 60), 0) as avg_hold_min
          FROM trades WHERE status = 'closed' ${srcFilter}
        `);
        const byReason = await db.query(`
          SELECT close_reason, COUNT(*) as cnt,
            COALESCE(SUM(pnl_usd), 0) as pnl
          FROM trades WHERE status = 'closed' ${srcFilter}
          GROUP BY close_reason ORDER BY cnt DESC
        `);
        const byDirection = await db.query(`
          SELECT direction, COUNT(*) as cnt,
            COUNT(*) FILTER (WHERE pnl_usd > 0) as wins,
            COALESCE(SUM(pnl_usd), 0) as pnl
          FROM trades WHERE status = 'closed' ${srcFilter}
          GROUP BY direction
        `);
        const dailyPnl = await db.query(`
          SELECT DATE(closed_at) as day,
            COUNT(*) as trades,
            COALESCE(SUM(pnl_usd), 0) as pnl,
            COUNT(*) FILTER (WHERE pnl_usd > 0) as wins
          FROM trades WHERE status = 'closed' ${srcFilter}
            AND closed_at >= CURRENT_DATE - INTERVAL '30 days'
          GROUP BY DATE(closed_at) ORDER BY day DESC
        `);
        const topSymbols = await db.query(`
          SELECT symbol, COUNT(*) as cnt,
            COUNT(*) FILTER (WHERE pnl_usd > 0) as wins,
            ROUND(COALESCE(SUM(pnl_usd), 0)::numeric, 2) as pnl
          FROM trades WHERE status = 'closed' ${srcFilter}
          GROUP BY symbol ORDER BY pnl DESC LIMIT 10
        `);
        const worstSymbols = await db.query(`
          SELECT symbol, COUNT(*) as cnt,
            COUNT(*) FILTER (WHERE pnl_usd > 0) as wins,
            ROUND(COALESCE(SUM(pnl_usd), 0)::numeric, 2) as pnl
          FROM trades WHERE status = 'closed' ${srcFilter}
          GROUP BY symbol ORDER BY pnl ASC LIMIT 10
        `);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          summary: stats.rows[0],
          byReason: byReason.rows,
          byDirection: byDirection.rows,
          dailyPnl: dailyPnl.rows,
          topSymbols: topSymbols.rows,
          worstSymbols: worstSymbols.rows,
          ts: Date.now()
        }));
      } catch (e) {
        res.writeHead(500);
        return res.end(JSON.stringify({ error: e.message }));
      }
    }

    if (url.pathname === '/api/history' && authed) {
      try {
        const symbol = url.searchParams.get('symbol');
        if (!symbol) { res.writeHead(400); return res.end('{"error":"symbol required"}'); }
        const result = await db.query(`
          SELECT alert_type, data->>'direction' as direction,
            (data->>'score')::int as score,
            (data->>'price')::numeric as price,
            data->>'fundingBias' as funding_bias,
            data->'exchangeFlow'->>'bias' as flow_bias,
            (data->>'oiChange4h')::numeric as oi_4h,
            (data->>'priceChange')::numeric as price_change,
            (data->>'fundingRate')::numeric as funding_rate,
            created_at
          FROM alert_log WHERE symbol = $1 AND alert_type = 'ONCHAIN'
          ORDER BY created_at DESC LIMIT 100
        `, [symbol]);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ history: result.rows, ts: Date.now() }));
      } catch (e) {
        res.writeHead(500);
        return res.end(JSON.stringify({ error: e.message }));
      }
    }

    // Trade Simulator tab: read-only candles, pump signals and our live trades (src/web/simApi.js)
    if (url.pathname.startsWith('/api/sim/') && authed) {
      return simApi.handle(url, res);
    }

    // Simulator "Real · via Telegram": fills in the owner's /long · /short panel in Telegram (never places an order
    // itself) and a read-only list of open live positions (src/web/tradeApi.js)
    if (url.pathname.startsWith('/api/trade/') && authed) {
      return tradeApi.handle(req, url, res);
    }

    // ReplayDesk "Watch my Watchlist": settings and new A+ alerts for the open desk
    if (url.pathname.startsWith('/api/aplus/') && authed) {
      if (aplusWatch) return aplusWatch.handle(req, url, res);
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Starting up, try again in a minute' }));
    }

    // ReplayDesk Watchlist → 🤖 Bot coins → 🔔: price alerts on the pump bot's coins, also by Telegram with the desk closed
    if (url.pathname === '/api/botalerts' && authed) {
      if (botAlerts) return botAlerts.handle(req, url, res);
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Starting up, try again in a minute' }));
    }

    // ReplayDesk Real → Auto trade: the charts it trades, its limits and what it did (admin only)
    if (url.pathname === '/api/autotrade' && authed) {
      if (deskAuto) return deskAuto.handle(req, url, res);
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Starting up, try again in a minute' }));
    }

    if (url.pathname === '/api/chart' && authed) {
      try {
        let symbol = url.searchParams.get('symbol');
        const tf = url.searchParams.get('tf') || '15m';
        const since = url.searchParams.get('since');
        const exchParam = url.searchParams.get('exchange');
        if (!symbol) { res.writeHead(400); return res.end('{"error":"symbol required"}'); }
        if (!listingMonitor?.exchanges) { res.writeHead(503); return res.end('{"error":"exchange not ready"}'); }
        const validTf = ['5m','15m','1h','4h'];
        if (!validTf.includes(tf)) { res.writeHead(400); return res.end('{"error":"tf must be 5m/15m/1h/4h"}'); }
        if (!symbol.includes('/')) symbol = symbol + '/USDT:USDT';
        const allExchanges = listingMonitor.exchanges;
        let exchange = exchParam && allExchanges[exchParam] ? allExchanges[exchParam] : null;
        if (!exchange) {
          for (const ex of Object.values(allExchanges)) {
            if (ex.markets && ex.markets[symbol]) { exchange = ex; break; }
          }
        }
        if (!exchange) {
          for (const ex of Object.values(allExchanges)) {
            try { await ex.loadMarkets(false); } catch (_) {}
            if (ex.markets && ex.markets[symbol]) { exchange = ex; break; }
          }
        }
        if (!exchange) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'not_listed', symbol }));
        }
        const sinceMs = since ? parseInt(since) : Date.now() - (tf === '4h' ? 30*24*60*60*1000 : tf === '1h' ? 7*24*60*60*1000 : 2*24*60*60*1000);
        const candles = await exchange.fetchOHLCV(symbol, tf, sinceMs, 200);
        const data = candles.map(c => ({ time: Math.floor(c[0]/1000), open: c[1], high: c[2], low: c[3], close: c[4], volume: c[5] }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ candles: data, symbol, tf, exchange: exchange.id }));
      } catch (e) {
        res.writeHead(500);
        return res.end(JSON.stringify({ error: e.message }));
      }
    }

    res.writeHead(200);
    res.end('CryptoSignal Bot Running');
  });
  server.listen(process.env.PORT || 3000, () => {
    logger.info(`Health check server on port ${process.env.PORT || 3000}`);
  });

  // Init database (non-fatal — bot works without it, just no persistence)
  try {
    await db.init();
    dbReady = true;
  } catch (err) {
    logger.warn(`Database unavailable — running without persistence: ${err.message}`);
  }

  // Init collectors
  const listingMonitor = new ListingMonitor();
  await listingMonitor.init();
  exchangeRef = listingMonitor.exchanges?.bybit || listingMonitor.exchanges?.binance || Object.values(listingMonitor.exchanges || {})[0];

  const technicalScanner = new TechnicalScanner(listingMonitor.exchanges);
  const onchainTracker = new OnchainTracker();
  const onchainScanner = new OnchainScanner(listingMonitor.exchanges, onchainTracker);
  const flowScanner = new FlowScanner(listingMonitor.exchanges, onchainTracker);
  const liquidationScanner = new LiquidationScanner(listingMonitor.exchanges);
  technicalScanner.onchainScanner = onchainScanner;
  onchainScanner.liquidationScanner = liquidationScanner;
  flowScanner.liquidationScanner = liquidationScanner;
  const marketIntel = new MarketIntel(listingMonitor.exchanges);
  const socialScanner = new SocialScanner();
  const signalEngine = new SignalEngine();
  const signalTracker = new SignalTracker(listingMonitor.exchanges, signalEngine);

  // Init trade executor (paper mode by default)
  const tradeExecutor = new TradeExecutor(listingMonitor.exchanges, {
    mode: process.env.TRADE_MODE || 'paper',
    maxPositionSize: parseFloat(process.env.TRADE_SIZE) || 50,
    maxDailyLoss: parseFloat(process.env.MAX_DAILY_LOSS) || 200,
    maxLossPerTrade: parseFloat(process.env.MAX_LOSS_PER_TRADE) || 0,
    maxConcurrentPositions: parseInt(process.env.MAX_POSITIONS) || 5,
    defaultLeverage: parseInt(process.env.DEFAULT_LEVERAGE) || 5,
    minConfidence: parseInt(process.env.MIN_CONFIDENCE) || 4,
    riskPct: parseFloat(process.env.RISK_PCT) || 0,
    paperBalance: parseFloat(process.env.PAPER_BALANCE) || 1000,
    dynamicLeverage: process.env.DYNAMIC_LEVERAGE !== 'false',
    dcaEnabled: process.env.DCA_ENABLED === 'true',
  });

  // Init onchain trade executor — separate settings, independent from main engine
  const onchainTradeExecutor = new TradeExecutor(listingMonitor.exchanges, {
    settingsKey: 'onchain',
    mode: 'paper',
    maxPositionSize: 20,
    maxDailyLoss: 30,
    maxLossPerTrade: 6,
    maxConcurrentPositions: 3,
    defaultLeverage: 20,
    minConfidence: 4,
    paperBalance: 500,
    dynamicLeverage: false,
    dcaEnabled: false,
    signalFilter: new Set(['ONCHAIN_SETUP']),
    profitProtectPct: 3.0,
    profitProtectLevPnl: 25,
    trailGivebackPct: 0.50,
    tp1ClosePct: 0.50,
    tp2ClosePct: 1.0,
    tradingHours: [[0, 4], [5, 16], [19, 24]],
    entryMode: 'hybrid',
    hybridThreshold: 30,
  });

  // Init swing trade executor — daily timeframe, wide stops, long hold
  const swingTradeExecutor = new TradeExecutor(listingMonitor.exchanges, {
    settingsKey: 'swing',
    mode: 'live',
    maxPositionSize: 10,
    maxDailyLoss: 50,
    maxLossPerTrade: 15,
    maxConcurrentPositions: 3,
    defaultLeverage: 20,
    minConfidence: 3,
    paperBalance: 500,
    dynamicLeverage: false,
    dcaEnabled: false,
    signalFilter: new Set(['SWING_SETUP']),
    maxTradeAge: 14 * 24 * 60 * 60 * 1000,
    timeExitMinutes: 0,
    profitProtectPct: 15,
    profitProtectLevPnl: 50,
    trailAtrMultPre: 3,
    trailAtrMultPost: 5,
  });

  // Init demand zone executor — paper-trades ALL demand zone signals for performance tracking
  const dzTradeExecutor = new TradeExecutor(listingMonitor.exchanges, {
    settingsKey: 'demandzone',
    mode: 'paper',
    maxPositionSize: 20,
    maxDailyLoss: 100,
    maxLossPerTrade: 10,
    maxConcurrentPositions: 10,
    defaultLeverage: 5,
    minConfidence: 3,
    paperBalance: 1000,
    dynamicLeverage: false,
    dcaEnabled: false,
    confidenceScaling: false,
    signalFilter: new Set(['DEMAND_ZONE_SETUP']),
  });

  // Init swing scanner
  const swingScanner = new SwingScanner(listingMonitor.exchanges, flowScanner, onchainScanner);

  // Load persisted settings and today's PnL from DB
  if (dbReady) {
    await tradeExecutor.loadConfig();
    await tradeExecutor.recalcDailyPnL();
    await onchainTradeExecutor.loadConfig();
    await onchainTradeExecutor.recalcDailyPnL();
    await swingTradeExecutor.loadConfig();
    await swingTradeExecutor.recalcDailyPnL();
    await dzTradeExecutor.loadConfig();
    await dzTradeExecutor.recalcDailyPnL();
  }

  // Init Telegram bot
  const bot = new TelegramBot({ technicalScanner, socialScanner, onchainTracker, onchainScanner, flowScanner, marketIntel, tradeExecutor, onchainTradeExecutor, swingTradeExecutor, swingScanner, dzTradeExecutor });

  // Auto-trades pump signals on ✅ ENTER (off by default; configured from /autopump)
  // Paper-only longs on no-spot pump runners: own table, public candles only, never real orders
  const pumpRunnerPaper = new PumpRunnerPaper({
    exchanges: listingMonitor.exchanges,
    tell: (html) => pumpAutoTrader.tell(html),
  });
  // Paper lab: the same runner long bought the moment the signal goes out (compared with the ✅ ENTER test above)
  const pumpRunnerSignal = new PumpRunnerPaper({
    exchanges: listingMonitor.exchanges,
    tell: (html) => pumpAutoTrader.tell(html),
    lab: 'signal',
  });
  // Paper lab: 7-day-run switch on no-spot coins (long 12–50% / short 50–100% / skip), at the signal
  const pumpSwitchPaper = new PumpSwitchPaper({
    exchanges: listingMonitor.exchanges,
    tell: (html) => pumpAutoTrader.tell(html),
  });
  // Paper lab: real trades a 📅 day off skipped (pump shorts at ENTER, switch trades at the signal)
  const pumpDayOffPaper = new PumpDayOffPaper({
    exchanges: listingMonitor.exchanges,
    tell: (html) => pumpAutoTrader.tell(html),
  });
  const pumpAutoTrader = new PumpAutoTrader({
    executor: onchainTradeExecutor,
    notify: (chatId, html) => bot.bot.telegram.sendMessage(chatId, html, { parse_mode: 'HTML' }),
    adminIds: config.telegram.adminIds,
    runner: pumpRunnerPaper,
    signalLab: pumpRunnerSignal,
    switchLab: pumpSwitchPaper,
    dayOffLab: pumpDayOffPaper,
  });
  await pumpAutoTrader.load().catch(e => logger.error(`Pump auto-trade config load failed: ${e.message}`));
  pumpAutoTrader.restoreSweeps().catch(e => logger.error(`Restoring sweep waits failed: ${e.message}`));
  bot.pumpAutoTrader = pumpAutoTrader;
  // 🗽 Paper lab: pump coins shorted at the New York close under a 15m order block that held. Real trades only through
  // pumpAutoTrader.enterNyClose, while /autopump → 🗽 → real trades is on. Loaded
  // defensively: a failure here never stops the bot.
  let nyCloseLab = null;
  try {
    const { NyCloseLab } = require('./engine/nyCloseLab');
    nyCloseLab = new NyCloseLab({
      exchanges: listingMonitor.exchanges,
      tell: (html) => pumpAutoTrader.tell(html),
      enabled: () => pumpAutoTrader.config.nyCloseLab !== false,
      onOpened: (o) => pumpAutoTrader.enterNyClose(o),
      realOn: () => pumpAutoTrader.config.nyCloseLive === true,
    });
    pumpAutoTrader.nyCloseLab = nyCloseLab;   // for the /autopump screens only
  } catch (e) { logger.error(`[NY-CLOSE LAB] not loaded: ${e.message}`); }
  tradeApi.attach(bot);
  // /smcalerts: the Simulator's zone / 3/4 / A+ alerts in the owner's DM, checked every minute (off until turned on)
  const smcAlerts = new SmcAlerts({
    send: (html) => bot.bot.telegram.sendMessage(Number(pumpAutoTrader.config?.ownerId) || config.telegram.adminIds[0], html, { parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  await smcAlerts.load();
  bot.smcAlerts = smcAlerts;
  smcAlerts.start();
  // A+ on the desk's Watchlist, in the owner's DM with the desk closed. Loaded defensively: a failure here never stops the bot.
  try {
    const { AplusWatch } = require('./collectors/aplusWatch');
    const watch = new AplusWatch({
      send: (html) => bot.bot.telegram.sendMessage(Number(pumpAutoTrader.config?.ownerId) || config.telegram.adminIds[0], html, { parse_mode: 'HTML', disable_web_page_preview: true }),
    });
    aplusWatch = watch;
    watch.load().catch(e => logger.warn(`[A+ WATCH] settings load failed: ${e.message}`)).finally(() => watch.start());
  } catch (e) { logger.error(`[A+ WATCH] not loaded: ${e.message}`); }
  // Price alerts on the bot's coins (skipped ones by hand or by the auto rule), in the owner's DM. Never trades.
  try {
    const { BotCoinAlerts } = require('./collectors/botCoinAlerts');
    const ba = new BotCoinAlerts({
      send: (html) => bot.bot.telegram.sendMessage(Number(pumpAutoTrader.config?.ownerId) || config.telegram.adminIds[0], html, { parse_mode: 'HTML', disable_web_page_preview: true }),
    });
    botAlerts = ba;
    ba.load().catch(e => logger.warn(`[BOT ALERTS] settings load failed: ${e.message}`)).finally(() => ba.start());
  } catch (e) { logger.error(`[BOT ALERTS] not loaded: ${e.message}`); }
  // The desk's auto-trade: A+ / RD on the charts switched on, placed through the bot's own order path (bot.webTrade, the
  // Real ticket's code), paper unless a chart is set to live. Loaded defensively: a failure here never stops the bot.
  try {
    const { DeskAuto } = require('./engine/deskAuto');
    const da = new DeskAuto({
      send: (html) => bot.bot.telegram.sendMessage(Number(pumpAutoTrader.config?.ownerId) || config.telegram.adminIds[0], html, { parse_mode: 'HTML', disable_web_page_preview: true }),
      trade: () => bot.webTrade,
    });
    deskAuto = da;
    da.load().catch(e => logger.warn(`[AUTO DESK] settings load failed: ${e.message}`)).finally(() => da.start());
  } catch (e) { logger.error(`[AUTO DESK] not loaded: ${e.message}`); }
  const autoTradeEnter = (info) => pumpAutoTrader.onEnter(info).catch(e => logger.error(`Pump auto-trade error: ${e.message}`));
  // What the auto-trader did with a pump signal → pump_signals.auto_state, shown on the desk (Watchlist → Bot coins, the
  // chart's Signal tag). kind 'exhaust' | 'switch'; r = the trader's own result ({ opened } | { skipped } | { waiting } |
  // { error }, undefined when it threw). Not awaited: the trade path never waits on this write.
  const saveAuto = (signalId, kind, via, r) => {
    if (signalId == null) return;
    const st = {
      kind, via, at: Date.now(),
      result: r?.opened ? 'opened' : r?.waiting ? 'waiting' : r?.skipped ? 'skipped' : 'error',
      reason: r?.skipped ? String(r.skipped) : r?.waiting ? String(r.waiting) : r?.opened ? null : String(r?.error || 'auto-trade error'),
      tradeId: r?.opened?.id ?? null, dayOffLab: r?.dayOffLab ? true : null,
    };
    db.savePumpAuto(signalId, st).catch(e => logger.warn(`Saving the auto-trade result of signal ${signalId} failed: ${e.message}`));
  };
  // Channel trade updates: TP / stop / back-to-entry / 48h replies under every posted entry (exhaust short ✅ ENTER
  // replies, and switch longs / shorts when their 📣 channel posts are on), from the levels the channel showed
  const pumpChannelTracker = new PumpChannelTracker({
    exchanges: listingMonitor.exchanges,
    reply: (replyToId, html) => bot.sendPumpReply(replyToId, html),
  });
  // Not awaited by the callers: the real trade right after must not wait on this DB write
  const trackChannelEntry = (signalId, t) => pumpChannelTracker.start(signalId, t).catch(e => logger.warn(`Channel tracker ${t.symbol} start failed: ${e.message}`));
  pumpChannelTracker.restore().catch(e => logger.error(`Restoring channel trackers failed: ${e.message}`));

  // Every pump signal is watched every 5 min for up to 2h (one that met the rules at once as a 're-check'); the bot replies under the
  // original channel message only when something changes. Watch state lives on the pump_signals row
  // (watch_state), so a redeploy or crash resumes the watch instead of silently dropping it.
  const pumpWatches = new Map();
  const switchSkipped = new Set(); // `${symbol}:${UTC day}` of no-spot pumps outside the switch zones (not posted)
  let pumpWatchRunning = false;
  const watchState = (w, status, outcome = null) => ({
    status, outcome, exchangeId: w.exchangeId, msgId: w.msgId, posted: w.posted !== false, verdict: w.verdict, side: w.side || 'short', signalPrice: w.signalPrice,
    high: w.high, pumpBase: w.pumpBase, startedAt: w.startedAt, newHighSent: w.newHighSent, run7d: w.run7d ?? null,
    enterSpot: w.enterSpot ?? null, enterKorea: w.enterKorea ?? null, enterBuyers: w.enterBuyers ?? null,
  });
  const saveWatch = (w, status = 'watching', outcome) => (w.signalId
    ? db.savePumpWatch(w.signalId, watchState(w, status, outcome)).catch(e => logger.warn(`Saving pump watch ${w.symbol} failed: ${e.message}`))
    : Promise.resolve());
  // Marked done before replying: a crash mid-send loses one reply rather than repeating it after restart.
  // Returns the reply's channel message id (null when not posted)
  async function finishWatch(key, w, outcome, reply) {
    pumpWatches.delete(key);
    await saveWatch(w, 'done', outcome);
    return w.posted !== false ? bot.sendPumpFollowUp(w.msgId, reply) : null;
  }
  async function processPumpWatches() {
    if (pumpWatchRunning || !pumpWatches.size) return;
    pumpWatchRunning = true;
    try {
      for (const [key, w] of pumpWatches) {
        const ageMin = (Date.now() - w.startedAt) / 60000;
        const long = w.side === 'long';
        const base = { symbol: w.symbol, signalPrice: w.signalPrice, ageMin, run7d: w.run7d ?? null, side: long ? 'long' : 'short' };
        try {
          if (ageMin > PUMP_RULES.followUpMaxMin) {
            await finishWatch(key, w, 'expired', { ...base, kind: 'expired' });
            continue;
          }
          if (w.verdict === 'recheck' && ageMin < PUMP_RULES.recheckMinMin) continue;
          const r = await followUpCheck(w.ex, w);
          if (r.kind === 'enter' || r.kind === 'missed') {
            // Spot share at the ENTER moment: shown on the reply and checked by the auto-trader.
            // Korean share and buyer signs too, info only: recorded (buyer signs in the owner DM), never checked.
            if (r.kind === 'enter') {
              [r.spot, r.korea, r.buyers] = await Promise.all([
                measureSpotShare(w.symbol).catch(() => null),
                measureKoreaShare(w.symbol).catch(() => null),
                measureBuyerSigns(w.symbol, w.startedAt).catch(() => null),
              ]);
              w.enterSpot = r.spot ? { pct: r.spot.pct, hasSpot: r.spot.hasSpot } : null;
              w.enterKorea = r.korea ? { pct: r.korea.pct, listed: r.korea.listed, krUsd: r.korea.krUsd, perpUsd: r.korea.perpUsd } : null;
              w.enterBuyers = r.buyers;
              if (long) r.levels = pumpAutoTrader.runnerLevels(r.price);
            }
            const replyId = await finishWatch(key, w, r.kind, { ...base, ...r });
            // The ✅ ENTER reply told subscribers to enter at its levels → follow them and reply under it
            if (r.kind === 'enter' && replyId && r.levels) {
              trackChannelEntry(w.signalId, {
                symbol: w.symbol, exchangeId: w.exchangeId, side: long ? 'long' : 'short', entry: r.price,
                tps: r.levels.tps, stopLoss: r.levels.stopLoss, replyTo: replyId,
              });
            }
            // Long watches are only old runner-long signals from before the switch (no new ones are created):
            // the reply still goes out, but the retired runner long opens nothing
            if (r.kind === 'enter' && !long) {
              const ar = await autoTradeEnter({ signalId: w.signalId, symbol: w.symbol, exchangeId: w.exchangeId, price: r.price, run7d: w.run7d ?? null, via: 'follow-up', spot: r.spot, korea: r.korea, buyers: r.buyers });
              saveAuto(w.signalId, 'exhaust', 'follow-up', ar);
            }
          } else if (r.kind === 'new_high') {
            w.high = r.top.high24;
            const firstNewHigh = !w.newHighSent;
            w.newHighSent = true;
            await saveWatch(w);
            if (firstNewHigh && w.posted !== false) await bot.sendPumpFollowUp(w.msgId, { ...base, ...r });
          }
        } catch (e) {
          logger.warn(`Pump watch ${w.symbol} failed: ${e.message}`);
        }
      }
    } finally {
      pumpWatchRunning = false;
    }
  }
  async function restorePumpWatches() {
    const rows = await db.getActivePumpWatches(PUMP_RULES.followUpMaxMin + 60);
    for (const row of rows) {
      const w = { ...row.watch_state, signalId: row.id, symbol: row.symbol, ex: listingMonitor.exchanges[row.watch_state.exchangeId] };
      if (!w.ex) { await saveWatch(w, 'done', 'no_exchange'); continue; }
      pumpWatches.set(row.id, w);
    }
    if (pumpWatches.size) logger.info(`Restored ${pumpWatches.size} pump watch(es) after restart: ${[...pumpWatches.values()].map(w => w.symbol).join(', ')}`);
  }
  restorePumpWatches()
    .then(() => processPumpWatches())
    .catch(e => logger.error(`Restoring pump watches failed: ${e.message}`));
  cron.schedule(`*/${PUMP_RULES.followUpEveryMin} * * * *`, () => { processPumpWatches().catch(e => logger.error(`Pump watch error: ${e.message}`)); });
  cron.schedule('* * * * *', () => {
    pumpRunnerPaper.check().catch(e => logger.error(`Paper runner check error: ${e.message}`));
    pumpRunnerSignal.check().catch(e => logger.error(`At-signal lab check error: ${e.message}`));
    pumpSwitchPaper.check().catch(e => logger.error(`Switch lab check error: ${e.message}`));
    pumpDayOffPaper.check().catch(e => logger.error(`Day-off lab check error: ${e.message}`));
    nyCloseLab?.tick().catch(e => logger.error(`NY-close lab check error: ${e.message}`));
    pumpAutoTrader.checkBreakeven().catch(e => logger.error(`Stop→entry check error: ${e.message}`));
    pumpAutoTrader.checkNyCloseAge().catch(e => logger.error(`NY-close 48h check error: ${e.message}`));
    pumpAutoTrader.checkSweeps().catch(e => logger.error(`Sweep entry check error: ${e.message}`));
    pumpChannelTracker.check().catch(e => logger.error(`Channel tracker check error: ${e.message}`));
    bot.nearTpCheck?.().catch(e => logger.error(`Near-TP alert check error: ${e.message}`));
  });

  // Per-user virtual paper accounts (pass bot for user notifications)
  const userPaperEngine = new UserPaperEngine(listingMonitor.exchanges, bot.bot);
  bot.userPaperEngine = userPaperEngine;

  // Wire trade executor notifications to Telegram
  tradeExecutor.onTradeUpdate(async (msg) => {
    await bot.sendRaw(msg);
  });

  // Wire onchain trade executor notifications
  onchainTradeExecutor.onTradeUpdate(async (msg) => {
    await bot.sendRaw(`🔗 <b>[ONCHAIN]</b> ${msg}`);
  });

  // Wire swing trade executor notifications
  // Paper-mode swing messages (entry queued, pullback entry, opens, TPs, closes) can be muted from /alerts like [DZ]
  swingTradeExecutor.onTradeUpdate(async (msg) => {
    const critical = swingTradeExecutor.mode === 'live' || /CRITICAL|FAILED|UNPROTECTED/.test(msg);
    await bot.sendRaw(`🌊 <b>[SWING]</b> ${msg}`, critical ? null : 'swingTrades');
  });

  // Wire demand zone executor notifications. Paper-mode DZ messages (entry queued, zone sweep skips, opens, closes)
  // can be muted from /alerts; live-mode DZ and safety messages always come through.
  dzTradeExecutor.onTradeUpdate(async (msg) => {
    const critical = dzTradeExecutor.mode === 'live' || /CRITICAL|FAILED|UNPROTECTED/.test(msg);
    await bot.sendRaw(`🎯 <b>[DZ]</b> ${msg}`, critical ? null : 'dzTrades');
  });

  // Wire up listing alerts
  listingMonitor.onNewListing(async (listing) => {
    logger.info(`New listing detected: ${listing.symbol} on ${listing.exchange}`);
    await bot.sendListingAlert(listing);

    setTimeout(async () => {
      try {
        // Skip stock-based tokens — gap risk, limited hours
        const sym = listing.symbol.toUpperCase();
        if (sym.includes('STOCK') || STOCK_TOKENS.test(sym)) {
          logger.info(`Skipping stock token listing: ${sym}`);
          return;
        }
        const exchange = listingMonitor.exchanges[listing.exchange];
        if (!exchange) return;
        // Run full technical analysis — don't blindly trade listings
        const scan = await technicalScanner.analyzeSymbol(listing.symbol, listing.exchange);
        if (scan && scan.score >= 70) {
          const signal = await signalEngine.processBreakoutSignal(scan);
          if (signal) {
            signal.catalyst = `New ${listing.type} listing on ${listing.exchange.toUpperCase()} + technical confirmation`;
            await bot.sendSignal(signal);
            await tradeExecutor.executeSignal(signal);
          }
        } else {
          logger.info(`Listing ${listing.symbol}: no technical confirmation (score: ${scan?.score || 0})`);
        }
      } catch (e) {
        logger.error(`Post-listing signal failed: ${e.message}`);
      }
    }, 60000);
  });

  // Wire up whale alerts
  onchainTracker.onWhaleAlert(async (alert) => {
    await bot.sendWhaleAlert(alert);
  });

  // === Scheduled Jobs ===

  const listingInterval = setInterval(async () => {
    try {
      await listingMonitor.check();
    } catch (err) {
      logger.error(`Listing check error: ${err.message}`);
    }
  }, config.signals.listingCheckInterval);

  cron.schedule('*/5 * * * *', async () => {
    logger.info('Running scheduled zone scan...');
    try {
      let signalCount = 0;

      // Funding rate alerts (info only, no trades)
      for (const [id, exchange] of Object.entries(listingMonitor.exchanges)) {
        const fundingOpps = await technicalScanner.findFundingRateExtremes(exchange, id);
        for (const opp of fundingOpps.slice(0, 3)) {
          const fundingSignal = signalEngine.processFundingSignal(opp);
          if (fundingSignal) {
            const fundMsg = `📉 <b>FUNDING ALERT</b>\n\n` +
              `<b>${opp.symbol}</b> on ${opp.exchange}\n` +
              `${opp.reason}\n` +
              `Suggested: ${opp.direction.toUpperCase()}\n\n` +
              `<i>Mean reversion opportunity — DYOR</i>`;
            await bot.sendRaw(fundMsg, 'funding');
            await bot.broadcastToUsers(fundMsg);
          }
        }
      }

      // === Zone accumulation scanner (Flams-style pre-breakout entries) ===
      try {
        const zoneResults = await technicalScanner.scanZoneAccumulation();
        for (const scan of zoneResults.slice(0, 3)) {
          const signal = await signalEngine.processBreakoutSignal(scan);
          if (signal) {
            signal.type = 'ZONE_ENTRY';
            await bot.sendSignal(signal);
            await tradeExecutor.executeSignal(signal);
            await db.logAlert('SIGNAL', signal.symbol, signal, `ZONE ${signal.direction} ${signal.symbol}`).catch(() => {});
            signalCount++;
          }
        }
      } catch (err) {
        logger.error(`Zone scan error: ${err.message}`);
      }

      const rejSummary = [technicalScanner.rejectSummary(), signalEngine.rejectSummary?.() || '']
        .filter(Boolean).join(' || ');
      logger.info(`Zone scan complete: ${signalCount} signals sent${signalCount === 0 ? ` [rejections: ${rejSummary || 'none recorded'}]` : ''}`);
    } catch (err) {
      logger.error(`Scheduled scan error: ${err.message}`);
    }
  });

  // Track signal TP/SL hits every 2 minutes
  cron.schedule('*/2 * * * *', async () => {
    try {
      const updates = await signalTracker.checkAllSignals();
      for (const update of updates) {
        const msg = signalTracker.formatUpdate(update);
        if (msg) {
          await bot.sendRaw(msg, 'signalTrack');
          await bot.broadcastToUsers(msg);
        }
      }
      if (updates.length) logger.info(`Tracker: ${updates.length} signal updates`);
    } catch (err) {
      logger.error(`Signal outcome tracker error: ${err.message}`);
    }
  });

  // Evaluate per-user virtual paper trades every minute
  cron.schedule('* * * * *', async () => {
    try {
      await userPaperEngine.checkAllTrades();
    } catch (err) {
      logger.error(`User paper engine error: ${err.message}`);
    }
    try {
      await bot.checkPendingLimitOrders();
    } catch (err) {
      logger.error(`Limit order check error: ${err.message}`);
    }
  });

  // Manual limit orders resting on the exchange: check every 15 s so a fill gets its stop and TPs quickly
  setInterval(() => {
    bot.checkRealLimitOrders?.().catch(err => logger.error(`Real limit check error: ${err.message}`));
  }, 15000);

  // Stop entries that fired have no stop until the bot sees the fill: look at those every 5 s (no calls when there are none)
  setInterval(() => {
    bot.checkRealLimitOrders?.({ stopsOnly: true }).catch(err => logger.error(`Stop entry check error: ${err.message}`));
  }, 5000);

  cron.schedule('*/15 * * * *', async () => {
    try {
      const tokens = await socialScanner.scanTrending();
      const notable = tokens.filter(t => t.sources.length > 1 || t.score > 80);
      if (notable.length > 0) {
        const msg = socialScanner.formatTrending(notable.slice(0, 10));
        await bot.sendRaw(msg, 'trending');
      }
    } catch (err) {
      logger.error(`Social scan error: ${err.message}`);
    }
  });

  // DEX mover scan every 10 minutes — catch pre-CEX pumps
  cron.schedule('*/10 * * * *', async () => {
    try {
      const movers = await marketIntel.getDexTopMovers();
      // Save all DEX movers to DB
      for (const token of movers.slice(0, 10)) {
        await db.saveDexAlert(token).catch(() => {});
      }
      const hot = movers.filter(m => m.priceChange1h > 50 && m.volume24h > 500000);
      for (const token of hot.slice(0, 3)) {
        await bot.sendRaw(marketIntel.formatDexAlert(token), 'dex');
        await db.logAlert('DEX_PUMP', token.symbol, token, `${token.symbol} +${token.priceChange1h.toFixed(0)}% 1h on ${token.chain}`).catch(() => {});
      }
    } catch (err) {
      logger.error(`DEX scan error: ${err.message}`);
    }
  });


  // === Fast OI Spike Detector — every 2 min, lightweight ===
  cron.schedule('*/2 * * * *', async () => {
    try {
      const spikes = await onchainScanner.quickOIScan();
      for (const spike of spikes.slice(0, 3)) {
        const dir = spike.direction.toLowerCase();
        if (!shouldLogAlert('OI_SPIKE', spike.symbol, dir)) continue;
        const msg = onchainScanner.formatOISpike(spike);
        await bot.sendRaw(msg, 'oiSpike');
        await db.logAlert('OI_SPIKE', spike.symbol, {
          price: spike.price, direction: spike.direction.toLowerCase(),
          oiChange1h: spike.oiChange1h, priceChange: spike.priceChange,
          exchange: spike.exchange, pair: spike.pair, volume: spike.volume,
        }, `OI_SPIKE ${spike.direction} ${spike.symbol} +${spike.oiChange1h.toFixed(0)}%`).catch(() => {});
      }
    } catch (err) {
      logger.error(`OI spike scan error: ${err.message}`);
    }
  });

  // === Onchain Scanner — OI + Funding rate analysis every 5 min ===
  cron.schedule('*/5 * * * *', async () => {
    try {
      const results = await onchainScanner.scan();
      const hotTokens = results.filter(r => r.score >= 40);
      if (hotTokens.length > 0) {
        for (const token of hotTokens) {
          try {
            token._tradeSetup = await onchainScanner.buildTradeSetup(token, listingMonitor.exchanges, 'ONCHAIN_SETUP', { volatilityFilter: onchainTradeExecutor.volatilityFilter, max4hRange: onchainTradeExecutor.max4hRange, minTopLS: onchainTradeExecutor.minTopLS, exhaustionFilter: onchainTradeExecutor.exhaustionFilter, minOiLong: onchainTradeExecutor.minOiLong, minExhScore: onchainTradeExecutor.minExhScore, minExhRsi: onchainTradeExecutor.minExhRsi, maxNearHigh: onchainTradeExecutor.maxNearHigh, minLongRsi: onchainTradeExecutor.minLongRsi, maxLongRsi: onchainTradeExecutor.maxLongRsi, maxLongNearHigh: onchainTradeExecutor.maxLongNearHigh, maxLongPriceChange: onchainTradeExecutor.maxLongPriceChange, crowdedFlip: onchainTradeExecutor.crowdedFlip });
          } catch (e) {
            token._setupError = e.message;
          }
        }
        // Attach prior alert tracking data for inline PnL display
        try {
          const priorAlerts = await db.getActiveAlerts(['ONCHAIN', 'FLOW', 'OI_SPIKE', 'SUPPLY_MOVE'], 48);
          const priorBySymbol = {};
          for (const a of priorAlerts) priorBySymbol[a.symbol] = a;
          for (const token of hotTokens) {
            const prior = priorBySymbol[token.symbol];
            if (prior && prior.data?.price) {
              const priorDir = prior.data.direction || 'long';
              const currentDir = token._tradeSetup?.direction || (token.fundingBias === 'bullish' || token.priceChange > 0 ? 'long' : 'short');
              if (priorDir !== currentDir) {
                // Direction flipped — record final PnL on the old alert before starting fresh
                const oldEntry = parseFloat(prior.data.first_alert_price || prior.data.price);
                const oldRaw = ((token.price - oldEntry) / oldEntry) * 100;
                const flipPnl = priorDir === 'short' ? -oldRaw : oldRaw;
                db.updateAlertPerformance(prior.id, {
                  direction_flipped: true,
                  flip_to: currentDir,
                  flip_price: token.price,
                  flip_pnl: parseFloat(flipPnl.toFixed(2)),
                  flip_at: new Date().toISOString(),
                  invalidated: true,
                }).catch(() => {});
                token._alertTracking = {
                  firstAlertedAt: new Date().toISOString(),
                  entryPrice: token.price,
                  direction: currentDir,
                  pnl: 0,
                  bestPnl: 0,
                  worstPnl: 0,
                  alertCount: 0,
                  flippedFrom: priorDir,
                  flipPnl: parseFloat(flipPnl.toFixed(2)),
                };
                continue;
              }
              const entryPrice = parseFloat(prior.data.first_alert_price || prior.data.price);
              const firstAlertedAt = prior.data.first_alert_at || prior.created_at;
              const rawPnl = ((token.price - entryPrice) / entryPrice) * 100;
              token._alertTracking = {
                firstAlertedAt,
                entryPrice,
                direction: priorDir,
                pnl: priorDir === 'short' ? -rawPnl : rawPnl,
                bestPnl: parseFloat(prior.data.best_pnl) || 0,
                worstPnl: parseFloat(prior.data.worst_pnl) || 0,
                alertCount: parseInt(prior.data.alert_count) || 1,
                tp1Hit: prior.data.tp1_hit || false,
                tp2Hit: prior.data.tp2_hit || false,
              };
            }
          }
        } catch (e) { logger.debug(`Alert tracking lookup failed: ${e.message}`); }

        const qualityTokens = hotTokens.filter(t => {
          const passes = onchainScanner.passesQualityGate(t, { minShortScore: onchainTradeExecutor.minShortScore || 45, minExhShortScore: onchainTradeExecutor.minExhShortScore ?? 40 });
          if (!passes && t._tradeSetup) {
            db.logSkip(t.symbol, { direction: t._tradeSetup.direction || (t.priceChange > 0 ? 'long' : 'short'), score: t.score, price: t.price, blockReason: 'Quality gate rejected', blockStage: 'pre_filter', source: 'onchain', onchainData: { oiChange1h: t.oiChange1h, oiChange4h: t.oiChange4h, fundingRate: t.fundingRate, fundingBias: t.fundingBias, priceChange: t.priceChange, volume: t.volume, signals: t.signals, exchange: t.exchange } }).catch(() => {});
          }
          return passes;
        });
        const msg = onchainScanner.formatAlerts(qualityTokens, 5);
        if (msg) {
          await bot.sendRaw(msg, 'onchain');
          await bot.broadcastToUsers(msg);
        }

        for (const token of qualityTokens) {
          const dir = (token.fundingBias === 'bullish' || token.priceChange > 0) ? 'long' : 'short';
          if (!shouldLogAlert('ONCHAIN', token.symbol, dir)) continue;
          const setup = token._tradeSetup;
          const priorCount = token._alertTracking?.alertCount || 0;
          await db.logAlert('ONCHAIN', token.symbol, {
            score: token.score, price: token.price, direction: setup?.direction || dir,
            exchange: token.exchange, pair: token.pair,
            oiChange1h: token.oiChange1h, oiChange4h: token.oiChange4h,
            fundingRate: token.fundingRate, fundingBias: token.fundingBias,
            priceChange: token.priceChange, volume: token.volume,
            signals: token.signals,
            lsData: token.lsData || null,
            exchangeFlow: token.exchangeFlow || null,
            setupData: token.setupData ? {
              liquidations: token.setupData.liquidations || null,
              orderBook: token.setupData.orderBook || null,
            } : null,
            alert_count: priorCount + 1,
            first_alert_price: token._alertTracking?.entryPrice || token.price,
            first_alert_at: token._alertTracking?.firstAlertedAt || new Date().toISOString(),
            tp1: setup?.tp1, tp2: setup?.tp2, tp3: setup?.tp3,
            stopLoss: setup?.stopLoss, atr: setup?.atr,
            confidence: setup?.confidence,
          }, `ONCHAIN ${setup?.direction || dir} ${token.symbol} score=${token.score}`).catch(() => {});
        }

        // Spot signals: first long per coin after midnight UTC, 06-17 UTC, ANY score
        for (const token of results) {
          const setup = token._tradeSetup;
          const dir = setup?.direction || (token.fundingBias === 'bullish' || token.priceChange > 0 ? 'long' : 'short');
          if (await isSpotEligible(token.symbol, dir)) {
            bot.sendSpotSignal(token, setup || { direction: dir }).catch(e => logger.debug(`Spot signal failed: ${e.message}`));
            db.logSpotSignal(token.symbol, {
              direction: dir, score: token.score, price: token.price,
              tp1: setup?.tp1, tp2: setup?.tp2, stopLoss: setup?.stopLoss,
              confluence: {
                oiChange1h: token.oiChange1h, oiChange4h: token.oiChange4h,
                fundingRate: token.fundingRate, fundingBias: token.fundingBias,
                priceChange: token.priceChange, volume: token.volume,
                signals: token.signals, exchange: token.exchange,
                lsData: token.lsData || null,
              },
            }).catch(e => logger.debug(`Spot log failed: ${e.message}`));
          }
        }

        // Pump exhaustion signals: forward to pump channel + record for analysis
        for (const token of results) {
          const setup = token._tradeSetup;
          if (!setup) continue;
          const ctx = setup.onchainContext || {};
          const isExhaustion = (ctx.exhaustion || ctx.crowdedFlip) && setup.direction === 'short';
          if (!isExhaustion) continue;
          try {
            const today = new Date().toISOString().slice(0, 10);
            // One signal per coin per day — also across exchange tickers of the same coin (BEAMX on Binance, BEAM on
            // Bybit, 30 Oct: both posted 6 min apart)
            const { rows } = await db.query(
              `SELECT symbol, price FROM pump_signals WHERE created_at::date = $1::date`,
              [today]
            );
            const twin = rows.find(r => sameCoin(r.symbol, +r.price, token.symbol, +token.price));
            if (twin) {
              if (twin.symbol !== token.symbol) logger.debug(`Pump signal ${token.symbol}: same coin as today's ${twin.symbol} signal — not posted again`);
              continue;
            }
            // No-spot coin already found outside the switch zones today: not posted, so not re-measured every scan
            if (switchSkipped.has(`${token.symbol}:${today}`)) continue;

            const ex = listingMonitor.exchanges[token.exchange];
            let top = null;
            try { if (ex) top = await measureTop(ex, token.symbol); } catch (e) { logger.debug(`${token.symbol}: top measure failed: ${e.message}`); }
            let run7d = null;
            try { if (ex) run7d = await measureRun7d(ex, token.symbol); } catch (e) { logger.debug(`${token.symbol}: 7d run failed: ${e.message}`); }
            const check = {
              oi1h: token.oiChange1h,
              topAgeMin: top?.topAgeMin ?? null,
              high24: top?.high24 ?? null,
              cisdScore: ctx.cisdScore || 0,
              cisdFlags: ctx.cisdFlags || [],
              run7d,
            };
            const [spot, altMarket, korea, crowd, retailBy] = await Promise.all([
              measureSpotShare(token.symbol).catch(() => null),
              measureAltMarket(),
              measureKoreaShare(token.symbol).catch(() => null),
              crowdReading(token.symbol).catch(() => null),   // whales / retail (Binance) — logged for forward tracking
              bybitRetailNow(token.symbol).catch(() => null), // Bybit retail L/S — ⭐ switch-short check + tracking
            ]);
            check.spot = spot;
            check.altMarket = altMarket;
            check.korea = korea;
            // Rules met on the first look → 'recheck': the watch confirms on its next step before the short (PUMP_RULES.recheckMinMin)
            const signalVerdict = entryVerdict(check);
            check.verdict = signalVerdict === 'enter' ? 'recheck' : signalVerdict;
            // No-spot coins → the SWITCH decides at the signal from the 7-day run on closed 1h candles: 12–50% LONG,
            // 50–100% (or 80%) SHORT, anything else is not posted (no edge either way). The channel shows the side the
            // bot trades, and the trade is at the signal (no ✅ ENTER wait, no watch). Spot coins: the short, as before.
            await pumpAutoTrader.load().catch(e => logger.warn(`Auto-trade config reload failed, using memory: ${e.message}`));
            let sw = null;
            if (ex && spot && spot.hasSpot === false) {
              const run7dClosed = await measureRun7dClosed(ex, token.symbol).catch(() => null);
              const side = pumpAutoTrader.switchSide(run7dClosed);
              if (!side) {
                if (run7dClosed != null) {
                  switchSkipped.add(`${token.symbol}:${today}`);
                  db.logPumpUnposted(token.symbol, { exchange: token.exchange, price: token.price, pumpPct: ctx.priceChange || token.priceChange, run7d: run7dClosed, reason: `outside the switch zones (12–50% long, 50–${pumpAutoTrader.switchShortTo()}% short)` })
                    .catch(e => logger.warn(`Logging unposted pump ${token.symbol} failed: ${e.message}`));
                }
                logger.info(`No-spot pump ${token.symbol}: 7d ${run7dClosed == null ? 'unknown' : run7dClosed.toFixed(0) + '%'} (closed candles) outside the switch zones — not posted`);
                continue;
              }
              sw = { side, run7dClosed, shortTo: pumpAutoTrader.switchShortTo() };
            }
            check.side = sw ? sw.side : 'short';
            check.switch = sw;
            const levels = sw ? pumpAutoTrader.switchLevels(token.price, sw.side) : channelLevels(token.price);
            // 📣 channel posts (/autopump): pump shorts, switch longs, switch shorts each on/off. An unposted signal is
            // still logged and traded; an unposted pump short is still watched for its ENTER, with no channel replies.
            const posted = pumpAutoTrader.postsToChannel(check.side, !!sw);
            const msgId = posted ? await bot.sendPumpSignal(token, setup, check, levels) : null;
            if (!posted) logger.info(sw
              ? `Switch signal ${token.symbol} ${check.side.toUpperCase()}: channel posts for switch ${check.side}s are off — not posted`
              : `Pump short signal ${token.symbol}: channel posts for pump shorts are off — not posted (still watched and auto-traded)`);

            // Channel levels are logged so the outcome tracker scores what subscribers were shown
            const signalId = await db.logPumpSignal(token.symbol, {
              direction: check.side, score: token.score,
              exhaustionScore: ctx.exhaustionScore || 0,
              pumpPct: ctx.priceChange || token.priceChange,
              oiChange: ctx.oiChange4h || token.oiChange4h,
              fundingRate: ctx.fundingRate || token.fundingRate,
              fundingBias: ctx.fundingBias || token.fundingBias,
              rsi5m: ctx.rsi5m || null,
              price: token.price,
              tp1: levels.tps[0], tp2: levels.tps[1], stopLoss: levels.stopLoss,
              confluence: {
                oiChange1h: token.oiChange1h, oiChange4h: token.oiChange4h,
                fundingRate: token.fundingRate, fundingBias: token.fundingBias,
                priceChange: token.priceChange, volume: token.volume,
                signals: token.signals, exchange: token.exchange,
                nearHighPct: ctx.nearHighPct, exhaustionScore: ctx.exhaustionScore,
                crowdedFlip: ctx.crowdedFlip, exhaustion: ctx.exhaustion,
                cisdScore: ctx.cisdScore || 0, cisdFlags: ctx.cisdFlags || [],
                verdict: check.verdict, signalVerdict, topAgeMin: check.topAgeMin, high24: check.high24, tp3: levels.tps[2], run7d,
                switch: sw ? { side: sw.side, run7dClosed: sw.run7dClosed, shortTo: sw.shortTo } : null,
                spotShare: spot ? spot.pct : null, hasSpot: spot ? spot.hasSpot : null, altMarket,
                koreaShare: korea ? korea.pct : null, koreaListed: korea ? korea.listed : null,
                koreaUsd: korea ? korea.krUsd : null, koreaPerpUsd: korea ? korea.perpUsd : null,
                crowd: crowd && (crowd.w != null || crowd.g != null) ? { w: crowd.w, g: crowd.g } : null,
                retailBy,
                engineLevels: { tp1: setup.tp1, tp2: setup.tp2, stopLoss: setup.stopLoss },
              },
            }).catch(e => { logger.warn(`Pump log failed: ${e.message}`); return null; });

            // Switch coin: the paper lab (not awaited) and the real switch trade, both now at the signal. Nothing is
            // watched afterwards — the channel already said BUY/SELL NOW, and the short's ENTER never applies to it.
            if (sw) {
              // Posted (📣 on for this side): the post said BUY/SELL NOW at these levels → TP / stop replies under it
              if (msgId) {
                trackChannelEntry(signalId, {
                  symbol: token.symbol, exchangeId: token.exchange, side: sw.side, entry: token.price,
                  tps: levels.tps, stopLoss: levels.stopLoss, replyTo: msgId,
                });
              }
              const info = { signalId, symbol: token.symbol, exchangeId: token.exchange, price: token.price, run7d, run7dClosed: sw.run7dClosed, side: sw.side, spot, korea, crowd, bybitRetail: retailBy, via: 'signal' };
              if (signalId != null) pumpAutoTrader.switchAtSignal(info).catch(e => logger.warn(`Switch lab failed: ${e.message}`));
              const ar = await pumpAutoTrader.switchTrade(info).catch(e => { logger.error(`Switch trade at signal failed: ${e.message}`); return { error: e.message }; });
              saveAuto(signalId, 'switch', 'signal', ar);
              continue;
            }

            // A re-check is watched even if the channel post failed, so the short still gets its ENTER.
            if (ex && (msgId || check.verdict === 'recheck' || !posted)) {
              const w = {
                signalId, symbol: token.symbol, ex, exchangeId: token.exchange, msgId, posted, verdict: check.verdict, side: check.side,
                signalPrice: token.price, high: check.high24, pumpBase: top?.low24 ?? null, startedAt: Date.now(), newHighSent: false, run7d,
              };
              pumpWatches.set(signalId ?? token.symbol, w);
              await saveWatch(w);
            }
          } catch (e) { logger.debug(`Pump signal check failed: ${e.message}`); }
        }

        // Auto-trade onchain signals — reuse _tradeSetup from alert phase
        // (calling buildTradeSetup again can flip direction between neutral/long)
        const ocMinScore = onchainTradeExecutor.minOcScore || (onchainTradeExecutor.minConfidence >= 5 ? 60 : onchainTradeExecutor.minConfidence >= 4 ? 45 : 35);
        const buildSkipData = (token, setup) => ({
          oiChange1h: token.oiChange1h, oiChange4h: token.oiChange4h,
          fundingRate: token.fundingRate, fundingBias: token.fundingBias,
          priceChange: token.priceChange, volume: token.volume,
          signals: token.signals, lsData: token.lsData || null,
          exchangeFlow: token.exchangeFlow || null,
          exhaustion: setup?.onchainContext?.exhaustion || false,
          exhaustionScore: setup?.onchainContext?.exhaustionScore || 0,
          crowdedFlip: setup?.onchainContext?.crowdedFlip || false,
          tp1: setup?.tp1, tp2: setup?.tp2, tp3: setup?.tp3,
          stopLoss: setup?.stopLoss, atr: setup?.atr,
          confidence: setup?.confidence, exchange: token.exchange,
        });

        for (const token of qualityTokens) {
          if (!onchainTradeExecutor.enabled) continue;
          try {
            const setup = token._tradeSetup;
            if (!setup) {
              db.logSkip(token.symbol, { direction: token.priceChange > 0 ? 'long' : 'short', score: token.score, price: token.price, blockReason: token._rejectReason || `No trade setup built${token._setupError ? ': ' + token._setupError : ''}`, blockStage: 'pre_filter', source: 'onchain', onchainData: { oiChange1h: token.oiChange1h, oiChange4h: token.oiChange4h, fundingRate: token.fundingRate, priceChange: token.priceChange, volume: token.volume, signals: token.signals, exchange: token.exchange } }).catch(() => {});
              continue;
            }
            const isReversalShort = (setup.onchainContext?.exhaustion || setup.onchainContext?.crowdedFlip) && setup.direction === 'short';
            if (token.score < ocMinScore && !isReversalShort) {
              db.logSkip(token.symbol, { direction: setup.direction, score: token.score, price: token.price, blockReason: `Score ${token.score} < minOcScore ${ocMinScore}`, blockStage: 'pre_filter', source: 'onchain', onchainData: buildSkipData(token, setup) }).catch(() => {});
              continue;
            }
            const ocMaxScore = onchainTradeExecutor.maxOcScore || 69;
            const minShortScore = onchainTradeExecutor.minShortScore || 70;
            if (setup.direction === 'long' && token.score > ocMaxScore) {
              logger.info(`Onchain skip ${token.symbol}: LONG score ${token.score} > ${ocMaxScore} — likely exhausted pump, alert only`);
              db.logSkip(token.symbol, { direction: 'long', score: token.score, price: token.price, blockReason: `Long score ${token.score} > maxOcScore ${ocMaxScore}`, blockStage: 'pre_filter', source: 'onchain', onchainData: buildSkipData(token, setup) }).catch(() => {});
              continue;
            }
            if (setup.direction === 'short' && token.score < minShortScore && !isReversalShort) {
              logger.info(`Onchain skip ${token.symbol}: SHORT score ${token.score} < ${minShortScore} — not enough conviction`);
              db.logSkip(token.symbol, { direction: 'short', score: token.score, price: token.price, blockReason: `Short score ${token.score} < minShortScore ${minShortScore}`, blockStage: 'pre_filter', source: 'onchain', onchainData: buildSkipData(token, setup) }).catch(() => {});
              continue;
            }
            const pumpLimit = token.score >= 60 ? 200 : token.score >= 45 ? 150 : 80;
            if (Math.abs(token.priceChange) > pumpLimit) {
              logger.info(`Onchain skip ${token.symbol}: price moved ${token.priceChange.toFixed(1)}% (limit ${pumpLimit}% for score ${token.score}) — late entry risk`);
              db.logSkip(token.symbol, { direction: setup.direction, score: token.score, price: token.price, blockReason: `Price moved ${token.priceChange.toFixed(1)}% > limit ${pumpLimit}% — late entry`, blockStage: 'pre_filter', source: 'onchain', onchainData: buildSkipData(token, setup) }).catch(() => {});
              continue;
            }
            // Entry drift check: skip if price drifted >2% from recent alert (falling knife)
            let driftBlocked = false;
            try {
              const { rows: recentAlerts } = await db.query(
                `SELECT (data->>'price')::numeric as price, data->>'direction' as dir
                 FROM alert_log WHERE symbol = $1 AND alert_type = 'ONCHAIN'
                 AND created_at > NOW() - INTERVAL '1 hour'
                 ORDER BY created_at ASC LIMIT 1`,
                [token.symbol]
              );
              if (recentAlerts.length) {
                const firstAlertPrice = parseFloat(recentAlerts[0].price);
                const driftPct = ((token.price - firstAlertPrice) / firstAlertPrice) * 100;
                const badDrift = setup.direction === 'long' ? (driftPct < -5 || driftPct > 10) : (driftPct > 5 || driftPct < -10);
                if (badDrift) {
                  const reason = (setup.direction === 'long' ? driftPct > 0 : driftPct < 0) ? 'chasing pump' : 'falling knife';
                  logger.info(`Onchain skip ${token.symbol}: entry drifted ${driftPct.toFixed(1)}% from first alert $${firstAlertPrice.toPrecision(4)} — ${reason}`);
                  db.logSkip(token.symbol, { direction: setup.direction, score: token.score, price: token.price, blockReason: `Entry drift ${driftPct.toFixed(1)}% from alert price $${firstAlertPrice.toPrecision(4)} — ${reason}`, blockStage: 'pre_filter', source: 'onchain', onchainData: { ...buildSkipData(token, setup), firstAlertPrice, driftPct } }).catch(() => {});
                  driftBlocked = true;
                }
              }
            } catch (e) { /* skip drift check on error */ }
            if (driftBlocked) continue;
            await onchainTradeExecutor.queueSignal(setup);
          } catch (e) {
            logger.debug(`Onchain auto-trade failed for ${token.symbol}: ${e.message}`);
          }
        }

        // Open paper trades for users following onchain signals
        for (const token of hotTokens) {
          const setup = token._tradeSetup;
          if (!setup) continue;
          try {
            await userPaperEngine.openForOnchainFollowers(setup, token.score);
          } catch (e) { logger.debug(`User onchain paper failed ${token.symbol}: ${e.message}`); }
        }

        // Send large transfer alerts for tokens with heavy supply movement
        for (const token of hotTokens.slice(0, 3)) {
          if (!token.exchangeFlow?.largeTransfers?.length) continue;
          const flow = token.exchangeFlow;
          const totalFlowUsd = (flow.inflowAmount + flow.outflowAmount) * (token.price || 0);
          if (totalFlowUsd < 50000) continue; // Only alert if >$50K total flow
          if (!shouldLogAlert('SUPPLY_MOVE', token.symbol, flow.bias)) continue;
          const transferMsg = onchainTracker.formatLargeTransferAlert(flow, token.price);
          if (transferMsg) {
            await bot.sendRaw(transferMsg, 'transfers');
            await bot.broadcastToUsers(transferMsg);
          }
          await db.logAlert('SUPPLY_MOVE', token.symbol, {
            price: token.price, direction: flow.bias === 'bearish' ? 'short' : 'long',
            exchange: token.exchange, pair: token.pair,
            inflowUsd: flow.inflowAmount * (token.price || 0),
            outflowUsd: flow.outflowAmount * (token.price || 0),
            netFlowUsd: flow.netFlow * (token.price || 0),
            transferCount: flow.largeTransfers.length,
            exchanges: flow.exchanges,
          }, `SUPPLY_MOVE ${flow.bias} ${token.symbol} ${flow.largeTransfers.length} transfers`).catch(() => {});
        }

        // Send setup chart images for top tokens
        for (const token of hotTokens.slice(0, 3)) {
          try {
            const exchange = listingMonitor.exchanges[token.exchange];
            if (!exchange) continue;
            const ohlcv = await exchange.fetchOHLCV(token.pair, '1h', undefined, 60);
            if (!ohlcv || ohlcv.length < 10) continue;
            const snap = liquidationScanner.generateSetupSnapshot(token);
            const chartInfo = {
              symbol: token.symbol,
              exchange: token.exchange,
              direction: snap.direction,
              confidence: snap.confidence,
              bidWalls: token.setupData?.orderBook?.bidWalls || [],
              askWalls: token.setupData?.orderBook?.askWalls || [],
              bidDepth: token.setupData?.orderBook?.bidDepth,
              askDepth: token.setupData?.orderBook?.askDepth,
              liquidations: token.setupData?.liquidations,
              whaleOrders: token.setupData?.orderBook?.whaleOrders || [],
              persistentWalls: token.setupData?.orderBook?.persistentWalls || [],
              largeTrades: token.setupData?.largeTrades || [],
              liqLevels: token.setupData?.liqLevels,
            };
            const chartBuf = generateSetupChart(ohlcv, chartInfo);
            if (chartBuf) {
              const cap = `📸 <b>${token.symbol}</b> Setup Snapshot — Score: ${token.score}/100`;
              await bot.sendRawPhoto(chartBuf, cap, 'snapshot');
              await bot.broadcastPhotoToUsers(chartBuf, cap);
            }
          } catch (e) {
            logger.debug(`Setup chart failed for ${token.symbol}: ${e.message}`);
          }
        }
      }
      if (results.length) {
        logger.info(`Onchain: top=${results[0]?.symbol} score=${results[0]?.score}, ${hotTokens.length} hot tokens`);
      }
    } catch (err) {
      logger.error(`Onchain scan error: ${err.message}`);
    }
  });
  // === Demand Zone Scanner — 4H pre-breakout zone detection every 15 min ===
  cron.schedule('*/15 * * * *', async () => {
    try {
      const results = await onchainScanner.scanDemandZones();
      // Cross-scanner dedup: skip symbols onchain executor already has open positions on
      const ocOpen = await db.getOpenTrades('onchain').catch(() => []);
      const ocSymbols = new Set(ocOpen.map(t => t.symbol));
      const qualified = results.filter(r => r.score >= 30 && !ocSymbols.has(r.symbol));
      if (!qualified.length) return;

      for (const token of qualified) {
        try {
          token._tradeSetup = onchainScanner.buildDemandZoneSetup(token);
        } catch (e) { /* skip */ }
      }

      // Attach prior alert tracking data for inline PnL display
      try {
        const priorDzAlerts = await db.getActiveAlerts(['DEMAND_ZONE'], 48);
        const priorBySymbol = {};
        for (const a of priorDzAlerts) priorBySymbol[a.symbol] = a;
        for (const token of qualified) {
          const prior = priorBySymbol[token.symbol];
          if (prior && prior.data?.price) {
            const priorDir = prior.data.direction || 'long';
            const entryPrice = parseFloat(prior.data.first_alert_price || prior.data.price);
            const firstAlertedAt = prior.data.first_alert_at || prior.created_at;
            const rawPnl = ((token.price - entryPrice) / entryPrice) * 100;
            token._alertTracking = {
              firstAlertedAt,
              entryPrice,
              direction: priorDir,
              pnl: priorDir === 'short' ? -rawPnl : rawPnl,
              bestPnl: parseFloat(prior.data.best_pnl) || 0,
              worstPnl: parseFloat(prior.data.worst_pnl) || 0,
              alertCount: parseInt(prior.data.alert_count) || 1,
              tp1Hit: prior.data.tp1_hit || false,
              tp2Hit: prior.data.tp2_hit || false,
              slHit: prior.data.sl_hit || false,
            };
          }
        }
      } catch (e) { logger.debug(`DZ alert tracking lookup failed: ${e.message}`); }

      const dzOpenTrades = await db.getOpenTrades('demandzone').catch(() => []);
      const msg = onchainScanner.formatDemandZoneAlerts(qualified, 5, dzOpenTrades);
      if (msg) {
        await bot.sendRaw(msg, 'demandzone');
        await bot.broadcastToUsers(msg);
      }

      for (const token of qualified) {
        const dir = token.zone?.breakoutDir || 'long';
        if (!shouldLogAlert('DEMAND_ZONE', token.symbol, dir)) continue;
        const setup = token._tradeSetup;
        const priorCount = token._alertTracking?.alertCount || 0;
        await db.logAlert('DEMAND_ZONE', token.symbol, {
          score: token.score, price: token.price, direction: dir,
          exchange: token.exchange, pair: token.pair,
          zone: token.zone ? { low: token.zone.zoneLow, high: token.zone.zoneHigh, range: token.zone.zoneRange } : null,
          inZone: token.inZone, distToZone: token.distToZone,
          signals: token.signals,
          oiChange4h: token.oiChange4h, exchangeFlow: token.exchangeFlow || null,
          lsData: token.lsData || null,
          tp1: setup?.tp1, tp2: setup?.tp2, tp3: setup?.tp3,
          stopLoss: setup?.stopLoss, atr: setup?.atr,
          confidence: setup?.confidence,
          alert_count: priorCount + 1,
          first_alert_price: token._alertTracking?.entryPrice || token.price,
          first_alert_at: token._alertTracking?.firstAlertedAt || new Date().toISOString(),
        }, `DEMAND_ZONE ${dir} ${token.symbol} score=${token.score}`).catch(() => {});
      }

      // Paper-trade ALL demand zone signals for performance tracking
      for (const token of qualified) {
        const setup = token._tradeSetup;
        if (!setup) continue;
        try {
          await dzTradeExecutor.queueSignal(setup);
        } catch (e) {
          logger.debug(`DZ paper-trade failed for ${token.symbol}: ${e.message}`);
        }
      }

      // (No DZ → onchain-executor route: that executor only accepts ONCHAIN/FLOW setups, so DZ setups were always
      // rejected there. DZ goes live only through its own executor — DZ panel Mode: LIVE.)

      for (const token of qualified) {
        if (token.score < 45) continue;
        const setup = token._tradeSetup;
        if (!setup) continue;
        try {
          await userPaperEngine.openForOnchainFollowers(setup, token.score);
        } catch (e) { logger.debug(`User demand zone paper failed ${token.symbol}: ${e.message}`); }
      }

      logger.info(`Demand zone scan: ${qualified.length} zones, top=${qualified[0]?.symbol} score=${qualified[0]?.score}`);
    } catch (err) {
      logger.error(`Demand zone scan error: ${err.message}`);
    }
  });

  // === Swing Scanner — daily timeframe accumulation reversal detection every 2h ===
  cron.schedule('0 */2 * * *', async () => {
    logger.info('Running swing scan...');
    try {
      const results = await swingScanner.scan();
      const qualified = results.filter(r => r.score >= 35);

      // Load prior swing alerts for PnL tracking
      let swingPriorBySymbol = {};
      try {
        const priorSwAlerts = await db.getActiveAlerts(['SWING'], 336);
        for (const a of priorSwAlerts) swingPriorBySymbol[a.symbol] = a;
      } catch (e) { logger.debug(`Swing alert tracking lookup failed: ${e.message}`); }

      for (const candidate of qualified.slice(0, 5)) {
        try {
          const setup = await swingScanner.buildSwingSetup(candidate);
          if (!setup) continue;

          // Attach alert tracking for inline PnL
          const prior = swingPriorBySymbol[setup.symbol];
          if (prior && prior.data?.price) {
            const entryPrice = parseFloat(prior.data.first_alert_price || prior.data.price);
            const firstAlertedAt = prior.data.first_alert_at || prior.created_at;
            const rawPnl = ((setup.currentPrice - entryPrice) / entryPrice) * 100;
            const dir = prior.data.direction || 'long';
            setup._alertTracking = {
              firstAlertedAt,
              entryPrice,
              direction: dir,
              pnl: dir === 'short' ? -rawPnl : rawPnl,
              bestPnl: parseFloat(prior.data.best_pnl) || 0,
              worstPnl: parseFloat(prior.data.worst_pnl) || 0,
              alertCount: parseInt(prior.data.alert_count) || 1,
              tp1Hit: prior.data.tp1_hit || false,
              tp2Hit: prior.data.tp2_hit || false,
              slHit: prior.data.sl_hit || false,
            };
          }

          const msg = swingScanner.formatSwingAlert(setup, candidate);
          await bot.sendRaw(msg, 'swing');
          await bot.broadcastToUsers(msg);

          const priorCount = setup._alertTracking?.alertCount || 0;
          await db.logAlert('SWING', setup.symbol, {
            score: setup.score, price: setup.currentPrice,
            direction: 'long', exchange: setup.exchange, pair: setup.pair,
            tp1: setup.tp1, tp2: setup.tp2, tp3: setup.tp3,
            stopLoss: setup.stopLoss, rr: setup.rr,
            signals: candidate.signals,
            ninetyDayHigh: candidate.ninetyDayHigh,
            ninetyDayLow: candidate.ninetyDayLow,
            alert_count: priorCount + 1,
            first_alert_price: setup._alertTracking?.entryPrice || setup.currentPrice,
            first_alert_at: setup._alertTracking?.firstAlertedAt || new Date().toISOString(),
          }, `SWING long ${setup.symbol} score=${setup.score}`).catch(() => {});

          swingScanner.addToWatchlist(setup);

          // Always paper-trade swing setups for analytics — score 45+ auto-enters
          if (setup.score >= 45) {
            await swingTradeExecutor.queueSignal(setup);
          }

          // Open paper trades for users following swing signals
          try {
            await userPaperEngine.openForSwingFollowers(setup, setup.score);
          } catch (e) { logger.debug(`User swing paper failed: ${e.message}`); }
        } catch (e) {
          logger.debug(`Swing setup failed for ${candidate.symbol}: ${e.message}`);
        }
      }

      if (qualified.length) {
        logger.info(`Swing scan: ${qualified.length} candidates, top=${qualified[0]?.symbol} score=${qualified[0]?.score}`);
      }
    } catch (err) {
      logger.error(`Swing scan error: ${err.message}`);
    }
  });

  // === Swing Watchlist — check if prices entered buy zones every 15 min ===
  cron.schedule('*/15 * * * *', async () => {
    try {
      const entered = await swingScanner.checkWatchlist();
      for (const setup of entered) {
        // Always paper-trade watchlist zone entries for analytics
        await swingTradeExecutor.queueSignal(setup);
        const msg = `🌊 <b>SWING ENTRY ZONE</b> — $${setup.symbol}\n\n` +
          `Price entered buy zone: $${setup.currentPrice.toPrecision(4)}\n` +
          `Zone: $${setup.entryLow.toPrecision(4)} — $${setup.entryHigh.toPrecision(4)}`;
        await bot.sendRaw(msg, 'swing');
      }
    } catch (err) {
      logger.error(`Swing watchlist error: ${err.message}`);
    }
  });

  // === Flow Scanner — standalone exchange flow detection every 10 min ===
  cron.schedule('*/10 * * * *', async () => {
    try {
      const results = await flowScanner.scan();
      const significant = results.filter(r => r.flowScore >= 15);
      if (significant.length > 0) {
        for (const token of significant) {
          try {
            if (token.flow && !token.exchangeFlow) token.exchangeFlow = token.flow;
            token.tradeSetup = await onchainScanner.buildTradeSetup(token, listingMonitor.exchanges, 'FLOW_SETUP', { volatilityFilter: onchainTradeExecutor.volatilityFilter, max4hRange: onchainTradeExecutor.max4hRange, minTopLS: onchainTradeExecutor.minTopLS, exhaustionFilter: onchainTradeExecutor.exhaustionFilter, minOiLong: onchainTradeExecutor.minOiLong, minExhScore: onchainTradeExecutor.minExhScore, minExhRsi: onchainTradeExecutor.minExhRsi, maxNearHigh: onchainTradeExecutor.maxNearHigh, minLongRsi: onchainTradeExecutor.minLongRsi, maxLongRsi: onchainTradeExecutor.maxLongRsi, maxLongNearHigh: onchainTradeExecutor.maxLongNearHigh, maxLongPriceChange: onchainTradeExecutor.maxLongPriceChange, crowdedFlip: onchainTradeExecutor.crowdedFlip });
          } catch (e) { /* skip */ }
        }
        // Attach prior alert tracking for inline PnL on flow alerts
        try {
          const priorAlerts = await db.getActiveAlerts(['ONCHAIN', 'FLOW', 'OI_SPIKE', 'SUPPLY_MOVE'], 48);
          const priorBySymbol = {};
          for (const a of priorAlerts) priorBySymbol[a.symbol] = a;
          for (const token of significant) {
            const prior = priorBySymbol[token.symbol];
            if (prior && prior.data?.price) {
              const priorDir = prior.data.direction || 'long';
              const currentDir = token.flow?.outflowCount > token.flow?.inflowCount ? 'long' : 'short';
              if (priorDir !== currentDir) {
                const oldEntry = parseFloat(prior.data.first_alert_price || prior.data.price);
                const oldRaw = ((token.price - oldEntry) / oldEntry) * 100;
                const flipPnl = priorDir === 'short' ? -oldRaw : oldRaw;
                db.updateAlertPerformance(prior.id, {
                  direction_flipped: true,
                  flip_to: currentDir,
                  flip_price: token.price,
                  flip_pnl: parseFloat(flipPnl.toFixed(2)),
                  flip_at: new Date().toISOString(),
                  invalidated: true,
                }).catch(() => {});
                token._alertTracking = {
                  firstAlertedAt: new Date().toISOString(),
                  entryPrice: token.price,
                  direction: currentDir,
                  pnl: 0,
                  bestPnl: 0,
                  worstPnl: 0,
                  alertCount: 0,
                  flippedFrom: priorDir,
                  flipPnl: parseFloat(flipPnl.toFixed(2)),
                };
                continue;
              }
              const entryPrice = parseFloat(prior.data.first_alert_price || prior.data.price);
              const firstAlertedAt = prior.data.first_alert_at || prior.created_at;
              const rawPnl = ((token.price - entryPrice) / entryPrice) * 100;
              token._alertTracking = {
                firstAlertedAt,
                entryPrice,
                direction: priorDir,
                pnl: priorDir === 'short' ? -rawPnl : rawPnl,
                bestPnl: parseFloat(prior.data.best_pnl) || 0,
                worstPnl: parseFloat(prior.data.worst_pnl) || 0,
                alertCount: parseInt(prior.data.alert_count) || 1,
                tp1Hit: prior.data.tp1_hit || false,
                tp2Hit: prior.data.tp2_hit || false,
              };
            }
          }
        } catch (e) { logger.debug(`Flow alert tracking lookup failed: ${e.message}`); }

        const msg = flowScanner.formatAlerts(significant, 5);
        if (msg) {
          await bot.sendRaw(msg, 'flow');
          await bot.broadcastToUsers(msg);
        }

        for (const token of significant) {
          const dir = token.flow?.outflowCount > token.flow?.inflowCount ? 'long' : 'short';
          if (!shouldLogAlert('FLOW', token.symbol, dir)) continue;
          const priorCount = token._alertTracking?.alertCount || 0;
          await db.logAlert('FLOW', token.symbol, {
            flowScore: token.flowScore, price: token.price, direction: dir,
            alert_count: priorCount + 1,
            first_alert_price: token._alertTracking?.entryPrice || token.price,
            first_alert_at: token._alertTracking?.firstAlertedAt || new Date().toISOString(),
            exchange: token.exchange, pair: token.pair,
            priceChange: token.priceChange,
            outflowCount: token.flow?.outflowCount, inflowCount: token.flow?.inflowCount,
            netFlow: token.flow?.netFlow,
          }, `FLOW ${dir} ${token.symbol} score=${token.flowScore}`).catch(() => {});
        }

        // Flow auto-trade disabled — flow signals are alerts-only (negative 4h avg -4.2%)
        // Onchain auto-trade (ONCHAIN_SETUP) is unaffected

        // Send setup chart images for top flow tokens
        for (const token of significant.slice(0, 3)) {
          try {
            const exchange = listingMonitor.exchanges[token.exchange];
            if (!exchange) continue;
            const ohlcv = await exchange.fetchOHLCV(token.pair, '1h', undefined, 60);
            if (!ohlcv || ohlcv.length < 10) continue;
            const snap = liquidationScanner.formatFlowSnapshot(token);
            const dir = token.flow.outflowCount > token.flow.inflowCount ? 'long' : token.flow.inflowCount > token.flow.outflowCount ? 'short' : 'neutral';
            const chartInfo = {
              symbol: token.symbol,
              exchange: token.exchange,
              direction: dir,
              confidence: token.flowScore >= 40 ? 'high' : token.flowScore >= 20 ? 'medium' : 'low',
              bidWalls: token.setupData?.orderBook?.bidWalls || [],
              askWalls: token.setupData?.orderBook?.askWalls || [],
              bidDepth: token.setupData?.orderBook?.bidDepth,
              askDepth: token.setupData?.orderBook?.askDepth,
              liquidations: token.setupData?.liquidations,
              whaleOrders: token.setupData?.orderBook?.whaleOrders || [],
              persistentWalls: token.setupData?.orderBook?.persistentWalls || [],
              largeTrades: token.setupData?.largeTrades || [],
              liqLevels: token.setupData?.liqLevels,
            };
            const chartBuf = generateSetupChart(ohlcv, chartInfo);
            if (chartBuf) {
              const cap = `📸 <b>${token.symbol}</b> Flow Snapshot — Score: ${token.flowScore}`;
              await bot.sendRawPhoto(chartBuf, cap, 'snapshot');
              await bot.broadcastPhotoToUsers(chartBuf, cap);
            }
          } catch (e) {
            logger.debug(`Flow chart failed for ${token.symbol}: ${e.message}`);
          }
        }
      }
      // Send escalation alerts when tokens cross new cumulative tiers
      for (const r of results) {
        const tier = flowScanner.checkAlertEscalation(r.symbol);
        if (tier) {
          const escMsg = flowScanner.formatEscalationAlert(r.symbol, tier);
          if (escMsg) {
            await bot.sendRaw(escMsg, 'flow');
            await bot.broadcastToUsers(escMsg);
          }
        }
      }
      if (results.length) {
        logger.info(`FlowScanner: top=${results[0]?.symbol} score=${results[0]?.flowScore}, ${significant.length} significant`);
      }
    } catch (err) {
      logger.error(`Flow scanner error: ${err.message}`);
    }
  });

  // === Alert Performance Tracker — check prices for past alerts every 5 min ===
  cron.schedule('*/5 * * * *', async () => {
    try {
      const unchecked = await db.getUncheckedAlerts(['ONCHAIN', 'FLOW', 'OI_SPIKE', 'SUPPLY_MOVE', 'DEMAND_ZONE', 'SWING'], 10);
      if (!unchecked.length) return;

      for (const alert of unchecked) {
        try {
          const pair = alert.data?.pair;
          const exchangeId = alert.data?.exchange;
          const alertPrice = parseFloat(alert.data?.price);
          const direction = alert.data?.direction || 'long';
          if (!pair || !exchangeId || !alertPrice) continue;

          const exchange = listingMonitor.exchanges[exchangeId];
          if (!exchange) continue;
          const ticker = await exchange.fetchTicker(pair);
          if (!ticker?.last) continue;

          const currentPrice = ticker.last;
          const ageMs = Date.now() - new Date(alert.created_at).getTime();
          const ageHours = ageMs / 3600000;

          const rawPnl = ((currentPrice - alertPrice) / alertPrice) * 100;
          const pnl = direction === 'short' ? -rawPnl : rawPnl;

          const updates = {};

          // Continuous best/worst PnL tracking — updated every check
          const prevBest = parseFloat(alert.data?.best_pnl) || 0;
          const prevWorst = parseFloat(alert.data?.worst_pnl) || 0;
          if (pnl > prevBest) { updates.best_pnl = parseFloat(pnl.toFixed(2)); updates.best_price = currentPrice; }
          if (pnl < prevWorst) { updates.worst_pnl = parseFloat(pnl.toFixed(2)); updates.worst_price = currentPrice; }

          // Checkpoint snapshots — 15m, 30m, 1h, 4h, 24h
          if (!alert.data.checked_15m && ageHours >= 0.25) {
            updates.checked_15m = true; updates.price_15m = currentPrice; updates.pnl_15m = parseFloat(pnl.toFixed(2));
          }
          if (!alert.data.checked_30m && ageHours >= 0.5) {
            updates.checked_30m = true; updates.price_30m = currentPrice; updates.pnl_30m = parseFloat(pnl.toFixed(2));
          }
          if (!alert.data.checked_1h && ageHours >= 1) {
            updates.checked_1h = true; updates.price_1h = currentPrice; updates.pnl_1h = parseFloat(pnl.toFixed(2));
          }
          if (!alert.data.checked_4h && ageHours >= 4) {
            updates.checked_4h = true; updates.price_4h = currentPrice; updates.pnl_4h = parseFloat(pnl.toFixed(2));
          }
          if (!alert.data.checked_24h && ageHours >= 24) {
            updates.checked_24h = true; updates.price_24h = currentPrice; updates.pnl_24h = parseFloat(pnl.toFixed(2));
            updates.direction_correct = pnl > 0;
          }

          // TP hit tracking — check if price reached TP levels from the trade setup
          if (!alert.data.tp1_hit) {
            const tp1 = parseFloat(alert.data?.tp1);
            if (tp1 && (direction === 'long' ? currentPrice >= tp1 : currentPrice <= tp1)) {
              updates.tp1_hit = true; updates.tp1_hit_at = new Date().toISOString();
              updates.tp1_time_min = Math.round(ageHours * 60);
            }
          }
          if (!alert.data.tp2_hit) {
            const tp2 = parseFloat(alert.data?.tp2);
            if (tp2 && (direction === 'long' ? currentPrice >= tp2 : currentPrice <= tp2)) {
              updates.tp2_hit = true; updates.tp2_hit_at = new Date().toISOString();
              updates.tp2_time_min = Math.round(ageHours * 60);
            }
          }
          if (!alert.data.tp3_hit) {
            const tp3 = parseFloat(alert.data?.tp3);
            if (tp3 && (direction === 'long' ? currentPrice >= tp3 : currentPrice <= tp3)) {
              updates.tp3_hit = true; updates.tp3_hit_at = new Date().toISOString();
              updates.tp3_time_min = Math.round(ageHours * 60);
            }
          }

          // SL hit tracking
          if (!alert.data.sl_hit) {
            const sl = parseFloat(alert.data?.stopLoss || alert.data?.sl);
            if (sl && (direction === 'long' ? currentPrice <= sl : currentPrice >= sl)) {
              updates.sl_hit = true; updates.sl_hit_at = new Date().toISOString();
              updates.sl_time_min = Math.round(ageHours * 60);
            }
          }

          // Flag if this alert had exchange flow data
          if (alert.data.has_flow === undefined) {
            const signals = alert.data?.signals || [];
            updates.has_flow = signals.some(s => typeof s === 'string' && (s.includes('outflow') || s.includes('OUTFLOW')));
          }

          if (Object.keys(updates).length > 0) {
            await db.updateAlertPerformance(alert.id, updates);
          }
        } catch (e) {
          logger.debug(`Alert perf check failed for ${alert.symbol}: ${e.message}`);
        }
      }
    } catch (err) {
      logger.error(`Alert performance tracker error: ${err.message}`);
    }
  });

  // === Alert Invalidation Checker — every 10 min, checks if active alerts flipped ===
  cron.schedule('3,13,23,33,43,53 * * * *', async () => {
    try {
      const activeAlerts = await db.getActiveAlerts(['ONCHAIN', 'FLOW', 'OI_SPIKE', 'SUPPLY_MOVE', 'DEMAND_ZONE', 'SWING'], 2);
      if (!activeAlerts.length) return;

      for (const alert of activeAlerts) {
        try {
          const pair = alert.data?.pair;
          const exchangeId = alert.data?.exchange;
          const alertPrice = parseFloat(alert.data?.price);
          const origDir = alert.data?.direction;
          if (!pair || !exchangeId || !alertPrice || !origDir) continue;

          const exchange = listingMonitor.exchanges[exchangeId];
          if (!exchange) continue;
          const ticker = await exchange.fetchTicker(pair);
          if (!ticker?.last) continue;

          const currentPrice = ticker.last;
          const pricePnl = ((currentPrice - alertPrice) / alertPrice) * 100;
          const dirPnl = origDir === 'short' ? -pricePnl : pricePnl;

          // Invalidate threshold: swing/DZ use SL level if available, otherwise wider threshold
          const alertSl = parseFloat(alert.data?.stopLoss || alert.data?.sl);
          let invalidateThreshold = -3;
          if (alert.alert_type === 'SWING' || alert.alert_type === 'DEMAND_ZONE') {
            if (alertSl) {
              const slPct = origDir === 'long'
                ? ((alertSl - alertPrice) / alertPrice) * 100
                : ((alertPrice - alertSl) / alertPrice) * 100;
              invalidateThreshold = slPct;
            } else {
              invalidateThreshold = -8;
            }
          }
          if (dirPnl < invalidateThreshold) {
            await db.updateAlertPerformance(alert.id, { invalidated: true, invalidated_at: new Date().toISOString(), invalidation_pnl: parseFloat(dirPnl.toFixed(2)) });

            const emoji = origDir === 'long' ? '📉' : '📈';
            const msg = `⚠️ <b>ALERT INVALIDATED</b>\n\n` +
              `${emoji} <b>${alert.symbol}</b> — ${alert.alert_type} ${origDir.toUpperCase()} bias invalidated\n` +
              `Entry: $${alertPrice.toPrecision(4)} → Now: $${currentPrice.toPrecision(4)} (${dirPnl.toFixed(1)}%)\n` +
              `Price moved against the call — consider exiting if in position.\n\n` +
              `<i>${new Date().toUTCString().slice(0, -4)}</i>`;
            await bot.sendRaw(msg, 'invalidated');
            await bot.broadcastToUsers(msg);

            // Set cooldown on onchain auto-trader so it doesn't re-enter the same symbol
            if (onchainTradeExecutor?.cooldowns) {
              onchainTradeExecutor.cooldowns.set(alert.symbol.toUpperCase(), Date.now() + 2 * 60 * 60 * 1000);
            }
          }
        } catch (e) {
          logger.debug(`Invalidation check failed for ${alert.symbol}: ${e.message}`);
        }
      }
    } catch (err) {
      logger.error(`Alert invalidation checker error: ${err.message}`);
    }
  });

  // Full market intel brief every 4 hours
  cron.schedule('0 */4 * * *', async () => {
    try {
      logger.info('Running market intel brief...');
      const [overview, stablecoins, dexMovers] = await Promise.all([
        marketIntel.getMarketOverview(),
        marketIntel.getStablecoinFlows(),
        marketIntel.getDexTopMovers(),
      ]);

      let oiData = [];
      let lsRatio = [];
      const firstExchange = Object.entries(listingMonitor.exchanges)[0];
      if (firstExchange) {
        oiData = await marketIntel.getOpenInterest(firstExchange[0]);
        lsRatio = await marketIntel.getLongShortRatio(firstExchange[0]);
      }

      const msg = marketIntel.formatMarketBrief(overview, oiData, stablecoins, dexMovers, lsRatio);
      await bot.sendRaw(msg, 'brief');

      // Save brief to DB for later analysis
      await db.saveIntelBrief({
        totalMcap: overview?.totalMarketCap,
        totalVolume: overview?.totalVolume,
        btcDominance: overview?.btcDominance,
        mcapChange: overview?.marketCapChange24h,
        stablecoins,
        oiData,
        dexData: dexMovers.slice(0, 10),
        fundingData: lsRatio.slice(0, 10),
      }).catch(() => {});
    } catch (err) {
      logger.error(`Market intel error: ${err.message}`);
    }
  });

  // Check open trades for TP/SL hits every minute (tighter loss cap enforcement)
  cron.schedule('* * * * *', async () => {
    try {
      await tradeExecutor.checkOpenTrades();
    } catch (err) {
      logger.error(`Trade tracker error: ${err.message}`);
    }
    try {
      await onchainTradeExecutor.checkOpenTrades();
      await onchainTradeExecutor.reconcileExchangePositions();
    } catch (err) {
      logger.error(`Onchain trade tracker error: ${err.message}`);
    }
    try {
      await onchainTradeExecutor.checkPendingEntries();
    } catch (err) {
      logger.error(`Pending entry check error: ${err.message}`);
    }
    try {
      await userPaperEngine.checkPendingUserEntries();
    } catch (err) {
      logger.error(`User pending entry check error: ${err.message}`);
    }
    try {
      await swingTradeExecutor.checkOpenTrades();
    } catch (err) {
      logger.error(`Swing trade tracker error: ${err.message}`);
    }
    try {
      await swingTradeExecutor.checkPendingEntries();
    } catch (err) {
      logger.error(`Swing pending entry check error: ${err.message}`);
    }
    try {
      await dzTradeExecutor.checkOpenTrades();
    } catch (err) {
      logger.error(`DZ trade tracker error: ${err.message}`);
    }
    try {
      await dzTradeExecutor.checkPendingEntries();
    } catch (err) {
      logger.error(`DZ pending entry check error: ${err.message}`);
    }
  });

  cron.schedule('*/2 * * * *', async () => {
    try {
      await listingMonitor.checkAnnouncementPages();
    } catch (err) {
      logger.error(`Announcement check error: ${err.message}`);
    }
  });

  // Skip outcome checker — every 15 min, check what happened to skipped trades
  cron.schedule('*/15 * * * *', async () => {
    try {
      const skips = await db.getUncheckedSkips();
      if (!skips.length) return;
      const exchange = Object.values(listingMonitor.exchanges).find(e => e.id === 'binance') || Object.values(listingMonitor.exchanges)[0];
      if (!exchange) return;
      for (const skip of skips) {
        try {
          const pair = `${skip.symbol}/USDT`;
          const since = new Date(skip.created_at).getTime();
          const now = Date.now();
          const age = (now - since) / 3600000;
          if (age < 1) continue;
          const candles = await exchange.fetchOHLCV(pair, '5m', since, 50);
          if (!candles || candles.length < 2) continue;
          const skipPrice = parseFloat(skip.price);
          const dir = skip.direction;
          const tp1 = parseFloat(skip.onchain_data?.tp1 || 0);
          const sl = parseFloat(skip.onchain_data?.stopLoss || skip.onchain_data?.stop_loss || 0);
          let bestPrice = skipPrice, worstPrice = skipPrice;
          let price1h = null, price4h = null;
          let wouldHitTp1 = false, wouldHitSl = false;
          for (const c of candles) {
            const [ts, o, h, l, close] = c;
            const elapsed = (ts - since) / 3600000;
            if (dir === 'long') {
              if (h > bestPrice) bestPrice = h;
              if (l < worstPrice) worstPrice = l;
              if (tp1 && h >= tp1) wouldHitTp1 = true;
              if (sl && l <= sl) wouldHitSl = true;
            } else {
              if (l < bestPrice) bestPrice = l;
              if (h > worstPrice) worstPrice = h;
              if (tp1 && l <= tp1) wouldHitTp1 = true;
              if (sl && h >= sl) wouldHitSl = true;
            }
            if (!price1h && elapsed >= 1) price1h = close;
            if (!price4h && elapsed >= 4) price4h = close;
          }
          if (!price1h) price1h = candles[candles.length - 1][4];
          const movePct = dir === 'long'
            ? ((bestPrice - skipPrice) / skipPrice) * 100
            : ((skipPrice - bestPrice) / skipPrice) * 100;
          let outcome;
          if (wouldHitSl && !wouldHitTp1) outcome = 'would_lose';
          else if (wouldHitTp1 && !wouldHitSl) outcome = 'would_win';
          else if (wouldHitTp1 && wouldHitSl) outcome = 'would_sl_first';
          else if (movePct > 2) outcome = 'missed_profit';
          else if (movePct < -2) outcome = 'dodged_loss';
          else outcome = 'neutral';
          await db.updateSkipOutcome(skip.id, {
            price1h, price4h: price4h || price1h,
            bestPrice, worstPrice,
            wouldHitTp1, wouldHitSl, outcome,
          });
        } catch (e) { /* skip individual check errors */ }
      }
      logger.info(`Skip outcomes checked: ${skips.length} entries`);
    } catch (err) {
      logger.debug(`Skip outcome check error: ${err.message}`);
    }
  });

  // Signal outcome tracker — exact 1h/4h/12h/24h results, best/worst move and TP/SL first-touch from 5m candles
  let signalOutcomeRunning = false;
  cron.schedule('*/30 * * * *', async () => {
    if (signalOutcomeRunning) return;
    signalOutcomeRunning = true;
    try {
      await trackSignalOutcomes(listingMonitor.exchanges);
    } catch (err) {
      logger.error(`Signal outcome tracker error: ${err.message}`);
    } finally {
      signalOutcomeRunning = false;
    }
  });

  // Launch bot
  await bot.launch();

  // Startup message
  await bot.sendRaw(
    `🤖 <b>CryptoSignal Bot Online</b>\n\n` +
    `Monitoring: ${Object.keys(listingMonitor.exchanges).join(', ')}\n` +
    `Database: ${dbReady ? '✅ Connected' : '⚠️ Unavailable'}\n` +
    `Auto-Trade: ${tradeExecutor.mode.toUpperCase()} mode | $${tradeExecutor.maxPositionSize}/trade | ${tradeExecutor.defaultLeverage}x\n` +
    `Onchain Trade: ${onchainTradeExecutor.mode.toUpperCase()} mode | $${onchainTradeExecutor.maxPositionSize}/trade | ${onchainTradeExecutor.defaultLeverage}x | ${onchainTradeExecutor.enabled ? 'ON' : 'OFF'}\n` +
    `Listing check: every ${config.signals.listingCheckInterval / 1000}s\n` +
    `Technical scan: every 5 min\n` +
    `OI spike: every 2 min | Onchain scan: every 5 min\n` +
    `Flow scanner: every 15 min\n` +
    `Social scan: every 15 min\n\n` +
    `<i>${new Date().toUTCString()}</i>`
  );

  logger.info('All systems running');

  const shutdown = () => {
    logger.info('Shutting down...');
    clearInterval(listingInterval);
    bot.stop();
    if (dbReady) db.pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

process.on('unhandledRejection', (err) => {
  const msg = err?.message || String(err);
  if (msg.includes('message is not modified') || msg.includes('query is too old') || msg.includes('bot was blocked')) {
    logger.warn(`Telegram API (non-fatal): ${msg}`);
    return;
  }
  logger.error(`Unhandled rejection: ${msg}`);
});

process.on('uncaughtException', (err) => {
  const msg = err?.message || String(err);
  if (msg.includes('message is not modified') || msg.includes('query is too old')) {
    logger.warn(`Telegram API (non-fatal): ${msg}`);
    return;
  }
  logger.error(`Uncaught exception: ${msg}`);
  process.exit(1);
});

main().catch(err => {
  logger.error(`Fatal error: ${err.message}`);
  process.exit(1);
});
