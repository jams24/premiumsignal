const { Pool } = require('pg');
const logger = require('../utils/logger');

let pool = null;
let connected = false;

function getPool() {
  if (!pool && process.env.DATABASE_URL) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL?.includes('neon') || process.env.DATABASE_URL?.includes('railway')
        ? { rejectUnauthorized: false }
        : false,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
    });
  }
  return pool;
}

async function query(text, params) {
  if (!connected) return { rows: [] };
  return getPool().query(text, params);
}

async function init(retries = 3) {
  const p = getPool();
  if (!p) {
    logger.warn('No DATABASE_URL set — running without persistence');
    return;
  }

  for (let i = 1; i <= retries; i++) {
    try {
      await p.query('SELECT 1');
      logger.info(`Database connected (attempt ${i})`);
      connected = true;
      break;
    } catch (err) {
      logger.warn(`DB connection attempt ${i}/${retries} failed: ${err.message}`);
      if (i === retries) throw err;
      await new Promise(r => setTimeout(r, 3000 * i));
    }
  }

  await p.query(`
    CREATE TABLE IF NOT EXISTS known_listings (
      id SERIAL PRIMARY KEY,
      exchange TEXT NOT NULL,
      symbol TEXT NOT NULL,
      market_type TEXT DEFAULT 'spot',
      detected_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(exchange, symbol, market_type)
    );

    CREATE TABLE IF NOT EXISTS signals (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      direction TEXT,
      entry_low DOUBLE PRECISION,
      entry_high DOUBLE PRECISION,
      current_price DOUBLE PRECISION,
      tp1 DOUBLE PRECISION, tp2 DOUBLE PRECISION, tp3 DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION,
      confidence INTEGER,
      catalyst TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      hit_tp1 BOOLEAN DEFAULT FALSE,
      hit_tp2 BOOLEAN DEFAULT FALSE,
      hit_tp3 BOOLEAN DEFAULT FALSE,
      hit_sl BOOLEAN DEFAULT FALSE,
      closed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS whale_txs (
      id SERIAL PRIMARY KEY,
      chain TEXT,
      tx_hash TEXT UNIQUE,
      token_symbol TEXT,
      amount DOUBLE PRECISION,
      usd_value DOUBLE PRECISION,
      from_addr TEXT,
      to_addr TEXT,
      detected_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS market_snapshots (
      id SERIAL PRIMARY KEY,
      exchange TEXT,
      symbol TEXT,
      price DOUBLE PRECISION,
      volume_24h DOUBLE PRECISION,
      change_24h DOUBLE PRECISION,
      timestamp TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS oi_snapshots (
      id SERIAL PRIMARY KEY,
      exchange TEXT,
      symbol TEXT,
      open_interest DOUBLE PRECISION,
      oi_change DOUBLE PRECISION,
      price DOUBLE PRECISION,
      price_change DOUBLE PRECISION,
      interpretation TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dex_alerts (
      id SERIAL PRIMARY KEY,
      symbol TEXT,
      chain TEXT,
      dex TEXT,
      price DOUBLE PRECISION,
      volume_24h DOUBLE PRECISION,
      price_change_24h DOUBLE PRECISION,
      price_change_1h DOUBLE PRECISION,
      liquidity DOUBLE PRECISION,
      buy_ratio TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS intel_briefs (
      id SERIAL PRIMARY KEY,
      total_mcap DOUBLE PRECISION,
      total_volume DOUBLE PRECISION,
      btc_dominance DOUBLE PRECISION,
      mcap_change_24h DOUBLE PRECISION,
      stablecoin_data JSONB,
      oi_summary JSONB,
      dex_summary JSONB,
      funding_summary JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS alert_log (
      id SERIAL PRIMARY KEY,
      alert_type TEXT NOT NULL,
      symbol TEXT,
      data JSONB,
      message TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_snapshots_symbol_time ON market_snapshots(symbol, timestamp);
    CREATE INDEX IF NOT EXISTS idx_signals_closed ON signals(closed_at);
    CREATE INDEX IF NOT EXISTS idx_oi_symbol_time ON oi_snapshots(symbol, created_at);
    CREATE INDEX IF NOT EXISTS idx_dex_time ON dex_alerts(created_at);
    CREATE INDEX IF NOT EXISTS idx_alert_log_type ON alert_log(alert_type, created_at);

    CREATE TABLE IF NOT EXISTS spot_signals (
      id SERIAL PRIMARY KEY,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      score INTEGER,
      price DOUBLE PRECISION,
      tp1 DOUBLE PRECISION,
      tp2 DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION,
      confluence JSONB,
      price_1h DOUBLE PRECISION,
      price_4h DOUBLE PRECISION,
      price_12h DOUBLE PRECISION,
      price_24h DOUBLE PRECISION,
      pnl_1h DOUBLE PRECISION,
      pnl_4h DOUBLE PRECISION,
      pnl_12h DOUBLE PRECISION,
      pnl_24h DOUBLE PRECISION,
      outcome TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_spot_signals_time ON spot_signals(created_at);

    CREATE TABLE IF NOT EXISTS pump_signals (
      id SERIAL PRIMARY KEY,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'short',
      score INTEGER,
      exhaustion_score INTEGER,
      pump_pct DOUBLE PRECISION,
      oi_change DOUBLE PRECISION,
      funding_rate DOUBLE PRECISION,
      funding_bias TEXT,
      rsi_5m DOUBLE PRECISION,
      price DOUBLE PRECISION,
      tp1 DOUBLE PRECISION,
      tp2 DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION,
      confluence JSONB,
      price_1h DOUBLE PRECISION,
      price_4h DOUBLE PRECISION,
      price_12h DOUBLE PRECISION,
      price_24h DOUBLE PRECISION,
      pnl_1h DOUBLE PRECISION,
      pnl_4h DOUBLE PRECISION,
      pnl_12h DOUBLE PRECISION,
      pnl_24h DOUBLE PRECISION,
      outcome TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pump_signals_time ON pump_signals(created_at);

    CREATE TABLE IF NOT EXISTS pump_autotrade (
      id INTEGER PRIMARY KEY,
      config JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Paper-only test: longs on no-spot pump coins that already ran hard (engine/pumpRunnerPaper.js)
    CREATE TABLE IF NOT EXISTS pump_runner_paper (
      id SERIAL PRIMARY KEY,
      signal_id INTEGER UNIQUE NOT NULL,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      entry_at TIMESTAMPTZ NOT NULL,
      position_usd DOUBLE PRECISION NOT NULL,
      run7d DOUBLE PRECISION,
      status TEXT NOT NULL DEFAULT 'open',
      hit INTEGER NOT NULL DEFAULT 0,
      rem DOUBLE PRECISION NOT NULL DEFAULT 1,
      realized_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
      stop_pct DOUBLE PRECISION NOT NULL DEFAULT -8,
      last_candle BIGINT,
      close_reason TEXT,
      exit_price DOUBLE PRECISION,
      pnl_usd DOUBLE PRECISION,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Paper-only lab: the same runner long, bought at market the moment the signal goes out instead of at ✅ ENTER.
    -- signal_price = price the scanner saw; entry_price = live price when the paper long opened (measures the delay).
    CREATE TABLE IF NOT EXISTS pump_runner_signal (
      id SERIAL PRIMARY KEY,
      signal_id INTEGER UNIQUE NOT NULL,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      entry_at TIMESTAMPTZ NOT NULL,
      position_usd DOUBLE PRECISION NOT NULL,
      run7d DOUBLE PRECISION,
      signal_price DOUBLE PRECISION,
      status TEXT NOT NULL DEFAULT 'open',
      hit INTEGER NOT NULL DEFAULT 0,
      rem DOUBLE PRECISION NOT NULL DEFAULT 1,
      realized_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
      stop_pct DOUBLE PRECISION NOT NULL DEFAULT -8,
      last_candle BIGINT,
      close_reason TEXT,
      exit_price DOUBLE PRECISION,
      pnl_usd DOUBLE PRECISION,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Paper-only lab: the 7-day-run switch on no-spot pump coins (engine/pumpSwitchPaper.js). side = 'long' | 'short';
    -- run7d = closed-candle 7-day run that picked the side, run7d_live = the bot's own reading at the signal
    CREATE TABLE IF NOT EXISTS pump_switch_paper (
      id SERIAL PRIMARY KEY,
      signal_id INTEGER UNIQUE NOT NULL,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      side TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      entry_at TIMESTAMPTZ NOT NULL,
      position_usd DOUBLE PRECISION NOT NULL,
      run7d DOUBLE PRECISION,
      run7d_live DOUBLE PRECISION,
      signal_price DOUBLE PRECISION,
      status TEXT NOT NULL DEFAULT 'open',
      hit INTEGER NOT NULL DEFAULT 0,
      rem DOUBLE PRECISION NOT NULL DEFAULT 1,
      realized_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
      stop_pct DOUBLE PRECISION NOT NULL DEFAULT -8,
      best_pct DOUBLE PRECISION,
      tp1_pct DOUBLE PRECISION,
      be_at_pct DOUBLE PRECISION,
      be_stop_pct DOUBLE PRECISION,
      last_candle BIGINT,
      close_reason TEXT,
      exit_price DOUBLE PRECISION,
      pnl_usd DOUBLE PRECISION,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Paper-only record of the real trades a 📅 day off skipped (engine/pumpDayOffPaper.js): kind = 'exhaust' (pump
    -- short at its ENTER) | 'switch' (at its signal); day = the UTC weekday that was off. Same columns as the switch lab.
    CREATE TABLE IF NOT EXISTS pump_dayoff_paper (
      id SERIAL PRIMARY KEY,
      signal_id INTEGER UNIQUE NOT NULL,
      kind TEXT NOT NULL,
      day TEXT,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      side TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      entry_at TIMESTAMPTZ NOT NULL,
      position_usd DOUBLE PRECISION NOT NULL,
      signal_price DOUBLE PRECISION,
      status TEXT NOT NULL DEFAULT 'open',
      hit INTEGER NOT NULL DEFAULT 0,
      rem DOUBLE PRECISION NOT NULL DEFAULT 1,
      realized_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
      stop_pct DOUBLE PRECISION NOT NULL DEFAULT -8,
      best_pct DOUBLE PRECISION,
      tp1_pct DOUBLE PRECISION,
      be_at_pct DOUBLE PRECISION,
      be_stop_pct DOUBLE PRECISION,
      last_candle BIGINT,
      close_reason TEXT,
      exit_price DOUBLE PRECISION,
      pnl_usd DOUBLE PRECISION,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Paper-only lab: shorts at the New York close under a 15m order block that held (engine/nyCloseLab.js). day = the New
    -- York date; rem_log = [[candle, share still open], …] for the funding; pnl_usd has fees and funding in it.
    CREATE TABLE IF NOT EXISTS pump_nyclose_paper (
      id SERIAL PRIMARY KEY,
      day TEXT NOT NULL,
      signal_id INTEGER,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      side TEXT NOT NULL DEFAULT 'short',
      entry_price DOUBLE PRECISION NOT NULL,
      entry_at TIMESTAMPTZ NOT NULL,
      position_usd DOUBLE PRECISION NOT NULL,
      box_top DOUBLE PRECISION,
      box_bot DOUBLE PRECISION,
      box_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'open',
      hit INTEGER NOT NULL DEFAULT 0,
      rem DOUBLE PRECISION NOT NULL DEFAULT 1,
      realized_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
      stop_pct DOUBLE PRECISION NOT NULL DEFAULT -8,
      best_pct DOUBLE PRECISION,
      tp1_pct DOUBLE PRECISION,
      be_at_pct DOUBLE PRECISION,
      be_stop_pct DOUBLE PRECISION,
      last_candle BIGINT,
      rem_log JSONB,
      funding_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
      funding_ok BOOLEAN,
      close_reason TEXT,
      exit_price DOUBLE PRECISION,
      pnl_usd DOUBLE PRECISION,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (day, symbol)
    );
    -- One row per New York day the lab checked: how many coins, and why each was taken or left
    CREATE TABLE IF NOT EXISTS pump_nyclose_runs (
      day TEXT PRIMARY KEY,
      checked INTEGER NOT NULL,
      opened INTEGER NOT NULL,
      detail JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- No-spot pumps the switch left out (closed-candle 7-day run outside its long / short zones): not posted, not traded
    -- and not in pump_signals. One row per coin per UTC day, for the desk's Watchlist → Bot coins.
    CREATE TABLE IF NOT EXISTS pump_unposted (
      id SERIAL PRIMARY KEY,
      symbol TEXT NOT NULL,
      exchange TEXT,
      price DOUBLE PRECISION,
      pump_pct DOUBLE PRECISION,
      run7d DOUBLE PRECISION,
      reason TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pump_unposted_time ON pump_unposted(created_at);

    CREATE TABLE IF NOT EXISTS manual_prefs (
      telegram_id BIGINT PRIMARY KEY,
      prefs JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS manual_orders (
      id SERIAL PRIMARY KEY,
      chat_id BIGINT NOT NULL,
      symbol TEXT NOT NULL,
      config JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS trade_skips (
      id SERIAL PRIMARY KEY,
      symbol TEXT NOT NULL,
      direction TEXT,
      score INTEGER,
      price NUMERIC,
      block_reason TEXT NOT NULL,
      block_stage TEXT,
      source TEXT,
      onchain_data JSONB,
      price_1h NUMERIC,
      price_4h NUMERIC,
      best_price NUMERIC,
      worst_price NUMERIC,
      would_hit_tp1 BOOLEAN,
      would_hit_sl BOOLEAN,
      outcome TEXT,
      checked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_trade_skips_symbol ON trade_skips(symbol, created_at);
    CREATE INDEX IF NOT EXISTS idx_trade_skips_reason ON trade_skips(block_reason, created_at);

    CREATE TABLE IF NOT EXISTS trades (
      id SERIAL PRIMARY KEY,
      signal_id INTEGER,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      direction TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'paper',
      entry_price DOUBLE PRECISION NOT NULL,
      quantity DOUBLE PRECISION,
      position_size DOUBLE PRECISION,
      leverage INTEGER DEFAULT 5,
      tp1 DOUBLE PRECISION, tp2 DOUBLE PRECISION, tp3 DOUBLE PRECISION,
      tp4 DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION,
      original_stop_loss DOUBLE PRECISION,
      invalidation DOUBLE PRECISION,
      hit_tp1 BOOLEAN DEFAULT FALSE,
      hit_tp2 BOOLEAN DEFAULT FALSE,
      hit_tp3 BOOLEAN DEFAULT FALSE,
      dca_stage INTEGER DEFAULT 1,
      dca_qty_2 DOUBLE PRECISION,
      dca_qty_3 DOUBLE PRECISION,
      dca_price_2 DOUBLE PRECISION,
      dca_price_3 DOUBLE PRECISION,
      dca_filled_2 BOOLEAN DEFAULT FALSE,
      dca_filled_3 BOOLEAN DEFAULT FALSE,
      exit_price DOUBLE PRECISION,
      pnl_pct DOUBLE PRECISION,
      pnl_usd DOUBLE PRECISION,
      close_reason TEXT,
      status TEXT DEFAULT 'open',
      order_id TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status);

    CREATE TABLE IF NOT EXISTS bot_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      config JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      CHECK (id = 1)
    );

    CREATE TABLE IF NOT EXISTS bot_users (
      telegram_id BIGINT PRIMARY KEY,
      username TEXT,
      role TEXT DEFAULT 'trader',
      status TEXT DEFAULT 'pending',
      paper_follow BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      granted_at TIMESTAMPTZ,
      granted_by BIGINT
    );

    CREATE TABLE IF NOT EXISTS user_paper_trades (
      id SERIAL PRIMARY KEY,
      telegram_id BIGINT NOT NULL,
      signal_id BIGINT,
      symbol TEXT NOT NULL,
      exchange TEXT NOT NULL,
      direction TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      position_size DOUBLE PRECISION DEFAULT 100,
      tp1 DOUBLE PRECISION, tp2 DOUBLE PRECISION, tp3 DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION,
      original_stop_loss DOUBLE PRECISION,
      hit_tp1 BOOLEAN DEFAULT FALSE,
      hit_tp2 BOOLEAN DEFAULT FALSE,
      exit_price DOUBLE PRECISION,
      realized_pnl_usd DOUBLE PRECISION DEFAULT 0,
      pnl_pct DOUBLE PRECISION,
      pnl_usd DOUBLE PRECISION,
      close_reason TEXT,
      status TEXT DEFAULT 'open',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_upt_status ON user_paper_trades(telegram_id, status);
    CREATE INDEX IF NOT EXISTS idx_bot_users_status ON bot_users(status);
  `);

  // Add new columns to existing trades table (safe — IF NOT EXISTS not available for columns, so catch errors)
  const newCols = [
    ['tp4', 'DOUBLE PRECISION'],
    ['original_stop_loss', 'DOUBLE PRECISION'],
    ['invalidation', 'DOUBLE PRECISION'],
    ['hit_tp3', 'BOOLEAN DEFAULT FALSE'],
    ['dca_stage', 'INTEGER DEFAULT 1'],
    ['dca_qty_2', 'DOUBLE PRECISION'],
    ['dca_qty_3', 'DOUBLE PRECISION'],
    ['dca_price_2', 'DOUBLE PRECISION'],
    ['dca_price_3', 'DOUBLE PRECISION'],
    ['dca_filled_2', 'BOOLEAN DEFAULT FALSE'],
    ['dca_filled_3', 'BOOLEAN DEFAULT FALSE'],
    ['realized_pnl', 'DOUBLE PRECISION DEFAULT 0'],
    ['peak_price', 'DOUBLE PRECISION'],
    ['atr', 'DOUBLE PRECISION'],
    ['source', "TEXT DEFAULT 'main'"],
    ['onchain_context', 'JSONB'],
  ];
  for (const [col, type] of newCols) {
    try { await p.query(`ALTER TABLE trades ADD COLUMN ${col} ${type}`); } catch (e) { /* already exists */ }
  }

  // Signal outcome tracking: path stats from exchange candles, not just point-in-time snapshots
  const signalTrackingCols = [
    ['max_gain_pct', 'DOUBLE PRECISION'],
    ['max_gain_hours', 'DOUBLE PRECISION'],
    ['max_drawdown_pct', 'DOUBLE PRECISION'],
    ['drawdown_before_peak_pct', 'DOUBLE PRECISION'],
    ['tp_sl_result', 'TEXT'],
    ['tp_sl_hours', 'DOUBLE PRECISION'],
    ['tracking_exchange', 'TEXT'],
    ['tracked_at', 'TIMESTAMPTZ'],
  ];
  for (const table of ['spot_signals', 'pump_signals']) {
    for (const [col, type] of signalTrackingCols) {
      await p.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${col} ${type}`);
    }
  }
  // Follow-up watcher state, so an active watch survives redeploys/restarts
  await p.query('ALTER TABLE pump_signals ADD COLUMN IF NOT EXISTS watch_state JSONB');
  // Channel trade updates (TP / stop replies under the post), so a tracked entry survives redeploys/restarts
  await p.query('ALTER TABLE pump_signals ADD COLUMN IF NOT EXISTS channel_track JSONB');
  // 🎯 WEAK sweep-entry wait (auto-trader), so a wait survives redeploys/restarts
  await p.query('ALTER TABLE pump_signals ADD COLUMN IF NOT EXISTS sweep_state JSONB');
  // What the auto-trader did with the signal (opened / skipped and the rule's reason), for the desk's Watchlist → Bot coins
  await p.query('ALTER TABLE pump_signals ADD COLUMN IF NOT EXISTS auto_state JSONB');
  // TP1 each paper runner long opened with (the long's TP1 choice in /autopump); null = the plan's +6%
  for (const table of ['pump_runner_paper', 'pump_runner_signal']) {
    await p.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS tp1_pct DOUBLE PRECISION`);
  }

  // Add new columns to bot_users for per-user paper config
  const userCols = [
    ['paper_size', 'DOUBLE PRECISION DEFAULT 100'],
    ['paper_leverage', 'INTEGER DEFAULT 20'],
    ['onchain_follow', 'BOOLEAN DEFAULT FALSE'],
    ['onchain_min_score', 'INTEGER DEFAULT 45'],
    ['max_positions', 'INTEGER DEFAULT 5'],
    ['daily_loss_limit', 'DOUBLE PRECISION DEFAULT 100'],
    ['per_trade_loss', 'DOUBLE PRECISION DEFAULT 20'],
    ['paper_balance', 'DOUBLE PRECISION DEFAULT 1000'],
    ['swing_follow', 'BOOLEAN DEFAULT FALSE'],
    ['swing_min_score', 'INTEGER DEFAULT 60'],
    ['disabled_exchanges', "TEXT DEFAULT '[]'"],
  ];
  for (const [col, type] of userCols) {
    try { await p.query(`ALTER TABLE bot_users ADD COLUMN ${col} ${type}`); } catch (e) { /* already exists */ }
  }

  // Add new columns to user_paper_trades for full trade management
  const uptCols = [
    ['tp4', 'DOUBLE PRECISION'],
    ['hit_tp3', 'BOOLEAN DEFAULT FALSE'],
    ['leverage', 'INTEGER DEFAULT 1'],
    ['quantity', 'DOUBLE PRECISION'],
    ['atr', 'DOUBLE PRECISION'],
    ['invalidation', 'DOUBLE PRECISION'],
    ['peak_price', 'DOUBLE PRECISION'],
    ['source', "TEXT DEFAULT 'signal'"],
    ['onchain_context', 'JSONB'],
  ];
  for (const [col, type] of uptCols) {
    try { await p.query(`ALTER TABLE user_paper_trades ADD COLUMN ${col} ${type}`); } catch (e) { /* already exists */ }
  }

  logger.info('Database tables ready');
}

async function isKnownListing(exchange, symbol, marketType) {
  const { rows } = await query('SELECT 1 FROM known_listings WHERE exchange=$1 AND symbol=$2 AND market_type=$3', [exchange, symbol, marketType]);
  return rows.length > 0;
}

async function addListing(exchange, symbol, marketType) {
  await query('INSERT INTO known_listings (exchange, symbol, market_type) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [exchange, symbol, marketType]);
}

async function saveSignal(signal) {
  const { rows } = await query(
    `INSERT INTO signals (type, symbol, exchange, direction, entry_low, entry_high, current_price, tp1, tp2, tp3, stop_loss, confidence, catalyst)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [signal.type, signal.symbol, signal.exchange, signal.direction, signal.entryLow, signal.entryHigh, signal.currentPrice, signal.tp1, signal.tp2, signal.tp3, signal.stopLoss, signal.confidence, signal.catalyst]
  );
  return rows[0];
}

async function getActiveSignals() {
  const { rows } = await query('SELECT * FROM signals WHERE closed_at IS NULL ORDER BY created_at DESC LIMIT 20');
  return rows;
}

async function saveWhaleTx(tx) {
  await query(
    'INSERT INTO whale_txs (chain, tx_hash, token_symbol, amount, usd_value, from_addr, to_addr) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
    [tx.chain, tx.txHash, tx.symbol, tx.amount, tx.usdValue, tx.from, tx.to]
  );
}

async function saveSnapshot(exchange, symbol, price, volume, change) {
  await query('INSERT INTO market_snapshots (exchange, symbol, price, volume_24h, change_24h) VALUES ($1,$2,$3,$4,$5)', [exchange, symbol, price, volume, change]);
}

async function getRecentSnapshots(symbol, hours = 24) {
  const { rows } = await query(`SELECT * FROM market_snapshots WHERE symbol=$1 AND timestamp > NOW() - INTERVAL '${hours} hours' ORDER BY timestamp`, [symbol]);
  return rows;
}

async function updateSignalHit(id, field) {
  await query(`UPDATE signals SET ${field} = TRUE WHERE id = $1`, [id]);
}

async function closeSignal(id) {
  await query('UPDATE signals SET closed_at = NOW() WHERE id = $1', [id]);
}

async function getClosedSignals(limit = 20) {
  const { rows } = await query('SELECT * FROM signals WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT $1', [limit]);
  return rows;
}

async function getAllSignals(limit = 50) {
  const { rows } = await query('SELECT * FROM signals ORDER BY created_at DESC LIMIT $1', [limit]);
  return rows;
}

async function getSignalStats() {
  const { rows } = await query(`
    SELECT
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE hit_tp1) as tp1_hit,
      COUNT(*) FILTER (WHERE hit_tp2) as tp2_hit,
      COUNT(*) FILTER (WHERE hit_sl) as sl_hit
    FROM signals
  `);
  if (!rows.length) return { total: 0, tp1Hit: 0, tp2Hit: 0, slHit: 0, winRate: '0' };
  const s = rows[0];
  return { total: +s.total, tp1Hit: +s.tp1_hit, tp2Hit: +s.tp2_hit, slHit: +s.sl_hit, winRate: s.total > 0 ? ((s.tp1_hit / s.total) * 100).toFixed(1) : '0' };
}

async function saveOISnapshot(oi) {
  await query(
    'INSERT INTO oi_snapshots (exchange, symbol, open_interest, oi_change, price, price_change, interpretation) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [oi.exchange, oi.symbol, oi.openInterest, parseFloat(oi.oiChange), oi.price, oi.priceChange, oi.interpretation]
  );
}

async function saveDexAlert(token) {
  await query(
    'INSERT INTO dex_alerts (symbol, chain, dex, price, volume_24h, price_change_24h, price_change_1h, liquidity, buy_ratio) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [token.symbol, token.chain, token.dex, token.priceUsd, token.volume24h, token.priceChange24h, token.priceChange1h, token.liquidity, token.buyRatio]
  );
}

async function saveIntelBrief(brief) {
  await query(
    'INSERT INTO intel_briefs (total_mcap, total_volume, btc_dominance, mcap_change_24h, stablecoin_data, oi_summary, dex_summary, funding_summary) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [brief.totalMcap, brief.totalVolume, brief.btcDominance, brief.mcapChange, JSON.stringify(brief.stablecoins), JSON.stringify(brief.oiData), JSON.stringify(brief.dexData), JSON.stringify(brief.fundingData)]
  );
}

async function logSpotSignal(symbol, data) {
  await query(
    `INSERT INTO spot_signals (symbol, direction, score, price, tp1, tp2, stop_loss, confluence)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [symbol, data.direction, data.score, data.price, data.tp1 || null, data.tp2 || null,
     data.stopLoss || null, JSON.stringify(data.confluence)]
  );
}

const TRACKED_SIGNAL_TABLES = new Set(['spot_signals', 'pump_signals']);
const SIGNAL_TRACKING_FIELDS = new Set([
  'price_1h', 'price_4h', 'price_12h', 'price_24h', 'pnl_1h', 'pnl_4h', 'pnl_12h', 'pnl_24h', 'outcome',
  'max_gain_pct', 'max_gain_hours', 'max_drawdown_pct', 'drawdown_before_peak_pct',
  'tp_sl_result', 'tp_sl_hours', 'tracking_exchange', 'tracked_at',
]);

// Signals whose 24h result isn't final yet (older ones kept for backfill)
async function getSignalsToTrack(table) {
  if (!TRACKED_SIGNAL_TABLES.has(table)) throw new Error(`Not a tracked signal table: ${table}`);
  const { rows } = await query(
    `SELECT id, symbol, direction, price, tp1, tp2, stop_loss, confluence->>'exchange' AS exchange, created_at
     FROM ${table}
     WHERE outcome IS NULL AND created_at > NOW() - INTERVAL '14 days' AND created_at < NOW() - INTERVAL '10 minutes'
     ORDER BY created_at`
  );
  return rows;
}

async function saveSignalTracking(table, id, fields) {
  if (!TRACKED_SIGNAL_TABLES.has(table)) throw new Error(`Not a tracked signal table: ${table}`);
  const cols = Object.keys(fields).filter(k => SIGNAL_TRACKING_FIELDS.has(k));
  if (!cols.length) return;
  await query(
    `UPDATE ${table} SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1}`,
    [...cols.map(c => fields[c]), id]
  );
}

async function getManualPrefs(telegramId) {
  const { rows } = await query('SELECT prefs FROM manual_prefs WHERE telegram_id = $1', [telegramId]);
  return rows[0]?.prefs || null;
}

async function saveManualPrefs(telegramId, prefs) {
  await query(
    `INSERT INTO manual_prefs (telegram_id, prefs, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (telegram_id) DO UPDATE SET prefs = EXCLUDED.prefs, updated_at = NOW()`,
    [telegramId, JSON.stringify(prefs)]
  );
}

async function saveManualOrder(chatId, symbol, cfg) {
  const { rows } = await query(
    'INSERT INTO manual_orders (chat_id, symbol, config) VALUES ($1, $2, $3) RETURNING id',
    [chatId, symbol, JSON.stringify(cfg)]
  );
  return rows[0].id;
}

async function getPendingManualOrders() {
  const { rows } = await query("SELECT * FROM manual_orders WHERE status = 'pending' ORDER BY created_at");
  return rows;
}

// Change fields of a waiting order's saved config (e.g. its stop from the dashboard). False if it is no longer pending.
async function updateManualOrderConfig(id, patch) {
  const { rowCount } = await query(
    "UPDATE manual_orders SET config = config || $2::jsonb WHERE id = $1 AND status = 'pending'",
    [id, JSON.stringify(patch)]
  );
  return rowCount > 0;
}

async function setManualOrderStatus(id, status) {
  const { rowCount } = await query(
    "UPDATE manual_orders SET status = $1, closed_at = NOW() WHERE id = $2 AND status = 'pending'",
    [status, id]
  );
  return rowCount > 0;
}

async function logPumpSignal(symbol, data) {
  const { rows } = await query(
    `INSERT INTO pump_signals (symbol, direction, score, exhaustion_score, pump_pct, oi_change, funding_rate, funding_bias, rsi_5m, price, tp1, tp2, stop_loss, confluence)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [symbol, data.direction || 'short', data.score, data.exhaustionScore, data.pumpPct,
     data.oiChange, data.fundingRate, data.fundingBias, data.rsi5m,
     data.price, data.tp1 || null, data.tp2 || null, data.stopLoss || null,
     JSON.stringify(data.confluence)]
  );
  return rows[0]?.id ?? null;
}

async function getPumpAutoConfig() {
  const { rows } = await query('SELECT config FROM pump_autotrade WHERE id = 1');
  return rows[0]?.config || null;
}

async function savePumpAutoConfig(config) {
  await query(
    `INSERT INTO pump_autotrade (id, config, updated_at) VALUES (1, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
    [JSON.stringify(config)]
  );
}

// Merge only the changed keys into the stored config (atomic), so a stale in-memory copy can never
// overwrite another setting — e.g. a "daily stop" tap undoing "Turn ON". Returns the merged config.
async function mergePumpAutoConfig(changes, defaults = {}) {
  const { rows } = await query(
    `INSERT INTO pump_autotrade (id, config, updated_at) VALUES (1, $2::jsonb || $1::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET config = pump_autotrade.config || $1::jsonb, updated_at = NOW()
     RETURNING config`,
    [JSON.stringify(changes), JSON.stringify(defaults)]
  );
  return rows[0]?.config || null;
}

async function savePumpWatch(id, state) {
  await query('UPDATE pump_signals SET watch_state = $1 WHERE id = $2', [JSON.stringify(state), id]);
}

// Watches still running (status watching) for signals young enough to matter
async function getActivePumpWatches(maxAgeMinutes) {
  const { rows } = await query(
    `SELECT id, symbol, created_at, watch_state FROM pump_signals
     WHERE watch_state->>'status' = 'watching' AND created_at > NOW() - ($1 || ' minutes')::interval
     ORDER BY created_at`,
    [String(maxAgeMinutes)]
  );
  return rows;
}

async function saveSweepWait(id, state) {
  await query('UPDATE pump_signals SET sweep_state = $1 WHERE id = $2', [JSON.stringify(state), id]);
}

// 🎯 sweep waits still running, for signals young enough to matter
async function getActiveSweepWaits(maxAgeMinutes) {
  const { rows } = await query(
    `SELECT id, symbol, sweep_state FROM pump_signals
     WHERE sweep_state->>'status' = 'waiting' AND created_at > NOW() - ($1 || ' minutes')::interval
     ORDER BY created_at`,
    [String(maxAgeMinutes)]
  );
  return rows;
}

async function savePumpAuto(id, state) {
  await query('UPDATE pump_signals SET auto_state = $1 WHERE id = $2', [JSON.stringify(state), id]);
}

// A no-spot pump the switch left out; once per coin per UTC day (the scanner's in-memory guard is lost on a restart)
async function logPumpUnposted(symbol, d) {
  await query(
    `INSERT INTO pump_unposted (symbol, exchange, price, pump_pct, run7d, reason)
     SELECT $1, $2, $3, $4, $5, $6
      WHERE NOT EXISTS (SELECT 1 FROM pump_unposted WHERE symbol = $1 AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`,
    [symbol, d.exchange || null, d.price ?? null, d.pumpPct ?? null, d.run7d ?? null, d.reason || null]
  );
}

async function saveChannelTrack(id, state) {
  await query('UPDATE pump_signals SET channel_track = $1 WHERE id = $2', [JSON.stringify(state), id]);
}

// Channel trade trackers still open, for signals young enough to matter (2h watch + 48h hold)
async function getOpenChannelTracks(maxAgeHours) {
  const { rows } = await query(
    `SELECT id, symbol, channel_track FROM pump_signals
     WHERE channel_track->>'status' = 'open' AND created_at > NOW() - ($1 || ' hours')::interval
     ORDER BY created_at`,
    [String(maxAgeHours)]
  );
  return rows;
}


async function logAlert(alertType, symbol, data, message) {
  await query(
    'INSERT INTO alert_log (alert_type, symbol, data, message) VALUES ($1,$2,$3,$4)',
    [alertType, symbol, JSON.stringify(data), message]
  );
}

async function logSkip(symbol, data) {
  await query(
    'INSERT INTO trade_skips (symbol, direction, score, price, block_reason, block_stage, source, onchain_data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [
      symbol,
      data.direction || null,
      data.score || null,
      data.price || null,
      data.blockReason,
      data.blockStage || null,
      data.source || null,
      JSON.stringify(data.onchainData || {}),
    ]
  );
}

async function getUncheckedSkips() {
  const { rows } = await query(
    `SELECT id, symbol, direction, score, price, onchain_data, created_at
     FROM trade_skips
     WHERE checked_at IS NULL AND created_at < NOW() - INTERVAL '1 hour'
     ORDER BY created_at ASC LIMIT 50`
  );
  return rows;
}

async function updateSkipOutcome(id, data) {
  await query(
    `UPDATE trade_skips SET price_1h=$1, price_4h=$2, best_price=$3, worst_price=$4,
     would_hit_tp1=$5, would_hit_sl=$6, outcome=$7, checked_at=NOW() WHERE id=$8`,
    [data.price1h, data.price4h, data.bestPrice, data.worstPrice,
     data.wouldHitTp1, data.wouldHitSl, data.outcome, id]
  );
}

async function getAnalysisData(days = 7) {
  const interval = `${days} days`;

  const [signals, oi, dex, alerts, briefs] = await Promise.all([
    query(`SELECT * FROM signals WHERE created_at > NOW() - INTERVAL '${interval}' ORDER BY created_at`),
    query(`SELECT * FROM oi_snapshots WHERE created_at > NOW() - INTERVAL '${interval}' ORDER BY created_at`),
    query(`SELECT * FROM dex_alerts WHERE created_at > NOW() - INTERVAL '${interval}' ORDER BY created_at`),
    query(`SELECT alert_type, symbol, COUNT(*) as count FROM alert_log WHERE created_at > NOW() - INTERVAL '${interval}' GROUP BY alert_type, symbol ORDER BY count DESC`),
    query(`SELECT * FROM intel_briefs WHERE created_at > NOW() - INTERVAL '${interval}' ORDER BY created_at`),
  ]);

  // Signal performance breakdown by type
  const signalsByType = {};
  for (const s of signals.rows) {
    if (!signalsByType[s.type]) signalsByType[s.type] = { total: 0, tp1: 0, tp2: 0, tp3: 0, sl: 0 };
    signalsByType[s.type].total++;
    if (s.hit_tp1) signalsByType[s.type].tp1++;
    if (s.hit_tp2) signalsByType[s.type].tp2++;
    if (s.hit_tp3) signalsByType[s.type].tp3++;
    if (s.hit_sl) signalsByType[s.type].sl++;
  }

  // OI accuracy: did OI signals correctly predict direction?
  const oiAccuracy = { correct: 0, wrong: 0, total: oi.rows.length };

  // Most alerted tokens
  const topTokens = alerts.rows.slice(0, 10);

  // DEX → CEX conversion: tokens that appeared in DEX alerts AND later in signals
  const dexSymbols = new Set(dex.rows.map(d => d.symbol));
  const signalSymbols = new Set(signals.rows.map(s => s.symbol));
  const dexToCex = [...dexSymbols].filter(s => signalSymbols.has(s));

  // Market condition trends from briefs
  const mcapTrend = briefs.rows.length >= 2
    ? ((briefs.rows[briefs.rows.length - 1].total_mcap - briefs.rows[0].total_mcap) / briefs.rows[0].total_mcap * 100).toFixed(2)
    : null;

  return {
    period: `${days} days`,
    signals: { total: signals.rows.length, byType: signalsByType, raw: signals.rows },
    oi: { total: oi.rows.length, accuracy: oiAccuracy, snapshots: oi.rows },
    dex: { total: dex.rows.length, alerts: dex.rows, convertedToCex: dexToCex },
    alertLog: topTokens,
    briefs: { count: briefs.rows.length, mcapTrend },
  };
}

async function saveTrade(trade) {
  const { rows } = await query(
    `INSERT INTO trades (signal_id, symbol, exchange, direction, mode, entry_price, quantity, position_size, leverage, tp1, tp2, tp3, tp4, stop_loss, original_stop_loss, invalidation, dca_stage, dca_qty_2, dca_qty_3, dca_price_2, dca_price_3, order_id, status, peak_price, atr, source, onchain_context)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) RETURNING id`,
    [trade.signalId, trade.symbol, trade.exchange, trade.direction, trade.mode, trade.entryPrice, trade.quantity, trade.positionSize, trade.leverage, trade.tp1, trade.tp2, trade.tp3, trade.tp4 || null, trade.stopLoss, trade.originalStopLoss || trade.stopLoss, trade.invalidation || null, trade.dcaStage || 1, trade.dcaQty2 || null, trade.dcaQty3 || null, trade.dcaPrice2 || null, trade.dcaPrice3 || null, trade.orderId || null, 'open', trade.entryPrice, trade.atr || null, trade.source || 'main', trade.onchainContext ? JSON.stringify(trade.onchainContext) : null]
  );
  return rows[0];
}

async function getOpenTrades(source) {
  if (source) {
    const { rows } = await query("SELECT * FROM trades WHERE status = 'open' AND source = $1 ORDER BY created_at DESC", [source]);
    return rows;
  }
  const { rows } = await query("SELECT * FROM trades WHERE status = 'open' ORDER BY created_at DESC");
  return rows;
}

async function updateTradeHit(id, field) {
  await query(`UPDATE trades SET ${field} = TRUE WHERE id = $1`, [id]);
}

async function closeTrade(id, exitPrice, pnlPct, pnlUsd, reason) {
  await query(
    'UPDATE trades SET status=$1, exit_price=$2, pnl_pct=$3, pnl_usd=$4, close_reason=$5, closed_at=NOW() WHERE id=$6',
    ['closed', exitPrice, pnlPct, pnlUsd, reason, id]
  );
}

async function updateTradeStopLoss(id, newSL) {
  await query('UPDATE trades SET stop_loss = $1 WHERE id = $2', [newSL, id]);
}

async function updateTradePeakPrice(id, peakPrice) {
  await query('UPDATE trades SET peak_price = $1 WHERE id = $2', [peakPrice, id]);
}

async function updateTradePartialClose(id, newQty, newPositionSize, realizedPnl) {
  await query(
    'UPDATE trades SET quantity = $1, position_size = $2, realized_pnl = COALESCE(realized_pnl, 0) + $3 WHERE id = $4',
    [newQty, newPositionSize, realizedPnl, id]
  );
}

async function updateTradeDCA(id, stage, newEntryPrice, newQty) {
  await query(
    `UPDATE trades SET dca_filled_${stage} = TRUE, entry_price = $1, quantity = $2, dca_stage = $3 WHERE id = $4`,
    [newEntryPrice, newQty, stage, id]
  );
}

async function getTradeStats() {
  const { rows } = await query(`
    SELECT
      mode,
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE status = 'closed') as closed,
      COUNT(*) FILTER (WHERE status = 'open') as open,
      COUNT(*) FILTER (WHERE close_reason = 'tp4') as full_wins,
      COUNT(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) > 0 AND status = 'closed') as wins,
      COUNT(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) <= 0 AND status = 'closed') as losses,
      COUNT(*) FILTER (WHERE close_reason = 'invalidated') as invalidated,
      COUNT(*) FILTER (WHERE close_reason = 'expired') as expired,
      COALESCE(SUM(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed'), 0) as total_pnl,
      COALESCE(AVG(pnl_pct) FILTER (WHERE status = 'closed'), 0) as avg_pnl_pct,
      MAX(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) as best_trade,
      MIN(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed') as worst_trade
    FROM trades GROUP BY mode
  `);
  return rows;
}

async function getTodayPnL(mode, source) {
  const conditions = [`status = 'closed'`, `closed_at >= CURRENT_DATE`];
  const params = [];
  if (mode) { params.push(mode); conditions.push(`mode = $${params.length}`); }
  if (source) { params.push(source); conditions.push(`source = $${params.length}`); }
  const sql = `SELECT COALESCE(SUM(COALESCE(pnl_usd, 0) + COALESCE(realized_pnl, 0)), 0) as total FROM trades WHERE ${conditions.join(' AND ')}`;
  const { rows } = await query(sql, params);
  return rows.length ? parseFloat(rows[0].total) : 0;
}

async function getAllTimePnL(since, mode) {
  const conditions = [`status = 'closed'`];
  const params = [];
  if (since) { params.push(since); conditions.push(`closed_at >= $${params.length}`); }
  if (mode) { params.push(mode); conditions.push(`mode = $${params.length}`); }
  const sql = `SELECT COALESCE(SUM(COALESCE(pnl_usd, 0) + COALESCE(realized_pnl, 0)), 0) as total FROM trades WHERE ${conditions.join(' AND ')}`;
  const { rows } = await query(sql, params);
  return rows.length ? parseFloat(rows[0].total) : 0;
}

async function saveSettings(config, key = 'main') {
  const id = key === 'main' ? 1 : key === 'onchain' ? 2 : key === 'swing' ? 3 : key === 'demandzone' ? 4 : 1;
  const json = JSON.stringify(config);
  await query(
    `INSERT INTO bot_settings (id, config, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (id) DO UPDATE SET config = $2, updated_at = NOW()`,
    [id, json]
  );
}

async function loadSettings(key = 'main') {
  const id = key === 'main' ? 1 : key === 'onchain' ? 2 : key === 'swing' ? 3 : key === 'demandzone' ? 4 : 1;
  const { rows } = await query('SELECT config FROM bot_settings WHERE id = $1', [id]);
  return rows.length ? rows[0].config : null;
}

// ---------- Access control (bot_users) ----------

async function getUser(telegramId) {
  const { rows } = await query('SELECT * FROM bot_users WHERE telegram_id = $1', [telegramId]);
  return rows[0] || null;
}

async function createUser(telegramId, username, role = 'trader', status = 'pending') {
  const { rows } = await query(
    `INSERT INTO bot_users (telegram_id, username, role, status)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (telegram_id) DO UPDATE SET username = EXCLUDED.username
     RETURNING *`,
    [telegramId, username || null, role, status]
  );
  return rows[0];
}

async function grantUser(telegramId, grantedBy, role = 'trader') {
  const { rows } = await query(
    `UPDATE bot_users SET status = 'active', role = $3, granted_at = NOW(), granted_by = $2
     WHERE telegram_id = $1 RETURNING *`,
    [telegramId, grantedBy, role]
  );
  return rows[0] || null;
}

async function revokeUser(telegramId) {
  const { rows } = await query(
    `UPDATE bot_users SET status = 'revoked', paper_follow = FALSE WHERE telegram_id = $1 RETURNING *`,
    [telegramId]
  );
  return rows[0] || null;
}

async function listUsers(status) {
  const sql = status
    ? 'SELECT * FROM bot_users WHERE status = $1 ORDER BY created_at DESC'
    : 'SELECT * FROM bot_users ORDER BY created_at DESC';
  const { rows } = await query(sql, status ? [status] : []);
  return rows;
}

// Alert types the owner muted in their DM (/alerts) — bot_settings row 5
async function getAlertMutes() {
  const { rows } = await query('SELECT config FROM bot_settings WHERE id = 5');
  return rows[0]?.config?.muted || [];
}

async function saveAlertMutes(muted) {
  await query(
    `INSERT INTO bot_settings (id, config, updated_at) VALUES (5, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET config = $1, updated_at = NOW()`,
    [JSON.stringify({ muted })]
  );
}

// Dashboard direct trading on/off (/webtrade) — bot_settings row 6
async function getWebTrading() {
  const { rows } = await query('SELECT config FROM bot_settings WHERE id = 6');
  return rows[0]?.config || { on: false };
}

async function saveWebTrading(cfg) {
  await query(
    `INSERT INTO bot_settings (id, config, updated_at) VALUES (6, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET config = $1, updated_at = NOW()`,
    [JSON.stringify(cfg)]
  );
}

// SMC practice alerts in the owner's DM (/smcalerts) — bot_settings row 7
async function getSmcAlerts() {
  const { rows } = await query('SELECT config FROM bot_settings WHERE id = 7');
  return rows[0]?.config || {};
}

async function saveSmcAlerts(cfg) {
  await query(
    `INSERT INTO bot_settings (id, config, updated_at) VALUES (7, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET config = $1, updated_at = NOW()`,
    [JSON.stringify(cfg)]
  );
}

async function getActiveUsers() {
  const { rows } = await query("SELECT * FROM bot_users WHERE status = 'active'");
  return rows;
}

async function setPaperFollow(telegramId, follow) {
  await query('UPDATE bot_users SET paper_follow = $2 WHERE telegram_id = $1', [telegramId, follow]);
}

async function getFollowers() {
  const { rows } = await query("SELECT * FROM bot_users WHERE status = 'active' AND paper_follow = TRUE");
  return rows;
}

// ---------- Per-user virtual paper trades ----------

async function saveUserPaperTrade(trade) {
  const { rows } = await query(
    `INSERT INTO user_paper_trades (telegram_id, signal_id, symbol, exchange, direction, entry_price, position_size, tp1, tp2, tp3, tp4, stop_loss, original_stop_loss, leverage, quantity, atr, invalidation, peak_price, source, onchain_context)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
    [trade.telegramId, trade.signalId || null, trade.symbol, trade.exchange, trade.direction,
     trade.entryPrice, trade.positionSize || 100, trade.tp1, trade.tp2, trade.tp3, trade.tp4 || null,
     trade.stopLoss, trade.stopLoss,
     trade.leverage || 1, trade.quantity || null, trade.atr || null, trade.invalidation || null,
     trade.entryPrice, trade.source || 'signal', trade.onchainContext ? JSON.stringify(trade.onchainContext) : null]
  );
  return rows[0];
}

async function getOpenUserTrades(telegramId) {
  if (telegramId) {
    const { rows } = await query(
      "SELECT * FROM user_paper_trades WHERE telegram_id = $1 AND status = 'open' ORDER BY created_at DESC",
      [telegramId]
    );
    return rows;
  }
  const { rows } = await query("SELECT * FROM user_paper_trades WHERE status = 'open' ORDER BY created_at DESC");
  return rows;
}

async function updateUserPaperTrade(id, fields) {
  const sets = [];
  const params = [];
  for (const [key, val] of Object.entries(fields)) {
    params.push(val);
    sets.push(`${key} = $${params.length}`);
  }
  params.push(id);
  await query(`UPDATE user_paper_trades SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
}

async function closeUserPaperTrade(id, exitPrice, pnlPct, pnlUsd, reason) {
  const { rows } = await query(
    `UPDATE user_paper_trades SET status='closed', exit_price=$2, pnl_pct=$3, pnl_usd=$4,
     close_reason=$5, closed_at=NOW() WHERE id=$1 RETURNING telegram_id`,
    [id, exitPrice, pnlPct, pnlUsd, reason]
  );
  if (rows.length && pnlUsd != null) {
    await query(
      `UPDATE bot_users SET paper_balance = COALESCE(paper_balance, 1000) + $2 WHERE telegram_id = $1`,
      [rows[0].telegram_id, pnlUsd]
    );
  }
}

async function getUserTradeStats(telegramId) {
  const { rows } = await query(
    `SELECT count(*) total,
            count(*) FILTER (WHERE status='closed') closed,
            count(*) FILTER (WHERE status='open') open,
            count(*) FILTER (WHERE pnl_usd > 0) wins,
            COALESCE(SUM(pnl_usd) FILTER (WHERE status='closed'), 0) total_pnl,
            COALESCE(AVG(pnl_pct) FILTER (WHERE status='closed'), 0) avg_pnl_pct
     FROM user_paper_trades WHERE telegram_id = $1`,
    [telegramId]
  );
  return rows[0];
}

async function setUserPaperConfig(telegramId, config) {
  const fieldMap = {
    paperSize: 'paper_size', paperLeverage: 'paper_leverage',
    onchainFollow: 'onchain_follow', onchainMinScore: 'onchain_min_score',
    swingFollow: 'swing_follow', swingMinScore: 'swing_min_score',
    maxPositions: 'max_positions', dailyLossLimit: 'daily_loss_limit',
    perTradeLoss: 'per_trade_loss', paperBalance: 'paper_balance',
    disabledExchanges: 'disabled_exchanges',
  };
  const sets = [];
  const params = [telegramId];
  for (const [key, col] of Object.entries(fieldMap)) {
    if (config[key] != null) { params.push(config[key]); sets.push(`${col} = $${params.length}`); }
  }
  if (sets.length) await query(`UPDATE bot_users SET ${sets.join(', ')} WHERE telegram_id = $1`, params);
}

async function getOnchainFollowers() {
  const { rows } = await query("SELECT * FROM bot_users WHERE status = 'active' AND onchain_follow = TRUE");
  return rows;
}

async function getSwingFollowers() {
  const { rows } = await query("SELECT * FROM bot_users WHERE status = 'active' AND swing_follow = TRUE");
  return rows;
}

async function getTradeStatsBySource(source, mode = null) {
  const { rows } = await query(`
    SELECT
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE status = 'open') as open,
      COUNT(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) > 0 AND status = 'closed') as wins,
      COUNT(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) <= 0 AND status = 'closed') as losses,
      COALESCE(SUM(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed'), 0) as total_pnl,
      MAX(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) as best_trade,
      MIN(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed') as worst_trade
    FROM trades WHERE source = $1 AND ($2::text IS NULL OR mode = $2)
  `, [source, mode]);
  return rows[0] || {};
}

async function getUserDailyPnL(telegramId) {
  const { rows } = await query(
    `SELECT COALESCE(SUM(pnl_usd), 0) as daily_pnl
     FROM user_paper_trades
     WHERE telegram_id = $1 AND status = 'closed'
       AND closed_at >= (NOW() AT TIME ZONE 'UTC')::date`,
    [telegramId]
  );
  return parseFloat(rows[0]?.daily_pnl) || 0;
}

async function getUserTradeStatsBySource(telegramId, source) {
  const params = [telegramId];
  let filter = '';
  if (source) { params.push(source); filter = ` AND source = $${params.length}`; }
  const { rows } = await query(
    `SELECT count(*) total,
            count(*) FILTER (WHERE status='closed') closed,
            count(*) FILTER (WHERE status='open') open_count,
            count(*) FILTER (WHERE pnl_usd > 0) wins,
            count(*) FILTER (WHERE pnl_usd <= 0 AND status='closed') losses,
            COALESCE(SUM(pnl_usd) FILTER (WHERE status='closed'), 0) total_pnl,
            COALESCE(AVG(pnl_pct) FILTER (WHERE status='closed'), 0) avg_pnl_pct,
            COALESCE(MAX(pnl_usd) FILTER (WHERE status='closed'), 0) best_trade,
            COALESCE(MIN(pnl_usd) FILTER (WHERE status='closed'), 0) worst_trade
     FROM user_paper_trades WHERE telegram_id = $1${filter}`,
    params
  );
  return rows[0];
}

async function getUserClosedTrades(telegramId, limit = 20) {
  const { rows } = await query(
    `SELECT * FROM user_paper_trades WHERE telegram_id = $1 AND status = 'closed' ORDER BY closed_at DESC LIMIT $2`,
    [telegramId, limit]
  );
  return rows;
}

async function getUncheckedAlerts(alertTypes, minAgeMinutes) {
  const { rows } = await query(
    `SELECT * FROM alert_log
     WHERE alert_type = ANY($1)
       AND created_at < NOW() - ($2 || ' minutes')::interval
       AND created_at > NOW() - INTERVAL '48 hours'
       AND (data->>'price') IS NOT NULL
       AND ((data->>'checked_15m') IS NULL OR (data->>'checked_30m') IS NULL
         OR (data->>'checked_1h') IS NULL OR (data->>'checked_4h') IS NULL
         OR (data->>'checked_24h') IS NULL)
     ORDER BY created_at ASC LIMIT 50`,
    [alertTypes, String(minAgeMinutes)]
  );
  return rows;
}

async function getActiveAlerts(alertTypes, maxAgeHours = 2) {
  const { rows } = await query(
    `SELECT * FROM alert_log
     WHERE alert_type = ANY($1)
       AND created_at > NOW() - ($2 || ' hours')::interval
       AND (data->>'invalidated') IS NULL
       AND (data->>'price') IS NOT NULL
       AND (data->>'direction') IS NOT NULL
     ORDER BY created_at DESC`,
    [alertTypes, String(maxAgeHours)]
  );
  const seen = new Set();
  return rows.filter(r => {
    if (seen.has(r.symbol)) return false;
    seen.add(r.symbol);
    return true;
  });
}

async function updateAlertPerformance(alertId, updates) {
  await query(
    `UPDATE alert_log SET data = data || $2::jsonb WHERE id = $1`,
    [alertId, JSON.stringify(updates)]
  );
}

async function getAlertPerformance(alertTypes, days = 7) {
  const { rows } = await query(
    `SELECT alert_type,
       count(*) as total,
       count(*) FILTER (WHERE (data->>'checked_15m') IS NOT NULL) as checked,
       -- 15m/30m early direction check
       round(avg((data->>'pnl_15m')::float)::numeric, 2) as avg_pnl_15m,
       round(count(*) FILTER (WHERE (data->>'pnl_15m')::float > 0) * 100.0 / NULLIF(count(*) FILTER (WHERE data->>'pnl_15m' IS NOT NULL), 0), 1) as win_15m_pct,
       round(avg((data->>'pnl_30m')::float)::numeric, 2) as avg_pnl_30m,
       round(count(*) FILTER (WHERE (data->>'pnl_30m')::float > 0) * 100.0 / NULLIF(count(*) FILTER (WHERE data->>'pnl_30m' IS NOT NULL), 0), 1) as win_30m_pct,
       -- Standard checkpoints
       round(avg((data->>'pnl_1h')::float)::numeric, 2) as avg_pnl_1h,
       round(count(*) FILTER (WHERE (data->>'pnl_1h')::float > 0) * 100.0 / NULLIF(count(*) FILTER (WHERE data->>'pnl_1h' IS NOT NULL), 0), 1) as win_1h_pct,
       round(avg((data->>'pnl_4h')::float)::numeric, 2) as avg_pnl_4h,
       round(count(*) FILTER (WHERE (data->>'pnl_4h')::float > 0) * 100.0 / NULLIF(count(*) FILTER (WHERE data->>'pnl_4h' IS NOT NULL), 0), 1) as win_4h_pct,
       round(avg((data->>'pnl_24h')::float)::numeric, 2) as avg_pnl_24h,
       round(count(*) FILTER (WHERE (data->>'pnl_24h')::float > 0) * 100.0 / NULLIF(count(*) FILTER (WHERE data->>'pnl_24h' IS NOT NULL), 0), 1) as win_24h_pct,
       -- Best/worst peak PnL
       round(avg((data->>'best_pnl')::float)::numeric, 2) as avg_best_pnl,
       round(avg((data->>'worst_pnl')::float)::numeric, 2) as avg_worst_pnl,
       -- TP/SL hit rates
       count(*) FILTER (WHERE (data->>'tp1_hit')::boolean = true) as tp1_hits,
       count(*) FILTER (WHERE (data->>'tp2_hit')::boolean = true) as tp2_hits,
       count(*) FILTER (WHERE (data->>'tp3_hit')::boolean = true) as tp3_hits,
       count(*) FILTER (WHERE (data->>'sl_hit')::boolean = true) as sl_hits,
       -- Flow data presence
       count(*) FILTER (WHERE (data->>'has_flow')::boolean = true) as with_flow,
       round(avg((data->>'pnl_4h')::float) FILTER (WHERE (data->>'has_flow')::boolean = true)::numeric, 2) as flow_avg_4h,
       round(avg((data->>'pnl_4h')::float) FILTER (WHERE (data->>'has_flow')::boolean = false)::numeric, 2) as noflow_avg_4h,
       -- Score
       round(avg((data->>'score')::float)::numeric, 1) as avg_score,
       count(*) FILTER (WHERE (data->>'invalidated')::boolean = true) as invalidated,
       count(*) FILTER (WHERE (data->>'direction_flipped')::boolean = true) as direction_flips,
       round(avg((data->>'flip_pnl')::float) FILTER (WHERE (data->>'direction_flipped')::boolean = true)::numeric, 2) as avg_flip_pnl
     FROM alert_log
     WHERE alert_type = ANY($1) AND created_at > NOW() - ($2 || ' days')::interval
     GROUP BY alert_type`,
    [alertTypes, String(days)]
  );
  return rows;
}

async function getAlertPerformanceBySymbol(alertTypes, days = 7, limit = 15) {
  const { rows } = await query(
    `SELECT symbol, alert_type,
       count(*) as alerts,
       round(avg((data->>'pnl_15m')::float)::numeric, 2) as avg_15m,
       round(avg((data->>'pnl_30m')::float)::numeric, 2) as avg_30m,
       round(avg((data->>'pnl_1h')::float)::numeric, 2) as avg_1h,
       round(avg((data->>'pnl_4h')::float)::numeric, 2) as avg_4h,
       round(avg((data->>'best_pnl')::float)::numeric, 2) as avg_best,
       round(avg((data->>'worst_pnl')::float)::numeric, 2) as avg_worst,
       count(*) FILTER (WHERE (data->>'tp1_hit')::boolean = true) as tp1_hits,
       count(*) FILTER (WHERE (data->>'sl_hit')::boolean = true) as sl_hits,
       count(*) FILTER (WHERE (data->>'has_flow')::boolean = true) as with_flow,
       count(*) FILTER (WHERE (data->>'invalidated')::boolean = true) as invalidated,
       round(avg((data->>'score')::float)::numeric, 0) as avg_score
     FROM alert_log
     WHERE alert_type = ANY($1) AND created_at > NOW() - ($2 || ' days')::interval
       AND (data->>'checked_15m') IS NOT NULL
     GROUP BY symbol, alert_type
     ORDER BY avg_4h DESC NULLS LAST
     LIMIT $3`,
    [alertTypes, String(days), limit]
  );
  return rows;
}

async function getSwingTradePerformance(days = 30) {
  const { rows } = await query(`
    SELECT
      count(*) as total,
      count(*) FILTER (WHERE status = 'open') as open_count,
      count(*) FILTER (WHERE status = 'closed') as closed_count,
      count(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) > 0 AND status = 'closed') as wins,
      count(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) <= 0 AND status = 'closed') as losses,
      COALESCE(SUM(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed'), 0) as total_pnl,
      COALESCE(MAX(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)), 0) as best_trade,
      COALESCE(MIN(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed'), 0) as worst_trade,
      round(AVG(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed')::numeric, 2) as avg_pnl,
      round(AVG(pnl_pct) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) > 0 AND status = 'closed')::numeric, 2) as avg_win_pct,
      round(AVG(pnl_pct) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) <= 0 AND status = 'closed')::numeric, 2) as avg_loss_pct,
      round(AVG(EXTRACT(EPOCH FROM (closed_at - created_at)) / 3600) FILTER (WHERE status = 'closed')::numeric, 1) as avg_hold_hours,
      count(*) FILTER (WHERE hit_tp1 = true) as tp1_hits,
      count(*) FILTER (WHERE hit_tp2 = true) as tp2_hits,
      count(*) FILTER (WHERE hit_tp3 = true) as tp3_hits
    FROM trades
    WHERE source = 'swing' AND created_at > NOW() - ($1 || ' days')::interval
  `, [String(days)]);
  return rows[0] || {};
}

async function getSwingOpenTrades() {
  const { rows } = await query(`
    SELECT symbol, direction, entry_price, quantity, leverage,
      tp1, tp2, tp3, stop_loss, hit_tp1, hit_tp2, hit_tp3,
      pnl_usd, pnl_pct, peak_price, created_at,
      onchain_context
    FROM trades
    WHERE source = 'swing' AND status = 'open'
    ORDER BY created_at DESC
  `);
  return rows;
}

async function getDemandZonePerformance(days = 30, mode = null) {
  const { rows } = await query(`
    SELECT
      count(*) as total,
      count(*) FILTER (WHERE status = 'open') as open_count,
      count(*) FILTER (WHERE status = 'closed') as closed_count,
      count(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) > 0 AND status = 'closed') as wins,
      count(*) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) <= 0 AND status = 'closed') as losses,
      COALESCE(SUM(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed'), 0) as total_pnl,
      COALESCE(MAX(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)), 0) as best_trade,
      COALESCE(MIN(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed'), 0) as worst_trade,
      round(AVG(COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0)) FILTER (WHERE status = 'closed')::numeric, 2) as avg_pnl,
      round(AVG(pnl_pct) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) > 0 AND status = 'closed')::numeric, 2) as avg_win_pct,
      round(AVG(pnl_pct) FILTER (WHERE COALESCE(pnl_usd,0)+COALESCE(realized_pnl,0) <= 0 AND status = 'closed')::numeric, 2) as avg_loss_pct,
      round(AVG(EXTRACT(EPOCH FROM (closed_at - created_at)) / 3600) FILTER (WHERE status = 'closed')::numeric, 1) as avg_hold_hours,
      count(*) FILTER (WHERE hit_tp1 = true) as tp1_hits,
      count(*) FILTER (WHERE hit_tp2 = true) as tp2_hits,
      count(*) FILTER (WHERE hit_tp3 = true) as tp3_hits
    FROM trades
    WHERE source = 'demandzone' AND created_at > NOW() - ($1 || ' days')::interval AND ($2::text IS NULL OR mode = $2)
  `, [String(days), mode]);
  return rows[0] || {};
}

async function getDemandZoneOpenTrades() {
  const { rows } = await query(`
    SELECT symbol, direction, entry_price, quantity, leverage,
      tp1, tp2, tp3, stop_loss, hit_tp1, hit_tp2, hit_tp3,
      pnl_usd, pnl_pct, peak_price, created_at,
      onchain_context
    FROM trades
    WHERE source = 'demandzone' AND status = 'open'
    ORDER BY created_at DESC
  `);
  return rows;
}

module.exports = { init, query, pool: { end: () => pool?.end() }, isKnownListing, addListing, saveSignal, getActiveSignals, updateSignalHit, closeSignal, getClosedSignals, getAllSignals, saveWhaleTx, saveSnapshot, getRecentSnapshots, getSignalStats, saveOISnapshot, saveDexAlert, saveIntelBrief, logAlert, logSkip, getUncheckedSkips, updateSkipOutcome, getAnalysisData, saveTrade, getOpenTrades, updateTradeHit, closeTrade, getTradeStats, updateTradeStopLoss, updateTradePeakPrice, updateTradePartialClose, updateTradeDCA, saveSettings, loadSettings, getTodayPnL, getAllTimePnL, getUser, createUser, grantUser, revokeUser, listUsers, getActiveUsers, setPaperFollow, getFollowers, getOnchainFollowers, saveUserPaperTrade, getOpenUserTrades, updateUserPaperTrade, closeUserPaperTrade, getUserTradeStats, getUserTradeStatsBySource, getUserDailyPnL, setUserPaperConfig, getUserClosedTrades, getUncheckedAlerts, getActiveAlerts, updateAlertPerformance, getAlertPerformance, getAlertPerformanceBySymbol, getSwingFollowers, getTradeStatsBySource, getSwingTradePerformance, getSwingOpenTrades, getDemandZonePerformance, getDemandZoneOpenTrades, logSpotSignal, logPumpSignal, savePumpWatch, getActivePumpWatches, saveSweepWait, getActiveSweepWaits, savePumpAuto, logPumpUnposted, saveChannelTrack, getOpenChannelTracks, getPumpAutoConfig, savePumpAutoConfig, mergePumpAutoConfig, getSignalsToTrack, saveSignalTracking, saveManualOrder, getPendingManualOrders, setManualOrderStatus, updateManualOrderConfig, getManualPrefs, saveManualPrefs, getAlertMutes, saveAlertMutes, getWebTrading, saveWebTrading, getSmcAlerts, saveSmcAlerts };
