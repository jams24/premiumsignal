const { Telegraf, Markup } = require('telegraf');
const logger = require('../utils/logger');
const config = require('../utils/config');
const db = require('../db/database');
const { formatSignalMessage, formatListingAlert, formatWhaleAlert, formatScanResult, escapeHtml } = require('../utils/formatting');
const { generateSignalChart, generateSetupChart } = require('../utils/chartGenerator');
const { PUMP_RULES, channelLevels, measureTop, measureRun7d, runType, entryVerdict } = require('../collectors/pumpSignalCheck');
const { spotVerdict, DEFAULT_MAX_SPOT_SHARE, HOT_ALT_MARKET_PCT } = require('../collectors/spotShare');
const { SKIP_RULES, SWEEP, DAY_NAMES, PLAN_TP_PCTS, AUTO_TP1_PCTS, AUTO_BTC_PAUSE_PCTS, AUTO_CROWD_AT, CROWD_PRESETS, CROWD_SCOPES, A_SIZE_MULTS, BE_AT_PCTS, BE_STOP_PCTS, BE_DEFAULT, AUTO_MAX_LEVERAGE, AUTO_MARGINS, AUTO_LEVERAGES, SWITCH_MARGINS, SWITCH_LEVERAGES, SWITCH_LONG_MARGINS, SWITCH_LONG_LEVERAGES, NYC_MARGINS, NYC_LEVERAGES } = require('../engine/pumpAutoTrader');
const { rowTpPcts } = require('../engine/pumpRunnerPaper');
const { marginSaverLeverage, liquidationPct, safeLeverage, LIQ_BUFFER } = require('../utils/marginSaver');
const manualLimits = require('../engine/manualLimitOrders');
const { launchPolling } = require('./pollingLaunch');
const { getFlow, formatFlow, flowLine, CROWD_WARN_AT } = require('../collectors/coinFlow');
const { SIDES: SMC_SIDES, SIDE_TXT: SMC_SIDE_TXT, MAX_COINS: SMC_MAX_COINS } = require('../collectors/smcAlerts');
const { cleanSymbol: simSymbol } = require('../web/simApi');

// Info alerts the owner can mute in their own DM (/alerts). Trade notifications are never muted.
const ALERT_TYPES = [
  ['snapshot', '📸 Setup / flow snapshots'],
  ['trending', '📊 Trending tokens'],
  ['demandzone', '🎯 Demand zone scanner'],
  ['dzTrades', '🧱 [DZ] paper trade msgs'],
  ['swingTrades', '🌊 [SWING] paper trade msgs'],
  ['onchain', '🔗 Onchain scanner'],
  ['flow', '🏦 Flow alerts'],
  ['swing', '🌊 Swing alerts'],
  ['funding', '📉 Funding alerts'],
  ['oiSpike', '⚡ OI spikes'],
  ['dex', '🦄 DEX movers'],
  ['transfers', '🐋 Large transfers'],
  ['signalTrack', '🎯 Signal TP/SL updates'],
  ['invalidated', '⚠️ Alert invalidated'],
  ['brief', '🧠 4h market brief'],
  ['nearTp', '⏰ Near-TP turn-back DMs'],
];

// 🟢/🟠 label from the 7-day run before the pump signal (see PUMP_RULES.extendedRunPct)
// Spot-share line for pump signals (channel-facing: no auto-trade wording). max = limit from /autopump (0 = rule off)
function spotInfo(spot, max) {
  const verdict = spotVerdict(spot, max);
  const usd = (v) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`);
  const limit = max > 0 ? ` · limit ${max}%` : '';
  if (!spot) return { verdict, line: `🧪 Spot share: <b>n/a</b> (couldn't be measured)` };
  if (!spot.hasSpot) return { verdict, line: `🧪 Spot share: <b>no spot market</b> on Binance/Bybit ✅ futures-only pump` };
  const vols = `spot ${usd(spot.spotUsd)} vs futures ${usd(spot.perpUsd)} last hour`;
  return {
    verdict,
    pct: spot.pct,
    line: verdict === 'spot_led'
      ? `🧪 Spot share: <b>${spot.pct.toFixed(1)}%</b> ⚠️ SPOT-LED (${vols}${limit})`
      : `🧪 Spot share: <b>${spot.pct.toFixed(1)}%</b> ✅ futures-driven (${vols}${limit})`,
  };
}

// Info line: Upbit + Bithumb volume vs futures volume (see measureKoreaShare) — recorded for review, no verdict
function koreaLine(k) {
  const usd = (v) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`);
  if (!k) return `🇰🇷 Korean volume: <b>n/a</b> (couldn't be measured)`;
  if (!k.listed) return `🇰🇷 Korean volume: <b>not listed</b> on Upbit/Bithumb`;
  return `🇰🇷 Korean volume: <b>${k.pct.toFixed(1)}%</b> of futures (Upbit + Bithumb ${usd(k.krUsd)} vs futures ${usd(k.perpUsd)} last hour)`;
}

// Info line: median 24h move of all USDT perps — pump shorts did worse when the alt market was green
function altMarketLine(median) {
  if (median == null) return '';
  const hot = median > HOT_ALT_MARKET_PCT;
  return `🌡 Alt market 24h: <b>${median >= 0 ? '+' : ''}${median.toFixed(1)}%</b> median ${hot ? '⚠️ green market — pump shorts did worse' : '✅ calm'}\n`;
}

// /autopump tighter stop: where the stop goes once the trigger is hit (beStopPct % from entry, 0 = entry)
function beTrigger(c) {
  return Number(c.beAtPct) > 0 ? Number(c.beAtPct) : Number(c.beLastAtPct) > 0 ? Number(c.beLastAtPct) : BE_DEFAULT.at;
}
function beStopLabel(c) {
  const s = Number(c.beStopPct ?? BE_DEFAULT.stop);
  return s > 0 ? `−${s}%` : 'entry';
}

// Which pump strategy opened a trade, for the position views: the auto short is the exhaustion short, switch trades
// are the no-spot switch (side from the closed-candle 7-day run), auto longs without the switch flag are the retired runner
function strategyTag(t) {
  const c = t.onchain_context || {};
  if (c.switchTrade) {
    const run = Number(c.run7d);
    return `🔀 Switch ${t.direction === 'long' ? 'LONG' : 'SHORT'}${c.run7d != null && isFinite(run) ? ` · 7D ${run >= 0 ? '+' : ''}${run.toFixed(0)}%` : ''}`;
  }
  if (c.nyClose) return '🗽 NY-close SHORT';
  if (c.autoPump) return t.direction === 'short' ? '🔥 Exhaust SHORT' : '🏃 Runner LONG (retired)';
  return null;
}

function runLabel(run7d) {
  const type = runType(run7d);
  if (!type) return null;
  const r = `7D ${run7d >= 0 ? '+' : ''}${run7d.toFixed(0)}%`;
  return type === 'extended'
    ? { type, line: `🟢 <b>EXTENDED RUN — ${r}</b>: multi-day pump, dumps more likely · full size`, size: 'full size' }
    : { type, line: `🟠 <b>FRESH BREAKOUT — ${r}</b>: first-leg pump, grinder risk · <b>half size</b> (skip if there's big news)`, size: '<b>half size</b> (fresh breakout)' };
}

class TelegramBot {
  constructor({ technicalScanner, socialScanner, onchainTracker, onchainScanner, flowScanner, marketIntel, tradeExecutor, onchainTradeExecutor, swingTradeExecutor, swingScanner, dzTradeExecutor }) {
    this.bot = new Telegraf(config.telegram.botToken);
    this.bot.catch((err) => {
      const msg = err?.message || String(err);
      if (msg.includes('message is not modified') || msg.includes('query is too old') || msg.includes('bot was blocked')) {
        return;
      }
      logger.error(`Telegraf error: ${msg}`);
    });
    this.channelId = config.telegram.channelId;
    this.alertMutes = new Set();   // muted alert types (owner DM); loaded at launch
    this.spotChannelId = config.telegram.spotChannelId;
    this.pumpChannelId = config.telegram.pumpChannelId;
    this.technicalScanner = technicalScanner;
    this.socialScanner = socialScanner;
    this.onchainTracker = onchainTracker;
    this.onchainScanner = onchainScanner;
    this.flowScanner = flowScanner;
    this.marketIntel = marketIntel;
    this.tradeExecutor = tradeExecutor;
    this.onchainTradeExecutor = onchainTradeExecutor;
    this.swingTradeExecutor = swingTradeExecutor;
    this.swingScanner = swingScanner;
    this.dzTradeExecutor = dzTradeExecutor;
    this.userPaperEngine = null; // wired from index.js
    // Access control MUST be registered before any command handlers
    this.setupAccess();
    this.setupCommands();
    this.setupSettingsPanel();
  }

  setupAccess() {
    // Commands/actions reserved for the admin (trading control, settings, user mgmt)
    const ADMIN_COMMANDS = new Set([
      'trade', 'stop', 'trademode', 'setsize', 'setleverage', 'setloss', 'setmaxloss',
      'onchaintrade', 'onchainsize', 'onchainlev', 'onchainloss', 'onchainmaxloss',
      'onchainpositions', 'onchainminscore', 'onchainstats', 'onchainopen', 'onchainclose', 'onchainstop', 'onchainsettings',
      'swingtrade', 'swingsize', 'swinglev', 'swingopen', 'swingclose', 'swingstats', 'swingperf', 'swingwatchlist',
      'dzopen', 'dzclose', 'dzstats', 'dzperf', 'dzsettings', 'dzmaxloss', 'swingmaxloss',
      'panel', 'swingsettings',
      'setpositions', 'setconfidence', 'risk', 'dynlev', 'filter', 'balance',
      'settings', 'users', 'grant', 'revoke', 'testchart',
      'long', 'short', 'sl', 'tp', 'entry', 'margin', 'lev', 'orders', 'cancelorder', 'mclose', 'mpositions', 'check', 'autopump', 'tightstop',
      'webtrade', 'smcalerts',
    ]);
    const ADMIN_ACTIONS = /^(cfg_|oc_|sw_|dz_|panel_|pnl_|mt_|chk_|ap_|sa_)/;
    const PUBLIC_COMMANDS = new Set([
      'start', 'menu', 'help', 'guide', 'signals', 'scan', 'trending', 'funding', 'stats',
      'intel', 'dex', 'whale', 'review', 'analyse', 'positions', 'pnl',
      'follow', 'unfollow', 'mypaper', 'myaccess',
      'setmysize', 'setmyleverage', 'buy', 'sell', 'closetrade', 'mypositions', 'mypnl',
      'onchainfollow', 'onchainunfollow', 'setmyscore', 'setmyloss', 'setmymaxloss',
      'setmypositions', 'myonchainstats', 'myonchain', 'mysettings', 'alertperf', 'flows',
      'swingfollow', 'swingunfollow',
    ]);

    this.bot.use(async (ctx, next) => {
      try {
        const from = ctx.from;
        if (!from || !from.id) return next(); // channel posts / no user context

        let user = await db.getUser(from.id);

        // Bootstrap: env-declared admins are created/promoted on every contact
        // (also rescues an existing pending/revoked row created before the env var was set)
        if (config.telegram.adminIds.includes(from.id) && (!user || user.role !== 'admin' || user.status !== 'active')) {
          user = (await db.grantUser(from.id, from.id, 'admin'))
            || (await db.createUser(from.id, from.username, 'admin', 'active'));
          logger.info(`Bootstrap admin registered/promoted: ${from.id}`);
        }

        if (!user) {
          // First contact — register as pending and alert admins
          user = await db.createUser(from.id, from.username, 'trader', 'pending');
          logger.info(`New access request from ${from.id} (@${from.username || '?'})`);
          await ctx.replyWithHTML(
            `🔒 <b>Access Request Submitted</b>\n\n` +
            `Your Telegram ID: <code>${from.id}</code>\n\n` +
            `An administrator has been notified. You'll be able to use the bot once your access is approved.`
          );
          const admins = (await db.listUsers()).filter(u => u.role === 'admin' && u.status === 'active');
          for (const admin of admins) {
            try {
              await this.bot.telegram.sendMessage(
                admin.telegram_id,
                `🔔 <b>New Access Request</b>\n\n` +
                `User: @${escapeHtml(from.username || String(from.id))}\n` +
                `ID: <code>${from.id}</code>\n\n` +
                `Approve with: <code>/grant ${from.id}</code>`
              );
            } catch (e) { logger.warn(`Admin notify failed (${admin.telegram_id}): ${e.message}`); }
          }
          return;
        }

        if (user.status !== 'active') {
          if (ctx.updateType === 'message' && ctx.message?.text?.startsWith('/start')) {
            await ctx.replyWithHTML(user.status === 'pending'
              ? `⏳ Your access is still <b>pending approval</b>. You'll be notified once approved.`
              : `🚫 Your access has been <b>revoked</b>. Contact an administrator.`);
          }
          return;
        }

        // Admin gating on commands and settings-panel callbacks
        const isAdmin = user.role === 'admin';
        if (!isAdmin) {
          if (ctx.updateType === 'message' && ctx.message?.text?.startsWith('/')) {
            const cmd = ctx.message.text.slice(1).split(/[\s@]/)[0];
            if (ADMIN_COMMANDS.has(cmd)) {
              await ctx.replyWithHTML(`🚫 <b>Admin only.</b> This command controls live trading and is restricted.`);
              return;
            }
            if (cmd && !PUBLIC_COMMANDS.has(cmd)) {
              await ctx.replyWithHTML(`❓ Unknown command. Try /help or /menu.`);
              return;
            }
          }
          if (ctx.updateType === 'callback_query' && ADMIN_ACTIONS.test(ctx.callbackQuery?.data || '')) {
            await ctx.answerCbQuery('Admin only');
            return;
          }
          // Block non-cfg inline actions that mutate trading state
          const traderAllowedActions = new Set(['action_signals', 'action_scan', 'action_trending', 'action_funding', 'action_whale_info', 'action_stats', 'action_intel', 'action_dex', 'action_review', 'action_help']);
          if (ctx.updateType === 'callback_query' && ctx.callbackQuery?.data?.startsWith('action_')) {
            if (!traderAllowedActions.has(ctx.callbackQuery.data)) {
              await ctx.answerCbQuery('Admin only');
              return;
            }
          }
        }

        ctx.state.user = user;
        return next();
      } catch (e) {
        logger.error(`Access control error: ${e.message}`);
        // Fail closed on DB errors — never let an unknown user through
        try { await ctx.replyWithHTML('⚠️ Temporary error verifying access. Try again shortly.'); } catch (_) {}
      }
    });
  }

  setupCommands() {
    this.bot.command('start', (ctx) => {
      const isAdmin = ctx.state.user?.role === 'admin';
      ctx.replyWithHTML(
        `<b>🤖 CryptoSignal Bot</b>\n\n` +
        `<b>📡 Signals &amp; Scanning:</b>\n` +
        `/menu — Interactive control panel\n` +
        `/signals — Active signals\n` +
        `/scan — Run market scan now\n` +
        `/stats — Signal win rate stats\n` +
        `/alertperf — Onchain/flow alert P&L tracker\n` +
        `/review — Past signal performance\n\n` +
        `<b>📝 Your Paper Portfolio:</b>\n` +
        `/guide — How to start paper trading\n` +
        `/follow — Auto-paper every new signal\n` +
        `/unfollow — Stop auto-papering\n` +
        `/buy &lt;SYMBOL&gt; — Open manual paper long\n` +
        `/sell &lt;SYMBOL&gt; — Open manual paper short\n` +
        `/closetrade &lt;SYMBOL&gt; — Close a position\n` +
        `/mypositions — View open positions\n` +
        `/mypaper — Your portfolio overview\n` +
        `/mypnl — Your P&amp;L history\n` +
        `/setmysize &lt;$&gt; — Set margin per trade\n` +
        `/setmyleverage &lt;x&gt; — Set leverage\n\n` +
        `<b>🔗 Onchain Paper Trading:</b>\n` +
        `/onchainfollow — Auto-paper onchain signals\n` +
        `/onchainunfollow — Stop onchain auto-paper\n` +
        `/setmyscore &lt;30-100&gt; — Min score filter\n` +
        `/setmyloss &lt;$&gt; — Daily loss limit\n` +
        `/setmymaxloss &lt;$&gt; — Per-trade max loss\n` +
        `/setmypositions &lt;1-10&gt; — Max concurrent\n` +
        `/myonchain — Open onchain positions\n` +
        `/myonchainstats — Onchain P&amp;L stats\n` +
        `/mysettings — All your settings\n\n` +
        (isAdmin
          ? `<b>👑 Admin — Trading Control:</b>\n` +
            `/trade — Trading status &amp; config\n` +
            `/settings — Interactive settings panel\n` +
            `/positions — Open positions\n` +
            `/pnl — Trade P&amp;L\n` +
            `/trademode paper|live — Switch mode\n` +
            `/stop — Kill switch (close all)\n` +
            `/users /grant &lt;id&gt; /revoke &lt;id&gt; — Access control\n\n` +
            `<b>🔗 Onchain Auto-Trade:</b>\n` +
            `/onchaintrade — Status &amp; control\n` +
            `/onchainstats — Onchain P&amp;L\n\n`
          : `<i>Paper trading only — live trading is admin-managed.</i>\n\n`) +
        `Signals are delivered automatically.`
      );
    });

    this.bot.command('menu', (ctx) => {
      ctx.replyWithHTML(
        `📡 <b>CryptoSignal Control Panel</b>\n\nSelect an option below:`,
        Markup.inlineKeyboard([
          [Markup.button.callback('📡 Active Signals', 'action_signals'), Markup.button.callback('🔍 Market Scan', 'action_scan')],
          [Markup.button.callback('🔥 Trending', 'action_trending'), Markup.button.callback('📉 Funding Rates', 'action_funding')],
          [Markup.button.callback('🧠 Market Intel', 'action_intel'), Markup.button.callback('🔥 DEX Movers', 'action_dex')],
          [Markup.button.callback('🐋 Whale Tracker', 'action_whale_info'), Markup.button.callback('📊 Stats', 'action_stats')],
          [Markup.button.callback('📋 Review Signals', 'action_review')],
          [Markup.button.callback('🤖 Auto-Trade', 'action_trade'), Markup.button.callback('📊 Positions', 'action_positions')],
          [Markup.button.callback('💰 P&L', 'action_pnl'), Markup.button.callback('⚙️ Settings', 'cfg_main_new')],
          [Markup.button.callback('🛑 Kill Switch', 'action_stop'), Markup.button.callback('❓ Help', 'action_help')],
        ])
      );
    });

    this.bot.action('action_signals', async (ctx) => {
      await ctx.answerCbQuery();
      const signals = await db.getActiveSignals();
      if (!signals.length) return ctx.replyWithHTML('No active signals right now. Stay patient.');
      let msg = '📡 <b>ACTIVE SIGNALS</b>\n\n';
      for (const s of signals.slice(0, 5)) {
        const dir = s.direction === 'long' ? '🟢' : '🔴';
        msg += `${dir} <b>$${s.symbol}</b> (${s.exchange}) — ${s.type}\nEntry: $${s.entry_low} - $${s.entry_high} | TP1: $${s.tp1} | SL: $${s.stop_loss}\n${escapeHtml(s.catalyst)}\n\n`;
      }
      ctx.replyWithHTML(msg);
    });

    this.bot.action('action_scan', async (ctx) => {
      await ctx.answerCbQuery('Scanning markets...');
      ctx.reply('🔍 Scanning markets... this may take 30-60 seconds.');
      const results = await this.technicalScanner.scanAll();
      ctx.replyWithHTML(formatScanResult(results));
    });

    this.bot.action('action_trending', async (ctx) => {
      await ctx.answerCbQuery('Checking sentiment...');
      const tokens = await this.socialScanner.scanTrending();
      ctx.replyWithHTML(this.socialScanner.formatTrending(tokens));
    });

    this.bot.action('action_funding', async (ctx) => {
      await ctx.answerCbQuery('Checking funding rates...');
      let allOpps = [];
      for (const [id, ex] of Object.entries(this.technicalScanner.exchanges)) {
        const opps = await this.technicalScanner.findFundingRateExtremes(ex, id);
        allOpps = allOpps.concat(opps);
      }
      if (!allOpps.length) return ctx.reply('No extreme funding rates found.');
      let msg = '📉 <b>FUNDING RATE EXTREMES</b>\n\n';
      for (const o of allOpps.slice(0, 15)) {
        const sym = o.symbol.replace('/USDT:USDT', '');
        const dir = o.direction === 'long' ? '🟢' : '🔴';
        msg += `${dir} <b>${sym}</b> (${o.exchange}) — ${o.reason}\n`;
      }
      msg += '\n<i>Extreme funding = potential mean reversion opportunity</i>';
      ctx.replyWithHTML(msg);
    });

    this.bot.action('action_whale_info', async (ctx) => {
      await ctx.answerCbQuery();
      ctx.replyWithHTML('🐋 <b>Whale Tracker</b>\n\nUsage:\n<code>/whale TOKEN chain contract_address</code>\n\nExample:\n<code>/whale TUT ethereum 0x123...</code>\n\nSupported chains: ethereum, bsc, solana');
    });

    this.bot.action('action_stats', async (ctx) => {
      await ctx.answerCbQuery();
      const stats = await db.getSignalStats();
      ctx.replyWithHTML(
        `📊 <b>SIGNAL PERFORMANCE</b>\n\nTotal Signals: ${stats.total}\nTP1 Hit: ${stats.tp1Hit} (${stats.winRate}%)\nTP2 Hit: ${stats.tp2Hit}\nSL Hit: ${stats.slHit}\nWin Rate: ${stats.winRate}%`
      );
    });

    this.bot.action('action_intel', async (ctx) => {
      await ctx.answerCbQuery('Gathering intel...');
      try {
        const [overview, stablecoins, dexMovers] = await Promise.all([
          this.marketIntel.getMarketOverview(),
          this.marketIntel.getStablecoinFlows(),
          this.marketIntel.getDexTopMovers(),
        ]);
        const msg = this.marketIntel.formatMarketBrief(overview, [], stablecoins, dexMovers, []);
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Intel failed.');
      }
    });

    this.bot.action('action_dex', async (ctx) => {
      await ctx.answerCbQuery('Scanning DEX...');
      try {
        const movers = await this.marketIntel.getDexTopMovers();
        if (!movers.length) return ctx.reply('No significant DEX movers.');
        let msg = '🔥 <b>DEX TOP MOVERS</b>\n\n';
        for (const d of movers.slice(0, 7)) {
          const vol = d.volume24h > 1e6 ? `$${(d.volume24h / 1e6).toFixed(1)}M` : `$${(d.volume24h / 1e3).toFixed(0)}K`;
          msg += `🔥 <b>${escapeHtml(d.symbol)}</b> (${d.chain}) +${d.priceChange24h.toFixed(0)}% | Vol: ${vol}\n`;
        }
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('DEX scan failed.');
      }
    });

    this.bot.action('action_review', async (ctx) => {
      await ctx.answerCbQuery();
      const all = await db.getAllSignals(15);
      if (!all.length) return ctx.reply('No signals recorded yet.');
      const stats = await db.getSignalStats();
      let msg = `📋 <b>SIGNAL REVIEW</b>\n\nTotal: ${stats.total} | Win Rate: ${stats.winRate}%\nTP1: ${stats.tp1Hit} | TP2: ${stats.tp2Hit} | SL: ${stats.slHit}\n\n`;
      for (const s of all.slice(0, 10)) {
        const dir = s.direction === 'long' ? '🟢' : '🔴';
        let status = '⏳';
        if (s.hit_sl) status = '🔴 SL';
        else if (s.hit_tp3) status = '🏆 TP3';
        else if (s.hit_tp2) status = '✅✅';
        else if (s.hit_tp1) status = '✅ TP1';
        else if (s.closed_at) status = '⏰';
        msg += `${dir} <b>$${s.symbol}</b> ${status} | $${s.current_price}\n`;
      }
      ctx.replyWithHTML(msg);
    });

    this.bot.action('action_trade', async (ctx) => {
      await ctx.answerCbQuery();
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const te = this.tradeExecutor;
      const balance = await te.getBalance();
      const sizeDisplay = te.riskPct > 0 ? `${te.riskPct}% ($${(balance * te.riskPct / 100).toFixed(2)})` : `$${te.maxPositionSize}`;
      ctx.replyWithHTML(
        `🤖 <b>AUTO-TRADING</b>\n\nMode: <b>${te.mode.toUpperCase()}</b> | ${te.enabled ? '✅ ON' : '❌ OFF'}\nBalance: $${balance.toFixed(2)} | Size: ${sizeDisplay} | ${te.defaultLeverage}x${te.dynamicLeverage ? ' dyn' : ''}\nP&L: $${te.dailyPnL.toFixed(2)} / -$${te.maxDailyLoss} limit\n\nUse /risk for full risk panel`
      );
    });

    this.bot.action('action_positions', async (ctx) => {
      await ctx.answerCbQuery();
      const trades = await db.getOpenTrades();
      if (!trades.length) return ctx.reply('No open positions.');
      let msg = `📊 <b>OPEN POSITIONS</b> (${trades.length})\n\n`;
      for (const t of trades) {
        const dir = t.direction === 'long' ? '🟢' : '🔴';
        const dcaStatus = t.dca_filled_3 ? '3/3' : t.dca_filled_2 ? '2/3' : '1/3';
        const slTrailed = t.original_stop_loss && t.stop_loss !== t.original_stop_loss;
        msg += `${t.mode === 'paper' ? '📝' : '💰'} ${dir} <b>$${t.symbol}</b> @ $${t.entry_price} (${t.leverage}x) DCA ${dcaStatus}${slTrailed ? ' 🔒' : ''}\n`;
      }
      ctx.replyWithHTML(msg);
    });

    this.bot.action('action_pnl', async (ctx) => {
      await ctx.answerCbQuery();
      const stats = await db.getTradeStats();
      if (!stats.length) return ctx.reply('No trade data yet.');
      let msg = '💰 <b>TRADE P&L</b>\n\n';
      for (const s of stats) {
        const wr = s.closed > 0 ? ((s.wins / s.closed) * 100).toFixed(0) : '0';
        msg += `<b>${s.mode === 'paper' ? '📝 PAPER' : '💰 LIVE'}</b>: ${s.total} trades | P&L: $${parseFloat(s.total_pnl).toFixed(2)} | WR: ${wr}%\n`;
      }
      ctx.replyWithHTML(msg);
    });

    this.bot.action('action_stop', async (ctx) => {
      await ctx.answerCbQuery('Closing all positions...');
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const count = await this.tradeExecutor.closeAllPositions();
      this.tradeExecutor.enabled = false;
      ctx.replyWithHTML(`🛑 <b>KILL SWITCH</b>\n\n${count} position(s) closed. Auto-trading disabled.`);
    });

    this.bot.action('action_help', async (ctx) => {
      await ctx.answerCbQuery();
      ctx.replyWithHTML(
        `<b>Signal Types:</b>\n🆕 LISTING — New exchange listing\n🚀 BREAKOUT — Technical breakout\n📊 VOLUME_SPIKE — Unusual volume\n🐋 WHALE — On-chain whale movement\n📉 FUNDING — Extreme funding rate\n\n⭐ Confidence: 1-5 stars (higher = more confluence)`
      );
    });

    this.bot.command('help', (ctx) => ctx.replyWithHTML(
      `<b>Signal Types:</b>\n` +
      `🆕 LISTING — New exchange listing detected\n` +
      `🚀 BREAKOUT — Technical breakout with volume\n` +
      `📈 VREVERSAL — Capitulation reversal reclaim\n` +
      `🐋 WHALE — Large on-chain movement\n` +
      `📉 FUNDING_SHORT — Extreme funding rate\n\n` +
      `<b>Confidence:</b> ⭐⭐⭐⭐⭐ (1-5 stars)\n` +
      `Higher confidence = stronger confluence of signals`
    ));

    this.bot.command('guide', (ctx) => ctx.replyWithHTML(
      `<b>Welcome to Paper Trading!</b>\n` +
      `Practice trading with virtual money using the same pro setup as our bot. Zero risk, real market data.\n\n` +

      `━━━━━━━━━━━━━━━━━━━━\n` +
      `<b>STEP 1 — Set Up Your Account</b>\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +

      `By default you start with $100 margin and 20x leverage. You can change this anytime:\n\n` +
      `  /setmysize 200\n` +
      `  Sets your margin (how much you risk per trade).\n` +
      `  Range: $10 to $10,000\n\n` +
      `  /setmyleverage 10\n` +
      `  Sets your leverage multiplier.\n` +
      `  Range: 1x to 50x\n\n` +
      `  Example: $100 margin at 20x = $2,000 position size.\n` +
      `  Higher leverage = bigger gains AND bigger losses.\n\n` +

      `━━━━━━━━━━━━━━━━━━━━\n` +
      `<b>STEP 2 — Start Trading</b>\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +

      `<b>Option A: Auto-Follow (hands-free)</b>\n` +
      `Send /follow and the bot will automatically open a paper trade every time it finds a signal. You'll get notified on every entry, TP hit, and exit.\n\n` +
      `Send /unfollow to stop (open trades still run to completion).\n\n` +

      `<b>Option B: Manual Trading</b>\n` +
      `You pick the coin and direction:\n\n` +
      `  /buy BTC — Open a long (betting price goes up)\n` +
      `  /sell ETH — Open a short (betting price goes down)\n\n` +
      `The bot calculates your TP targets, stop loss, and position size automatically based on market conditions.\n\n` +
      `To close a trade early:\n` +
      `  /closetrade BTC\n\n` +

      `━━━━━━━━━━━━━━━━━━━━\n` +
      `<b>STEP 3 — Track Your Performance</b>\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +

      `  /mypositions — See all your open trades\n` +
      `  /mypaper — Portfolio overview (wins, losses, total P&amp;L)\n` +
      `  /mypnl — Full history of your last 20 trades\n\n` +

      `━━━━━━━━━━━━━━━━━━━━\n` +
      `<b>HOW YOUR TRADES ARE MANAGED</b>\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +

      `Your trades run on autopilot with smart exits:\n\n` +

      `<b>Taking Profit (4 stages):</b>\n` +
      `  TP1 hit — 33% of your position is closed for profit.\n` +
      `  Your stop loss moves to your entry price (breakeven).\n` +
      `  You can't lose money on this trade anymore.\n\n` +

      `  TP2 hit — Another 50% closed. SL moves up to TP1.\n` +
      `  TP3 hit — Another 50% closed. A small "runner"\n` +
      `  stays open with a wide trailing stop to ride big moves.\n` +
      `  TP4 hit — Everything closed. Maximum profit taken.\n\n` +

      `<b>Protection Features:</b>\n` +
      `  Profit Protection — If your trade is up +5% before\n` +
      `  hitting TP1, stop loss moves to breakeven early.\n\n` +

      `  Trailing Stop — After each TP, your stop loss\n` +
      `  follows the price up, locking in more profit.\n\n` +

      `  Max Loss Cap — If a trade drops too fast, it's\n` +
      `  auto-closed to limit your loss.\n\n` +

      `  48h Expiry — Trades that go nowhere for 2 days\n` +
      `  are auto-closed.\n\n` +

      `<b>Notifications:</b>\n` +
      `You'll receive a message for every trade event — entry, each TP hit, stop loss moves, and final close with your P&amp;L.\n\n` +

      `━━━━━━━━━━━━━━━━━━━━\n` +
      `<b>QUICK START</b>\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +

      `1. Send /follow to start auto-trading\n` +
      `2. Or send /buy BTC to open your first trade\n` +
      `3. Check /mypositions to see how it's going\n\n` +

      `━━━━━━━━━━━━━━━━━━━━\n` +
      `<b>ONCHAIN SIGNALS</b>\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +

      `The bot also scans on-chain data (OI, funding, exchange flows).\n` +
      `To auto-paper these signals:\n\n` +
      `  /onchainfollow — Enable onchain auto-trading\n` +
      `  /setmyscore 50 — Only trade score ≥ 50\n` +
      `  /setmyloss 50 — Stop trading at -$50/day\n` +
      `  /setmymaxloss 10 — Max $10 loss per trade\n` +
      `  /setmypositions 3 — Max 3 trades at once\n` +
      `  /myonchain — View onchain positions\n` +
      `  /myonchainstats — Onchain P&amp;L breakdown\n` +
      `  /mysettings — See all your settings\n\n` +

      `<i>This is 100% virtual — no real money, no real risk. Practice until you're confident!</i>`
    ));

    // ---------- User paper trading commands ----------

    this.bot.command('follow', async (ctx) => {
      await db.setPaperFollow(ctx.state.user.telegram_id, true);
      const user = await db.getUser(ctx.state.user.telegram_id);
      const size = parseFloat(user.paper_size) || 100;
      const lev = parseInt(user.paper_leverage) || 20;
      ctx.replyWithHTML(
        `✅ <b>Paper-follow enabled</b>\n\n` +
        `Every new signal is auto-traded: $${size} margin × ${lev}x = $${(size * lev).toFixed(0)} notional\n` +
        `Full TP1-4 partials, trailing SL, profit protection.\n\n` +
        `Config: /setmysize, /setmyleverage\nTrack: /mypositions, /mypaper, /mypnl`
      );
    });

    this.bot.command('unfollow', async (ctx) => {
      await db.setPaperFollow(ctx.state.user.telegram_id, false);
      ctx.replyWithHTML(`✅ <b>Paper-follow disabled.</b> Open virtual trades still run to completion.`);
    });

    this.bot.command('mypaper', async (ctx) => {
      try {
        const uid = ctx.state.user.telegram_id;
        const user = await db.getUser(uid);
        const stats = await db.getUserTradeStats(uid);
        const ocStats = await db.getUserTradeStatsBySource(uid, 'onchain');
        const sigStats = await db.getUserTradeStatsBySource(uid, 'signal');
        const open = await db.getOpenUserTrades(uid);
        const dailyPnl = await db.getUserDailyPnL(uid);
        const size = parseFloat(user.paper_size) || 100;
        const lev = parseInt(user.paper_leverage) || 20;
        const wr = stats.closed > 0 ? ((parseInt(stats.wins) / parseInt(stats.closed)) * 100).toFixed(0) : 0;

        let msg = `📊 <b>Your Paper Portfolio</b>\n\n` +
          `⚙️ $${size} × ${lev}x = $${(size * lev).toFixed(0)} notional\n` +
          `📡 Signals: ${user.paper_follow ? '✅' : '❌'} | 🔗 Onchain: ${user.onchain_follow ? '✅' : '❌'}\n\n`;

        msg += `<b>Overall:</b> ${stats.closed} trades | WR: ${wr}% | P&L: <b>$${parseFloat(stats.total_pnl).toFixed(2)}</b>\n`;
        msg += `Today: $${dailyPnl.toFixed(2)}\n\n`;

        if (parseInt(sigStats.closed) > 0) {
          const sigWr = ((parseInt(sigStats.wins) / parseInt(sigStats.closed)) * 100).toFixed(0);
          msg += `📡 <b>Signals:</b> ${sigStats.closed} trades | WR: ${sigWr}% | $${parseFloat(sigStats.total_pnl).toFixed(2)}\n`;
        }
        if (parseInt(ocStats.closed) > 0) {
          const ocWr = ((parseInt(ocStats.wins) / parseInt(ocStats.closed)) * 100).toFixed(0);
          msg += `🔗 <b>Onchain:</b> ${ocStats.closed} trades | WR: ${ocWr}% | $${parseFloat(ocStats.total_pnl).toFixed(2)}\n`;
        }

        if (open.length) {
          const exchanges = this.userPaperEngine?.exchanges || this.technicalScanner?.exchanges || {};
          const { msg: posMsg, totalPnl } = await formatPositions(open, exchanges);
          const pnlColor = totalPnl >= 0 ? '🟩' : '🟥';
          msg += `\n<b>Open (${open.length})</b> ${pnlColor} $${totalPnl.toFixed(2)}\n\n`;
          msg += posMsg;
        } else {
          msg += `\nNo open trades. Use /follow or /buy <SYMBOL>`;
        }
        await ctx.replyWithHTML(msg);
      } catch (e) {
        logger.error(`/mypaper: ${e.message}`);
        ctx.replyWithHTML('⚠️ Could not load your portfolio.');
      }
    });

    // --- Per-user paper config ---
    this.bot.command('setmysize', async (ctx) => {
      try {
        const amount = parseFloat(ctx.message.text.split(' ')[1]);
        if (!amount || amount < 10 || amount > 10000) {
          return ctx.replyWithHTML('Usage: <code>/setmysize 200</code>\nRange: $10 — $10,000 (this is your margin per trade)');
        }
        await db.setUserPaperConfig(ctx.state.user.telegram_id, { paperSize: amount });
        const lev = parseInt((await db.getUser(ctx.state.user.telegram_id)).paper_leverage) || 20;
        ctx.replyWithHTML(`✅ Paper size set to <b>$${amount}</b>\nNotional per trade: $${(amount * lev).toFixed(0)} (${lev}x leverage)`);
      } catch (e) {
        logger.error(`/setmysize: ${e.message}`);
        ctx.replyWithHTML('⚠️ Failed to update size.');
      }
    });

    this.bot.command('setmyleverage', async (ctx) => {
      try {
        const lev = parseInt(ctx.message.text.split(' ')[1]);
        if (!lev || lev < 1 || lev > 50) {
          return ctx.replyWithHTML('Usage: <code>/setmyleverage 10</code>\nRange: 1x — 50x');
        }
        await db.setUserPaperConfig(ctx.state.user.telegram_id, { paperLeverage: lev });
        const size = parseFloat((await db.getUser(ctx.state.user.telegram_id)).paper_size) || 100;
        ctx.replyWithHTML(`✅ Paper leverage set to <b>${lev}x</b>\nNotional per trade: $${(size * lev).toFixed(0)} ($${size} margin)`);
      } catch (e) {
        logger.error(`/setmyleverage: ${e.message}`);
        ctx.replyWithHTML('⚠️ Failed to update leverage.');
      }
    });

    // --- Manual paper trading ---
    this.bot.command('buy', async (ctx) => {
      try {
        const symbol = (ctx.message.text.split(' ')[1] || '').toUpperCase();
        if (!symbol) return ctx.replyWithHTML('Usage: <code>/buy BTC</code>');
        if (!this.userPaperEngine) return ctx.replyWithHTML('⚠️ Paper engine not ready.');
        const result = await this.userPaperEngine.openManualTrade(ctx.state.user.telegram_id, symbol, 'long');
        ctx.replyWithHTML(
          `🟢 <b>LONG opened</b> — $${escapeHtml(symbol)}\n\n` +
          `Entry: $${result.currentPrice.toPrecision(6)}\n` +
          `Size: $${result.notional.toFixed(0)} (${result.leverage}x)\n` +
          `TP1: $${result.tp1.toPrecision(6)} | TP2: $${result.tp2.toPrecision(6)}\n` +
          `TP3: $${result.tp3.toPrecision(6)} | TP4: $${result.tp4.toPrecision(6)}\n` +
          `SL: $${result.stopLoss.toPrecision(6)}`
        );
      } catch (e) {
        ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`);
      }
    });

    this.bot.command('sell', async (ctx) => {
      try {
        const symbol = (ctx.message.text.split(' ')[1] || '').toUpperCase();
        if (!symbol) return ctx.replyWithHTML('Usage: <code>/sell BTC</code>');
        if (!this.userPaperEngine) return ctx.replyWithHTML('⚠️ Paper engine not ready.');
        const result = await this.userPaperEngine.openManualTrade(ctx.state.user.telegram_id, symbol, 'short');
        ctx.replyWithHTML(
          `🔴 <b>SHORT opened</b> — $${escapeHtml(symbol)}\n\n` +
          `Entry: $${result.currentPrice.toPrecision(6)}\n` +
          `Size: $${result.notional.toFixed(0)} (${result.leverage}x)\n` +
          `TP1: $${result.tp1.toPrecision(6)} | TP2: $${result.tp2.toPrecision(6)}\n` +
          `TP3: $${result.tp3.toPrecision(6)} | TP4: $${result.tp4.toPrecision(6)}\n` +
          `SL: $${result.stopLoss.toPrecision(6)}`
        );
      } catch (e) {
        ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`);
      }
    });

    this.bot.command('closetrade', async (ctx) => {
      try {
        const symbol = (ctx.message.text.split(' ')[1] || '').toUpperCase();
        if (!symbol) return ctx.replyWithHTML('Usage: <code>/closetrade BTC</code>');
        if (!this.userPaperEngine) return ctx.replyWithHTML('⚠️ Paper engine not ready.');
        const uid = ctx.state.user.telegram_id;
        const result = await this.userPaperEngine.closeManualTrade(uid, symbol);
        const bal = await this.userPaperEngine.getBalance(uid);
        const emoji = result.pnlUsd >= 0 ? '✅' : '❌';
        const balLine = bal != null ? `\n${bal >= 500 ? '💰' : bal >= 100 ? '⚠️' : '🔴'} Balance: <b>$${bal.toFixed(2)}</b>` : '';
        ctx.replyWithHTML(
          `${emoji} <b>Position closed</b> — $${escapeHtml(symbol)}\n\n` +
          `${result.direction === 'long' ? '🟢 LONG' : '🔴 SHORT'}\n` +
          `Entry: $${result.entry.toPrecision(6)} → Exit: $${result.exit.toPrecision(6)}\n` +
          `P&L: <b>$${result.pnlUsd.toFixed(2)}</b> (${result.pnlPct.toFixed(2)}%)${balLine}`
        );
      } catch (e) {
        ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`);
      }
    });

    // === MANUAL TRADE PANEL ===
    // /trade SYMBOL [long|short] [margin] [lev] opens the panel; /long and /short open it preset.
    // Trades are saved under the onchain executor with onchain_context.manual=true, so checkOpenTrades
    // runs TP partials / breakeven / trailing but skips the bot's time-exit, loss-cap and expiry rules.
    this.manualTradeState = {};
    this.pendingLimitOrders = new Map();

    const MT_MARGINS = [5, 10, 15, 20, 25, 30, 50, 75, 100, 200, 500, 1000];
    const MT_LEVERAGES = [1, 2, 3, 5, 7, 10, 15, 20, 25, 50, 75, 100];
    const MT_SL_PCTS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30];
    const MT_SL_ATR = [1, 1.5, 2, 3, 4];
    const MT_RISK_USD = [0.5, 1, 2, 3, 5, 10, 20, 50];
    const MT_FEE_PCT = 0.1; // ~0.05% taker each side
    const MT_TP_PRESETS = {
      safe: { label: 'Safe', mults: [1, 2, 3, 4] },
      default: { label: 'Default', mults: [1.5, 3, 5, 7] },
      runner: { label: 'Runner', mults: [2, 4, 6, 10] },
    };
    // Fixed % targets from entry (either direction). 7/12/20/30 is the pump plan; 6% TP1 banks and moves the SL
    // to entry a little sooner (219-trade replay: same profit, ~10 fewer full stop-outs).
    const MT_TP_PCT_PLANS = { p6: [6, 12, 20, 30], p7: PLAN_TP_PCTS };
    const MT_LIMIT_OFFSETS = [0.5, 1, 2, 3, 5];
    const MT_EXIT_STYLES = { tight: 'Tight', loose: 'Loose', hold: 'Hold to TP1', tponly: 'TPs only' };
    // Plain-language summary of how a style protects profit, from the executor's real parameters
    const describeExit = (style) => {
      const te = mtExec();
      const xp = te.exitParams({ onchain_context: { manual: true, exitStyle: style } });
      if (!xp.postTrail) return 'no trailing at all — your SL until TP1, then SL → entry and stays there while it closes in steps at TP2, TP3 and TP4';
      if (!xp.preTp1) return 'no breakeven or trailing until TP1 — only your SL before that; after TP1 SL → breakeven + trailing';
      return `SL → breakeven at +${xp.ppPct}% price or +${xp.ppLev}% ROI, then trails giving back up to ${Math.round(xp.giveback * 100)}% of peak profit`;
    };
    const MT_ORDER_TTL_MS = 24 * 60 * 60 * 1000;

    const fmtP = (v) => (v == null || !isFinite(v) ? '—' : Number(v).toPrecision(6));
    const fmtPct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
    const fmtUsd = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
    const isAdminCtx = (ctx) => ctx.state?.user?.role === 'admin';
    const ack = (ctx, text) => ctx.answerCbQuery(text).catch(() => {});
    const mtExec = () => this.onchainTradeExecutor;
    // Buttons that manage one trade / limit order from the message that reports it (opened, limit placed or filled,
    // dashboard notices) — the same actions as /mpositions · /orders. 🔄 💰 ✏️ open their view as a new message so the
    // report stays in the chat; ❌ and 🛡 ask first.
    const tradeKb = (id) => Markup.inlineKeyboard([
      [Markup.button.callback('🔄 Refresh', `mt_nw_pd_${id}`), Markup.button.callback('❌ Close', `mt_close_${id}`)],
      [Markup.button.callback('🛡 Breakeven', `mt_be_${id}`), Markup.button.callback('💰 Take profit', `mt_nw_tk_${id}`), Markup.button.callback('✏️ Stop', `mt_nw_sl_${id}`)],
    ]).reply_markup;
    const orderKb = (id) => Markup.inlineKeyboard([[Markup.button.callback('🔄 Check order', `mt_nw_od_${id}`), Markup.button.callback(`❌ Cancel order #${id}`, `mt_cancelorder_${id}`)]]).reply_markup;
    // A live open returns the trade without its DB id — find it by coin and account (one open trade per coin per account:
    // a bot-paper trade, e.g. the desk NY plan's, can sit beside a live one on the same coin), newest first
    const openTradeId = async (te, trade, symbol, exchangeId, mode) => trade?.id
      || (await db.getOpenTrades(te.settingsKey).catch(() => []))
        .filter(t => t.symbol === symbol && t.exchange === exchangeId && (!mode || t.mode === mode))
        .sort((a, b) => b.id - a.id)[0]?.id;
    const pairOf = (symbol) => `${symbol}/USDT:USDT`;
    const grid = (items, perRow) => {
      const rows = [];
      for (let i = 0; i < items.length; i += perRow) rows.push(items.slice(i, i + perRow));
      return rows;
    };
    const executorForSource = (source) =>
      [this.tradeExecutor, this.onchainTradeExecutor, this.swingTradeExecutor, this.dzTradeExecutor]
        .find(te => te && te.settingsKey === (source || 'main'));

    const exchangesFor = (symbol) => {
      const exs = mtExec()?.exchanges || {};
      const pref = ['binance', 'bybit', 'mexc'];
      const rank = (id) => (pref.includes(id) ? pref.indexOf(id) : pref.length);
      return Object.keys(exs).filter(id => exs[id]?.markets?.[pairOf(symbol)]).sort((a, b) => rank(a) - rank(b));
    };

    const maxLeverageFor = (st) =>
      mtExec()?.exchanges?.[st.exchangeId]?.markets?.[pairOf(st.symbol)]?.limits?.leverage?.max || null;

    const refreshMarket = async (st, force = false) => {
      if (!force && st.market && Date.now() - st.market.at < 20000) return st.market;
      const ex = mtExec().exchanges[st.exchangeId];
      const ticker = await ex.fetchTicker(pairOf(st.symbol));
      let atr = force || !st.market ? null : st.market.atr;
      if (!atr) {
        try {
          const recent = (await ex.fetchOHLCV(pairOf(st.symbol), '1h', undefined, 20)).slice(-14);
          if (recent.length) atr = recent.reduce((s, c) => s + (c[2] - c[3]), 0) / recent.length;
        } catch (e) { /* fall back below */ }
        if (!atr) atr = ticker.last * 0.02;
      }
      st.market = { price: ticker.last, atr, change24h: ticker.percentage, volume: ticker.quoteVolume, at: Date.now() };
      return st.market;
    };

    const refreshLiveBalance = async (st) => {
      try {
        const balances = await mtExec().getAllBalances();
        const bal = balances?.[st.exchangeId];
        // Bybit's unified account reports free = 0 through ccxt (53a1c67): use the wallet total then, like a market entry
        st.liveBalance = bal && !bal.error ? (bal.free > 0 ? bal.free : (bal.total || 0)) : null;
        st.liveBalanceWord = bal && !bal.error && !(bal.free > 0) && bal.total > 0 ? 'balance' : 'free';
      } catch (e) { st.liveBalance = null; }
    };

    const computeSetup = (st, mkt = st.market.price) => {
      const atr = st.market.atr;
      const sign = st.direction === 'long' ? 1 : -1;
      const entry = st.entryType === 'limit' && st.limitPrice > 0 ? st.limitPrice : mkt;
      const stopLoss = st.customSl > 0 ? st.customSl
        : st.slRiskUsd > 0 ? entry * (1 - sign * st.slRiskUsd / (st.margin * st.leverage))
        : st.slPct > 0 ? entry * (1 - sign * st.slPct / 100)
        : entry - sign * atr * (st.slAtrMult || 3);
      const risk = Math.abs(entry - stopLoss);
      let tps;
      if (st.tpPcts?.length) {
        tps = st.tpPcts.map(p => entry * (1 + sign * p / 100));
      } else if (st.customTp1 > 0) {
        const d = Math.abs(st.customTp1 - entry);
        tps = [st.customTp1, ...[2, 3, 4.5].map(m => entry + sign * d * m)];
      } else {
        tps = (MT_TP_PRESETS[st.tpPreset] || MT_TP_PRESETS.default).mults.map(m => entry + sign * risk * m);
      }
      const posSize = st.margin * st.leverage;
      const slPct = (risk / entry) * 100;
      return {
        entry, market: mkt, atr, stopLoss, tp1: tps[0], tp2: tps[1], tp3: tps[2], tp4: tps[3],
        posSize, slPct, maxLoss: (posSize * slPct) / 100, fees: (posSize * MT_FEE_PCT) / 100,
        rr: risk > 0 ? Math.abs(tps[0] - entry) / risk : 0,
        liqPrice: entry * (1 - sign / st.leverage),
        profitPct: (price) => (sign * (price - entry) / entry) * 100,
      };
    };

    const validateSetup = (st, s) => {
      const errors = [];
      const warnings = [];
      const isLong = st.direction === 'long';
      if (isLong ? s.stopLoss >= s.entry : s.stopLoss <= s.entry) {
        errors.push(`SL must be ${isLong ? 'below' : 'above'} entry for a ${st.direction}`);
      } else {
        // Approximate liquidation ignores maintenance margin, so keep SL inside 90% of that distance
        const liqBuffer = s.entry * (1 - (isLong ? 1 : -1) * 0.9 / st.leverage);
        if (isLong ? s.stopLoss <= liqBuffer : s.stopLoss >= liqBuffer) {
          errors.push(`At ${st.leverage}x you'd be liquidated (~$${fmtP(s.liqPrice)}) before your SL — lower leverage or tighten the SL`);
        }
      }
      if (isLong ? s.tp1 <= s.entry : s.tp1 >= s.entry) errors.push(`TP1 must be ${isLong ? 'above' : 'below'} entry`);
      if ([s.tp1, s.tp2, s.tp3, s.tp4, s.stopLoss].some(v => !(v > 0))) errors.push('A TP/SL level is ≤ 0 — tighten the SL or set a custom TP');
      if (st.entryType === 'limit' && !(st.limitPrice > 0)) errors.push('Limit selected but no price set — pick a preset or send /entry PRICE');
      if (st.entryType === 'limit' && st.limitPrice > 0) {
        const dist = (Math.abs(st.limitPrice - s.market) / s.market) * 100;
        if (dist > 20) warnings.push(`Limit is ${dist.toFixed(1)}% away from market`);
      }
      if (s.rr > 0 && s.rr < 1) warnings.push(`R:R is below 1 (1:${s.rr.toFixed(2)})`);
      if (st.mode === 'live') {
        if (st.liveBalance != null && st.margin > st.liveBalance) {
          warnings.push(`Margin $${st.margin} > ${st.liveBalanceWord || 'free'} $${st.liveBalance.toFixed(2)} on ${st.exchangeId} — size will be scaled down`);
        }
        warnings.push('LIVE mode — real funds');
      }
      return { errors, warnings };
    };

    // SL must stay inside ~90% of the distance to (approximate) liquidation
    const maxSlPct = (st) => 90 / st.leverage;
    const slLabelOf = (st) => (st.customSl > 0 ? 'Manual price'
      : st.slRiskUsd > 0 ? `$${st.slRiskUsd} risk`
      : st.slPct > 0 ? `${st.slPct}%`
      : `${st.slAtrMult || 3}×ATR`);
    const setSl = {
      price: (st, v) => { st.customSl = v; st.slPct = 0; st.slRiskUsd = 0; },
      pct: (st, v) => { st.slPct = v; st.customSl = 0; st.slRiskUsd = 0; },
      risk: (st, v) => { st.slRiskUsd = v; st.customSl = 0; st.slPct = 0; },
      atr: (st, v) => { st.slAtrMult = v; st.customSl = 0; st.slPct = 0; st.slRiskUsd = 0; },
    };
    const lossAt = (st, pct) => (st.margin * st.leverage * pct) / 100;

    // What the exchange will actually lock: with the margin saver on, leverage is raised as far as this SL allows
    const saverLine = (st, s) => {
      const lev = st.marginSaver ? marginSaverLeverage(s.slPct, { chosen: st.leverage, maxLev: maxLeverageFor(st) }) : st.leverage;
      const locked = (s.posSize / lev).toFixed(2);
      return st.marginSaver && lev > st.leverage
        ? `🏦 Margin saver: exchange runs <b>${lev}x</b> → locks only <b>$${locked}</b> (liq ≈ ${liquidationPct(lev).toFixed(1)}%, beyond your ${s.slPct.toFixed(1)}% SL)`
        : `🏦 Exchange locks <b>$${locked}</b> at ${lev}x${st.marginSaver ? '' : ' · margin saver OFF'}`;
    };

    const buildPanel = (st) => {
      const te = mtExec();
      const s = computeSetup(st);
      const { errors, warnings } = validateSetup(st, s);
      const isLong = st.direction === 'long';
      const isLimit = st.entryType === 'limit';
      const m = st.market;
      const slLabel = slLabelOf(st);
      const tpLabel = st.tpPcts?.length ? `Plan ${st.tpPcts.join('/')}%` : st.customTp1 > 0 ? 'Custom' : (MT_TP_PRESETS[st.tpPreset] || MT_TP_PRESETS.default).label;

      let entryLine = '🚀 Entry: <b>Market</b> (fills immediately)';
      if (isLimit && st.limitPrice > 0) {
        const below = st.limitPrice <= m.price;
        const kind = isLong ? (below ? 'buy the dip' : 'buy the breakout') : (below ? 'short the breakdown' : 'short the bounce');
        entryLine = `📍 Entry: <b>Limit $${fmtP(st.limitPrice)}</b> (${fmtPct(((st.limitPrice - m.price) / m.price) * 100)} · ${kind})`;
      } else if (isLimit) {
        entryLine = '📍 Entry: <b>Limit — price not set</b>';
      }

      const balLine = st.mode === 'live'
        ? `💼 ${st.liveBalanceWord === 'balance' ? 'Balance' : 'Free'} on ${st.exchangeId.toUpperCase()}: ${st.liveBalance != null ? `<b>$${st.liveBalance.toFixed(2)}</b>` : 'unavailable'}`
        : `💼 Paper balance: <b>$${(te.paperBalance ?? 0).toFixed(2)}</b>`;
      const tpLine = (n, emoji, price, extra = '') => {
        const pct = s.profitPct(price);
        return `${emoji} TP${n} $${fmtP(price)} (${fmtPct(pct)} · ${fmtUsd((s.posSize * pct) / 100)})${extra}`;
      };

      const lines = [
        `🔧 <b>MANUAL TRADE — ${escapeHtml(st.symbol)}</b>`,
        `${isLong ? '🟢 LONG' : '🔴 SHORT'} · ${st.mode === 'live' ? '💰 LIVE' : '📝 PAPER'} · 🏦 ${st.exchangeId.toUpperCase()}`,
        '',
        `💰 Market: <b>$${fmtP(m.price)}</b>${m.change24h != null ? ` (${fmtPct(m.change24h)} 24h)` : ''}${m.volume ? ` · Vol $${(m.volume / 1e6).toFixed(1)}M` : ''}`,
        entryLine,
        `💵 Margin <b>$${st.margin}</b> × <b>${st.leverage}x</b> = <b>$${s.posSize.toFixed(2)}</b> position`,
        saverLine(st, s),
        balLine,
        '',
        tpLine(1, '🎯', s.tp1, ` — closes ${Math.round((te.tp1ClosePct ?? 0.33) * 100)}%`),
        tpLine(2, '🎯', s.tp2),
        tpLine(3, '🎯', s.tp3),
        tpLine(4, '🏁', s.tp4),
        `🛑 SL $${fmtP(s.stopLoss)} (-${s.slPct.toFixed(2)}%) [${slLabel}]`,
        `   ↳ you lose <b>-$${s.maxLoss.toFixed(2)}</b> = ${((s.maxLoss / st.margin) * 100).toFixed(0)}% of margin (+~$${s.fees.toFixed(2)} fees)`,
        `💀 Liq ≈ $${fmtP(s.liqPrice)} · 📐 R:R 1:${s.rr.toFixed(2)}`,
      ];
      if (errors.length) lines.push('', ...errors.map(e => `⛔ ${escapeHtml(e)}`));
      if (warnings.length) lines.push('', ...warnings.map(w => `⚠️ ${escapeHtml(w)}`));
      if (st.notice) lines.push('', ...st.notice.split('\n').map(n => `ℹ️ ${n}`));
      lines.push(
        '',
        `🛡️ Exit (${MT_EXIT_STYLES[st.exitStyle]}): ${describeExit(st.exitStyle)}`,
        `<i>TP partial exits always run. The bot's time-exit and loss cap don't apply to manual trades.</i>`,
        '<i>✏️ Tap any menu, then ✏️ to type an exact value.</i>',
        '<i>💾 Mode, exchange, direction, margin, leverage, SL type, TP preset, exit style and margin saver are remembered for your next trade.</i>'
      );

      const tick = (on, label) => `${label}${on ? ' ✓' : ''}`;
      const confirmBtn = errors.length
        ? Markup.button.callback('⛔ Fix the issues above', 'mt_blocked')
        : Markup.button.callback(`✅ ${isLimit ? 'PLACE LIMIT' : 'OPEN'} ${isLong ? 'LONG' : 'SHORT'} · $${s.posSize.toFixed(0)}`, 'mt_confirm');
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback(tick(st.mode === 'paper', '📝 Paper'), 'mt_mode_paper'),
         Markup.button.callback(tick(st.mode === 'live', '💰 Live'), 'mt_mode_live')],
        [Markup.button.callback(tick(isLong, '🟢 Long'), 'mt_dir_long'),
         Markup.button.callback(tick(!isLong, '🔴 Short'), 'mt_dir_short')],
        [Markup.button.callback(isLimit ? `📍 Limit${st.limitPrice > 0 ? ` $${fmtP(st.limitPrice)}` : ''}` : '🚀 Market', 'mt_entry'),
         Markup.button.callback(`🏦 ${st.exchangeId.toUpperCase()}`, 'mt_exchange')],
        [Markup.button.callback(`💵 Margin $${st.margin}`, 'mt_margin'),
         Markup.button.callback(`⚡ ${st.leverage}x`, 'mt_lev')],
        [Markup.button.callback(`🛑 SL: ${slLabel}`, 'mt_sl'),
         Markup.button.callback(`🎯 TP: ${tpLabel}`, 'mt_tp')],
        [Markup.button.callback(`🛡️ Exit: ${MT_EXIT_STYLES[st.exitStyle]}`, 'mt_exit'),
         Markup.button.callback(`🏦 Margin saver: ${st.marginSaver ? 'ON' : 'OFF'}`, 'mt_saver')],
        [confirmBtn],
        [Markup.button.callback('🔄 Refresh price', 'mt_refresh'),
         Markup.button.callback('❌ Cancel', 'mt_cancel')],
      ]);
      return { text: lines.join('\n'), keyboard, setup: s, errors };
    };

    const renderPanel = async (ctx, st, { fresh = false, forceRefresh = false } = {}) => {
      await refreshMarket(st, forceRefresh);
      const { text, keyboard } = buildPanel(st);
      if (fresh) {
        // Strip buttons from the previous panel so only one live panel exists
        if (st.panelMsg) {
          this.bot.telegram.editMessageReplyMarkup(st.panelMsg.chatId, st.panelMsg.messageId, undefined, { inline_keyboard: [] }).catch(() => {});
        }
        const sent = await ctx.replyWithHTML(text, keyboard);
        st.panelMsg = { chatId: sent.chat.id, messageId: sent.message_id };
        return;
      }
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };

    const showMenu = (ctx, text, rows) => ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: Markup.inlineKeyboard([...rows, [Markup.button.callback('⬅️ Back', 'mt_back')]]).reply_markup,
    }).catch((e) => { if (!/not modified/i.test(e.message)) throw e; });

    // Remembered per user across panels and restarts; symbol-specific prices (custom SL/TP, limit) are not
    const prefsOf = (st) => ({
      mode: st.forcedPaper ? 'live' : st.mode,
      exchangeId: st.preferredExchange || st.exchangeId,
      direction: st.direction,
      margin: st.margin,
      leverage: st.leverage,
      slPct: st.slPct,
      slAtrMult: st.slAtrMult,
      slRiskUsd: st.slRiskUsd,
      tpPreset: st.tpPreset,
      tpPlan: st.tpPlan || null,
      exitStyle: st.exitStyle,
      marginSaver: st.marginSaver,
    });
    const prefsKey = (st) => JSON.stringify(prefsOf(st));
    const persistPrefs = async (uid, st) => {
      if (st.noPersist) return; // /check pre-filled panels never overwrite the user's defaults
      const key = prefsKey(st);
      if (key === st.savedPrefsKey) return;
      try {
        await db.saveManualPrefs(uid, prefsOf(st));
        st.savedPrefsKey = key;
      } catch (e) { logger.warn(`Saving manual trade prefs failed: ${e.message}`); }
    };

    // A panel's state for user `uid`: their saved /short · /long settings + `opts`. Shared by openPanel and the dashboard's
    // direct orders (webTrade below). → { st }, or { html, keyboard?, open? } when no panel can open (what openPanel replies).
    const panelState = async (uid, symbol, opts = {}) => {
      const te = mtExec();
      if (!te) return { html: '⚠️ Trade executor not ready.' };
      if (!/^[A-Z0-9]{1,20}$/.test(symbol)) return { html: '⚠️ Invalid symbol.' };
      const exIds = exchangesFor(symbol);
      if (!exIds.length) {
        return { html: `⚠️ ${escapeHtml(symbol)}/USDT perpetual not found on ${Object.keys(te.exchanges).join(', ')}.` };
      }
      // one open trade per coin. The dashboard (opts.transient, its account fixed per order) counts only the same account:
      // a bot-paper trade (e.g. the desk NY plan's) never touches the exchange, so it doesn't stop a live one, nor the other
      // way round. The Telegram panel keeps any open trade blocking (its account can still be switched after this check).
      const sameAcct = t => !opts.transient || !opts.mode || (t.mode === 'live') === (opts.mode === 'live');
      const open = (await db.getOpenTrades(te.settingsKey)).find(t => t.symbol === symbol && sameAcct(t));
      if (open) {
        return {
          open,
          html: `⚠️ You already have an open <b>${open.direction.toUpperCase()}</b> on ${escapeHtml(symbol)} (${open.mode}).`,
          keyboard: Markup.inlineKeyboard([[Markup.button.callback(`❌ Close ${symbol}`, `mt_close_${open.id}`)]]),
        };
      }
      const prev = this.manualTradeState[uid];
      const saved = (await db.getManualPrefs(uid).catch(() => null)) || {};
      const st = {
        symbol,
        // opts.exchangeId: the dashboard's exchange pick; else the saved one if the coin is listed there
        exchangeId: exIds.includes(opts.exchangeId) ? opts.exchangeId : exIds.includes(saved.exchangeId) ? saved.exchangeId : exIds[0],
        direction: opts.direction || saved.direction || 'short',
        mode: (opts.mode || saved.mode) === 'live' ? 'live' : 'paper',
        margin: opts.margin || saved.margin || te.maxPositionSize || 12,
        leverage: opts.leverage || saved.leverage || te.defaultLeverage || 3,
        slPct: opts.slPrice > 0 ? 0 : (opts.slPct ?? saved.slPct ?? 0),
        slAtrMult: MT_SL_ATR.includes(saved.slAtrMult) ? saved.slAtrMult : 3,
        slRiskUsd: opts.slPct || opts.slPrice > 0 ? 0 : (saved.slRiskUsd || 0),
        awaiting: null,
        customSl: opts.slPrice > 0 ? opts.slPrice : 0,   // a stop price picked on the dashboard chart
        tpPreset: MT_TP_PRESETS[saved.tpPreset] ? saved.tpPreset : 'default',
        exitStyle: opts.exitStyle || (MT_EXIT_STYLES[saved.exitStyle] ? saved.exitStyle : 'tight'),
        marginSaver: saved.marginSaver !== false,
        tpPlan: !opts.tpPcts && !(opts.tp1Price > 0) && MT_TP_PCT_PLANS[saved.tpPlan] ? saved.tpPlan : null,
        tpPcts: opts.tpPcts || (opts.tp1Price > 0 ? null : MT_TP_PCT_PLANS[saved.tpPlan]) || null,
        customTp1: opts.tp1Price > 0 ? opts.tp1Price : 0,   // TP1 price from the dashboard; TP2–4 follow as with /tp
        entryType: opts.limitPrice > 0 ? 'limit' : 'market',
        limitPrice: opts.limitPrice > 0 ? opts.limitPrice : 0,
        market: null,
        liveBalance: null,
        notice: null,
        panelMsg: prev?.panelMsg || null,
        busy: false,
        noPersist: !!opts.transient,
      };
      const notices = [];
      if (saved.exchangeId && st.exchangeId !== saved.exchangeId && !exIds.includes(saved.exchangeId)) {
        st.preferredExchange = saved.exchangeId;
        notices.push(`${escapeHtml(symbol)} isn't listed on ${saved.exchangeId.toUpperCase()} — using ${st.exchangeId.toUpperCase()}`);
      }
      if (st.mode === 'live') {
        const ex = te.exchanges[st.exchangeId];
        if (!ex?.apiKey || !ex?.secret) {
          st.mode = 'paper';
          st.forcedPaper = true;
          notices.push(`No API keys on ${st.exchangeId.toUpperCase()} — opened in Paper instead of your saved Live mode`);
        } else {
          await refreshLiveBalance(st);
        }
      }
      const maxLev = maxLeverageFor(st);
      if (maxLev && st.leverage > maxLev) {
        notices.push(`${st.leverage}x exceeds ${st.exchangeId.toUpperCase()} max — capped at ${maxLev}x`);
        st.leverage = maxLev;
      }
      if (opts.notice) notices.push(opts.notice);
      st.notice = notices.join('\n') || null;
      return { st };
    };

    const openPanel = async (ctx, symbol, opts = {}) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      const r = await panelState(ctx.from.id, symbol, opts);
      if (!r.st) return r.keyboard ? ctx.replyWithHTML(r.html, r.keyboard) : ctx.replyWithHTML(r.html);
      const { st } = r;
      // Values typed in the command (/short RLC 20 5) count as applied settings and are saved too
      // transient = pre-filled by /check: shown in the panel but not saved as the user's defaults
      const hasArgs = !opts.transient && (opts.direction || opts.margin || opts.leverage || opts.slPct != null);
      st.savedPrefsKey = hasArgs ? null : prefsKey(st);
      this.manualTradeState[ctx.from.id] = st;
      await persistPrefs(ctx.from.id, st);
      await renderPanel(ctx, st, { fresh: true });
    };

    // Bare /trade falls through to the auto-trading status command registered further down
    this.bot.command('trade', async (ctx, next) => {
      const args = ctx.message.text.trim().split(/\s+/).slice(1);
      if (!args.length) return next();
      try {
        const dirArg = (args[1] || '').toLowerCase();
        const direction = ['long', 'short'].includes(dirArg) ? dirArg : undefined;
        const [margin, lev] = args.slice(direction ? 2 : 1).map(parseFloat);
        await openPanel(ctx, args[0].toUpperCase(), {
          direction,
          margin: margin > 0 ? margin : undefined,
          leverage: lev > 0 ? Math.round(lev) : undefined,
        });
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });

    const quickOpen = (direction) => async (ctx) => {
      const args = ctx.message.text.trim().split(/\s+/).slice(1);
      if (!args.length) {
        return ctx.replyWithHTML(`Usage: <code>/${direction} SYMBOL [margin] [lev] [sl%]</code>\nExample: <code>/${direction} RLC 20 5 4</code>`);
      }
      try {
        const [margin, lev, sl] = args.slice(1).map(parseFloat);
        await openPanel(ctx, args[0].toUpperCase(), {
          direction,
          margin: margin > 0 ? margin : undefined,
          leverage: lev > 0 ? Math.round(lev) : undefined,
          slPct: sl > 0 && sl < 100 ? sl : undefined,
        });
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    };
    this.bot.command('long', quickOpen('long'));
    this.bot.command('short', quickOpen('short'));

    // Dashboard → Telegram (src/web/tradeApi.js): the web fills in a /long or /short panel and sends it to the owner's
    // chat. It is the same panel as the command — nothing is placed until the owner taps ✅ there (and, for Live,
    // "YES — place LIVE order"). Prices typed on the web come in as the panel's own custom SL / TP1 / limit values.
    // Not saved as the owner's defaults (transient), like /check's pre-filled panels.
    this.openPanelFromWeb = async (o) => {
      const uid = Number(this.pumpAutoTrader?.config?.ownerId) || config.telegram.adminIds[0];
      if (!uid) throw new Error('No owner Telegram account set (ADMIN_TELEGRAM_IDS)');
      const te = mtExec();
      if (!te) throw new Error('Trade executor not ready');
      const symbol = String(o.symbol || '').toUpperCase();
      if (!/^[A-Z0-9]{1,20}$/.test(symbol)) throw new Error('Invalid symbol');
      const exIds = exchangesFor(symbol);
      if (!exIds.length) throw new Error(`${symbol}/USDT perpetual is not listed on ${Object.keys(te.exchanges).join(', ')}`);
      const open = (await db.getOpenTrades(te.settingsKey)).find(t => t.symbol === symbol);
      if (open) return { open: { direction: open.direction, mode: open.mode, exchange: open.exchange } };
      const ctx = {
        from: { id: uid }, chat: { id: uid }, state: { user: { role: 'admin' } },
        replyWithHTML: (text, extra) => this.bot.telegram.sendMessage(uid, text, { parse_mode: 'HTML', ...(extra || {}) }),
      };
      await openPanel(ctx, symbol, {
        direction: o.direction, mode: o.mode, margin: o.margin, leverage: o.leverage,
        slPrice: o.slPrice, tp1Price: o.tp1Price, limitPrice: o.limitPrice,
        transient: true,
        notice: `📲 Filled in on the dashboard${['binance', 'bybit'].includes(o.chartExchange) ? ` (prices from the ${o.chartExchange.toUpperCase()} chart)` : ''} — check the levels, then ✅`,
      });
      const st = this.manualTradeState[uid];
      if (!st || st.symbol !== symbol || !st.market) return { sent: true };
      const s = computeSetup(st);
      const { errors } = validateSetup(st, s);
      return {
        sent: true,
        panel: {
          exchange: st.exchangeId, mode: st.mode, direction: st.direction, margin: st.margin, leverage: st.leverage,
          entryType: st.entryType, entry: s.entry, market: s.market, stopLoss: s.stopLoss, tp1: s.tp1,
          maxLoss: s.maxLoss, posSize: s.posSize, errors,
        },
      };
    };

    // --- Exact-value inputs: shared by the ✏️ buttons (type the value as a message) and /sl /tp /entry /margin /lev ---
    const num = (raw) => parseFloat(String(raw).replace(/[$,%\s]/g, ''));
    const dirWord = (st, side) => ((st.direction === 'long') === (side === 'sl') ? 'BELOW' : 'ABOVE');
    const MT_INPUTS = {
      slprice: {
        prompt: (st, s) => `Type your <b>SL price</b> for ${st.direction.toUpperCase()} ${escapeHtml(st.symbol)}.\n` +
          `Entry $${fmtP(s.entry)} → SL must be <b>${dirWord(st, 'sl')}</b> it (liquidation ≈ $${fmtP(s.liqPrice)}).\nExample: <code>${fmtP(s.entry * (1 - (st.direction === 'long' ? 1 : -1) * 0.03))}</code>`,
        apply: (st, raw) => { const v = num(raw); if (!(v > 0)) return '⚠️ Not a valid price.'; setSl.price(st, v); return null; },
      },
      slpct: {
        prompt: (st) => `Type your <b>SL distance in %</b> from entry (max ~${maxSlPct(st).toFixed(1)}% at ${st.leverage}x).\nExample: <code>3.5</code>`,
        apply: (st, raw) => { const v = num(raw); if (!(v > 0 && v < 100)) return '⚠️ Enter a % between 0 and 100.'; setSl.pct(st, v); return null; },
      },
      slrisk: {
        prompt: (st) => `Type the <b>max $ you're willing to lose</b> if the SL hits — the SL is placed to match.\n` +
          `Position $${(st.margin * st.leverage).toFixed(2)} · up to ~$${lossAt(st, maxSlPct(st)).toFixed(2)} before liquidation.\nExample: <code>3</code>`,
        apply: (st, raw) => { const v = num(raw); if (!(v > 0)) return '⚠️ Enter a dollar amount above 0.'; setSl.risk(st, v); return null; },
      },
      tp: {
        prompt: (st, s) => `Type your <b>TP1 price</b> (TP2-4 scale from it). Must be <b>${dirWord(st, 'tp')}</b> entry $${fmtP(s.entry)}. Send <code>auto</code> for R-multiple targets.`,
        apply: (st, raw) => { st.tpPcts = null; st.tpPlan = null; if (raw === 'auto') { st.customTp1 = 0; return null; } const v = num(raw); if (!(v > 0)) return '⚠️ Not a valid price.'; st.customTp1 = v; return null; },
      },
      entry: {
        prompt: (st) => `Type your <b>limit entry price</b> (market $${fmtP(st.market.price)}). Send <code>market</code> to enter at market.`,
        apply: (st, raw) => { if (raw === 'market') { st.entryType = 'market'; st.limitPrice = 0; return null; } const v = num(raw); if (!(v > 0)) return '⚠️ Not a valid price.'; st.entryType = 'limit'; st.limitPrice = v; return null; },
      },
      margin: {
        prompt: () => 'Type your <b>margin in $</b> (your collateral). Example: <code>37</code>',
        apply: (st, raw) => { const v = num(raw); if (!(v >= 1 && v <= 100000)) return '⚠️ Margin must be between 1 and 100000.'; st.margin = v; return null; },
      },
      lev: {
        prompt: (st) => `Type your <b>leverage</b> (1–${maxLeverageFor(st) || 125}x on ${st.exchangeId}). Example: <code>7</code>`,
        apply: (st, raw) => { const v = Math.round(num(raw)); const max = maxLeverageFor(st) || 125; if (!(v >= 1 && v <= max)) return `⚠️ Leverage must be 1–${max}x on ${st.exchangeId}.`; st.leverage = v; return null; },
      },
      sizerisk: {
        prompt: (st, s) => `Type the <b>$ you want to lose</b> if your SL (${s.slPct.toFixed(2)}% away) hits — margin is sized to match at ${st.leverage}x.\nExample: <code>5</code>`,
        apply: (st, raw) => {
          const v = num(raw);
          if (!(v > 0)) return '⚠️ Enter a dollar amount above 0.';
          if (st.slRiskUsd > 0) return '⚠️ Your SL is set by $ risk — pick a % or price SL first.';
          const s = computeSetup(st);
          const margin = Math.round((v / (s.slPct / 100) / st.leverage) * 100) / 100;
          if (!(margin >= 1)) return `⚠️ That needs only $${margin} margin — minimum is $1.`;
          st.margin = margin;
          return null;
        },
      },
    };

    const applyAndRefresh = async (ctx, st, field, raw) => {
      const err = MT_INPUTS[field].apply(st, raw.toLowerCase());
      if (err) return err;
      st.awaiting = null;
      await persistPrefs(ctx.from.id, st);
      await renderPanel(ctx, st, { fresh: true });
      return null;
    };

    const slashSetter = (name, field, usage, route = () => field) => {
      this.bot.command(name, async (ctx) => {
        if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
        const st = this.manualTradeState[ctx.from.id];
        if (!st) return ctx.replyWithHTML('⚠️ No trade panel open. Start one with <code>/trade SYMBOL</code>.');
        const raw = (ctx.message.text.trim().split(/\s+/)[1] || '').toLowerCase();
        if (!raw) return ctx.replyWithHTML(usage);
        if (name === 'sl' && /^\d*\.?\d*x?atr$/.test(raw)) {
          const m = parseFloat(raw) || 3;
          setSl.atr(st, m);
          await persistPrefs(ctx.from.id, st);
          return renderPanel(ctx, st, { fresh: true }).catch(e => ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`));
        }
        try {
          const err = await applyAndRefresh(ctx, st, route(raw), raw);
          if (err) ctx.replyWithHTML(err);
        } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
      });
    };
    slashSetter('sl', 'slprice', 'Usage: <code>/sl 1.234</code> (price) · <code>/sl 4%</code> · <code>/sl $3</code> (risk) · <code>/sl 2atr</code>',
      (raw) => (raw.endsWith('%') ? 'slpct' : raw.startsWith('$') ? 'slrisk' : 'slprice'));
    slashSetter('tp', 'tp', 'Usage: <code>/tp 1.5</code> (TP1 price — TP2-4 scale from it) · <code>/tp auto</code>');
    slashSetter('entry', 'entry', 'Usage: <code>/entry 1.2</code> (limit price) · <code>/entry market</code>');
    slashSetter('margin', 'margin', 'Usage: <code>/margin 40</code>');
    slashSetter('lev', 'lev', 'Usage: <code>/lev 7</code>');

    // A typed reply after tapping ✏️ (non-command text only; everything else passes through)
    this.bot.on('text', async (ctx, next) => {
      const st = this.manualTradeState[ctx.from?.id];
      const text = (ctx.message?.text || '').trim();
      if (!st?.awaiting || text.startsWith('/') || !isAdminCtx(ctx)) return next();
      if (Date.now() - st.awaiting.at > 10 * 60000) { st.awaiting = null; return next(); }
      if (/^(cancel|x|back)$/i.test(text)) {
        st.awaiting = null;
        return renderPanel(ctx, st, { fresh: true }).catch(() => {});
      }
      try {
        const err = await applyAndRefresh(ctx, st, st.awaiting.field, text);
        if (err) await ctx.replyWithHTML(`${err}\nTry again, or send <code>cancel</code>.`);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    // Panel button handler: admin-only, and only for the user's current panel message
    const mtAction = (trigger, handler) => {
      this.bot.action(trigger, async (ctx) => {
        if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
        const st = this.manualTradeState[ctx.from.id];
        const msgId = ctx.callbackQuery?.message?.message_id;
        if (!st || (st.panelMsg && msgId !== st.panelMsg.messageId)) {
          return ctx.answerCbQuery('This panel is closed or outdated — run /trade SYMBOL again', { show_alert: true }).catch(() => {});
        }
        try {
          await handler(ctx, st);
          if (this.manualTradeState[ctx.from.id] === st) await persistPrefs(ctx.from.id, st);
        } catch (e) {
          logger.error(`Manual trade panel: ${e.message}`);
          await ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {});
        }
      });
    };

    mtAction('mt_back', async (ctx, st) => { await ack(ctx); await renderPanel(ctx, st); });
    mtAction('mt_refresh', async (ctx, st) => { await ack(ctx, 'Price refreshed'); await renderPanel(ctx, st, { forceRefresh: true }); });
    mtAction('mt_blocked', async (ctx, st) => {
      const { errors } = validateSetup(st, computeSetup(st));
      await ctx.answerCbQuery(errors[0] || 'Fix the issues shown in the panel', { show_alert: true }).catch(() => {});
    });
    mtAction('mt_cancel', async (ctx) => {
      await ack(ctx, 'Cancelled');
      delete this.manualTradeState[ctx.from.id];
      await ctx.editMessageText('❌ Manual trade cancelled.').catch(() => {});
    });

    mtAction('mt_mode_paper', async (ctx, st) => {
      await ack(ctx, 'Paper');
      st.mode = 'paper';
      st.forcedPaper = false;
      await renderPanel(ctx, st);
    });
    mtAction('mt_mode_live', async (ctx, st) => {
      const ex = mtExec().exchanges[st.exchangeId];
      if (!ex?.apiKey || !ex?.secret) {
        return ctx.answerCbQuery(`No API keys for ${st.exchangeId} — live trading unavailable there`, { show_alert: true }).catch(() => {});
      }
      await ack(ctx, 'LIVE — real funds');
      st.mode = 'live';
      st.forcedPaper = false;
      await refreshLiveBalance(st);
      await renderPanel(ctx, st);
    });

    for (const dir of ['long', 'short']) {
      mtAction(`mt_dir_${dir}`, async (ctx, st) => {
        await ack(ctx, dir === 'long' ? 'Long' : 'Short');
        if (st.direction !== dir) {
          // Custom price levels belong to the old direction — reset them
          st.direction = dir;
          st.customSl = 0;
          st.customTp1 = 0;
          // % plans work in both directions; a plan pre-filled from /check does not
          st.tpPcts = MT_TP_PCT_PLANS[st.tpPlan] || null;
          if (st.entryType === 'limit') st.limitPrice = 0;
        }
        await renderPanel(ctx, st);
      });
    }

    mtAction('mt_margin', async (ctx, st) => {
      await ack(ctx);
      await refreshMarket(st);
      const s = computeSetup(st);
      const btns = MT_MARGINS.map(v => Markup.button.callback(`$${v}${st.margin === v ? ' ✓' : ''}`, `mt_m_${v}`));
      const rows = [...grid(btns, 4), [Markup.button.callback('✏️ Type amount', 'mt_in_margin')]];
      let text = `💵 <b>MARGIN</b> (your collateral)\n\nCurrent: <b>$${st.margin}</b> × ${st.leverage}x = $${s.posSize.toFixed(2)} position\n` +
        `At your SL (${s.slPct.toFixed(2)}%) you lose <b>-$${s.maxLoss.toFixed(2)}</b>`;
      if (st.slRiskUsd > 0) {
        text += `\n\n<i>Your SL is set by $ risk, so it moves with margin — the loss stays $${st.slRiskUsd}.</i>`;
      } else {
        // Size by risk: margin so that hitting the current SL costs exactly $X
        const sized = MT_RISK_USD.map(u => ({ u, m: Math.round((u / (s.slPct / 100) / st.leverage) * 100) / 100 })).filter(x => x.m >= 1 && x.m <= 100000);
        rows.push(...grid(sized.map(x => Markup.button.callback(`lose $${x.u} → $${x.m}`, `mt_mr_${x.u}`)), 3));
        rows.push([Markup.button.callback('✏️ Size by $ to lose', 'mt_in_sizerisk')]);
        text += `\n\n<b>Size by risk:</b> pick how much you'd lose at your SL — margin is set to match.`;
      }
      await showMenu(ctx, text, rows);
    });
    mtAction(/^mt_mr_(\d+(?:\.\d+)?)$/, async (ctx, st) => {
      const err = MT_INPUTS.sizerisk.apply(st, ctx.match[1]);
      if (err) return ctx.answerCbQuery(err.replace('⚠️ ', ''), { show_alert: true }).catch(() => {});
      await ack(ctx, `Margin $${st.margin} → lose $${ctx.match[1]} at SL`);
      await renderPanel(ctx, st);
    });
    mtAction(/^mt_m_(\d+)$/, async (ctx, st) => {
      st.margin = Number(ctx.match[1]);
      await ack(ctx, `$${st.margin}`);
      await renderPanel(ctx, st);
    });

    mtAction('mt_lev', async (ctx, st) => {
      await ack(ctx);
      const max = maxLeverageFor(st);
      const options = MT_LEVERAGES.filter(v => !max || v <= max);
      const btns = options.map(v => Markup.button.callback(`${v}x${st.leverage === v ? ' ✓' : ''}`, `mt_l_${v}`));
      await showMenu(ctx, `⚡ <b>LEVERAGE</b>\n\nCurrent: <b>${st.leverage}x</b>${max ? ` · ${st.exchangeId} max ${max}x` : ''}\n` +
        `<i>Higher leverage = closer liquidation: max SL ≈ ${maxSlPct(st).toFixed(1)}% at ${st.leverage}x.</i>`,
        [...grid(btns, 4), [Markup.button.callback('✏️ Type leverage', 'mt_in_lev')]]);
    });
    mtAction(/^mt_l_(\d+)$/, async (ctx, st) => {
      st.leverage = Number(ctx.match[1]);
      await ack(ctx, `${st.leverage}x`);
      await renderPanel(ctx, st);
    });

    // ✏️ — ask for an exact value; the next plain message is captured by the text handler above
    mtAction(/^mt_in_(slprice|slpct|slrisk|tp|entry|margin|lev|sizerisk)$/, async (ctx, st) => {
      await ack(ctx);
      await refreshMarket(st);
      const field = ctx.match[1];
      st.awaiting = { field, at: Date.now() };
      await ctx.replyWithHTML(`✏️ ${MT_INPUTS[field].prompt(st, computeSetup(st))}\n\n<i>Send the value as a message, or</i> <code>cancel</code>.`);
    });

    mtAction('mt_sl', async (ctx, st) => {
      await ack(ctx);
      await refreshMarket(st);
      const s = computeSetup(st);
      const sign = st.direction === 'long' ? 1 : -1;
      const posSize = st.margin * st.leverage;
      const limitPct = maxSlPct(st);
      const atrPct = (s.atr / s.entry) * 100;
      const money = (v) => `$${v < 10 ? v.toFixed(2) : v.toFixed(1)}`;
      const isPct = !st.customSl && !st.slRiskUsd && st.slPct > 0;
      const isAtr = !st.customSl && !st.slRiskUsd && !st.slPct;

      const pctBtns = MT_SL_PCTS.map(v => (v >= limitPct
        ? Markup.button.callback(`⛔ ${v}%`, 'mt_sl_liq')
        : Markup.button.callback(`${isPct && st.slPct === v ? '✓ ' : ''}${v}% −${money(lossAt(st, v))}`, `mt_slp_${v}`)));
      const atrBtns = MT_SL_ATR.map(m => {
        const pct = m * atrPct;
        return pct >= limitPct
          ? Markup.button.callback(`⛔ ${m}×ATR`, 'mt_sl_liq')
          : Markup.button.callback(`${isAtr && (st.slAtrMult || 3) === m ? '✓ ' : ''}${m}×ATR −${money(lossAt(st, pct))}`, `mt_sla_${m}`);
      });
      const riskBtns = MT_RISK_USD.filter(u => (u / posSize) * 100 >= 0.1).map(u => {
        const pct = (u / posSize) * 100;
        return pct >= limitPct
          ? Markup.button.callback(`⛔ $${u}`, 'mt_sl_liq')
          : Markup.button.callback(`${st.slRiskUsd === u ? '✓ ' : ''}lose $${u} (${pct.toFixed(1)}%)`, `mt_slr_${u}`);
      });

      // Price / loss table for every % option, from the actual entry (limit price when set)
      const rows = MT_SL_PCTS.filter(v => v < limitPct).map(v => {
        const price = s.entry * (1 - sign * v / 100);
        const loss = lossAt(st, v);
        return `${(v + '%').padStart(5)}  ${fmtP(price).padStart(10)}  ${('-' + money(loss)).padStart(8)}  ${(((loss / st.margin) * 100).toFixed(0) + '%').padStart(5)}`;
      });
      const entryLabel = st.entryType === 'limit' && st.limitPrice > 0 ? `Limit $${fmtP(s.entry)}` : `Market $${fmtP(s.entry)}`;
      const text =
        `🛑 <b>STOP LOSS — ${st.direction === 'long' ? '🟢 LONG' : '🔴 SHORT'} ${escapeHtml(st.symbol)}</b>\n\n` +
        `Entry: <b>${entryLabel}</b> · Position <b>$${posSize.toFixed(2)}</b> ($${st.margin} × ${st.leverage}x)\n` +
        `💀 Liquidation ≈ $${fmtP(s.liqPrice)} — SL must stay under <b>${limitPct.toFixed(1)}%</b>\n` +
        `Current: <b>${slLabelOf(st)}</b> → $${fmtP(s.stopLoss)} · lose <b>-$${s.maxLoss.toFixed(2)}</b> (${((s.maxLoss / st.margin) * 100).toFixed(0)}% of margin)\n\n` +
        `<pre>  SL     SL price      Loss  %marg\n${rows.join('\n')}</pre>\n` +
        `ATR (1h) ≈ ${atrPct.toFixed(2)}% · Fees ≈ $${s.fees.toFixed(2)} round trip (not included)\n\n` +
        `<b>% from entry</b> · <b>ATR</b> = scales with volatility · <b>lose $X</b> = SL placed so a hit costs exactly that`;
      await showMenu(ctx, text, [
        ...grid(pctBtns, 4),
        ...grid(atrBtns, 3),
        ...grid(riskBtns, 4),
        [Markup.button.callback('✏️ Price', 'mt_in_slprice'), Markup.button.callback('✏️ %', 'mt_in_slpct'), Markup.button.callback('✏️ $ to lose', 'mt_in_slrisk')],
      ]);
    });
    mtAction('mt_sl_liq', async (ctx, st) => {
      await ctx.answerCbQuery(`At ${st.leverage}x you'd be liquidated before that SL (max ~${maxSlPct(st).toFixed(1)}%). Lower the leverage to use a wider SL.`, { show_alert: true }).catch(() => {});
    });
    mtAction(/^mt_slp_(\d+(?:\.\d+)?)$/, async (ctx, st) => {
      setSl.pct(st, Number(ctx.match[1]));
      await ack(ctx, `SL ${st.slPct}% · lose $${lossAt(st, st.slPct).toFixed(2)}`);
      await renderPanel(ctx, st);
    });
    mtAction(/^mt_sla_(\d+(?:\.\d+)?)$/, async (ctx, st) => {
      setSl.atr(st, Number(ctx.match[1]));
      await ack(ctx, `SL ${st.slAtrMult}×ATR`);
      await renderPanel(ctx, st);
    });
    mtAction(/^mt_slr_(\d+(?:\.\d+)?)$/, async (ctx, st) => {
      setSl.risk(st, Number(ctx.match[1]));
      await ack(ctx, `SL placed to lose $${st.slRiskUsd}`);
      await renderPanel(ctx, st);
    });

    mtAction('mt_tp', async (ctx, st) => {
      await ack(ctx);
      const btns = Object.entries(MT_TP_PRESETS).map(([key, p]) =>
        [Markup.button.callback(`${p.label} ${p.mults.join('/')}R${!st.customTp1 && !st.tpPcts?.length && st.tpPreset === key ? ' ✓' : ''}`, `mt_tpp_${key}`)]);
      const samePcts = (a) => st.tpPcts?.length === a.length && a.every((v, i) => v === st.tpPcts[i]);
      const pctBtns = Object.entries(MT_TP_PCT_PLANS).map(([key, pcts]) =>
        [Markup.button.callback(`${pcts.join('/')}% from entry${samePcts(pcts) ? ' ✓' : ''}`, `mt_tpc_${key}`)]);
      const current = st.tpPcts?.length ? `${st.tpPcts.join('/')}% from entry`
        : st.customTp1 > 0 ? `Custom TP1 $${fmtP(st.customTp1)}` : MT_TP_PRESETS[st.tpPreset].label;
      await showMenu(ctx,
        `🎯 <b>TAKE PROFIT</b>\n\n<b>R targets</b> are multiples of your risk (R = distance to SL).\n` +
        `<b>% targets</b> are fixed distances from entry — 7/12/20/30 is the pump plan, 6/12/20/30 takes TP1 a little sooner.\n` +
        `Current: <b>${current}</b>\n\n` +
        `Or tap ✏️ to type an exact TP1 price (TP2-4 scale from it).`,
        [...btns, ...pctBtns, [Markup.button.callback('✏️ Type TP1 price', 'mt_in_tp')]]);
    });
    mtAction('mt_exit', async (ctx, st) => {
      await ack(ctx);
      const btns = Object.entries(MT_EXIT_STYLES).map(([key, label]) =>
        [Markup.button.callback(`${label}${st.exitStyle === key ? ' ✓' : ''}`, `mt_xs_${key}`)]);
      const lines = Object.entries(MT_EXIT_STYLES).map(([key, label]) => `<b>${label}</b>: ${describeExit(key)}`);
      await showMenu(ctx,
        `🛡️ <b>EXIT STYLE</b> — how profit is protected before your TPs\n\n${lines.join('\n\n')}\n\n` +
        `<i>Looser = winners run further, but more profit is given back on a reversal.</i>`, btns);
    });
    mtAction('mt_saver', async (ctx, st) => {
      st.marginSaver = !st.marginSaver;
      await ack(ctx, st.marginSaver ? 'Margin saver ON — only the margin the trade can lose is locked' : 'Margin saver OFF — exchange uses your leverage');
      await renderPanel(ctx, st);
    });
    mtAction(/^mt_xs_(tight|loose|hold|tponly)$/, async (ctx, st) => {
      st.exitStyle = ctx.match[1];
      await ack(ctx, MT_EXIT_STYLES[st.exitStyle]);
      await renderPanel(ctx, st);
    });

    mtAction(/^mt_tpp_(safe|default|runner)$/, async (ctx, st) => {
      st.tpPreset = ctx.match[1];
      st.tpPcts = null;
      st.tpPlan = null;
      st.customTp1 = 0;
      await ack(ctx, MT_TP_PRESETS[st.tpPreset].label);
      await renderPanel(ctx, st);
    });
    mtAction(/^mt_tpc_(p6|p7)$/, async (ctx, st) => {
      st.tpPlan = ctx.match[1];
      st.tpPcts = MT_TP_PCT_PLANS[st.tpPlan];
      st.customTp1 = 0;
      await ack(ctx, `TP ${st.tpPcts.join('/')}%`);
      await renderPanel(ctx, st);
    });

    mtAction('mt_entry', async (ctx, st) => {
      await ack(ctx);
      await refreshMarket(st);
      const isLong = st.direction === 'long';
      const offsetBtns = MT_LIMIT_OFFSETS.map(off => {
        const price = st.market.price * (1 - (isLong ? 1 : -1) * off / 100);
        return Markup.button.callback(`${isLong ? '−' : '+'}${off}% ($${fmtP(price)})`, `mt_lim_${off}`);
      });
      await showMenu(ctx,
        `🚀 <b>ENTRY</b>\n\nMarket: <b>$${fmtP(st.market.price)}</b>\n\n` +
        `<b>Market</b> fills immediately.\n<b>Limit</b> waits for your price (checked every minute, expires in 24h).\n\n` +
        `Quick ${isLong ? 'pullback (below market)' : 'bounce (above market)'} limits below, or tap ✏️ to type any price.\n` +
        `<i>A long limit above market (or short below) acts as a breakout entry. SL and risk are recalculated from the limit price.</i>`,
        [[Markup.button.callback(`🚀 Market${st.entryType === 'market' ? ' ✓' : ''}`, 'mt_entry_market')], ...grid(offsetBtns, 2),
         [Markup.button.callback('✏️ Type limit price', 'mt_in_entry')]]);
    });
    mtAction('mt_entry_market', async (ctx, st) => {
      await ack(ctx, 'Market');
      st.entryType = 'market';
      st.limitPrice = 0;
      await renderPanel(ctx, st);
    });
    mtAction(/^mt_lim_(\d+(?:\.\d+)?)$/, async (ctx, st) => {
      const off = parseFloat(ctx.match[1]);
      await refreshMarket(st);
      st.entryType = 'limit';
      st.limitPrice = Number((st.market.price * (1 - (st.direction === 'long' ? 1 : -1) * off / 100)).toPrecision(6));
      await ack(ctx, `Limit $${fmtP(st.limitPrice)}`);
      await renderPanel(ctx, st);
    });

    mtAction('mt_exchange', async (ctx, st) => {
      await ack(ctx);
      const te = mtExec();
      const btns = exchangesFor(st.symbol).map(id => {
        const keys = te.exchanges[id]?.apiKey ? '🔑' : '📝';
        return Markup.button.callback(`${id.toUpperCase()} ${keys}${st.exchangeId === id ? ' ✓' : ''}`, `mt_ex_${id}`);
      });
      await showMenu(ctx, `🏦 <b>EXCHANGE</b>\n\n${escapeHtml(st.symbol)} perpetual is listed on:\n🔑 = API keys set (live OK) · 📝 = paper only`, grid(btns, 2));
    });
    mtAction(/^mt_ex_([a-z0-9]+)$/, async (ctx, st) => {
      const id = ctx.match[1];
      if (!exchangesFor(st.symbol).includes(id)) return ack(ctx, 'Not available');
      const ex = mtExec().exchanges[id];
      if (st.mode === 'live' && (!ex?.apiKey || !ex?.secret)) {
        return ctx.answerCbQuery(`No API keys for ${id} — switch to Paper first`, { show_alert: true }).catch(() => {});
      }
      await ack(ctx, id.toUpperCase());
      st.exchangeId = id;
      st.preferredExchange = null;
      st.market = null;
      const max = maxLeverageFor(st);
      if (max && st.leverage > max) st.leverage = max;
      if (st.mode === 'live') await refreshLiveBalance(st);
      await renderPanel(ctx, st);
    });

    const executeManual = async (ctx, st) => {
      if (st.busy) return;
      st.busy = true;
      try {
        const te = mtExec();
        await refreshMarket(st, true);
        const s = computeSetup(st);
        if (validateSetup(st, s).errors.length) {
          await ctx.replyWithHTML('⚠️ Price moved and the setup is no longer valid — review the panel.').catch(() => {});
          return renderPanel(ctx, st);
        }
        const isLong = st.direction === 'long';
        const dirLabel = isLong ? '🟢 LONG' : '🔴 SHORT';
        const modeLabel = st.mode === 'live' ? '💰 LIVE' : '📝 PAPER';

        if (st.entryType === 'limit') {
          const cfg = {
            symbol: st.symbol, exchangeId: st.exchangeId, direction: st.direction, mode: st.mode,
            margin: st.margin, leverage: st.leverage, limitPrice: st.limitPrice,
            trigger: st.limitPrice <= s.market ? 'below' : 'above',
            stopLoss: s.stopLoss, tp1: s.tp1, tp2: s.tp2, tp3: s.tp3, tp4: s.tp4, atr: s.atr,
            exitStyle: st.exitStyle,
            marginSaver: st.marginSaver,
            // A price the user typed stays put when the levels move with the real fill
            slFixed: st.customSl > 0, tpFixed: !(st.tpPcts?.length) && st.customTp1 > 0,
            placedAt: Date.now(), expiresAt: Date.now() + MT_ORDER_TTL_MS,
          };
          // A stop entry from the dashboard: held by the exchange, or not placed at all. Never another kind of order.
          if (st.stopEntry) {
            let real;
            try {
              const problem = manualLimits.stopEntryProblem(cfg, s.market);
              if (problem) throw new Error(problem);
              real = await manualLimits.placeEntryStop(te, cfg);
            } catch (e) {
              logger.warn(`Manual stop entry ${st.symbol} not placed: ${e.message}`);
              return ctx.editMessageText(`⚠️ <b>Stop entry NOT placed</b> — ${escapeHtml(st.symbol)}\n\n${escapeHtml(e.message)}`, { parse_mode: 'HTML' });
            }
            Object.assign(cfg, { real: true, ...real });
            let id;
            try {
              id = await db.saveManualOrder(ctx.chat.id, st.symbol, cfg);
            } catch (e) {
              // Not tracked → don't leave it on the exchange
              const left = await manualLimits.cancelEntryOrder(te, cfg).catch(() => null);
              if (!left || left.status === 'open') await ctx.replyWithHTML(`🚨 <b>CHECK ${escapeHtml(st.symbol)} ON ${st.exchangeId.toUpperCase()} NOW</b>\n\nA stop entry is on the exchange but the bot could not save it. Cancel it there.`).catch(() => {});
              throw e;
            }
            this.pendingLimitOrders.set(id, { id, chatId: ctx.chat.id, ...cfg });
            delete this.manualTradeState[ctx.from.id];
            const scaled = cfg.positionSize < s.posSize * 0.99 ? ` (scaled to your free margin)` : '';
            return ctx.editMessageText(
              `⚡ <b>STOP ENTRY #${id} ON ${st.exchangeId.toUpperCase()}</b> — ${escapeHtml(st.symbol)}\n\n` +
              `${dirLabel} · ${modeLabel} · ${st.exchangeId.toUpperCase()}\n` +
              `⚡ Enters at market when price ${isLong ? 'rises' : 'falls'} to <b>$${fmtP(st.limitPrice)}</b> (market $${fmtP(s.market)})\n` +
              `💵 $${cfg.positionSize.toFixed(2)} at ${cfg.exLeverage}x${scaled}\n` +
              `🎯 TP1 $${fmtP(s.tp1)} · TP2 $${fmtP(s.tp2)} · TP3 $${fmtP(s.tp3)} · TP4 $${fmtP(s.tp4)}\n` +
              `🛑 SL $${fmtP(s.stopLoss)} (-$${s.maxLoss.toFixed(2)})\n\n` +
              `⏳ <i>A fast move can fill past your price · the bot places the stop and TPs within seconds of the fill · expires in 24h</i>`,
              { parse_mode: 'HTML', reply_markup: orderKb(id) }
            );
          }
          // Live long below / short above market on Binance or Bybit: a real limit order on the exchange book
          if (manualLimits.wantsRealLimit(cfg, s.market)) {
            let real;
            try {
              real = await manualLimits.placeEntryLimit(te, cfg);
            } catch (e) {
              logger.warn(`Manual limit ${st.symbol} not placed: ${e.message}`);
              return ctx.editMessageText(`⚠️ <b>Limit order NOT placed</b> — ${escapeHtml(st.symbol)}\n\n${escapeHtml(e.message)}`, { parse_mode: 'HTML' });
            }
            Object.assign(cfg, { real: true, ...real });
            let id;
            try {
              id = await db.saveManualOrder(ctx.chat.id, st.symbol, cfg);
            } catch (e) {
              // Not tracked → don't leave it on the exchange
              await manualLimits.cancelEntryOrder(te, cfg).catch(() => {});
              throw e;
            }
            this.pendingLimitOrders.set(id, { id, chatId: ctx.chat.id, ...cfg });
            delete this.manualTradeState[ctx.from.id];
            const scaled = cfg.positionSize < s.posSize * 0.99 ? ` (scaled to your free margin)` : '';
            return ctx.editMessageText(
              `📍 <b>LIMIT ORDER #${id} ON ${st.exchangeId.toUpperCase()}</b> — ${escapeHtml(st.symbol)}\n\n` +
              `${dirLabel} · ${modeLabel} · ${st.exchangeId.toUpperCase()}\n` +
              `📍 Limit: <b>$${fmtP(st.limitPrice)}</b> — resting on the ${st.exchangeId.toUpperCase()} order book (market $${fmtP(s.market)})\n` +
              `💵 $${cfg.positionSize.toFixed(2)} at ${cfg.exLeverage}x${scaled}\n` +
              `🎯 TP1 $${fmtP(s.tp1)} · TP2 $${fmtP(s.tp2)} · TP3 $${fmtP(s.tp3)} · TP4 $${fmtP(s.tp4)}\n` +
              `🛑 SL $${fmtP(s.stopLoss)} (-$${s.maxLoss.toFixed(2)})\n\n` +
              `⏳ <i>Fills at your price or better · the bot places the stop and TPs within ~15 s of the fill, from the real fill price · expires in 24h · margin is reserved while it waits</i>`,
              { parse_mode: 'HTML', reply_markup: orderKb(id) }
            );
          }
          const id = await db.saveManualOrder(ctx.chat.id, st.symbol, cfg);
          this.pendingLimitOrders.set(id, { id, chatId: ctx.chat.id, ...cfg });
          delete this.manualTradeState[ctx.from.id];
          return ctx.editMessageText(
            `📍 <b>LIMIT ORDER #${id} PLACED</b> — ${escapeHtml(st.symbol)}\n\n` +
            `${dirLabel} · ${modeLabel} · ${st.exchangeId.toUpperCase()}\n` +
            `📍 Entry: <b>$${fmtP(st.limitPrice)}</b> (market $${fmtP(s.market)})\n` +
            `💵 $${st.margin} × ${st.leverage}x = $${s.posSize.toFixed(2)}\n` +
            `🎯 TP1 $${fmtP(s.tp1)} · TP2 $${fmtP(s.tp2)} · TP3 $${fmtP(s.tp3)} · TP4 $${fmtP(s.tp4)}\n` +
            `🛑 SL $${fmtP(s.stopLoss)} (-$${s.maxLoss.toFixed(2)})\n\n` +
            `⏳ <i>Fills when price ${cfg.trigger === 'below' ? 'drops to' : 'rises to'} $${fmtP(st.limitPrice)} · expires in 24h · survives restarts</i>`,
            { parse_mode: 'HTML', reply_markup: orderKb(id) }
          );
        }

        const trade = await te.openManualTrade({
          symbol: st.symbol, exchangeId: st.exchangeId, direction: st.direction, mode: st.mode,
          entryPrice: s.entry, positionSize: s.posSize, leverage: st.leverage,
          tp1: s.tp1, tp2: s.tp2, tp3: s.tp3, tp4: s.tp4, stopLoss: s.stopLoss, atr: s.atr,
          marginSaver: st.marginSaver,
          context: { margin: st.margin, exitStyle: st.exitStyle },
        });
        delete this.manualTradeState[ctx.from.id];
        if (!trade) {
          return ctx.editMessageText(
            `⚠️ <b>Live order NOT placed</b> — ${escapeHtml(st.symbol)}\n\nThe executor skipped it (existing exchange position, below minimum size, low liquidity or price drift). Check the bot notification for the exact reason.`,
            { parse_mode: 'HTML' }
          );
        }
        const lev = trade.leverage || st.leverage;
        const size = trade.positionSize || s.posSize;
        const levNote = lev > st.leverage && st.marginSaver
          ? ` (🏦 margin saver: locks $${(size / lev).toFixed(2)}, liq ≈ ${liquidationPct(lev).toFixed(1)}%)`
          : lev !== st.leverage ? ` (exchange allowed ${lev}x, not ${st.leverage}x)` : '';
        const tid = await openTradeId(te, trade, st.symbol, st.exchangeId, st.mode);
        await ctx.editMessageText(
          `${isLong ? '🟢' : '🔴'} <b>MANUAL ${st.direction.toUpperCase()} OPENED</b> — ${escapeHtml(st.symbol)}\n\n` +
          `${modeLabel} · ${st.exchangeId.toUpperCase()}\n` +
          `💰 Entry: <b>$${fmtP(trade.entryPrice)}</b>\n` +
          `💵 $${size.toFixed(2)} position at ${lev}x${levNote}\n\n` +
          `🎯 TP1 $${fmtP(s.tp1)} · TP2 $${fmtP(s.tp2)}\n🎯 TP3 $${fmtP(s.tp3)} · TP4 $${fmtP(s.tp4)}\n` +
          `🛑 SL $${fmtP(s.stopLoss)} · 💀 Liq ≈ $${fmtP(s.liqPrice)}\n\n` +
          `🛡️ Exit: <b>${MT_EXIT_STYLES[st.exitStyle]}</b> — ${describeExit(st.exitStyle)}\n` +
          `<i>Manage it with the buttons below or /mpositions.</i>`,
          { parse_mode: 'HTML', reply_markup: tid ? tradeKb(tid) : Markup.inlineKeyboard([[Markup.button.callback('📊 Positions', 'mt_pos_refresh_new')]]).reply_markup }
        );
        if (st.mode === 'live') await clearSiblings(te, st.symbol, st.exchangeId);
      } finally {
        st.busy = false;
      }
    };

    mtAction('mt_confirm', async (ctx, st) => {
      const s = computeSetup(st);
      const { errors } = validateSetup(st, s);
      if (errors.length) return ctx.answerCbQuery(errors[0], { show_alert: true }).catch(() => {});
      if (st.mode !== 'live') {
        await ack(ctx, 'Placing…');
        return executeManual(ctx, st);
      }
      await ack(ctx);
      const isLimit = st.entryType === 'limit';
      await showMenu(ctx,
        `⚠️ <b>CONFIRM LIVE ${isLimit ? 'LIMIT ORDER' : 'ORDER'}</b>\n\n` +
        `${st.direction === 'long' ? '🟢 LONG' : '🔴 SHORT'} <b>${escapeHtml(st.symbol)}</b> on ${st.exchangeId.toUpperCase()}\n` +
        `${isLimit ? `Entry: limit $${fmtP(st.limitPrice)}` : `Entry: market ~$${fmtP(s.market)}`}\n` +
        `Margin $${st.margin} × ${st.leverage}x = <b>$${s.posSize.toFixed(2)}</b>\n` +
        `SL $${fmtP(s.stopLoss)} → max loss <b>-$${s.maxLoss.toFixed(2)}</b>\n\n` +
        `<b>This uses real funds.</b>`,
        [[Markup.button.callback('✅ YES — place LIVE order', 'mt_confirm_live')]]);
    });
    mtAction('mt_confirm_live', async (ctx, st) => {
      await ack(ctx, 'Placing live order…');
      await executeManual(ctx, st);
    });

    // --- Limit orders: persisted in manual_orders, checked every minute from index.js ---
    const notifyChat = (chatId, html, markup) =>
      this.bot.telegram.sendMessage(chatId, html, { parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) }).catch(e => logger.warn(`Notify ${chatId} failed: ${e.message}`));

    const loadPendingOrders = async () => {
      if (this._manualOrdersLoaded) return;
      const rows = await db.getPendingManualOrders();
      for (const r of rows) this.pendingLimitOrders.set(r.id, { id: r.id, chatId: Number(r.chat_id), ...r.config });
      this._manualOrdersLoaded = true;
      if (rows.length) logger.info(`Restored ${rows.length} pending manual limit order(s)`);
    };

    // Returns false if another path already resolved the order
    const finishOrder = async (o, status) => {
      this.pendingLimitOrders.delete(o.id);
      return db.setManualOrderStatus(o.id, status);
    };

    // notify(html, tradeId): a fill report carries the new trade's buttons
    const realLimitHooks = (o) => ({ finish: finishOrder, notify: (html, tradeId) => notifyChat(o.chatId, html, tradeId ? tradeKb(tradeId) : undefined) });

    // One position a coin, but a coin can have several waiting orders (a buy limit below and a sell limit above, say).
    // Once a trade opens on the coin, its other exchange orders come off at once — checkRealOrder sees the open trade
    // and cancels them — not on their own next check up to 15 s later, so they can't fill into the new trade.
    const clearSiblings = async (te, symbol, exchangeId, skipId) => {
      for (const x of [...this.pendingLimitOrders.values()]) {
        if (!x.real || x.id === skipId || x.symbol !== symbol || x.exchangeId !== exchangeId) continue;
        try { await manualLimits.checkRealOrder(te, x, realLimitHooks(x)); } catch (e) { logger.error(`Limit order #${x.id} ${x.symbol} (a trade opened on that coin): ${e.message}`); }
      }
    };

    const processLimitOrder = async (te, o) => {
      // Resting on the exchange: its own checks (fill → stop + TPs, cancel, expiry)
      if (o.real) { const r = await manualLimits.checkRealOrder(te, o, realLimitHooks(o)); if (r === 'filled') await clearSiblings(te, o.symbol, o.exchangeId, o.id); return r; }
      if (o._busy) return;   // its stop is being changed from the dashboard (one DB write): check it next round
      const label = `${o.direction.toUpperCase()} ${escapeHtml(o.symbol)} @ $${fmtP(o.limitPrice)} (#${o.id})`;
      if (Date.now() > o.expiresAt) {
        if (await finishOrder(o, 'expired')) await notifyChat(o.chatId, `⏰ Limit order expired: ${label}`);
        return;
      }
      const ex = te.exchanges[o.exchangeId];
      const pair = pairOf(o.symbol);
      if (!ex?.markets?.[pair]) return;

      const price = (await ex.fetchTicker(pair)).last;
      // Include 1m wicks since placement so a quick touch between checks still fills
      const candles = (await ex.fetchOHLCV(pair, '1m', undefined, 2).catch(() => []))
        .filter(c => c[0] + 60000 >= (o.placedAt || 0));
      const low = Math.min(price, ...candles.map(c => c[3]));
      const high = Math.max(price, ...candles.map(c => c[2]));
      const touched = o.trigger === 'below' ? low <= o.limitPrice : high >= o.limitPrice;
      if (!touched) return;

      const isLong = o.direction === 'long';
      if (isLong ? price <= o.stopLoss : price >= o.stopLoss) {
        if (await finishOrder(o, 'cancelled')) {
          await notifyChat(o.chatId, `⚠️ Limit order cancelled: ${label}\nPrice $${fmtP(price)} is already past your SL $${fmtP(o.stopLoss)}.`);
        }
        return;
      }
      if ((await db.getOpenTrades(te.settingsKey)).some(t => t.symbol === o.symbol && t.mode === o.mode)) {   // same account only: paper and live are separate
        if (await finishOrder(o, 'cancelled')) await notifyChat(o.chatId, `⚠️ Limit order cancelled: ${label}\nYou already have an open ${escapeHtml(o.symbol)} position.`);
        return;
      }
      if (!(await finishOrder(o, 'filled'))) return;

      const fillPrice = o.mode === 'paper' ? o.limitPrice : price;
      // Live: this path fills at market after the touch, so the levels move with the price (and rebaseOnFill moves
      // them again to the real fill) — else a fill past the limit widens the stop and shrinks TP1 (AIOT 8 Nov).
      // A price the user typed (SL / TP1) stays put.
      const k = o.mode === 'live' && o.limitPrice > 0 ? fillPrice / o.limitPrice : 1;
      const lv = (v, fixed) => (v > 0 && !fixed ? v * k : v);
      let trade = null;
      try {
        trade = await te.openManualTrade({
          symbol: o.symbol, exchangeId: o.exchangeId, direction: o.direction, mode: o.mode,
          entryPrice: fillPrice, positionSize: o.margin * o.leverage, leverage: o.leverage,
          tp1: lv(o.tp1, o.tpFixed), tp2: lv(o.tp2, o.tpFixed), tp3: lv(o.tp3, o.tpFixed), tp4: lv(o.tp4, o.tpFixed),
          stopLoss: lv(o.stopLoss, o.slFixed), atr: o.atr,
          marginSaver: o.marginSaver !== false,
          rebaseOnFill: o.mode === 'live' && !o.slFixed && !o.tpFixed,
          context: { margin: o.margin, limitOrderId: o.id, limitPrice: o.limitPrice, exitStyle: o.exitStyle || 'tight' },
        });
      } catch (e) {
        logger.error(`Limit order #${o.id} execution failed: ${e.message}`);
      }
      if (!trade) {
        await db.query("UPDATE manual_orders SET status = 'failed' WHERE id = $1", [o.id]).catch(() => {});
        await notifyChat(o.chatId, `⚠️ Limit order triggered but NOT executed: ${label}\nCheck the bot notification for the reason.`);
        return;
      }
      const tid = await openTradeId(te, trade, o.symbol, o.exchangeId, o.mode);
      await notifyChat(o.chatId,
        `📍✅ <b>LIMIT ORDER FILLED</b> — ${escapeHtml(o.symbol)} (#${o.id})\n\n` +
        `${isLong ? '🟢 LONG' : '🔴 SHORT'} · ${o.mode === 'live' ? '💰 LIVE' : '📝 PAPER'} · ${o.exchangeId.toUpperCase()}\n` +
        `💰 Entry: <b>$${fmtP(trade.entryPrice)}</b> (limit $${fmtP(o.limitPrice)})\n` +
        `💵 $${(trade.positionSize || o.margin * o.leverage).toFixed(2)} at ${trade.leverage || o.leverage}x\n` +
        `🎯 TP1 $${fmtP(trade.tp1)} · 🛑 SL $${fmtP(trade.stopLoss)}`, tid ? tradeKb(tid) : undefined);
      if (o.mode === 'live') await clearSiblings(te, o.symbol, o.exchangeId, o.id);
    };

    // Exchange-resting limits are checked every ~15 s (index.js) so a fill gets its stop quickly
    // stopsOnly: the quicker pass for stop entries, which have no stop on the exchange until the bot sees the fill
    this.checkRealLimitOrders = async ({ stopsOnly = false } = {}) => {
      if (this._realLimitRunning) return;
      this._realLimitRunning = true;
      try {
        await loadPendingOrders();
        const te = mtExec();
        if (!te) return;
        for (const o of [...this.pendingLimitOrders.values()]) {
          if (!o.real || (stopsOnly && !o.stopEntry) || !this.pendingLimitOrders.has(o.id)) continue;   // has(): a sibling may have just been cleared
          try {
            if ((await manualLimits.checkRealOrder(te, o, realLimitHooks(o))) === 'filled') await clearSiblings(te, o.symbol, o.exchangeId, o.id);
          } catch (e) { logger.error(`Limit order #${o.id} ${o.symbol}: ${e.message}`); }
        }
      } finally {
        this._realLimitRunning = false;
      }
    };

    // User cancel: a real order is cancelled on the exchange first. Returns a short text for the reply.
    const cancelPending = async (o) => {
      if (!o.real) return (await finishOrder(o, 'cancelled')) ? 'cancelled' : 'gone';
      const te = mtExec();
      const r = await manualLimits.cancelByUser(te, o, { finish: finishOrder });
      if (r === 'filled') {
        const done = await manualLimits.checkRealOrder(te, o, realLimitHooks(o)).catch(e => logger.error(`Limit #${o.id} after cancel: ${e.message}`));
        if (done === 'filled') await clearSiblings(te, o.symbol, o.exchangeId, o.id);
      }
      return r;
    };

    this.checkPendingLimitOrders = async () => {
      if (this._limitCheckRunning) return;
      this._limitCheckRunning = true;
      try {
        await loadPendingOrders();
        const te = mtExec();
        if (!te) return;
        for (const o of [...this.pendingLimitOrders.values()]) {
          if (!this.pendingLimitOrders.has(o.id)) continue;   // cleared earlier in this pass (a trade opened on its coin)
          try { await processLimitOrder(te, o); } catch (e) { logger.error(`Limit order #${o.id} ${o.symbol}: ${e.message}`); }
        }
      } finally {
        this._limitCheckRunning = false;
      }
    };

    const ordersView = () => {
      const orders = [...this.pendingLimitOrders.values()];
      if (!orders.length) return { text: '📭 No pending limit orders.\n\nPlace one from <code>/trade SYMBOL</code> → 🚀 Entry → Limit.' };
      let text = `📍 <b>PENDING LIMIT ORDERS</b> (${orders.length})\n\n`;
      for (const o of orders) {
        const hoursLeft = Math.max(0, (o.expiresAt - Date.now()) / 3600000).toFixed(1);
        text += `#${o.id} ${o.direction === 'long' ? '🟢' : '🔴'} <b>${escapeHtml(o.symbol)}</b> @ $${fmtP(o.limitPrice)} · $${o.margin} × ${o.leverage}x · ${o.mode}${o.stopEntry ? ` · ⚡ stop entry on ${o.exchangeId}` : o.real ? ` · 📗 on ${o.exchangeId} book` : ''} · ${hoursLeft}h left\n`;
      }
      const buttons = orders.map(o => [Markup.button.callback(`❌ Cancel #${o.id} ${o.symbol}`, `mt_cancelorder_${o.id}`)]);
      return { text, keyboard: Markup.inlineKeyboard(buttons) };
    };
    this._manualOrdersView = async () => { await loadPendingOrders(); return ordersView(); };

    this.bot.command('orders', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      try {
        const { text, keyboard } = await this._manualOrdersView();
        await ctx.replyWithHTML(text, keyboard);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });

    this.bot.command('cancelorder', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      await loadPendingOrders();
      const arg = (ctx.message.text.trim().split(/\s+/)[1] || '').toUpperCase().replace(/^#/, '');
      if (!arg) return ctx.replyWithHTML('Usage: <code>/cancelorder SYMBOL</code> or <code>/cancelorder 12</code> — or use /orders');
      const matches = [...this.pendingLimitOrders.values()].filter(o => String(o.id) === arg || o.symbol === arg);
      if (!matches.length) return ctx.replyWithHTML(`⚠️ No pending order matches ${escapeHtml(arg)}.`);
      const lines = [];
      for (const o of matches) {
        const r = await cancelPending(o);
        lines.push(r === 'cancelled' ? `✅ #${o.id} ${escapeHtml(o.symbol)} cancelled${o.real ? ` on ${o.exchangeId}` : ''}`
          : r === 'filled' ? `📍 #${o.id} ${escapeHtml(o.symbol)} had already filled — it is now an open trade with its stop and TPs`
          : r === 'busy' ? `⏳ #${o.id} ${escapeHtml(o.symbol)} is being checked right now — try again in a few seconds`
          : r === 'gone' ? `⚠️ #${o.id} ${escapeHtml(o.symbol)} was already filled, expired or cancelled`
          : `⚠️ #${o.id} ${escapeHtml(o.symbol)}: could not confirm the cancel on ${o.exchangeId} — try again or cancel it in the exchange app`);
      }
      ctx.replyWithHTML(lines.join('\n'));
    });

    this.bot.action(/^mt_cancelorder_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await loadPendingOrders();
      const o = this.pendingLimitOrders.get(Number(ctx.match[1]));
      if (!o) return ack(ctx, 'Already filled, expired or cancelled');
      const r = await cancelPending(o);
      if (r === 'gone') return ack(ctx, 'Already filled, expired or cancelled');
      if (r === 'busy') return ctx.answerCbQuery('Being checked right now — try again in a few seconds', { show_alert: true }).catch(() => {});
      if (r === 'failed') return ctx.answerCbQuery(`Could not confirm the cancel on ${o.exchangeId} — try again or cancel it in the exchange app`, { show_alert: true }).catch(() => {});
      if (r === 'filled') {
        await ack(ctx, 'It had already filled');
        return ctx.editMessageText(`📍 Limit order #${o.id} had already filled — ${o.direction.toUpperCase()} ${escapeHtml(o.symbol)} is now an open trade with its stop and TPs (see /mpositions).`).catch(() => {});
      }
      await ack(ctx, 'Cancelled');
      await ctx.editMessageText(`❌ Limit order #${o.id} cancelled${o.real ? ` on ${o.exchangeId}` : ''} — ${o.direction.toUpperCase()} ${escapeHtml(o.symbol)} @ $${fmtP(o.limitPrice)}`).catch(() => {});
    });

    // --- Positions & closing (any open trade, any executor) ---
    const getOpenTradeById = async (id) => {
      const { rows } = await db.query("SELECT * FROM trades WHERE id = $1 AND status = 'open'", [id]);
      return rows[0] || null;
    };

    // Live positions view (/mpositions): filter · sort · pages, per-position detail, SL → breakeven.
    // View state travels in the callback data (mt_pv_<filter>_<sort>_<page>), so every message refreshes itself.
    const POS_PAGE = 5;
    const POS_FILTERS = { all: '📊 All', live: '💰 Live', paper: '📝 Paper', mine: '🔧 Manual + 🤖 Auto', auto: '🤖 Auto-pump' };
    const POS_SORTS = { pnl: 'P&L', age: 'Newest', sl: 'Closest to SL' };
    const posTag = (t) => (t.onchain_context?.autoPump ? '🤖' : t.onchain_context?.manual ? '🔧' : t.source === 'onchain' ? '🔗' : t.source === 'swing' ? '🌊' : t.source === 'demandzone' ? '🧱' : '📡');
    const posAge = (t) => {
      const m = Math.max(0, Math.round((Date.now() - new Date(t.created_at).getTime()) / 60000));
      return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
    };
    const utcClock = () => new Date().toISOString().slice(11, 19);

    // Current prices for a set of trades, fetched in parallel (one ticker per exchange:symbol)
    const positionPrices = async (trades) => {
      const exchanges = mtExec()?.exchanges || {};
      const prices = new Map();
      const keys = [...new Set(trades.map(t => `${t.exchange}:${t.symbol}`))];
      await Promise.all(keys.map(async (key) => {
        const [exId, symbol] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        const ex = exchanges[exId];
        const pair = [`${symbol}/USDT:USDT`, `${symbol}/USDT`].find(pr => ex?.markets?.[pr]);
        if (!pair) return;
        try { const tk = await ex.fetchTicker(pair); if (tk?.last > 0) prices.set(key, tk.last); } catch (e) { /* shown without P&L */ }
      }));
      return prices;
    };

    // Numbers for one open trade at a given price (price may be undefined)
    const positionStats = (t, price) => {
      const entry = parseFloat(t.entry_price), size = parseFloat(t.position_size || 0), realized = parseFloat(t.realized_pnl || 0);
      const sl = parseFloat(t.stop_loss), isLong = t.direction === 'long';
      const lev = parseFloat(t.onchain_context?.chosenLeverage || t.leverage || 1) || 1;
      const move = (to) => (isLong ? to - entry : entry - to) / entry * 100;       // % in our favour at price `to`
      const pct = price ? move(price) : null;
      const unrealized = pct == null ? 0 : (pct / 100) * size;
      const tps = [[1, t.tp1, t.hit_tp1], [2, t.tp2, t.hit_tp2], [3, t.tp3, t.hit_tp3], [4, t.tp4, false]]
        .filter(x => x[1] != null && isFinite(parseFloat(x[1]))).map(([n, v, hit]) => ({ n, price: parseFloat(v), hit: !!hit }));
      const nextTp = tps.find(x => !x.hit) || null;
      const away = (level) => (price ? Math.abs(level - price) / price * 100 : null);
      const slPnl = isFinite(sl) ? (move(sl) / 100) * size : null;                   // P&L on what is left if the stop fills
      return {
        entry, size, realized, sl, isLong, lev, pct, unrealized, total: unrealized + realized, tps, nextTp,
        roi: pct == null ? null : pct * lev, margin: size / lev,
        slAway: isFinite(sl) ? away(sl) : null, tpAway: nextTp ? away(nextTp.price) : null, slPnl,
        atBreakeven: isFinite(sl) && Math.abs(sl - entry) / entry < 0.0005,
        slLocksProfit: isFinite(sl) && move(sl) > 0.05,
      };
    };

    const positionCard = (t, st, price) => {
      const tpRow = st.tps.map(x => `${x.hit ? '✅' : '⬜'}${x.n}`).join(' ');
      let card = `${st.isLong ? '🟢 LONG' : '🔴 SHORT'} <b>$${escapeHtml(t.symbol)}</b> ${posTag(t)} · ${t.mode === 'live' ? '💰 LIVE' : '📝 paper'} · ${escapeHtml(t.exchange || '?')} · ${st.lev}x\n`;
      const kind = strategyTag(t);
      if (kind) card += `  <b>${kind}</b>\n`;
      card += `  Entry $${fmtP(st.entry)}${price ? ` → Now <b>$${fmtP(price)}</b>` : ' · <i>price unavailable</i>'}\n`;
      card += st.pct == null
        ? `  P&L: —${st.realized ? ` · Banked ${fmtUsd(st.realized)}` : ''}\n`
        : `  ${st.total >= 0 ? '🟩' : '🟥'} P&L <b>${fmtUsd(st.total)}</b> (${fmtPct(st.pct)} · ROI ${fmtPct(st.roi)})${st.realized ? ` · Banked ${fmtUsd(st.realized)}` : ''}\n`;
      if (st.nextTp) card += `  🎯 Next TP${st.nextTp.n} $${fmtP(st.nextTp.price)}${st.tpAway != null ? ` (${st.tpAway.toFixed(1)}% away)` : ''} · ${tpRow}\n`;
      else if (st.tps.length) card += `  🎯 ${tpRow}\n`;
      if (isFinite(st.sl)) {
        const note = st.atBreakeven ? ' · at breakeven' : st.slLocksProfit ? ` · locks ${fmtUsd(st.slPnl)}` : st.slPnl != null ? ` · risk ${fmtUsd(st.slPnl)}` : '';
        card += `  🛑 SL $${fmtP(st.sl)}${st.slAway != null ? ` (${st.slAway.toFixed(1)}% away)` : ''}${note}\n`;
      }
      card += `  💵 $${st.size.toFixed(2)} open · margin $${st.margin.toFixed(2)} · ⏱ ${posAge(t)}\n`;
      return card;
    };

    const positionsView = async (filter = 'all', sort = 'pnl', page = 0) => {
      if (!POS_FILTERS[filter]) filter = 'all';
      if (!POS_SORTS[sort]) sort = 'pnl';
      const all = await db.getOpenTrades();
      if (!all.length) {
        return { text: `📭 <b>No open positions.</b>\n<i>Updated ${utcClock()} UTC</i>`, keyboard: Markup.inlineKeyboard([[Markup.button.callback('🔄 Refresh', 'mt_pv_all_pnl_0'), Markup.button.callback('📍 Limit orders', 'mt_orders')]]) };
      }
      const match = { all: () => true, live: t => t.mode === 'live', paper: t => t.mode !== 'live', mine: t => t.onchain_context?.manual === true, auto: t => t.onchain_context?.autoPump === true };
      const trades = all.filter(match[filter]);
      const prices = await positionPrices(trades);
      const rows = trades.map(t => { const price = prices.get(`${t.exchange}:${t.symbol}`); return { t, price, st: positionStats(t, price) }; });
      const by = {
        pnl: (a, b) => b.st.total - a.st.total,
        age: (a, b) => new Date(b.t.created_at) - new Date(a.t.created_at),
        sl: (a, b) => (a.st.slAway ?? Infinity) - (b.st.slAway ?? Infinity),
      };
      rows.sort(by[sort]);
      const pages = Math.max(1, Math.ceil(rows.length / POS_PAGE));
      page = Math.min(Math.max(0, page | 0), pages - 1);
      const shown = rows.slice(page * POS_PAGE, (page + 1) * POS_PAGE);

      const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
      const unreal = sum(r => r.st.unrealized), banked = sum(r => r.st.realized), total = unreal + banked;
      const liveN = all.filter(t => t.mode === 'live').length;
      const riskRows = rows.filter(r => r.st.slPnl != null);
      const ifStops = riskRows.reduce((a, r) => a + r.st.slPnl + r.st.realized, 0);
      const noPrice = rows.filter(r => !r.price).length;

      let text = `📊 <b>Open Positions</b> — ${all.length} (💰 ${liveN} live · 📝 ${all.length - liveN} paper)\n`;
      if (filter !== 'all') text += `Showing: <b>${POS_FILTERS[filter]}</b> (${rows.length})\n`;
      text += `\n`;
      text += shown.length ? shown.map(r => positionCard(r.t, r.st, r.price)).join('\n') : `<i>No positions match this filter.</i>\n`;
      if (rows.length) {
        text += `\n${total >= 0 ? '🟩' : '🟥'} <b>Total P&L ${fmtUsd(total)}</b> · open ${fmtUsd(unreal)} · banked ${fmtUsd(banked)}\n`;
        text += `💵 Open size $${sum(r => r.st.size).toFixed(2)} · margin $${sum(r => r.st.margin).toFixed(2)}`;
        if (riskRows.length) text += ` · if every stop hits: <b>${fmtUsd(ifStops)}</b>`;
        text += `\n`;
        if (noPrice) text += `⚠️ ${noPrice} position${noPrice > 1 ? 's' : ''} without a live price — not counted in P&L\n`;
      }
      // Live and paper are kept apart: paper results from the other strategies would swamp the live figure
      const closed = await db.query(
        `SELECT (mode = 'live') AS live, COUNT(*)::int AS n, COALESCE(SUM(COALESCE(pnl_usd, 0) + COALESCE(realized_pnl, 0)), 0)::float AS pnl
         FROM trades WHERE status = 'closed' AND closed_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         GROUP BY 1`
      ).then(r => r.rows).catch(() => null);
      if (closed) {
        const part = (live) => { const g = closed.find(x => x.live === live); return g ? `${g.n} · <b>${fmtUsd(g.pnl)}</b>` : '0'; };
        text += `📅 Closed today (UTC): 💰 live ${part(true)} · 📝 paper ${part(false)}\n`;
      }
      text += `\n<i>🤖 auto-pump (🔥 exhaust short · 🔀 no-spot switch) · 🔧 manual · 🔗 onchain · 🌊 swing · 🧱 demand zone · 📡 main\nSorted by ${POS_SORTS[sort]}${pages > 1 ? ` · page ${page + 1}/${pages}` : ''} · updated ${utcClock()} UTC</i>`;

      const cb = (f, so, pg) => `mt_pv_${f}_${so}_${pg}`;
      const kb = grid(shown.map(r => Markup.button.callback(`${r.st.isLong ? '🟢' : '🔴'}${r.t.onchain_context?.switchTrade ? '🔀' : r.t.onchain_context?.nyClose ? '🗽' : r.t.onchain_context?.autoPump && !r.st.isLong ? '🔥' : ''} ${r.t.symbol}${r.st.pct == null ? '' : ` ${fmtUsd(r.st.total)}`} ›`, `mt_pd_${r.t.id}`)), 2);
      if (pages > 1) {
        kb.push([
          Markup.button.callback(page > 0 ? '◀️ Prev' : '·', page > 0 ? cb(filter, sort, page - 1) : 'mt_noop'),
          Markup.button.callback(`${page + 1}/${pages}`, 'mt_noop'),
          Markup.button.callback(page < pages - 1 ? 'Next ▶️' : '·', page < pages - 1 ? cb(filter, sort, page + 1) : 'mt_noop'),
        ]);
      }
      kb.push(Object.keys(POS_FILTERS).map(f => Markup.button.callback(`${f === filter ? '✓ ' : ''}${POS_FILTERS[f].split(' ').slice(0, 2).join(' ')}`, cb(f, sort, 0))));
      const nextSort = Object.keys(POS_SORTS)[(Object.keys(POS_SORTS).indexOf(sort) + 1) % Object.keys(POS_SORTS).length];
      kb.push([Markup.button.callback('🔄 Refresh', cb(filter, sort, page)), Markup.button.callback(`↕️ Sort: ${POS_SORTS[sort]}`, cb(filter, nextSort, 0)), Markup.button.callback('📍 Limit orders', 'mt_orders')]);
      return { text, keyboard: Markup.inlineKeyboard(kb) };
    };

    // One position in full, with its actions
    const positionDetail = async (id) => {
      const t = await getOpenTradeById(id);
      if (!t) return { text: '⚠️ That position is already closed.', keyboard: Markup.inlineKeyboard([[Markup.button.callback('⬅️ All positions', 'mt_pv_all_pnl_0')]]) };
      const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
      const st = positionStats(t, price);
      const c = t.onchain_context || {};
      const opened = new Date(t.created_at).toISOString().slice(0, 16).replace('T', ' ');
      let text = `🔎 <b>Position #${t.id}</b>\n\n${positionCard(t, st, price)}\n`;
      text += `<b>Levels</b>\n`;
      for (const x of st.tps) {
        const d = price ? ` · ${(Math.abs(x.price - price) / price * 100).toFixed(1)}% away` : '';
        text += `  ${x.hit ? '✅' : '🎯'} TP${x.n} $${fmtP(x.price)} (${fmtPct((st.isLong ? x.price - st.entry : st.entry - x.price) / st.entry * 100)})${x.hit ? ' · hit' : d}\n`;
      }
      if (isFinite(st.sl)) text += `  🛑 SL $${fmtP(st.sl)} (${fmtPct((st.isLong ? st.sl - st.entry : st.entry - st.sl) / st.entry * 100)} from entry)\n`;
      const origSl = parseFloat(t.original_stop_loss);
      if (isFinite(origSl) && Math.abs(origSl - st.sl) / st.entry > 0.0005) text += `  <i>Original SL $${fmtP(origSl)}</i>\n`;
      text += `\n<b>Details</b>\n`;
      text += `  Source: ${escapeHtml(t.source || '?')}${c.autoPump ? ' · pump auto-trade' : c.manual ? ' · manual' : ''}${c.exitStyle ? ` · exit: ${escapeHtml(MT_EXIT_STYLES[c.exitStyle] || String(c.exitStyle))}` : ''}\n`;
      text += `  Quantity: ${parseFloat(t.quantity || 0)} · exchange leverage ${parseFloat(t.leverage || st.lev)}x${c.marginSaver ? ' (margin saver)' : ''}\n`;
      text += `  Opened: ${opened} UTC (${posAge(t)} ago)\n`;
      const takes = Array.isArray(c.manualTakes) ? c.manualTakes : [];
      if (takes.length) text += `  💰 Taken by hand: <b>${fmtUsd(takes.reduce((a, x) => a + (Number(x.pnl) || 0), 0))}</b> (${takes.length}×, in Banked)\n`;
      // Whales / retail / OI one-liner — skipped if the market data is slow (the 🐋 button has the full view)
      const fl = await Promise.race([getFlow(t.symbol, { exchange: t.exchange }).catch(() => null), new Promise(r => setTimeout(() => r(null), 4000))]);
      const line = flowLine(fl);
      if (line) text += `  ${line}\n`;
      text += `\n<i>Updated ${utcClock()} UTC</i>`;
      const canBe = price && st.pct >= 0.5 && isFinite(st.sl) && !st.atBreakeven && !st.slLocksProfit;
      const kb = [[Markup.button.callback('🔄 Refresh', `mt_pd_${t.id}`), Markup.button.callback('❌ Close position', `mt_close_${t.id}`)]];
      if (price && st.unrealized > 1) kb.push([Markup.button.callback(`💰 Take profit (open ${fmtUsd(st.unrealized)})`, `mt_tk_${t.id}`)]);
      kb.push(canBe ? [Markup.button.callback('🛡 Move SL to breakeven', `mt_be_${t.id}`), Markup.button.callback('✏️ Edit stop loss', `mt_sl_${t.id}`)]
        : [Markup.button.callback('✏️ Edit stop loss', `mt_sl_${t.id}`)]);
      // Manual trades (and auto-pump ones) follow their own exit style — switch an open one to the auto trades' "TPs only"
      if (c.manual === true && c.exitStyle !== 'tponly') kb.push([Markup.button.callback('🛡️ TPs only from here (stop trailing)', `mt_xso_${t.id}`)]);
      kb.push([Markup.button.callback('🐋 Whales · retail · level', `mt_fl_${t.id}`)]);
      kb.push([Markup.button.callback('⬅️ All positions', 'mt_pv_all_pnl_0')]);
      return { text, keyboard: Markup.inlineKeyboard(kb) };
    };

    const editOrReply = async (ctx, view) => {
      try {
        await ctx.editMessageText(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard?.reply_markup });
      } catch (e) {
        if (/not modified/i.test(e.message)) return;
        await ctx.replyWithHTML(view.text, view.keyboard);
      }
    };

    // Copy of /mpositions for the dashboard: open LIVE trades with the same price / P&L math, plus pending limit orders
    // with the market price. check: also ask the exchange about each order on its book (read only, the ↻ Refresh).
    this.livePositionsForWeb = async ({ check = false } = {}) => {
      const trades = (await db.getOpenTrades()).filter(t => t.mode === 'live');
      await loadPendingOrders().catch(() => {});
      const live = [...this.pendingLimitOrders.values()].filter(o => o.mode === 'live');
      const prices = await positionPrices([...trades, ...live.map(o => ({ exchange: o.exchangeId, symbol: o.symbol }))]);
      const num = (v) => (v == null || !isFinite(parseFloat(v)) ? null : parseFloat(v));
      // share of what is still open each TP closes (checkOpenTrades / placeTPOrders): TP1 tp1ClosePct, TP2 tp2ClosePct,
      // TP3 half, TP4 the rest — so the chart can show each TP line in dollars
      const closeFr = (te) => [te?.tp1ClosePct ?? 0.33, te?.tp2ClosePct ?? 0.5, 0.5, 1];
      const positions = trades.map((t) => {
        const price = prices.get(`${t.exchange}:${t.symbol}`);
        const p = positionStats(t, price);
        const c = t.onchain_context || {};
        return {
          id: t.id, symbol: t.symbol, exchange: t.exchange, direction: t.direction,
          kind: c.autoPump ? 'auto pump' : c.manual ? 'manual' : t.source || 'bot',
          entry: p.entry, price: price || null, pct: p.pct, pnl: p.pct == null ? null : p.total, realized: p.realized,
          stop: num(t.stop_loss), tps: p.tps, size: p.size, margin: p.margin, leverage: p.lev,
          atBreakeven: p.atBreakeven, opened: new Date(t.created_at).getTime(), closeFr: closeFr(executorForSource(t.source) || mtExec()),
        };
      });
      const te = mtExec();
      const orders = await Promise.all(live.map(async (o) => {
        let exchange = null;
        if (check && o.real && o.orderId && te) {
          const s = await Promise.race([manualLimits.entryOrderStatus(te, o).catch(e => ({ err: e.message })), new Promise(r => setTimeout(() => r({ err: 'no answer in 6 s' }), 6000))]);
          exchange = s?.err ? { error: s.err } : s ? { status: s.status, filled: s.filled, amount: s.amount } : { status: 'unknown' };
        }
        return {
          id: o.id, symbol: o.symbol, exchange: o.exchangeId, direction: o.direction, limitPrice: o.limitPrice,
          stop: o.stopLoss, tp1: o.tp1, tps: [o.tp1, o.tp2, o.tp3, o.tp4], margin: o.margin, leverage: o.leverage, onBook: !!o.real, stopEntry: !!o.stopEntry, expiresAt: o.expiresAt,
          slFixed: !!o.slFixed,   // a typed stop stays put when the dashboard moves the limit
          closeFr: closeFr(te),
          price: prices.get(`${o.exchangeId}:${o.symbol}`) || null, ...(exchange ? { onExchange: exchange } : {}),
        };
      }));
      return { positions, orders, checked: check };
    };
    // Closed live trades for the web desk (Real → Closed): every live trade, placed from the web, Telegram or by the bot.
    // Read only. kind as in livePositionsForWeb.
    this.liveHistoryForWeb = async ({ days = 30 } = {}) => {
      const d = Math.max(1, Math.min(90, Math.round(days) || 30));
      const num = (v) => (v == null || !isFinite(parseFloat(v)) ? null : parseFloat(v));
      const r = await db.query(
        `SELECT id, symbol, exchange, direction, entry_price, exit_price, stop_loss, original_stop_loss, position_size, leverage, pnl_usd, realized_pnl, close_reason,
           hit_tp1, hit_tp2, hit_tp3, source, onchain_context->>'manual' AS manual, onchain_context->>'autoPump' AS auto_pump,
           onchain_context->>'margin' AS margin, onchain_context->>'chosenLeverage' AS chosen_lev, created_at, closed_at
         FROM trades WHERE mode = 'live' AND status = 'closed' AND closed_at >= NOW() - ($1 || ' days')::interval
         ORDER BY closed_at DESC LIMIT 1000`, [String(d)]);
      // pnl_usd is only the part closed last; TP1 / TP2 / TP3 partial closes are in realized_pnl (the bot's own stats add
      // both). position_size shrinks with each partial close, so the full size is margin × chosen leverage when known.
      return {
        days: d,
        trades: r.rows.map((t) => {
          const last = num(t.pnl_usd), part = num(t.realized_pnl) || 0, rest = num(t.position_size), m = num(t.margin), cl = num(t.chosen_lev);
          const partial = !!(t.hit_tp1 || t.hit_tp2 || t.hit_tp3 || part);
          const full = m > 0 && cl > 0 ? m * cl : null;
          return {
          id: t.id, symbol: t.symbol, exchange: t.exchange, direction: t.direction,
          kind: t.auto_pump === 'true' ? 'auto pump' : t.manual === 'true' ? 'manual' : t.source || 'bot',
          entry: num(t.entry_price), exit: num(t.exit_price), stop: num(t.stop_loss), stop0: num(t.original_stop_loss),
          size: partial && full ? full : rest, rest: partial ? rest : null, leverage: cl || t.leverage, exLeverage: t.leverage,
          pnl: last == null && !part ? null : (last || 0) + part, partPnl: part || 0, lastPnl: last,
          reason: t.close_reason || '', tps: [!!t.hit_tp1, !!t.hit_tp2, !!t.hit_tp3],
          opened: new Date(t.created_at).getTime(), closed: t.closed_at ? new Date(t.closed_at).getTime() : null,
        }; }),
      };
    };

    this.bot.command('mpositions', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      try {
        const { text, keyboard } = await positionsView();
        await ctx.replyWithHTML(text, keyboard);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });

    // Older messages still carry this button — it opens the default view
    this.bot.action('mt_pos_refresh', async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Refreshed');
      try { await editOrReply(ctx, await positionsView()); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action(/^mt_pv_([a-z]+)_([a-z]+)_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Updated');
      try { await editOrReply(ctx, await positionsView(ctx.match[1], ctx.match[2], Number(ctx.match[3]))); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action('mt_noop', (ctx) => ack(ctx));

    this.bot.action(/^mt_pd_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try { await editOrReply(ctx, await positionDetail(Number(ctx.match[1]))); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    // One limit order, checked now: market price and how far it is from the limit; an order on the exchange book is
    // looked up on the exchange (read only — a fill found here is set up by the 15 s check). Filled → its position.
    const orderView = async (id) => {
      await loadPendingOrders();
      const o = this.pendingLimitOrders.get(id);
      if (!o) {
        const row = (await db.query('SELECT status, symbol FROM manual_orders WHERE id = $1', [id]).catch(() => ({ rows: [] }))).rows[0];
        if (row?.status === 'filled') {
          const t = (await db.query("SELECT id FROM trades WHERE status = 'open' AND onchain_context->>'limitOrderId' = $1 ORDER BY id DESC LIMIT 1", [String(id)])
            .catch(() => ({ rows: [] }))).rows[0];
          if (t) { const v = await positionDetail(t.id); return { text: `📍✅ <b>Limit #${id} filled</b> → position #${t.id}\n\n${v.text}`, keyboard: v.keyboard }; }
          return { text: `📍✅ Limit #${id} ${escapeHtml(row.symbol || '')} filled — that trade is closed now.`, keyboard: Markup.inlineKeyboard([[Markup.button.callback('📊 Positions', 'mt_pos_refresh_new')]]) };
        }
        return { text: `📍 Limit #${id} ${escapeHtml(row?.symbol || '')} is no longer waiting${row?.status ? ` — ${escapeHtml(row.status)}` : ''}.`, keyboard: Markup.inlineKeyboard([[Markup.button.callback('📋 Orders', 'mt_orders')]]) };
      }
      const te = mtExec();
      const price = (await positionPrices([{ exchange: o.exchangeId, symbol: o.symbol }])).get(`${o.exchangeId}:${o.symbol}`);
      let exLine = '';
      if (o.real && o.orderId && te) {
        const s = await Promise.race([manualLimits.entryOrderStatus(te, o).catch(e => ({ err: e.message })), new Promise(r => setTimeout(() => r({ err: 'no answer in 6 s' }), 6000))]);
        exLine = s?.err ? `⚠️ Could not check ${o.exchangeId}: ${escapeHtml(s.err)}`
          : !s ? `⚠️ ${o.exchangeId} doesn't know this order`
          : s.status === 'open' && o.stopEntry ? `⚡ Waiting on ${o.exchangeId.toUpperCase()} · not fired yet`
          : s.status === 'open' ? `📗 On the ${o.exchangeId.toUpperCase()} book${s.filled > 0 ? ` · ${s.filled} of ${s.amount} filled` : ' · nothing filled yet'}`
          : s.status === 'closed' ? `✅ ${o.exchangeId.toUpperCase()}: filled — the bot sets its stop and TPs within ~15 s`
          : `⚠️ ${o.exchangeId.toUpperCase()}: ${escapeHtml(s.status)}${s.filled > 0 ? ` (${s.filled} filled)` : ''} — the bot clears it within ~15 s`;
      }
      const d = price ? (o.limitPrice - price) / price * 100 : null;
      const hoursLeft = Math.max(0, (o.expiresAt - Date.now()) / 3600000).toFixed(1);
      const text = `📍 <b>${o.stopEntry ? 'Stop entry' : 'Limit order'} #${o.id}</b> — ${o.direction === 'long' ? '🟢 LONG' : '🔴 SHORT'} ${escapeHtml(o.symbol)}\n\n` +
        `${o.mode === 'live' ? '💰 LIVE' : '📝 PAPER'} · ${o.exchangeId.toUpperCase()} · ${o.stopEntry ? 'held by the exchange (enters at market when price reaches it)' : o.real ? 'resting on the order book' : 'watched by the bot (enters at market on the touch)'}\n` +
        `📍 ${o.stopEntry ? 'Stop entry' : 'Limit'} <b>$${fmtP(o.limitPrice)}</b>${price ? ` · now $${fmtP(price)} · needs a ${d < 0 ? 'drop' : 'rise'} of ${Math.abs(d).toFixed(2)}%` : ' · no live price right now'}\n` +
        `🛑 SL $${fmtP(o.stopLoss)} · 🎯 TP1 $${fmtP(o.tp1)} · $${o.margin} × ${o.leverage}x · ${hoursLeft}h left\n` +
        (exLine ? `${exLine}\n` : '') + `\n<i>Checked ${utcClock()} UTC</i>`;
      return { text, keyboard: Markup.inlineKeyboard([
        [Markup.button.callback('🔄 Refresh', `mt_od_${o.id}`), Markup.button.callback(`❌ Cancel order #${o.id}`, `mt_cancelorder_${o.id}`)],
        [Markup.button.callback('📋 All orders', 'mt_orders')],
      ]) };
    };

    this.bot.action(/^mt_od_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Checking…');
      try { await editOrReply(ctx, await orderView(Number(ctx.match[1]))); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    // From a report message (tradeKb / orderKb): the view comes as a new message, so the report stays in the chat
    this.bot.action(/^mt_nw_(pd|tk|sl|od)_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      const id = Number(ctx.match[2]), k = ctx.match[1];
      try {
        const v = k === 'pd' ? await positionDetail(id) : k === 'tk' ? await takeMenu(id) : k === 'sl' ? await slMenu(id) : await orderView(id);
        await ctx.replyWithHTML(v.text, v.keyboard);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    // SL → breakeven: only offered and only applied while the position is in profit, so the stop can't fire at once
    const breakevenCheck = async (id) => {
      const t = await getOpenTradeById(id);
      if (!t) return { error: 'That position is already closed.' };
      const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
      if (!price) return { error: 'No live price right now — try again.' };
      const st = positionStats(t, price);
      if (st.atBreakeven || st.slLocksProfit) return { error: 'The stop is already at or beyond breakeven.' };
      if (!(st.pct >= 0.5)) return { error: `Price must be at least 0.5% in profit (now ${fmtPct(st.pct)}) — otherwise the stop would fire immediately.` };
      return { t, st, price };
    };

    this.bot.action(/^mt_be_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try {
        const r = await breakevenCheck(Number(ctx.match[1]));
        if (r.error) return ctx.replyWithHTML(`⚠️ ${escapeHtml(r.error)}`);
        await ctx.replyWithHTML(
          `❓ <b>Move ${escapeHtml(r.t.symbol)} stop to breakeven?</b>\n\n` +
          `SL $${fmtP(r.st.sl)} → <b>$${fmtP(r.st.entry)}</b> (entry)\n` +
          `Now $${fmtP(r.price)} · ${fmtPct(r.st.pct)} in profit · ${r.t.mode === 'live' ? '💰 LIVE — the exchange stop is replaced' : '📝 PAPER'}`,
          Markup.inlineKeyboard([[Markup.button.callback('✅ Yes, move it', `mt_beok_${r.t.id}`), Markup.button.callback('⬅️ Leave it', 'mt_closeno')]])
        );
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action(/^mt_beok_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Moving stop…');
      try {
        const r = await breakevenCheck(Number(ctx.match[1]));   // re-checked: price may have moved since the prompt
        if (r.error) return ctx.editMessageText(`⚠️ ${r.error}`).catch(() => {});
        const executor = executorForSource(r.t.source);
        if (!executor) return ctx.editMessageText(`⚠️ No executor for source "${r.t.source}".`).catch(() => {});
        await db.updateTradeStopLoss(r.t.id, r.st.entry);
        await executor.updateExchangeSL(r.t, r.st.entry);
        logger.info(`Manual SL → breakeven: ${r.t.symbol} #${r.t.id} ${r.st.sl} → ${r.st.entry}`);
        await ctx.editMessageText(
          `🛡 <b>${escapeHtml(r.t.symbol)} stop moved to breakeven</b>\nSL $${fmtP(r.st.sl)} → <b>$${fmtP(r.st.entry)}</b>\n` +
          `<i>The bot enforces this stop on its 1-minute check${r.t.mode === 'live' ? '; the exchange stop was replaced too (check the bot log if the exchange rejected it)' : ''}.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([[Markup.button.callback('🔎 Back to position', `mt_pd_${r.t.id}`), Markup.button.callback('📊 All positions', 'mt_pv_all_pnl_0')]]).reply_markup }
        ).catch(() => {});
      } catch (e) {
        logger.error(`SL → breakeven failed: ${e.message}`);
        ctx.replyWithHTML(`🚨 ${escapeHtml(e.message)}`).catch(() => {});
      }
    });

    // Open trade → "TPs only" from now on (the auto trades' exit): the executor reads the trade's exit style on every
    // 1-minute check, so it applies from the next check. Stop and TPs are left exactly as they are — no more trailing or
    // breakeven moves; at TP1 the stop goes to entry only if it isn't already past it; TP2–TP4 close in steps.
    const exitSwitchCheck = async (id) => {
      const t = await getOpenTradeById(id);
      if (!t) return { error: 'That position is already closed.' };
      const c = t.onchain_context || {};
      if (c.manual !== true) return { error: 'Only manual and auto-pump trades have an exit style.' };
      if (c.exitStyle === 'tponly') return { error: 'This trade is already on TPs only.' };
      return { t, from: c.exitStyle || 'tight' };
    };
    this.bot.action(/^mt_xso_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try {
        const r = await exitSwitchCheck(Number(ctx.match[1]));
        if (r.error) return ctx.replyWithHTML(`⚠️ ${escapeHtml(r.error)}`);
        const sl = parseFloat(r.t.stop_loss), entry = parseFloat(r.t.entry_price), isLong = r.t.direction === 'long';
        const slPct = isFinite(sl) ? ((isLong ? sl - entry : entry - sl) / entry) * 100 : null;
        await ctx.replyWithHTML(
          `❓ <b>Switch ${escapeHtml(r.t.symbol)} ${r.t.direction.toUpperCase()} to TPs only?</b>\n\n` +
          `Now: <b>${escapeHtml(MT_EXIT_STYLES[r.from] || r.from)}</b> — ${describeExit(r.from)}\n\n` +
          `After: <b>TPs only</b> — ${describeExit('tponly')}\n\n` +
          `🛑 The stop stays where it is: <b>$${fmtP(sl)}</b>${slPct == null ? '' : ` (${fmtPct(slPct)} from entry)`} — it is never loosened. ` +
          `${r.t.hit_tp1 ? 'TP1 is already hit, so from here it just waits for the next TP.' : 'At TP1 it moves to entry.'}\n` +
          `<i>Applies from the bot's next 1-minute check. ${r.t.mode === 'live' ? '💰 LIVE trade — nothing is ordered or closed now.' : '📝 Paper trade.'}</i>`,
          Markup.inlineKeyboard([[Markup.button.callback('✅ Yes, TPs only', `mt_xsok_${r.t.id}`), Markup.button.callback('⬅️ Leave it', 'mt_closeno')]])
        );
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });
    this.bot.action(/^mt_xsok_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Switching…');
      try {
        const r = await exitSwitchCheck(Number(ctx.match[1]));   // re-checked: it may have closed since the prompt
        if (r.error) return ctx.editMessageText(`⚠️ ${r.error}`).catch(() => {});
        // Merge only these keys (other writers jsonb_set their own keys), and only while still open
        const { rowCount } = await db.query(
          `UPDATE trades SET onchain_context = COALESCE(onchain_context, '{}'::jsonb)
             || jsonb_build_object('exitStyle', 'tponly', 'exitStyleWas', $2::text, 'exitStyleChangedAt', NOW())
           WHERE id = $1 AND status = 'open'`,
          [r.t.id, r.from]
        );
        if (!rowCount) return ctx.editMessageText('⚠️ That position closed before the switch.').catch(() => {});
        logger.info(`Exit style → TPs only: ${r.t.symbol} #${r.t.id} (${r.t.mode}), was ${r.from}, SL stays ${r.t.stop_loss}`);
        await ctx.editMessageText(
          `🛡️ <b>${escapeHtml(r.t.symbol)} is on TPs only now</b> (was ${escapeHtml(MT_EXIT_STYLES[r.from] || r.from)})\n` +
          `No more trailing — SL stays at $${fmtP(parseFloat(r.t.stop_loss))}; TPs close in steps as usual.\n` +
          `<i>Applies from the bot's next 1-minute check.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([[Markup.button.callback('🔎 Back to position', `mt_pd_${r.t.id}`), Markup.button.callback('📊 All positions', 'mt_pv_all_pnl_0')]]).reply_markup }
        ).catch(() => {});
      } catch (e) {
        logger.error(`Exit style switch failed: ${e.message}`);
        ctx.replyWithHTML(`🚨 ${escapeHtml(e.message)}`).catch(() => {});
      }
    });

    // Edit stop loss: presets (distance from entry), a 1% nudge either way, or a typed price → confirm → exchange first, then DB.
    // A live stop is only saved once the exchange accepts it; it must sit ≥ 0.3% from price and inside the liquidation price.
    this.slTarget = new Map();     // trade id → price waiting for confirmation
    this.slTyping = new Map();     // telegram user id → { id, at } while waiting for a typed price
    const SL_PRESETS = [3, 5, 8, 10, 12];
    const slLiquidation = async (t) => {
      if (t.mode !== 'live') return null;
      const te = executorForSource(t.source), ex = te?.exchanges?.[t.exchange];
      if (!ex?.apiKey) return null;
      try {
        const pos = (await te._fetchPositions(ex, t.exchange, [pairOf(t.symbol)])).find(x => Math.abs(parseFloat(x.contracts || 0)) > 0);
        const liq = parseFloat(pos?.liquidationPrice); return liq > 0 ? liq : null;
      } catch (e) { return null; }
    };
    // Is `sl` a usable stop for this trade right now? Returns { error } or the numbers for the confirm screen
    const slCheck = async (id, sl) => {
      const t = await getOpenTradeById(id);
      if (!t) return { error: 'That position is already closed.' };
      const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
      if (!price) return { error: 'No live price right now — try again.' };
      const st = positionStats(t, price);
      if (!(sl > 0) || !isFinite(sl)) return { error: 'That is not a valid price.' };
      const gap = st.isLong ? (price - sl) / price * 100 : (sl - price) / price * 100;
      if (gap < 0.3) return { error: `The stop must be at least 0.3% ${st.isLong ? 'below' : 'above'} the price ($${fmtP(price)}) — otherwise it fires at once.` };
      const liq = await slLiquidation(t);
      if (liq && (st.isLong ? sl <= liq * 1.003 : sl >= liq * 0.997)) return { error: `$${fmtP(sl)} is past the liquidation price ($${fmtP(liq)}) — the position would be liquidated before the stop fires.` };
      const fromEntry = (st.isLong ? sl - st.entry : st.entry - sl) / st.entry * 100;   // + = locks profit, − = loss
      return { t, st, price, sl, gap, liq, fromEntry, pnl: fromEntry / 100 * st.size + st.realized };
    };
    const slMenu = async (id) => {
      const t = await getOpenTradeById(id);
      if (!t) return { text: '⚠️ That position is already closed.', keyboard: Markup.inlineKeyboard([[Markup.button.callback('⬅️ All positions', 'mt_pv_all_pnl_0')]]) };
      const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
      const st = positionStats(t, price);
      const liq = await slLiquidation(t);
      const at = (pct) => st.isLong ? st.entry * (1 - pct / 100) : st.entry * (1 + pct / 100);   // stop `pct`% against the entry
      const cur = isFinite(st.sl) ? (st.isLong ? st.entry - st.sl : st.sl - st.entry) / st.entry * 100 : null;
      let text = `✏️ <b>Edit stop loss — ${st.isLong ? '🟢 LONG' : '🔴 SHORT'} $${escapeHtml(t.symbol)}</b> #${t.id}\n\n`;
      text += `Entry $${fmtP(st.entry)}${price ? ` · Now <b>$${fmtP(price)}</b> (${fmtPct(st.pct)})` : ''}\n`;
      text += `Stop now: <b>$${fmtP(st.sl)}</b>${cur != null ? ` (${cur >= 0 ? cur.toFixed(1) + '% against entry' : (-cur).toFixed(1) + '% in profit'}${st.slPnl != null ? ` · ${fmtUsd(st.slPnl + st.realized)} if hit` : ''})` : ''}\n`;
      if (liq) text += `Liquidation: $${fmtP(liq)} (${(Math.abs(liq - st.entry) / st.entry * 100).toFixed(1)}% from entry)\n`;
      text += `\nPick a new stop (distance from entry, $ = result if it fills):\n`;
      const kb = [];
      const presetBtns = SL_PRESETS.map(p => {
        const lvl = at(p);
        if (price && (st.isLong ? lvl >= price * 0.997 : lvl <= price * 1.003)) return null;   // already past the price
        if (liq && (st.isLong ? lvl <= liq * 1.003 : lvl >= liq * 0.997)) return null;        // beyond liquidation
        return Markup.button.callback(`${p}% · ${fmtUsd(-p / 100 * st.size + st.realized)}`, `mt_slp_${t.id}_${p * 100}`);
      }).filter(Boolean);
      kb.push(...grid(presetBtns, 3));
      if (cur != null) kb.push([Markup.button.callback('➖ Tighter by 1%', `mt_sln_${t.id}_t`), Markup.button.callback('➕ Wider by 1%', `mt_sln_${t.id}_w`)]);
      kb.push([Markup.button.callback('⌨️ Type a price', `mt_slty_${t.id}`), Markup.button.callback('🔄 Refresh', `mt_sl_${t.id}`)]);
      kb.push([Markup.button.callback('⬅️ Back to position', `mt_pd_${t.id}`)]);
      text += `<i>Tighter = smaller loss but stopped out more often. In the backtest an 8% stop beat 3–7% stops on these pump shorts.</i>`;
      return { text, keyboard: Markup.inlineKeyboard(kb) };
    };
    const slConfirm = async (ctx, id, sl) => {
      const r = await slCheck(id, sl);
      if (r.error) return ctx.replyWithHTML(`⚠️ ${escapeHtml(r.error)}`, Markup.inlineKeyboard([[Markup.button.callback('✏️ Back to stop menu', `mt_sl_${id}`)]]));
      this.slTarget.set(r.t.id, r.sl);
      const what = r.fromEntry >= 0 ? `locks ${r.fromEntry.toFixed(2)}% profit` : `${(-r.fromEntry).toFixed(2)}% against entry`;
      await ctx.replyWithHTML(
        `❓ <b>Move ${escapeHtml(r.t.symbol)} stop?</b>\n\n` +
        `SL $${fmtP(r.st.sl)} → <b>$${fmtP(r.sl)}</b> (${what})\n` +
        `If it fills: <b>${fmtUsd(r.pnl)}</b> · ${r.gap.toFixed(1)}% from now ($${fmtP(r.price)})` +
        `${r.liq ? `\nLiquidation $${fmtP(r.liq)}` : ''}\n` +
        `${r.t.mode === 'live' ? '💰 LIVE — the exchange stop is replaced' : '📝 PAPER'}`,
        Markup.inlineKeyboard([[Markup.button.callback('✅ Yes, move it', `mt_slok_${r.t.id}`), Markup.button.callback('⬅️ Leave it', `mt_sl_${r.t.id}`)]])
      );
    };

    this.bot.action(/^mt_sl_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try { await editOrReply(ctx, await slMenu(Number(ctx.match[1]))); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action(/^mt_slp_(\d+)_(\d+)$/, async (ctx) => {   // preset: N/100 % against the entry
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try {
        const t = await getOpenTradeById(Number(ctx.match[1]));
        if (!t) return ctx.replyWithHTML('⚠️ That position is already closed.');
        const pct = Number(ctx.match[2]) / 100, entry = parseFloat(t.entry_price);
        await slConfirm(ctx, t.id, t.direction === 'long' ? entry * (1 - pct / 100) : entry * (1 + pct / 100));
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action(/^mt_sln_(\d+)_([tw])$/, async (ctx) => {   // nudge the current stop 1% of entry tighter / wider
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try {
        const t = await getOpenTradeById(Number(ctx.match[1]));
        if (!t) return ctx.replyWithHTML('⚠️ That position is already closed.');
        const entry = parseFloat(t.entry_price), sl = parseFloat(t.stop_loss), step = entry * 0.01;
        const away = (t.direction === 'long') === (ctx.match[2] === 'w');   // long+wider or short+tighter → lower price
        await slConfirm(ctx, t.id, away ? sl - step : sl + step);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action(/^mt_slty_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      const t = await getOpenTradeById(Number(ctx.match[1])).catch(() => null);
      if (!t) return ctx.replyWithHTML('⚠️ That position is already closed.');
      const mst = this.manualTradeState?.[ctx.from.id]; if (mst) mst.awaiting = null;   // one typed-input prompt at a time
      this.slTyping.set(ctx.from.id, { id: t.id, at: Date.now() });
      await ctx.replyWithHTML(`⌨️ Send the new stop price for <b>${escapeHtml(t.symbol)}</b> (now $${fmtP(parseFloat(t.stop_loss))}), e.g. <code>${fmtP(parseFloat(t.stop_loss))}</code>\nOr send <code>cancel</code>.`);
    });

    this.bot.on('text', async (ctx, next) => {
      const w = this.slTyping.get(ctx.from?.id);
      const text = (ctx.message?.text || '').trim();
      if (!w || text.startsWith('/') || !isAdminCtx(ctx)) return next();
      this.slTyping.delete(ctx.from.id);
      if (Date.now() - w.at > 10 * 60000) return next();
      if (/^(cancel|x|back)$/i.test(text)) return ctx.replyWithHTML('Stop left as it is.', Markup.inlineKeyboard([[Markup.button.callback('🔎 Back to position', `mt_pd_${w.id}`)]]));
      try { await slConfirm(ctx, w.id, parseFloat(text.replace(/[$,\s]/g, ''))); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action(/^mt_slok_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Moving stop…');
      const id = Number(ctx.match[1]), back = Markup.inlineKeyboard([[Markup.button.callback('🔎 Back to position', `mt_pd_${id}`), Markup.button.callback('✏️ Stop menu', `mt_sl_${id}`)]]).reply_markup;
      try {
        const target = this.slTarget.get(id);
        if (target == null) return ctx.editMessageText('⚠️ This confirmation expired — pick the stop again.', { reply_markup: back }).catch(() => {});
        const r = await slCheck(id, target);   // re-checked: price may have moved since the prompt
        if (r.error) return ctx.editMessageText(`⚠️ ${r.error}`, { reply_markup: back }).catch(() => {});
        const executor = executorForSource(r.t.source);
        if (!executor) return ctx.editMessageText(`⚠️ No executor for source "${r.t.source}".`).catch(() => {});
        if (r.t.mode === 'live') {
          const ok = await executor.updateExchangeSL(r.t, r.sl);
          if (ok !== true) return ctx.editMessageText(`🚨 The exchange rejected the new stop — the old stop $${fmtP(r.st.sl)} is still in place. Nothing changed.`, { reply_markup: back }).catch(() => {});
        }
        await db.updateTradeStopLoss(r.t.id, r.sl);
        this.slTarget.delete(id);
        logger.info(`Manual SL edit: ${r.t.symbol} #${r.t.id} ${r.st.sl} → ${r.sl} (${r.t.mode})`);
        await ctx.editMessageText(
          `✅ <b>${escapeHtml(r.t.symbol)} stop moved</b>\nSL $${fmtP(r.st.sl)} → <b>$${fmtP(r.sl)}</b> · ${fmtUsd(r.pnl)} if it fills\n` +
          `<i>${r.t.mode === 'live' ? 'Placed on the exchange and enforced by the bot every minute.' : 'Paper — enforced by the bot every minute.'} The plan's own moves (e.g. stop → entry at TP1) still apply.</i>`,
          { parse_mode: 'HTML', reply_markup: back }
        ).catch(() => {});
      } catch (e) {
        logger.error(`SL edit failed: ${e.message}`);
        ctx.replyWithHTML(`🚨 ${escapeHtml(e.message)}`).catch(() => {});
      }
    });

    // Take profit by hand: bank part of an open winner (a $ amount of the open profit, or a % of the position).
    // The executor market-closes that share, books it like a TP partial and re-places the remaining TP limits;
    // TPs already hit stay hit and the stop is unchanged.
    const TAKE_USD = [5, 10, 15, 20, 30, 50, 75, 100];
    const TAKE_PCT = [25, 50, 75];
    // Fraction of the open position to close for a choice ('u' = $ of open profit, 'p' = % of position) at this price
    const takeCheck = async (id, kind, value) => {
      const t = await getOpenTradeById(id);
      if (!t) return { error: 'That position is already closed.' };
      const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
      if (!price) return { error: 'No live price right now — try again.' };
      const st = positionStats(t, price);
      if (!(st.unrealized > 0)) return { error: `The open part is not in profit now (${fmtUsd(st.unrealized)}).` };
      const fraction = kind === 'u' ? value / st.unrealized : value / 100;
      if (kind === 'u' && fraction >= 0.95) return { error: `Open profit is only ${fmtUsd(st.unrealized)} now — pick a smaller amount or close the position.` };
      if (!(fraction >= 0.05 && fraction < 1)) return { error: 'Pick between 5% and 95% of the position.' };
      const size = st.size * fraction, fee = size * 0.0011;
      return { t, st, price, fraction, size, bank: st.unrealized * fraction - fee, fee };
    };
    const takeMenu = async (id) => {
      const t = await getOpenTradeById(id);
      const back = Markup.inlineKeyboard([[Markup.button.callback('⬅️ All positions', 'mt_pv_all_pnl_0')]]);
      if (!t) return { text: '⚠️ That position is already closed.', keyboard: back };
      const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
      const st = positionStats(t, price);
      let text = `💰 <b>Take profit — ${st.isLong ? '🟢 LONG' : '🔴 SHORT'} $${escapeHtml(t.symbol)}</b> #${t.id}\n\n`;
      text += `Now $${price ? fmtP(price) : '?'} (${st.pct == null ? '?' : fmtPct(st.pct)}) · open <b>$${st.size.toFixed(2)}</b>\n`;
      text += `Open profit <b>${fmtUsd(st.unrealized)}</b>${st.realized ? ` · already banked ${fmtUsd(st.realized)}` : ''}\n`;
      if (st.nextTp) text += `Next TP${st.nextTp.n} $${fmtP(st.nextTp.price)}${st.tpAway != null ? ` (${st.tpAway.toFixed(1)}% away)` : ''}\n`;
      text += `\nBank a $ amount of the open profit, or a share of the position:\n`;
      const usdBtns = st.unrealized > 0
        ? TAKE_USD.filter(u => u / st.unrealized >= 0.05 && u / st.unrealized < 0.95).map(u => Markup.button.callback(`$${u} (${Math.round(u / st.unrealized * 100)}%)`, `mt_tku_${t.id}_${u}`))
        : [];
      const kb = [...grid(usdBtns, 4), TAKE_PCT.map(p => Markup.button.callback(`${p}% · ${fmtUsd(st.unrealized * p / 100)}`, `mt_tkp_${t.id}_${p}`))];
      kb.push([Markup.button.callback('🔄 Refresh', `mt_tk_${t.id}`), Markup.button.callback('⬅️ Back to position', `mt_pd_${t.id}`)]);
      text += `<i>The rest stays open: TPs already hit stay hit, the next TPs close their usual share of what is left, the stop doesn't move. The take is recorded on the trade (Banked).</i>`;
      return { text, keyboard: Markup.inlineKeyboard(kb) };
    };
    const takeConfirm = async (ctx, id, kind, value) => {
      const r = await takeCheck(id, kind, value);
      if (r.error) return ctx.replyWithHTML(`⚠️ ${escapeHtml(r.error)}`, Markup.inlineKeyboard([[Markup.button.callback('💰 Back to take profit', `mt_tk_${id}`)]]));
      const left = r.st.size - r.size;
      // Breakeven offered when the stop is still below entry and price is far enough in profit for it not to fire at once
      const canBe = isFinite(r.st.sl) && !r.st.atBreakeven && !r.st.slLocksProfit && r.st.pct >= 0.5;
      const slLoss = canBe && r.st.slPnl != null ? r.st.slPnl * (1 - r.fraction) : null;
      const btns = [Markup.button.callback('✅ Take it', `mt_tkok_${r.t.id}_${kind}_${value}`)];
      if (canBe) btns.push(Markup.button.callback('🛡 Take + SL to breakeven', `mt_tkbe_${r.t.id}_${kind}_${value}`));
      await ctx.replyWithHTML(
        `❓ <b>Take profit on ${escapeHtml(r.t.symbol)}?</b>\n\n` +
        `Close <b>${(r.fraction * 100).toFixed(0)}%</b> ($${r.size.toFixed(2)}) at about $${fmtP(r.price)} → banks ≈ <b>${fmtUsd(r.bank)}</b> after fees\n` +
        `Left open: $${left.toFixed(2)} · open profit on it ${fmtUsd(r.st.unrealized - r.st.unrealized * r.fraction)}\n` +
        `${r.st.nextTp ? `TP${r.st.nextTp.n} $${fmtP(r.st.nextTp.price)} and later TPs stay on the rest · ` : ''}SL $${fmtP(r.st.sl)} unchanged\n` +
        `${r.t.mode === 'live' ? `💰 LIVE — market order on ${escapeHtml(r.t.exchange)}` : '📝 PAPER'}\n` +
        (canBe
          ? `\n<b>If it then reverses:</b>\n✅ Take it → the rest can still hit the stop: ${slLoss != null ? `${fmtUsd(slLoss)} on what is left, ` : ''}net ≈ <b>${fmtUsd(r.bank + (slLoss ?? 0))}</b>\n` +
            `🛡 Take + breakeven → the rest closes at entry: net ≈ <b>${fmtUsd(r.bank - (r.st.size - r.size) * 0.0011)}</b> (but an early dip to entry ends it before TP1)\n`
          : '') +
        `<i>${kind === 'u' ? 'The share is re-worked out from the price when you confirm.' : ''}</i>`,
        Markup.inlineKeyboard([btns, [Markup.button.callback('⬅️ Not now', `mt_tk_${r.t.id}`)]])
      );
    };

    this.bot.action(/^mt_tk_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try { await editOrReply(ctx, await takeMenu(Number(ctx.match[1]))); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action(/^mt_tk([up])_(\d+)_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try { await takeConfirm(ctx, Number(ctx.match[2]), ctx.match[1], Number(ctx.match[3])); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    // mt_tkok = take only · mt_tkbe = take, then move the stop on what is left to entry (exchange first, like ✏️ Edit stop)
    this.bot.action(/^mt_tk(ok|be)_(\d+)_([up])_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Taking profit…');
      const withBe = ctx.match[1] === 'be', id = Number(ctx.match[2]);
      const back = Markup.inlineKeyboard([[Markup.button.callback('🔎 Back to position', `mt_pd_${id}`), Markup.button.callback('📊 All positions', 'mt_pv_all_pnl_0')]]).reply_markup;
      try {
        const r = await takeCheck(id, ctx.match[3], Number(ctx.match[4]));   // re-checked at the current price
        if (r.error) return ctx.editMessageText(`⚠️ ${r.error}`, { reply_markup: back }).catch(() => {});
        const executor = executorForSource(r.t.source);
        if (!executor?.takeProfitNow) return ctx.editMessageText(`⚠️ No executor for source "${r.t.source}".`).catch(() => {});
        await ctx.editMessageText(`⏳ Taking ${(r.fraction * 100).toFixed(0)}% of ${r.t.symbol}…`).catch(() => {});
        const res = await executor.takeProfitNow(id, r.fraction);

        let slLine = 'SL unchanged';
        if (withBe) {
          // The take is done and booked — a failure here only leaves the stop where it was
          try {
            // Re-checked on the smaller trade: still below entry, price still ≥ 0.5% in profit
            const b = await breakevenCheck(id);
            if (b.error) slLine = `⚠️ SL not moved: ${escapeHtml(b.error)}`;
            else {
              const ok = b.t.mode === 'live' ? await executor.updateExchangeSL(b.t, b.st.entry) : true;
              if (ok === true) {
                await db.updateTradeStopLoss(id, b.st.entry);
                logger.info(`Manual take + SL → breakeven: ${b.t.symbol} #${id} ${b.st.sl} → ${b.st.entry}`);
                slLine = `🛡 SL moved to breakeven $${fmtP(b.st.entry)} — the rest can't end in a loss (fees aside)`;
              } else slLine = `🚨 The exchange rejected the breakeven stop — SL still $${fmtP(b.st.sl)}. Try 🛡 Move SL to breakeven on the position.`;
            }
          } catch (e) {
            logger.error(`Take + breakeven: SL move failed (#${id}): ${e.message}`);
            slLine = `🚨 Profit taken, but moving the SL failed (${escapeHtml(e.message)}) — check the stop on the position.`;
          }
        }
        await ctx.editMessageText(
          `✅ <b>${escapeHtml(r.t.symbol)} — profit taken</b>\n\n` +
          `Closed ${(res.fraction * 100).toFixed(0)}% ($${res.size.toFixed(2)}) @ $${fmtP(res.price)} → banked <b>${fmtUsd(res.pnl)}</b>\n` +
          `Still open: $${Number(res.remainingSize).toFixed(2)} · TPs re-placed for the rest\n${slLine}\n` +
          `<i>Recorded on trade #${id} as a manual take.</i>`,
          { parse_mode: 'HTML', reply_markup: back }
        ).catch(() => {});
      } catch (e) {
        logger.error(`Manual take-profit failed (#${id}): ${e.message}`);
        ctx.editMessageText(`🚨 Take profit failed: ${escapeHtml(e.message)}\n<i>Nothing was booked. Check the position on the exchange if this says an order went through.</i>`, { parse_mode: 'HTML', reply_markup: back }).catch(() => {});
      }
    });

    // Near-TP turn-back alert (owner DM): a live trade past TP1 got ≥ 80% of the way to its next TP, then pulled back
    // ≥ 1.5 points from its best. One DM per trade per TP level (kept in onchain_context.nearTpAlerts), muteable in the
    // alerts menu ('nearTp'). It only informs — nothing is closed; the buttons lead to the take-profit screens.
    const NEAR_TP = { progress: 0.8, pullback: 1.5 };
    this.nearTpPeaks = new Map();   // trade id → { best, next } — best % move since entry from closed 1m candles
    const nearTpView = (t, st, price, best) => {
      const n = st.nextTp.n, prevTp = st.tps.find(x => x.n === n - 1);
      const pctOf = (lvl) => (st.isLong ? lvl - st.entry : st.entry - lvl) / st.entry * 100;
      const prev = prevTp ? pctOf(prevTp.price) : 0, next = pctOf(st.nextTp.price);
      const way = Math.max(0, Math.min(1, (best - prev) / (next - prev)));
      const kind = strategyTag(t);
      let text = `⏰ <b>NEAR TP${n} — turning back</b>\n${st.isLong ? '🟢 LONG' : '🔴 SHORT'} <b>$${escapeHtml(t.symbol)}</b>${kind ? ` · ${kind}` : ''} · ${escapeHtml(t.exchange)}\n\n`;
      text += `Best <b>${fmtPct(best)}</b> · TP${n} ${fmtPct(next)} (got ${(way * 100).toFixed(0)}% of the way) → now <b>${fmtPct(st.pct)}</b>\n`;
      text += `${st.total >= 0 ? '🟩' : '🟥'} Open ${fmtUsd(st.unrealized)} · banked ${fmtUsd(st.realized)} · `;
      text += st.atBreakeven ? 'SL at entry (the rest can\'t lose)\n' : st.slLocksProfit ? `SL locks ${fmtUsd(st.slPnl)}\n` : `SL ${fmtUsd(st.slPnl ?? 0)} if hit\n`;
      if (n === 2) text += `\n<i>In the backtest about 9 in 10 trades that got this close still reached TP2 — taking some is your call.</i>\n`;
      text += `<i>Updated ${utcClock()} UTC</i>`;
      const kb = [
        [Markup.button.callback('✅ Take 50%', `mt_tkp_${t.id}_50`), Markup.button.callback('💰 Take profit…', `mt_tk_${t.id}`)],
        [Markup.button.callback('🔄 Refresh', `mt_na_${t.id}`), Markup.button.callback('🔎 Position', `mt_pd_${t.id}`)],
      ];
      return { text, keyboard: Markup.inlineKeyboard(kb) };
    };
    // Best % move since entry, from closed 1m candles fetched incrementally (no pre-entry wick counts)
    const nearTpBest = async (t) => {
      const ex = executorForSource(t.source)?.exchanges?.[t.exchange] || mtExec()?.exchanges?.[t.exchange];
      if (!ex) return null;
      const entry = parseFloat(t.entry_price), isLong = t.direction === 'long';
      const seen = this.nearTpPeaks.get(t.id) || { best: -Infinity, next: Math.ceil(new Date(t.created_at).getTime() / 60000) * 60000 };
      for (let page = 0; page < 5 && seen.next + 60000 <= Date.now(); page++) {
        const candles = await ex.fetchOHLCV(pairOf(t.symbol), '1m', seen.next, 1000).catch(() => null);
        const closed = (candles || []).filter(k => k[0] + 60000 <= Date.now());
        if (!closed.length) break;
        for (const k of closed) seen.best = Math.max(seen.best, isLong ? (k[2] / entry - 1) * 100 : (1 - k[3] / entry) * 100);
        seen.next = closed[closed.length - 1][0] + 60000;
      }
      this.nearTpPeaks.set(t.id, seen);
      return isFinite(seen.best) ? seen.best : null;
    };
    this.nearTpRunning = false;
    this.nearTpCheck = async () => {
      if (this.nearTpRunning || this.alertMuted('nearTp')) return;
      const owner = this.pumpAutoTrader?.config?.ownerId;
      if (!owner) return;
      this.nearTpRunning = true;
      try {
        const open = (await db.getOpenTrades()).filter(t => t.mode === 'live' && t.hit_tp1);
        for (const id of this.nearTpPeaks.keys()) if (!open.some(t => t.id === id)) this.nearTpPeaks.delete(id);
        if (!open.length) return;
        const prices = await positionPrices(open);
        for (const t of open) {
          try {
            const price = prices.get(`${t.exchange}:${t.symbol}`);
            const st = positionStats(t, price);
            if (!price || !st.nextTp || st.nextTp.n < 2) continue;
            const sent = Array.isArray(t.onchain_context?.nearTpAlerts) ? t.onchain_context.nearTpAlerts : [];
            if (sent.includes(st.nextTp.n)) continue;
            const best = await nearTpBest(t);
            if (best == null) continue;
            const pctOf = (lvl) => (st.isLong ? lvl - st.entry : st.entry - lvl) / st.entry * 100;
            const prevTp = st.tps.find(x => x.n === st.nextTp.n - 1);
            const prev = prevTp ? pctOf(prevTp.price) : 0, next = pctOf(st.nextTp.price);
            if ((best - prev) / (next - prev) < NEAR_TP.progress || best - st.pct < NEAR_TP.pullback) continue;
            await db.query(
              `UPDATE trades SET onchain_context = jsonb_set(COALESCE(onchain_context, '{}'::jsonb), '{nearTpAlerts}',
                 COALESCE(onchain_context->'nearTpAlerts', '[]'::jsonb) || $1::jsonb) WHERE id = $2`,
              [JSON.stringify([st.nextTp.n]), t.id]
            );
            const v = nearTpView(t, st, price, best);
            await this.bot.telegram.sendMessage(owner, v.text, { parse_mode: 'HTML', reply_markup: v.keyboard.reply_markup });
            logger.info(`Near-TP alert: ${t.symbol} #${t.id} best ${best.toFixed(1)}% → TP${st.nextTp.n} ${next.toFixed(1)}%, now ${st.pct.toFixed(1)}%`);
          } catch (e) { logger.warn(`Near-TP check ${t.symbol} #${t.id} failed: ${e.message}`); }
        }
      } finally {
        this.nearTpRunning = false;
      }
    };

    this.bot.action(/^mt_na_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Updated');
      const id = Number(ctx.match[1]);
      try {
        const t = await getOpenTradeById(id);
        if (!t) return ctx.editMessageText('✅ That position is closed now.', { reply_markup: Markup.inlineKeyboard([[Markup.button.callback('📊 All positions', 'mt_pv_all_pnl_0')]]).reply_markup }).catch(() => {});
        const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
        const st = positionStats(t, price);
        if (!price || !st.nextTp) return editOrReply(ctx, await positionDetail(id));
        const best = await nearTpBest(t);
        await editOrReply(ctx, nearTpView(t, st, price, Math.max(best ?? st.pct, st.pct)));
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action('mt_pos_refresh_new', async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try {
        const { text, keyboard } = await positionsView();
        await ctx.replyWithHTML(text, keyboard);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action('mt_orders', async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try {
        const { text, keyboard } = await this._manualOrdersView();
        await ctx.replyWithHTML(text, keyboard);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    const sendCloseConfirm = async (ctx, trade) => {
      const ex = mtExec()?.exchanges?.[trade.exchange];
      let price = null;
      try { if (ex?.markets?.[pairOf(trade.symbol)]) price = (await ex.fetchTicker(pairOf(trade.symbol))).last; } catch (e) { /* show without P&L */ }
      const entry = parseFloat(trade.entry_price);
      const isLong = trade.direction === 'long';
      let pnlLine = '';
      if (price) {
        const pct = (isLong ? price - entry : entry - price) / entry * 100;
        const usd = (pct / 100) * parseFloat(trade.position_size || 0) + parseFloat(trade.realized_pnl || 0);
        pnlLine = `\nNow: $${fmtP(price)} · P&L ≈ <b>${fmtUsd(usd)}</b> (${fmtPct(pct)})`;
      }
      await ctx.replyWithHTML(
        `❓ <b>Close ${isLong ? '🟢 LONG' : '🔴 SHORT'} ${escapeHtml(trade.symbol)}?</b>\n\n` +
        `${trade.mode === 'live' ? '💰 LIVE — closes on the exchange' : '📝 PAPER'} · ${trade.exchange} · ${trade.source}\n` +
        `Entry: $${fmtP(entry)}${pnlLine}`,
        Markup.inlineKeyboard([[
          Markup.button.callback('✅ Yes, close', `mt_closeok_${trade.id}`),
          Markup.button.callback('⬅️ Keep open', 'mt_closeno'),
        ]])
      );
    };

    this.bot.action(/^mt_close_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      try {
        const trade = await getOpenTradeById(Number(ctx.match[1]));
        if (!trade) return ctx.replyWithHTML('⚠️ That trade is already closed.');
        await sendCloseConfirm(ctx, trade);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    this.bot.action('mt_closeno', async (ctx) => {
      await ack(ctx, 'Kept open');
      await ctx.editMessageText('👍 Position kept open.').catch(() => {});
    });

    this.bot.action(/^mt_closeok_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Closing…');
      try {
        const trade = await getOpenTradeById(Number(ctx.match[1]));
        if (!trade) return ctx.editMessageText('⚠️ That trade is already closed.').catch(() => {});
        const executor = executorForSource(trade.source);
        if (!executor) return ctx.editMessageText(`⚠️ No executor for source "${escapeHtml(trade.source)}" — close it manually.`).catch(() => {});
        const r = await executor.closeTradeNow(trade, 'manual_close');
        await ctx.editMessageText(
          `${r.pnlUsd >= 0 ? '✅' : '❌'} <b>CLOSED</b> — ${escapeHtml(trade.symbol)}\n\n` +
          `${trade.direction === 'long' ? '🟢 LONG' : '🔴 SHORT'} · ${trade.mode === 'live' ? '💰 LIVE' : '📝 PAPER'}\n` +
          `Entry $${fmtP(parseFloat(trade.entry_price))} → Exit $${fmtP(r.exitPrice)}\n` +
          `P&L: <b>${fmtUsd(r.pnlUsd)}</b> (${fmtPct(r.pnlPct)} on remaining)`,
          { parse_mode: 'HTML' }
        );
      } catch (e) {
        logger.error(`Manual close failed: ${e.message}`);
        ctx.replyWithHTML(`🚨 ${escapeHtml(e.message)}`).catch(() => {});
      }
    });

    // === Dashboard direct trading (src/web/tradeApi.js) ===
    // The Simulator's Real ticket and Real positions card act without a tap in Telegram, through the code the Telegram
    // buttons run: open → executeManual (→ openManualTrade, or the real limit order), close → closeTradeNow, stop →
    // slCheck + updateExchangeSL, breakeven → breakevenCheck, take profit → takeCheck + takeProfitNow, limit → cancelPending,
    // TP1–4 → executor.moveTakeProfit (dashboard only: Telegram has no button for it).
    // Off until the owner sends /webtrade on; every action is reported in the owner's chat. Live trades/orders only.
    const WEB_KEEP_BUTTONS = /^(mt_pos_refresh_new|mt_cancelorder_\d+|mt_nw_(pd|tk|sl|od)_\d+|mt_close_\d+|mt_be_\d+)$/;
    const plainText = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const webOwner = () => Number(this.pumpAutoTrader?.config?.ownerId) || config.telegram.adminIds[0];
    const webSend = (uid, html, markup, via) => {
      // only buttons that work outside a panel (positions, trade / order actions): a panel's own buttons need its Telegram state
      const rows = (markup?.inline_keyboard || []).map(r => r.filter(b => WEB_KEEP_BUTTONS.test(b.callback_data || ''))).filter(r => r.length);
      return this.bot.telegram.sendMessage(uid, `${via || '🌐 <i>From the dashboard</i>'}\n${html}`, { parse_mode: 'HTML', ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) })
        .catch(e => logger.warn(`[WEB TRADE] Telegram notice failed: ${e.message}`));
    };
    const posKb = () => Markup.inlineKeyboard([[Markup.button.callback('📊 Positions', 'mt_pos_refresh_new')]]).reply_markup;

    let webSwitch = { on: false, at: 0 };
    const webTradingOn = async () => {
      if (Date.now() - webSwitch.at > 5000) webSwitch = { on: (await db.getWebTrading().catch(() => ({}))).on === true, at: Date.now() };
      return webSwitch.on;
    };
    this.bot.command('webtrade', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      const arg = (ctx.message.text.trim().split(/\s+/)[1] || '').toLowerCase();
      try {
        if (arg === 'on' || arg === 'off') {
          await db.saveWebTrading({ on: arg === 'on', by: ctx.from.id, at: new Date().toISOString() });
          webSwitch = { on: arg === 'on', at: Date.now() };
          logger.info(`[WEB TRADE] web trading turned ${arg} by ${ctx.from.id}`);
        }
        await ctx.replyWithHTML((await webTradingOn())
          ? '🌐 <b>Web trading is ON</b>\n\nThe dashboard (Simulator → Live → Real) opens, closes and edits your live trades directly — no ✅ here. ' +
            'Same order code as /short · /long and /mpositions; every action is reported in this chat.\n\nTurn off: <code>/webtrade off</code>'
          : '🌐 <b>Web trading is OFF</b>\n\nThe dashboard shows your positions and can fill in a /short · /long panel for you to confirm here.\n\n' +
            'Turn on: <code>/webtrade on</code> — then anyone with your dashboard key can trade this account, so keep the key private.');
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });

    // Share of the whole position the executor closes at TP1…TP4 (checkOpenTrades: tp1ClosePct at TP1, tp2ClosePct of what
    // is left at TP2, half the rest at TP3, the rest at TP4), so the dashboard can show each TP in dollars
    const tpCloseShares = (te) => {
      const a = Math.min(1, te?.tp1ClosePct ?? 0.33), b = (1 - a) * Math.min(1, te?.tp2ClosePct ?? 0.5), rest = Math.max(0, 1 - a - b);
      return [a, b, rest / 2, rest / 2];
    };

    // The panel the dashboard asks for, built and checked exactly like /short · /long (saved settings fill the blanks)
    const webSetup = async (o) => {
      const uid = webOwner();
      if (!uid) return { error: 'No owner Telegram account set (ADMIN_TELEGRAM_IDS)' };
      const r = await panelState(uid, String(o.symbol || '').toUpperCase(), {
        direction: o.direction, mode: o.mode, margin: o.margin, leverage: o.leverage, exchangeId: o.exchange,
        slPrice: o.slPrice, slPct: o.slPct, tp1Price: o.tp1Price, tpPcts: o.tpPcts, limitPrice: o.limitPrice,
        exitStyle: o.exitStyle, transient: true,
      });
      if (r.open) return { open: { id: r.open.id, direction: r.open.direction, mode: r.open.mode, exchange: r.open.exchange } };
      if (!r.st) return { error: plainText(r.html).replace(/^⚠️\s*/, '') };
      const st = r.st;
      st.panelMsg = null;   // never touch the owner's Telegram panel
      if (o.marginSaver != null) st.marginSaver = !!o.marginSaver;
      if (o.mode === 'live' && st.mode !== 'live') return { error: `No API keys on ${st.exchangeId.toUpperCase()} — a live order can't be placed there.` };
      await refreshMarket(st, true);
      const s = computeSetup(st);
      const { errors, warnings } = validateSetup(st, s);
      st.stopEntry = o.entryKind === 'stop';
      if (st.stopEntry) {
        const why = manualLimits.stopEntryProblem({ mode: st.mode, exchangeId: st.exchangeId, direction: st.direction, limitPrice: st.limitPrice }, s.market);
        if (why) errors.push(why);
      }
      return {
        uid, st, s, errors,
        setup: {
          symbol: st.symbol, exchange: st.exchangeId, mode: st.mode, direction: st.direction, margin: st.margin, leverage: st.leverage,
          exLeverage: st.marginSaver ? marginSaverLeverage(s.slPct, { chosen: st.leverage, maxLev: maxLeverageFor(st) }) : st.leverage,
          entryType: st.entryType, entry: s.entry, market: s.market, stopLoss: s.stopLoss, tps: [s.tp1, s.tp2, s.tp3, s.tp4],
          slPct: s.slPct, maxLoss: s.maxLoss, posSize: s.posSize, fees: s.fees, liqPrice: s.liqPrice, exitStyle: st.exitStyle,
          closeShares: tpCloseShares(mtExec()),
          stopEntry: st.stopEntry,
          onBook: !st.stopEntry && st.entryType === 'limit' && manualLimits.wantsRealLimit({ mode: st.mode, exchangeId: st.exchangeId, direction: st.direction, limitPrice: st.limitPrice }, s.market),
          freeBalance: st.liveBalance, errors, warnings: warnings.filter(w => !/^LIVE mode/.test(w)),
        },
      };
    };

    const webBusy = new Set();   // symbols with a dashboard order in flight
    // via: the header of its Telegram messages (the desk auto-trader names itself); blank = "From the dashboard"
    const webOpen = async (o, via) => {
      const w = await webSetup(o);
      if (!w.st) return w;
      if (w.errors.length) return { errors: w.errors, setup: w.setup };
      const { uid, st } = w;
      if (webBusy.has(st.symbol)) return { error: `An order for ${st.symbol} is already being placed.` };
      webBusy.add(st.symbol);
      try {
        const before = new Set(this.pendingLimitOrders.keys());
        const beforeT = new Set((await db.getOpenTrades(mtExec().settingsKey)).map(t => t.id));   // a paper and a live trade can share a coin: report the new one
        const msgs = [];
        const say = (html, extra) => { msgs.push(html); return webSend(uid, html, extra?.reply_markup, via); };
        // executeManual reports through ctx: here every message goes to the owner's chat. from.id is not the owner's id,
        // so the owner's own open /short · /long panel (manualTradeState) is left alone.
        const ctx = {
          from: { id: `web:${uid}` }, chat: { id: uid }, state: { user: { role: 'admin' } },
          editMessageText: (html, extra) => say(html, extra), replyWithHTML: (html, extra) => say(html, extra), answerCbQuery: async () => true,
        };
        logger.info(`[WEB TRADE] direct ${st.mode} ${st.direction} ${st.symbol} on ${st.exchangeId}${st.entryType === 'limit' ? ` ${st.stopEntry ? 'stop entry' : 'limit'} ${st.limitPrice}` : ' market'}`);
        await executeManual(ctx, st);
        const text = plainText(msgs[msgs.length - 1]);
        const order = [...this.pendingLimitOrders.values()].find(x => !before.has(x.id) && x.symbol === st.symbol);
        if (order) return { ok: true, kind: 'limit', id: order.id, onBook: !!order.real, stopEntry: !!order.stopEntry, text, setup: w.setup };
        const trade = (await db.getOpenTrades(mtExec().settingsKey)).find(t => !beforeT.has(t.id) && t.symbol === st.symbol && t.mode === st.mode);
        if (trade) return { ok: true, kind: 'trade', id: trade.id, entry: parseFloat(trade.entry_price), text, setup: w.setup };
        return { error: text || 'Not placed — see Telegram for the reason.' };
      } finally {
        webBusy.delete(st.symbol);
      }
    };

    const cancelWord = (o, r) => (r === 'cancelled' ? `Limit #${o.id} ${o.symbol} cancelled${o.real ? ` on ${o.exchangeId}` : ''}`
      : r === 'filled' ? `Limit #${o.id} ${o.symbol} had already filled — it is now an open trade with its stop and TPs`
      : r === 'busy' ? `Limit #${o.id} ${o.symbol} is being checked right now — try again in a few seconds`
      : r === 'gone' ? `Limit #${o.id} ${o.symbol} was already filled, expired or cancelled`
      : `Limit #${o.id} ${o.symbol}: could not confirm the cancel on ${o.exchangeId} — try again or cancel it in the exchange app`);

    // Save new levels of a waiting limit (DB first, then memory). The order is busy meanwhile: a fill check skips a busy
    // order, so it can't fill halfway through the change. → error text, or null when saved.
    const saveOrderLevels = async (o, patch) => {
      if (o._busy) return `Limit #${o.id} ${o.symbol} is being checked right now — try again in a few seconds.`;
      o._busy = true;
      try {
        if (!this.pendingLimitOrders.has(o.id) || !(await db.updateManualOrderConfig(o.id, patch))) return 'That limit order already filled, expired or was cancelled.';
        Object.assign(o, patch);
        return null;
      } finally { o._busy = false; }
    };

    // TP1 of a waiting limit (dashboard): saved as a typed TP1 — TP2–4 follow at 2 / 3 / 4.5× its distance from the limit,
    // as a typed TP1 in /short · /long — and used when the order fills; nothing changes on the exchange now.
    const orderTp = async (o, tp, done) => {
      const isLong = o.direction === 'long', E = o.limitPrice, f = (v) => `$${fmtP(v)}`, sign = isLong ? 1 : -1;
      const gap = sign * (tp - E) / E * 100;
      if (!(gap >= 0.3)) return { error: `A ${o.direction} TP goes ${isLong ? 'above' : 'below'} its limit ${f(E)}, at least 0.3% away.` };
      if (isLong ? gap > 300 : gap * 4.5 >= 95) return { error: isLong ? 'That TP1 is more than 300% above the limit.' : `For a short, TP1 can be at most ${(95 / 4.5).toFixed(0)}% below the limit (TP4 goes 4.5× as far).` };
      const d = Math.abs(tp - E), tps = [tp, ...[2, 3, 4.5].map(m => E + sign * d * m)];
      const old = o.tp1;
      const err = await saveOrderLevels(o, { tp1: tps[0], tp2: tps[1], tp3: tps[2], tp4: tps[3], tpFixed: true });
      if (err) return { error: err };
      return done(
        `🎯 <b>${escapeHtml(o.symbol)} limit #${o.id}: TP1 moved</b>\nTP1 ${f(old)} → <b>${f(tp)}</b> (${gap.toFixed(2)}% from the limit ${f(E)}) · TP2–4 ${tps.slice(1).map(f).join(' / ')}\n` +
        `<i>The bot places these when the order fills${o.real ? `; the order stays on the ${escapeHtml(o.exchangeId)} book as it is` : ''}. TP1 stays at this price at the fill and if you move the limit.</i>`,
        `order TP1 #${o.id} ${o.symbol} ${old} → ${tp}`);
    };

    // The stop of a waiting limit (dashboard): the bot keeps it and places it when the order fills (adoptFill and the
    // trigger path read o.stopLoss then), so nothing changes on the exchange now; a book order keeps its place there.
    // A chosen stop is a typed price (slFixed): it stays put at the fill and when the limit is moved.
    const orderStop = async (o, sl, done) => {
      const isLong = o.direction === 'long', E = o.limitPrice, f = (v) => `$${fmtP(v)}`;
      const gap = (isLong ? E - sl : sl - E) / E * 100;
      if (!(gap >= 0.3)) return { error: `A ${o.direction} stop goes ${isLong ? 'below' : 'above'} its limit ${f(E)}, at least 0.3% away.` };
      if (gap > 50) return { error: `That stop is ${gap.toFixed(0)}% from the limit — pick one within 50%.` };
      if (o.real) {   // the exchange leverage was set for the old stop: a wider stop must still fire before liquidation
        const te = mtExec(), ex = te?.exchanges?.[o.exchangeId], lev = o.exLeverage || o.leverage;
        let mmr = o.liqGuard?.mmrPct;
        if (mmr == null && ex) { try { mmr = await te.maintMarginPct(ex, o.exchangeId, pairOf(o.symbol), o.positionSize || o.margin * o.leverage); } catch (e) { mmr = null; } }
        if (mmr == null) mmr = 5;   // as at placement when the rate can't be read
        const safe = safeLeverage(gap, mmr);
        if (safe && lev > safe) {
          const liq = liquidationPct(lev, mmr);
          return { error: `At ${lev}x (set on ${o.exchangeId} when the order was placed) the position would be liquidated ~${liq.toFixed(1)}% from the entry (${mmr}% maintenance margin), before a ${gap.toFixed(1)}% stop. Keep the stop within ${(liq / LIQ_BUFFER).toFixed(1)}% of the limit, or move the limit: that places a new order with a safe leverage.` };
        }
      }
      const old = o.stopLoss;
      const err = await saveOrderLevels(o, { stopLoss: sl, slFixed: true });
      if (err) return { error: err };
      const size = o.positionSize || o.margin * o.leverage;
      return done(
        `🛑 <b>${escapeHtml(o.symbol)} limit #${o.id}: stop moved</b>\nSL ${f(old)} → <b>${f(sl)}</b> (${gap.toFixed(2)}% from the limit ${f(E)}) · ${fmtUsd(-gap / 100 * size)} if it fills there and the stop hits\n` +
        `<i>The bot places this stop when the order fills${o.real ? `; the order stays on the ${escapeHtml(o.exchangeId)} book as it is` : ''}. It stays at this price at the fill and if you move the limit.</i>`,
        `order stop #${o.id} ${o.symbol} ${old} → ${sl}`);
    };

    // a.auto: the desk auto-trader managing its own trade (it may be paper); set by src/engine/deskAuto.js only
    const webManage = async (a, via) => {
      const uid = webOwner();
      if (!uid) return { error: 'No owner Telegram account set (ADMIN_TELEGRAM_IDS)' };
      // a position that is still open keeps its buttons (refresh, close, breakeven, take profit, stop)
      const done = async (html, log, tradeId) => { logger.info(`[WEB TRADE] ${log}`); await webSend(uid, html, tradeId ? tradeKb(tradeId) : posKb(), via); return { ok: true, text: plainText(html) }; };

      if (a.action === 'cancel' || a.action === 'move_limit' || a.action === 'order_stop' || a.action === 'order_tp') {
        await loadPendingOrders();
        const o = this.pendingLimitOrders.get(a.id);
        if (!o) return { error: 'That limit order already filled, expired or was cancelled.' };
        if (o.mode !== 'live' && !(a.auto && a.action === 'cancel')) return { error: 'Only live orders are managed from the dashboard.' };
        if (a.action === 'order_stop') return orderStop(o, a.price, done);
        if (a.action === 'order_tp') return orderTp(o, a.price, done);
        if (a.action === 'cancel') {
          const r = await cancelPending(o);
          if (r !== 'cancelled') return { error: cancelWord(o, r) };
          return done(`❌ ${escapeHtml(cancelWord(o, r))}`, `cancelled limit #${o.id} ${o.symbol}`);
        }
        // Move = check the new order first, cancel the old one, place the new one through the normal path.
        // Levels the user typed stay where they are; the others keep their distance from the limit (like a fill).
        const spec = {
          symbol: o.symbol, direction: o.direction, mode: o.mode, margin: o.margin, leverage: o.leverage, exchange: o.exchangeId,
          exitStyle: o.exitStyle, marginSaver: o.marginSaver !== false, limitPrice: a.price, ...(o.stopEntry ? { entryKind: 'stop' } : {}),
          ...(o.slFixed ? { slPrice: o.stopLoss } : { slPct: Math.abs(o.stopLoss / o.limitPrice - 1) * 100 }),
          ...(o.tpFixed ? { tp1Price: o.tp1 } : { tpPcts: [o.tp1, o.tp2, o.tp3, o.tp4].map(v => Math.abs(v / o.limitPrice - 1) * 100) }),
        };
        const w = await webSetup(spec);
        if (!w.st) return w;
        if (w.errors.length) return { errors: w.errors, setup: w.setup };
        const r = await cancelPending(o);
        if (r !== 'cancelled') return { error: `${cancelWord(o, r)} — the new limit was not placed.` };
        logger.info(`[WEB TRADE] moving limit #${o.id} ${o.symbol} ${o.limitPrice} → ${a.price}: old one cancelled`);
        const res = await webOpen(spec);
        if (res.ok) return { ...res, moved: { oldId: o.id, from: o.limitPrice, to: a.price } };
        const why = res.error || (res.errors || [])[0] || 'unknown reason';
        await webSend(uid, `🚨 Limit #${o.id} ${escapeHtml(o.symbol)} was cancelled to move it, but the new one at $${fmtP(a.price)} was <b>NOT placed</b>: ${escapeHtml(why)}`, posKb());
        return { error: `Old limit #${o.id} cancelled, but the new one was NOT placed: ${why}` };
      }

      const t = await getOpenTradeById(a.id);
      if (!t) return { error: 'That position is already closed.' };
      if (t.mode !== 'live' && !(a.auto && (a.action === 'close' || a.action === 'stop'))) return { error: 'Only live positions are managed from the dashboard.' };
      const executor = executorForSource(t.source);
      if (!executor) return { error: `No executor for source "${t.source}".` };
      const dir = t.direction === 'long' ? '🟢 LONG' : '🔴 SHORT';

      // the desk auto-trader's own stop move (NY open plan BUY: stop → entry at +0.5R), paper or live. Tightening only, on the
      // safe side of the price (no 0.3% gap: the planned move sits closer than that); live = the exchange first, then the DB
      if (a.action === 'stop' && a.auto) {
        const price = (await positionPrices([t])).get(`${t.exchange}:${t.symbol}`);
        if (!price) return { error: 'No live price right now — try again.' };
        const isLong = t.direction === 'long', sl = Number(a.price), old = parseFloat(t.stop_loss);
        if (!(sl > 0) || !isFinite(sl)) return { error: 'That is not a valid price.' };
        if (isLong ? !(sl < price * 0.9995) : !(sl > price * 1.0005)) return { error: `The stop must be ${isLong ? 'below' : 'above'} the price ($${fmtP(price)}).` };
        if (old > 0 && (isLong ? sl < old : sl > old)) return { error: 'The auto-trader only tightens a stop.' };
        if (t.mode === 'live') {
          const ok = await executor.updateExchangeSL(t, sl);
          if (ok !== true) return { error: `The exchange rejected the new stop — the old stop $${fmtP(old)} is still in place. Nothing changed.` };
        }
        await db.updateTradeStopLoss(t.id, sl);
        return done(`🛡 <b>${escapeHtml(t.symbol)} stop moved</b>\nSL $${fmtP(old)} → <b>$${fmtP(sl)}</b>${Math.abs(sl / parseFloat(t.entry_price) - 1) < 1e-6 ? ' (entry)' : ''}`,
          `auto stop ${t.symbol} #${t.id} ${old} → ${sl}`, t.id);
      }

      if (a.action === 'close') {   // as mt_closeok
        const r = await executor.closeTradeNow(t, 'manual_close');
        return done(
          `${r.pnlUsd >= 0 ? '✅' : '❌'} <b>CLOSED</b> — ${escapeHtml(t.symbol)}\n\n${dir} · ${t.mode === 'live' ? '💰 LIVE' : '📝 PAPER'}\n` +
          `Entry $${fmtP(parseFloat(t.entry_price))} → Exit $${fmtP(r.exitPrice)}\nP&L: <b>${fmtUsd(r.pnlUsd)}</b> (${fmtPct(r.pnlPct)} on remaining)`,
          `closed ${t.symbol} #${t.id} → ${r.pnlUsd}`);
      }
      if (a.action === 'stop') {   // as mt_slok: exchange first, then the DB
        const r = await slCheck(t.id, a.price);
        if (r.error) return { error: r.error };
        const ok = await executor.updateExchangeSL(r.t, r.sl);
        if (ok !== true) return { error: `The exchange rejected the new stop — the old stop $${fmtP(r.st.sl)} is still in place. Nothing changed.` };
        await db.updateTradeStopLoss(r.t.id, r.sl);
        return done(
          `✅ <b>${escapeHtml(t.symbol)} stop moved</b>\nSL $${fmtP(r.st.sl)} → <b>$${fmtP(r.sl)}</b> · ${fmtUsd(r.pnl)} if it fills\n` +
          `<i>Placed on the exchange and enforced by the bot every minute. The plan's own moves (e.g. stop → entry at TP1) still apply.</i>`,
          `stop ${t.symbol} #${t.id} ${r.st.sl} → ${r.sl}`, t.id);
      }
      if (a.action === 'breakeven') {   // breakevenCheck, then exchange first like 🛡 Take + breakeven
        const b = await breakevenCheck(t.id);
        if (b.error) return { error: b.error };
        const ok = await executor.updateExchangeSL(b.t, b.st.entry);
        if (ok !== true) return { error: `The exchange rejected the breakeven stop — the stop is still $${fmtP(b.st.sl)}. Nothing changed.` };
        await db.updateTradeStopLoss(t.id, b.st.entry);
        return done(`🛡 <b>${escapeHtml(t.symbol)} stop moved to breakeven</b>\nSL $${fmtP(b.st.sl)} → <b>$${fmtP(b.st.entry)}</b> (entry)`,
          `breakeven ${t.symbol} #${t.id} ${b.st.sl} → ${b.st.entry}`, t.id);
      }
      if (a.action === 'take') {   // as mt_tkok with a % of the position
        const r = await takeCheck(t.id, 'p', a.pct);
        if (r.error) return { error: r.error };
        if (!executor.takeProfitNow) return { error: `Take profit isn't available for source "${t.source}".` };
        const res = await executor.takeProfitNow(t.id, r.fraction);
        return done(
          `✅ <b>${escapeHtml(t.symbol)} — profit taken</b>\n\nClosed ${(res.fraction * 100).toFixed(0)}% ($${res.size.toFixed(2)}) @ $${fmtP(res.price)} → banked <b>${fmtUsd(res.pnl)}</b>\n` +
          `Still open: $${Number(res.remainingSize).toFixed(2)} · TPs re-placed for the rest · SL unchanged`,
          `take ${a.pct}% ${t.symbol} #${t.id} → ${res.pnl}`, t.id);
      }
      if (a.action === 'tp') {   // dashboard chart: move one TP that is still ahead (tradeExecutor.moveTakeProfit)
        if (!executor.moveTakeProfit) return { error: `Moving a TP isn't available for source "${t.source}".` };
        let r;
        try { r = await executor.moveTakeProfit(t.id, a.level, a.price); } catch (e) { return { error: e.message }; }
        const entry = parseFloat(t.entry_price), pct = (t.direction === 'long' ? r.to - entry : entry - r.to) / entry * 100;
        return done(
          `🎯 <b>${escapeHtml(t.symbol)} TP${r.level} moved</b>\n$${fmtP(r.from)} → <b>$${fmtP(r.to)}</b> (${fmtPct(pct)} from entry)\n` +
          `<i>${r.onBook != null ? `TP limits on ${escapeHtml(t.exchange)} re-placed (${r.onBook} on the book) · ` : ''}stop unchanged · the bot checks every TP each minute.</i>`,
          `tp${r.level} ${t.symbol} #${t.id} ${r.from} → ${r.to}`, t.id);
      }
      return { error: 'Unknown action' };
    };

    this.webTrade = {
      isOn: webTradingOn,
      preview: async (o) => { const w = await webSetup(o); return w.st ? { setup: w.setup } : w; },
      open: webOpen,
      manage: webManage,
      // read-only, for the desk auto-trader (src/engine/deskAuto.js): a waiting limit order, a trade row, the trade a limit became
      order: async (id) => { await loadPendingOrders(); const o = this.pendingLimitOrders.get(Number(id)); return o ? { id: o.id, symbol: o.symbol, mode: o.mode, limitPrice: o.limitPrice } : null; },
      trade: async (id) => (await db.query('SELECT id, symbol, direction, mode, status, hit_tp1, entry_price, exit_price, pnl_usd, realized_pnl, close_reason, created_at, closed_at FROM trades WHERE id = $1', [Number(id)])).rows[0] || null,
      tradeForOrder: async (id) => (await db.query("SELECT id FROM trades WHERE onchain_context->>'limitOrderId' = $1 ORDER BY id DESC LIMIT 1", [String(id)])).rows[0] || null,
    };

    this.bot.command('mclose', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      try {
        const symbol = (ctx.message.text.trim().split(/\s+/)[1] || '').toUpperCase();
        const trades = (await db.getOpenTrades()).filter(t => !symbol || t.symbol === symbol);
        if (!trades.length) return ctx.replyWithHTML(symbol ? `⚠️ No open position in ${escapeHtml(symbol)}.` : '📭 No open positions.');
        if (trades.length === 1) return sendCloseConfirm(ctx, trades[0]);
        const rows = grid(trades.slice(0, 20).map(t =>
          Markup.button.callback(`${t.direction === 'long' ? '🟢' : '🔴'} ${t.symbol} · ${strategyTag(t) || `${t.source}${t.onchain_context?.manual ? ' 🔧' : ''}`}`, `mt_close_${t.id}`)), 2);
        await ctx.replyWithHTML('🔧 <b>Which position do you want to close?</b>', Markup.inlineKeyboard(rows));
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });

    // === /check SYMBOL — run the pump-exhaustion analysis + channel entry rules on any coin on demand ===

    const runExhaustionCheck = async (symbol, uid) => {
      const te = mtExec();
      const scanner = this.onchainScanner;
      const exIds = exchangesFor(symbol);
      if (!exIds.length) return { text: `⚠️ ${escapeHtml(symbol)}/USDT perpetual not found on ${Object.keys(te.exchanges).join(', ')}.` };
      const exId = exIds[0];
      const ex = te.exchanges[exId];
      const pair = pairOf(symbol);
      const ticker = await ex.fetchTicker(pair);
      const run7d = await measureRun7d(ex, symbol).catch(() => null);
      const run = runLabel(run7d);

      // Same per-symbol scoring the scanner runs (OI 1h/4h, funding, momentum, volume)
      const token = await scanner.analyzeSymbol(ex, exId, pair, ticker);
      if (!token) {
        return {
          text: `🔍 <b>CHECK — ${escapeHtml(symbol)}</b> · ${exId.toUpperCase()}\n\n💰 $${fmtP(ticker.last)} (${fmtPct(ticker.percentage || 0)} 24h)\n\n` +
            `❌ <b>No pump activity</b> — no notable OI, funding, volume or price move. Not an exhaustion setup.`,
          symbol,
        };
      }
      token.lsData = await scanner.fetchLongShortRatio(pair).catch(() => null);

      // Same setup builder as the live scan, with exhaustion detection forced on
      const opts = {
        volatilityFilter: te.volatilityFilter, max4hRange: te.max4hRange, minTopLS: te.minTopLS, exhaustionFilter: true,
        minOiLong: te.minOiLong, minExhScore: te.minExhScore, minExhRsi: te.minExhRsi, maxNearHigh: te.maxNearHigh,
        minLongRsi: te.minLongRsi, maxLongRsi: te.maxLongRsi, maxLongNearHigh: te.maxLongNearHigh,
        maxLongPriceChange: te.maxLongPriceChange, crowdedFlip: te.crowdedFlip,
      };
      const setup = await scanner.buildTradeSetup(token, te.exchanges, 'ONCHAIN_SETUP', opts);
      const snap = scanner.liquidationScanner?.generateSetupSnapshot(token, opts) || {};
      const ctx = setup?.onchainContext || {};
      // Judge exhaustion on the criteria themselves; the scanner's own entry filters (volatility, etc.) are reported separately
      const crowdedFlip = !snap.exhaustion && (token.oiChange4h ?? 0) > 60 && (token.fundingRate ?? 0) > 0 && opts.crowdedFlip !== false;
      const isExhaustion = !!(snap.exhaustion || crowdedFlip);
      const scannerWouldSignal = !!(setup && setup.direction === 'short' && (ctx.exhaustion || ctx.crowdedFlip));

      const minExh = opts.minExhScore ?? 5;
      const maxNear = opts.maxNearHigh ?? 10;
      const oi4h = token.oiChange4h;
      const oi1h = token.oiChange1h;
      const nearHigh = snap.nearHighPct ?? (ticker.high ? ((ticker.high - ticker.last) / ticker.high) * 100 : null);
      const mark = (ok) => (ok ? '✅' : '❌');
      const fmtSigned = (v, d = 1) => (v == null ? 'N/A' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(d)}%`);

      let text = `🔍 <b>EXHAUSTION CHECK — ${escapeHtml(symbol)}</b> · ${exId.toUpperCase()}\n\n`;
      text += `💰 Price: <b>$${fmtP(ticker.last)}</b> · 📈 24h: <b>${fmtSigned(token.priceChange)}</b>\n`;
      text += `📊 OI 4H: <b>${fmtSigned(oi4h, 0)}</b> · OI 1H: <b>${fmtSigned(oi1h, 0)}</b>\n`;
      text += `💵 Funding: <b>${token.fundingRate != null ? fmtSigned(token.fundingRate * 100, 3) : 'N/A'}</b> (${token.fundingBias || 'neutral'}) · 📉 RSI 5m: <b>${token.rsi5m != null ? token.rsi5m.toFixed(0) : 'N/A'}</b>\n`;
      if (token.volRatio != null) text += `📊 Volume: <b>${token.volRatio.toFixed(1)}x</b> daily avg\n`;
      if (token.lsData?.topTraderAcctRatio != null) text += `🐋 Top traders L/S: <b>${token.lsData.topTraderAcctRatio.toFixed(2)}</b> · retail <b>${(token.lsData.globalRatio ?? 0).toFixed(2)}</b>\n`;
      if (run7d != null) text += `📅 7D change: <b>${fmtSigned(run7d, 0)}</b>\n`;

      text += `\n<b>Exhaustion criteria</b>\n`;
      text += `${mark((snap.exhaustionScore ?? 0) >= minExh)} Exhaustion score <b>${snap.exhaustionScore ?? 0}</b> (need ${minExh}+: pump, near top, OI, funding, RSI)\n`;
      text += `${mark((oi4h ?? 0) >= 25)} OI 4H ${fmtSigned(oi4h, 0)} (need +25%+ crowded)\n`;
      text += `${mark(nearHigh != null && nearHigh < maxNear)} ${nearHigh != null ? nearHigh.toFixed(1) : '?'}% below 24H high (need &lt; ${maxNear}%)\n`;
      if (crowdedFlip) text += `✅ OI crowded flip (OI &gt; 60% + positive funding)\n`;

      const result = { symbol, text: '', isExhaustion };
      if (!isExhaustion) {
        const reasons = [];
        if (nearHigh != null && nearHigh >= maxNear) {
          let topInfo = '';
          try {
            const t = await measureTop(ex, symbol);
            if (t) topInfo = ` (topped at $${fmtP(t.high24)}, ${Math.round(t.topAgeMin)}m ago)`;
          } catch (e) { /* top info is optional */ }
          reasons.push(`Price is already ${nearHigh.toFixed(1)}% below the 24H high${topInfo} — the top has passed, a short here is late`);
        }
        if ((oi4h ?? 0) < 25) reasons.push(`OI 4H only ${fmtSigned(oi4h, 0)} — longs aren't crowded enough to unwind`);
        if ((snap.exhaustionScore ?? 0) < minExh) reasons.push(`Exhaustion score ${snap.exhaustionScore ?? 0} is below ${minExh}`);
        if (!reasons.length) reasons.push('The exhaustion gates are not all met');
        const scannerNote = token._rejectReason ? `\nℹ️ <i>Scanner filter: ${escapeHtml(token._rejectReason)}</i>` : '';
        result.text = text + `\n❌ <b>NOT A PUMP-EXHAUSTION SHORT</b>\n${reasons.map(r => `  → ${r}`).join('\n')}${scannerNote}\n` +
          `<i>This is not a long signal either — /check only evaluates the exhaustion short.</i>\n\n<i>${new Date().toUTCString()}</i>`;
        return result;
      }

      // Channel entry rules: OI still building / top age / CISD
      let top = null;
      try { top = await measureTop(ex, symbol); } catch (e) { logger.debug(`check ${symbol}: top failed: ${e.message}`); }
      const check = { oi1h, topAgeMin: top?.topAgeMin ?? null, cisdScore: token.cisdScore || 0 };
      const verdict = entryVerdict(check);
      const topAge = check.topAgeMin != null ? Math.round(check.topAgeMin) : null;
      const verdictText = {
        oi_building: `⛔ <b>DON'T SHORT YET — OI STILL BUILDING</b>\n  → OI ${fmtSigned(oi1h, 0)} in the last hour (over ${PUMP_RULES.maxOi1h}%). All 5 past signals like this squeezed past an 8% SL.`,
        top_fresh: `⏳ <b>WAIT — TOP ${topAge == null ? 'UNKNOWN' : `ONLY ${topAge}m OLD`}</b>\n  → Short after ${PUMP_RULES.minTopAgeMin}m+ with no new high. Tap 🔄 Re-check later.`,
        enter: `✅ <b>ENTER — TOP HOLDING + 1H REVERSAL</b>\n  → No new high for ${topAge}m · CISD ${check.cisdScore}/4 (${(token.cisdFlags || []).join(' + ') || 'none'})`,
        no_cisd: `🟡 <b>CAUTION — TOP HOLDING, NO 1H REVERSAL YET</b>\n  → No new high for ${topAge}m, but CISD 0. Wait for a red 1H candle / lower high.`,
      }[verdict];

      text += `✅ <b>Pump exhaustion detected</b>\n`;
      if (!scannerWouldSignal) {
        const why = token._rejectReason ? escapeHtml(token._rejectReason) : setup ? `it scores it as a ${setup.direction.toUpperCase()}` : 'its entry filters';
        text += `ℹ️ <i>The bot's scanner would not auto-signal this (${why}) — manual call.</i>\n`;
      }
      text += `\n🔝 24H High $${top ? fmtP(top.high24) : '?'} · ${topAge != null ? `${topAge}m ago` : 'age unknown'}${topAge != null && topAge >= PUMP_RULES.minTopAgeMin ? ' ✅' : ' ⏳'}\n`;
      text += `🔄 CISD 1H: <b>${check.cisdScore}/4</b> (${(token.cisdFlags || []).join(' + ') || 'none'})\n`;
      text += `\n${verdictText}\n`;
      if (run) text += `${run.line}\n`;

      const L = channelLevels(ticker.last);
      text += `\n<b>Plan (short from $${fmtP(ticker.last)}):</b>\n`;
      text += L.tps.map((tp, i) => `🎯 TP${i + 1}: $${fmtP(tp)} (−${PUMP_RULES.tpPcts[i]}%)`).join('\n');
      text += `\n🛑 SL: $${fmtP(L.stopLoss)} (+${PUMP_RULES.slPct}%) · Exit: TPs only\n`;

      // Sizing from the user's saved manual-trade settings
      const prefs = (await db.getManualPrefs(uid).catch(() => null)) || {};
      const margin = prefs.margin || te.maxPositionSize || 12;
      const lev = prefs.leverage || te.defaultLeverage || 3;
      const pos = margin * lev;
      const loss = pos * PUMP_RULES.slPct / 100;
      const liqPct = 90 / lev;
      text += `\n<b>Your size</b> ($${margin} × ${lev}x = $${pos.toFixed(0)}): `;
      if (PUMP_RULES.slPct >= liqPct) {
        // Keep the same worst case as a liquidation (the whole margin) but with room for the full SL
        const safeMargin = Math.round((margin / (PUMP_RULES.maxLeverage * PUMP_RULES.slPct / 100)) * 100) / 100;
        text += `⛔ at ${lev}x you'd be liquidated (~${liqPct.toFixed(1)}%) before the ${PUMP_RULES.slPct}% SL — a squeeze costs the whole $${margin}.\n` +
          `   Same $${margin} max loss at ${PUMP_RULES.maxLeverage}x: <b>$${safeMargin} margin</b> ($${(safeMargin * PUMP_RULES.maxLeverage).toFixed(0)} position) → SL loses $${(safeMargin * PUMP_RULES.maxLeverage * PUMP_RULES.slPct / 100).toFixed(2)} but survives squeezes.\n`;
        result.lev = PUMP_RULES.maxLeverage;
        result.margin = safeMargin;
      } else {
        text += `SL loses <b>-$${loss.toFixed(2)}</b> · TP1 makes <b>+$${(pos * PUMP_RULES.tpPcts[0] / 100).toFixed(2)}</b>\n`;
      }
      if (run?.type === 'fresh') {
        const lev2 = result.lev || lev;
        const half = Math.round(((result.margin || margin) / 2) * 100) / 100;
        text += `🟠 Fresh breakout → <b>half size: $${half} margin</b> × ${lev2}x · SL loses $${(half * lev2 * PUMP_RULES.slPct / 100).toFixed(2)}\n`;
        result.lev = lev2;
        result.margin = half;
      }
      result.text = text + `\n<i>${new Date().toUTCString()}</i>`;
      result.verdict = verdict;
      return result;
    };

    const sendCheck = async (ctx, symbol) => {
      const working = await ctx.replyWithHTML(`🔍 Checking <b>${escapeHtml(symbol)}</b>…`);
      try {
        const r = await runExhaustionCheck(symbol, ctx.from.id);
        const rows = [[Markup.button.callback('🔄 Re-check', `chk_re_${symbol}`), Markup.button.callback('🐋 Whales · retail', `fl_re_${symbol}`)]];
        if (r.isExhaustion) {
          rows.unshift([Markup.button.callback(r.verdict === 'oi_building' ? '⚠️ Open short panel anyway' : '🔧 Open short panel (plan levels)',
            `chk_tr_${symbol}${r.lev ? `_${r.lev}_${r.margin}` : ''}`)]);
        }
        await ctx.telegram.editMessageText(working.chat.id, working.message_id, undefined, r.text, {
          parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(rows).reply_markup,
        });
      } catch (e) {
        logger.error(`/check ${symbol}: ${e.message}`);
        await ctx.telegram.editMessageText(working.chat.id, working.message_id, undefined, `⚠️ Check failed for ${escapeHtml(symbol)}: ${escapeHtml(e.message)}`).catch(() => {});
      }
    };

    this.bot.command('check', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      const symbol = (ctx.message.text.trim().split(/\s+/)[1] || '').toUpperCase().replace(/USDT$/, '');
      if (!symbol) return ctx.replyWithHTML('Usage: <code>/check SYMBOL</code> — runs the pump-exhaustion analysis and entry rules on any coin.\nExample: <code>/check OGN</code>');
      if (!/^[A-Z0-9]{1,20}$/.test(symbol)) return ctx.replyWithHTML('⚠️ Invalid symbol.');
      await sendCheck(ctx, symbol);
    });

    // === /flow SYMBOL — whale positions, retail long/short, OI / taker / funding and where price sits (info only) ===
    // With an open trade on the coin it adds "since your entry" (whales, retail, OI) and the squeeze-building warning.
    const sendFlow = async (ctx, symbol, tradeId) => {
      const working = await ctx.replyWithHTML(`🐋 Checking ${escapeHtml(symbol)}…`);
      try {
        const open = tradeId ? await getOpenTradeById(tradeId) : (await db.getOpenTrades().catch(() => [])).find(x => x.symbol === symbol && x.mode === 'live');
        const t = open && open.symbol === symbol ? open : null;
        const d = await getFlow(symbol, { exchange: t?.exchange, since: t ? new Date(t.created_at).getTime() : undefined });
        const rows = [[Markup.button.callback('🔄 Refresh', t ? `mt_fl_${t.id}` : `fl_re_${symbol}`)]];
        if (t) rows.push([Markup.button.callback('🔎 Back to position', `mt_pd_${t.id}`)]);
        else rows[0].push(Markup.button.callback('🔍 Exhaustion check', `chk_re_${symbol}`));
        await ctx.telegram.editMessageText(working.chat.id, working.message_id, undefined, formatFlow(d, t), {
          parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(rows).reply_markup,
        });
      } catch (e) {
        logger.error(`/flow ${symbol}: ${e.message}`);
        await ctx.telegram.editMessageText(working.chat.id, working.message_id, undefined, `⚠️ Flow check failed for ${escapeHtml(symbol)}: ${escapeHtml(e.message)}`).catch(() => {});
      }
    };

    for (const name of ['flow', 'whales']) {
      this.bot.command(name, async (ctx) => {
        if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
        const symbol = (ctx.message.text.trim().split(/\s+/)[1] || '').toUpperCase().replace(/USDT$/, '');
        if (!symbol) return ctx.replyWithHTML('Usage: <code>/flow SYMBOL</code> — whale positions, retail long/short, OI, funding and where the price sits.\nExample: <code>/flow BEAMX</code>\nOn a coin you hold, it also shows what changed since your entry.');
        if (!/^[A-Z0-9]{1,20}$/.test(symbol)) return ctx.replyWithHTML('⚠️ Invalid symbol.');
        await sendFlow(ctx, symbol);
      });
    }

    this.bot.action(/^fl_re_([A-Z0-9]{1,20})$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Checking…');
      await sendFlow(ctx, ctx.match[1]);
    });

    this.bot.action(/^mt_fl_(\d+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Checking…');
      const t = await getOpenTradeById(Number(ctx.match[1])).catch(() => null);
      if (!t) return ctx.replyWithHTML('⚠️ That position is already closed.');
      await sendFlow(ctx, t.symbol, t.id);
    });

    this.bot.action(/^chk_re_([A-Z0-9]{1,20})$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx, 'Re-checking…');
      await sendCheck(ctx, ctx.match[1]);
    });

    // Opens the manual panel as a short with the plan's SL/TP (and safer leverage when needed)
    this.bot.action(/^chk_tr_([A-Z0-9]{1,20})(?:_(\d+)_(\d+(?:\.\d+)?))?$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      await ack(ctx);
      const [, symbol, lev, margin] = ctx.match;
      try {
        await openPanel(ctx, symbol, {
          direction: 'short',
          slPct: PUMP_RULES.slPct,
          tpPcts: PLAN_TP_PCTS,
          exitStyle: 'tponly',
          leverage: lev ? Number(lev) : undefined,
          margin: margin ? Number(margin) : undefined,
          transient: true,
          notice: lev ? `Size pre-filled from /check: $${margin} × ${lev}x (the ${PUMP_RULES.slPct}% SL fits before liquidation; half size for fresh breakouts). Not saved as your default.` : null,
        });
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {}); }
    });

    // === /autopump — auto-trade pump signals when they reach ✅ ENTER ===
    const AP_MAX_OPEN = [1, 2, 3, 5];
    const AP_DAILY_STOP = [30, 60, 100, 200, 300, 400, 500, 750, 0]; // bigger ones for $1,250 trades (1 full SL ≈ $101)
    const AP_SPOT_SHARE = [10, 12, 13, 15, 20, 0];
    const money = (v) => `$${Number(v).toFixed(2)}`;
    const daysLabel = (list) => (list.length ? list.map(d => DAY_NAMES[d - 1]).join(', ') : 'none');

    const autoPumpPanel = async (uid) => {
      const ap = this.pumpAutoTrader;
      if (!ap) return { text: '⚠️ Pump auto-trader is not ready yet.' };
      await ap.load().catch(() => {});   // show what's stored, not this process's memory
      const c = ap.config;
      const owner = c.ownerId || uid;
      const full = await ap.sizing(PUMP_RULES.extendedRunPct, owner);
      const fresh = await ap.sizing(0, owner);
      const s = await ap.stats().catch(() => null);
      const btc7d = c.btcPausePct > 0 ? await ap.measureBtc(168).catch(() => null) : null;
      const ws = ap.switchLab ? await ap.switchLab.stats().catch(() => null) : null;
      const slLoss = (sz) => money(sz.position * PUMP_RULES.slPct / 100);
      const live = c.mode === 'live';

      const lines = [
        `🤖 <b>PUMP AUTO-TRADE</b>`,
        `Status: <b>${c.enabled ? '✅ ON' : '⛔ OFF'}</b> · ${live ? '💰 <b>LIVE</b>' : '📝 PAPER'}`,
        `<i>Opens the short automatically when a pump signal says ✅ ENTER — at the signal or from the follow-up watcher.</i>`,
        '',
        `<b>Size</b> (${full.ownMargin && full.ownLev ? 'auto-trade\'s own' : full.ownMargin || full.ownLev ? `margin ${full.ownMargin ? 'own' : 'from /trade'} · leverage ${full.ownLev ? 'own' : 'from /trade'}` : 'from your /trade panel'}):`,
        `💵 ${money(full.margin)} × ${full.leverage}x = ${money(full.position)} · SL loses <b>-${slLoss(full)}</b>`,
        c.halfOnFresh
          ? `🟠 Fresh breakouts: half → ${money(fresh.margin)} × ${fresh.leverage}x · SL loses -${slLoss(fresh)}`
          : `🟠 Fresh breakouts: full size (half-size is off)`,
      ];
      if (full.levCapped) lines.push(`⚠️ Leverage ${full.panelLev}x is capped at ${full.leverage}x so the ${PUMP_RULES.slPct}% SL comes before liquidation`);
      lines.push(full.marginSaver
        ? `🏦 Margin saver ON: exchange runs ${full.exchangeLev}x → locks only ${money(full.locked)} (${money(fresh.locked)} on fresh) · liq ≈ ${liquidationPct(full.exchangeLev).toFixed(1)}%`
        : `🏦 Margin saver OFF: exchange locks ${money(full.locked)} at ${full.exchangeLev}x (turn it on in the /trade panel)`);
      lines.push(
        `📐 SL +${PUMP_RULES.slPct}% · TP ${ap.tpPcts().map(p => '−' + p + '%').join(' / ')} · Exit: TPs only · signal's exchange`,
        '',
        `<b>Guards</b>: max <b>${c.maxOpen}</b> open auto trades · ${c.dailyLossUsd > 0 ? `stop for the day after <b>-$${c.dailyLossUsd}</b>` : 'no daily stop'}`,
        c.maxSpotSharePct > 0
          ? `🧪 Spot-share rule: skip pumps where spot volume is over <b>${c.maxSpotSharePct}%</b> of futures volume (spot-led pumps kept running)`
          : `🧪 Spot-share rule: <b>off</b> — spot-led pumps are traded too`,
        c.btcPausePct > 0
          ? `₿ BTC pause: no new trades while BTC's 7-day change is below <b>−${c.btcPausePct}%</b> · now ${btc7d == null ? 'unknown' : `${btc7d >= 0 ? '+' : ''}${btc7d.toFixed(1)}%${btc7d < -c.btcPausePct ? ' → <b>⏸ PAUSED</b>' : ' → trading'}`}`
          : `₿ BTC pause: <b>off</b> — trades in any BTC trend`,
        `🚫 Coins with no spot market (Binance/Bybit): <b>not shorted here</b> — the 🔀 switch below handles them`,
        (() => {
          const at = Number(c.crowdSkipAt) || 0, pre = ap.crowdPreset();
          return at > 0
            ? `🐋 Crowd skip: <b>${ap.crowdLabel()}</b> — skipped when Binance whales <b>and</b> retail are both that long` +
              (pre?.n ? ` <i>(Oct: ${pre.n} skipped, ${pre.lost} lost, saves $${pre.saved.toFixed(2)} · one month)</i>` : '')
            : `🐋 Crowd skip: <b>off</b> — every short traded; the trade DM shows ⚠️ when whales and retail are both ≥ ${CROWD_WARN_AT}`;
        })(),
        `🚫 Skip rules: 🐋 squeeze 🔥 <b>${c.skipSqueezeExhaust === true ? 'ON' : 'off'}</b> · 🔀 <b>${c.skipSqueezeSwitch === true ? 'ON' : 'off'}</b> · ⚪ WEAK + funding <b>${c.skipWeakFunding === true ? 'ON' : 'off'}</b>`,
        ap.aMult() > 1
          ? `⭐ A-setups: <b>size ×${ap.aMult()}</b> — exhaust short with funding &lt; 0 + entry ≥ 1% below the signal price · switch short with Bybit retail ≥ 1.18 (⭐ in the DM)`
          : `⭐ A-setups: tagged ⭐ in the trade DM · bigger size <b>off</b>`,
        `📅 Days off (UTC): 🔥 pump shorts <b>${daysLabel(ap.skipDays('exhaust'))}</b> · 🔀 switch trades <b>${daysLabel(ap.skipDays('switch'))}</b>`,
        c.weakSweep
          ? `🎯 WEAK sweep entry: <b>ON</b> — ⚪ WEAK pump shorts (pump under ${SWEEP.weakBelowPumpPct}%) don't short at ✅ ENTER: they wait up to ${SWEEP.waitMin / 60}h for a push above the top and a 5-min close back under it · no sweep = no trade${ap.sweeps.size ? ` · waiting now: ${[...ap.sweeps.values()].map(w => escapeHtml(w.symbol)).join(', ')}` : ''}`
          : `🎯 WEAK sweep entry: <b>off</b> — WEAK pump shorts short at ✅ ENTER like the others`,
        c.beAtPct > 0
          ? `🛡️ Tighter stop: <b>ON</b> — once a trade is <b>+${c.beAtPct}%</b> in profit before TP1, its stop moves from −${PUMP_RULES.slPct}% to <b>${beStopLabel(c)}</b> (nothing is closed; open trades too)`
          : `🛡️ Tighter stop: <b>off</b> — the stop stays at −${PUMP_RULES.slPct}% until TP1 (set: +${beTrigger(c)}% → ${beStopLabel(c)})`,
        `<i>Skips if you already hold the coin, the signal was already traded, or LIVE has no API keys.</i>`,
        `📣 Channel posts: 🔥 pump shorts <b>${c.channelExhaust !== false ? 'ON' : 'OFF'}</b> · 🔀🟢 switch longs <b>${c.channelLongs !== false ? 'ON' : 'OFF'}</b> · 🔀🔴 switch shorts <b>${c.channelShorts !== false ? 'ON' : 'OFF'}</b>` +
          (c.channelExhaust === false || c.channelLongs === false || c.channelShorts === false ? ' — off = not posted, still traded' : ''),
      );
      if (ap.switchLab) {
        const to = ap.switchShortTo();
        const sz = await ap.switchSizing(owner, 'short'), szL = await ap.switchSizing(owner, 'long');
        const sizes = `🔴 short ${money(sz.margin)} × ${sz.leverage}x = ${money(sz.position)} (SL −8%: <b>-${money(sz.position * 0.08)}</b>) · ` +
          `🟢 long ${money(szL.margin)} × ${szL.leverage}x = ${money(szL.position)} (SL −8%: <b>-${money(szL.position * 0.08)}</b>)`;
        lines.push('',
          `🔀 <b>NO-SPOT SWITCH</b> — no-spot pumps, decided at the signal by the 7-day run (closed 1h candles): ` +
            `<b>12–50% → LONG</b> · <b>50–${to}% → SHORT</b> · otherwise not traded and not posted. The channel posts the same side.`,
          c.switchLive === true
            ? `🔀 <b>Switch real trades: ON</b> — ${live ? '💰 <b>LIVE</b>' : '📝 paper'} (needs auto-trade ON) · ${sizes} · uses max open + daily stop`
            : `🔀 Switch real trades: <b>off</b> (sizes when on: ${sizes})`,
          `🔀 Real sides: 🟢 longs <b>${c.switchLiveLong !== false ? 'ON' : 'OFF — paper lab only'}</b> · 🔴 shorts <b>${c.switchLiveShort !== false ? 'ON' : 'OFF — paper lab only'}</b>` +
            (c.switchLive !== true ? ' <i>(apply once switch real trades are ON)</i>' : ''),
          c.switchTest !== false
            ? `🔀 Switch paper lab: ON${ws ? ` — ${ws.closed} closed · ${ws.wins} won · <b>${ws.pnl >= 0 ? '+' : '-'}${money(Math.abs(ws.pnl))}</b> (long ${ws.long.n} ${ws.long.pnl >= 0 ? '+' : '-'}${money(Math.abs(ws.long.pnl))} · short ${ws.short.n} ${ws.short.pnl >= 0 ? '+' : '-'}${money(Math.abs(ws.short.pnl))}) · ${ws.open} open` : ''}`
            : `🔀 Switch paper lab: <b>off</b>`,
          `🎯 Switch long TP1: <b>+${ap.runnerTpPcts()[0]}%</b> · switch shorts use the short's TP1 (−${ap.tpPcts()[0]}%)`);
      }
      if (s) {
        lines.push('', `📊 Today: ${s.todayCount} closed · <b>${s.todayPnl >= 0 ? '+' : '-'}${money(Math.abs(s.todayPnl))}</b> · open now: ${s.open.length}`,
          `📊 All time: ${s.allCount} closed · ${s.allWins} won · <b>${s.allPnl >= 0 ? '+' : '-'}${money(Math.abs(s.allPnl))}</b>`);
      }
      lines.push('', `<i>Alerts for every auto trade or skip come to ${c.ownerId ? 'the owner\'s' : 'your'} DM with this bot.</i>`);

      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback(c.enabled ? '⛔ Turn OFF' : '✅ Turn ON', c.enabled ? 'ap_off' : 'ap_on')],
        [Markup.button.callback(`📝 Paper${!live ? ' ✓' : ''}`, 'ap_mode_paper'), Markup.button.callback(`💰 Live${live ? ' ✓' : ''}`, 'ap_mode_live')],
        [Markup.button.callback(`📊 Max open: ${c.maxOpen}`, 'ap_maxopen'),
         Markup.button.callback(`🛑 Daily stop: ${c.dailyLossUsd > 0 ? '$' + c.dailyLossUsd : 'off'}`, 'ap_daily')],
        [Markup.button.callback(`🟠 Half size on fresh: ${c.halfOnFresh ? 'ON' : 'OFF'}`, 'ap_half'),
         Markup.button.callback(`🧪 Max spot share: ${c.maxSpotSharePct > 0 ? c.maxSpotSharePct + '%' : 'off'}`, 'ap_spot')],
        [Markup.button.callback(`🎯 Short TP1: −${ap.tpPcts()[0]}%`, 'ap_tp1'),
         Markup.button.callback(`₿ BTC pause: ${c.btcPausePct > 0 ? '< −' + c.btcPausePct + '%' : 'off'}`, 'ap_btc')],
        [Markup.button.callback(`🛡️ Tighter stop: ${c.beAtPct > 0 ? `✅ +${c.beAtPct}% → ${beStopLabel(c)}` : '⛔ OFF'} ⚙️`, 'ap_be')],
        [Markup.button.callback(`🐋 Crowd skip: ${Number(c.crowdSkipAt) > 0 ? `✅ ${ap.crowdLabel()}` : '⛔ OFF'} ⚙️`, 'ap_crowd')],
        [Markup.button.callback(`🚫 Skip rules: ${(() => { const n = [c.skipSqueezeExhaust, c.skipSqueezeSwitch, c.skipWeakFunding].filter(v => v === true).length; return n ? `✅ ${n} on` : '⛔ OFF'; })()} ⚙️`, 'ap_skips')],
        [Markup.button.callback(`⭐ A-setup size: ${ap.aMult() > 1 ? `✅ ×${ap.aMult()}` : '⛔ OFF'} ⚙️`, 'ap_asize')],
        [Markup.button.callback(`🎯 WEAK: wait for sweep: ${c.weakSweep ? '✅ ON' : '⛔ OFF'}`, 'ap_sweep')],
        [Markup.button.callback(`📅 Trading days: ${ap.skipDays('exhaust').length || ap.skipDays('switch').length ? `🔥 ${daysLabel(ap.skipDays('exhaust'))} · 🔀 ${daysLabel(ap.skipDays('switch'))} off` : 'all on'} ⚙️`, 'ap_days')],
        [Markup.button.callback(`📣 🔥 Pump short posts: ${c.channelExhaust !== false ? '✅' : '⛔'}`, 'ap_ch_exhaust')],
        [Markup.button.callback(`📣 🔀🟢 Switch long posts: ${c.channelLongs !== false ? '✅' : '⛔'}`, 'ap_ch_long'),
         Markup.button.callback(`📣 🔀🔴 Switch short posts: ${c.channelShorts !== false ? '✅' : '⛔'}`, 'ap_ch_short')],
        ...(ap.switchLab ? [
          [Markup.button.callback(`🔀 Switch real trades: ${c.switchLive === true ? `✅ ON${live ? ' (LIVE)' : ''}` : '⛔ OFF'}`, 'ap_switch_live')],
          [Markup.button.callback(`🟢 Real switch longs: ${c.switchLiveLong !== false ? '✅' : '⛔'}`, 'ap_swside_long'),
           Markup.button.callback(`🔴 Real switch shorts: ${c.switchLiveShort !== false ? '✅' : '⛔'}`, 'ap_swside_short')],
          [Markup.button.callback(`🔀 Switch lab: ${c.switchTest !== false ? '✅ ON' : '⛔ OFF'}`, 'ap_switch'),
           Markup.button.callback(`🔀 Switch log & size${ws ? ` (${ws.closed + ws.open})` : ''}`, 'ap_switch_log')],
          [Markup.button.callback(`🎯 Switch long TP1: +${ap.runnerTpPcts()[0]}%`, 'ap_rtp1'),
           Markup.button.callback(`💵 Switch size ⚙️`, 'ap_swsize')]] : []),
        ...(ap.nyCloseLab ? [[Markup.button.callback(`🗽 NY-close: ${c.nyCloseLab === false ? '⛔ OFF' : c.nyCloseLive === true ? `✅ real trades${live ? ' (LIVE)' : ' (paper mode)'}` : '📝 paper lab only'} ⚙️`, 'ap_nyc_log')]] : []),
        [Markup.button.callback(`📋 Open auto trades (${s ? s.open.length : 0})`, 'ap_open'), Markup.button.callback('🔄 Refresh', 'ap_refresh')],
        [Markup.button.callback(`💵 Auto size: ${money(full.margin)} × ${full.leverage}x ⚙️`, 'ap_size')],
        ...(ap.runner ? [[Markup.button.callback('📜 Old runner labs (retired)', 'ap_oldlabs')]] : []),
      ]);
      return { text: lines.join('\n'), keyboard };
    };

    const showAutoPump = async (ctx, edit = false) => {
      const { text, keyboard } = await autoPumpPanel(ctx.from.id);
      if (edit) {
        return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard?.reply_markup }).catch((e) => {
          if (!/not modified/i.test(e.message)) throw e;
        });
      }
      return ctx.replyWithHTML(text, keyboard);
    };
    const apConfirm = (ctx, title, body, yesData) => ctx.editMessageText(`⚠️ <b>${title}</b>\n\n${body}`, {
      parse_mode: 'HTML',
      reply_markup: Markup.inlineKeyboard([[Markup.button.callback('✅ Yes, confirm', yesData)], [Markup.button.callback('⬅️ Back', 'ap_refresh')]]).reply_markup,
    });
    const hasLiveKeys = () => Object.values(mtExec()?.exchanges || {}).some(ex => ex.apiKey && ex.secret);
    const apAction = (trigger, handler) => this.bot.action(trigger, async (ctx) => {
      if (!isAdminCtx(ctx)) return ack(ctx, 'Admin only');
      if (!this.pumpAutoTrader) return ack(ctx, 'Auto-trader not ready');
      try { await handler(ctx, this.pumpAutoTrader); } catch (e) {
        logger.error(`autopump panel: ${e.message}`);
        ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`).catch(() => {});
      }
    });

    this._showAutoPump = (ctx) => showAutoPump(ctx);
    this.bot.command('autopump', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      try { await showAutoPump(ctx); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });
    apAction('ap_refresh', async (ctx) => { await ack(ctx); await showAutoPump(ctx, true); });
    apAction('ap_on', async (ctx, ap) => {
      if (ap.config.mode === 'live') {
        await ack(ctx);
        return apConfirm(ctx, 'TURN ON LIVE AUTO-TRADING?',
          'The bot will open <b>real</b> shorts on its own whenever a pump signal says ✅ ENTER, using your /trade panel size.\n\n' +
          '👉 <b>Auto-trade is still OFF until you tap ✅ Yes, confirm below.</b>', 'ap_on_yes');
      }
      await ap.update({ enabled: true, ownerId: ctx.from.id });
      await ack(ctx, 'Auto-trade ON (paper)');
      await showAutoPump(ctx, true);
    });
    apAction('ap_on_yes', async (ctx, ap) => {
      await ap.update({ enabled: true, ownerId: ctx.from.id });
      await ack(ctx, 'Auto-trade ON — LIVE');
      await showAutoPump(ctx, true);
    });
    apAction('ap_off', async (ctx, ap) => {
      await ap.update({ enabled: false });
      await ack(ctx, 'Auto-trade OFF');
      await showAutoPump(ctx, true);
    });
    apAction('ap_mode_paper', async (ctx, ap) => {
      await ap.update({ mode: 'paper' });
      await ack(ctx, 'Paper');
      await showAutoPump(ctx, true);
    });
    apAction('ap_mode_live', async (ctx, ap) => {
      if (ap.config.mode === 'live') return ack(ctx, 'Already LIVE');
      if (!hasLiveKeys()) return ctx.answerCbQuery('No exchange API keys configured — live auto-trading is unavailable.', { show_alert: true }).catch(() => {});
      await ack(ctx);
      await apConfirm(ctx, 'SWITCH AUTO-TRADE TO LIVE?',
        `Auto trades will use <b>real funds</b>${ap.config.enabled ? ' starting with the next ✅ ENTER' : ' once auto-trade is ON'}. ` +
        `Exchanges without API keys are skipped (never silently traded on paper).`, 'ap_live_yes');
    });
    apAction('ap_live_yes', async (ctx, ap) => {
      await ap.update({ mode: 'live' });
      await ack(ctx, 'LIVE');
      await showAutoPump(ctx, true);
    });
    apAction('ap_maxopen', async (ctx, ap) => {
      const next = AP_MAX_OPEN[(AP_MAX_OPEN.indexOf(ap.config.maxOpen) + 1) % AP_MAX_OPEN.length];
      await ap.update({ maxOpen: next });
      await ack(ctx, `Max open: ${next}`);
      await showAutoPump(ctx, true);
    });
    apAction('ap_daily', async (ctx, ap) => {
      const next = AP_DAILY_STOP[(AP_DAILY_STOP.indexOf(ap.config.dailyLossUsd) + 1) % AP_DAILY_STOP.length];
      await ap.update({ dailyLossUsd: next });
      await ack(ctx, next ? `Daily stop: -$${next}` : 'Daily stop off');
      await showAutoPump(ctx, true);
    });
    apAction('ap_spot', async (ctx, ap) => {
      const next = AP_SPOT_SHARE[(AP_SPOT_SHARE.indexOf(ap.config.maxSpotSharePct) + 1) % AP_SPOT_SHARE.length];
      await ap.update({ maxSpotSharePct: next });
      await ack(ctx, next ? `Max spot share: ${next}%` : 'Spot-share rule off');
      await showAutoPump(ctx, true);
    });
    apAction('ap_btc', async (ctx, ap) => {
      const next = AUTO_BTC_PAUSE_PCTS[(AUTO_BTC_PAUSE_PCTS.indexOf(ap.config.btcPausePct) + 1) % AUTO_BTC_PAUSE_PCTS.length];
      await ap.update({ btcPausePct: next });
      await ack(ctx, next ? `Pause while BTC 7d < −${next}%` : 'BTC pause off');
      await showAutoPump(ctx, true);
    });
    // 🚫 Skip rules menu: each rule is off until it is tapped on, with what the replay and the real trades said about it
    const SKIP_TOGGLES = {
      sqx: ['skipSqueezeExhaust', '🐋 Squeeze skip on pump shorts'],
      sqs: ['skipSqueezeSwitch', '🐋 Squeeze skip on switch shorts'],
      wf: ['skipWeakFunding', '⚪ WEAK + funding skip'],
    };
    const showSkipsMenu = async (ctx, ap) => {
      const c = ap.config, word = (v) => (v === true ? 'ON' : 'OFF'), tick = (v) => (v === true ? '✅' : '⛔');
      const text = [
        `🚫 <b>Skip rules</b>`,
        `Tap a button to turn a rule on or off. A rule only stops new auto trades: open trades, the paper lab and channel posts carry on. You get a DM for every skip. No reading for a coin = not skipped.`,
        '',
        `🐋 <b>Squeeze risk</b>: whales long and retail short on Binance (whales ≥ ${SKIP_RULES.squeezeWhales}, retail ≤ ${SKIP_RULES.squeezeRetail})`,
        `🔥 Pump shorts: <b>${word(c.skipSqueezeExhaust)}</b> · 🔀 Switch shorts: <b>${word(c.skipSqueezeSwitch)}</b>`,
        `<i>Real auto trades with this reading: 🔥 3, none won, −$105.53 · 🔀 1, EVAA −$102.44.</i>`,
        `⚠️ <i>The 3-month replay disagrees: the shorts it skips made money (+$85.66 from 18 Aug to 18 Nov, +$185.86 from Dec to 17 Aug), so this rule is not proven.</i>`,
        '',
        `⚪ <b>WEAK + funding</b>: pump shorts under ${SWEEP.weakBelowPumpPct}% with funding above +${SKIP_RULES.weakFundingPct}% at the signal`,
        `Now: <b>${word(c.skipWeakFunding)}</b>`,
        `<i>Replay on the 19 Nov settings, $150 a trade: Jun–Oct +$136.22 (61 fewer trades) · Dec–May +$151.60 (57 fewer). Real auto trades since 10 Oct: 7 skipped, 3 won, −$57.37.</i>`,
      ].join('\n');
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback(`${tick(c.skipSqueezeExhaust)} 🐋 Pump shorts`, 'ap_skt_sqx'), Markup.button.callback(`${tick(c.skipSqueezeSwitch)} 🐋 Switch shorts`, 'ap_skt_sqs')],
        [Markup.button.callback(`${tick(c.skipWeakFunding)} ⚪ WEAK + funding`, 'ap_skt_wf')],
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    apAction('ap_skips', async (ctx, ap) => { await ack(ctx); await showSkipsMenu(ctx, ap); });
    apAction(/^ap_skt_(sqx|sqs|wf)$/, async (ctx, ap) => {
      const [key, label] = SKIP_TOGGLES[ctx.match[1]];
      await ap.update({ [key]: ap.config[key] !== true });
      await ack(ctx, `${label}: ${ap.config[key] === true ? 'ON' : 'OFF'}`);
      await showSkipsMenu(ctx, ap);
    });
    // 🐋 Crowd skip menu: presets (October numbers) + custom which-shorts and level
    const showCrowdMenu = async (ctx, ap) => {
      const c = ap.config, at = Number(c.crowdSkipAt) || 0, scope = c.crowdScope === 'switch' ? 'switch' : 'all';
      const cur = ap.crowdPreset();
      const text = [
        `🐋 <b>Crowd skip</b> — skip shorts when Binance 🐋 whales <b>and</b> 👥 retail are both heavily long`,
        `Now: <b>${at > 0 ? ap.crowdLabel() : 'OFF'}</b>${at > 0 && !cur ? ' (custom)' : ''}`,
        '',
        `<b>Presets</b> — October 2026, $150/trade held to the rules: shorts skipped · lost · P&L saved`,
        ...CROWD_PRESETS.map(p => p.n
          ? `${p.id === cur?.id ? '✅ ' : ''}${p.label}: ${p.n} skipped · ${p.lost} lost · <b>+$${p.saved.toFixed(2)}</b>
      <i>live trades it would have skipped (real result): ${p.live}</i>`
          : `${p.id === cur?.id ? '✅ ' : ''}${p.label}: every short traded, ⚠️ in the trade DM at ≥ ${CROWD_WARN_AT}`),
        '',
        `<i>One month of data (Binance keeps 30 days), mostly replay trades — all 3 live ones made money (BANK +$34.51).`,
        `Exhaust shorts: −$25 / −$13 / +$2 at 1.4 / 1.5 / 1.6. Switch shorts: −$20.85 on 4 trades at every level, but the`,
        `10-month Bybit-retail test calls crowded retail the best case for switch shorts. Every reading is logged — recheck in a few weeks.</i>`,
        `<i>No Binance data for a coin → never skipped. The channel post is not affected.</i>`,
      ].join('\n');
      const tick = (on) => (on ? '✅ ' : '');
      const keyboard = Markup.inlineKeyboard([
        ...CROWD_PRESETS.map(p => [Markup.button.callback(`${tick(p.id === cur?.id)}${p.label}`, `ap_crp_${p.id}`)]),
        [Markup.button.callback('— Custom: which shorts —', 'ap_crowd')],
        [Markup.button.callback(`${tick(scope === 'all')}🔥🔀 All shorts`, 'ap_crs_all'), Markup.button.callback(`${tick(scope === 'switch')}🔀 Switch shorts only`, 'ap_crs_switch')],
        [Markup.button.callback('— Custom: level (whales and retail both ≥) —', 'ap_crowd')],
        AUTO_CROWD_AT.map(v => Markup.button.callback(`${tick(v === at)}${v > 0 ? v : 'Off'}`, `ap_cra_${v}`)),
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    apAction('ap_crowd', async (ctx, ap) => { await ack(ctx); await showCrowdMenu(ctx, ap); });
    apAction(/^ap_crp_(\w+)$/, async (ctx, ap) => {
      const p = CROWD_PRESETS.find(x => x.id === ctx.match[1]);
      if (!p) return ack(ctx, 'Unknown preset');
      await ap.update({ crowdSkipAt: p.at, crowdScope: p.scope });
      await ack(ctx, p.at > 0 ? `Crowd skip: ${ap.crowdLabel()}` : 'Crowd skip off');
      await showCrowdMenu(ctx, ap);
    });
    apAction(/^ap_crs_(all|switch)$/, async (ctx, ap) => {
      const scope = ctx.match[1];
      if (!CROWD_SCOPES.includes(scope)) return ack(ctx, 'Unknown value');
      await ap.update({ crowdScope: scope });
      await ack(ctx, scope === 'switch' ? 'Applies to switch shorts only' : 'Applies to all shorts (pump + switch)');
      await showCrowdMenu(ctx, ap);
    });
    apAction(/^ap_cra_(\d+(?:\.\d+)?)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!AUTO_CROWD_AT.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ crowdSkipAt: v });
      await ack(ctx, v > 0 ? `Crowd skip: ${ap.crowdLabel()}` : 'Crowd skip off');
      await showCrowdMenu(ctx, ap);
    });
    // Paper runner lab: open longs with live price and P&L (🔄 refreshes), each one manageable like a live position
    const RUNNER_MIN_RUNS = [10, 20, 30, 50];
    const runnerWhy = { stop: 'stop −8%', entry: 'TP1 then entry', tp4: 'all TPs', time: '48h close', manual: 'closed by hand' };
    const runnerCard = (runner, r, price) => {
      const v = runner.view(r, price);
      const tpPcts = rowTpPcts(r);
      const tpRow = tpPcts.map((t, i) => `${i < r.hit ? '✅' : '⬜'}+${t}%`).join(' ');
      const next = r.hit < tpPcts.length ? v.entry * (1 + tpPcts[r.hit] / 100) : null;
      const stop = v.entry * (1 + Number(r.stop_pct) / 100);
      const away = (lvl) => (price ? ` (${(Math.abs(lvl - price) / price * 100).toFixed(1)}% away)` : '');
      const ageMin = Math.round((Date.now() - new Date(r.entry_at).getTime()) / 60000);
      return `🟢 <b>${escapeHtml(r.symbol)}</b> 🧪 paper long · ${escapeHtml(r.exchange)} · 7d +${Number(r.run7d || 0).toFixed(0)}%\n` +
        `  Entry $${fmtP(v.entry)}${price ? ` → Now <b>$${fmtP(price)}</b>` : ' · <i>price unavailable</i>'}\n` +
        `  ${v.pnl >= 0 ? '🟩' : '🟥'} P&L <b>${fmtUsd(v.pnl)}</b>${v.movePct != null ? ` (${fmtPct(v.movePct)})` : ''}` +
        `${v.realizedPct ? ` · banked ${fmtUsd(v.realizedPct / 100 * v.pos)}` : ''} · ${Math.round(v.rem * 100)}% still open\n` +
        `  🎯 ${next ? `Next $${fmtP(next)}${away(next)} · ` : ''}${tpRow}\n` +
        `  🛑 Stop $${fmtP(stop)}${away(stop)}${Number(r.stop_pct) >= 0 ? ' · at entry' : ` · risk ${fmtUsd(v.rem * Number(r.stop_pct) / 100 * v.pos)}`}\n` +
        `  💵 $${v.pos.toFixed(0)} paper · ⏱ ${ageMin < 60 ? `${ageMin}m` : `${Math.floor(ageMin / 60)}h ${ageMin % 60}m`} · closes at 48h\n`;
    };
    // kind 'enter' = the ✅ ENTER runner test (manageable), 'signal' = the at-signal lab (view only, so its score stays clean)
    const runnerLab = async (ap, kind = 'enter') => {
      const atSignal = kind === 'signal';
      const runner = atSignal ? ap.signalLab : ap.runner;
      const [open, closed, s] = await Promise.all([runner.recent(20, 'open'), runner.recent(10, 'closed'), runner.stats().catch(() => null)]);
      const prices = await Promise.all(open.map(r => runner.price(r)));
      const openPnl = open.reduce((a, r, i) => a + runner.view(r, prices[i]).pnl, 0);
      const minRun = ap.config.runnerMinRun7d ?? 20;
      let text = atSignal
        ? `⚡ <b>AT-SIGNAL RUNNER LAB</b> — test only, no real orders\n` +
          `<i>Same coins and plan as the runner test (no spot, ≥ +${minRun}% in 7 days), but bought at the live price the moment the signal goes out instead of waiting for ✅ ENTER. ` +
          `Backtest: better if bought within 1–2 min, gone by +5 min — this lab measures what a real at-signal buy gets.</i>\n`
        : `🧪 <b>PAPER RUNNER LONG LAB</b> — test only, no real orders\n` +
          `<i>No-spot coins already up ≥ +${minRun}% in 7 days, long at the pump signal's ✅ ENTER. Stop −8% → entry after TP1 · TP +${ap.runnerTpPcts().join('/')}% for new longs · max 48h.</i>\n`;
      if (s) text += `\n📊 ${s.closed} closed · ${s.wins} won · <b>${fmtUsd(s.pnl)}</b>${open.length ? ` · open now <b>${fmtUsd(openPnl)}</b>` : ''}\n`;
      if (atSignal) {
        const [h, d] = await Promise.all([runner.headToHead(ap.runner).catch(() => null), runner.entryDrift().catch(() => null)]);
        if (h?.n) text += `⚖️ Same ${h.n} signal${h.n === 1 ? '' : 's'}, both closed: at signal <b>${fmtUsd(h.mine)}</b> vs at ENTER <b>${fmtUsd(h.other)}</b>\n`;
        if (d) text += `⏱ Bought on average ${fmtPct(d.avg)} vs the signal price (${d.n} long${d.n === 1 ? '' : 's'})\n`;
      }
      text += `\n<b>Open (${open.length})</b>\n`;
      text += open.length ? open.map((r, i) => runnerCard(runner, r, prices[i])).join('\n') : '<i>None open.</i>\n';
      if (closed.length) {
        text += `\n<b>Last closed</b>\n` + closed.map(r => {
          const when = new Date(r.entry_at).toISOString().slice(5, 16).replace('T', ' ');
          return `${Number(r.pnl_usd) > 0 ? '✅' : '❌'} <b>${escapeHtml(r.symbol)}</b> ${when} · ${runnerWhy[r.close_reason] || escapeHtml(r.close_reason || '')}` +
            `${r.hit && r.close_reason !== 'tp4' ? ` (TP${r.hit})` : ''} · <b>${fmtUsd(Number(r.pnl_usd))}</b>`;
        }).join('\n') + '\n';
      }
      text += `\n<i>Updated ${utcClock()} UTC</i>`;
      if (atSignal) {
        return { text, keyboard: Markup.inlineKeyboard([[Markup.button.callback('🔄 Refresh', 'ap_rsig_log'), Markup.button.callback('⬅️ Back', 'ap_refresh')]]) };
      }
      const kb = grid(open.map((r, i) => Markup.button.callback(`🟢 ${r.symbol} ${fmtUsd(runner.view(r, prices[i]).pnl)} ›`, `ap_rl_${r.id}`)), 2);
      kb.push([Markup.button.callback('🔄 Refresh', 'ap_runner_log'), Markup.button.callback(`📈 Min 7d run: +${minRun}%`, 'ap_rl_minrun')]);
      kb.push([Markup.button.callback('⬅️ Back', 'ap_refresh')]);
      return { text, keyboard: Markup.inlineKeyboard(kb) };
    };
    const runnerDetail = async (ap, id, notice = '') => {
      const runner = ap.runner;
      const r = await runner.get(id);
      if (!r) return { text: '⚠️ Paper long not found.', keyboard: Markup.inlineKeyboard([[Markup.button.callback('⬅️ Lab', 'ap_runner_log')]]) };
      if (r.status !== 'open') {
        return {
          text: `${notice ? `${notice}\n\n` : ''}🧪 <b>${escapeHtml(r.symbol)}</b> paper long closed — ${runnerWhy[r.close_reason] || escapeHtml(r.close_reason || '')} · <b>${fmtUsd(Number(r.pnl_usd))}</b>`,
          keyboard: Markup.inlineKeyboard([[Markup.button.callback('⬅️ Lab', 'ap_runner_log')]]),
        };
      }
      const price = await runner.price(r);
      const v = runner.view(r, price);
      const text = `${notice ? `${notice}\n\n` : ''}🔎 <b>Paper long #${r.id}</b>\n\n${runnerCard(runner, r, price)}\n` +
        `<i>Paper only: closing here changes the test score, no exchange order. Updated ${utcClock()} UTC</i>`;
      const kb = [[Markup.button.callback('🔄 Refresh', `ap_rl_${r.id}`), Markup.button.callback('❌ Close all', `ap_rlx_close_${r.id}`)]];
      const row = [];
      if (v.rem > 0.05) row.push(Markup.button.callback('✂️ Close half', `ap_rlx_half_${r.id}`));
      if (Number(r.stop_pct) < 0 && v.movePct > 0.3) row.push(Markup.button.callback('🛡 Stop → entry', `ap_rlx_be_${r.id}`));
      if (row.length) kb.push(row);
      kb.push([Markup.button.callback('⬅️ Lab', 'ap_runner_log')]);
      return { text, keyboard: Markup.inlineKeyboard(kb) };
    };
    const showRunner = async (ctx, view) => ctx.editMessageText(view.text, { parse_mode: 'HTML', reply_markup: view.keyboard.reply_markup })
      .catch((e) => { if (!/not modified/i.test(e.message)) throw e; });

    apAction('ap_runner_log', async (ctx, ap) => {
      if (!ap.runner) return ack(ctx, 'Runner lab not ready');
      await ack(ctx, 'Updated');
      await showRunner(ctx, await runnerLab(ap));
    });
    apAction('ap_rsig_log', async (ctx, ap) => {
      if (!ap.signalLab || !ap.runner) return ack(ctx, 'At-signal lab not ready');
      await ack(ctx, 'Updated');
      await showRunner(ctx, await runnerLab(ap, 'signal'));
    });
    // Switch lab (paper, view only so the score stays clean): long / short / skip by the closed-candle 7-day run
    const switchWhy = { stop: 'stop −8%', entry: 'TP1 then entry', tp4: 'all TPs', time: '48h close' };
    const switchLabView = async (ap) => {
      const lab = ap.switchLab;
      const [open, closed, s] = await Promise.all([lab.recent(20, 'open'), lab.recent(12, 'closed'), lab.stats().catch(() => null)]);
      const prices = await Promise.all(open.map(r => lab.price(r)));
      const to = ap.config.switchShortTo === 80 ? 80 : 100;
      const side = (r) => r.side === 'short' ? '🔴 SHORT' : '🟢 LONG';
      const run = (r) => `7d ${Number(r.run7d) >= 0 ? '+' : ''}${Number(r.run7d).toFixed(0)}%`;
      let text = `🔀 <b>SWITCH LAB</b> — test only, no real orders\n` +
        `<i>No-spot coins at the moment the signal goes out. 7-day run on closed 1h candles: 12–50% → LONG, 50–${to}% → SHORT, otherwise skip. ` +
        `Stop −8% → entry after TP1 · TP 5/12/20/30% · max 48h. Replay with the live delay: +$488 / +$591 per period at $150, t ≈ 2.5 — still unproven live. ` +
        `💵 Switch size below = the size of the paper lab and the real switch trades.</i>\n`;
      if (s) {
        const openPnl = open.reduce((a, r, i) => a + lab.view(r, prices[i]).pnl, 0);
        text += `\n📊 ${s.closed} closed · ${s.wins} won · <b>${fmtUsd(s.pnl)}</b>${open.length ? ` · open now <b>${fmtUsd(openPnl)}</b>` : ''}\n` +
          `🟢 Longs ${s.long.n}: <b>${fmtUsd(s.long.pnl)}</b> · 🔴 Shorts ${s.short.n}: <b>${fmtUsd(s.short.pnl)}</b>\n`;
      }
      text += `\n<b>Open (${open.length})</b>\n`;
      text += open.length ? open.map((r, i) => {
        const v = lab.view(r, prices[i]);
        return `${side(r)} <b>${escapeHtml(r.symbol)}</b> · ${run(r)} · entry $${fmtP(v.entry)}${v.movePct != null ? ` · ${fmtPct(v.movePct)}` : ''} · <b>${fmtUsd(v.pnl)}</b>${r.hit ? ` · TP${r.hit}` : ''}`;
      }).join('\n') + '\n' : '<i>None open.</i>\n';
      if (closed.length) {
        text += `\n<b>Last closed</b>\n` + closed.map(r => {
          const when = new Date(r.entry_at).toISOString().slice(5, 16).replace('T', ' ');
          return `${Number(r.pnl_usd) > 0 ? '✅' : '❌'} ${side(r)} <b>${escapeHtml(r.symbol)}</b> ${when} · ${run(r)} · ${switchWhy[r.close_reason] || escapeHtml(r.close_reason || '')}` +
            `${r.hit && r.close_reason !== 'tp4' ? ` (TP${r.hit})` : ''} · <b>${fmtUsd(Number(r.pnl_usd))}</b>`;
        }).join('\n') + '\n';
      }
      text += `\n<i>Updated ${utcClock()} UTC</i>`;
      const sz = await ap.switchSizing(ap.config.ownerId, 'short'), szL = await ap.switchSizing(ap.config.ownerId, 'long');
      return { text, keyboard: Markup.inlineKeyboard([
        [Markup.button.callback('🔄 Refresh', 'ap_switch_log'), Markup.button.callback(`🔴 Short zone: 50–${to}%`, 'ap_switch_to')],
        [Markup.button.callback(`💵 🔴 $${sz.margin} × ${sz.leverage}x ⚙️`, 'ap_swsize'), Markup.button.callback(`💵 🟢 $${szL.margin} × ${szL.leverage}x ⚙️`, 'ap_swlsize')],
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]) };
    };
    // 🗽 NY-close lab (paper, engine/nyCloseLab.js): its log, last daily check and on/off
    const nyCloseView = async (ap) => {
      const lab = ap.nyCloseLab, c = ap.config, on = c.nyCloseLab !== false, real = on && c.nyCloseLive === true, live = c.mode === 'live';
      const [sz, rs] = await Promise.all([ap.nyCloseSizing(), ap.nyCloseStats().catch(() => null)]);
      const [open, closed, s, run] = await Promise.all([lab.recent(12, 'open'), lab.recent(12, 'closed'), lab.stats().catch(() => null), lab.lastRun().catch(() => null)]);
      const prices = await Promise.all(open.map(r => lab.price(r)));
      const why = (r) => r.close_reason === 'stop' && Number(r.stop_pct) > -8 ? 'tighter stop' : switchWhy[r.close_reason] || escapeHtml(r.close_reason || '');
      let text = `🗽 <b>NY-CLOSE LAB</b> — ${on ? '✅ ON' : '⛔ OFF'}\n` +
        `<i>Every day at 16:00 New York: coins with a 🔥 pump-short signal in the last 24h that touched a 15m order block in the New York session and are back under it → short. ` +
        `Stop 8% → 5% once +4.5% in profit → entry after TP1 · TP 7/12/20/30% · max 48h · paper lab $150, fees and funding counted.\n` +
        `Test, average a trade: Jun–Nov 2025 +1.37%, Dec–May +0.52%, Jun–Oct +1.46%. About 4 in 10 lose.</i>\n`;
      text += `\n💰 <b>Real trades: ${real ? `✅ ON${live ? ' (LIVE)' : ' (auto-trade is in paper mode)'}` : '⛔ OFF'}</b> · ${money(sz.margin)} × ${sz.leverage}x = <b>${money(sz.position)}</b> · a full stop loses ${money(sz.position * 0.08)}\n` +
        (real && !c.enabled ? `⚠️ Auto-trade is OFF, so nothing will be placed.\n` : '') +
        `<i>Needs auto-trade ON. Shares its max open (${c.maxOpen}) and daily stop (${c.dailyLossUsd > 0 ? '$' + c.dailyLossUsd : 'off'}). Runs every day: days off and the skip rules don't apply, as in the test.</i>\n` +
        (rs && (rs.closed || rs.open.length) ? `Real so far: ${rs.closed} closed · ${rs.wins} won · <b>${fmtUsd(rs.pnl)}</b> · ${rs.open.length} open${rs.open.length ? ` (${rs.open.map(r => escapeHtml(r.symbol)).join(', ')})` : ''}\n` : '');
      if (s) text += `\n📊 Paper. ${lab.summaryLine(s)}${s.closed ? `\nFunding in that: ${fmtUsd(s.funding)}` : ''}\n`;
      if (run) {
        const d = Array.isArray(run.detail) ? run.detail : [], n = {};
        for (const x of d) { const k = String(x.why).startsWith('failed') ? 'could not be read' : x.why; if (k !== 'opened') n[k] = (n[k] || 0) + 1; }
        text += `\n🔎 Last check ${escapeHtml(run.day)}: ${run.checked} coin${run.checked === 1 ? '' : 's'}, ${run.opened} shorted${Object.keys(n).length ? ` · ${Object.entries(n).map(([k, v]) => `${v} ${escapeHtml(k)}`).join(' · ')}` : ''}\n`;
      } else text += `\n🔎 No daily check yet.\n`;
      text += `\n<b>Open on paper (${s ? s.open : open.length})</b>\n`;
      text += open.length ? open.map((r, i) => {
        const v = lab.view(r, prices[i]);
        return `🔴 <b>${escapeHtml(r.symbol)}</b> · entry $${fmtP(v.entry)}${v.movePct != null ? ` · ${fmtPct(v.movePct)}` : ''} · <b>${fmtUsd(v.pnl)}</b>${r.hit ? ` · TP${r.hit}` : ''}`;
      }).join('\n') + '\n' : '<i>None open.</i>\n';
      if (closed.length) text += `\n<b>Last closed</b>\n` + closed.map(r => `${Number(r.pnl_usd) > 0 ? '✅' : '❌'} <b>${escapeHtml(r.symbol)}</b> ${escapeHtml(String(r.day).slice(5))} · ${why(r)}` +
        `${r.hit && r.close_reason !== 'tp4' ? ` (TP${r.hit})` : ''} · <b>${fmtUsd(Number(r.pnl_usd))}</b>${r.funding_ok === false ? ' (no funding data)' : ''}`).join('\n') + '\n';
      text += `\n<i>Updated ${utcClock()} UTC</i>`;
      return { text, keyboard: Markup.inlineKeyboard([
        [Markup.button.callback(on ? '⛔ Turn the lab OFF' : '✅ Turn the lab ON', on ? 'ap_nyc_off' : 'ap_nyc_on'), Markup.button.callback('🔄 Refresh', 'ap_nyc_log')],
        [Markup.button.callback(`💰 Real trades: ${real ? '✅ ON' : '⛔ OFF'}`, real ? 'ap_nycr_off' : 'ap_nycr_ask')],
        [Markup.button.callback(`💵 Real size: ${money(sz.margin)} × ${sz.leverage}x ⚙️`, 'ap_nycsize')],
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]) };
    };
    apAction('ap_nyc_log', async (ctx, ap) => {
      if (!ap.nyCloseLab) return ack(ctx, 'NY-close lab not ready');
      await ack(ctx, 'Updated');
      await showRunner(ctx, await nyCloseView(ap));
    });
    apAction(/^ap_nyc_(on|off)$/, async (ctx, ap) => {
      if (!ap.nyCloseLab) return ack(ctx, 'NY-close lab not ready');
      const on = ctx.match[1] === 'on';
      await ap.update({ nyCloseLab: on });
      await ack(ctx, on ? 'NY-close lab ON' : 'NY-close lab OFF — no new paper or real trades (open ones carry on)');
      await showRunner(ctx, await nyCloseView(ap));
    });
    // Real trades: on only through the confirm tap; off at once. Open real trades always keep their stop, targets and 48h close.
    apAction('ap_nycr_ask', async (ctx, ap) => {
      if (!ap.nyCloseLab) return ack(ctx, 'NY-close lab not ready');
      await ap.load().catch(() => {});
      const c = ap.config, live = c.mode === 'live', sz = await ap.nyCloseSizing();
      if (live && !hasLiveKeys()) return ctx.answerCbQuery('No exchange API keys configured.', { show_alert: true }).catch(() => {});
      await ack(ctx);
      await ctx.editMessageText(`⚠️ <b>TURN ON ${live ? 'REAL' : 'PAPER-MODE'} NY-CLOSE SHORTS?</b>\n\n` +
        `Every day just after 16:00 New York the bot will short each coin the lab picks, ${live ? 'with <b>real money</b>' : 'on paper, because auto-trade is in paper mode (real money if you switch it to Live)'}.\n\n` +
        `💵 ${money(sz.margin)} × ${sz.leverage}x = <b>${money(sz.position)}</b> each · a full stop loses about <b>${money(sz.position * 0.08)}</b>\n` +
        `📊 Max open ${c.maxOpen} and daily stop ${c.dailyLossUsd > 0 ? '$' + c.dailyLossUsd : 'off'}, shared with auto-trade\n` +
        `📅 Trades every day, also on your days off${c.enabled ? '' : '\n⚠️ Auto-trade is OFF now: nothing is placed until you turn it on'}\n\n` +
        `👉 <b>Still OFF until you tap ✅ Yes, confirm.</b>`, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
        [Markup.button.callback('✅ Yes, confirm', 'ap_nycr_yes')], [Markup.button.callback('⬅️ Back', 'ap_nyc_log')]]).reply_markup });
    });
    apAction('ap_nycr_yes', async (ctx, ap) => {
      if (!ap.nyCloseLab) return ack(ctx, 'NY-close lab not ready');
      await ap.update({ nyCloseLab: true, nyCloseLive: true });
      await ack(ctx, `NY-close real trades ON${ap.config.mode === 'live' ? ' — LIVE' : ' (paper mode)'}`);
      await showRunner(ctx, await nyCloseView(ap));
    });
    apAction('ap_nycr_off', async (ctx, ap) => {
      await ap.update({ nyCloseLive: false });
      await ack(ctx, 'NY-close real trades OFF (open ones carry on)');
      await showRunner(ctx, await nyCloseView(ap));
    });
    const showNycSize = async (ctx, ap) => {
      const sz = await ap.nyCloseSizing();
      const text = `💵 <b>NY-close real trade size</b>\n\nNow: <b>${money(sz.margin)} × ${sz.leverage}x = ${money(sz.position)}</b>\n` +
        `🛑 A full 8% stop loses <b>-${money(sz.position * 0.08)}</b>\n🏦 Exchange runs ${sz.exchangeLev}x → locks about ${money(sz.locked)}\n\n` +
        `<i>For new NY-close trades only. The paper lab stays at $150. Max ${AUTO_MAX_LEVERAGE}x.</i>`;
      const btn = (list, cur, f, pre) => grid(list.map(v => Markup.button.callback(`${v === cur ? '✅ ' : ''}${f(v)}`, `${pre}_${v}`)), 4);
      return showRunner(ctx, { text, keyboard: Markup.inlineKeyboard([
        [Markup.button.callback('1️⃣ Margin:', 'ap_nycsize')], ...btn(NYC_MARGINS, sz.margin, v => '$' + v, 'ap_nycm'),
        [Markup.button.callback('2️⃣ Leverage:', 'ap_nycsize')], ...btn(NYC_LEVERAGES, sz.leverage, v => v + 'x', 'ap_nycl'),
        [Markup.button.callback('⬅️ Back', 'ap_nyc_log')]]) });
    };
    apAction('ap_nycsize', async (ctx, ap) => { await ack(ctx); await showNycSize(ctx, ap); });
    apAction(/^ap_nyc(m|l)_(\d+)$/, async (ctx, ap) => {
      const m = ctx.match[1] === 'm', v = Number(ctx.match[2]);
      if (!(m ? NYC_MARGINS : NYC_LEVERAGES).includes(v)) return ack(ctx, 'Unknown value');
      await ap.update(m ? { nyCloseMargin: v } : { nyCloseLeverage: v });
      await ack(ctx, m ? `NY-close margin $${v}` : `NY-close leverage ${v}x`);
      await showNycSize(ctx, ap);
    });
    apAction('ap_switch_log', async (ctx, ap) => {
      if (!ap.switchLab) return ack(ctx, 'Switch lab not ready');
      await ack(ctx, 'Updated');
      await showRunner(ctx, await switchLabView(ap));
    });
    for (const [action, key, label] of [['ap_ch_exhaust', 'channelExhaust', 'pump short'], ['ap_ch_long', 'channelLongs', 'switch long'], ['ap_ch_short', 'channelShorts', 'switch short']]) {
      apAction(action, async (ctx, ap) => {
        await ap.update({ [key]: ap.config[key] === false });
        await ack(ctx, ap.config[key] !== false
          ? `New ${label} signals will be posted in the channel`
          : `New ${label} signals won't be posted in the channel (still auto-traded)`);
        await showAutoPump(ctx, true);
      });
    }
    apAction('ap_switch', async (ctx, ap) => {
      await ap.update({ switchTest: ap.config.switchTest === false });
      await ack(ctx, ap.config.switchTest !== false ? 'Switch lab ON (paper)' : 'Switch lab OFF (open ones keep being tracked)');
      await showAutoPump(ctx, true);
    });
    apAction('ap_switch_live', async (ctx, ap) => {
      if (ap.config.switchLive === true) {
        await ap.update({ switchLive: false });
        await ack(ctx, 'Switch real trades OFF (paper lab keeps running)');
        return showAutoPump(ctx, true);
      }
      await ack(ctx);
      const owner = ap.config.ownerId || ctx.from.id;
      const sz = await ap.switchSizing(owner, 'short'), szL = await ap.switchSizing(owner, 'long');
      const live = ap.config.mode === 'live';
      const ws = ap.switchLab ? await ap.switchLab.stats().catch(() => null) : null;
      return apConfirm(ctx, `OPEN SWITCH TRADES AS ${live ? 'LIVE' : 'PAPER'} AUTO TRADES?`,
        `On every pump signal for a coin with <b>no spot market</b>, the bot will ${live ? '<b>place a real order</b>' : 'open a paper auto trade'} at the signal ` +
        `(auto-trade must be ON): 7-day run 12–50% → <b>LONG</b>, 50–${ap.switchShortTo()}% → <b>SHORT</b>. The channel posts the same side.\n\n` +
        `💵 🔴 short ${money(sz.margin)} × ${sz.leverage}x = ${money(sz.position)} · 🛑 SL −8% loses about <b>-${money(sz.position * 0.08)}</b>\n` +
        `💵 🟢 long ${money(szL.margin)} × ${szL.leverage}x = ${money(szL.position)} · 🛑 SL −8% loses about <b>-${money(szL.position * 0.08)}</b>\n` +
        `🎯 TP 5 / 12 / 20 / 30% · SL to entry at TP1 · counts toward max open and the daily stop\n\n` +
        `⚠️ Replay with the live delay: +$488 / +$591 per period at $150 (t ≈ 2.5, about $3 a trade) — zones were picked after a wide search, so expect less. ` +
        `Paper lab so far: ${ws ? `${ws.closed} closed, ${ws.wins} won, ${ws.pnl >= 0 ? '+' : '-'}${money(Math.abs(ws.pnl))}` : 'no data'}.\n\n` +
        `👉 <b>Nothing changes until you tap ✅ Yes, confirm.</b>`, 'ap_switch_live_yes');
    });
    apAction('ap_switch_live_yes', async (ctx, ap) => {
      await ap.update({ switchLive: true });
      await ack(ctx, `Switch trades ON as ${ap.config.mode === 'live' ? 'LIVE' : 'paper'} auto trades`);
      await showAutoPump(ctx, true);
    });
    // Per-side real switch trades: OFF at once (that side stays paper-lab only, open trades untouched); ON asks to
    // confirm when it would place real orders (live mode with switch real trades on)
    const SIDE_KEY = { long: 'switchLiveLong', short: 'switchLiveShort' };
    const sideName = (side) => (side === 'long' ? '🟢 switch LONGS' : '🔴 switch SHORTS');
    apAction(/^ap_swside_(long|short)$/, async (ctx, ap) => {
      const side = ctx.match[1], key = SIDE_KEY[side];
      if (ap.config[key] !== false) {
        await ap.update({ [key]: false });
        await ack(ctx, `Real ${side}s OFF — paper lab only (open trades untouched)`);
        return showAutoPump(ctx, true);
      }
      if (ap.config.mode === 'live' && ap.config.switchLive === true) {
        await ack(ctx);
        const sz = await ap.switchSizing(ap.config.ownerId || ctx.from.id, side);
        return apConfirm(ctx, `TURN ON REAL ${side === 'long' ? 'SWITCH LONGS' : 'SWITCH SHORTS'} (LIVE)?`,
          `New ${sideName(side)} signals will <b>place real orders</b> again at ${money(sz.margin)} × ${sz.leverage}x = ${money(sz.position)} ` +
          `(SL −8% ≈ <b>-${money(sz.position * 0.08)}</b>).\n\n👉 <b>Nothing changes until you tap ✅ Yes, confirm.</b>`, `ap_swside_${side}_yes`);
      }
      await ap.update({ [key]: true });
      await ack(ctx, `Real ${side}s ON`);
      return showAutoPump(ctx, true);
    });
    apAction(/^ap_swside_(long|short)_yes$/, async (ctx, ap) => {
      const side = ctx.match[1];
      await ap.update({ [SIDE_KEY[side]]: true });
      await ack(ctx, `Real switch ${side}s ON`);
      await showAutoPump(ctx, true);
    });
    // Retired runner-long labs: history only (they finish their open rows, nothing new opens)
    apAction('ap_oldlabs', async (ctx, ap) => {
      await ack(ctx);
      const [rs, ls] = await Promise.all([ap.runner?.stats().catch(() => null), ap.signalLab?.stats().catch(() => null)]);
      const f = (x) => x ? `${x.closed} closed · ${x.wins} won · <b>${fmtUsd(x.pnl)}</b> · ${x.open} open` : 'n/a';
      const text = `📜 <b>OLD RUNNER LABS (retired)</b>\n<i>The no-spot runner long was replaced by the 🔀 switch on 27 Oct 2026. These labs open nothing new; ` +
        `open rows still finish.</i>\n\n🧪 Runner test (long at ✅ ENTER): ${f(rs)}\n⚡ At-signal lab (long at the signal): ${f(ls)}`;
      await showRunner(ctx, { text, keyboard: Markup.inlineKeyboard([
        [Markup.button.callback('🧪 Runner log', 'ap_runner_log'), Markup.button.callback('⚡ At-signal log', 'ap_rsig_log')],
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]) });
    });
    apAction('ap_switch_to', async (ctx, ap) => {
      const next = ap.config.switchShortTo === 80 ? 100 : 80;
      await ap.update({ switchShortTo: next });
      await ack(ctx, `Switch lab shorts 50–${next}% (replay: 50–100 +$212/+$237, 50–80 +$203/+$139)`);
      await showRunner(ctx, await switchLabView(ap));
    });
    apAction('ap_rl_minrun', async (ctx, ap) => {
      const cur = ap.config.runnerMinRun7d ?? 20;
      const next = RUNNER_MIN_RUNS[(RUNNER_MIN_RUNS.indexOf(cur) + 1) % RUNNER_MIN_RUNS.length];
      await ap.update({ runnerMinRun7d: next });
      await ack(ctx, `Runner longs from +${next}% 7-day run (backtest used +20%)`);
      await showRunner(ctx, await runnerLab(ap));
    });
    apAction(/^ap_rl_(\d+)$/, async (ctx, ap) => {
      await ack(ctx, 'Updated');
      await showRunner(ctx, await runnerDetail(ap, Number(ctx.match[1])));
    });
    apAction(/^ap_rlx_(close|half|be)_(\d+)$/, async (ctx, ap) => {
      const res = await ap.runner.manual(Number(ctx.match[2]), ctx.match[1]);
      await ack(ctx, res.error || res.done);
      await showRunner(ctx, await runnerDetail(ap, Number(ctx.match[2]), res.error ? `⚠️ ${escapeHtml(res.error)}` : `✅ ${escapeHtml(res.done)}`));
    });
    apAction('ap_tp1', async (ctx, ap) => {
      const next = AUTO_TP1_PCTS[(AUTO_TP1_PCTS.indexOf(ap.tpPcts()[0]) + 1) % AUTO_TP1_PCTS.length];
      await ap.update({ tp1Pct: next });
      await ack(ctx, `Short TP1 at −${next}% for new auto shorts`);
      await showAutoPump(ctx, true);
    });
    apAction('ap_rtp1', async (ctx, ap) => {
      const next = AUTO_TP1_PCTS[(AUTO_TP1_PCTS.indexOf(ap.runnerTpPcts()[0]) + 1) % AUTO_TP1_PCTS.length];
      await ap.update({ runnerTp1Pct: next });
      await ack(ctx, `Switch long TP1 at +${next}% for new switch longs`);
      await showAutoPump(ctx, true);
    });
    // Tighter-stop menu: ON/OFF, trigger buttons (profit before TP1) and new-stop buttons
    const showBeMenu = async (ctx, ap) => {
      const c = ap.config, sl = PUMP_RULES.slPct, on = Number(c.beAtPct) > 0;
      const at = beTrigger(c), stop = Number(c.beStopPct ?? BE_DEFAULT.stop);
      const tp1 = Math.min(ap.tpPcts()[0], ap.runnerTpPcts()[0]);
      const text = [
        `🛡️ <b>Tighter stop before TP1</b> — ${on ? '<b>✅ ON</b>' : '<b>⛔ OFF</b>'}`,
        '',
        `Once an auto trade is <b>+${at}%</b> in profit and TP1 (+${tp1}%) is not hit yet, its stop moves from −${sl}% to <b>${beStopLabel(c)}</b>.`,
        `Nothing is closed and the TPs stay. Applies to open auto trades too.`,
        '',
        `<b>1️⃣ Trigger</b> (profit before TP1) · <b>2️⃣ New stop</b> (from entry)`,
        `⭐ = best in the backtest (+${BE_DEFAULT.at}% → −${BE_DEFAULT.stop}%). +3% triggers and stop → entry lost money in the backtest.`,
        `<i>Other values: /tightstop 4.2 5.5</i>`,
      ].join('\n');
      const star = (v, d) => (v === d ? '⭐' : '');
      const atBtns = BE_AT_PCTS.filter(v => v < tp1).map(v => Markup.button.callback(`${v === at ? '✅ ' : ''}+${v}%${star(v, BE_DEFAULT.at)}`, `ap_beat_${v}`));
      const stBtns = BE_STOP_PCTS.filter(v => v < sl).map(v => Markup.button.callback(`${v === stop ? '✅ ' : ''}${v > 0 ? '−' + v + '%' : 'entry'}${star(v, BE_DEFAULT.stop)}`, `ap_best_${v}`));
      const rows = (btns, n) => Array.from({ length: Math.ceil(btns.length / n) }, (_, i) => btns.slice(i * n, i * n + n));
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback(on ? '⛔ Turn OFF' : `✅ Turn ON (+${at}% → ${beStopLabel(c)})`, 'ap_be_tog')],
        [Markup.button.callback('1️⃣ Trigger — profit before TP1:', 'ap_be')],
        ...rows(atBtns, 4),
        [Markup.button.callback('2️⃣ New stop — from entry:', 'ap_be')],
        ...rows(stBtns, 4),
        [Markup.button.callback(`⭐ Use best: +${BE_DEFAULT.at}% → −${BE_DEFAULT.stop}%`, 'ap_be_best')],
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    apAction('ap_be', async (ctx, ap) => { await ack(ctx); await showBeMenu(ctx, ap); });
    // ⭐ A-setup size menu: ×1 (off) / ×1.5 / ×2 on the margin of ⭐ trades; a bigger size in live mode asks to confirm
    // 📅 Trading days: live results by UTC weekday (last 8 weeks, re-read every time) + days off per kind
    const showDaysMenu = async (ctx, ap) => {
      await ap.load().catch(() => {});
      const [st, lab, labRows] = await Promise.all([
        ap.weekdayStats(56),
        ap.dayOffLab ? ap.dayOffLab.stats().catch(() => null) : null,
        ap.dayOffLab ? ap.dayOffLab.recent(6).catch(() => []) : [],
      ]);
      const signed = (v) => `${v >= 0 ? '+' : '−'}$${Math.abs(v).toFixed(0)}`;
      const signed2 = (v) => `${v >= 0 ? '+' : '−'}$${Math.abs(v).toFixed(2)}`;
      // 📒 Day-off lab: the real trades a day off skipped, tracked on paper
      const labLine = (k, title) => {
        const x = lab?.[k];
        if (!x || !(x.n || x.open)) return `${title}: <i>none yet</i>`;
        return `${title}: ${x.n} closed · ${x.wins} won · ${x.stops} stop${x.stops === 1 ? '' : 's'} · <b>${signed2(x.pnl)}</b>${x.open ? ` · ${x.open} open` : ''}`;
      };
      const labBlock = ap.dayOffLab ? [
        '',
        `📒 <b>Day-off lab</b> — the real trades your days off skipped, tracked on paper${lab?.first ? ` (since ${new Date(lab.first).toISOString().slice(0, 10)})` : ''}`,
        labLine('exhaust', '🔥 Pump shorts'),
        labLine('switch', '🔀 Switch trades'),
        ...(labRows.length ? [`Last: ${labRows.map(r => `${escapeHtml(r.symbol)} ${r.day || ''} ${r.status === 'closed' ? signed2(Number(r.pnl_usd || 0)) : '(open)'}`).join(' · ')}`] : []),
        `<i>Plus = the day off cost you that much · minus = it saved you that much.</i>`,
      ] : [];
      const block = (kind, title) => {
        const off = ap.skipDays(kind), rows = st[kind];
        const losing = rows.map((r, i) => (r.n >= 3 && r.atSize < 0 ? DAY_NAMES[i] : null)).filter(Boolean);
        return [
          `${title} — at today's size ${money(st.pos[kind])}`,
          ...rows.map((r, i) => `${off.includes(i + 1) ? '⛔' : '✅'} <b>${DAY_NAMES[i]}</b> ` + (r.n
            ? `${r.n} tr · ${Math.round(r.wins / r.n * 100)}% won · ${r.stops} stop${r.stops === 1 ? '' : 's'} · <b>${signed(r.atSize)}</b>${r.n >= 3 && r.atSize < 0 ? ' ⚠️' : ''}`
            : '<i>no trades</i>')),
          `💡 Losing days lately (3+ trades): <b>${losing.length ? losing.join(', ') : 'none'}</b>`,
        ];
      };
      const text = [
        `📅 <b>Trading days</b> (UTC) — closed live trades of the last 8 weeks, re-counted every time you open this`,
        `<i>Each trade's % result is shown at today's size, so older sizes compare. ⛔ = day off (no new real trades).</i>`,
        '',
        ...block('exhaust', '🔥 <b>Pump shorts</b>'),
        '',
        ...block('switch', '🔀 <b>Switch trades</b>'),
        ...labBlock,
        '',
        `<i>Backtest, both periods ($150/trade): 🔥 pump shorts made money on every weekday overall — best Wed +$474, Sun +$357, ` +
          `Fri +$288, weakest Tue +$16, Thu +$28. 🔀 switch shorts: Fri the only day that lost in both periods (−$59, 27 trades — could be chance). ` +
          `Switching off each day that lost over the last 4–8 weeks LOST money (pump shorts −$42 to −$203 per period), so days only change when you tap them. ` +
          `A day off skips new real trades that UTC day only (they go to the 📒 day-off lab); open trades, the switch lab and channel posts carry on.</i>`,
      ].join('\n');
      const btn = (k, d) => Markup.button.callback(`${ap.skipDays(k === 'e' ? 'exhaust' : 'switch').includes(d) ? '⛔' : '✅'} ${DAY_NAMES[d - 1]}`, `ap_dayx_${k}_${d}`);
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('🔥 Pump shorts — tap a day to skip / allow', 'ap_days')],
        [1, 2, 3, 4].map(d => btn('e', d)), [5, 6, 7].map(d => btn('e', d)),
        [Markup.button.callback('🔀 Switch trades — tap a day to skip / allow', 'ap_days')],
        [1, 2, 3, 4].map(d => btn('s', d)), [5, 6, 7].map(d => btn('s', d)),
        [Markup.button.callback('↺ All days on', 'ap_days_all'), Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    apAction('ap_days', async (ctx, ap) => { await ack(ctx); await showDaysMenu(ctx, ap); });
    apAction(/^ap_dayx_([es])_([1-7])$/, async (ctx, ap) => {
      await ap.load().catch(() => {});
      const kind = ctx.match[1] === 'e' ? 'exhaust' : 'switch', d = Number(ctx.match[2]);
      const list = ap.skipDays(kind), off = !list.includes(d);
      const next = off ? [...list, d].sort((a, b) => a - b) : list.filter(x => x !== d);
      await ap.update({ [kind === 'exhaust' ? 'skipDaysExhaust' : 'skipDaysSwitch']: next });
      await ack(ctx, `${kind === 'exhaust' ? '🔥 Pump shorts' : '🔀 Switch trades'}: ${DAY_NAMES[d - 1]} ${off ? 'OFF' : 'ON'}`);
      await showDaysMenu(ctx, ap);
    });
    apAction('ap_days_all', async (ctx, ap) => {
      await ap.update({ skipDaysExhaust: [], skipDaysSwitch: [] });
      await ack(ctx, 'All days on');
      await showDaysMenu(ctx, ap);
    });

    const showASizeMenu = async (ctx, ap) => {
      const owner = ap.config.ownerId || ctx.from.id, m = ap.aMult();
      const ex = await ap.sizing(PUMP_RULES.extendedRunPct, owner), sw = await ap.switchSizing(owner, 'short');
      const line = (label, sz, k) => `${label}: ${money(sz.margin * k)} × ${sz.leverage}x = ${money(sz.margin * k * sz.leverage)} · SL −8% ≈ <b>-${money(sz.margin * k * sz.leverage * 0.08)}</b>`;
      const text = [
        `⭐ <b>A-setup size</b> — now <b>${m > 1 ? `×${m}` : 'OFF (×1)'}</b>`,
        '',
        `<b>⭐ exhaust short</b>: funding &lt; 0 at the signal + ENTER price ≥ 1% below the signal price`,
        `<i>Live 15 trades, 2 full stops, +$272 at $150 (the other 42: 22 full stops, +$18). Replay: full stops 23–25% vs 29–31%, $2.63 / $4.11 vs $1.14 / $1.58 per trade.</i>`,
        `<b>⭐ switch short</b>: Bybit retail long/short ≥ 1.18 at the signal`,
        `<i>Replay: full stops 12% / 7% vs 27% / 23%, $6.27 / $6.15 vs $2.47 / $2.72 per trade. Live only 3 (DOS, APR, LYN).</i>`,
        '',
        `Still about <b>1 in 4</b> ⭐ exhaust shorts hit the full stop — a bigger size means a bigger loss on those.`,
        ...A_SIZE_MULTS.map(k => `${k === m ? '✅ ' : ''}×${k}${k === 1 ? ' (off)' : ''} → ${line('🔥 short', ex, k)} · ${line('🔀 switch short', sw, k)}`),
        `<i>Only the margin changes (leverage stays). The ⭐ line shows in the DM either way. Open trades are not changed.</i>`,
      ].join('\n');
      const keyboard = Markup.inlineKeyboard([
        A_SIZE_MULTS.map(k => Markup.button.callback(`${k === m ? '✅ ' : ''}×${k}${k === 1 ? ' off' : ''}`, `ap_asz_${k}`)),
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    apAction('ap_asize', async (ctx, ap) => { await ack(ctx); await showASizeMenu(ctx, ap); });
    apAction(/^ap_asz_(\d+(?:\.\d+)?)(_yes)?$/, async (ctx, ap) => {
      const k = Number(ctx.match[1]), confirmed = !!ctx.match[2];
      if (!A_SIZE_MULTS.includes(k)) return ack(ctx, 'Unknown value');
      if (k > ap.aMult() && ap.config.mode === 'live' && !confirmed) {
        await ack(ctx);
        return apConfirm(ctx, `⭐ A-SETUP SIZE ×${k} (LIVE)?`,
          `New ⭐ trades will use <b>${k}× the margin</b> with real orders. About 1 in 4 ⭐ exhaust shorts still hit the −8% stop, so those losses are ${k}× bigger too.\n\n` +
          `👉 <b>Nothing changes until you tap ✅ Yes, confirm.</b>`, `ap_asz_${k}_yes`);
      }
      await ap.update({ aSizeMult: k });
      await ack(ctx, k > 1 ? `⭐ size ×${k}` : '⭐ size off');
      await showASizeMenu(ctx, ap);
    });
    apAction('ap_be_tog', async (ctx, ap) => {
      const on = Number(ap.config.beAtPct) > 0, at = beTrigger(ap.config);
      await ap.update(on ? { beAtPct: 0, beLastAtPct: at } : { beAtPct: at, beLastAtPct: at, beStopPct: Number(ap.config.beStopPct ?? BE_DEFAULT.stop) });
      await ack(ctx, on ? `Tighter stop OFF: the stop stays at −${PUMP_RULES.slPct}% until TP1` : `Tighter stop ON: +${at}% → ${beStopLabel(ap.config)} (open trades too)`);
      await showBeMenu(ctx, ap);
    });
    apAction(/^ap_beat_(\d+(?:\.\d+)?)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!BE_AT_PCTS.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update(Number(ap.config.beAtPct) > 0 ? { beAtPct: v, beLastAtPct: v } : { beLastAtPct: v });
      await ack(ctx, `Trigger +${v}%${Number(ap.config.beAtPct) > 0 ? '' : ' (still OFF — tap Turn ON)'}`);
      await showBeMenu(ctx, ap);
    });
    apAction(/^ap_best_(\d+(?:\.\d+)?)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!BE_STOP_PCTS.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ beStopPct: v });
      await ack(ctx, `New stop ${beStopLabel(ap.config)}${Number(ap.config.beAtPct) > 0 ? '' : ' (still OFF — tap Turn ON)'}`);
      await showBeMenu(ctx, ap);
    });
    apAction('ap_be_best', async (ctx, ap) => {
      const on = Number(ap.config.beAtPct) > 0;
      await ap.update({ ...(on ? { beAtPct: BE_DEFAULT.at } : {}), beLastAtPct: BE_DEFAULT.at, beStopPct: BE_DEFAULT.stop });
      await ack(ctx, `Set +${BE_DEFAULT.at}% → −${BE_DEFAULT.stop}%${on ? '' : ' (still OFF — tap Turn ON)'}`);
      await showBeMenu(ctx, ap);
    });
    // /tightstop <trigger %> <new stop % | entry>  ·  /tightstop off  ·  /tightstop → show
    this.bot.command('tightstop', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      const ap = this.pumpAutoTrader;
      if (!ap) return ctx.replyWithHTML('⚠️ Auto-trader not ready.');
      try {
        await ap.load();
        const args = ctx.message.text.trim().split(/\s+/).slice(1).map(a => a.toLowerCase().replace(/[%+]/g, '').replace(/^[−-]/, ''));
        const sl = PUMP_RULES.slPct;
        const tp1 = Math.min(ap.tpPcts()[0], ap.runnerTpPcts()[0]);
        const usage = `Usage: <code>/tightstop 4.5 5</code> → once a trade is +4.5% before TP1, the stop moves from −${sl}% to −5%.\n` +
          `<code>/tightstop 4 entry</code> → stop to entry · <code>/tightstop off</code>\n` +
          `Trigger: 0.5% up to below TP1 (+${tp1}%). New stop: entry (0) up to ${sl - 0.5}%.`;
        if (!args.length) {
          const c = ap.config;
          const now = c.beAtPct > 0 ? `<b>ON — +${c.beAtPct}% → ${beStopLabel(c)}</b>` : `<b>off</b> (set: +${beTrigger(c)}% → ${beStopLabel(c)})`;
          return ctx.replyWithHTML(`🛡️ Tighter stop: ${now}\n\n${usage}`);
        }
        if (args[0] === 'off' || args[0] === '0') {
          await ap.update({ beAtPct: 0, beLastAtPct: beTrigger(ap.config) });
          return ctx.replyWithHTML(`🛡️ Tighter stop <b>OFF</b> — the stop stays at −${sl}% until TP1.`);
        }
        const at = Number(args[0]);
        const stop = args[1] == null ? Number(ap.config.beStopPct ?? BE_DEFAULT.stop) : args[1] === 'entry' || args[1] === 'be' ? 0 : Number(args[1]);
        if (!Number.isFinite(at) || at < 0.5 || at >= tp1) return ctx.replyWithHTML(`⚠️ Trigger must be from 0.5% to below TP1 (+${tp1}%).\n\n${usage}`);
        if (!Number.isFinite(stop) || stop < 0 || stop > sl - 0.5) return ctx.replyWithHTML(`⚠️ New stop must be from entry (0) to ${sl - 0.5}%.\n\n${usage}`);
        const r1 = v => Math.round(v * 10) / 10;
        await ap.update({ beAtPct: r1(at), beLastAtPct: r1(at), beStopPct: r1(stop) });
        await ctx.replyWithHTML(`🛡️ Tighter stop <b>ON</b> — once an auto trade is <b>+${r1(at)}%</b> in profit before TP1, its stop moves from −${sl}% to <b>${beStopLabel(ap.config)}</b>.\n` +
          `<i>Nothing is closed and the TPs stay. Open auto trades are included. Backtest best: +4.5% → −5%.</i>`);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });
    apAction('ap_sweep', async (ctx, ap) => {
      await ap.update({ weakSweep: !ap.config.weakSweep });
      await ack(ctx, `WEAK sweep entry: ${ap.config.weakSweep ? 'ON' : 'OFF'}`);
      await showAutoPump(ctx, true);
      if (ap.config.weakSweep) {
        await ctx.replyWithHTML(`🎯 <b>WEAK sweep entry ON</b>\n` +
          `⚪ WEAK pump shorts (pump under ${SWEEP.weakBelowPumpPct}%) now wait at ✅ ENTER: short only after price pushes above the top and a 5-minute candle closes back under it, within ${SWEEP.waitMin / 60}h. No sweep = no trade. Stop stays −${PUMP_RULES.slPct}%, same TPs.\n` +
          `PUMP ONLY / STRONG / PERFECT and switch trades keep the normal entry (the sweep made less on them in the backtest).\n` +
          `<i>Backtest on WEAK, $150/trade: Jun–Oct +$595 → +$453 (per trade $1.82 → $3.43, losing trades 103 → 34) · Dec–May +$353 → +$218 ($0.74 → $1.13, 168 → 65). ` +
          `Real WEAK shorts since 10 Oct: −$78 → +$90. Fewer, better trades; the backtest total is lower. You get a DM when a wait starts, when it shorts and when it gives up.</i>`).catch(() => {});
      } else if (ap.sweeps.size) {
        await ctx.replyWithHTML(`🎯 WEAK sweep entry OFF for new signals. ${ap.sweeps.size} wait(s) already running finish by the sweep rule: ${[...ap.sweeps.values()].map(w => escapeHtml(w.symbol)).join(', ')}.`).catch(() => {});
      }
    });
    apAction('ap_half', async (ctx, ap) => {
      await ap.update({ halfOnFresh: !ap.config.halfOnFresh });
      await ack(ctx, `Half size on fresh: ${ap.config.halfOnFresh ? 'ON' : 'OFF'}`);
      await showAutoPump(ctx, true);
    });
    // Auto-trade size menu: its own margin / leverage, or "from /trade" (0). The margin saver (a /trade setting) still applies.
    const showSizeMenu = async (ctx, ap) => {
      const c = ap.config, sl = PUMP_RULES.slPct;
      const full = await ap.sizing(PUMP_RULES.extendedRunPct, c.ownerId || ctx.from.id);
      const prefs = (await db.getManualPrefs(c.ownerId || ctx.from.id).catch(() => null)) || {};
      const m = Number(c.autoMargin) || 0, l = Number(c.autoLeverage) || 0;
      const tp1 = ap.tpPcts()[0];
      const text = [
        `💵 <b>Auto-trade size</b>`,
        '',
        `Now: <b>${money(full.margin)} × ${full.leverage}x = ${money(full.position)}</b> position`,
        `   margin ${full.ownMargin ? '<b>own</b>' : `from /trade (${money(prefs.margin || full.panelMargin)})`} · leverage ${full.ownLev ? '<b>own</b>' : `from /trade (${prefs.leverage || full.panelLev}x)`}`,
        full.levCapped ? `⚠️ ${full.panelLev}x is capped at ${full.leverage}x for auto trades` : null,
        `🛑 SL −${sl}% loses <b>-${money(full.position * sl / 100)}</b> · TP1 (25% at ${tp1}%) +${money(full.position * 0.25 * tp1 / 100)}`,
        full.marginSaver
          ? `🏦 Margin saver ON: exchange runs <b>${full.exchangeLev}x</b> → locks <b>${money(full.locked)}</b> · liq ≈ −${liquidationPct(full.exchangeLev).toFixed(1)}%`
          : `🏦 Margin saver OFF: exchange runs ${full.exchangeLev}x → locks ${money(full.locked)} · liq ≈ −${liquidationPct(full.exchangeLev).toFixed(1)}%`,
        c.dailyLossUsd > 0 ? `🛑 Daily stop -$${c.dailyLossUsd} = about ${Math.max(1, Math.floor(c.dailyLossUsd / (full.position * sl / 100) + 1e-9))} full SL(s)` : null,
        '',
        `<i>"from /trade" = use the manual /trade panel's value. Manual trades are not affected by these buttons. Max ${AUTO_MAX_LEVERAGE}x.</i>`,
      ].filter(x => x != null).join('\n');
      const mBtns = AUTO_MARGINS.map(v => Markup.button.callback(`${v === m ? '✅ ' : ''}${v > 0 ? '$' + v : 'from /trade'}`, `ap_szm_${v}`));
      const lBtns = AUTO_LEVERAGES.map(v => Markup.button.callback(`${v === l ? '✅ ' : ''}${v > 0 ? v + 'x' : 'from /trade'}`, `ap_szl_${v}`));
      const rows = (btns, n) => Array.from({ length: Math.ceil(btns.length / n) }, (_, i) => btns.slice(i * n, i * n + n));
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('1️⃣ Margin:', 'ap_size')],
        ...rows(mBtns, 4),
        [Markup.button.callback('2️⃣ Leverage:', 'ap_size')],
        ...rows(lBtns, 5),
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    // Switch size menu: same layout as the short's; 0 = follow the short's auto size
    const showSwitchSizeMenu = async (ctx, ap) => {
      const c = ap.config, sl = PUMP_RULES.slPct, owner = c.ownerId || ctx.from.id;
      const sz = await ap.switchSizing(owner, 'short'), szL = await ap.switchSizing(owner, 'long');
      const full = await ap.sizing(PUMP_RULES.extendedRunPct, owner);
      const m = Number(c.switchMargin ?? 30), l = Number(c.switchLeverage ?? 5);
      const longOwn = Number(c.switchLongMargin) > 0 || Number(c.switchLongLeverage) > 0;
      const text = [
        `💵 <b>Switch trade size</b> (🔀 no-spot 🔴 shorts${longOwn ? '' : ' and 🟢 longs'})`,
        '',
        `Now: <b>${money(sz.margin)} × ${sz.leverage}x = ${money(sz.position)}</b> position`,
        `   margin ${sz.sameM ? `= short size (${money(full.margin)})` : '<b>own</b>'} · leverage ${sz.sameL ? `= short size (${full.leverage}x)` : '<b>own</b>'}`,
        `🛑 SL −${sl}% loses <b>-${money(sz.position * sl / 100)}</b> · TP1 (25% at 5%) +${money(sz.position * 0.25 * 0.05)}`,
        sz.marginSaver
          ? `🏦 Margin saver ON: exchange runs <b>${sz.exchangeLev}x</b> → locks about <b>${money(sz.locked)}</b> (the liquidation guard may lower it on high-margin coins)`
          : `🏦 Margin saver OFF: exchange runs ${sz.exchangeLev}x → locks ${money(sz.locked)}`,
        `🤖 Regular short for comparison: ${money(full.margin)} × ${full.leverage}x = ${money(full.position)}`,
        `🟢 Switch longs: ${longOwn ? `<b>own size</b> ${money(szL.margin)} × ${szL.leverage}x = ${money(szL.position)} (SL −${sl}%: -${money(szL.position * sl / 100)})` : 'same as this size'} → 🟢 Long size ⚙️`,
        '',
        `<i>Applies to new switch trades and the switch paper lab. "= short" follows the 💵 Auto size of the regular short. Max ${AUTO_MAX_LEVERAGE}x.</i>`,
      ].join('\n');
      const mBtns = SWITCH_MARGINS.map(v => Markup.button.callback(`${v === m ? '✅ ' : ''}${v > 0 ? '$' + v : '= short'}`, `ap_swm_${v}`));
      const lBtns = SWITCH_LEVERAGES.map(v => Markup.button.callback(`${v === l ? '✅ ' : ''}${v > 0 ? v + 'x' : '= short'}`, `ap_swl_${v}`));
      const rows = (btns, n) => Array.from({ length: Math.ceil(btns.length / n) }, (_, i) => btns.slice(i * n, i * n + n));
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('1️⃣ Margin:', 'ap_swsize')],
        ...rows(mBtns, 4),
        [Markup.button.callback('2️⃣ Leverage:', 'ap_swsize')],
        ...rows(lBtns, 5),
        [Markup.button.callback(`🟢 Long size: $${szL.margin} × ${szL.leverage}x ⚙️`, 'ap_swlsize')],
        [Markup.button.callback('🔀 Switch log', 'ap_switch_log'), Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    // Switch LONG size: own margin / leverage for switch longs (0 = same as the switch size)
    const showSwitchLongSizeMenu = async (ctx, ap) => {
      const c = ap.config, sl = PUMP_RULES.slPct, owner = c.ownerId || ctx.from.id;
      const szL = await ap.switchSizing(owner, 'long'), sz = await ap.switchSizing(owner, 'short');
      const m = Number(c.switchLongMargin) || 0, l = Number(c.switchLongLeverage) || 0;
      const text = [
        `🟢 <b>Switch LONG size</b> (no-spot coins, 7-day run 12–50%)`,
        '',
        `Now: <b>${money(szL.margin)} × ${szL.leverage}x = ${money(szL.position)}</b> position`,
        `   margin ${szL.longOwnM ? '<b>own</b>' : '= switch size'} · leverage ${szL.longOwnL ? '<b>own</b>' : '= switch size'}`,
        `🛑 SL −${sl}% loses <b>-${money(szL.position * sl / 100)}</b> · TP1 (25% at 5%) +${money(szL.position * 0.25 * 0.05)}`,
        `🔴 Switch shorts stay at ${money(sz.margin)} × ${sz.leverage}x = ${money(sz.position)} (SL -${money(sz.position * sl / 100)})`,
        '',
        `<i>Why smaller: in the backtest the long leg made $1.0–1.3 per $150 trade (wins 62–64%), the short leg $2.5–2.7 (wins 72–76%). ` +
          `The stop loss in $ = margin × leverage × 8%, so lower either one. Applies to new switch longs and the lab.</i>`,
      ].join('\n');
      const mBtns = SWITCH_LONG_MARGINS.map(v => Markup.button.callback(`${v === m ? '✅ ' : ''}${v > 0 ? '$' + v : '= switch'}`, `ap_swlm_${v}`));
      const lBtns = SWITCH_LONG_LEVERAGES.map(v => Markup.button.callback(`${v === l ? '✅ ' : ''}${v > 0 ? v + 'x' : '= switch'}`, `ap_swll_${v}`));
      const rows = (btns, n) => Array.from({ length: Math.ceil(btns.length / n) }, (_, i) => btns.slice(i * n, i * n + n));
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('1️⃣ Long margin:', 'ap_swlsize')],
        ...rows(mBtns, 4),
        [Markup.button.callback('2️⃣ Long leverage:', 'ap_swlsize')],
        ...rows(lBtns, 5),
        [Markup.button.callback('💵 Switch size', 'ap_swsize'), Markup.button.callback('🔀 Switch log', 'ap_switch_log')],
        [Markup.button.callback('⬅️ Back', 'ap_refresh')],
      ]);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch((e) => {
        if (!/not modified/i.test(e.message)) throw e;
      });
    };
    apAction('ap_swlsize', async (ctx, ap) => { await ack(ctx); await showSwitchLongSizeMenu(ctx, ap); });
    apAction(/^ap_swlm_(\d+)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!SWITCH_LONG_MARGINS.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ switchLongMargin: v });
      await ack(ctx, v > 0 ? `Switch LONG margin $${v} (new switch longs)` : 'Switch LONG margin = switch size');
      await showSwitchLongSizeMenu(ctx, ap);
    });
    apAction(/^ap_swll_(\d+)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!SWITCH_LONG_LEVERAGES.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ switchLongLeverage: v });
      await ack(ctx, v > 0 ? `Switch LONG leverage ${v}x (new switch longs)` : 'Switch LONG leverage = switch size');
      await showSwitchLongSizeMenu(ctx, ap);
    });
    apAction('ap_swsize', async (ctx, ap) => { await ack(ctx); await showSwitchSizeMenu(ctx, ap); });
    apAction(/^ap_swm_(\d+)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!SWITCH_MARGINS.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ switchMargin: v });
      await ack(ctx, v > 0 ? `Switch margin $${v} (new switch trades)` : 'Switch margin = short size');
      await showSwitchSizeMenu(ctx, ap);
    });
    apAction(/^ap_swl_(\d+)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!SWITCH_LEVERAGES.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ switchLeverage: v });
      await ack(ctx, v > 0 ? `Switch leverage ${v}x (new switch trades)` : 'Switch leverage = short size');
      await showSwitchSizeMenu(ctx, ap);
    });
    apAction('ap_size', async (ctx, ap) => { await ack(ctx); await showSizeMenu(ctx, ap); });
    apAction(/^ap_szm_(\d+)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!AUTO_MARGINS.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ autoMargin: v });
      await ack(ctx, v > 0 ? `Auto margin $${v} (new auto trades)` : 'Auto margin from /trade');
      await showSizeMenu(ctx, ap);
    });
    apAction(/^ap_szl_(\d+)$/, async (ctx, ap) => {
      const v = Number(ctx.match[1]);
      if (!AUTO_LEVERAGES.includes(v)) return ack(ctx, 'Unknown value');
      await ap.update({ autoLeverage: v });
      await ack(ctx, v > 0 ? `Auto leverage ${v}x (new auto trades)` : 'Auto leverage from /trade');
      await showSizeMenu(ctx, ap);
    });
    // Same live view as /mpositions, opened on the auto-pump filter
    apAction('ap_open', async (ctx) => {
      await ack(ctx);
      const { text, keyboard } = await positionsView('auto');
      await ctx.replyWithHTML(text, keyboard);
    });

    const formatPositions = async (trades, exchanges) => {
      const prices = new Map();
      for (const t of trades) {
        const key = `${t.exchange}:${t.symbol}`;
        if (prices.has(key)) continue;
        const ex = exchanges?.[t.exchange];
        if (!ex) continue;
        for (const pair of [`${t.symbol}/USDT:USDT`, `${t.symbol}/USDT`]) {
          if (ex.markets?.[pair]) {
            try { const tk = await ex.fetchTicker(pair); prices.set(key, tk.last); } catch (e) {}
            break;
          }
        }
      }

      let totalUnrealized = 0;
      let totalRealized = 0;
      let msg = '';
      for (const t of trades.slice(0, 10)) {
        const entry = parseFloat(t.entry_price);
        const posSize = parseFloat(t.position_size);
        const qty = parseFloat(t.quantity);
        const realized = parseFloat(t.realized_pnl || 0);
        const isLong = t.direction === 'long';
        const src = t.source === 'onchain' ? '🔗' : t.source === 'manual' ? '🔧' : '📡';
        const age = Math.round((Date.now() - new Date(t.created_at).getTime()) / 60000);
        const ageStr = age < 60 ? `${age}m` : age < 1440 ? `${Math.round(age / 60)}h` : `${Math.round(age / 1440)}d`;
        const _d = new Date(t.created_at);
        const openTime = `${_d.getUTCDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][_d.getUTCMonth()]} ${String(_d.getUTCHours()).padStart(2,'0')}:${String(_d.getUTCMinutes()).padStart(2,'0')}`;

        const curPrice = prices.get(`${t.exchange}:${t.symbol}`);
        let unrealizedPct = 0, unrealizedUsd = 0;
        if (curPrice) {
          unrealizedPct = isLong
            ? ((curPrice - entry) / entry) * 100
            : ((entry - curPrice) / entry) * 100;
          unrealizedUsd = (unrealizedPct / 100) * posSize;
        }
        const combinedPnl = unrealizedUsd + realized;
        totalUnrealized += unrealizedUsd;
        totalRealized += realized;

        const pnlEmoji = combinedPnl >= 0 ? '🟩' : '🟥';
        const tpHits = [t.hit_tp1 ? '✅1' : '⬜1', t.hit_tp2 ? '✅2' : '⬜2', t.hit_tp3 ? '✅3' : '⬜3'].join(' ');

        msg += `${isLong ? '🟢' : '🔴'} <b>$${escapeHtml(t.symbol)}</b> ${src} · ${ageStr} · ${openTime}\n`;
        msg += `  Entry: $${entry.toPrecision(6)}`;
        if (curPrice) msg += ` → Now: $${curPrice.toPrecision(6)}`;
        msg += `\n`;
        msg += `  ${pnlEmoji} P&L: <b>$${combinedPnl.toFixed(2)}</b> (${unrealizedPct >= 0 ? '+' : ''}${unrealizedPct.toFixed(2)}%)`;
        if (realized > 0) msg += ` · Banked: $${realized.toFixed(2)}`;
        msg += `\n`;
        msg += `  SL: $${parseFloat(t.stop_loss).toPrecision(6)} · Size: $${posSize.toFixed(0)}\n`;
        msg += `  TP: ${tpHits}\n\n`;
      }
      return { msg, totalUnrealized, totalRealized, totalPnl: totalUnrealized + totalRealized };
    };

    this.bot.command('mypositions', async (ctx) => {
      try {
        if (!this.userPaperEngine) return ctx.replyWithHTML('⚠️ Paper engine not ready.');
        const uid = ctx.state.user.telegram_id;
        const open = await db.getOpenUserTrades(uid);
        if (!open.length) return ctx.replyWithHTML('📭 No open positions.\n\nUse /buy <SYMBOL> or /follow to start trading.');

        const { msg: posMsg, totalPnl } = await formatPositions(open, this.userPaperEngine.exchanges);
        const pnlColor = totalPnl >= 0 ? '🟩' : '🟥';
        let msg = `📈 <b>Your Open Positions (${open.length})</b>\n`;
        msg += `${pnlColor} Total unrealized: <b>$${totalPnl.toFixed(2)}</b>\n\n`;
        msg += posMsg;
        msg += `Close: <code>/closetrade SYMBOL</code>`;
        await ctx.replyWithHTML(msg);
      } catch (e) {
        logger.error(`/mypositions: ${e.message}`);
        ctx.replyWithHTML('⚠️ Could not load positions.');
      }
    });

    this.bot.command('mypnl', async (ctx) => {
      try {
        const uid = ctx.state.user.telegram_id;
        const trades = await db.getUserClosedTrades(uid, 20);
        if (!trades.length) return ctx.replyWithHTML('📭 No closed trades yet.');

        const stats = await db.getUserTradeStats(uid);
        let msg = `📊 <b>Your P&L History</b>\n\n` +
          `Total: <b>$${parseFloat(stats.total_pnl).toFixed(2)}</b> | ` +
          `WR: ${stats.closed > 0 ? ((stats.wins / stats.closed) * 100).toFixed(0) : 0}%\n\n`;

        for (const t of trades) {
          const pnl = parseFloat(t.pnl_usd || 0);
          const emoji = pnl > 0 ? '✅' : pnl < 0 ? '❌' : '➖';
          const date = new Date(t.closed_at).toISOString().slice(5, 16).replace('T', ' ');
          msg += `${emoji} ${t.direction === 'long' ? '🟢' : '🔴'} $${escapeHtml(t.symbol)} | $${pnl.toFixed(2)} | ${t.close_reason} | ${date}\n`;
        }
        await ctx.replyWithHTML(msg);
      } catch (e) {
        logger.error(`/mypnl: ${e.message}`);
        ctx.replyWithHTML('⚠️ Could not load P&L.');
      }
    });

    // --- Onchain paper trading (user) ---
    this.bot.command('onchainfollow', async (ctx) => {
      try {
        const uid = ctx.state.user.telegram_id;
        await db.setUserPaperConfig(uid, { onchainFollow: true });
        const user = await db.getUser(uid);
        const score = parseInt(user.onchain_min_score) || 45;
        const size = parseFloat(user.paper_size) || 100;
        const lev = parseInt(user.paper_leverage) || 20;
        ctx.replyWithHTML(
          `✅ <b>Onchain auto-paper enabled</b>\n\n` +
          `Onchain signals with score ≥ ${score} will auto-open paper trades.\n` +
          `Size: $${size} × ${lev}x = $${(size * lev).toFixed(0)} notional\n\n` +
          `Use /mysettings for full config panel\n` +
          `Track: /myonchain, /myonchainstats`
        );
      } catch (e) {
        logger.error(`/onchainfollow: ${e.message}`);
        ctx.replyWithHTML('⚠️ Failed to enable onchain follow.');
      }
    });

    this.bot.command('onchainunfollow', async (ctx) => {
      await db.setUserPaperConfig(ctx.state.user.telegram_id, { onchainFollow: false });
      ctx.replyWithHTML(`✅ <b>Onchain auto-paper disabled.</b> Open onchain trades still run to completion.`);
    });

    this.bot.command('setmyscore', async (ctx) => {
      try {
        const score = parseInt(ctx.message.text.split(' ')[1]);
        if (!score || score < 30 || score > 100) {
          return ctx.replyWithHTML('Usage: <code>/setmyscore 50</code>\nRange: 30 — 100 (higher = fewer but higher confidence trades)');
        }
        await db.setUserPaperConfig(ctx.state.user.telegram_id, { onchainMinScore: score });
        ctx.replyWithHTML(`✅ Min onchain score set to <b>${score}</b>`);
      } catch (e) {
        logger.error(`/setmyscore: ${e.message}`);
        ctx.replyWithHTML('⚠️ Failed to update score.');
      }
    });

    this.bot.command('setmyloss', async (ctx) => {
      try {
        const limit = parseFloat(ctx.message.text.split(' ')[1]);
        if (!limit || limit < 5 || limit > 10000) {
          return ctx.replyWithHTML('Usage: <code>/setmyloss 50</code>\nRange: $5 — $10,000 (daily paper loss limit)');
        }
        await db.setUserPaperConfig(ctx.state.user.telegram_id, { dailyLossLimit: limit });
        ctx.replyWithHTML(`✅ Daily loss limit set to <b>$${limit}</b>\nTrading stops when you hit this.`);
      } catch (e) {
        logger.error(`/setmyloss: ${e.message}`);
        ctx.replyWithHTML('⚠️ Failed to update loss limit.');
      }
    });

    this.bot.command('setmymaxloss', async (ctx) => {
      try {
        const limit = parseFloat(ctx.message.text.split(' ')[1]);
        if (!limit || limit < 1 || limit > 1000) {
          return ctx.replyWithHTML('Usage: <code>/setmymaxloss 10</code>\nRange: $1 — $1,000 (max loss per trade before auto-close)');
        }
        await db.setUserPaperConfig(ctx.state.user.telegram_id, { perTradeLoss: limit });
        ctx.replyWithHTML(`✅ Per-trade max loss set to <b>$${limit}</b>\nTrades auto-close when they lose this much.`);
      } catch (e) {
        logger.error(`/setmymaxloss: ${e.message}`);
        ctx.replyWithHTML('⚠️ Failed to update max loss.');
      }
    });

    this.bot.command('setmypositions', async (ctx) => {
      try {
        const max = parseInt(ctx.message.text.split(' ')[1]);
        if (!max || max < 1 || max > 10) {
          return ctx.replyWithHTML('Usage: <code>/setmypositions 3</code>\nRange: 1 — 10 (max concurrent paper positions)');
        }
        await db.setUserPaperConfig(ctx.state.user.telegram_id, { maxPositions: max });
        ctx.replyWithHTML(`✅ Max concurrent positions set to <b>${max}</b>`);
      } catch (e) {
        logger.error(`/setmypositions: ${e.message}`);
        ctx.replyWithHTML('⚠️ Failed to update positions limit.');
      }
    });

    this.bot.command('myonchain', async (ctx) => {
      try {
        const uid = ctx.state.user.telegram_id;
        const open = await db.getOpenUserTrades(uid);
        const onchain = open.filter(t => t.source === 'onchain');
        if (!onchain.length) return ctx.replyWithHTML('📭 No open onchain positions.\n\nEnable with /onchainfollow');

        const exchanges = this.userPaperEngine?.exchanges || this.technicalScanner?.exchanges || {};
        const { msg: posMsg, totalPnl } = await formatPositions(onchain, exchanges);
        const pnlColor = totalPnl >= 0 ? '🟩' : '🟥';
        let msg = `🔗 <b>Onchain Positions (${onchain.length})</b>\n`;
        msg += `${pnlColor} Total: <b>$${totalPnl.toFixed(2)}</b>\n\n`;
        msg += posMsg;
        msg += `Close: <code>/closetrade SYMBOL</code>`;
        await ctx.replyWithHTML(msg);
      } catch (e) {
        logger.error(`/myonchain: ${e.message}`);
        ctx.replyWithHTML('⚠️ Could not load onchain positions.');
      }
    });

    this.bot.command('myonchainstats', async (ctx) => {
      try {
        const uid = ctx.state.user.telegram_id;
        const stats = await db.getUserTradeStatsBySource(uid, 'onchain');
        const dailyPnl = await db.getUserDailyPnL(uid);
        const user = await db.getUser(uid);
        const dailyLimit = parseFloat(user.daily_loss_limit) || 100;

        let msg = `🔗 <b>Onchain Paper Stats</b>\n\n`;
        msg += `Trades: ${stats.closed} closed | ${stats.open_count} open\n`;
        msg += `Wins: ${stats.wins} | Losses: ${stats.losses}\n`;
        msg += `Win Rate: ${stats.closed > 0 ? ((parseInt(stats.wins) / parseInt(stats.closed)) * 100).toFixed(0) : 0}%\n`;
        msg += `Total P&L: <b>$${parseFloat(stats.total_pnl).toFixed(2)}</b>\n`;
        msg += `Avg: ${parseFloat(stats.avg_pnl_pct).toFixed(2)}%\n`;
        if (stats.best_trade) msg += `Best: $${parseFloat(stats.best_trade).toFixed(2)}`;
        if (stats.worst_trade) msg += ` | Worst: $${parseFloat(stats.worst_trade).toFixed(2)}`;
        msg += `\n\nToday: $${dailyPnl.toFixed(2)} / -$${dailyLimit} limit`;
        await ctx.replyWithHTML(msg);
      } catch (e) {
        logger.error(`/myonchainstats: ${e.message}`);
        ctx.replyWithHTML('⚠️ Could not load stats.');
      }
    });

    // --- User settings panel (inline buttons) ---
    const myCheck = (val, cur) => val === cur ? ' ✓' : '';

    const showMySettings = async (ctx, isNew = false) => {
      const uid = ctx.state?.user?.telegram_id || ctx.from?.id;
      const user = await db.getUser(uid);
      const open = await db.getOpenUserTrades(uid);
      const dailyPnl = await db.getUserDailyPnL(uid);

      const size = parseFloat(user.paper_size) || 100;
      const lev = parseInt(user.paper_leverage) || 20;
      const score = parseInt(user.onchain_min_score) || 45;
      const maxPos = parseInt(user.max_positions) || 5;
      const dailyLimit = parseFloat(user.daily_loss_limit) || 100;
      const perTrade = parseFloat(user.per_trade_loss) || 20;
      const balance = parseFloat(user.paper_balance) || 1000;
      const balEmoji = balance >= 500 ? '💰' : balance >= 100 ? '⚠️' : '🔴';
      let userDisabled;
      try {
        const raw = user.disabled_exchanges;
        const arr = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : [];
        userDisabled = new Set(Array.isArray(arr) ? arr : []);
      } catch { userDisabled = new Set(); }

      const text =
        `⚙️ <b>YOUR SETTINGS</b>\n\n` +
        `${balEmoji} <b>Balance: $${balance.toFixed(2)}</b>${balance < 100 ? ' — Low balance!' : ''}\n` +
        `📡 Signal follow: ${user.paper_follow ? '<b>✅ ON</b>' : '<b>❌ OFF</b>'} | ` +
        `🔗 Onchain: ${user.onchain_follow ? '<b>✅ ON</b>' : '<b>❌ OFF</b>'}\n` +
        `💵 Margin: <b>$${size}</b> | ⚡ Leverage: <b>${lev}x</b> | Notional: $${(size * lev).toFixed(0)}\n` +
        `🎯 Min score: <b>${score}</b> | 📊 Max pos: <b>${maxPos}</b>\n` +
        `🛡️ Daily limit: <b>$${dailyLimit}</b> | 🔒 Per-trade: <b>$${perTrade}</b>\n` +
        `🏦 Exchanges: <b>${userDisabled.size ? `${userDisabled.size} off` : 'All ON'}</b>\n` +
        `📈 Today: <b>$${dailyPnl.toFixed(2)}</b> | Open: <b>${open.length}/${maxPos}</b>\n\n` +
        `Tap any button to configure:`;

      const buttons = [
        [Markup.button.callback(`${user.paper_follow ? '✅' : '❌'} Signals`, 'my_cfg_follow'),
         Markup.button.callback(`${user.onchain_follow ? '✅' : '❌'} Onchain`, 'my_cfg_onchain')],
        [Markup.button.callback(`💵 Size: $${size}`, 'my_cfg_size'),
         Markup.button.callback(`⚡ Lev: ${lev}x`, 'my_cfg_lev')],
        [Markup.button.callback(`🛡️ Daily: $${dailyLimit}`, 'my_cfg_dailyloss'),
         Markup.button.callback(`🔒 Trade: $${perTrade}`, 'my_cfg_tradeloss')],
        [Markup.button.callback(`📊 Pos: ${maxPos}`, 'my_cfg_maxpos'),
         Markup.button.callback(`🎯 Score: ${score}`, 'my_cfg_score')],
        [Markup.button.callback(`🏦 Exchanges${userDisabled.size ? ` (${userDisabled.size} off)` : ''}`, 'my_cfg_exchanges')],
        [Markup.button.callback(`📈 Positions (${open.length})`, 'my_cfg_positions'),
         Markup.button.callback('🔄 Refresh', 'my_settings')],
      ];
      if (balance < 500) {
        buttons.push([Markup.button.callback('💳 Top Up Balance → $1,000', 'my_cfg_topup')]);
      }
      const keyboard = Markup.inlineKeyboard(buttons);

      if (isNew) {
        await ctx.replyWithHTML(text, keyboard);
      } else {
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup });
      }
    };

    this.bot.command('mysettings', async (ctx) => {
      try { await showMySettings(ctx, true); } catch (e) {
        logger.error(`/mysettings: ${e.message}`);
        ctx.replyWithHTML('⚠️ Could not load settings.');
      }
    });

    this.bot.action('my_settings', async (ctx) => {
      try { await ctx.answerCbQuery(); } catch (e) {}
      try { await showMySettings(ctx); } catch (e) { logger.error(`my_settings: ${e.message}`); }
    });

    // ── SIGNAL FOLLOW TOGGLE ──
    this.bot.action('my_cfg_follow', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const uid = ctx.from.id;
        const user = await db.getUser(uid);
        const newVal = !user.paper_follow;
        await db.setPaperFollow(uid, newVal);
        await ctx.answerCbQuery(newVal ? 'Signal follow ON' : 'Signal follow OFF').catch(() => {});
        await showMySettings(ctx);
      } catch (e) { logger.error(`my_cfg_follow: ${e.message}`); }
    });

    // ── ONCHAIN FOLLOW TOGGLE ──
    this.bot.action('my_cfg_onchain', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const uid = ctx.from.id;
        const user = await db.getUser(uid);
        const newVal = !user.onchain_follow;
        await db.setUserPaperConfig(uid, { onchainFollow: newVal });
        await showMySettings(ctx);
      } catch (e) { logger.error(`my_cfg_onchain: ${e.message}`); }
    });

    // ── SIZE ──
    this.bot.action('my_cfg_size', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const user = await db.getUser(ctx.from.id);
        const cur = parseFloat(user.paper_size) || 100;
        await ctx.editMessageText(
          `💵 <b>MARGIN PER TRADE</b>\n\n` +
          `Current: <b>$${cur}</b>\n\n` +
          `This is how much margin you risk on each trade.\nUse /setmysize for custom values.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$25${myCheck(25, cur)}`, 'my_size_25'),
             Markup.button.callback(`$50${myCheck(50, cur)}`, 'my_size_50'),
             Markup.button.callback(`$100${myCheck(100, cur)}`, 'my_size_100')],
            [Markup.button.callback(`$200${myCheck(200, cur)}`, 'my_size_200'),
             Markup.button.callback(`$500${myCheck(500, cur)}`, 'my_size_500'),
             Markup.button.callback(`$1000${myCheck(1000, cur)}`, 'my_size_1000')],
            [Markup.button.callback(`$2000${myCheck(2000, cur)}`, 'my_size_2000'),
             Markup.button.callback(`$5000${myCheck(5000, cur)}`, 'my_size_5000')],
            [Markup.button.callback('⬅️ Back', 'my_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`my_cfg_size: ${e.message}`); }
    });
    for (const size of [25, 50, 100, 200, 500, 1000, 2000, 5000]) {
      this.bot.action(`my_size_${size}`, async (ctx) => {
        try {
          await db.setUserPaperConfig(ctx.from.id, { paperSize: size });
          await ctx.answerCbQuery(`Size: $${size}`);
          await showMySettings(ctx);
        } catch (e) { logger.error(`my_size: ${e.message}`); }
      });
    }

    // ── LEVERAGE ──
    this.bot.action('my_cfg_lev', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const user = await db.getUser(ctx.from.id);
        const cur = parseInt(user.paper_leverage) || 20;
        await ctx.editMessageText(
          `⚡ <b>LEVERAGE</b>\n\n` +
          `Current: <b>${cur}x</b>\n\n` +
          `Higher leverage = bigger gains AND bigger losses.\nUse /setmyleverage for custom values.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3x${myCheck(3, cur)}`, 'my_lev_3'),
             Markup.button.callback(`5x${myCheck(5, cur)}`, 'my_lev_5'),
             Markup.button.callback(`10x${myCheck(10, cur)}`, 'my_lev_10')],
            [Markup.button.callback(`15x${myCheck(15, cur)}`, 'my_lev_15'),
             Markup.button.callback(`20x${myCheck(20, cur)}`, 'my_lev_20'),
             Markup.button.callback(`25x${myCheck(25, cur)}`, 'my_lev_25')],
            [Markup.button.callback(`30x${myCheck(30, cur)}`, 'my_lev_30'),
             Markup.button.callback(`50x${myCheck(50, cur)}`, 'my_lev_50')],
            [Markup.button.callback('⬅️ Back', 'my_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`my_cfg_lev: ${e.message}`); }
    });
    for (const lev of [3, 5, 10, 15, 20, 25, 30, 50]) {
      this.bot.action(`my_lev_${lev}`, async (ctx) => {
        try {
          await db.setUserPaperConfig(ctx.from.id, { paperLeverage: lev });
          await ctx.answerCbQuery(`Leverage: ${lev}x`);
          await showMySettings(ctx);
        } catch (e) { logger.error(`my_lev: ${e.message}`); }
      });
    }

    // ── DAILY LOSS LIMIT ──
    this.bot.action('my_cfg_dailyloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const user = await db.getUser(ctx.from.id);
        const cur = parseFloat(user.daily_loss_limit) || 100;
        await ctx.editMessageText(
          `🛡️ <b>DAILY LOSS LIMIT</b>\n\n` +
          `Current: <b>$${cur}</b>\n\n` +
          `Auto-trading stops for the day when your total paper losses hit this limit.\nUse /setmyloss for custom values.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$10${myCheck(10, cur)}`, 'my_dloss_10'),
             Markup.button.callback(`$25${myCheck(25, cur)}`, 'my_dloss_25'),
             Markup.button.callback(`$50${myCheck(50, cur)}`, 'my_dloss_50')],
            [Markup.button.callback(`$100${myCheck(100, cur)}`, 'my_dloss_100'),
             Markup.button.callback(`$200${myCheck(200, cur)}`, 'my_dloss_200'),
             Markup.button.callback(`$500${myCheck(500, cur)}`, 'my_dloss_500')],
            [Markup.button.callback('⬅️ Back', 'my_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`my_cfg_dailyloss: ${e.message}`); }
    });
    for (const loss of [10, 25, 50, 100, 200, 500]) {
      this.bot.action(`my_dloss_${loss}`, async (ctx) => {
        try {
          await db.setUserPaperConfig(ctx.from.id, { dailyLossLimit: loss });
          await ctx.answerCbQuery(`Daily limit: $${loss}`);
          await showMySettings(ctx);
        } catch (e) { logger.error(`my_dloss: ${e.message}`); }
      });
    }

    // ── PER-TRADE MAX LOSS ──
    this.bot.action('my_cfg_tradeloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const user = await db.getUser(ctx.from.id);
        const cur = parseFloat(user.per_trade_loss) || 20;
        await ctx.editMessageText(
          `🔒 <b>PER-TRADE MAX LOSS</b>\n\n` +
          `Current: <b>$${cur}</b>\n\n` +
          `Each trade is auto-closed if its unrealized loss reaches this amount.\nUse /setmymaxloss for any custom value.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$5${myCheck(5, cur)}`, 'my_tloss_5'),
             Markup.button.callback(`$10${myCheck(10, cur)}`, 'my_tloss_10'),
             Markup.button.callback(`$15${myCheck(15, cur)}`, 'my_tloss_15')],
            [Markup.button.callback(`$20${myCheck(20, cur)}`, 'my_tloss_20'),
             Markup.button.callback(`$30${myCheck(30, cur)}`, 'my_tloss_30'),
             Markup.button.callback(`$50${myCheck(50, cur)}`, 'my_tloss_50')],
            [Markup.button.callback(`$75${myCheck(75, cur)}`, 'my_tloss_75'),
             Markup.button.callback(`$100${myCheck(100, cur)}`, 'my_tloss_100')],
            [Markup.button.callback('⬅️ Back', 'my_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`my_cfg_tradeloss: ${e.message}`); }
    });
    for (const loss of [5, 10, 15, 20, 30, 50, 75, 100]) {
      this.bot.action(`my_tloss_${loss}`, async (ctx) => {
        try {
          await db.setUserPaperConfig(ctx.from.id, { perTradeLoss: loss });
          await ctx.answerCbQuery(`Max loss/trade: $${loss}`);
          await showMySettings(ctx);
        } catch (e) { logger.error(`my_tloss: ${e.message}`); }
      });
    }

    // ── MAX POSITIONS ──
    this.bot.action('my_cfg_maxpos', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const user = await db.getUser(ctx.from.id);
        const cur = parseInt(user.max_positions) || 5;
        await ctx.editMessageText(
          `📊 <b>MAX CONCURRENT POSITIONS</b>\n\n` +
          `Current: <b>${cur}</b>\n\n` +
          `Maximum number of paper trades open at the same time.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`1${myCheck(1, cur)}`, 'my_pos_1'),
             Markup.button.callback(`2${myCheck(2, cur)}`, 'my_pos_2'),
             Markup.button.callback(`3${myCheck(3, cur)}`, 'my_pos_3')],
            [Markup.button.callback(`5${myCheck(5, cur)}`, 'my_pos_5'),
             Markup.button.callback(`7${myCheck(7, cur)}`, 'my_pos_7'),
             Markup.button.callback(`10${myCheck(10, cur)}`, 'my_pos_10')],
            [Markup.button.callback('⬅️ Back', 'my_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`my_cfg_maxpos: ${e.message}`); }
    });
    for (const pos of [1, 2, 3, 5, 7, 10]) {
      this.bot.action(`my_pos_${pos}`, async (ctx) => {
        try {
          await db.setUserPaperConfig(ctx.from.id, { maxPositions: pos });
          await ctx.answerCbQuery(`Max positions: ${pos}`);
          await showMySettings(ctx);
        } catch (e) { logger.error(`my_pos: ${e.message}`); }
      });
    }

    // ── USER EXCHANGES ──
    this.bot.action('my_cfg_exchanges', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const user = await db.getUser(ctx.from.id);
        const exchanges = ['binance', 'bybit'];
        let disabled;
        try {
          const raw = user.disabled_exchanges;
          const arr = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : [];
          disabled = new Set(Array.isArray(arr) ? arr : []);
        } catch { disabled = new Set(); }
        let desc = `🏦 <b>EXCHANGE TOGGLE</b>\n\n`;
        desc += `Enable/disable exchanges for your paper trades.\nDisabled exchanges won't open new trades.\n\n`;
        for (const ex of exchanges) {
          desc += `${disabled.has(ex) ? '❌' : '✅'} <b>${ex}</b>\n`;
        }
        await ctx.editMessageText(desc, {
          parse_mode: 'HTML',
          reply_markup: Markup.inlineKeyboard([
            exchanges.map(ex =>
              Markup.button.callback(`${disabled.has(ex) ? '❌' : '✅'} ${ex}`, `my_ex_${ex}`)
            ),
            [Markup.button.callback('⬅️ Back', 'my_settings')],
          ]).reply_markup,
        });
      } catch (e) { logger.error(`my_cfg_exchanges: ${e.message}`); }
    });
    for (const exId of ['binance', 'bybit']) {
      this.bot.action(`my_ex_${exId}`, async (ctx) => {
        try {
          const user = await db.getUser(ctx.from.id);
          let arr;
          try { arr = user.disabled_exchanges ? JSON.parse(user.disabled_exchanges) : []; } catch { arr = []; }
          const disabled = new Set(Array.isArray(arr) ? arr : []);
          if (disabled.has(exId)) { disabled.delete(exId); }
          else { disabled.add(exId); }
          await db.setUserPaperConfig(ctx.from.id, { disabledExchanges: JSON.stringify([...disabled]) });
          await ctx.answerCbQuery(`${exId}: ${disabled.has(exId) ? 'disabled' : 'enabled'}`);
          await ctx.deleteMessage().catch(() => {});
          await showMySettings(ctx, true);
        } catch (e) { logger.error(`my_ex toggle: ${e.message}`); }
      });
    }

    // ── MIN ONCHAIN SCORE ──
    this.bot.action('my_cfg_score', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const user = await db.getUser(ctx.from.id);
        const cur = parseInt(user.onchain_min_score) || 45;
        await ctx.editMessageText(
          `🎯 <b>MIN ONCHAIN SCORE</b>\n\n` +
          `Current: <b>${cur}</b>\n\n` +
          `🎯 <b>30</b> — All signals (early + notable + high)\n` +
          `⚡ <b>45</b> — Notable + high conviction only\n` +
          `🔥 <b>60</b> — High conviction only (safest)\n` +
          `💎 <b>75</b> — Ultra selective\n\n` +
          `Lower = more trades, higher = fewer but stronger.\nUse /setmyscore for custom values.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`🎯 30 (all)${myCheck(30, cur)}`, 'my_score_30'),
             Markup.button.callback(`⚡ 45 (notable)${myCheck(45, cur)}`, 'my_score_45')],
            [Markup.button.callback(`🔥 60 (high)${myCheck(60, cur)}`, 'my_score_60'),
             Markup.button.callback(`💎 75 (ultra)${myCheck(75, cur)}`, 'my_score_75')],
            [Markup.button.callback('⬅️ Back', 'my_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`my_cfg_score: ${e.message}`); }
    });
    for (const score of [30, 45, 60, 75]) {
      this.bot.action(`my_score_${score}`, async (ctx) => {
        try {
          await db.setUserPaperConfig(ctx.from.id, { onchainMinScore: score });
          await ctx.answerCbQuery(`Min score: ${score}`);
          await showMySettings(ctx);
        } catch (e) { logger.error(`my_score: ${e.message}`); }
      });
    }

    // ── POSITIONS QUICK VIEW ──
    this.bot.action('my_cfg_positions', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const uid = ctx.from.id;
        const open = await db.getOpenUserTrades(uid);
        if (!open.length) {
          await ctx.editMessageText(
            `📭 <b>No open positions</b>\n\nUse /follow or /buy <SYMBOL> to start trading.`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('⬅️ Back', 'my_settings')],
            ]).reply_markup }
          );
          return;
        }
        const exchanges = this.userPaperEngine?.exchanges || this.technicalScanner?.exchanges || {};
        const { msg: posMsg, totalPnl } = await formatPositions(open, exchanges);
        const pnlColor = totalPnl >= 0 ? '🟩' : '🟥';
        let msg = `📈 <b>Open Positions (${open.length})</b>\n`;
        msg += `${pnlColor} Total: <b>$${totalPnl.toFixed(2)}</b>\n\n`;
        msg += posMsg;
        msg += `Tap ❌ to close a trade:`;

        const closeButtons = [];
        for (let i = 0; i < open.length && i < 8; i += 2) {
          const row = [];
          const t1 = open[i];
          row.push(Markup.button.callback(`❌ ${t1.symbol}`, `my_close_${t1.id}`));
          if (open[i + 1]) {
            const t2 = open[i + 1];
            row.push(Markup.button.callback(`❌ ${t2.symbol}`, `my_close_${t2.id}`));
          }
          closeButtons.push(row);
        }
        closeButtons.push([
          Markup.button.callback('🔄 Refresh', 'my_cfg_positions'),
          Markup.button.callback('⬅️ Back', 'my_settings'),
        ]);

        await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(closeButtons).reply_markup });
      } catch (e) { logger.error(`my_cfg_positions: ${e.message}`); }
    });

    this.bot.action(/^my_close_(\d+)$/, async (ctx) => {
      try {
        const tradeId = parseInt(ctx.match[1]);
        const uid = ctx.from.id;
        const open = await db.getOpenUserTrades(uid);
        const trade = open.find(t => t.id === tradeId);
        if (!trade) {
          await ctx.answerCbQuery('Trade not found or already closed');
          return;
        }
        if (!this.userPaperEngine) {
          await ctx.answerCbQuery('Paper engine not ready');
          return;
        }
        const result = await this.userPaperEngine.closeManualTrade(uid, trade.symbol);
        const closeBal = await this.userPaperEngine.getBalance(uid);
        const balStr = closeBal != null ? ` | Bal: $${closeBal.toFixed(0)}` : '';
        const emoji = result.pnlUsd >= 0 ? '✅' : '❌';
        await ctx.answerCbQuery(`${emoji} ${trade.symbol}: $${result.pnlUsd.toFixed(2)}${balStr}`);
        // Refresh the positions panel
        const remaining = await db.getOpenUserTrades(uid);
        if (!remaining.length) {
          const balLine = closeBal != null ? `\n${closeBal >= 500 ? '💰' : closeBal >= 100 ? '⚠️' : '🔴'} Balance: <b>$${closeBal.toFixed(2)}</b>` : '';
          await ctx.editMessageText(
            `${emoji} <b>Closed $${escapeHtml(trade.symbol)}</b> — P&L: $${result.pnlUsd.toFixed(2)}${balLine}\n\n📭 No more open positions.`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('⬅️ Back', 'my_settings')],
            ]).reply_markup }
          );
        } else {
          // Re-trigger the positions view with updated data
          const exchanges = this.userPaperEngine?.exchanges || this.technicalScanner?.exchanges || {};
          const { msg: posMsg, totalPnl } = await formatPositions(remaining, exchanges);
          const pnlColor = totalPnl >= 0 ? '🟩' : '🟥';
          let msg = `${emoji} Closed $${escapeHtml(trade.symbol)}: <b>$${result.pnlUsd.toFixed(2)}</b>\n\n`;
          msg += `📈 <b>Remaining (${remaining.length})</b>\n`;
          msg += `${pnlColor} Total: <b>$${totalPnl.toFixed(2)}</b>\n\n`;
          msg += posMsg;
          msg += `Tap ❌ to close a trade:`;

          const closeButtons = [];
          for (let i = 0; i < remaining.length && i < 8; i += 2) {
            const row = [];
            row.push(Markup.button.callback(`❌ ${remaining[i].symbol}`, `my_close_${remaining[i].id}`));
            if (remaining[i + 1]) row.push(Markup.button.callback(`❌ ${remaining[i + 1].symbol}`, `my_close_${remaining[i + 1].id}`));
            closeButtons.push(row);
          }
          closeButtons.push([
            Markup.button.callback('🔄 Refresh', 'my_cfg_positions'),
            Markup.button.callback('⬅️ Back', 'my_settings'),
          ]);
          await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(closeButtons).reply_markup });
        }
      } catch (e) {
        logger.error(`my_close: ${e.message}`);
        await ctx.answerCbQuery(`Error: ${e.message}`).catch(() => {});
      }
    });

    this.bot.action('my_cfg_topup', async (ctx) => {
      try {
        const uid = ctx.from.id;
        await db.setUserPaperConfig(uid, { paperBalance: 1000 });
        await ctx.answerCbQuery('Balance topped up to $1,000!', { show_alert: true });
        await showMySettings(ctx);
      } catch (e) {
        logger.error(`my_cfg_topup: ${e.message}`);
        await ctx.answerCbQuery(`Error: ${e.message}`).catch(() => {});
      }
    });

    // ---------- Admin: user management ----------

    this.bot.command('users', async (ctx) => {
      const users = await db.listUsers();
      let msg = `<b>👥 Bot Users</b>\n\n`;
      for (const u of users.slice(0, 25)) {
        const badge = u.role === 'admin' ? '👑' : u.status === 'active' ? '✅' : u.status === 'pending' ? '⏳' : '🚫';
        msg += `${badge} @${escapeHtml(u.username || String(u.telegram_id))} <code>${u.telegram_id}</code> [${u.status}]${u.paper_follow ? ' 📝' : ''}\n`;
      }
      msg += `\nGrant: <code>/grant &lt;id&gt;</code> | Revoke: <code>/revoke &lt;id&gt;</code>`;
      ctx.replyWithHTML(msg);
    });

    this.bot.command('grant', async (ctx) => {
      const parts = ctx.message.text.split(/\s+/);
      const id = parseInt(parts[1]);
      if (isNaN(id)) return ctx.replyWithHTML(`Usage: <code>/grant &lt;telegram_id&gt;</code>`);
      const user = await db.grantUser(id, ctx.state.user.telegram_id);
      if (!user) return ctx.replyWithHTML(`❌ No user <code>${id}</code> found. They must message the bot first.`);
      try {
        await this.bot.telegram.sendMessage(id,
          `✅ <b>Access Approved!</b>\n\n` +
          `You can now paper trade with the same setup as the bot!\n\n` +
          `/guide — How to get started\n` +
          `/follow — Auto-trade every signal\n` +
          `/buy BTC — Manual paper long\n` +
          `/setmysize — Set your margin\n` +
          `/setmyleverage — Set your leverage\n` +
          `/mypositions — View open trades\n` +
          `/mypnl — Your P&L history`);
      } catch (e) { logger.warn(`Grant notify failed for ${id}: ${e.message}`); }
      ctx.replyWithHTML(`✅ Granted access to <code>${id}</code>.`);
    });

    this.bot.command('revoke', async (ctx) => {
      const parts = ctx.message.text.split(/\s+/);
      const id = parseInt(parts[1]);
      if (isNaN(id)) return ctx.replyWithHTML(`Usage: <code>/revoke &lt;telegram_id&gt;</code>`);
      if (id === ctx.state.user.telegram_id) return ctx.replyWithHTML(`🚫 You can't revoke yourself.`);
      await db.revokeUser(id);
      ctx.replyWithHTML(`🚫 Revoked access for <code>${id}</code>.`);
    });

    this.bot.command('signals', async (ctx) => {
      try {
        const signals = await db.getActiveSignals();
        if (!signals.length) return ctx.reply('No active signals right now. Stay patient.');

        let msg = '📡 <b>ACTIVE SIGNALS</b>\n\n';
        for (const s of signals.slice(0, 5)) {
          const dir = s.direction === 'long' ? '🟢' : '🔴';
          msg += `${dir} <b>$${s.symbol}</b> (${s.exchange}) — ${s.type}\n`;
          msg += `   Entry: $${s.entry_low} - $${s.entry_high}\n`;
          msg += `   TP1: $${s.tp1} | SL: $${s.stop_loss}\n`;
          msg += `   ${escapeHtml(s.catalyst)}\n\n`;
        }
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Error fetching signals.');
        logger.error(`/signals error: ${err.message}`);
      }
    });

    this.bot.command('scan', async (ctx) => {
      ctx.reply('🔍 Scanning markets... this may take 30-60 seconds.');
      try {
        const results = await this.technicalScanner.scanAll();
        const msg = formatScanResult(results);
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Scan failed. Check logs.');
        logger.error(`/scan error: ${err.message}`);
      }
    });

    this.bot.command('trending', async (ctx) => {
      ctx.reply('🔍 Checking social sentiment...');
      try {
        const tokens = await this.socialScanner.scanTrending();
        const msg = this.socialScanner.formatTrending(tokens);
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Social scan failed.');
        logger.error(`/trending error: ${err.message}`);
      }
    });

    this.bot.command('funding', async (ctx) => {
      ctx.reply('🔍 Checking funding rates...');
      try {
        let allOpps = [];
        for (const [id, ex] of Object.entries(this.technicalScanner.exchanges)) {
          const opps = await this.technicalScanner.findFundingRateExtremes(ex, id);
          allOpps = allOpps.concat(opps);
        }

        if (!allOpps.length) return ctx.reply('No extreme funding rates found.');

        let msg = '📉 <b>FUNDING RATE EXTREMES</b>\n\n';
        for (const o of allOpps.slice(0, 15)) {
          const sym = o.symbol.replace('/USDT:USDT', '');
          const dir = o.direction === 'long' ? '🟢' : '🔴';
          msg += `${dir} <b>${sym}</b> (${o.exchange}) — ${o.reason}\n`;
        }
        msg += '\n<i>Extreme funding = potential mean reversion opportunity</i>';
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Funding check failed.');
        logger.error(`/funding error: ${err.message}`);
      }
    });

    this.bot.command('stats', async (ctx) => {
      try {
        const stats = await db.getSignalStats();
        ctx.replyWithHTML(
          `📊 <b>SIGNAL PERFORMANCE</b>\n\n` +
          `Total Signals: ${stats.total}\n` +
          `TP1 Hit: ${stats.tp1Hit} (${stats.winRate}%)\n` +
          `TP2 Hit: ${stats.tp2Hit}\n` +
          `SL Hit: ${stats.slHit}\n` +
          `Win Rate: ${stats.winRate}%`
        );
      } catch (err) {
        ctx.reply('Error fetching stats.');
      }
    });

    this.bot.command('alertperf', async (ctx) => {
      try {
        const days = parseInt(ctx.message.text.split(' ')[1]) || 7;
        const [overall, bySymbol] = await Promise.all([
          db.getAlertPerformance(['ONCHAIN', 'FLOW', 'OI_SPIKE', 'SUPPLY_MOVE'], days),
          db.getAlertPerformanceBySymbol(['ONCHAIN', 'FLOW', 'OI_SPIKE', 'SUPPLY_MOVE'], days, 10),
        ]);

        if (!overall.length) {
          return ctx.replyWithHTML('No alert performance data yet. Check back in a few hours.');
        }

        let msg = `<b>ALERT PERFORMANCE</b> (last ${days}d)\n\n`;
        for (const r of overall) {
          msg += `<b>${r.alert_type}</b> (${r.total} alerts, avg score ${r.avg_score || '—'})\n`;
          msg += `  15m: ${r.avg_pnl_15m ?? '—'}% (${r.win_15m_pct ?? '—'}% win)\n`;
          msg += `  30m: ${r.avg_pnl_30m ?? '—'}% (${r.win_30m_pct ?? '—'}% win)\n`;
          msg += `  1h: ${r.avg_pnl_1h ?? '—'}% (${r.win_1h_pct ?? '—'}% win)\n`;
          msg += `  4h: ${r.avg_pnl_4h ?? '—'}% (${r.win_4h_pct ?? '—'}% win)\n`;
          msg += `  24h: ${r.avg_pnl_24h ?? '—'}% (${r.win_24h_pct ?? '—'}% win)\n`;
          msg += `  Peak: best ${r.avg_best_pnl ?? '—'}% / worst ${r.avg_worst_pnl ?? '—'}%\n`;
          if (r.tp1_hits > 0 || r.sl_hits > 0) {
            msg += `  TP1: ${r.tp1_hits} | TP2: ${r.tp2_hits} | TP3: ${r.tp3_hits} | SL: ${r.sl_hits}\n`;
          }
          if (r.with_flow > 0) {
            msg += `  Flow alerts: ${r.with_flow} (4h: ${r.flow_avg_4h ?? '—'}%) vs no-flow (4h: ${r.noflow_avg_4h ?? '—'}%)\n`;
          }
          msg += `  Invalidated: ${r.invalidated}\n\n`;
        }

        if (bySymbol.length) {
          msg += `<b>BY SYMBOL (4h)</b>\n`;
          for (const r of bySymbol) {
            const icon = (r.avg_4h ?? 0) > 0 ? '+' : '';
            const flow = r.with_flow > 0 ? ' [F]' : '';
            const tp = r.tp1_hits > 0 ? ` TP1:${r.tp1_hits}` : '';
            const sl = r.sl_hits > 0 ? ` SL:${r.sl_hits}` : '';
            msg += `${(r.avg_4h ?? 0) > 0 ? '🟢' : '🔴'} <code>${r.symbol}</code> 15m:${r.avg_15m ?? '—'}% 30m:${r.avg_30m ?? '—'}% 4h:${icon}${r.avg_4h ?? '—'}%${flow}${tp}${sl} (${r.alerts})\n`;
          }
        }

        ctx.replyWithHTML(msg);
      } catch (err) {
        logger.error(`alertperf error: ${err.message}`);
        ctx.reply('Error fetching alert performance.');
      }
    });

    this.bot.command('intel', async (ctx) => {
      ctx.reply('🔍 Gathering market intelligence... this takes 15-30 seconds.');
      try {
        const [overview, stablecoins, dexMovers] = await Promise.all([
          this.marketIntel.getMarketOverview(),
          this.marketIntel.getStablecoinFlows(),
          this.marketIntel.getDexTopMovers(),
        ]);

        let oiData = [];
        let lsRatio = [];
        // Get OI from first available exchange, funding from all
        const exchangeEntries = Object.entries(this.technicalScanner.exchanges);
        if (exchangeEntries.length) {
          const [firstId] = exchangeEntries[0];
          oiData = await this.marketIntel.getOpenInterest(firstId);

          for (const [id] of exchangeEntries) {
            const ls = await this.marketIntel.getLongShortRatio(id);
            lsRatio = lsRatio.concat(ls);
          }
        }

        const msg = this.marketIntel.formatMarketBrief(overview, oiData, stablecoins, dexMovers, lsRatio);
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Intel report failed. Check logs.');
        logger.error(`/intel error: ${err.message}`);
      }
    });

    this.bot.command('dex', async (ctx) => {
      ctx.reply('🔍 Scanning DEX for trending tokens...');
      try {
        const movers = await this.marketIntel.getDexTopMovers();
        if (!movers.length) return ctx.reply('No significant DEX movers found right now.');

        let msg = '🔥 <b>DEX TOP MOVERS</b>\n<i>Tokens pumping on-chain before CEX listings</i>\n\n';
        for (const d of movers.slice(0, 10)) {
          const vol = d.volume24h > 1e6 ? `$${(d.volume24h / 1e6).toFixed(1)}M` : `$${(d.volume24h / 1e3).toFixed(0)}K`;
          const buy = d.buyRatio ? ` | ${d.buyRatio}% buys` : '';
          msg += `🔥 <b>${escapeHtml(d.symbol)}</b> (${d.chain})\n`;
          msg += `   +${d.priceChange24h.toFixed(0)}% (1h: ${d.priceChange1h > 0 ? '+' : ''}${d.priceChange1h.toFixed(0)}%) | Vol: ${vol}${buy}\n\n`;
        }
        msg += '⚡ <i>DEX pumps often precede CEX listings — watch for announcements</i>';
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('DEX scan failed.');
        logger.error(`/dex error: ${err.message}`);
      }
    });

    this.bot.command('review', async (ctx) => {
      try {
        const all = await db.getAllSignals(30);
        if (!all.length) return ctx.reply('No signals recorded yet.');

        const stats = await db.getSignalStats();
        let msg = `📋 <b>SIGNAL REVIEW</b>\n\n`;
        msg += `<b>Overall:</b> ${stats.total} signals | Win Rate: ${stats.winRate}%\n`;
        msg += `TP1: ${stats.tp1Hit} | TP2: ${stats.tp2Hit} | SL: ${stats.slHit}\n\n`;
        msg += `<b>Recent Signals:</b>\n`;

        for (const s of all.slice(0, 15)) {
          const dir = s.direction === 'long' ? '🟢' : '🔴';
          let status = '⏳ Active';
          if (s.hit_sl) status = '🔴 SL Hit';
          else if (s.hit_tp3) status = '🏆 TP3';
          else if (s.hit_tp2) status = '✅✅ TP2';
          else if (s.hit_tp1) status = '✅ TP1';
          else if (s.closed_at) status = '⏰ Expired';

          const date = new Date(s.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
          msg += `${dir} <b>$${s.symbol}</b> ${s.type} | ${status} | ${date}\n`;
          msg += `   Entry: $${s.current_price} → TP1: $${s.tp1}\n`;
        }

        msg += `\n<i>Use /stats for detailed performance metrics</i>`;
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Error fetching review data.');
        logger.error(`/review error: ${err.message}`);
      }
    });

    this.bot.command('analyse', async (ctx) => {
      const args = ctx.message.text.split(' ').slice(1);
      const days = parseInt(args[0]) || 7;
      ctx.reply(`📊 Analysing ${days} days of data... this may take a moment.`);

      try {
        const data = await db.getAnalysisData(days);

        let msg = `📊 <b>FULL ANALYSIS REPORT (${data.period})</b>\n\n`;

        // Signal Performance
        msg += `<b>═══ SIGNAL PERFORMANCE ═══</b>\n`;
        msg += `Total Signals: ${data.signals.total}\n`;
        for (const [type, stats] of Object.entries(data.signals.byType)) {
          const wr = stats.total > 0 ? ((stats.tp1 / stats.total) * 100).toFixed(0) : '0';
          msg += `\n<b>${type}:</b> ${stats.total} signals\n`;
          msg += `  TP1: ${stats.tp1} | TP2: ${stats.tp2} | TP3: ${stats.tp3} | SL: ${stats.sl}\n`;
          msg += `  Win Rate: ${wr}%\n`;
        }

        // OI Analysis
        msg += `\n<b>═══ OPEN INTEREST DATA ═══</b>\n`;
        msg += `OI Snapshots: ${data.oi.total}\n`;
        if (data.oi.snapshots.length) {
          const topOI = {};
          for (const snap of data.oi.snapshots) {
            if (!topOI[snap.symbol]) topOI[snap.symbol] = [];
            topOI[snap.symbol].push(snap);
          }
          const sorted = Object.entries(topOI).sort((a, b) => b[1].length - a[1].length).slice(0, 5);
          for (const [sym, snaps] of sorted) {
            const avgChange = (snaps.reduce((a, s) => a + s.oi_change, 0) / snaps.length).toFixed(1);
            msg += `  ${escapeHtml(sym)}: ${snaps.length} shifts, avg ${avgChange}% OI change\n`;
          }
        }

        // DEX Analysis
        msg += `\n<b>═══ DEX ACTIVITY ═══</b>\n`;
        msg += `DEX Alerts: ${data.dex.total}\n`;
        if (data.dex.convertedToCex.length) {
          msg += `DEX→CEX Conversions: ${data.dex.convertedToCex.join(', ')}\n`;
          msg += `<i>(Tokens spotted on DEX that later appeared in our signals)</i>\n`;
        }

        // Most Active Tokens
        if (data.alertLog.length) {
          msg += `\n<b>═══ MOST ACTIVE TOKENS ═══</b>\n`;
          for (const t of data.alertLog.slice(0, 8)) {
            msg += `  ${escapeHtml(t.symbol || 'N/A')}: ${t.count} alerts (${t.alert_type})\n`;
          }
        }

        // Market Trend
        if (data.briefs.mcapTrend) {
          msg += `\n<b>═══ MARKET TREND ═══</b>\n`;
          msg += `Total Mcap Change: ${data.briefs.mcapTrend > 0 ? '+' : ''}${data.briefs.mcapTrend}%\n`;
          msg += `Intel Briefs Collected: ${data.briefs.count}\n`;
        }

        // Recommendations
        msg += `\n<b>═══ INSIGHTS ═══</b>\n`;
        const totalSignals = data.signals.total;
        if (totalSignals > 0) {
          const bestType = Object.entries(data.signals.byType)
            .map(([type, s]) => ({ type, wr: s.total > 0 ? s.tp1 / s.total : 0 }))
            .sort((a, b) => b.wr - a.wr)[0];
          const worstType = Object.entries(data.signals.byType)
            .map(([type, s]) => ({ type, wr: s.total > 0 ? s.tp1 / s.total : 0, sl: s.sl }))
            .sort((a, b) => a.wr - b.wr)[0];

          if (bestType) msg += `Best performing: <b>${bestType.type}</b> (${(bestType.wr * 100).toFixed(0)}% win rate)\n`;
          if (worstType && worstType.type !== bestType?.type) msg += `Needs improvement: <b>${worstType.type}</b> (${(worstType.wr * 100).toFixed(0)}% win rate)\n`;
        }
        if (data.dex.convertedToCex.length) {
          msg += `DEX scanner is catching pre-CEX movers ✅\n`;
        }

        msg += `\n<i>Run /analyse 14 for 14-day analysis, /analyse 30 for monthly</i>`;
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Analysis failed. Make sure there is enough data collected.');
        logger.error(`/analyse error: ${err.message}`);
      }
    });

    // === TRADE COMMANDS ===

    this.bot.command('trade', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const te = this.tradeExecutor;
      const balance = await te.getBalance();
      const sizeDisplay = te.riskPct > 0
        ? `${te.riskPct}% of balance ($${(balance * te.riskPct / 100).toFixed(2)})`
        : `$${te.maxPositionSize} (fixed)`;
      ctx.replyWithHTML(
        `🤖 <b>AUTO-TRADING STATUS</b>\n\n` +
        `Mode: <b>${te.mode.toUpperCase()}</b> ${te.mode === 'paper' ? '📝' : '💰'}\n` +
        `Status: ${te.enabled ? '✅ ENABLED' : '❌ DISABLED'}\n` +
        `Balance: $${balance.toFixed(2)}\n` +
        `Position Size: ${sizeDisplay}\n` +
        `Leverage: ${te.defaultLeverage}x${te.dynamicLeverage ? ' (dynamic)' : ''}\n` +
        `Max Positions: ${te.maxConcurrentPositions}\n` +
        `Min Confidence: ${te.minConfidence}/5\n` +
        `Daily Loss Limit: $${te.maxDailyLoss}\n` +
        `Per-Trade Loss Cap: ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}\n` +
        `Signal Filter: ${te.signalFilter.size > 0 ? [...te.signalFilter].join(', ') : 'All'}\n` +
        `Today P&L: $${te.dailyPnL.toFixed(2)}\n\n` +
        `<b>Commands:</b>\n` +
        `/risk — Risk management panel\n` +
        `/positions — Open positions\n` +
        `/pnl — Performance stats\n` +
        `/balance — View/set balance\n` +
        `/trademode paper|live — Switch mode\n` +
        `/stop — Kill switch`
      );
    });

    this.bot.command('positions', async (ctx) => {
      try {
        const trades = await db.getOpenTrades();
        if (!trades.length) return ctx.reply('No open positions.');
        let msg = `📊 <b>OPEN POSITIONS</b> (${trades.length})\n\n`;
        for (const t of trades) {
          const dir = t.direction === 'long' ? '🟢' : '🔴';
          const modeTag = t.mode === 'paper' ? '📝' : '💰';
          const dcaStatus = t.dca_filled_3 ? '3/3' : t.dca_filled_2 ? '2/3' : '1/3';
          const slTrailed = t.original_stop_loss && t.stop_loss !== t.original_stop_loss;
          const kind = strategyTag(t);
          msg += `${modeTag} ${dir} <b>$${t.symbol}</b> (${t.exchange})${kind ? ` · ${kind}` : ''}\n`;
          msg += `   Entry: $${t.entry_price} | Size: $${t.position_size} (${t.leverage}x) | DCA: ${dcaStatus}\n`;
          msg += `   TP1: $${t.tp1}${t.hit_tp1 ? ' ✅' : ''} | TP2: $${t.tp2}${t.hit_tp2 ? ' ✅' : ''} | TP3: $${t.tp3}${t.hit_tp3 ? ' ✅' : ''}${t.tp4 ? ` | TP4: $${t.tp4}` : ''}\n`;
          msg += `   SL: $${t.stop_loss}${slTrailed ? ' 🔒 (trailed)' : ''}${t.invalidation ? ` | Inv: $${t.invalidation}` : ''}\n\n`;
        }
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Error fetching positions.');
      }
    });

    this.bot.command('pnl', async (ctx) => {
      try {
        const stats = await db.getTradeStats();
        if (!stats.length) return ctx.reply('No trade data yet.');
        let msg = `💰 <b>TRADE PERFORMANCE</b>\n\n`;
        for (const s of stats) {
          const modeTag = s.mode === 'paper' ? '📝 PAPER' : '💰 LIVE';
          msg += `<b>${modeTag}</b>\n`;
          msg += `Total: ${s.total} | Open: ${s.open} | Closed: ${s.closed}\n`;
          msg += `Wins: ${s.wins} | Full Wins (TP4): ${s.full_wins} | Losses: ${s.losses}\n`;
          msg += `Invalidated: ${s.invalidated || 0} | Expired: ${s.expired || 0}\n`;
          msg += `Win Rate: ${s.closed > 0 ? ((s.wins / s.closed) * 100).toFixed(1) : '0'}%\n`;
          msg += `Total P&L: $${parseFloat(s.total_pnl).toFixed(2)}\n`;
          msg += `Avg P&L: ${parseFloat(s.avg_pnl_pct).toFixed(2)}%\n`;
          msg += `Best: $${parseFloat(s.best_trade || 0).toFixed(2)} | Worst: $${parseFloat(s.worst_trade || 0).toFixed(2)}\n\n`;
        }
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Error fetching trade stats.');
      }
    });

    this.bot.command('stop', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      ctx.reply('🛑 KILL SWITCH — closing all positions...');
      try {
        const count = await this.tradeExecutor.closeAllPositions();
        this.tradeExecutor.enabled = false;
        this.tradeExecutor.saveConfig();
        ctx.replyWithHTML(`🛑 <b>ALL POSITIONS CLOSED</b>\n\n${count} position(s) closed.\nAuto-trading DISABLED.\n\nUse /trademode paper or /trademode live to re-enable.`);
      } catch (err) {
        ctx.reply('Error closing positions.');
      }
    });

    this.bot.command('trademode', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const mode = args[0]?.toLowerCase();
      if (mode === 'paper' || mode === 'live') {
        this.tradeExecutor.mode = mode;
        this.tradeExecutor.enabled = true;
        this.tradeExecutor.saveConfig();
        ctx.replyWithHTML(`✅ Trading mode set to <b>${mode.toUpperCase()}</b>\nAuto-trading ENABLED.${mode === 'live' ? '\n\n⚠️ <b>WARNING: Real funds will be used!</b>' : ''}`);
      } else {
        ctx.reply('Usage: /trademode paper or /trademode live');
      }
    });

    this.bot.command('setsize', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const size = parseFloat(args[0]);
      if (!size || size < 5 || size > 10000) return ctx.reply('Usage: /setsize <amount in USDT>\nExample: /setsize 100\nRange: $5 - $10,000');
      this.tradeExecutor.maxPositionSize = size;
      this.tradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Position size set to <b>$${size}</b> per trade.${this.tradeExecutor.riskPct > 0 ? '\n⚠️ Risk-based sizing is active — fixed size is used as max cap.' : ''}`);
    });

    this.bot.command('setleverage', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const lev = parseInt(args[0]);
      if (!lev || lev < 1 || lev > 50) return ctx.reply('Usage: /setleverage <1-50>\nExample: /setleverage 10');
      this.tradeExecutor.defaultLeverage = lev;
      this.tradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Default leverage set to <b>${lev}x</b>${this.tradeExecutor.dynamicLeverage ? '\nDynamic leverage is ON — actual leverage scales with confidence.' : ''}`);
    });

    this.bot.command('setloss', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const loss = parseFloat(args[0]);
      if (!loss || loss < 10 || loss > 50000) return ctx.reply('Usage: /setloss <daily limit in USDT>\nExample: /setloss 500');
      this.tradeExecutor.maxDailyLoss = loss;
      this.tradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Daily loss limit set to <b>$${loss}</b>`);
    });

    this.bot.command('setmaxloss', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const loss = parseFloat(args[0]);
      if (args[0] === '0' || args[0] === 'off') {
        this.tradeExecutor.maxLossPerTrade = 0;
        this.tradeExecutor.saveConfig();
        return ctx.replyWithHTML('✅ Per-trade loss cap <b>disabled</b>.');
      }
      if (!loss || loss < 1 || loss > 10000) return ctx.reply('Usage: /setmaxloss <max USDT loss per trade>\nExample: /setmaxloss 25\nUse /setmaxloss 0 to disable');
      this.tradeExecutor.maxLossPerTrade = loss;
      this.tradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Max loss per trade capped at <b>$${loss}</b>`);
    });

    this.bot.command('setpositions', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const max = parseInt(args[0]);
      if (!max || max < 1 || max > 20) return ctx.reply('Usage: /setpositions <1-20>\nExample: /setpositions 3');
      this.tradeExecutor.maxConcurrentPositions = max;
      this.tradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Max concurrent positions set to <b>${max}</b>`);
    });

    this.bot.command('setconfidence', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const conf = parseInt(args[0]);
      if (!conf || conf < 1 || conf > 5) return ctx.reply('Usage: /setconfidence <1-5>\nExample: /setconfidence 4\n\n1 = trade everything\n5 = only highest conviction');
      this.tradeExecutor.minConfidence = conf;
      this.tradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Minimum confidence set to <b>${conf}/5</b> ${'⭐'.repeat(conf)}`);
    });

    this.bot.command('risk', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      if (!args.length) {
        const te = this.tradeExecutor;
        const balance = await te.getBalance();
        return ctx.replyWithHTML(
          `📊 <b>RISK MANAGEMENT</b>\n\n` +
          `<b>Sizing:</b> ${te.riskPct > 0 ? `${te.riskPct}% of balance ($${(balance * te.riskPct / 100).toFixed(2)}/trade)` : `Fixed $${te.maxPositionSize}/trade`}\n` +
          `<b>Balance:</b> $${balance.toFixed(2)} (${te.mode})\n` +
          `<b>Leverage:</b> ${te.defaultLeverage}x${te.dynamicLeverage ? ' (dynamic by confidence)' : ' (fixed)'}\n` +
          `<b>Daily Loss Limit:</b> $${te.maxDailyLoss} (used: $${Math.abs(Math.min(0, te.dailyPnL)).toFixed(2)})\n` +
          `<b>Per-Trade Loss Cap:</b> ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}\n` +
          `<b>Max Positions:</b> ${te.maxConcurrentPositions}\n` +
          `<b>Min Confidence:</b> ${te.minConfidence}/5\n` +
          `<b>Signal Filter:</b> ${te.signalFilter.size > 0 ? [...te.signalFilter].join(', ') : 'All types'}\n\n` +
          `<b>Commands:</b>\n` +
          `/risk <pct> — Set risk % of balance per trade\n` +
          `/risk off — Switch to fixed size mode\n` +
          `/setsize — Fixed position size\n` +
          `/setleverage — Default leverage\n` +
          `/dynlev on|off — Dynamic leverage by confidence\n` +
          `/setloss — Daily loss limit\n` +
          `/setmaxloss — Max loss per single trade\n` +
          `/setpositions — Max concurrent positions\n` +
          `/setconfidence — Min signal confidence\n` +
          `/filter — Signal type filter`
        );
      }
      if (args[0] === 'off') {
        this.tradeExecutor.riskPct = 0;
        this.tradeExecutor.saveConfig();
        return ctx.replyWithHTML(`✅ Risk-based sizing <b>disabled</b>. Using fixed $${this.tradeExecutor.maxPositionSize}/trade.`);
      }
      const pct = parseFloat(args[0]);
      if (!pct || pct < 0.1 || pct > 10) return ctx.reply('Usage: /risk <0.1 - 10>\nExample: /risk 2 (risk 2% of balance per trade)\nUse /risk off for fixed sizing');
      this.tradeExecutor.riskPct = pct;
      this.tradeExecutor.saveConfig();
      const balance = await this.tradeExecutor.getBalance();
      ctx.replyWithHTML(`✅ Risk-based sizing set to <b>${pct}%</b> of balance\nCurrent balance: $${balance.toFixed(2)} → $${(balance * pct / 100).toFixed(2)}/trade`);
    });

    this.bot.command('dynlev', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      if (args[0] === 'on') {
        this.tradeExecutor.dynamicLeverage = true;
        this.tradeExecutor.saveConfig();
        ctx.replyWithHTML('✅ Dynamic leverage <b>ON</b>\n\nConf 5: 2x base | Conf 4: 1x base | Conf 3: 0.6x base');
      } else if (args[0] === 'off') {
        this.tradeExecutor.dynamicLeverage = false;
        this.tradeExecutor.saveConfig();
        ctx.replyWithHTML(`✅ Dynamic leverage <b>OFF</b> — fixed at ${this.tradeExecutor.defaultLeverage}x`);
      } else {
        ctx.reply('Usage: /dynlev on or /dynlev off');
      }
    });

    this.bot.command('filter', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      if (!args.length) {
        const current = this.tradeExecutor.signalFilter.size > 0
          ? [...this.tradeExecutor.signalFilter].join(', ')
          : 'All types (no filter)';
        return ctx.replyWithHTML(
          `🔍 <b>Signal Filter:</b> ${current}\n\n` +
          `<b>Available types:</b>\nBREAKOUT, VOLUME_SPIKE, LISTING, FUNDING_SHORT, ZONE_ENTRY\n\n` +
          `Usage:\n/filter BREAKOUT,VOLUME_SPIKE — Only trade these\n/filter off — Trade all types`
        );
      }
      if (args[0] === 'off' || args[0] === 'all') {
        this.tradeExecutor.signalFilter.clear();
        this.tradeExecutor.saveConfig();
        return ctx.replyWithHTML('✅ Signal filter <b>cleared</b> — trading all signal types.');
      }
      const types = args[0].toUpperCase().split(',').map(t => t.trim()).filter(Boolean);
      this.tradeExecutor.signalFilter = new Set(types);
      this.tradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Signal filter set: <b>${types.join(', ')}</b>\nOnly these signal types will trigger trades.`);
    });

    this.bot.command('balance', async (ctx) => {
      if (!this.tradeExecutor) return ctx.reply('Trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      if (args.length && this.tradeExecutor.mode === 'paper') {
        const bal = parseFloat(args[0]);
        if (!bal || bal < 10) return ctx.reply('Usage: /balance <amount>\nExample: /balance 5000\nSets paper trading balance.');
        this.tradeExecutor.paperBalance = bal;
        this.tradeExecutor.saveConfig();
        return ctx.replyWithHTML(`✅ Paper balance set to <b>$${bal}</b>`);
      }
      ctx.reply('Fetching balances...');
      const balances = await this.tradeExecutor.getAllBalances();
      let msg = `💰 <b>ACCOUNT BALANCES</b>\n\n`;
      let totalFree = 0;
      for (const [id, b] of Object.entries(balances)) {
        msg += `${b.error ? '❌' : '✅'} <b>${id}</b>: $${b.free.toFixed(2)} free / $${b.total.toFixed(2)} total\n`;
        totalFree += b.free;
      }
      if (Object.keys(balances).length > 1) msg += `\n<b>Total free:</b> $${totalFree.toFixed(2)}\n`;
      msg += `\n📝 <b>Paper balance:</b> $${this.tradeExecutor.paperBalance.toFixed(2)}`;
      msg += `\n\nActive: <b>${this.tradeExecutor.mode.toUpperCase()}</b>`;
      ctx.replyWithHTML(msg);
    });



    // === ONCHAIN AUTO-TRADE COMMANDS ===

    this.bot.command('onchaintrade', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Onchain trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const mode = args[0]?.toLowerCase();
      if (mode === 'on' || mode === 'paper' || mode === 'live') {
        if (mode === 'on') {
          this.onchainTradeExecutor.enabled = true;
        } else {
          this.onchainTradeExecutor.mode = mode;
          this.onchainTradeExecutor.enabled = true;
        }
        this.onchainTradeExecutor.saveConfig();
        ctx.replyWithHTML(`✅ Onchain trading: <b>${this.onchainTradeExecutor.mode.toUpperCase()}</b> | ${this.onchainTradeExecutor.enabled ? 'ON' : 'OFF'}${mode === 'live' ? '\n\n⚠️ Real funds will be used!' : ''}`);
      } else if (mode === 'off') {
        this.onchainTradeExecutor.enabled = false;
        this.onchainTradeExecutor.saveConfig();
        ctx.replyWithHTML('❌ Onchain auto-trading <b>disabled</b>.');
      } else {
        // Show full inline settings panel
        const te = this.onchainTradeExecutor;
        await te.recalcDailyPnL?.();
        const openTrades = await db.getOpenTrades('onchain').catch(() => []);
        const text =
          `🔗 <b>ONCHAIN SETTINGS</b>\n\n` +
          `${te.mode === 'paper' ? '📝' : '💰'} Mode: <b>${te.mode.toUpperCase()}</b> | ${te.enabled ? '✅ ON' : '❌ OFF'}\n` +
          `💵 Size: <b>$${te.maxPositionSize}</b>/trade\n` +
          `⚡ Leverage: <b>${te.defaultLeverage}x</b>\n` +
          `🛡️ Daily Loss: <b>$${te.maxDailyLoss}</b> | Per-Trade: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n` +
          `📊 Max Positions: <b>${te.maxConcurrentPositions}</b>\n` +
          `🎯 Score: <b>L:${ocScoreLabel(te)}-${te.maxOcScore || 69} | S:${te.minShortScore || 70}+</b>\n` +
          `📈 Today P&L: <b>$${te.dailyPnL.toFixed(2)}</b>\n` +
          `📋 Open: <b>${openTrades.length}/${te.maxConcurrentPositions}</b>\n\n` +
          `Tap any button to configure:`;

        const keyboard = Markup.inlineKeyboard([
          [Markup.button.callback(`${te.mode === 'paper' ? '📝' : '🔴'} Mode: ${te.mode.toUpperCase()}`, 'oc_cfg_mode'),
           Markup.button.callback(`${te.enabled ? '✅ ON' : '⛔ OFF'}`, 'oc_cfg_toggle')],
          [Markup.button.callback(`💵 Size: $${te.maxPositionSize}`, 'oc_cfg_size'),
           Markup.button.callback(`⚡ Lev: ${te.defaultLeverage}x`, 'oc_cfg_lev')],
          [Markup.button.callback(`🛡️ Daily: $${te.maxDailyLoss}`, 'oc_cfg_dailyloss'),
           Markup.button.callback(`🔒 Trade: ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}`, 'oc_cfg_tradeloss')],
          [Markup.button.callback(`📊 Pos: ${te.maxConcurrentPositions}`, 'oc_cfg_maxpos'),
           Markup.button.callback(`🎯 L:${ocScoreLabel(te)}-${te.maxOcScore || 69} S:${te.minShortScore || 70}+`, 'oc_cfg_minscore')],
          [Markup.button.callback(`📋 Positions (${openTrades.length})`, 'oc_refresh'),
           Markup.button.callback(`⏳ Queued (${te.pendingEntries?.size || 0})`, 'oc_queued')],
          [Markup.button.callback('🔄 Refresh', 'oc_settings')],
          [Markup.button.callback('🛑 Close All & Stop', 'oc_closeall')],
        ]);
        ctx.replyWithHTML(text, keyboard);
      }
    });

    this.bot.command('onchainsize', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      const size = parseFloat(ctx.message.text.split(' ')[1]);
      if (!size || size < 5 || size > 10000) return ctx.reply('Usage: /onchainsize <5-10000>');
      this.onchainTradeExecutor.maxPositionSize = size;
      this.onchainTradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Onchain position size: <b>$${size}</b>`);
    });

    this.bot.command('onchainlev', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      const lev = parseInt(ctx.message.text.split(' ')[1]);
      if (!lev || lev < 1 || lev > 50) return ctx.reply('Usage: /onchainlev <1-50>');
      this.onchainTradeExecutor.defaultLeverage = lev;
      this.onchainTradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Onchain leverage: <b>${lev}x</b>`);
    });

    this.bot.command('onchainloss', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      const loss = parseFloat(ctx.message.text.split(' ')[1]);
      if (!loss || loss < 5 || loss > 50000) return ctx.reply('Usage: /onchainloss <daily limit $>');
      this.onchainTradeExecutor.maxDailyLoss = loss;
      this.onchainTradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Onchain daily loss limit: <b>$${loss}</b>`);
    });

    this.bot.command('onchainmaxloss', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      if (args[0] === '0' || args[0] === 'off') {
        this.onchainTradeExecutor.maxLossPerTrade = 0;
        this.onchainTradeExecutor.saveConfig();
        return ctx.replyWithHTML('✅ Onchain per-trade loss cap <b>disabled</b>.');
      }
      const loss = parseFloat(args[0]);
      if (!loss || loss < 1 || loss > 10000) return ctx.reply('Usage: /onchainmaxloss <$ per trade> or off');
      this.onchainTradeExecutor.maxLossPerTrade = loss;
      this.onchainTradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Onchain max loss per trade: <b>$${loss}</b>`);
    });

    this.bot.command('onchainpositions', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      const max = parseInt(ctx.message.text.split(' ')[1]);
      if (!max || max < 1 || max > 10) return ctx.reply('Usage: /onchainpositions <1-10>');
      this.onchainTradeExecutor.maxConcurrentPositions = max;
      this.onchainTradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Onchain max positions: <b>${max}</b>`);
    });

    this.bot.command('onchainminscore', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      const score = parseInt(ctx.message.text.split(' ')[1]);
      if (!score || score < 30 || score > 100) return ctx.reply('Usage: /onchainminscore <30-100>\n45 = most signals, 60 = high conviction only');
      const conf = score >= 60 ? 5 : score >= 45 ? 4 : 3;
      this.onchainTradeExecutor.minConfidence = conf;
      this.onchainTradeExecutor.saveConfig();
      ctx.replyWithHTML(`✅ Onchain min score: <b>${score}+</b> (confidence ${conf}/5)`);
    });

    this.bot.command('onchainstats', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      try {
        const te = this.onchainTradeExecutor;
        const balance = await te.getBalance();
        const openTrades = await db.getOpenTrades('onchain');
        let msg = `🔗 <b>ONCHAIN TRADING STATS</b>\n\n`;
        msg += `Mode: ${te.mode.toUpperCase()} | ${te.enabled ? 'ON' : 'OFF'}\n`;
        msg += `Balance: $${balance.toFixed(2)} | Size: $${te.maxPositionSize} | ${te.defaultLeverage}x\n`;
        msg += `Today P&L: $${te.dailyPnL.toFixed(2)} / -$${te.maxDailyLoss} limit\n`;
        msg += `Open positions: ${openTrades.length}/${te.maxConcurrentPositions}\n\n`;
        if (openTrades.length) {
          for (const t of openTrades) {
            const dir = t.direction === 'long' ? '🟢' : '🔴';
            msg += `${dir} <b>$${t.symbol}</b> @ $${t.entry_price} (${t.leverage}x)\n`;
          }
          msg += `\nView: /onchainopen | Close: /onchainclose SYMBOL`;
        }
        ctx.replyWithHTML(msg);
      } catch (err) {
        ctx.reply('Error fetching onchain stats.');
      }
    });

    // Helper to build onchain positions message + buttons
    const buildOnchainPositionsMsg = async (exchanges) => {
      const trades = await db.getOpenTrades('onchain');
      const te = this.onchainTradeExecutor;
      if (!trades.length) {
        return {
          msg: `🔗 <b>ONCHAIN POSITIONS</b>\n\n📭 No open positions.\n\nMode: ${te.mode.toUpperCase()} | ${te.enabled ? '✅ ON' : '❌ OFF'}\nSize: $${te.maxPositionSize} | ${te.defaultLeverage}x | Max Loss: $${te.maxLossPerTrade}\nToday P&L: $${te.dailyPnL.toFixed(2)}`,
          buttons: [[Markup.button.callback('🔄 Refresh', 'oc_refresh')], [Markup.button.callback('⚙️ Settings', 'oc_settings')]],
        };
      }
      let msg = `🔗 <b>ONCHAIN POSITIONS</b> (${trades.length}/${te.maxConcurrentPositions})\n`;
      msg += `Mode: ${te.mode.toUpperCase()} | Size: $${te.maxPositionSize} | ${te.defaultLeverage}x\n`;
      msg += `Today P&L: $${te.dailyPnL.toFixed(2)}\n\n`;
      const closeButtons = [];
      for (const t of trades) {
        const dir = t.direction === 'long' ? '🟢' : '🔴';
        const modeTag = t.mode === 'paper' ? '📝' : '💰';
        const age = Math.round((Date.now() - new Date(t.created_at).getTime()) / 60000);
        const ageStr = age < 60 ? `${age}m` : `${Math.round(age / 60)}h`;
        const _d = new Date(t.created_at);
        const openTime = `${_d.getUTCDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][_d.getUTCMonth()]} ${String(_d.getUTCHours()).padStart(2,'0')}:${String(_d.getUTCMinutes()).padStart(2,'0')}`;
        const slTrailed = t.original_stop_loss && t.stop_loss !== t.original_stop_loss;
        // Fetch current price for live PnL
        let pnlStr = '';
        try {
          const ex = exchanges?.[t.exchange];
          if (ex) {
            const pair = `${t.symbol}/USDT:USDT`;
            if (ex.markets?.[pair]) {
              const ticker = await ex.fetchTicker(pair);
              const cp = ticker.last;
              const isLong = t.direction === 'long';
              const pnlPct = isLong ? ((cp - t.entry_price) / t.entry_price) * 100 : ((t.entry_price - cp) / t.entry_price) * 100;
              const pnlUsd = (pnlPct / 100) * t.position_size;
              const pnlEmoji = pnlUsd >= 0 ? '🟢' : '🔴';
              pnlStr = `   ${pnlEmoji} Now: $${cp.toPrecision(6)} | P&L: $${pnlUsd.toFixed(2)} (${pnlPct.toFixed(2)}%)\n`;
            }
          }
        } catch (e) { /* skip live price */ }
        msg += `${modeTag} ${dir} <b>$${t.symbol}</b> (${t.exchange}) — ${ageStr} · ${openTime}\n`;
        msg += `   Entry: $${t.entry_price} | Size: $${t.position_size} (${t.leverage}x)\n`;
        msg += pnlStr;
        msg += `   TP1: $${t.tp1}${t.hit_tp1 ? ' ✅' : ''} | TP2: $${t.tp2}${t.hit_tp2 ? ' ✅' : ''} | TP3: $${t.tp3}${t.hit_tp3 ? ' ✅' : ''}\n`;
        msg += `   SL: $${t.stop_loss}${slTrailed ? ' 🔒 (trailed)' : ''}\n`;
        if (t.peak_price) msg += `   Peak: $${t.peak_price}\n`;
        msg += `\n`;
        closeButtons.push(Markup.button.callback(`❌ Close ${t.symbol}`, `oc_close_${t.symbol}`));
      }
      const buttons = [];
      // Put close buttons in rows of 2
      for (let i = 0; i < closeButtons.length; i += 2) {
        buttons.push(closeButtons.slice(i, i + 2));
      }
      buttons.push([Markup.button.callback('🔄 Refresh', 'oc_refresh'), Markup.button.callback('🛑 Close All', 'oc_closeall')]);
      buttons.push([Markup.button.callback('⚙️ Settings', 'oc_settings')]);
      return { msg, buttons };
    };

    this.bot.command('onchainopen', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      try {
        const { msg, buttons } = await buildOnchainPositionsMsg(this.onchainTradeExecutor.exchanges);
        ctx.replyWithHTML(msg, Markup.inlineKeyboard(buttons));
      } catch (err) {
        ctx.reply('Error fetching onchain positions.');
      }
    });

    this.bot.action('oc_refresh', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.answerCbQuery('Not initialized.');
      try {
        await ctx.answerCbQuery('Refreshing...');
        const { msg, buttons } = await buildOnchainPositionsMsg(this.onchainTradeExecutor.exchanges);
        await ctx.editMessageText(msg, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
      } catch (e) {
        ctx.answerCbQuery('Error refreshing.').catch(() => {});
      }
    });

    this.bot.action(/^oc_close_(.+)$/, async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.answerCbQuery('Not initialized.');
      const symbol = ctx.match[1];
      try {
        await ctx.answerCbQuery(`Closing ${symbol}...`);
        const result = await this.onchainTradeExecutor.closeBySymbol(symbol);
        if (!result) return ctx.answerCbQuery(`No open position for ${symbol}`);
        const emoji = result.pnlUsd >= 0 ? '✅' : '❌';
        await ctx.reply(
          `${emoji} <b>[ONCHAIN] Closed $${symbol}</b>\n${result.trade.direction === 'long' ? '🟢 LONG' : '🔴 SHORT'} | Entry: $${result.trade.entry_price} → $${(result.currentPrice || 0).toPrecision(6)}\nP&L: <b>$${result.pnlUsd.toFixed(2)}</b> (${result.pnlPct.toFixed(2)}%)`,
          { parse_mode: 'HTML' }
        );
        // Refresh the positions message
        const { msg, buttons } = await buildOnchainPositionsMsg(this.onchainTradeExecutor.exchanges);
        await ctx.editMessageText(msg, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
      } catch (e) {
        ctx.reply(`⚠️ ${e.message}`);
      }
    });

    this.bot.action('oc_closeall', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.answerCbQuery('Not initialized.');
      try {
        await ctx.answerCbQuery('Closing all...');
        const count = await this.onchainTradeExecutor.closeAllPositions();
        this.onchainTradeExecutor.enabled = false;
        this.onchainTradeExecutor.saveConfig();
        await ctx.editMessageText(
          `🛑 <b>[ONCHAIN] ALL POSITIONS CLOSED</b>\n\n${count} position(s) closed.\nOnchain auto-trading DISABLED.\n\nUse /onchaintrade on to re-enable.`,
          { parse_mode: 'HTML' }
        );
      } catch (e) {
        ctx.reply('Error closing positions.');
      }
    });

    // ── QUEUED PULLBACK ENTRIES ──
    this.bot.action('oc_queued', async (ctx) => {
      const te = this.onchainTradeExecutor;
      if (!te) return ctx.answerCbQuery('Not initialized.');
      try {
        await ctx.answerCbQuery();
        const entries = [...te.pendingEntries.entries()];
        if (!entries.length) {
          return ctx.editMessageText(
            `⏳ <b>QUEUED ENTRIES</b>\n\nNo pending pullback entries.\n\nTokens queue here when the scanner finds a signal but waits for price to pull back to the demand zone before entering.`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('🔄 Refresh', 'oc_queued')],
              [Markup.button.callback('⬅️ Settings', 'oc_settings')],
            ]).reply_markup }
          );
        }
        let text = `⏳ <b>QUEUED ENTRIES</b> (${entries.length})\n\n`;
        const buttons = [];
        for (const [key, entry] of entries) {
          const { signal, queuedAt, signalPrice, demandZone, overextended } = entry;
          const ageMin = (Date.now() - queuedAt) / 60000;
          let timeoutMin = overextended ? 90 : 30;
          if (overextended && demandZone && signalPrice) {
            const dzDistPct = Math.abs(signalPrice - demandZone) / signalPrice * 100;
            if (dzDistPct > 15) timeoutMin = 180;
            else if (dzDistPct > 10) timeoutMin = 150;
            else if (dzDistPct > 5) timeoutMin = 120;
          }
          const remainMin = Math.max(0, timeoutMin - ageMin);
          const dir = signal.direction === 'long' ? '🟢 LONG' : '🔴 SHORT';
          const dzLine = demandZone ? `\n   Zone: $${demandZone.toPrecision(6)}` : '';
          const priceLine = signal.currentPrice ? `\n   Now: ~$${signal.currentPrice.toPrecision(6)}` : '';
          text += `${dir} <b>${escapeHtml(signal.symbol)}</b>${overextended ? ' 🔥' : ''}\n` +
            `   Signal: $${signalPrice?.toPrecision(6) || '?'}${dzLine}${priceLine}\n` +
            `   SL: $${signal.stopLoss?.toPrecision(6) || '?'}\n` +
            `   ⏱ ${ageMin.toFixed(0)}m elapsed / ${timeoutMin}m timeout (${remainMin.toFixed(0)}m left)\n\n`;
          const sym = signal.symbol.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
          buttons.push([Markup.button.callback(`❌ Cancel ${signal.symbol}`, `oc_cancel_q_${sym}`)]);
        }
        buttons.push([Markup.button.callback('❌ Cancel All', 'oc_cancel_q_all')]);
        buttons.push([Markup.button.callback('🔄 Refresh', 'oc_queued'), Markup.button.callback('⬅️ Settings', 'oc_settings')]);
        await ctx.editMessageText(text.trim(), { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
      } catch (e) {
        logger.error(`oc_queued error: ${e.message}`);
        ctx.answerCbQuery('Error loading queue').catch(() => {});
      }
    });

    this.bot.action('oc_cancel_q_all', async (ctx) => {
      const te = this.onchainTradeExecutor;
      if (!te) return ctx.answerCbQuery('Not initialized.');
      try {
        const count = te.pendingEntries.size;
        te.pendingEntries.clear();
        await ctx.answerCbQuery(`Cancelled ${count} queued entries`);
        await ctx.editMessageText(
          `⏳ <b>QUEUED ENTRIES</b>\n\n✅ Cancelled all ${count} queued entries.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('🔄 Refresh', 'oc_queued')],
            [Markup.button.callback('⬅️ Settings', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cancel_q_all error: ${e.message}`); }
    });

    this.bot.action(/^oc_cancel_q_(?!all)(.+)$/, async (ctx) => {
      const te = this.onchainTradeExecutor;
      if (!te) return ctx.answerCbQuery('Not initialized.');
      try {
        const slug = ctx.match[1];
        let cancelled = null;
        for (const [key, entry] of te.pendingEntries) {
          const sym = entry.signal.symbol.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
          if (sym === slug) {
            cancelled = entry.signal.symbol;
            te.pendingEntries.delete(key);
            break;
          }
        }
        await ctx.answerCbQuery(cancelled ? `Cancelled ${cancelled}` : `${slug} not in queue`);
        // Re-render queue view inline
        const entries = [...te.pendingEntries.entries()];
        if (!entries.length) {
          return ctx.editMessageText(
            `⏳ <b>QUEUED ENTRIES</b>\n\n${cancelled ? `✅ Cancelled <b>${escapeHtml(cancelled)}</b>\n\n` : ''}No pending pullback entries.`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('🔄 Refresh', 'oc_queued')],
              [Markup.button.callback('⬅️ Settings', 'oc_settings')],
            ]).reply_markup }
          );
        }
        let text = `⏳ <b>QUEUED ENTRIES</b> (${entries.length})${cancelled ? `\n✅ Cancelled <b>${escapeHtml(cancelled)}</b>` : ''}\n\n`;
        const buttons = [];
        for (const [k, e] of entries) {
          const { signal, queuedAt, signalPrice, demandZone, overextended } = e;
          const ageMin = (Date.now() - queuedAt) / 60000;
          let timeoutMin = overextended ? 90 : 30;
          if (overextended && demandZone && signalPrice) {
            const dzDistPct = Math.abs(signalPrice - demandZone) / signalPrice * 100;
            if (dzDistPct > 15) timeoutMin = 180;
            else if (dzDistPct > 10) timeoutMin = 150;
            else if (dzDistPct > 5) timeoutMin = 120;
          }
          const remainMin = Math.max(0, timeoutMin - ageMin);
          const dir = signal.direction === 'long' ? '🟢 LONG' : '🔴 SHORT';
          const dzLine = demandZone ? `\n   Zone: $${demandZone.toPrecision(6)}` : '';
          text += `${dir} <b>${escapeHtml(signal.symbol)}</b>${overextended ? ' 🔥' : ''}\n` +
            `   Signal: $${signalPrice?.toPrecision(6) || '?'}${dzLine}\n` +
            `   ⏱ ${ageMin.toFixed(0)}m / ${timeoutMin}m (${remainMin.toFixed(0)}m left)\n\n`;
          const sym = signal.symbol.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
          buttons.push([Markup.button.callback(`❌ Cancel ${signal.symbol}`, `oc_cancel_q_${sym}`)]);
        }
        buttons.push([Markup.button.callback('❌ Cancel All', 'oc_cancel_q_all')]);
        buttons.push([Markup.button.callback('🔄 Refresh', 'oc_queued'), Markup.button.callback('⬅️ Settings', 'oc_settings')]);
        await ctx.editMessageText(text.trim(), { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
      } catch (e) {
        logger.error(`oc_cancel_q error: ${e.message}`);
        ctx.answerCbQuery('Error cancelling').catch(() => {});
      }
    });

    // ── ONCHAIN SETTINGS PANEL (full inline buttons) ──
    const octe = () => this.onchainTradeExecutor;
    const ocCheck = (val, cur) => val === cur ? ' ✓' : '';
    const ocScoreLabel = (te) => {
      if (te && te.minOcScore) return te.minOcScore + '+';
      if (!te) return '45+';
      return te.minConfidence >= 5 ? '60+' : te.minConfidence >= 4 ? '45+' : '30+';
    };

    // Health check: generate warnings/cautions based on current settings
    const getSettingsHealth = (te) => {
      const warnings = []; // critical risks
      const cautions = []; // suboptimal but not dangerous

      // Volatility filter OFF — most dangerous
      if (!te.volatilityFilter) {
        warnings.push('⚡ <b>Volatility Filter OFF</b> — extremely volatile coins (60%+ pumps) will enter freely. High risk of max_loss on pump-and-dump entries.');
      }

      // Max OC score too high — lets exhausted pumps in
      if ((te.maxOcScore || 69) >= 78) {
        warnings.push(`📊 <b>Max Score ${te.maxOcScore}</b> — allowing entries on exhausted pumps (score 75+ = late stage). Consider lowering to 70-75.`);
      }

      // Max loss per trade OFF
      if (!te.maxLossPerTrade || te.maxLossPerTrade <= 0) {
        warnings.push('🔒 <b>Per-Trade Loss Cap OFF</b> — no safety net on individual trades. A single bad entry can wipe daily profit.');
      }

      // Max loss per trade very high relative to position size
      if (te.maxLossPerTrade > te.maxPositionSize * 0.5) {
        warnings.push(`🔒 <b>Loss Cap $${te.maxLossPerTrade} > 50% of $${te.maxPositionSize} size</b> — each losing trade risks more than half the position.`);
      }

      // Circuit breaker OFF
      if (te.cbEnabled === false) {
        cautions.push('🔓 Circuit Breaker OFF — consecutive losses won\'t pause trading. Can compound losses in choppy markets.');
      }

      // High leverage
      if (te.defaultLeverage >= 15) {
        warnings.push(`⚡ <b>Leverage ${te.defaultLeverage}x</b> — very high leverage amplifies both gains and losses. Small moves trigger max_loss.`);
      } else if (te.defaultLeverage >= 10) {
        cautions.push(`⚡ Leverage ${te.defaultLeverage}x — moderate-high. A 1% move = ${te.defaultLeverage}% P&L.`);
      }

      // Risk-fit sizing OFF with high max loss
      if (!te.riskFitSizing && te.maxLossPerTrade > 10) {
        cautions.push(`📐 Risk-Fit OFF — position size doesn\'t adjust to SL distance. Tight SL coins get same size as wide SL.`);
      }

      // Breakeven too tight (leveraged ROI < 10%)
      if (te.profitProtectLevPnl < 10) {
        cautions.push(`🔄 BE trigger at ${te.profitProtectLevPnl}% ROI — very tight. At ${te.defaultLeverage}x, that\'s only ${(te.profitProtectLevPnl / te.defaultLeverage).toFixed(1)}% price move before trailing starts.`);
      }

      // Too many concurrent positions
      if (te.maxConcurrentPositions > 5) {
        cautions.push(`📊 ${te.maxConcurrentPositions} max positions — high exposure. Correlated crypto drops hit all positions at once.`);
      }

      // Market entry mode on volatile coins
      if (te.entryMode === 'market') {
        cautions.push('🚀 Market entry — enters instantly at signal price. No pullback savings, but avoids missing moves.');
      }

      // Confidence scaling OFF
      if (!te.confidenceScaling && !te.riskFitSizing) {
        cautions.push('🎚️ Both Conf-Scale and Risk-Fit OFF — every trade uses full $' + te.maxPositionSize + ' regardless of signal quality or SL distance.');
      }

      // 4H range too wide
      if ((te.max4hRange || 15) > 20) {
        cautions.push(`📏 4H Range ${te.max4hRange}% — wide threshold allows entries on coins with large 4H candles (still pumping hard).`);
      }

      // Build health summary
      if (warnings.length === 0 && cautions.length === 0) {
        return '\n✅ <b>Settings Health: GOOD</b> — all filters active, parameters look balanced.\n';
      }

      let health = '\n';
      if (warnings.length > 0) {
        health += '🚨 <b>WARNINGS:</b>\n';
        for (const w of warnings) health += `  ${w}\n`;
      }
      if (cautions.length > 0) {
        health += '⚠️ <b>Cautions:</b>\n';
        for (const c of cautions) health += `  ${c}\n`;
      }
      if (warnings.length === 0) {
        health += '✅ No critical issues\n';
      }
      return health;
    };

    const showOcSettings = async (ctx, isNew = false) => {
      const te = octe();
      if (!te) return;
      await te.recalcDailyPnL?.();
      const openTrades = await db.getOpenTrades('onchain').catch(() => []);
      const cbStatus = await te.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
      const cbLine = !cbStatus.enabled ? '🔓 Circuit Breaker: <b>OFF</b>'
        : cbStatus.active ? `🚨 Circuit Breaker: <b>PAUSED ${cbStatus.minsLeft}m</b> (${cbStatus.streak} losses)`
        : cbStatus.overrideUntil ? '⏭️ Circuit Breaker: <b>OVERRIDDEN</b>'
        : `🛡️ Circuit Breaker: <b>ON</b> (${te.cbStreak} losses → ${te.cbPauseMinutes}m pause)`;
      const cbBtnLabel = cbStatus.active ? `🚨 CB: PAUSED ${cbStatus.minsLeft}m`
        : !cbStatus.enabled ? '🔓 CB: OFF' : '🛡️ CB: ON';

      const text =
        `🔗 <b>ONCHAIN SETTINGS</b>\n\n` +
        `${te.mode === 'paper' ? '📝' : '💰'} Mode: <b>${te.mode.toUpperCase()}</b> | ${te.enabled ? '✅ ON' : '❌ OFF'}\n` +
        `↕️ Directions: <b>${te.allowLong !== false ? '🟢 Long' : '⛔ Long OFF'}${te.allowShort !== false ? ' | 🔴 Short' : ' | ⛔ Short OFF'}</b>\n` +
        `💵 Size: <b>$${te.maxPositionSize}</b>/trade\n` +
        `⚡ Leverage: <b>${te.defaultLeverage}x</b>\n` +
        `🛡️ Daily Loss: <b>$${te.maxDailyLoss}</b> | Per-Trade: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n` +
        `🔰 Loss Buffer: <b>${te.lossBufferPct}%</b> (closes at $${te.maxLossPerTrade > 0 ? (te.maxLossPerTrade * te.lossBufferPct / 100).toFixed(1) : '—'})\n` +
        `🔄 Breakeven: <b>${te.profitProtectLevPnl}% ROI</b> (${(te.profitProtectLevPnl / te.defaultLeverage).toFixed(2)}% price @ ${te.defaultLeverage}x)\n` +
        `🎯 TP Exit: <b>TP1 ${(te.tp1ClosePct * 100).toFixed(0)}%</b> close, <b>TP2 ${te.tp2ClosePct >= 1 ? 'ALL' : (te.tp2ClosePct * 100).toFixed(0) + '%'}</b> close\n` +
        `🚀 Entry: <b>${te.entryMode === 'market' ? 'MARKET' : 'PULLBACK'}</b>${te.entryMode === 'market' ? ' (instant at signal)' : ' (waits for zone sweep)'}\n` +
        `📐 Risk-Fit: <b>${te.riskFitSizing ? 'ON' : 'OFF'}</b>${te.riskFitSizing ? ' (shrinks size to cap loss)' : ' (full size)'}\n` +
        `🎚️ Conf-Scale: <b>${te.confidenceScaling ? 'ON' : 'OFF'}</b>${te.confidenceScaling ? ' (low score = smaller size)' : ' (always full size)'}\n` +
        `📏 4H Range: <b>${te.max4hRange || 15}%</b> (rejects pumps above this)\n` +
        `📊 OI Gate: <b>${te.minOiLong ?? 10}%</b> (min OI 4h for longs + direction scoring)\n` +
        `📊 Max Positions: <b>${te.maxConcurrentPositions}</b>\n` +
        `🎯 Score: <b>L:${ocScoreLabel(te)}-${te.maxOcScore || 69} | S:${te.minShortScore || 70}+</b>\n` +
        `🏦 Exchanges: <b>${te.disabledExchanges?.size ? `${te.disabledExchanges.size} off` : 'All ON'}</b>\n` +
        `🔁 Re-entry Drift: <b>${te.maxDriftPct > 0 ? te.maxDriftPct + '%' : 'OFF'}</b>${te.maxDriftPct > 0 ? ' (blocks chasing above this)' : ' (no drift limit)'}\n` +
        `📊 L/S Filter: <b>${te.minTopLS > 0 ? te.minTopLS.toFixed(2) : 'OFF'}</b>${te.minTopLS > 0 ? ' (rejects longs below this)' : ' (no L/S filtering)'}\n` +
        `📊 Long RSI: <b>${te.minLongRsi ?? 35}+</b> / <b>${te.maxLongRsi > 0 ? '&lt;' + te.maxLongRsi : 'no cap'}</b> (floor / ceiling)\n` +
        `📊 Long Top: <b>&lt;${te.maxLongNearHigh ?? 15}%</b> (blocks longs when pump faded past this)\n` +
        `📊 Max Pump: <b>${te.maxLongPriceChange > 0 ? te.maxLongPriceChange + '%' : 'OFF'}</b>${te.maxLongPriceChange > 0 ? ' (blocks longs on tokens already pumped this much)' : ' (no pump chase filter)'}\n` +
        `📉 Trend Filter: <b>${te.trendFilter ? 'ON' : 'OFF'}</b>${te.trendFilter ? ' (blocks longs in 1H downtrends — lower highs/lows)' : ' (no trend structure check)'}\n` +
        `🔥 Exhaustion: <b>${te.exhaustionFilter ? 'ON' : 'OFF'}</b>${te.exhaustionFilter ? ` (detect≥${te.minExhScore ?? 5}, RSI&gt;${te.minExhRsi ?? 80}, score≥${te.minExhShortScore ?? 40}, top&lt;${te.maxNearHigh ?? 10}%)` : ' (no pump exhaustion shorts)'}\n` +
        `🔄 OI Crowded Flip: <b>${te.crowdedFlip !== false ? 'ON' : 'OFF'}</b>${te.crowdedFlip !== false ? ' (flips long→short when OI&gt;60% + funding positive)' : ' (no OI crowd flip)'}\n` +
        `🚫 Symbol Cap: <b>${te.maxDailyLossPerSymbol > 0 ? '$' + te.maxDailyLossPerSymbol : 'OFF'}</b>${te.maxDailyLossPerSymbol > 0 ? ' (per-symbol daily loss limit, resets midnight UTC)' : ''}\n` +
        `⏱️ Hard Cooldown: <b>${te.minCooldownMinutes > 0 ? te.minCooldownMinutes + ' min' : 'OFF'}</b>${te.minCooldownMinutes > 0 ? ' (no bypass — blocks ALL re-entries on same symbol)' : ''}\n` +
        `💰 Long Funding Gate: <b>${te.maxLongFunding < 0 ? (te.maxLongFunding * 100).toFixed(2) + '%' : 'OFF'}</b>${te.maxLongFunding < 0 ? ' (blocks longs when shorts crowded)' : ''}\n` +
        `🕐 Hours: <b>${te.tradingHours?.length ? te.tradingHours.map(([s,e]) => `${String(s).padStart(2,'0')}-${String(e).padStart(2,'0')} UTC`).join(', ') : '24/7'}</b>\n` +
        `📈 Today P&L: <b>$${te.dailyPnL.toFixed(2)}</b>\n` +
        `📋 Open: <b>${openTrades.length}/${te.maxConcurrentPositions}</b>\n` +
        `${cbLine}\n` +
        `${getSettingsHealth(te)}\n` +
        `Tap any button to configure:`;

      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback(`${te.mode === 'paper' ? '📝' : '🔴'} Mode: ${te.mode.toUpperCase()}`, 'oc_cfg_mode'),
         Markup.button.callback(`${te.enabled ? '✅ ON' : '⛔ OFF'}`, 'oc_cfg_toggle')],
        [Markup.button.callback(`🟢 Long: ${te.allowLong !== false ? 'ON' : 'OFF'}`, 'oc_cfg_allowlong'),
         Markup.button.callback(`🔴 Short: ${te.allowShort !== false ? 'ON' : 'OFF'}`, 'oc_cfg_allowshort')],
        [Markup.button.callback(`💵 Size: $${te.maxPositionSize}`, 'oc_cfg_size'),
         Markup.button.callback(`⚡ Lev: ${te.defaultLeverage}x`, 'oc_cfg_lev')],
        [Markup.button.callback(`🛡️ Daily: $${te.maxDailyLoss}`, 'oc_cfg_dailyloss'),
         Markup.button.callback(`🔒 Trade: ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}`, 'oc_cfg_tradeloss')],
        [Markup.button.callback(`🔰 Buffer: ${te.lossBufferPct}%`, 'oc_cfg_lossbuf'),
         Markup.button.callback(`🔄 BE: ${te.profitProtectLevPnl}%/${(te.trailGivebackPct * 100).toFixed(0)}%`, 'oc_cfg_be')],
        [Markup.button.callback(`📈 BE Price: ${te.profitProtectPct}%`, 'oc_cfg_pppct')],
        [Markup.button.callback(`🎯 TP1: ${(te.tp1ClosePct * 100).toFixed(0)}%`, 'oc_cfg_tp1'),
         Markup.button.callback(`🎯 TP2: ${te.tp2ClosePct >= 1 ? 'ALL' : (te.tp2ClosePct * 100).toFixed(0) + '%'}`, 'oc_cfg_tp2')],
        [Markup.button.callback(`🚀 Entry: ${te.entryMode === 'hybrid' ? `HYBRID ${te.hybridThreshold}%` : te.entryMode === 'market' ? 'MARKET' : 'PULLBACK'}`, 'oc_cfg_entry'),
         Markup.button.callback(`🎯 TP: ${(te.tpMultPreset || 'default').toUpperCase()}`, 'oc_cfg_tpmult')],
        [Markup.button.callback(`📊 Pos: ${te.maxConcurrentPositions}`, 'oc_cfg_maxpos'),
         Markup.button.callback(`📐 Risk-Fit: ${te.riskFitSizing ? 'ON' : 'OFF'}`, 'oc_cfg_riskfit')],
        [Markup.button.callback(`🎚️ Conf: ${te.confidenceScaling ? 'ON' : 'OFF'}`, 'oc_cfg_confscale'),
         Markup.button.callback(`${te.volatilityFilter ? '🌊 Vol: ON' : '⚡ Vol: OFF'}`, 'oc_cfg_volfilt')],
        [Markup.button.callback(`📏 4H: ${te.max4hRange || 15}%`, 'oc_cfg_4hrange'),
         Markup.button.callback(`📊 OI: ${te.minOiLong ?? 10}%`, 'oc_cfg_oigate')],
        [Markup.button.callback(`🎯 L:${ocScoreLabel(te)}-${te.maxOcScore || 69} S:${te.minShortScore || 70}+`, 'oc_cfg_minscore')],
        [Markup.button.callback(`🏦 Exchanges${te.disabledExchanges?.size ? ` (${te.disabledExchanges.size} off)` : ''}`, 'oc_cfg_exchanges')],
        [Markup.button.callback(`🔁 Drift: ${te.maxDriftPct > 0 ? te.maxDriftPct + '%' : 'OFF'}`, 'oc_cfg_drift'),
         Markup.button.callback(`📊 L/S: ${te.minTopLS > 0 ? te.minTopLS.toFixed(2) : 'OFF'}`, 'oc_cfg_ls')],
        [Markup.button.callback(`📊 LongRSI: ${te.minLongRsi ?? 35}+`, 'oc_cfg_longrsi'),
         Markup.button.callback(`📊 RSICap: ${te.maxLongRsi > 0 ? te.maxLongRsi : 'OFF'}`, 'oc_cfg_longrsicap')],
        [Markup.button.callback(`📊 LongTop: ${te.maxLongNearHigh ?? 15}%`, 'oc_cfg_longnh'),
         Markup.button.callback(`📊 Pump: ${te.maxLongPriceChange > 0 ? te.maxLongPriceChange + '%' : 'OFF'}`, 'oc_cfg_longpump')],
        [Markup.button.callback(`📉 Trend: ${te.trendFilter ? 'ON' : 'OFF'}`, 'oc_cfg_trend'),
         Markup.button.callback(`🔥 Exhaust: ${te.exhaustionFilter ? 'ON' : 'OFF'}`, 'oc_cfg_exhaust')],
        [Markup.button.callback(`🔄 OI Flip: ${te.crowdedFlip !== false ? 'ON' : 'OFF'}`, 'oc_cfg_crowdedflip')],
        [Markup.button.callback(`🔥 Detect: ${te.minExhScore ?? 5}`, 'oc_cfg_exhaust_score'),
         Markup.button.callback(`🔥 RSI: ${te.minExhRsi ?? 80}`, 'oc_cfg_exhaust_rsi')],
        [Markup.button.callback(`🔥 S:${te.minExhShortScore ?? 40}+`, 'oc_cfg_exhaust_short'),
         Markup.button.callback(`🔥 Top: ${te.maxNearHigh ?? 10}%`, 'oc_cfg_nearhigh')],
        [Markup.button.callback(`🚫 SymCap: $${te.maxDailyLossPerSymbol || 'OFF'}`, 'oc_cfg_symcap'),
         Markup.button.callback(`⏱️ HardCD: ${te.minCooldownMinutes > 0 ? te.minCooldownMinutes + 'm' : 'OFF'}`, 'oc_cfg_hardcd')],
        [Markup.button.callback(`💰 FundGate: ${te.maxLongFunding < 0 ? (te.maxLongFunding * 100).toFixed(2) + '%' : 'OFF'}`, 'oc_cfg_fundgate'),
         Markup.button.callback(`🧭 BiasAlign: ${te.biasAlignFilter ? 'ON' : 'OFF'}`, 'oc_cfg_biasalign')],
        [Markup.button.callback(`🕐 Hours: ${te.tradingHours?.length ? te.tradingHours.length + ' windows' : '24/7'}`, 'oc_cfg_hours')],
        [Markup.button.callback(cbBtnLabel, 'oc_cfg_cb')],
        [Markup.button.callback(`📋 Positions (${openTrades.length})`, 'oc_refresh'),
         Markup.button.callback(`⏳ Queued (${te.pendingEntries?.size || 0})`, 'oc_queued')],
        [Markup.button.callback('🔄 Refresh', 'oc_settings')],
        [Markup.button.callback('⬅️ Panel', 'panel_main'),
         Markup.button.callback('🛑 Close All & Stop', 'oc_closeall')],
      ]);

      if (isNew) {
        await ctx.replyWithHTML(text, keyboard);
      } else {
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup });
      }
    };

    this._showOcSettings = showOcSettings;
    this.bot.action('oc_settings', async (ctx) => {
      if (!octe()) return ctx.answerCbQuery('Not initialized.');
      try { await ctx.answerCbQuery(); } catch (e) {}
      try { await showOcSettings(ctx); } catch (e) { logger.error(`oc_settings error: ${e.message}`); }
    });

    // ── MODE ──
    this.bot.action('oc_cfg_mode', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — TRADE MODE</b>\n\n` +
          `Current: <b>${te.mode.toUpperCase()}</b> ${te.mode === 'paper' ? '📝' : '💰'}\n\n` +
          `📝 <b>Paper</b> — Simulated trades, no real funds\n` +
          `💰 <b>Live</b> — Real orders on exchange`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`📝 Paper${ocCheck('paper', te.mode)}`, 'oc_mode_paper'),
             Markup.button.callback(`💰 Live${ocCheck('live', te.mode)}`, 'oc_mode_live')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_mode error: ${e.message}`); }
    });
    this.bot.action('oc_mode_paper', async (ctx) => {
      try {
        octe().mode = 'paper'; octe().enabled = true; octe().saveConfig();
        await ctx.answerCbQuery('Paper mode activated');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_mode_paper error: ${e.message}`); }
    });
    this.bot.action('oc_mode_live', async (ctx) => {
      try {
        const te = octe();
        await ctx.editMessageText(
          `⚠️ <b>SWITCH ONCHAIN TO LIVE?</b>\n\n` +
          `Real funds will be used for onchain signals.\n\n` +
          `💵 Size: $${te.maxPositionSize}/trade\n` +
          `⚡ Leverage: ${te.defaultLeverage}x\n` +
          `🔒 Max loss/trade: ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'No cap ⚠️'}\n` +
          `🛡️ Daily loss limit: $${te.maxDailyLoss}`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('✅ Yes, go LIVE', 'oc_mode_live_yes')],
            [Markup.button.callback('❌ Cancel', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_mode_live error: ${e.message}`); }
    });
    this.bot.action('oc_mode_live_yes', async (ctx) => {
      try {
        octe().mode = 'live'; octe().enabled = true; octe().saveConfig();
        await ctx.answerCbQuery('🔴 LIVE TRADING ACTIVATED');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_mode_live_yes error: ${e.message}`); }
    });

    // ── TOGGLE ──
    this.bot.action('oc_cfg_toggle', async (ctx) => {
      try {
        const te = octe();
        te.enabled = !te.enabled; te.saveConfig();
        await ctx.answerCbQuery(te.enabled ? 'Trading ENABLED' : 'Trading DISABLED');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_toggle error: ${e.message}`); }
    });

    // ── DIRECTION TOGGLES ──
    this.bot.action('oc_cfg_allowlong', async (ctx) => {
      try {
        const te = octe();
        te.allowLong = te.allowLong === false ? true : false;
        te.saveConfig();
        await ctx.answerCbQuery(te.allowLong ? 'Longs ENABLED' : 'Longs DISABLED — all long signals will be skipped');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_allowlong error: ${e.message}`); }
    });

    this.bot.action('oc_cfg_allowshort', async (ctx) => {
      try {
        const te = octe();
        te.allowShort = te.allowShort === false ? true : false;
        te.saveConfig();
        await ctx.answerCbQuery(te.allowShort ? 'Shorts ENABLED' : 'Shorts DISABLED — all short signals will be skipped');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_allowshort error: ${e.message}`); }
    });

    // ── POSITION SIZE ──
    this.bot.action('oc_cfg_size', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — POSITION SIZE</b>\n\n` +
          `Current: <b>$${te.maxPositionSize}</b> per trade\n\n` +
          `This is the maximum margin per trade.\nUse /onchainsize for custom values.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$50${ocCheck(50, te.maxPositionSize)}`, 'oc_size_50'),
             Markup.button.callback(`$100${ocCheck(100, te.maxPositionSize)}`, 'oc_size_100'),
             Markup.button.callback(`$250${ocCheck(250, te.maxPositionSize)}`, 'oc_size_250')],
            [Markup.button.callback(`$500${ocCheck(500, te.maxPositionSize)}`, 'oc_size_500'),
             Markup.button.callback(`$1000${ocCheck(1000, te.maxPositionSize)}`, 'oc_size_1000'),
             Markup.button.callback(`$2000${ocCheck(2000, te.maxPositionSize)}`, 'oc_size_2000')],
            [Markup.button.callback(`$3000${ocCheck(3000, te.maxPositionSize)}`, 'oc_size_3000'),
             Markup.button.callback(`$5000${ocCheck(5000, te.maxPositionSize)}`, 'oc_size_5000')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_size error: ${e.message}`); }
    });
    for (const size of [50, 100, 250, 500, 1000, 2000, 3000, 5000]) {
      this.bot.action(`oc_size_${size}`, async (ctx) => {
        try {
          octe().maxPositionSize = size; octe().saveConfig();
          await ctx.answerCbQuery(`Size: $${size}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_size_${size} error: ${e.message}`); }
      });
    }

    // ── LEVERAGE ──
    this.bot.action('oc_cfg_lev', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — LEVERAGE</b>\n\n` +
          `Current: <b>${te.defaultLeverage}x</b>\n\n` +
          `Higher leverage = more profit potential but faster liquidation.\nUse /onchainlev for custom values.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3x${ocCheck(3, te.defaultLeverage)}`, 'oc_lev_3'),
             Markup.button.callback(`5x${ocCheck(5, te.defaultLeverage)}`, 'oc_lev_5'),
             Markup.button.callback(`10x${ocCheck(10, te.defaultLeverage)}`, 'oc_lev_10')],
            [Markup.button.callback(`15x${ocCheck(15, te.defaultLeverage)}`, 'oc_lev_15'),
             Markup.button.callback(`20x${ocCheck(20, te.defaultLeverage)}`, 'oc_lev_20'),
             Markup.button.callback(`25x${ocCheck(25, te.defaultLeverage)}`, 'oc_lev_25')],
            [Markup.button.callback(`30x${ocCheck(30, te.defaultLeverage)}`, 'oc_lev_30'),
             Markup.button.callback(`50x${ocCheck(50, te.defaultLeverage)}`, 'oc_lev_50')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_lev error: ${e.message}`); }
    });
    for (const lev of [3, 5, 10, 15, 20, 25, 30, 50]) {
      this.bot.action(`oc_lev_${lev}`, async (ctx) => {
        try {
          octe().defaultLeverage = lev; octe().saveConfig();
          await ctx.answerCbQuery(`Leverage: ${lev}x`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_lev error: ${e.message}`); }
      });
    }

    // ── DAILY LOSS LIMIT ──
    this.bot.action('oc_cfg_dailyloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — DAILY LOSS LIMIT</b>\n\n` +
          `Current: <b>$${te.maxDailyLoss}</b>\n\n` +
          `Trading stops for the day when losses hit this limit.\nUse /onchainloss for custom values.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$10${ocCheck(10, te.maxDailyLoss)}`, 'oc_dloss_10'),
             Markup.button.callback(`$20${ocCheck(20, te.maxDailyLoss)}`, 'oc_dloss_20'),
             Markup.button.callback(`$30${ocCheck(30, te.maxDailyLoss)}`, 'oc_dloss_30')],
            [Markup.button.callback(`$50${ocCheck(50, te.maxDailyLoss)}`, 'oc_dloss_50'),
             Markup.button.callback(`$100${ocCheck(100, te.maxDailyLoss)}`, 'oc_dloss_100'),
             Markup.button.callback(`$200${ocCheck(200, te.maxDailyLoss)}`, 'oc_dloss_200')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_dailyloss error: ${e.message}`); }
    });
    for (const loss of [10, 20, 30, 50, 100, 200]) {
      this.bot.action(`oc_dloss_${loss}`, async (ctx) => {
        try {
          octe().maxDailyLoss = loss; octe().saveConfig();
          await ctx.answerCbQuery(`Daily loss: $${loss}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_dloss error: ${e.message}`); }
      });
    }

    // ── PER-TRADE MAX LOSS ──
    this.bot.action('oc_cfg_tradeloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — PER-TRADE MAX LOSS</b>\n\n` +
          `Current: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n\n` +
          `Trade is force-closed if unrealized loss exceeds this.\nUse /onchainmaxloss for any custom value.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`Off${ocCheck(0, te.maxLossPerTrade)}`, 'oc_tloss_0'),
             Markup.button.callback(`$6${ocCheck(6, te.maxLossPerTrade)}`, 'oc_tloss_6'),
             Markup.button.callback(`$10${ocCheck(10, te.maxLossPerTrade)}`, 'oc_tloss_10')],
            [Markup.button.callback(`$15${ocCheck(15, te.maxLossPerTrade)}`, 'oc_tloss_15'),
             Markup.button.callback(`$20${ocCheck(20, te.maxLossPerTrade)}`, 'oc_tloss_20'),
             Markup.button.callback(`$30${ocCheck(30, te.maxLossPerTrade)}`, 'oc_tloss_30')],
            [Markup.button.callback(`$50${ocCheck(50, te.maxLossPerTrade)}`, 'oc_tloss_50'),
             Markup.button.callback(`$75${ocCheck(75, te.maxLossPerTrade)}`, 'oc_tloss_75'),
             Markup.button.callback(`$100${ocCheck(100, te.maxLossPerTrade)}`, 'oc_tloss_100')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_tradeloss error: ${e.message}`); }
    });
    for (const loss of [0, 6, 10, 15, 20, 30, 50, 75, 100]) {
      this.bot.action(`oc_tloss_${loss}`, async (ctx) => {
        try {
          octe().maxLossPerTrade = loss; octe().saveConfig();
          await ctx.answerCbQuery(loss > 0 ? `Max loss/trade: $${loss}` : 'Per-trade cap disabled');
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_tloss error: ${e.message}`); }
      });
    }

    // ── MAX POSITIONS ──
    this.bot.action('oc_cfg_maxpos', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — MAX CONCURRENT POSITIONS</b>\n\n` +
          `Current: <b>${te.maxConcurrentPositions}</b>\n\n` +
          `Max trades open at the same time.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`1${ocCheck(1, te.maxConcurrentPositions)}`, 'oc_pos_1'),
             Markup.button.callback(`2${ocCheck(2, te.maxConcurrentPositions)}`, 'oc_pos_2'),
             Markup.button.callback(`3${ocCheck(3, te.maxConcurrentPositions)}`, 'oc_pos_3')],
            [Markup.button.callback(`5${ocCheck(5, te.maxConcurrentPositions)}`, 'oc_pos_5'),
             Markup.button.callback(`7${ocCheck(7, te.maxConcurrentPositions)}`, 'oc_pos_7'),
             Markup.button.callback(`10${ocCheck(10, te.maxConcurrentPositions)}`, 'oc_pos_10')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_maxpos error: ${e.message}`); }
    });
    for (const pos of [1, 2, 3, 5, 7, 10]) {
      this.bot.action(`oc_pos_${pos}`, async (ctx) => {
        try {
          octe().maxConcurrentPositions = pos; octe().saveConfig();
          await ctx.answerCbQuery(`Max positions: ${pos}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_pos error: ${e.message}`); }
      });
    }

    // ── MIN SCORE ──
    this.bot.action('oc_cfg_minscore', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minOcScore || (te.minConfidence >= 5 ? 60 : te.minConfidence >= 4 ? 45 : 30);
        const maxCur = te.maxOcScore || 69;
        const shortMin = te.minShortScore || 70;
        const flipMin = te.flipScore || 70;
        const isBest = cur === 45 && maxCur === 69 && shortMin === 70;
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — SCORE CONFIG</b>\n\n` +
          `📈 <b>LONG:</b> ${cur} — ${maxCur} (min — max)\n` +
          `📉 <b>SHORT:</b> ${shortMin}+ (min)\n` +
          `🔄 <b>FLIP:</b> ${flipMin}+ (re-entry direction flip)\n\n` +
          `${isBest ? '✅ Using <b>BEST</b> preset (data-backed)\n\n' : ''}` +
          `<i>Long 45-49 = 76% WR | Long 70+ = 0% WR\nShort 70+ = 100% WR</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`${isBest ? '✅ ' : ''}BEST PRESET`, 'oc_score_best')],
            [Markup.button.callback(`--- LONG MIN ---`, 'noop')],
            [Markup.button.callback(`30+${ocCheck(30, cur)}`, 'oc_minscore_30'),
             Markup.button.callback(`35+${ocCheck(35, cur)}`, 'oc_minscore_35'),
             Markup.button.callback(`40+${ocCheck(40, cur)}`, 'oc_minscore_40')],
            [Markup.button.callback(`42+${ocCheck(42, cur)}`, 'oc_minscore_42'),
             Markup.button.callback(`45+${ocCheck(45, cur)}`, 'oc_minscore_45'),
             Markup.button.callback(`50+${ocCheck(50, cur)}`, 'oc_minscore_50')],
            [Markup.button.callback(`55+${ocCheck(55, cur)}`, 'oc_minscore_55'),
             Markup.button.callback(`60+${ocCheck(60, cur)}`, 'oc_minscore_60'),
             Markup.button.callback(`65+${ocCheck(65, cur)}`, 'oc_minscore_65')],
            [Markup.button.callback(`--- LONG MAX ---`, 'noop')],
            [Markup.button.callback(`59${ocCheck(59, maxCur)}`, 'oc_maxscore_59'),
             Markup.button.callback(`69${ocCheck(69, maxCur)}`, 'oc_maxscore_69'),
             Markup.button.callback(`79${ocCheck(79, maxCur)}`, 'oc_maxscore_79'),
             Markup.button.callback(`No cap${ocCheck(99, maxCur)}`, 'oc_maxscore_99')],
            [Markup.button.callback(`--- SHORT MIN ---`, 'noop')],
            [Markup.button.callback(`35+${ocCheck(35, shortMin)}`, 'oc_shortmin_35'),
             Markup.button.callback(`40+${ocCheck(40, shortMin)}`, 'oc_shortmin_40'),
             Markup.button.callback(`45+${ocCheck(45, shortMin)}`, 'oc_shortmin_45')],
            [Markup.button.callback(`50+${ocCheck(50, shortMin)}`, 'oc_shortmin_50'),
             Markup.button.callback(`55+${ocCheck(55, shortMin)}`, 'oc_shortmin_55'),
             Markup.button.callback(`60+${ocCheck(60, shortMin)}`, 'oc_shortmin_60'),
             Markup.button.callback(`65+${ocCheck(65, shortMin)}`, 'oc_shortmin_65')],
            [Markup.button.callback(`--- FLIP MIN ---`, 'noop')],
            [Markup.button.callback(`55+${ocCheck(55, flipMin)}`, 'oc_flipscore_55'),
             Markup.button.callback(`65+${ocCheck(65, flipMin)}`, 'oc_flipscore_65'),
             Markup.button.callback(`70+${ocCheck(70, flipMin)}`, 'oc_flipscore_70')],
            [Markup.button.callback(`75+${ocCheck(75, flipMin)}`, 'oc_flipscore_75'),
             Markup.button.callback(`80+${ocCheck(80, flipMin)}`, 'oc_flipscore_80'),
             Markup.button.callback(`85+${ocCheck(85, flipMin)}`, 'oc_flipscore_85')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_minscore error: ${e.message}`); }
    });
    // Best preset: Long 45-69, Short 70+
    this.bot.action('noop', async (ctx) => { await ctx.answerCbQuery(); });
    this.bot.action('oc_score_best', async (ctx) => {
      try {
        const te = octe();
        te.minOcScore = 45;
        te.minConfidence = 4;
        te.maxOcScore = 69;
        te.minShortScore = 45;
        te.flipScore = 70;
        te.saveConfig();
        await ctx.answerCbQuery('Best preset applied: L 45-69, S 45+, Flip 70+');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_score_best error: ${e.message}`); }
    });
    for (const score of [30, 35, 40, 42, 45, 50, 55, 60, 65]) {
      this.bot.action(`oc_minscore_${score}`, async (ctx) => {
        try {
          const te = octe();
          te.minOcScore = score;
          te.minConfidence = score >= 60 ? 5 : score >= 45 ? 4 : 3;
          te.saveConfig();
          await ctx.answerCbQuery(`Long min: ${score}+`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_score error: ${e.message}`); }
      });
    }
    for (const score of [59, 69, 79, 99]) {
      this.bot.action(`oc_maxscore_${score}`, async (ctx) => {
        try {
          const te = octe();
          te.maxOcScore = score;
          te.saveConfig();
          await ctx.answerCbQuery(`Long max: ${score}${score >= 99 ? ' (no cap)' : ''}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_maxscore error: ${e.message}`); }
      });
    }
    for (const score of [35, 40, 45, 50, 55, 60, 65]) {
      this.bot.action(`oc_shortmin_${score}`, async (ctx) => {
        try {
          const te = octe();
          te.minShortScore = score;
          te.saveConfig();
          await ctx.answerCbQuery(`Short min: ${score}+`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_shortmin error: ${e.message}`); }
      });
    }
    for (const score of [55, 65, 70, 75, 80, 85]) {
      this.bot.action(`oc_flipscore_${score}`, async (ctx) => {
        try {
          const te = octe();
          te.flipScore = score;
          te.saveConfig();
          await ctx.answerCbQuery(`Flip min: ${score}+`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_flipscore error: ${e.message}`); }
      });
    }

    // ── CIRCUIT BREAKER ──
    this.bot.action('oc_cfg_cb', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cb = await te.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
        let text = '🛡️ <b>CIRCUIT BREAKER</b>\n\n';
        text += `Status: ${cb.active ? `🚨 <b>PAUSED</b> — ${cb.minsLeft}m remaining (${cb.streak} losses)` : cb.enabled ? '✅ Armed' : '🔓 Disabled'}\n`;
        text += `Trigger: <b>${te.cbStreak} consecutive losses</b>\n`;
        text += `Pause: <b>${te.cbPauseMinutes} minutes</b>\n\n`;
        if (cb.active) text += '<i>Trading is paused. Override to resume immediately.</i>';
        else if (!cb.enabled) text += '<i>Circuit breaker is disabled — no pause on losing streaks.</i>';
        else text += '<i>Will auto-pause trading after consecutive losses.</i>';

        const buttons = [];
        if (cb.active) {
          buttons.push([Markup.button.callback('⏭️ Override — Resume Now', 'oc_cb_override')]);
        }
        buttons.push([
          Markup.button.callback(`${te.cbEnabled ? '🔓 Disable' : '✅ Enable'}`, 'oc_cb_toggle'),
        ]);
        buttons.push([
          Markup.button.callback('3 losses', `oc_cb_streak_3`),
          Markup.button.callback('4 losses', `oc_cb_streak_4`),
          Markup.button.callback('5 losses', `oc_cb_streak_5`),
        ]);
        buttons.push([
          Markup.button.callback('30m pause', `oc_cb_pause_30`),
          Markup.button.callback('60m', `oc_cb_pause_60`),
          Markup.button.callback('120m', `oc_cb_pause_120`),
        ]);
        buttons.push([Markup.button.callback('⬅️ Back', 'oc_settings')]);
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
      } catch (e) { logger.error(`oc_cfg_cb error: ${e.message}`); }
    });

    this.bot.action('oc_cb_toggle', async (ctx) => {
      try {
        const te = octe();
        te.cbEnabled = !te.cbEnabled;
        te.saveConfig();
        await ctx.answerCbQuery(`Circuit breaker ${te.cbEnabled ? 'enabled' : 'disabled'}`);
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cb_toggle error: ${e.message}`); }
    });

    this.bot.action('oc_cb_override', async (ctx) => {
      try {
        const te = octe();
        te.cbOverrideUntil = Date.now() + 4 * 60 * 60 * 1000;
        await ctx.answerCbQuery('Circuit breaker overridden — trading resumed');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cb_override error: ${e.message}`); }
    });

    for (const n of [3, 4, 5]) {
      this.bot.action(`oc_cb_streak_${n}`, async (ctx) => {
        try {
          octe().cbStreak = n; octe().saveConfig();
          await ctx.answerCbQuery(`CB triggers after ${n} losses`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_cb_streak error: ${e.message}`); }
      });
    }
    for (const m of [30, 60, 120]) {
      this.bot.action(`oc_cb_pause_${m}`, async (ctx) => {
        try {
          octe().cbPauseMinutes = m; octe().saveConfig();
          await ctx.answerCbQuery(`CB pause: ${m} minutes`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_cb_pause error: ${e.message}`); }
      });
    }

    // Volatility filter toggle
    this.bot.action('oc_cfg_volfilt', async (ctx) => {
      try {
        const te = octe();
        te.volatilityFilter = !te.volatilityFilter;
        te.saveConfig();
        await ctx.answerCbQuery(`Volatility filter ${te.volatilityFilter ? 'enabled' : 'disabled'}`);
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_volfilt error: ${e.message}`); }
    });

    // Long RSI filter: min RSI for long entries (blocks falling knives)
    this.bot.action('oc_cfg_longrsi', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minLongRsi ?? 35;
        await ctx.editMessageText(
          `📊 <b>ONCHAIN — LONG MIN RSI (5m)</b>\n\n` +
          `Current: <b>${cur}</b>\n\n` +
          `Blocks long entries when 5m RSI is below this — prevents buying into a falling knife where no base has formed.\n\n` +
          `Lower = allows entries in deeper pullbacks\n` +
          `Higher = waits for RSI recovery before entering`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`25${cur === 25 ? ' ✓' : ''}`, 'oc_lrsi_25'),
             Markup.button.callback(`30${cur === 30 ? ' ✓' : ''}`, 'oc_lrsi_30')],
            [Markup.button.callback(`35${cur === 35 ? ' ✓' : ''}`, 'oc_lrsi_35'),
             Markup.button.callback(`40${cur === 40 ? ' ✓' : ''}`, 'oc_lrsi_40')],
            [Markup.button.callback(`45${cur === 45 ? ' ✓' : ''}`, 'oc_lrsi_45'),
             Markup.button.callback(`50${cur === 50 ? ' ✓' : ''}`, 'oc_lrsi_50')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_longrsi error: ${e.message}`); }
    });

    for (const v of [25, 30, 35, 40, 45, 50]) {
      this.bot.action(`oc_lrsi_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.minLongRsi = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Long min RSI set to ${v}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_lrsi_${v} error: ${e.message}`); }
      });
    }

    // Long RSI ceiling: block longs when RSI is too high (overbought, buying at peak)
    this.bot.action('oc_cfg_longrsicap', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.maxLongRsi || 0;
        await ctx.editMessageText(
          `📊 <b>ONCHAIN — LONG MAX RSI (5m)</b>\n\n` +
          `Current: <b>${cur > 0 ? cur : 'OFF'}</b>\n\n` +
          `Blocks long entries when 5m RSI is ABOVE this — prevents buying at the peak of a pump when the token is overbought.\n\n` +
          `RSI 75+ longs historically lose (buying at peak).\n` +
          `Winning longs typically have RSI 40-65.\n\n` +
          `Lower = stricter (blocks more overbought entries)\n` +
          `OFF = no ceiling (any RSI allowed)`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`OFF${cur === 0 ? ' ✓' : ''}`, 'oc_lrsicap_0'),
             Markup.button.callback(`65${cur === 65 ? ' ✓' : ''}`, 'oc_lrsicap_65')],
            [Markup.button.callback(`70${cur === 70 ? ' ✓' : ''}`, 'oc_lrsicap_70'),
             Markup.button.callback(`73${cur === 73 ? ' ✓' : ''}`, 'oc_lrsicap_73')],
            [Markup.button.callback(`75${cur === 75 ? ' ✓' : ''}`, 'oc_lrsicap_75'),
             Markup.button.callback(`78${cur === 78 ? ' ✓' : ''}`, 'oc_lrsicap_78')],
            [Markup.button.callback(`80${cur === 80 ? ' ✓' : ''}`, 'oc_lrsicap_80'),
             Markup.button.callback(`85${cur === 85 ? ' ✓' : ''}`, 'oc_lrsicap_85')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_longrsicap error: ${e.message}`); }
    });

    for (const v of [0, 65, 70, 73, 75, 78, 80, 85]) {
      this.bot.action(`oc_lrsicap_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.maxLongRsi = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Long max RSI set to ${v > 0 ? v : 'OFF'}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_lrsicap_${v} error: ${e.message}`); }
      });
    }

    // Max pump chase filter: block longs on tokens that already pumped too much in 24h
    this.bot.action('oc_cfg_longpump', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.maxLongPriceChange || 0;
        await ctx.editMessageText(
          `📊 <b>ONCHAIN — MAX PUMP FOR LONGS</b>\n\n` +
          `Current: <b>${cur > 0 ? cur + '%' : 'OFF'}</b>\n\n` +
          `Blocks long entries when the token has already pumped more than this % in 24h — prevents chasing a move that already happened.\n\n` +
          `Tokens that already ran 30%+ rarely have more upside for a scalp long.\n\n` +
          `Lower = stricter (only longs on small moves)\n` +
          `OFF = no pump limit`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`OFF${cur === 0 ? ' ✓' : ''}`, 'oc_lpump_0'),
             Markup.button.callback(`15%${cur === 15 ? ' ✓' : ''}`, 'oc_lpump_15')],
            [Markup.button.callback(`20%${cur === 20 ? ' ✓' : ''}`, 'oc_lpump_20'),
             Markup.button.callback(`25%${cur === 25 ? ' ✓' : ''}`, 'oc_lpump_25')],
            [Markup.button.callback(`30%${cur === 30 ? ' ✓' : ''}`, 'oc_lpump_30'),
             Markup.button.callback(`35%${cur === 35 ? ' ✓' : ''}`, 'oc_lpump_35')],
            [Markup.button.callback(`40%${cur === 40 ? ' ✓' : ''}`, 'oc_lpump_40'),
             Markup.button.callback(`50%${cur === 50 ? ' ✓' : ''}`, 'oc_lpump_50')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_longpump error: ${e.message}`); }
    });

    for (const v of [0, 15, 20, 25, 30, 35, 40, 50]) {
      this.bot.action(`oc_lpump_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.maxLongPriceChange = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Max pump for longs set to ${v > 0 ? v + '%' : 'OFF'}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_lpump_${v} error: ${e.message}`); }
      });
    }

    // Long near-high gate: block longs when pump has faded too far from 24h high
    this.bot.action('oc_cfg_longnh', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.maxLongNearHigh ?? 15;
        await ctx.editMessageText(
          `📊 <b>ONCHAIN — LONG MAX DISTANCE FROM HIGH</b>\n\n` +
          `Current: <b>${cur}%</b>\n\n` +
          `Blocks long entries when price is more than this % below the 24h high — means the pump has faded and you're buying into a dump.\n\n` +
          `Lower = stricter (only enters near the peak area)\n` +
          `Higher = allows buying deeper pullbacks`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`8%${cur === 8 ? ' ✓' : ''}`, 'oc_lnh_8'),
             Markup.button.callback(`10%${cur === 10 ? ' ✓' : ''}`, 'oc_lnh_10')],
            [Markup.button.callback(`12%${cur === 12 ? ' ✓' : ''}`, 'oc_lnh_12'),
             Markup.button.callback(`15%${cur === 15 ? ' ✓' : ''}`, 'oc_lnh_15')],
            [Markup.button.callback(`18%${cur === 18 ? ' ✓' : ''}`, 'oc_lnh_18'),
             Markup.button.callback(`20%${cur === 20 ? ' ✓' : ''}`, 'oc_lnh_20')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_longnh error: ${e.message}`); }
    });

    for (const v of [8, 10, 12, 15, 18, 20]) {
      this.bot.action(`oc_lnh_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.maxLongNearHigh = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Long max near-high set to ${v}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_lnh_${v} error: ${e.message}`); }
      });
    }

    // Trend structure filter toggle
    this.bot.action('oc_cfg_trend', async (ctx) => {
      try {
        const te = octe();
        te.trendFilter = !te.trendFilter;
        te.saveConfig();
        await ctx.answerCbQuery(`Trend filter ${te.trendFilter ? 'ON — blocks longs in downtrends' : 'OFF'}`);
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_trend error: ${e.message}`); }
    });

    // Pump exhaustion filter toggle
    this.bot.action('oc_cfg_exhaust', async (ctx) => {
      try {
        const te = octe();
        te.exhaustionFilter = !te.exhaustionFilter;
        te.saveConfig();
        await ctx.answerCbQuery(`Exhaustion filter ${te.exhaustionFilter ? 'ON — flips pump-tops to shorts' : 'OFF'}`);
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_exhaust error: ${e.message}`); }
    });

    // OI crowded flip toggle
    this.bot.action('oc_cfg_crowdedflip', async (ctx) => {
      try {
        const te = octe();
        te.crowdedFlip = te.crowdedFlip === false ? true : false;
        te.saveConfig();
        await ctx.answerCbQuery(te.crowdedFlip ? 'OI Crowded Flip ON — flips long→short when OI>60% + funding positive' : 'OI Crowded Flip OFF');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_crowdedflip error: ${e.message}`); }
    });

    // Exhaustion min score setting
    this.bot.action('oc_cfg_exhaust_score', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minExhScore ?? 5;
        await ctx.editMessageText(
          `🔥 <b>ONCHAIN — EXHAUSTION MIN SCORE</b>\n\n` +
          `Current: <b>${cur}</b>\n\n` +
          `Exhaustion scoring axes (max 12):\n` +
          `• Price pump: +1/+2/+3 (5%/10%/15%)\n` +
          `• Near 24h high: +1/+2 (6%/3%)\n` +
          `• OI 4h: +1/+2/+3 (15%/25%/50%)\n` +
          `• Funding: +1/+2 (0.03%/0.1%)\n` +
          `• RSI 5m: +2 (above ${te.minExhRsi ?? 80})\n\n` +
          `Lower = more exhaustion shorts triggered\n` +
          `Higher = only strongest pump-tops flip`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3${cur === 3 ? ' ✓' : ''}`, 'oc_exhs_3'),
             Markup.button.callback(`4${cur === 4 ? ' ✓' : ''}`, 'oc_exhs_4')],
            [Markup.button.callback(`5${cur === 5 ? ' ✓' : ''}`, 'oc_exhs_5'),
             Markup.button.callback(`6${cur === 6 ? ' ✓' : ''}`, 'oc_exhs_6')],
            [Markup.button.callback(`7${cur === 7 ? ' ✓' : ''}`, 'oc_exhs_7'),
             Markup.button.callback(`8${cur === 8 ? ' ✓' : ''}`, 'oc_exhs_8')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_exhaust_score error: ${e.message}`); }
    });

    for (const v of [3, 4, 5, 6, 7, 8]) {
      this.bot.action(`oc_exhs_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.minExhScore = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Exhaustion min score set to ${v}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_exhs_${v} error: ${e.message}`); }
      });
    }

    // Exhaustion min RSI setting
    this.bot.action('oc_cfg_exhaust_rsi', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minExhRsi ?? 80;
        await ctx.editMessageText(
          `🔥 <b>ONCHAIN — EXHAUSTION MIN RSI (5m)</b>\n\n` +
          `Current: <b>${cur}</b>\n\n` +
          `When 5m RSI is above this threshold, it adds +2 to the exhaustion score.\n` +
          `Lower RSI = more likely to add RSI points → more shorts\n` +
          `Higher RSI = only extreme overbought triggers RSI bonus`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`65${cur === 65 ? ' ✓' : ''}`, 'oc_exhr_65'),
             Markup.button.callback(`70${cur === 70 ? ' ✓' : ''}`, 'oc_exhr_70'),
             Markup.button.callback(`73${cur === 73 ? ' ✓' : ''}`, 'oc_exhr_73')],
            [Markup.button.callback(`75${cur === 75 ? ' ✓' : ''}`, 'oc_exhr_75'),
             Markup.button.callback(`77${cur === 77 ? ' ✓' : ''}`, 'oc_exhr_77'),
             Markup.button.callback(`78${cur === 78 ? ' ✓' : ''}`, 'oc_exhr_78')],
            [Markup.button.callback(`80${cur === 80 ? ' ✓' : ''}`, 'oc_exhr_80'),
             Markup.button.callback(`85${cur === 85 ? ' ✓' : ''}`, 'oc_exhr_85'),
             Markup.button.callback(`90${cur === 90 ? ' ✓' : ''}`, 'oc_exhr_90')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_exhaust_rsi error: ${e.message}`); }
    });

    for (const v of [65, 70, 73, 75, 77, 78, 80, 85, 90]) {
      this.bot.action(`oc_exhr_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.minExhRsi = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Exhaustion RSI threshold set to ${v}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_exhr_${v} error: ${e.message}`); }
      });
    }

    // Exhaustion short min onchain score
    this.bot.action('oc_cfg_exhaust_short', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minExhShortScore ?? 0;
        await ctx.editMessageText(
          `🔥 <b>ONCHAIN — EXHAUSTION SHORT MIN SCORE</b>\n\n` +
          `Current: <b>${cur}+</b>\n\n` +
          `Minimum onchain score required for exhaustion/crowded short trades.\n` +
          `Regular shorts use S:${te.minShortScore || 45}+, this is a separate gate for pump-top shorts.\n\n` +
          `Lower = more exhaustion shorts pass\n` +
          `Higher = only high-conviction pump-top shorts`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`30${cur === 30 ? ' ✓' : ''}`, 'oc_exhss_30'),
             Markup.button.callback(`35${cur === 35 ? ' ✓' : ''}`, 'oc_exhss_35'),
             Markup.button.callback(`40${cur === 40 ? ' ✓' : ''}`, 'oc_exhss_40')],
            [Markup.button.callback(`45${cur === 45 ? ' ✓' : ''}`, 'oc_exhss_45'),
             Markup.button.callback(`50${cur === 50 ? ' ✓' : ''}`, 'oc_exhss_50'),
             Markup.button.callback(`55${cur === 55 ? ' ✓' : ''}`, 'oc_exhss_55')],
            [Markup.button.callback(`60${cur === 60 ? ' ✓' : ''}`, 'oc_exhss_60'),
             Markup.button.callback(`65${cur === 65 ? ' ✓' : ''}`, 'oc_exhss_65')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_exhaust_short error: ${e.message}`); }
    });

    for (const v of [30, 35, 40, 45, 50, 55, 60, 65]) {
      this.bot.action(`oc_exhss_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.minExhShortScore = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Exhaustion short min score ${v === 0 ? 'OFF (bypass)' : `set to ${v}`}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_exhss_${v} error: ${e.message}`); }
      });
    }

    // Near-high gate: max % from 24h high for exhaustion to trigger
    this.bot.action('oc_cfg_nearhigh', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.maxNearHigh ?? 10;
        await ctx.editMessageText(
          `🔥 <b>ONCHAIN — EXHAUSTION NEAR-HIGH GATE</b>\n\n` +
          `Current: <b>${cur}%</b>\n\n` +
          `If price is more than this % below the 24h high, the pump top window is considered closed and exhaustion is blocked.\n\n` +
          `Lower = stricter (only catches entries very near the peak)\n` +
          `Higher = looser (allows shorts further from the top)`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`5%${cur === 5 ? ' ✓' : ''}`, 'oc_nh_5'),
             Markup.button.callback(`7%${cur === 7 ? ' ✓' : ''}`, 'oc_nh_7')],
            [Markup.button.callback(`8%${cur === 8 ? ' ✓' : ''}`, 'oc_nh_8'),
             Markup.button.callback(`10%${cur === 10 ? ' ✓' : ''}`, 'oc_nh_10')],
            [Markup.button.callback(`12%${cur === 12 ? ' ✓' : ''}`, 'oc_nh_12'),
             Markup.button.callback(`15%${cur === 15 ? ' ✓' : ''}`, 'oc_nh_15')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_nearhigh error: ${e.message}`); }
    });

    for (const v of [5, 7, 8, 10, 12, 15]) {
      this.bot.action(`oc_nh_${v}`, async (ctx) => {
        try {
          const te = octe();
          te.maxNearHigh = v;
          te.saveConfig();
          await ctx.answerCbQuery(`Near-high gate set to ${v}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_nh_${v} error: ${e.message}`); }
      });
    }

    // 4H candle range threshold
    this.bot.action('oc_cfg_4hrange', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.max4hRange || 15;
        await ctx.editMessageText(
          `📏 <b>ONCHAIN — 4H CANDLE RANGE LIMIT</b>\n\n` +
          `Current: <b>${cur}%</b>\n\n` +
          `Rejects trades when the current or previous 4H candle has a range (high-low) exceeding this threshold.\n\n` +
          `Lower = stricter (skips more pumps)\n` +
          `Higher = looser (enters during bigger moves)`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`10%${cur === 10 ? ' ✓' : ''}`, 'oc_4hr_10'),
             Markup.button.callback(`15%${cur === 15 ? ' ✓' : ''}`, 'oc_4hr_15')],
            [Markup.button.callback(`20%${cur === 20 ? ' ✓' : ''}`, 'oc_4hr_20'),
             Markup.button.callback(`25%${cur === 25 ? ' ✓' : ''}`, 'oc_4hr_25')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_4hrange error: ${e.message}`); }
    });
    for (const val of [10, 15, 20, 25]) {
      this.bot.action(`oc_4hr_${val}`, async (ctx) => {
        try {
          const te = octe();
          te.max4hRange = val;
          te.saveConfig();
          await ctx.answerCbQuery(`4H range limit set to ${val}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_4hr_${val} error: ${e.message}`); }
      });
    }

    // OI gate threshold for longs
    this.bot.action('oc_cfg_oigate', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minOiLong ?? 10;
        await ctx.editMessageText(
          `📊 <b>ONCHAIN — OI GATE (Long Entry)</b>\n\n` +
          `Current: <b>${cur}%</b>\n\n` +
          `Minimum OI 4h change required to enter longs. Also used as the bull-point threshold in direction scoring.\n\n` +
          `Lower = more long entries (catches early momentum)\n` +
          `Higher = stricter (only enters on confirmed OI buildup)\n\n` +
          `⚠️ Below 5% risks entering without real momentum confirmation.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3%${cur === 3 ? ' ✓' : ''}`, 'oc_oi_3'),
             Markup.button.callback(`5%${cur === 5 ? ' ✓' : ''}`, 'oc_oi_5')],
            [Markup.button.callback(`7%${cur === 7 ? ' ✓' : ''}`, 'oc_oi_7'),
             Markup.button.callback(`10%${cur === 10 ? ' ✓' : ''}`, 'oc_oi_10')],
            [Markup.button.callback(`15%${cur === 15 ? ' ✓' : ''}`, 'oc_oi_15'),
             Markup.button.callback(`20%${cur === 20 ? ' ✓' : ''}`, 'oc_oi_20')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_oigate error: ${e.message}`); }
    });
    for (const val of [3, 5, 7, 10, 15, 20]) {
      this.bot.action(`oc_oi_${val}`, async (ctx) => {
        try {
          const te = octe();
          te.minOiLong = val;
          te.saveConfig();
          await ctx.answerCbQuery(`OI gate set to ${val}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_oi_${val} error: ${e.message}`); }
      });
    }

    this.bot.action('oc_cfg_drift', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.maxDriftPct;
        await ctx.editMessageText(
          `🔁 <b>ONCHAIN — RE-ENTRY DRIFT LIMIT</b>\n\n` +
          `Current: <b>${cur}%</b>\n\n` +
          `Blocks re-entry if price has drifted more than this % from the last entry price (in the trade direction).\n\n` +
          `Lower = stricter (prevents chasing pumps)\n` +
          `Higher = looser (allows wider re-entries)`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`1%${cur === 1 ? ' ✓' : ''}`, 'oc_drift_1'),
             Markup.button.callback(`2%${cur === 2 ? ' ✓' : ''}`, 'oc_drift_2'),
             Markup.button.callback(`3%${cur === 3 ? ' ✓' : ''}`, 'oc_drift_3')],
            [Markup.button.callback(`5%${cur === 5 ? ' ✓' : ''}`, 'oc_drift_5'),
             Markup.button.callback(`7%${cur === 7 ? ' ✓' : ''}`, 'oc_drift_7'),
             Markup.button.callback(`10%${cur === 10 ? ' ✓' : ''}`, 'oc_drift_10')],
            [Markup.button.callback(`15%${cur === 15 ? ' ✓' : ''}`, 'oc_drift_15'),
             Markup.button.callback(`20%${cur === 20 ? ' ✓' : ''}`, 'oc_drift_20'),
             Markup.button.callback(`OFF${cur === 0 ? ' ✓' : ''}`, 'oc_drift_0')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_drift error: ${e.message}`); }
    });
    for (const val of [0, 1, 2, 3, 5, 7, 10, 15, 20]) {
      this.bot.action(`oc_drift_${val}`, async (ctx) => {
        try {
          const te = octe();
          te.maxDriftPct = val;
          te.saveConfig();
          await ctx.answerCbQuery(val === 0 ? 'Re-entry drift check OFF' : `Re-entry drift limit set to ${val}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_drift_${val} error: ${e.message}`); }
      });
    }

    this.bot.action('oc_cfg_symcap', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.maxDailyLossPerSymbol;
        await ctx.editMessageText(
          `🚫 <b>ONCHAIN — PER-SYMBOL DAILY LOSS CAP</b>\n\n` +
          `Current: <b>$${cur || 'OFF'}</b>\n\n` +
          `Blocks re-entry on a coin if net P&amp;L on that symbol today exceeds this loss.\n` +
          `Resets at <b>midnight UTC</b> daily.\n\n` +
          `Prevents the bot from repeatedly entering the same losing coin.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$5${cur === 5 ? ' ✓' : ''}`, 'oc_symcap_5'),
             Markup.button.callback(`$10${cur === 10 ? ' ✓' : ''}`, 'oc_symcap_10'),
             Markup.button.callback(`$15${cur === 15 ? ' ✓' : ''}`, 'oc_symcap_15')],
            [Markup.button.callback(`$20${cur === 20 ? ' ✓' : ''}`, 'oc_symcap_20'),
             Markup.button.callback(`$25${cur === 25 ? ' ✓' : ''}`, 'oc_symcap_25'),
             Markup.button.callback(`$50${cur === 50 ? ' ✓' : ''}`, 'oc_symcap_50')],
            [Markup.button.callback(`OFF${cur === 0 ? ' ✓' : ''}`, 'oc_symcap_0')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_symcap error: ${e.message}`); }
    });
    for (const val of [0, 5, 10, 15, 20, 25, 50]) {
      this.bot.action(`oc_symcap_${val}`, async (ctx) => {
        try {
          const te = octe();
          te.maxDailyLossPerSymbol = val;
          te.saveConfig();
          await ctx.answerCbQuery(val === 0 ? 'Per-symbol daily cap OFF' : `Per-symbol daily cap set to $${val}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_symcap_${val} error: ${e.message}`); }
      });
    }

    // ── HARD COOLDOWN ──
    this.bot.action('oc_cfg_hardcd', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minCooldownMinutes ?? 0;
        await ctx.editMessageText(
          `⏱️ <b>HARD COOLDOWN (minutes)</b>\n\n` +
          `Current: <b>${cur > 0 ? cur + ' min' : 'OFF'}</b>\n\n` +
          `Minimum time between trades on the same symbol.\n` +
          `<b>Cannot be bypassed</b> — no flip, no reversal, no high score overrides.\n` +
          `Prevents whipsaw re-entries like NMR 5x in 2 hours.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`OFF${cur === 0 ? ' ✓' : ''}`, 'oc_hardcd_0'),
             Markup.button.callback(`15m${cur === 15 ? ' ✓' : ''}`, 'oc_hardcd_15'),
             Markup.button.callback(`30m${cur === 30 ? ' ✓' : ''}`, 'oc_hardcd_30')],
            [Markup.button.callback(`45m${cur === 45 ? ' ✓' : ''}`, 'oc_hardcd_45'),
             Markup.button.callback(`60m${cur === 60 ? ' ✓' : ''}`, 'oc_hardcd_60'),
             Markup.button.callback(`90m${cur === 90 ? ' ✓' : ''}`, 'oc_hardcd_90')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_hardcd error: ${e.message}`); }
    });
    for (const val of [0, 15, 30, 45, 60, 90]) {
      this.bot.action(`oc_hardcd_${val}`, async (ctx) => {
        try {
          const te = octe();
          te.minCooldownMinutes = val;
          te.saveConfig();
          await ctx.answerCbQuery(val === 0 ? 'Hard cooldown OFF' : `Hard cooldown set to ${val} min`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_hardcd_${val} error: ${e.message}`); }
      });
    }

    // ── FUNDING GATE (block longs when funding deeply negative) ──
    this.bot.action('oc_cfg_fundgate', async (ctx) => {
      try {
        try { await ctx.answerCbQuery(); } catch (e) {}
        const te = octe();
        const cur = te.maxLongFunding ?? 0;
        await ctx.editMessageText(
          `💰 <b>LONG FUNDING GATE</b>\n\n` +
          `Current: <b>${cur < 0 ? (cur * 100).toFixed(2) + '%' : 'OFF'}</b>\n\n` +
          `Blocks LONG entries when funding rate is below this threshold.\n` +
          `Deeply negative funding = shorts are crowded = squeeze risk for longs.\n\n` +
          `Example: -0.05% blocks longs when funding is below -0.05%`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`OFF${cur === 0 ? ' ✓' : ''}`, 'oc_fundgate_0'),
             Markup.button.callback(`-0.03%${cur === -0.0003 ? ' ✓' : ''}`, 'oc_fundgate_3')],
            [Markup.button.callback(`-0.05%${cur === -0.0005 ? ' ✓' : ''}`, 'oc_fundgate_5'),
             Markup.button.callback(`-0.10%${cur === -0.001 ? ' ✓' : ''}`, 'oc_fundgate_10')],
            [Markup.button.callback(`-0.15%${cur === -0.0015 ? ' ✓' : ''}`, 'oc_fundgate_15'),
             Markup.button.callback(`-0.20%${cur === -0.002 ? ' ✓' : ''}`, 'oc_fundgate_20')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_fundgate error: ${e.stack || e.message}`); }
    });
    for (const [label, val] of [[0, 0], [3, -0.0003], [5, -0.0005], [10, -0.001], [15, -0.0015], [20, -0.002]]) {
      this.bot.action(`oc_fundgate_${label}`, async (ctx) => {
        try {
          const te = octe();
          te.maxLongFunding = val;
          te.saveConfig();
          await ctx.answerCbQuery(val === 0 ? 'Funding gate OFF' : `Long funding gate: ${(val * 100).toFixed(2)}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_fundgate_${label} error: ${e.message}`); }
      });
    }

    // ── BIAS ALIGNMENT FILTER ──
    this.bot.action('oc_cfg_biasalign', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const on = te.biasAlignFilter;
        await ctx.editMessageText(
          `🧭 <b>ONCHAIN — BIAS ALIGNMENT FILTER</b>\n\n` +
          `Current: <b>${on ? 'ON' : 'OFF'}</b>\n\n` +
          `<i>Blocks longs when funding bias is bearish, and shorts when bias is bullish.\n` +
          `Data shows 56% of max_loss blowups entered against funding bias.\n` +
          `This filter would have prevented 15 of 27 worst trades.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`ON${on ? ' ✓' : ''}`, 'oc_biasalign_on'),
             Markup.button.callback(`OFF${!on ? ' ✓' : ''}`, 'oc_biasalign_off')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_biasalign error: ${e.message}`); }
    });
    this.bot.action('oc_biasalign_on', async (ctx) => {
      try {
        octe().biasAlignFilter = true; octe().saveConfig();
        await ctx.answerCbQuery('Bias alignment filter ON');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_biasalign error: ${e.message}`); }
    });
    this.bot.action('oc_biasalign_off', async (ctx) => {
      try {
        octe().biasAlignFilter = false; octe().saveConfig();
        await ctx.answerCbQuery('Bias alignment filter OFF');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_biasalign error: ${e.message}`); }
    });

    this.bot.action('oc_cfg_ls', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.minTopLS;
        await ctx.editMessageText(
          `📊 <b>ONCHAIN — L/S POSITIONING FILTER</b>\n\n` +
          `Current: <b>${cur > 0 ? cur.toFixed(2) : 'OFF'}</b>\n\n` +
          `Blocks LONG entries when top traders' Long/Short ratio is below this threshold.\n` +
          `Blocks SHORT entries when L/S is above the inverse (1/threshold).\n\n` +
          `<b>OFF</b> = Recommended. Data shows low L/S coins like BR still produce big winners.\n` +
          `<b>0.30</b> = Very loose — only blocks extreme shorts\n` +
          `<b>0.50</b> = Moderate\n` +
          `<b>0.75</b> = Strict (old default — blocked BR at 0.278)`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`OFF${cur === 0 ? ' ✓' : ''}`, 'oc_ls_0'),
             Markup.button.callback(`0.20${cur === 0.2 ? ' ✓' : ''}`, 'oc_ls_020'),
             Markup.button.callback(`0.25${cur === 0.25 ? ' ✓' : ''}`, 'oc_ls_025')],
            [Markup.button.callback(`0.30${cur === 0.3 ? ' ✓' : ''}`, 'oc_ls_030'),
             Markup.button.callback(`0.50${cur === 0.5 ? ' ✓' : ''}`, 'oc_ls_050')],
            [Markup.button.callback(`0.75${cur === 0.75 ? ' ✓' : ''}`, 'oc_ls_075'),
             Markup.button.callback(`1.00${cur === 1 ? ' ✓' : ''}`, 'oc_ls_100')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_ls error: ${e.message}`); }
    });
    for (const [label, val] of [['0', 0], ['020', 0.2], ['025', 0.25], ['030', 0.3], ['050', 0.5], ['075', 0.75], ['100', 1]]) {
      this.bot.action(`oc_ls_${label}`, async (ctx) => {
        try {
          const te = octe();
          te.minTopLS = val;
          te.saveConfig();
          await ctx.answerCbQuery(val === 0 ? 'L/S filter OFF' : `L/S filter set to ${val.toFixed(2)}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_ls_${label} error: ${e.message}`); }
      });
    }

    this.bot.action('oc_cfg_riskfit', async (ctx) => {
      try {
        const te = octe();
        te.riskFitSizing = !te.riskFitSizing; te.saveConfig();
        await ctx.answerCbQuery(`Risk-fit sizing ${te.riskFitSizing ? 'ON' : 'OFF'}`);
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_riskfit error: ${e.message}`); }
    });

    this.bot.action('oc_cfg_confscale', async (ctx) => {
      try {
        const te = octe();
        te.confidenceScaling = !te.confidenceScaling; te.saveConfig();
        await ctx.answerCbQuery(`Confidence scaling ${te.confidenceScaling ? 'ON — low score = 50-75% size' : 'OFF — always full size'}`);
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_cfg_confscale error: ${e.message}`); }
    });

    // oc_ EXCHANGES
    this.bot.action('oc_cfg_exchanges', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const exchanges = ['binance', 'bybit'];
        let desc = `🔗 <b>ONCHAIN — EXCHANGES</b>\n\n`;
        desc += `Enable/disable exchanges for onchain trades.\nDisabled exchanges won't receive new trades.\n\n`;
        for (const ex of exchanges) {
          const disabled = te.disabledExchanges?.has(ex);
          const hasKey = !!(te.exchanges[ex]?.apiKey);
          desc += `${disabled ? '❌' : '✅'} <b>${ex}</b>${hasKey ? '' : ' (no API key)'}\n`;
        }
        await ctx.editMessageText(desc, {
          parse_mode: 'HTML',
          reply_markup: Markup.inlineKeyboard([
            exchanges.map(ex => {
              const disabled = te.disabledExchanges?.has(ex);
              return Markup.button.callback(`${disabled ? '❌' : '✅'} ${ex}`, `oc_ex_${ex}`);
            }),
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup,
        });
      } catch (e) { logger.error(`oc_cfg_exchanges error: ${e.message}`); }
    });
    for (const exId of ['binance', 'bybit']) {
      this.bot.action(`oc_ex_${exId}`, async (ctx) => {
        try {
          const te = octe();
          if (!te.disabledExchanges) te.disabledExchanges = new Set();
          if (te.disabledExchanges.has(exId)) { te.disabledExchanges.delete(exId); }
          else { te.disabledExchanges.add(exId); }
          te.saveConfig();
          await ctx.answerCbQuery(`${exId}: ${te.disabledExchanges.has(exId) ? 'disabled' : 'enabled'}`);
          await ctx.deleteMessage().catch(() => {});
          await showOcSettings(ctx, true);
        } catch (e) { logger.error(`oc_ex toggle error: ${e.message}`); }
      });
    }

    // oc_ LOSS BUFFER
    this.bot.action('oc_cfg_lossbuf', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const effCap = te.maxLossPerTrade > 0 ? `$${(te.maxLossPerTrade * te.lossBufferPct / 100).toFixed(1)}` : '—';
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — LOSS BUFFER</b>\n\n` +
          `Current: <b>${te.lossBufferPct}%</b> (closes at ${effCap} of $${te.maxLossPerTrade} cap)\n\n` +
          `<i>Closes trade early to avoid overshooting the loss cap.\n100% = close exactly at cap (may overshoot).\n80% = close at 80% of cap (safer).</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`60%${ocCheck(60, te.lossBufferPct)}`, 'oc_buf_60'),
             Markup.button.callback(`70%${ocCheck(70, te.lossBufferPct)}`, 'oc_buf_70'),
             Markup.button.callback(`80%${ocCheck(80, te.lossBufferPct)}`, 'oc_buf_80')],
            [Markup.button.callback(`90%${ocCheck(90, te.lossBufferPct)}`, 'oc_buf_90'),
             Markup.button.callback(`100%${ocCheck(100, te.lossBufferPct)}`, 'oc_buf_100')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_lossbuf error: ${e.message}`); }
    });
    for (const pct of [60, 70, 80, 90, 100]) {
      this.bot.action(`oc_buf_${pct}`, async (ctx) => {
        try {
          octe().lossBufferPct = pct; octe().saveConfig();
          await ctx.answerCbQuery(`Loss buffer: ${pct}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_buf error: ${e.message}`); }
      });
    }

    // oc_ BREAKEVEN THRESHOLD
    this.bot.action('oc_cfg_be', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const pricePct = (te.profitProtectLevPnl / te.defaultLeverage).toFixed(2);
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — BREAKEVEN TRIGGER</b>\n\n` +
          `Current: <b>${te.profitProtectLevPnl}% leveraged ROI</b>\n` +
          `At ${te.defaultLeverage}x leverage = <b>${pricePct}%</b> price move\n\n` +
          `<i>Once a trade reaches this ROI, SL moves to entry (breakeven).\nLower = safer (triggers sooner), higher = gives more room.\nTrail giveback: ${(te.trailGivebackPct * 100).toFixed(0)}% — how much of profit SL can retrace.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`5%${ocCheck(5, te.profitProtectLevPnl)}`, 'oc_be_5'),
             Markup.button.callback(`10%${ocCheck(10, te.profitProtectLevPnl)}`, 'oc_be_10'),
             Markup.button.callback(`15%${ocCheck(15, te.profitProtectLevPnl)}`, 'oc_be_15')],
            [Markup.button.callback(`20%${ocCheck(20, te.profitProtectLevPnl)}`, 'oc_be_20'),
             Markup.button.callback(`25%${ocCheck(25, te.profitProtectLevPnl)}`, 'oc_be_25'),
             Markup.button.callback(`35%${ocCheck(35, te.profitProtectLevPnl)}`, 'oc_be_35')],
            [Markup.button.callback(`Trail: 25%${ocCheck(0.25, te.trailGivebackPct)}`, 'oc_trail_25'),
             Markup.button.callback(`Trail: 40%${ocCheck(0.40, te.trailGivebackPct)}`, 'oc_trail_40'),
             Markup.button.callback(`Trail: 50%${ocCheck(0.50, te.trailGivebackPct)}`, 'oc_trail_50')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_be error: ${e.message}`); }
    });
    for (const roi of [5, 10, 15, 20, 25, 35]) {
      this.bot.action(`oc_be_${roi}`, async (ctx) => {
        try {
          octe().profitProtectLevPnl = roi; octe().saveConfig();
          await ctx.answerCbQuery(`Breakeven at ${roi}% ROI`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_be error: ${e.message}`); }
      });
    }
    for (const pct of [0.25, 0.40, 0.50]) {
      this.bot.action(`oc_trail_${Math.round(pct * 100)}`, async (ctx) => {
        try {
          octe().trailGivebackPct = pct; octe().saveConfig();
          await ctx.answerCbQuery(`Trail giveback: ${Math.round(pct * 100)}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_trail error: ${e.message}`); }
      });
    }

    // ── PROFIT PROTECT PCT (price %) ──
    this.bot.action('oc_cfg_pppct', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `📈 <b>ONCHAIN — BE PRICE THRESHOLD</b>\n\n` +
          `Current: <b>${te.profitProtectPct}%</b> price move\n` +
          `At ${te.defaultLeverage}x leverage = <b>${(te.profitProtectPct * te.defaultLeverage).toFixed(1)}%</b> ROI\n\n` +
          `<i>Minimum price move before SL trails to breakeven.\nToo low = chokes small winners. Too high = gives back profit.\nWorks with OR logic alongside BE ROI (${te.profitProtectLevPnl}%) — whichever hits first.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`1%${ocCheck(1, te.profitProtectPct)}`, 'oc_pppct_1'),
             Markup.button.callback(`1.5%${ocCheck(1.5, te.profitProtectPct)}`, 'oc_pppct_1.5'),
             Markup.button.callback(`2%${ocCheck(2, te.profitProtectPct)}`, 'oc_pppct_2')],
            [Markup.button.callback(`2.5%${ocCheck(2.5, te.profitProtectPct)}`, 'oc_pppct_2.5'),
             Markup.button.callback(`3%${ocCheck(3, te.profitProtectPct)}`, 'oc_pppct_3'),
             Markup.button.callback(`4%${ocCheck(4, te.profitProtectPct)}`, 'oc_pppct_4')],
            [Markup.button.callback(`5%${ocCheck(5, te.profitProtectPct)}`, 'oc_pppct_5')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_pppct error: ${e.message}`); }
    });
    for (const pct of [1, 1.5, 2, 2.5, 3, 4, 5]) {
      this.bot.action(`oc_pppct_${pct}`, async (ctx) => {
        try {
          octe().profitProtectPct = pct; octe().saveConfig();
          await ctx.answerCbQuery(`BE price threshold: ${pct}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_pppct error: ${e.message}`); }
      });
    }

    // ── TP1 EXIT % ──
    this.bot.action('oc_cfg_tp1', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — TP1 CLOSE %</b>\n\n` +
          `Current: <b>${(te.tp1ClosePct * 100).toFixed(0)}%</b> of position closed at TP1\n\n` +
          `<i>Higher = bank more profit early (safer).\nLower = keep more for TP2/TP3 (bigger upside).</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`25%${ocCheck(0.25, te.tp1ClosePct)}`, 'oc_tp1_25'),
             Markup.button.callback(`33%${ocCheck(0.33, te.tp1ClosePct)}`, 'oc_tp1_33'),
             Markup.button.callback(`50%${ocCheck(0.50, te.tp1ClosePct)}`, 'oc_tp1_50')],
            [Markup.button.callback(`67%${ocCheck(0.67, te.tp1ClosePct)}`, 'oc_tp1_67'),
             Markup.button.callback(`75%${ocCheck(0.75, te.tp1ClosePct)}`, 'oc_tp1_75'),
             Markup.button.callback(`100%${ocCheck(1.0, te.tp1ClosePct)}`, 'oc_tp1_100')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_tp1 error: ${e.message}`); }
    });
    for (const pct of [25, 33, 50, 67, 75, 100]) {
      this.bot.action(`oc_tp1_${pct}`, async (ctx) => {
        try {
          octe().tp1ClosePct = pct / 100; octe().saveConfig();
          await ctx.answerCbQuery(`TP1 closes ${pct}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_tp1 error: ${e.message}`); }
      });
    }

    // ── TP2 EXIT % ──
    this.bot.action('oc_cfg_tp2', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — TP2 CLOSE %</b>\n\n` +
          `Current: <b>${te.tp2ClosePct >= 1 ? 'ALL (100%)' : (te.tp2ClosePct * 100).toFixed(0) + '%'}</b> of remaining closed at TP2\n\n` +
          `<i>100% = close everything at TP2, trade done (recommended for onchain).\nLower % keeps a runner for TP3/TP4.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`33%${ocCheck(0.33, te.tp2ClosePct)}`, 'oc_tp2_33'),
             Markup.button.callback(`50%${ocCheck(0.50, te.tp2ClosePct)}`, 'oc_tp2_50'),
             Markup.button.callback(`75%${ocCheck(0.75, te.tp2ClosePct)}`, 'oc_tp2_75')],
            [Markup.button.callback(`ALL (100%)${ocCheck(1.0, te.tp2ClosePct)}`, 'oc_tp2_100')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_tp2 error: ${e.message}`); }
    });
    for (const pct of [33, 50, 75, 100]) {
      this.bot.action(`oc_tp2_${pct}`, async (ctx) => {
        try {
          octe().tp2ClosePct = pct / 100; octe().saveConfig();
          await ctx.answerCbQuery(`TP2 closes ${pct}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_tp2 error: ${e.message}`); }
      });
    }

    // ── TRADING HOURS ──
    this.bot.action('oc_cfg_hours', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const hasHours = te.tradingHours?.length > 0;
        const hoursDesc = hasHours
          ? te.tradingHours.map(([s, e]) => {
              const ws = (s + 1) % 24, we = (e + 1) % 24;
              const fmt = h => { const h12 = h % 12 || 12; return h12 + (h >= 12 ? 'PM' : 'AM'); };
              return `${fmt(ws)}-${fmt(we)} WAT (${s}-${e} UTC)`;
            }).join('\n')
          : '24/7 (no restrictions)';
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — TRADING HOURS</b>\n\n` +
          `Current:\n<b>${hoursDesc}</b>\n\n` +
          `<b>Best hours (data):</b>\n` +
          `✅ 8PM-1AM WAT (19-0 UTC) — 60-67% WR\n` +
          `✅ 7-8AM WAT (6-7 UTC) — 50-62% WR\n` +
          `✅ 3-4AM WAT (2-3 UTC) — 60% WR\n\n` +
          `<b>Worst hours:</b>\n` +
          `❌ 5AM WAT (4 UTC) — 19% WR\n` +
          `❌ 5-8PM WAT (16-18 UTC) — 17-18% WR, -$92 PnL\n\n` +
          `<i>Pick a preset or 24/7 to trade all hours:</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('🌙 Safe: Skip 5AM + 5-8PM WAT', 'oc_hrs_safe')],
            [Markup.button.callback('🎯 Best only: 6AM-5PM + 8PM-5AM WAT', 'oc_hrs_best')],
            [Markup.button.callback('🌅 Morning: 1AM-12PM WAT (00-11 UTC)', 'oc_hrs_morning')],
            [Markup.button.callback('🔓 24/7 (no restrictions)', 'oc_hrs_247')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_hours error: ${e.message}`); }
    });

    this.bot.action('oc_hrs_safe', async (ctx) => {
      try {
        await ctx.answerCbQuery('Hours: skip 5AM + 5-8PM WAT');
        octe().tradingHours = [[0, 4], [5, 16], [19, 24]];
        await octe().saveConfig();
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_hrs error: ${e.message}`); await ctx.answerCbQuery('Error: ' + e.message).catch(() => {}); }
    });
    this.bot.action('oc_hrs_best', async (ctx) => {
      try {
        await ctx.answerCbQuery('Hours: best windows only');
        octe().tradingHours = [[0, 4], [5, 9], [11, 16], [19, 24]];
        await octe().saveConfig();
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_hrs error: ${e.message}`); await ctx.answerCbQuery('Error: ' + e.message).catch(() => {}); }
    });
    this.bot.action('oc_hrs_morning', async (ctx) => {
      try {
        await ctx.answerCbQuery('Hours: morning only (00-11 UTC)');
        octe().tradingHours = [[0, 11]];
        await octe().saveConfig();
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_hrs error: ${e.message}`); await ctx.answerCbQuery('Error: ' + e.message).catch(() => {}); }
    });
    this.bot.action('oc_hrs_247', async (ctx) => {
      try {
        await ctx.answerCbQuery('Hours: 24/7');
        octe().tradingHours = [];
        await octe().saveConfig();
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_hrs error: ${e.message}`); await ctx.answerCbQuery('Error: ' + e.message).catch(() => {}); }
    });

    // Entry mode toggle
    this.bot.action('oc_cfg_entry', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const cur = te.entryMode === 'hybrid' ? `HYBRID (>${te.hybridThreshold}% → pullback)` : te.entryMode === 'market' ? 'MARKET' : 'PULLBACK';
        await ctx.editMessageText(
          `🔗 <b>ONCHAIN — ENTRY MODE</b>\n\n` +
          `Current: <b>${cur}</b>\n\n` +
          `<b>⚡ MARKET</b> — Enter immediately when signal fires\n` +
          `  + Never misses a trade\n` +
          `  - Can enter at pump top on overextended coins\n\n` +
          `<b>🎯 PULLBACK</b> — Queue signal, wait for 5m zone sweep\n` +
          `  + Better entry price when pullback happens\n` +
          `  - Misses fast runners (5% cancel, 30min timeout)\n\n` +
          `<b>🔀 HYBRID</b> — Market for fresh moves, pullback for pumped coins\n` +
          `  + Best of both: catches early runners at market\n` +
          `  + Waits for pullback on overextended moves (>${te.hybridThreshold}%)\n` +
          `  + Extended timeout (90min) + wider threshold (20%) for pumps\n` +
          `  + Pullback bounce detection after peak retracement\n\n` +
          `<i>Hybrid recommended — avoids pump-top entries while keeping speed.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`⚡ Market${te.entryMode === 'market' ? ' ✓' : ''}`, 'oc_entry_market')],
            [Markup.button.callback(`🎯 Pullback${te.entryMode === 'pullback' ? ' ✓' : ''}`, 'oc_entry_pullback')],
            [Markup.button.callback(`🔀 Hybrid${te.entryMode === 'hybrid' ? ' ✓' : ''}`, 'oc_entry_hybrid')],
            ...(te.entryMode === 'hybrid' ? [[Markup.button.callback(`📏 Threshold: ${te.hybridThreshold}%`, 'oc_cfg_hybridpct')]] : []),
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_entry error: ${e.message}`); }
    });

    this.bot.action('oc_entry_market', async (ctx) => {
      try {
        octe().entryMode = 'market';
        octe().saveConfig();
        await ctx.answerCbQuery('Entry: Market (instant)');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_entry error: ${e.message}`); }
    });
    this.bot.action('oc_entry_pullback', async (ctx) => {
      try {
        octe().entryMode = 'pullback';
        octe().saveConfig();
        await ctx.answerCbQuery('Entry: Pullback (zone sweep)');
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_entry error: ${e.message}`); }
    });
    this.bot.action('oc_entry_hybrid', async (ctx) => {
      try {
        octe().entryMode = 'hybrid';
        octe().saveConfig();
        await ctx.answerCbQuery(`Entry: Hybrid (>${octe().hybridThreshold}% → pullback)`);
        await showOcSettings(ctx);
      } catch (e) { logger.error(`oc_entry error: ${e.message}`); }
    });
    this.bot.action('oc_cfg_hybridpct', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        await ctx.editMessageText(
          `📏 <b>HYBRID THRESHOLD</b>\n\n` +
          `Current: <b>${te.hybridThreshold}%</b>\n\n` +
          `If a coin's price already moved more than this %, use pullback entry instead of market.\n\n` +
          `Lower = more pullbacks (safer but misses more)\nHigher = more market entries (faster but riskier)`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`20%${te.hybridThreshold === 20 ? ' ✓' : ''}`, 'oc_hybpct_20'),
             Markup.button.callback(`25%${te.hybridThreshold === 25 ? ' ✓' : ''}`, 'oc_hybpct_25'),
             Markup.button.callback(`30%${te.hybridThreshold === 30 ? ' ✓' : ''}`, 'oc_hybpct_30')],
            [Markup.button.callback(`40%${te.hybridThreshold === 40 ? ' ✓' : ''}`, 'oc_hybpct_40'),
             Markup.button.callback(`50%${te.hybridThreshold === 50 ? ' ✓' : ''}`, 'oc_hybpct_50'),
             Markup.button.callback(`75%${te.hybridThreshold === 75 ? ' ✓' : ''}`, 'oc_hybpct_75')],
            [Markup.button.callback('⬅️ Back', 'oc_cfg_entry')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_hybridpct error: ${e.message}`); }
    });
    for (const pct of [20, 25, 30, 40, 50, 75]) {
      this.bot.action(`oc_hybpct_${pct}`, async (ctx) => {
        try {
          octe().hybridThreshold = pct;
          octe().saveConfig();
          await ctx.answerCbQuery(`Hybrid threshold: ${pct}%`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_hybpct error: ${e.message}`); }
      });
    }

    // ── TP TARGETS CONFIG ──
    this.bot.action('oc_cfg_tpmult', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = octe();
        const preset = te.tpMultPreset || 'default';
        const ck = (v) => v === preset ? ' ✓' : '';
        await ctx.editMessageText(
          `🎯 <b>ONCHAIN — TP TARGETS</b>\n\n` +
          `Current: <b>${preset.toUpperCase()}</b>\n` +
          `TP1: ${te.tp1Mult}x ATR (cap ${te.tpCapPct1}%) → close ${(te.tp1ClosePct * 100).toFixed(0)}%\n` +
          `TP2: ${te.tp2Mult}x ATR (cap ${te.tpCapPct2}%) → close ${(te.tp2ClosePct >= 1 ? 'ALL' : (te.tp2ClosePct * 100).toFixed(0) + '%')}\n` +
          `TP3: ${te.tp3Mult}x ATR (cap ${te.tpCapPct3}%)\n\n` +
          `<i>Data: tighter TPs hit more often.\nCurrent TP1 hit rate: 9%. Tight = 15%.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`DEFAULT (1.2x/2.5x/4x)${ck('default')}`, 'oc_tpmult_default')],
            [Markup.button.callback(`TIGHT (0.5x/1.0x/2x)${ck('tight')}`, 'oc_tpmult_tight')],
            [Markup.button.callback(`MEDIUM (0.75x/1.5x/2.5x)${ck('medium')}`, 'oc_tpmult_medium')],
            [Markup.button.callback(`WIDE (1.5x/3x/5x)${ck('wide')}`, 'oc_tpmult_wide')],
            [Markup.button.callback(`--- TP CAPS ---`, 'noop')],
            [Markup.button.callback(`TP1 cap: ${te.tpCapPct1}%`, 'oc_tpcap_1'),
             Markup.button.callback(`TP2 cap: ${te.tpCapPct2}%`, 'oc_tpcap_2'),
             Markup.button.callback(`TP3 cap: ${te.tpCapPct3}%`, 'oc_tpcap_3')],
            [Markup.button.callback('⬅️ Back', 'oc_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`oc_cfg_tpmult error: ${e.message}`); }
    });
    const tpPresets = {
      default: { tp1Mult: 1.2, tp2Mult: 2.5, tp3Mult: 4.0, tpCapPct1: 3, tpCapPct2: 6, tpCapPct3: 10 },
      tight:   { tp1Mult: 0.5, tp2Mult: 1.0, tp3Mult: 2.0, tpCapPct1: 2, tpCapPct2: 4, tpCapPct3: 8 },
      medium:  { tp1Mult: 0.75, tp2Mult: 1.5, tp3Mult: 2.5, tpCapPct1: 2, tpCapPct2: 5, tpCapPct3: 8 },
      wide:    { tp1Mult: 1.5, tp2Mult: 3.0, tp3Mult: 5.0, tpCapPct1: 5, tpCapPct2: 10, tpCapPct3: 15 },
    };
    for (const [name, vals] of Object.entries(tpPresets)) {
      this.bot.action(`oc_tpmult_${name}`, async (ctx) => {
        try {
          const te = octe();
          te.tpMultPreset = name;
          Object.assign(te, vals);
          te.saveConfig();
          await ctx.answerCbQuery(`TP targets: ${name.toUpperCase()}`);
          await showOcSettings(ctx);
        } catch (e) { logger.error(`oc_tpmult_${name} error: ${e.message}`); }
      });
    }
    for (const idx of [1, 2, 3]) {
      this.bot.action(`oc_tpcap_${idx}`, async (ctx) => {
        try {
          await ctx.answerCbQuery();
          const te = octe();
          const key = `tpCapPct${idx}`;
          const cur = te[key];
          const opts = idx === 1 ? [1, 2, 3, 5] : idx === 2 ? [3, 4, 5, 6, 8, 10] : [5, 8, 10, 12, 15];
          await ctx.editMessageText(
            `🎯 <b>TP${idx} CAP %</b>\n\nCurrent: <b>${cur}%</b>\nMax % move for TP${idx} regardless of ATR.`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              ...opts.map(v => [Markup.button.callback(`${v}%${v === cur ? ' ✓' : ''}`, `oc_tpcapset_${idx}_${v}`)]),
              [Markup.button.callback('⬅️ Back', 'oc_cfg_tpmult')],
            ]).reply_markup }
          );
        } catch (e) { logger.error(`oc_tpcap error: ${e.message}`); }
      });
      const capOpts = idx === 1 ? [1, 2, 3, 5] : idx === 2 ? [3, 4, 5, 6, 8, 10] : [5, 8, 10, 12, 15];
      for (const v of capOpts) {
        this.bot.action(`oc_tpcapset_${idx}_${v}`, async (ctx) => {
          try {
            const te = octe();
            te[`tpCapPct${idx}`] = v;
            te.tpMultPreset = 'custom';
            te.saveConfig();
            await ctx.answerCbQuery(`TP${idx} cap: ${v}%`);
            await showOcSettings(ctx);
          } catch (e) { logger.error(`oc_tpcapset error: ${e.message}`); }
        });
      }
    }

    // Also wire /onchainsettings command to show the inline panel
    this.bot.command('onchainsettings', async (ctx) => {
      if (!octe()) return ctx.reply('Not initialized.');
      await showOcSettings(ctx, true);
    });

    this.bot.command('onchainclose', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      try {
        const symbol = (ctx.message.text.split(' ')[1] || '').toUpperCase();
        if (!symbol) return ctx.replyWithHTML('Usage: <code>/onchainclose UAI</code>\n\nOr use /onchainopen for inline buttons.');
        const result = await this.onchainTradeExecutor.closeBySymbol(symbol);
        if (!result) return ctx.replyWithHTML(`⚠️ No open onchain position for <b>${symbol}</b>`);
        const emoji = result.pnlUsd >= 0 ? '✅' : '❌';
        ctx.replyWithHTML(
          `${emoji} <b>[ONCHAIN] Position closed</b> — $${result.trade.symbol}\n\n` +
          `${result.trade.direction === 'long' ? '🟢 LONG' : '🔴 SHORT'}\n` +
          `Entry: $${result.trade.entry_price} → Exit: $${(result.currentPrice || 0).toPrecision(6)}\n` +
          `P&L: <b>$${result.pnlUsd.toFixed(2)}</b> (${result.pnlPct.toFixed(2)}%)`
        );
      } catch (e) {
        ctx.replyWithHTML(`⚠️ ${e.message}`);
      }
    });

    this.bot.command('onchainstop', async (ctx) => {
      if (!this.onchainTradeExecutor) return ctx.reply('Not initialized.');
      try {
        const count = await this.onchainTradeExecutor.closeAllPositions();
        this.onchainTradeExecutor.enabled = false;
        this.onchainTradeExecutor.saveConfig();
        ctx.replyWithHTML(`🛑 <b>[ONCHAIN] ALL POSITIONS CLOSED</b>\n\n${count} position(s) closed.\nOnchain auto-trading DISABLED.\n\nUse /onchaintrade on to re-enable.`);
      } catch (err) {
        ctx.reply('Error closing onchain positions.');
      }
    });
    this.bot.command('onchain', async (ctx) => {
      if (!this.onchainScanner) return ctx.reply('Onchain scanner not initialized.');
      ctx.reply('🔗 Running onchain scan (OI + Funding across all perps)...');
      try {
        const results = await this.onchainScanner.scan();
        if (!results.length) {
          return ctx.replyWithHTML(
            '🔗 <b>ONCHAIN SCANNER</b>\n\n' +
            'No notable onchain activity detected right now.\n\n' +
            '<b>What this scans:</b>\n' +
            '• <b>Open Interest (OI)</b> — new positions opening/closing on Binance & Bybit perps\n' +
            '• <b>Funding Rates</b> — who\'s paying whom (longs vs shorts dominance)\n' +
            '• <b>Combined signals</b> — OI + price + funding aligned = high conviction\n\n' +
            '<b>Runs automatically every 10 min.</b> Alerts sent when score >= 40.\n\n' +
            '<b>Related commands:</b>\n' +
            '• /whale — Track large token transfers on Ethereum/BSC/Solana\n' +
            '• /flows — Check exchange inflow/outflow for a specific token\n\n' +
            '<i>Scans futures perps on Binance & Bybit only (MEXC doesn\'t expose OI via API).</i>'
          );
        }
        const msg = this.onchainScanner.formatAlerts(results, 8);
        if (msg) await ctx.replyWithHTML(msg);
        else ctx.reply('No tokens scored high enough to alert.');

        // Send setup chart images for top tokens
        const charted = results.filter(r => r.score >= 20).slice(0, 3);
        for (const token of charted) {
          try {
            const exchange = this.tradeExecutor?.exchanges?.[token.exchange];
            if (!exchange) continue;
            const ohlcv = await exchange.fetchOHLCV(token.pair, '1h', undefined, 60);
            if (!ohlcv || ohlcv.length < 10) continue;
            const liqScanner = this.onchainScanner.liquidationScanner;
            const snap = liqScanner ? liqScanner.generateSetupSnapshot(token) : { direction: 'neutral', confidence: 'low' };
            const chartInfo = {
              symbol: token.symbol, exchange: token.exchange,
              direction: snap.direction, confidence: snap.confidence,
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
              await ctx.replyWithPhoto({ source: chartBuf }, {
                caption: `📸 <b>${token.symbol}</b> Setup Snapshot — Score: ${token.score}/100`,
                parse_mode: 'HTML',
              });
            }
          } catch (e) {
            logger.debug(`/onchain chart failed for ${token.symbol}: ${e.message}`);
          }
        }
      } catch (err) {
        ctx.reply('Onchain scan failed.');
        logger.error(`/onchain error: ${err.message}`);
      }
    });

    // === SWING TRADE COMMANDS ===

    this.bot.command('swingtrade', async (ctx) => {
      if (!this.swingTradeExecutor) return ctx.reply('Swing trade executor not initialized.');
      const args = ctx.message.text.split(' ').slice(1);
      const mode = args[0]?.toLowerCase();
      if (mode === 'on' || mode === 'paper') {
        this.swingTradeExecutor.enabled = true;
        if (mode === 'paper') this.swingTradeExecutor.mode = 'paper';
        this.swingTradeExecutor.saveConfig();
        ctx.replyWithHTML(`🌊 Swing trading: <b>${this.swingTradeExecutor.mode.toUpperCase()}</b> | ON`);
      } else if (mode === 'off') {
        this.swingTradeExecutor.enabled = false;
        this.swingTradeExecutor.saveConfig();
        ctx.replyWithHTML('❌ Swing auto-trading <b>disabled</b>.');
      } else {
        const te = this.swingTradeExecutor;
        await te.recalcDailyPnL?.();
        const openTrades = await db.getOpenTrades('swing').catch(() => []);
        const watchlist = this.swingScanner?.getWatchlistStatus() || [];
        const text =
          `🌊 <b>SWING SETTINGS</b>\n\n` +
          `📝 Mode: <b>${te.mode.toUpperCase()}</b> | ${te.enabled ? '✅ ON' : '❌ OFF'}\n` +
          `💵 Size: <b>$${te.maxPositionSize}</b>/trade\n` +
          `⚡ Leverage: <b>${te.defaultLeverage}x</b>\n` +
          `🛡️ Daily Loss: <b>$${te.maxDailyLoss}</b> | Per-Trade: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n` +
          `📊 Max Positions: <b>${te.maxConcurrentPositions}</b>\n` +
          `⏱️ Max Hold: <b>${Math.round(te.maxTradeAge / (24 * 60 * 60 * 1000))}d</b> | Time Exit: <b>${te.timeExitMinutes > 0 ? te.timeExitMinutes + 'min' : 'Off'}</b>\n` +
          `🎯 Profit Protect: <b>${te.profitProtectPct}%</b> | Trail: <b>${te.trailAtrMultPre}x/${te.trailAtrMultPost}x ATR</b>\n` +
          `🏦 Exchanges: <b>${te.disabledExchanges?.size ? `${te.disabledExchanges.size} off` : 'All ON'}</b>\n` +
          `📈 Today P&L: <b>$${te.dailyPnL.toFixed(2)}</b>\n` +
          `📋 Open: <b>${openTrades.length}/${te.maxConcurrentPositions}</b>\n` +
          `👁️ Watchlist: <b>${watchlist.length}</b> symbols\n\n` +
          `<i>Swing trades hold for days/weeks with wide structural SL.</i>`;
        ctx.replyWithHTML(text);
      }
    });

    this.bot.command('swingsize', async (ctx) => {
      if (!this.swingTradeExecutor) return ctx.reply('Not initialized.');
      const size = parseFloat(ctx.message.text.split(' ')[1]);
      if (!size || size < 5 || size > 10000) return ctx.reply('Usage: /swingsize <5-10000>');
      this.swingTradeExecutor.maxPositionSize = size;
      this.swingTradeExecutor.saveConfig();
      ctx.replyWithHTML(`🌊 Swing trade size: <b>$${size}</b>`);
    });

    this.bot.command('swinglev', async (ctx) => {
      if (!this.swingTradeExecutor) return ctx.reply('Not initialized.');
      const lev = parseInt(ctx.message.text.split(' ')[1]);
      if (!lev || lev < 1 || lev > 10) return ctx.reply('Usage: /swinglev <1-10>');
      this.swingTradeExecutor.defaultLeverage = lev;
      this.swingTradeExecutor.saveConfig();
      ctx.replyWithHTML(`🌊 Swing leverage: <b>${lev}x</b>`);
    });

    this.bot.command('swingopen', async (ctx) => {
      const trades = await db.getOpenTrades('swing').catch(() => []);
      if (!trades.length) return ctx.reply('🌊 No open swing trades.');
      let msg = `🌊 <b>OPEN SWING TRADES</b> (${trades.length})\n\n`;
      for (const t of trades) {
        const age = ((Date.now() - new Date(t.created_at).getTime()) / (60 * 60 * 1000)).toFixed(0);
        const _d = new Date(t.created_at);
        const openTime = `${_d.getUTCDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][_d.getUTCMonth()]} ${String(_d.getUTCHours()).padStart(2,'0')}:${String(_d.getUTCMinutes()).padStart(2,'0')}`;
        msg += `${t.direction === 'long' ? '🟢' : '🔴'} <b>${escapeHtml(t.symbol)}</b> ${t.direction.toUpperCase()}\n`;
        msg += `  Entry: $${t.entry_price} | SL: $${t.stop_loss}\n`;
        msg += `  Size: $${(t.position_size || 0).toFixed(0)} (${t.leverage}x) | Age: ${age}h · ${openTime}\n`;
        msg += `  TP1: $${t.tp1} | TP2: $${t.tp2} | TP3: $${t.tp3}\n\n`;
      }
      ctx.replyWithHTML(msg);
    });

    this.bot.command('swingclose', async (ctx) => {
      const symbol = ctx.message.text.split(' ')[1]?.toUpperCase();
      if (!symbol) return ctx.reply('Usage: /swingclose SYMBOL');
      const trades = await db.getOpenTrades('swing').catch(() => []);
      const trade = trades.find(t => t.symbol === symbol);
      if (!trade) return ctx.reply(`No open swing trade for ${symbol}.`);
      try {
        const exchange = this.swingTradeExecutor.exchanges[trade.exchange];
        const pair = [`${symbol}/USDT:USDT`, `${symbol}/USDT`].find(p => exchange?.markets?.[p]);
        const ticker = pair ? await exchange.fetchTicker(pair) : null;
        const price = ticker?.last || trade.entry_price;
        const pnlPct = trade.direction === 'long'
          ? ((price - trade.entry_price) / trade.entry_price) * 100
          : ((trade.entry_price - price) / trade.entry_price) * 100;
        const pnlUsd = (pnlPct / 100) * (trade.position_size || 0);
        await db.closeTrade(trade.id, price, pnlPct, pnlUsd, 'manual_close');
        ctx.replyWithHTML(`🌊 Swing trade closed: <b>${symbol}</b>\nExit: $${price} | P&L: $${pnlUsd.toFixed(2)} (${pnlPct.toFixed(1)}%)`);
      } catch (e) {
        ctx.reply(`Failed to close: ${e.message}`);
      }
    });

    this.bot.command('swingstats', async (ctx) => {
      const s = await db.getTradeStatsBySource('swing').catch(() => ({}));
      const msg =
        `🌊 <b>SWING TRADE STATS</b>\n\n` +
        `Total: ${s.total || 0} | Open: ${s.open || 0}\n` +
        `Wins: ${s.wins || 0} | Losses: ${s.losses || 0}\n` +
        `P&L: <b>$${parseFloat(s.total_pnl || 0).toFixed(2)}</b>\n` +
        `Best: $${parseFloat(s.best_trade || 0).toFixed(2)} | Worst: $${parseFloat(s.worst_trade || 0).toFixed(2)}`;
      ctx.replyWithHTML(msg);
    });

    this.bot.command('swingperf', async (ctx) => {
      try {
        const days = parseInt(ctx.message.text.split(' ')[1]) || 30;
        const perf = await db.getSwingTradePerformance(days);
        const openTrades = await db.getSwingOpenTrades();

        const total = parseInt(perf.total) || 0;
        const closed = parseInt(perf.closed_count) || 0;
        const wins = parseInt(perf.wins) || 0;
        const losses = parseInt(perf.losses) || 0;
        const winRate = closed > 0 ? ((wins / closed) * 100).toFixed(0) : '—';
        const totalPnl = parseFloat(perf.total_pnl) || 0;
        const avgPnl = parseFloat(perf.avg_pnl) || 0;
        const avgWin = parseFloat(perf.avg_win_pct) || 0;
        const avgLoss = parseFloat(perf.avg_loss_pct) || 0;
        const bestTrade = parseFloat(perf.best_trade) || 0;
        const worstTrade = parseFloat(perf.worst_trade) || 0;
        const avgHold = parseFloat(perf.avg_hold_hours) || 0;
        const tp1Hits = parseInt(perf.tp1_hits) || 0;
        const tp2Hits = parseInt(perf.tp2_hits) || 0;
        const tp3Hits = parseInt(perf.tp3_hits) || 0;

        let msg = `🌊 <b>SWING TRADE PERFORMANCE</b> (${days}d)\n\n`;
        msg += `📊 <b>Overview</b>\n`;
        msg += `Total: ${total} | Open: ${perf.open_count || 0} | Closed: ${closed}\n`;
        msg += `Wins: ${wins} | Losses: ${losses} | Win Rate: <b>${winRate}%</b>\n\n`;

        msg += `💰 <b>P&L</b>\n`;
        msg += `Total: <b>${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}</b>\n`;
        msg += `Avg/trade: $${avgPnl.toFixed(2)}\n`;
        msg += `Best: $${bestTrade.toFixed(2)} | Worst: $${worstTrade.toFixed(2)}\n`;
        if (avgWin || avgLoss) msg += `Avg win: +${avgWin.toFixed(1)}% | Avg loss: ${avgLoss.toFixed(1)}%\n`;
        msg += '\n';

        msg += `🎯 <b>TP Hit Rates</b>\n`;
        msg += `TP1: ${tp1Hits}/${total} (${total > 0 ? ((tp1Hits / total) * 100).toFixed(0) : 0}%)`;
        msg += ` | TP2: ${tp2Hits}/${total} (${total > 0 ? ((tp2Hits / total) * 100).toFixed(0) : 0}%)`;
        msg += ` | TP3: ${tp3Hits}/${total} (${total > 0 ? ((tp3Hits / total) * 100).toFixed(0) : 0}%)\n`;
        if (avgHold > 0) msg += `⏱ Avg hold time: ${avgHold >= 24 ? `${(avgHold / 24).toFixed(1)}d` : `${avgHold.toFixed(0)}h`}\n`;
        msg += '\n';

        if (openTrades.length) {
          msg += `📈 <b>Open Positions (${openTrades.length})</b>\n`;
          for (const t of openTrades.slice(0, 5)) {
            const entry = parseFloat(t.entry_price);
            const pnl = parseFloat(t.pnl_pct) || 0;
            const pnlUsd = parseFloat(t.pnl_usd) || 0;
            const ageMs = Date.now() - new Date(t.created_at).getTime();
            const ageHrs = ageMs / 3600000;
            const ageStr = ageHrs >= 24 ? `${Math.floor(ageHrs / 24)}d` : `${Math.floor(ageHrs)}h`;
            const pnlIcon = pnl >= 0 ? '🟢' : '🔴';
            const tpStr = [t.hit_tp1 && 'TP1', t.hit_tp2 && 'TP2', t.hit_tp3 && 'TP3'].filter(Boolean).join(' ');
            msg += `${pnlIcon} <b>${t.symbol}</b> ${t.direction.toUpperCase()} @ $${entry >= 1 ? entry.toFixed(4) : entry.toPrecision(4)}`;
            msg += ` → <b>${pnl >= 0 ? '+' : ''}${pnl.toFixed(1)}%</b> ($${pnlUsd.toFixed(2)})`;
            msg += ` | ${ageStr}`;
            if (tpStr) msg += ` | ${tpStr} ✅`;
            msg += '\n';
          }
        }

        msg += `\n<i>Usage: /swingperf [days] — default 30</i>`;
        ctx.replyWithHTML(msg);
      } catch (e) {
        ctx.reply(`Error: ${e.message}`);
      }
    });

    this.bot.command('swingwatchlist', async (ctx) => {
      const items = this.swingScanner?.getWatchlistStatus() || [];
      if (!items.length) return ctx.reply('🌊 Swing watchlist is empty.');
      let msg = `🌊 <b>SWING WATCHLIST</b> (${items.length})\n\n`;
      for (const item of items) {
        msg += `<b>${escapeHtml(item.symbol)}</b> — Score: ${item.score}\n`;
        msg += `  Zone: ${item.entryZone} | SL: ${item.sl}\n`;
        msg += `  Age: ${item.age} | ${item.inZone ? '✅ In zone' : '⏳ Waiting'}\n\n`;
      }
      ctx.replyWithHTML(msg);
    });

    this.bot.command('swingfollow', async (ctx) => {
      await db.setUserPaperConfig(ctx.state.user.telegram_id, { swingFollow: true });
      ctx.replyWithHTML('🌊 Swing paper trading <b>enabled</b>. You will auto-paper-trade swing setups scoring 60+.');
    });

    this.bot.command('swingunfollow', async (ctx) => {
      await db.setUserPaperConfig(ctx.state.user.telegram_id, { swingFollow: false });
      ctx.replyWithHTML('🌊 Swing paper trading <b>disabled</b>.');
    });

    // === Demand Zone Paper Trade Commands ===
    this.bot.command('dzopen', async (ctx) => {
      const trades = await db.getOpenTrades('demandzone').catch(() => []);
      if (!trades.length) return ctx.reply('🎯 No open demand zone paper trades.');
      let msg = `🎯 <b>OPEN DZ PAPER TRADES</b> (${trades.length})\n\n`;
      for (const t of trades) {
        const age = ((Date.now() - new Date(t.created_at).getTime()) / (60 * 60 * 1000)).toFixed(0);
        const _d = new Date(t.created_at);
        const openTime = `${_d.getUTCDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][_d.getUTCMonth()]} ${String(_d.getUTCHours()).padStart(2,'0')}:${String(_d.getUTCMinutes()).padStart(2,'0')}`;
        const ctx_ = t.onchain_context || {};
        const scoreStr = ctx_.score ? ` | Score: ${ctx_.score}` : '';
        msg += `${t.direction === 'long' ? '🟢' : '🔴'} <b>${escapeHtml(t.symbol)}</b> ${t.direction.toUpperCase()}${scoreStr}\n`;
        msg += `  Entry: $${t.entry_price} | SL: $${t.stop_loss}\n`;
        msg += `  Size: $${(t.position_size || 0).toFixed(0)} (${t.leverage}x) | Age: ${age}h · ${openTime}\n`;
        msg += `  TP1: $${t.tp1}${t.hit_tp1 ? ' ✅' : ''} | TP2: $${t.tp2}${t.hit_tp2 ? ' ✅' : ''} | TP3: $${t.tp3}${t.hit_tp3 ? ' ✅' : ''}\n`;
        if (t.pnl_usd != null) msg += `  P&L: <b>$${parseFloat(t.pnl_usd).toFixed(2)}</b> (${parseFloat(t.pnl_pct).toFixed(1)}%)\n`;
        msg += '\n';
      }
      ctx.replyWithHTML(msg);
    });

    this.bot.command('dzclose', async (ctx) => {
      const symbol = ctx.message.text.split(' ')[1]?.toUpperCase();
      if (!symbol) return ctx.reply('Usage: /dzclose SYMBOL');
      const trades = await db.getOpenTrades('demandzone').catch(() => []);
      const trade = trades.find(t => t.symbol === symbol);
      if (!trade) return ctx.reply(`No open DZ paper trade for ${symbol}.`);
      try {
        const exchange = this.dzTradeExecutor.exchanges[trade.exchange];
        const pair = [`${symbol}/USDT:USDT`, `${symbol}/USDT`].find(p => exchange?.markets?.[p]);
        const ticker = pair ? await exchange.fetchTicker(pair) : null;
        const price = ticker?.last || trade.entry_price;
        const pnlPct = trade.direction === 'long'
          ? ((price - trade.entry_price) / trade.entry_price) * 100
          : ((trade.entry_price - price) / trade.entry_price) * 100;
        const pnlUsd = (pnlPct / 100) * (trade.position_size || 0);
        await db.closeTrade(trade.id, price, pnlPct, pnlUsd, 'manual_close');
        ctx.replyWithHTML(`🎯 DZ trade closed: <b>${symbol}</b>\nExit: $${price} | P&L: $${pnlUsd.toFixed(2)} (${pnlPct.toFixed(1)}%)`);
      } catch (e) {
        ctx.reply(`Failed to close: ${e.message}`);
      }
    });

    // DZ results, paper and live kept apart (DZ ran live 14–15 Sep; mixing them hid the paper result)
    const dzPerfLines = (label, p) => {
      const total = parseInt(p.total) || 0;
      if (!total) return `${label}: no trades\n`;
      const closed = parseInt(p.closed_count) || 0, wins = parseInt(p.wins) || 0, losses = parseInt(p.losses) || 0;
      const pnl = parseFloat(p.total_pnl) || 0;
      return `${label}\n` +
        `📊 ${total} trades | ${closed} closed | ${parseInt(p.open_count) || 0} open\n` +
        `✅ ${wins}W / ${losses}L — <b>${closed ? ((wins / closed) * 100).toFixed(0) : 0}% win rate</b>\n` +
        `💰 P&L: <b>${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}</b> (closed trades)\n` +
        `📈 Avg: $${(parseFloat(p.avg_pnl) || 0).toFixed(2)} | Win: +${(parseFloat(p.avg_win_pct) || 0).toFixed(1)}% | Loss: ${(parseFloat(p.avg_loss_pct) || 0).toFixed(1)}%\n` +
        `⏱ Avg hold: ${(parseFloat(p.avg_hold_hours) || 0).toFixed(1)}h · 🎯 TP1 ${parseInt(p.tp1_hits) || 0} | TP2 ${parseInt(p.tp2_hits) || 0} | TP3 ${parseInt(p.tp3_hits) || 0}\n`;
    };
    const dzPerfText = async (days) => {
      const [paper, live] = await Promise.all([db.getDemandZonePerformance(days, 'paper'), db.getDemandZonePerformance(days, 'live')]);
      return `🎯 <b>DEMAND ZONE PERFORMANCE</b> (${days}d)\n\n` +
        dzPerfLines('📝 <b>PAPER</b>', paper) + '\n' + dzPerfLines('💰 <b>LIVE</b>', live);
    };
    this._dzPerfText = dzPerfText;

    this.bot.command('dzstats', async (ctx) => {
      const [p, l] = await Promise.all([
        db.getTradeStatsBySource('demandzone', 'paper').catch(() => ({})),
        db.getTradeStatsBySource('demandzone', 'live').catch(() => ({})),
      ]);
      const block = (label, s) =>
        `${label}\n` +
        `Total: ${s.total || 0} | Open: ${s.open || 0}\n` +
        `Wins: ${s.wins || 0} | Losses: ${s.losses || 0}\n` +
        `P&L: <b>$${parseFloat(s.total_pnl || 0).toFixed(2)}</b>\n` +
        `Best: $${parseFloat(s.best_trade || 0).toFixed(2)} | Worst: $${parseFloat(s.worst_trade || 0).toFixed(2)}\n`;
      ctx.replyWithHTML(`🎯 <b>DZ TRADE STATS</b> (all time)\n\n` + block('📝 <b>PAPER</b>', p) + '\n' + block('💰 <b>LIVE</b>', l));
    });

    this.bot.command('dzperf', async (ctx) => {
      try {
        const days = parseInt(ctx.message.text.split(' ')[1]) || 30;
        let msg = await dzPerfText(days);
        const openTrades = await db.getDemandZoneOpenTrades();
        if (openTrades.length) {
          msg += `\n<b>OPEN POSITIONS</b>\n`;
          for (const t of openTrades) {
            const age = ((Date.now() - new Date(t.created_at).getTime()) / (60 * 60 * 1000)).toFixed(0);
            const ctx_ = t.onchain_context || {};
            msg += `${t.direction === 'long' ? '🟢' : '🔴'} <b>${escapeHtml(t.symbol)}</b> — $${t.entry_price} (${age}h)`;
            msg += ` | Score: ${ctx_.score || '?'}\n`;
          }
        }
        msg += `\n<i>Usage: /dzperf [days] — default 30</i>`;
        ctx.replyWithHTML(msg);
      } catch (e) {
        ctx.reply(`Error: ${e.message}`);
      }
    });

    // === UNIFIED TRADING CONTROL PANEL ===
    const showPanel = async (ctx, isNew = false) => {
      const text =
        `⚙️ <b>TRADING CONTROL PANEL</b>\n\n` +
        `Manage all trading systems from here.`;
      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('📊 Main Trading', 'cfg_main_new'),
         Markup.button.callback('🔗 Onchain', 'oc_settings')],
        [Markup.button.callback('🌊 Swing Trade', 'sw_settings'),
         Markup.button.callback('🎯 Demand Zone', 'dz_settings')],
        [Markup.button.callback('🟢 Manual Long', 'pnl_long'),
         Markup.button.callback('🔴 Manual Short', 'pnl_short')],
        [Markup.button.callback('📊 All Positions', 'pnl_positions'),
         Markup.button.callback('📍 Limit Orders', 'mt_orders')],
        [Markup.button.callback('🔍 Check a coin (pump exhaustion)', 'pnl_check')],
        [Markup.button.callback('🐋 Whales · retail · level of a coin', 'pnl_flow')],
        [Markup.button.callback('🤖 Pump auto-trade', 'pnl_autopump')],
        [Markup.button.callback('📈 All Stats', 'pnl_stats'),
         Markup.button.callback('🔔 Alert toggles', 'al_show')],
      ]);
      if (isNew) {
        await ctx.replyWithHTML(text, keyboard);
      } else {
        try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }); } catch (e) { await ctx.replyWithHTML(text, keyboard); }
      }
    };

    this.bot.command('panel', async (ctx) => { await showPanel(ctx, true); });
    this.bot.action('panel_main', async (ctx) => {
      try { await ctx.answerCbQuery(); } catch (e) {}
      try { await showPanel(ctx); } catch (e) { logger.error(`panel_main error: ${e.message}`); }
    });

    // === ALERT TOGGLES — mute info alerts in the owner's DM ===
    const alertsPanel = () => {
      const on = ALERT_TYPES.filter(([k]) => !this.alertMutes.has(k)).length;
      const text = `🔔 <b>ALERT TOGGLES</b>\n\n` +
        `${on}/${ALERT_TYPES.length} alert types ON. Tap one to turn it on or off.\n\n` +
        `<i>Only changes what arrives in this chat. Trade alerts (opened, TP, SL, closed), pump signals and auto/manual pump trade messages always come through. The [DZ] and [SWING] toggles only mute those paper trades (entry queued, pullback entry, zone sweep skips, opens, closes).</i>`;
      const rows = [];
      for (let i = 0; i < ALERT_TYPES.length; i += 2) {
        rows.push(ALERT_TYPES.slice(i, i + 2).map(([k, label]) =>
          Markup.button.callback(`${this.alertMutes.has(k) ? '🔕' : '✅'} ${label}`, `al_t_${k}`)));
      }
      rows.push([Markup.button.callback('✅ All ON', 'al_all_on'), Markup.button.callback('🔕 All OFF', 'al_all_off')]);
      rows.push([Markup.button.callback('📐 SMC setup alerts (zone · 3/4 · A+)', 'sa_show')]);
      rows.push([Markup.button.callback('⬅️ Panel', 'panel_main')]);
      return { text, keyboard: Markup.inlineKeyboard(rows) };
    };
    const showAlerts = async (ctx, edit) => {
      await this.loadAlertMutes().catch(() => {});
      const { text, keyboard } = alertsPanel();
      if (!edit) return ctx.replyWithHTML(text, keyboard);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch(e => { if (!/not modified/i.test(e.message)) throw e; });
    };
    const saveMutes = async (muted) => { await db.saveAlertMutes([...muted]); this.alertMutes = new Set(muted); };
    this.bot.command('alerts', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      try { await showAlerts(ctx, false); } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });
    this.bot.action('al_show', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.answerCbQuery('Admin only').catch(() => {});
      await ctx.answerCbQuery().catch(() => {});
      try { await showAlerts(ctx, true); } catch (e) { logger.error(`al_show: ${e.message}`); }
    });
    this.bot.action(/^al_t_(\w+)$/, async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.answerCbQuery('Admin only').catch(() => {});
      const k = ctx.match[1];
      const t = ALERT_TYPES.find(([key]) => key === k);
      if (!t) return ctx.answerCbQuery('Unknown alert').catch(() => {});
      try {
        await this.loadAlertMutes();
        const muted = new Set(this.alertMutes);
        if (muted.has(k)) muted.delete(k); else muted.add(k);
        await saveMutes(muted);
        await ctx.answerCbQuery(`${t[1]}: ${muted.has(k) ? 'OFF' : 'ON'}`).catch(() => {});
        await showAlerts(ctx, true);
      } catch (e) { logger.error(`al_t: ${e.message}`); ctx.answerCbQuery('Failed to save').catch(() => {}); }
    });
    for (const [action, muted] of [['al_all_on', []], ['al_all_off', ALERT_TYPES.map(([k]) => k)]]) {
      this.bot.action(action, async (ctx) => {
        if (!isAdminCtx(ctx)) return ctx.answerCbQuery('Admin only').catch(() => {});
        try {
          await saveMutes(muted);
          await ctx.answerCbQuery(muted.length ? 'All alert types OFF' : 'All alert types ON').catch(() => {});
          await showAlerts(ctx, true);
        } catch (e) { logger.error(`${action}: ${e.message}`); }
      });
    }

    // === SMC SETUP ALERTS — the Simulator's 🧱 zone / ⚠️ 3/4 / 🎯 A+ alerts in this chat (src/collectors/smcAlerts.js) ===
    const smcPanel = () => {
      const s = this.smcAlerts, c = s.cfg, L = s.last, T = s.today, tick = v => (v ? '✅' : '▫️');
      const day = new Date().toISOString().slice(0, 10);
      let text = `📐 <b>SMC SETUP ALERTS</b>\nThe Simulator's alerts, sent to this chat by the bot — no dashboard needed.\n\n`;
      text += c.on ? '🟢 <b>ON</b> · checked every minute on closed 1m candles' : '⚪ <b>OFF</b>';
      if (c.on && L) text += `\nLast check ${new Date(L.at).toISOString().slice(11, 16)} UTC · ${L.coins} coins (${L.top} top by volume, ${L.signal} signals, ${L.yours} yours) · ${(L.ms / 1000).toFixed(1)} s` + (L.fails ? ` · ${L.fails} unreadable` : '');
      else if (c.on) text += '\nFirst check within a minute — it only notes what is already set up; new ones after that come here.';
      if (c.on && T.day === day && T.msgs) text += `\nToday: ${T.zone} zone · ${T.heads} 3/4 · ${T.aplus} A+ in ${T.msgs} message${T.msgs > 1 ? 's' : ''}`;
      text += `\n\nStructure <b>${c.tf}m</b> · <b>${SMC_SIDE_TXT[c.side]}</b>\n` +
        `${tick(c.zone)} 🧱 Zone — first touch of the supply / demand zone of the last break (the busy one)\n` +
        `${tick(c.heads)} ⚠️ 3/4 — sweep done, waiting for the 1m trigger\n` +
        `${tick(c.aplus)} 🎯 A+ — 1m close through the trigger, with entry · stop · target`;
      text += `\n\nCoins: ${[c.top && 'top 50 by volume', c.signals && 'pump signals 48 h', c.coins.length && 'yours'].filter(Boolean).join(' + ') || '<b>none picked</b>'}`;
      if (c.coins.length) text += `\nYours: ${c.coins.map(escapeHtml).join(', ')}`;
      text += `\nAdd: <code>/smcalerts add ZEC</code> · remove: <code>/smcalerts remove ZEC</code>`;
      text += '\n\n<i>Tested on the 207 coins we traded (14 Oct – 13 Nov): A+ shorts −0.05R a trade, longs −0.31R, no better than a random entry with the same stop and target; fading a supply zone −0.13R. Practice alerts, not trade calls — not financial advice.</i>';
      const rows = [
        [Markup.button.callback(c.on ? '🔕 Turn OFF' : '🔔 Turn ON', 'sa_on')],
        [Markup.button.callback(`${tick(c.zone)} 🧱 Zone`, 'sa_k_zone'), Markup.button.callback(`${tick(c.heads)} ⚠️ 3/4`, 'sa_k_heads'), Markup.button.callback(`${tick(c.aplus)} 🎯 A+`, 'sa_k_aplus')],
        [Markup.button.callback(`Side: ${SMC_SIDE_TXT[c.side]}`, 'sa_side'), Markup.button.callback(`Structure: ${c.tf}m`, 'sa_tf')],
        [Markup.button.callback(`${tick(c.top)} Top 50`, 'sa_c_top'), Markup.button.callback(`${tick(c.signals)} Signals 48 h`, 'sa_c_signals')],
        [Markup.button.callback('🔄 Refresh', 'sa_show'), Markup.button.callback('⬅️ Alerts', 'al_show')],
      ];
      return { text, keyboard: Markup.inlineKeyboard(rows) };
    };
    const showSmc = async (ctx, edit) => {
      if (!this.smcAlerts) return ctx.replyWithHTML('⚠️ SMC alerts are not ready yet — try again in a minute.');
      const { text, keyboard } = smcPanel();
      if (!edit) return ctx.replyWithHTML(text, keyboard);
      return ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup }).catch(e => { if (!/not modified/i.test(e.message)) throw e; });
    };
    this.bot.command('smcalerts', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.replyWithHTML('⚠️ Admin only.');
      if (!this.smcAlerts) return ctx.replyWithHTML('⚠️ SMC alerts are not ready yet — try again in a minute.');
      const [arg, ...rest] = ctx.message.text.trim().split(/\s+/).slice(1);
      const a = (arg || '').toLowerCase();
      try {
        if (a === 'on' || a === 'off') await this.smcAlerts.set({ on: a === 'on' });
        else if (a === 'add' || a === 'remove' || a === 'rm') {
          const syms = [...new Set(rest.map(x => (simSymbol(x) || '').replace(/USDT$/, '')).filter(Boolean))];
          if (!syms.length) return ctx.replyWithHTML(`Send the coin too, e.g. <code>/smcalerts ${a === 'add' ? 'add' : 'remove'} ZEC</code>`);
          const coins = new Set(this.smcAlerts.cfg.coins), notes = [];
          for (const s of syms) {
            if (a !== 'add') { if (!coins.delete(s)) notes.push(`${s} was not on your list`); continue; }
            if (coins.has(s)) continue;
            if (coins.size >= SMC_MAX_COINS) { notes.push(`list full (${SMC_MAX_COINS} coins)`); break; }
            if (!(await this.smcAlerts.exists(s))) { notes.push(`${s}: no USDT perp candles on Bybit or Binance`); continue; }
            coins.add(s);
          }
          await this.smcAlerts.set({ coins: [...coins] });
          await this.smcAlerts.coinList(true).catch(() => {});
          if (notes.length) await ctx.replyWithHTML(`⚠️ ${escapeHtml(notes.join(' · '))}`);
        }
        await showSmc(ctx, false);
      } catch (e) { ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`); }
    });
    this.bot.action('sa_show', async (ctx) => {
      if (!isAdminCtx(ctx)) return ctx.answerCbQuery('Admin only').catch(() => {});
      await ctx.answerCbQuery().catch(() => {});
      try { await showSmc(ctx, true); } catch (e) { logger.error(`sa_show: ${e.message}`); }
    });
    // one handler per button: each returns the settings change it makes
    const SMC_BUTTONS = {
      sa_on: c => ({ on: !c.on }),
      sa_side: c => ({ side: SMC_SIDES[(SMC_SIDES.indexOf(c.side) + 1) % SMC_SIDES.length] }),
      sa_tf: c => ({ tf: c.tf === 15 ? 5 : 15 }),
      sa_k_zone: c => ({ zone: !c.zone }), sa_k_heads: c => ({ heads: !c.heads }), sa_k_aplus: c => ({ aplus: !c.aplus }),
      sa_c_top: c => ({ top: !c.top }), sa_c_signals: c => ({ signals: !c.signals }),
    };
    for (const [action, change] of Object.entries(SMC_BUTTONS)) {
      this.bot.action(action, async (ctx) => {
        if (!isAdminCtx(ctx)) return ctx.answerCbQuery('Admin only').catch(() => {});
        if (!this.smcAlerts) return ctx.answerCbQuery('Not ready yet').catch(() => {});
        try {
          const c = await this.smcAlerts.set(change(this.smcAlerts.cfg));
          if (action.startsWith('sa_c_')) this.smcAlerts.list.at = 0;   // new coin choice applies at the next check
          await ctx.answerCbQuery(action === 'sa_on' ? (c.on ? 'SMC alerts ON' : 'SMC alerts OFF') : 'Saved').catch(() => {});
          await showSmc(ctx, true);
        } catch (e) { logger.error(`${action}: ${e.message}`); ctx.answerCbQuery('Failed to save').catch(() => {}); }
      });
    }

    this.bot.action('pnl_autopump', async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      if (!this.pumpAutoTrader) return ctx.replyWithHTML('⚠️ Pump auto-trader is not ready yet.');
      await this._showAutoPump(ctx).catch(e => ctx.replyWithHTML(`⚠️ ${escapeHtml(e.message)}`));
    });

    this.bot.action('pnl_check', async (ctx) => {
      await ctx.answerCbQuery();
      ctx.replyWithHTML('🔍 <b>Check a coin</b>\n\nSend <code>/check SYMBOL</code> — e.g. <code>/check OGN</code>\n\nRuns the pump-exhaustion analysis and the channel entry rules (OI building, top age, CISD), shows the plan levels and your size, with a button to open the short panel.');
    });

    this.bot.action('pnl_flow', async (ctx) => {
      await ctx.answerCbQuery();
      ctx.replyWithHTML('🐋 <b>Whales · retail · level</b>\n\nSend <code>/flow SYMBOL</code> — e.g. <code>/flow BEAMX</code>\n\nShows Binance top-trader positions, retail long/short (Binance + Bybit), OI, taker flow, funding, the 24h range, the 7-day run (switch zone) and distance from the 30/45-day high. On a coin you hold it adds what changed since your entry. Also on every position: 🐋 button in /mpositions.');
    });

    this.bot.action('pnl_long', async (ctx) => {
      await ctx.answerCbQuery();
      ctx.replyWithHTML(
        `🟢 <b>Manual Long</b>\n\n` +
        `<code>/long SYMBOL [margin] [lev] [sl%]</code> — opens the trade panel set to LONG\n` +
        `<code>/trade SYMBOL long</code> — same, full panel\n\n` +
        `In the panel: Paper/Live, exchange, market or limit entry, margin, leverage, SL, TP.\n` +
        `Exact values: /sl /tp /entry /margin /lev\n\n` +
        `Example: <code>/long RLC 20 5</code>`
      );
    });

    this.bot.action('pnl_short', async (ctx) => {
      await ctx.answerCbQuery();
      ctx.replyWithHTML(
        `🔴 <b>Manual Short</b>\n\n` +
        `<code>/short SYMBOL [margin] [lev] [sl%]</code> — opens the trade panel set to SHORT\n` +
        `<code>/trade SYMBOL short</code> — same, full panel\n\n` +
        `In the panel: Paper/Live, exchange, market or limit entry, margin, leverage, SL, TP.\n` +
        `Exact values: /sl /tp /entry /margin /lev\n\n` +
        `Example: <code>/short RLC 20 3</code>`
      );
    });

    this.bot.action('pnl_positions', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const { rows: trades } = await db.query(`SELECT * FROM trades WHERE status = 'open' ORDER BY created_at DESC`);
        if (!trades.length) return ctx.replyWithHTML('📭 No open positions.');
        let msg = '';
        for (const t of trades.slice(0, 10)) {
          const dir = t.direction === 'long' ? '🟢' : '🔴';
          const src = t.source === 'main' ? '📡' : t.source === 'onchain' ? '🔗' : t.source === 'swing' ? '📈' : t.source === 'demandzone' ? '🎯' : '🔧';
          msg += `${src} ${dir} <b>${t.symbol}</b> @ $${parseFloat(t.entry_price).toPrecision(6)} (${t.leverage}x)\n`;
        }
        const closeButtons = trades.slice(0, 5).map(t => [Markup.button.callback(`Close ${t.symbol}`, `mt_close_${t.id}`)]);
        ctx.replyWithHTML(
          `📊 <b>All Positions</b> (${trades.length})\n\n${msg}`,
          Markup.inlineKeyboard([...closeButtons, [Markup.button.callback('⬅️ Panel', 'panel_main')]])
        );
      } catch (e) {}
    });

    this.bot.action('pnl_stats', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const { rows } = await db.query(`SELECT source, COUNT(*) as total, SUM(CASE WHEN COALESCE(pnl_usd,0) + COALESCE(realized_pnl,0) > 0 THEN 1 ELSE 0 END) as wins, SUM(COALESCE(pnl_usd,0) + COALESCE(realized_pnl,0))::numeric as total_pnl FROM trades WHERE status = 'closed' GROUP BY source`);
        if (!rows.length) return ctx.replyWithHTML('📈 No closed trades yet.');
        let msg = '';
        for (const r of rows) {
          const src = r.source === 'main' ? '📡 Main' : r.source === 'onchain' ? '🔗 Onchain' : r.source === 'swing' ? '📈 Swing' : r.source === 'demandzone' ? '🎯 DZ' : `🔧 ${r.source}`;
          const wr = r.total > 0 ? ((r.wins / r.total) * 100).toFixed(0) : 0;
          msg += `${src}: ${r.total} trades | WR: ${wr}% | $${parseFloat(r.total_pnl || 0).toFixed(2)}\n`;
        }
        ctx.replyWithHTML(`📈 <b>Stats by Mode</b>\n\n${msg}`);
      } catch (e) {}
    });

    // === SWING TRADE SETTINGS PANEL (sw_ prefix) ===
    const swte = () => this.swingTradeExecutor;
    const showSwSettings = async (ctx, isNew = false) => {
      const te = swte();
      if (!te) return;
      await te.recalcDailyPnL?.();
      const openTrades = await db.getOpenTrades('swing').catch(() => []);

      const text =
        `🌊 <b>SWING TRADE SETTINGS</b>\n\n` +
        `${te.mode === 'paper' ? '📝' : '💰'} Mode: <b>${te.mode.toUpperCase()}</b> | ${te.enabled ? '✅ ON' : '❌ OFF'}\n` +
        `💵 Size: <b>$${te.maxPositionSize}</b>/trade\n` +
        `⚡ Leverage: <b>${te.defaultLeverage}x</b>\n` +
        `🛡️ Daily Loss: <b>$${te.maxDailyLoss}</b> | Per-Trade: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n` +
        `📐 Risk-Fit: <b>${te.riskFitSizing ? 'ON' : 'OFF'}</b>${te.riskFitSizing ? ' (shrinks size to cap loss)' : ' (full size)'}\n` +
        `📊 Max Positions: <b>${te.maxConcurrentPositions}</b>\n` +
        `🏦 Exchanges: <b>${te.disabledExchanges?.size ? `${te.disabledExchanges.size} off` : 'All ON'}</b>\n` +
        `🕐 Hours: <b>${te.tradingHours?.length ? te.tradingHours.map(([s,e]) => `${String(s).padStart(2,'0')}-${String(e).padStart(2,'0')}`).join(', ') : '24/7'}</b> UTC\n` +
        `📈 Today P&L: <b>$${te.dailyPnL.toFixed(2)}</b>\n` +
        `📋 Open: <b>${openTrades.length}/${te.maxConcurrentPositions}</b>\n\n` +
        `Tap any button to configure:`;

      const swCbStatus = await te.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
      const swCbLabel = swCbStatus.active ? `🚨 CB: PAUSED ${swCbStatus.minsLeft}m`
        : !swCbStatus.enabled ? '🔓 CB: OFF' : '🛡️ CB: ON';

      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback(`${te.mode === 'paper' ? '📝' : '🔴'} Mode: ${te.mode.toUpperCase()}`, 'sw_cfg_mode'),
         Markup.button.callback(`${te.enabled ? '✅ ON' : '⛔ OFF'}`, 'sw_cfg_toggle')],
        [Markup.button.callback(`💵 Size: $${te.maxPositionSize}`, 'sw_cfg_size'),
         Markup.button.callback(`⚡ Lev: ${te.defaultLeverage}x`, 'sw_cfg_lev')],
        [Markup.button.callback(`🛡️ Daily: $${te.maxDailyLoss}`, 'sw_cfg_dailyloss'),
         Markup.button.callback(`🔒 Trade: ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}`, 'sw_cfg_tradeloss')],
        [Markup.button.callback(`🔰 Buffer: ${te.lossBufferPct}%`, 'sw_cfg_lossbuf'),
         Markup.button.callback(`📊 Pos: ${te.maxConcurrentPositions}`, 'sw_cfg_maxpos')],
        [Markup.button.callback(`📐 Risk-Fit: ${te.riskFitSizing ? 'ON' : 'OFF'}`, 'sw_cfg_riskfit'),
         Markup.button.callback(swCbLabel, 'sw_cfg_cb')],
        [Markup.button.callback(`🏦 Exchanges${te.disabledExchanges?.size ? ` (${te.disabledExchanges.size} off)` : ''}`, 'sw_cfg_exchanges'),
         Markup.button.callback(`🕐 Hours: ${te.tradingHours?.length ? te.tradingHours.length + ' win' : '24/7'}`, 'sw_cfg_hours')],
        [Markup.button.callback(`📋 Positions (${openTrades.length})`, 'sw_trades'),
         Markup.button.callback('🔄 Refresh', 'sw_settings')],
        [Markup.button.callback('⬅️ Panel', 'panel_main'),
         Markup.button.callback('🛑 Close All & Stop', 'sw_closeall')],
      ]);

      if (isNew) {
        await ctx.replyWithHTML(text, keyboard);
      } else {
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup });
      }
    };

    this._showSwSettings = showSwSettings;
    this.bot.command('swingsettings', async (ctx) => { await showSwSettings(ctx, true); });
    this.bot.action('sw_settings', async (ctx) => {
      try { await ctx.answerCbQuery(); } catch (e) {}
      try { await showSwSettings(ctx); } catch (e) { logger.error(`sw_settings error: ${e.message}`); }
    });
    this.bot.action('sw_refresh', async (ctx) => {
      try { await ctx.answerCbQuery(); } catch (e) {}
      try { await showSwSettings(ctx); } catch (e) { logger.error(`sw_refresh error: ${e.message}`); }
    });

    this.bot.action('sw_trades', async (ctx) => {
      try { await ctx.answerCbQuery('Loading trades...'); } catch (e) {}
      try {
        const trades = await db.getOpenTrades('swing');
        if (!trades.length) {
          return ctx.editMessageText(
            `📋 <b>SWING POSITIONS</b>\n\n<i>No open positions.</i>`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('🔄 Refresh', 'sw_trades')],
              [Markup.button.callback('⬅️ Settings', 'sw_settings')],
            ]).reply_markup }
          );
        }
        const te = swte();
        let msg = `📋 <b>SWING POSITIONS</b> (${trades.length})\n\n`;
        let totalPnl = 0;
        for (const t of trades) {
          let currentPrice = null;
          try {
            const pairs = [`${t.symbol}/USDT:USDT`, `${t.symbol}/USDT`];
            for (const [, ex] of Object.entries(te.exchanges)) {
              for (const pair of pairs) {
                if (ex.markets?.[pair]) {
                  const ticker = await ex.fetchTicker(pair);
                  currentPrice = ticker.last;
                  break;
                }
              }
              if (currentPrice) break;
            }
          } catch (e) { /* skip */ }
          const isLong = t.direction === 'long';
          const pnlPct = currentPrice
            ? (isLong ? ((currentPrice - t.entry_price) / t.entry_price) * 100
                      : ((t.entry_price - currentPrice) / t.entry_price) * 100)
            : 0;
          const pnlLev = pnlPct * (t.leverage || 1);
          const pnlUsd = (pnlPct / 100) * (t.position_size || 0);
          totalPnl += pnlUsd;
          const icon = pnlPct > 0 ? '🟢' : pnlPct < -5 ? '🔴' : '🟡';
          const dir = isLong ? '⬆️' : '⬇️';
          const tpHit = [t.hit_tp1 ? 'TP1✅' : '', t.hit_tp2 ? 'TP2✅' : '', t.hit_tp3 ? 'TP3✅' : ''].filter(Boolean).join(' ') || 'none';
          const _age = Math.round((Date.now() - new Date(t.created_at).getTime()) / 60000);
          const _ageStr = _age < 60 ? `${_age}m` : _age < 1440 ? `${Math.round(_age / 60)}h` : `${Math.round(_age / 1440)}d`;
          const _d = new Date(t.created_at);
          const openTime = `${_d.getUTCDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][_d.getUTCMonth()]} ${String(_d.getUTCHours()).padStart(2,'0')}:${String(_d.getUTCMinutes()).padStart(2,'0')}`;
          msg += `${icon}${dir} <b>${t.symbol}</b> (${t.exchange || 'unknown'}) · ${_ageStr} · ${openTime}\n`;
          msg += `Entry: $${t.entry_price.toPrecision(6)} → $${currentPrice ? currentPrice.toPrecision(6) : '?'}\n`;
          msg += `PnL: <b>${pnlLev >= 0 ? '+' : ''}${pnlLev.toFixed(1)}%</b> ($${pnlUsd.toFixed(2)}) | ${t.leverage}x\n`;
          msg += `TP: ${tpHit} | SL: $${t.stop_loss.toPrecision(6)}\n`;
          msg += `Size: $${(t.position_size || 0).toFixed(2)} | ${t.mode}\n\n`;
        }
        msg += `<b>Total unrealized PnL: ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}</b>`;
        if (msg.length > 4000) msg = msg.slice(0, 3990) + '\n\n<i>…truncated</i>';

        const closeButtons = trades.reduce((rows, t, i) => {
          if (i % 3 === 0) rows.push([]);
          rows[rows.length - 1].push(Markup.button.callback(`❌ ${t.symbol}`, `sw_close_${t.id}`));
          return rows;
        }, []);

        await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          ...closeButtons,
          [Markup.button.callback('🛑 Close All Swing', 'sw_closeall_trades')],
          [Markup.button.callback('🔄 Refresh', 'sw_trades')],
          [Markup.button.callback('⬅️ Settings', 'sw_settings')],
        ]).reply_markup });
      } catch (e) {
        if (e.message?.includes('message is not modified')) return;
        logger.error(`sw_trades error: ${e.message}`);
        ctx.editMessageText('❌ Failed to load trades.', { reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback('⬅️ Back', 'sw_settings')],
        ]).reply_markup }).catch(() => {});
      }
    });

    this.bot.action(/^sw_close_(\d+)$/, async (ctx) => {
      const tradeId = parseInt(ctx.match[1]);
      await ctx.answerCbQuery(`Closing swing trade #${tradeId}...`);
      try {
        const te = swte();
        const result = await te.closeSingleTrade(tradeId);
        if (!result) return ctx.answerCbQuery('Trade not found or already closed', { show_alert: true });
        const { trade, pnlUsd } = result;
        await this.sendRaw(
          `✅ <b>SWING MANUAL CLOSE</b> ${trade.symbol} (${trade.exchange || 'unknown'})\n\n` +
          `PnL: ${pnlUsd >= 0 ? '🟢' : '🔴'} ${pnlUsd >= 0 ? '+' : ''}$${pnlUsd.toFixed(2)}\nMode: ${trade.mode}`
        );
        await ctx.editMessageText('✅ Trade closed. Tap Refresh to reload.', {
          parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('🔄 Refresh', 'sw_trades')],
            [Markup.button.callback('⬅️ Settings', 'sw_settings')],
          ]).reply_markup
        });
      } catch (e) {
        logger.error(`sw_close error: ${e.message}`);
        ctx.answerCbQuery(`Failed: ${e.message}`, { show_alert: true });
      }
    });

    this.bot.action('sw_closeall_trades', async (ctx) => {
      await ctx.answerCbQuery('Closing all swing positions...');
      try {
        const count = await swte().closeAllPositions();
        await this.sendRaw(`🛑 <b>ALL SWING POSITIONS CLOSED</b>\n\n${count} trade(s) closed.`);
        await ctx.editMessageText('📋 <b>SWING POSITIONS</b>\n\n<i>All positions closed.</i>', {
          parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('🔄 Refresh', 'sw_trades')],
            [Markup.button.callback('⬅️ Settings', 'sw_settings')],
          ]).reply_markup
        });
      } catch (e) {
        logger.error(`sw_closeall_trades error: ${e.message}`);
        ctx.answerCbQuery(`Failed: ${e.message}`, { show_alert: true });
      }
    });

    // sw_ MODE
    this.bot.action('sw_cfg_mode', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        await ctx.editMessageText(
          `🌊 <b>SWING — TRADE MODE</b>\n\n` +
          `Current: <b>${te.mode.toUpperCase()}</b> ${te.mode === 'paper' ? '📝' : '💰'}\n\n` +
          `📝 <b>Paper</b> — Simulated trades, no real funds\n` +
          `💰 <b>Live</b> — Real orders on exchange`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`📝 Paper${ocCheck('paper', te.mode)}`, 'sw_mode_paper'),
             Markup.button.callback(`💰 Live${ocCheck('live', te.mode)}`, 'sw_mode_live')],
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_cfg_mode error: ${e.message}`); }
    });
    this.bot.action('sw_mode_paper', async (ctx) => {
      try {
        swte().mode = 'paper'; swte().enabled = true; swte().saveConfig();
        await ctx.answerCbQuery('Paper mode activated');
        await showSwSettings(ctx);
      } catch (e) { logger.error(`sw_mode_paper error: ${e.message}`); }
    });
    this.bot.action('sw_mode_live', async (ctx) => {
      try {
        const te = swte();
        await ctx.editMessageText(
          `⚠️ <b>SWITCH SWING TO LIVE?</b>\n\n` +
          `Real funds will be used for swing trades.\n\n` +
          `💵 Size: $${te.maxPositionSize}/trade\n` +
          `⚡ Leverage: ${te.defaultLeverage}x\n` +
          `🔒 Max loss/trade: ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'No cap ⚠️'}\n` +
          `🛡️ Daily loss limit: $${te.maxDailyLoss}`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('✅ Yes, go LIVE', 'sw_mode_live_yes')],
            [Markup.button.callback('❌ Cancel', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_mode_live error: ${e.message}`); }
    });
    this.bot.action('sw_mode_live_yes', async (ctx) => {
      try {
        swte().mode = 'live'; swte().enabled = true; swte().saveConfig();
        await ctx.answerCbQuery('🔴 LIVE TRADING ACTIVATED');
        await showSwSettings(ctx);
      } catch (e) { logger.error(`sw_mode_live_yes error: ${e.message}`); }
    });

    // sw_ TOGGLE
    this.bot.action('sw_cfg_toggle', async (ctx) => {
      try {
        const te = swte();
        te.enabled = !te.enabled; te.saveConfig();
        await ctx.answerCbQuery(te.enabled ? 'Trading ENABLED' : 'Trading DISABLED');
        await showSwSettings(ctx);
      } catch (e) { logger.error(`sw_cfg_toggle error: ${e.message}`); }
    });

    this.bot.action('sw_cfg_riskfit', async (ctx) => {
      try {
        const te = swte();
        te.riskFitSizing = !te.riskFitSizing; te.saveConfig();
        await ctx.answerCbQuery(`Risk-fit sizing ${te.riskFitSizing ? 'ON' : 'OFF'}`);
        await showSwSettings(ctx);
      } catch (e) { logger.error(`sw_cfg_riskfit error: ${e.message}`); }
    });

    // sw_ SIZE
    this.bot.action('sw_cfg_size', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        await ctx.editMessageText(
          `🌊 <b>SWING — POSITION SIZE</b>\n\nCurrent: <b>$${te.maxPositionSize}</b> per trade\n\n<i>Custom: type /swingsize 75 for any amount</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$10${ocCheck(10, te.maxPositionSize)}`, 'sw_size_10'),
             Markup.button.callback(`$25${ocCheck(25, te.maxPositionSize)}`, 'sw_size_25'),
             Markup.button.callback(`$50${ocCheck(50, te.maxPositionSize)}`, 'sw_size_50')],
            [Markup.button.callback(`$100${ocCheck(100, te.maxPositionSize)}`, 'sw_size_100'),
             Markup.button.callback(`$250${ocCheck(250, te.maxPositionSize)}`, 'sw_size_250'),
             Markup.button.callback(`$500${ocCheck(500, te.maxPositionSize)}`, 'sw_size_500')],
            [Markup.button.callback(`$1000${ocCheck(1000, te.maxPositionSize)}`, 'sw_size_1000'),
             Markup.button.callback(`$2000${ocCheck(2000, te.maxPositionSize)}`, 'sw_size_2000'),
             Markup.button.callback(`$5000${ocCheck(5000, te.maxPositionSize)}`, 'sw_size_5000')],
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_cfg_size error: ${e.message}`); }
    });
    for (const size of [10, 25, 50, 100, 250, 500, 1000, 2000, 5000]) {
      this.bot.action(`sw_size_${size}`, async (ctx) => {
        try {
          swte().maxPositionSize = size; swte().saveConfig();
          await ctx.answerCbQuery(`Size: $${size}`);
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_size error: ${e.message}`); }
      });
    }

    // sw_ LEVERAGE
    this.bot.action('sw_cfg_lev', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        await ctx.editMessageText(
          `🌊 <b>SWING — LEVERAGE</b>\n\nCurrent: <b>${te.defaultLeverage}x</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3x${ocCheck(3, te.defaultLeverage)}`, 'sw_lev_3'),
             Markup.button.callback(`5x${ocCheck(5, te.defaultLeverage)}`, 'sw_lev_5'),
             Markup.button.callback(`10x${ocCheck(10, te.defaultLeverage)}`, 'sw_lev_10')],
            [Markup.button.callback(`15x${ocCheck(15, te.defaultLeverage)}`, 'sw_lev_15'),
             Markup.button.callback(`20x${ocCheck(20, te.defaultLeverage)}`, 'sw_lev_20'),
             Markup.button.callback(`25x${ocCheck(25, te.defaultLeverage)}`, 'sw_lev_25')],
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_cfg_lev error: ${e.message}`); }
    });
    for (const lev of [3, 5, 10, 15, 20, 25]) {
      this.bot.action(`sw_lev_${lev}`, async (ctx) => {
        try {
          swte().defaultLeverage = lev; swte().saveConfig();
          await ctx.answerCbQuery(`Leverage: ${lev}x`);
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_lev error: ${e.message}`); }
      });
    }

    // sw_ DAILY LOSS
    this.bot.action('sw_cfg_dailyloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        await ctx.editMessageText(
          `🌊 <b>SWING — DAILY LOSS LIMIT</b>\n\nCurrent: <b>$${te.maxDailyLoss}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$10${ocCheck(10, te.maxDailyLoss)}`, 'sw_dloss_10'),
             Markup.button.callback(`$20${ocCheck(20, te.maxDailyLoss)}`, 'sw_dloss_20'),
             Markup.button.callback(`$30${ocCheck(30, te.maxDailyLoss)}`, 'sw_dloss_30')],
            [Markup.button.callback(`$50${ocCheck(50, te.maxDailyLoss)}`, 'sw_dloss_50'),
             Markup.button.callback(`$100${ocCheck(100, te.maxDailyLoss)}`, 'sw_dloss_100')],
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_cfg_dailyloss error: ${e.message}`); }
    });
    for (const loss of [10, 20, 30, 50, 100]) {
      this.bot.action(`sw_dloss_${loss}`, async (ctx) => {
        try {
          swte().maxDailyLoss = loss; swte().saveConfig();
          await ctx.answerCbQuery(`Daily loss: $${loss}`);
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_dloss error: ${e.message}`); }
      });
    }

    // sw_ PER-TRADE LOSS
    this.bot.action('sw_cfg_tradeloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        await ctx.editMessageText(
          `🌊 <b>SWING — PER-TRADE MAX LOSS</b>\n\nCurrent: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n\n<i>Use /swingmaxloss for any custom value.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`Off${ocCheck(0, te.maxLossPerTrade)}`, 'sw_tloss_0'),
             Markup.button.callback(`$6${ocCheck(6, te.maxLossPerTrade)}`, 'sw_tloss_6'),
             Markup.button.callback(`$10${ocCheck(10, te.maxLossPerTrade)}`, 'sw_tloss_10')],
            [Markup.button.callback(`$15${ocCheck(15, te.maxLossPerTrade)}`, 'sw_tloss_15'),
             Markup.button.callback(`$20${ocCheck(20, te.maxLossPerTrade)}`, 'sw_tloss_20'),
             Markup.button.callback(`$30${ocCheck(30, te.maxLossPerTrade)}`, 'sw_tloss_30')],
            [Markup.button.callback(`$50${ocCheck(50, te.maxLossPerTrade)}`, 'sw_tloss_50'),
             Markup.button.callback(`$75${ocCheck(75, te.maxLossPerTrade)}`, 'sw_tloss_75'),
             Markup.button.callback(`$100${ocCheck(100, te.maxLossPerTrade)}`, 'sw_tloss_100')],
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_cfg_tradeloss error: ${e.message}`); }
    });
    for (const loss of [0, 6, 10, 15, 20, 30, 50, 75, 100]) {
      this.bot.action(`sw_tloss_${loss}`, async (ctx) => {
        try {
          swte().maxLossPerTrade = loss; swte().saveConfig();
          await ctx.answerCbQuery(loss > 0 ? `Max loss/trade: $${loss}` : 'Per-trade cap disabled');
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_tloss error: ${e.message}`); }
      });
    }

    this.bot.command('swingmaxloss', async (ctx) => {
      const input = ctx.message.text.split(' ')[1];
      if (!input) return ctx.replyWithHTML('Usage: <code>/swingmaxloss 25</code>\nRange: $1 — $10,000 per trade. Use <code>/swingmaxloss 0</code> to disable.');
      const loss = parseFloat(input);
      if (input === '0' || input.toLowerCase() === 'off') {
        swte().maxLossPerTrade = 0; swte().saveConfig();
        return ctx.replyWithHTML('✅ Swing per-trade loss cap <b>disabled</b>');
      }
      if (!loss || loss < 1 || loss > 10000) return ctx.replyWithHTML('Usage: <code>/swingmaxloss 25</code>\nRange: $1 — $10,000');
      swte().maxLossPerTrade = loss; swte().saveConfig();
      ctx.replyWithHTML(`✅ Swing per-trade loss cap set to <b>$${loss}</b>`);
    });

    // sw_ LOSS BUFFER
    this.bot.action('sw_cfg_lossbuf', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        const effCap = te.maxLossPerTrade > 0 ? `$${(te.maxLossPerTrade * te.lossBufferPct / 100).toFixed(1)}` : '—';
        await ctx.editMessageText(
          `🌊 <b>SWING — LOSS BUFFER</b>\n\n` +
          `Current: <b>${te.lossBufferPct}%</b> (closes at ${effCap} of $${te.maxLossPerTrade} cap)\n\n` +
          `<i>Closes trade early to avoid overshooting the loss cap.\n100% = close exactly at cap (may overshoot).\n80% = close at 80% of cap (safer).</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`60%${ocCheck(60, te.lossBufferPct)}`, 'sw_buf_60'),
             Markup.button.callback(`70%${ocCheck(70, te.lossBufferPct)}`, 'sw_buf_70'),
             Markup.button.callback(`80%${ocCheck(80, te.lossBufferPct)}`, 'sw_buf_80')],
            [Markup.button.callback(`90%${ocCheck(90, te.lossBufferPct)}`, 'sw_buf_90'),
             Markup.button.callback(`100%${ocCheck(100, te.lossBufferPct)}`, 'sw_buf_100')],
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_cfg_lossbuf error: ${e.message}`); }
    });
    for (const pct of [60, 70, 80, 90, 100]) {
      this.bot.action(`sw_buf_${pct}`, async (ctx) => {
        try {
          swte().lossBufferPct = pct; swte().saveConfig();
          await ctx.answerCbQuery(`Loss buffer: ${pct}%`);
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_buf error: ${e.message}`); }
      });
    }

    // sw_ MAX POSITIONS
    this.bot.action('sw_cfg_maxpos', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        await ctx.editMessageText(
          `🌊 <b>SWING — MAX CONCURRENT POSITIONS</b>\n\nCurrent: <b>${te.maxConcurrentPositions}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`1${ocCheck(1, te.maxConcurrentPositions)}`, 'sw_pos_1'),
             Markup.button.callback(`2${ocCheck(2, te.maxConcurrentPositions)}`, 'sw_pos_2'),
             Markup.button.callback(`3${ocCheck(3, te.maxConcurrentPositions)}`, 'sw_pos_3')],
            [Markup.button.callback(`5${ocCheck(5, te.maxConcurrentPositions)}`, 'sw_pos_5')],
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_cfg_maxpos error: ${e.message}`); }
    });
    for (const pos of [1, 2, 3, 5]) {
      this.bot.action(`sw_pos_${pos}`, async (ctx) => {
        try {
          swte().maxConcurrentPositions = pos; swte().saveConfig();
          await ctx.answerCbQuery(`Max positions: ${pos}`);
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_pos error: ${e.message}`); }
      });
    }

    // sw_ CLOSE ALL
    this.bot.action('sw_closeall', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        await ctx.editMessageText(
          `⚠️ <b>CLOSE ALL SWING POSITIONS?</b>\n\nThis will close all open swing trades and disable swing auto-trading.`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('✅ Yes, close all', 'sw_closeall_yes')],
            [Markup.button.callback('❌ Cancel', 'sw_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`sw_closeall error: ${e.message}`); }
    });
    this.bot.action('sw_closeall_yes', async (ctx) => {
      try {
        const count = await swte().closeAllPositions();
        swte().enabled = false; swte().saveConfig();
        await ctx.answerCbQuery(`${count} position(s) closed`);
        await showSwSettings(ctx);
      } catch (e) { logger.error(`sw_closeall_yes error: ${e.message}`); }
    });

    // ── SWING CIRCUIT BREAKER CONTROLS ──
    this.bot.action('sw_cfg_cb', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        const cb = await te.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
        let text = '🛡️ <b>CIRCUIT BREAKER — Swing</b>\n\n';
        text += `Status: ${cb.active ? `🚨 <b>PAUSED</b> — ${cb.minsLeft}m remaining (${cb.streak} losses)` : cb.enabled ? '✅ Armed' : '🔓 Disabled'}\n`;
        text += `Trigger: <b>${te.cbStreak} consecutive losses</b>\n`;
        text += `Pause: <b>${te.cbPauseMinutes} minutes</b>\n\n`;
        if (cb.active) text += '<i>Trading is paused. Override to resume immediately.</i>';
        else if (!cb.enabled) text += '<i>Circuit breaker is disabled — no pause on losing streaks.</i>';
        else text += '<i>Will auto-pause trading after consecutive losses.</i>';

        const buttons = [];
        if (cb.active) {
          buttons.push([Markup.button.callback('⏭️ Override — Resume Now', 'sw_cb_override')]);
        }
        buttons.push([
          Markup.button.callback(`${te.cbEnabled ? '🔓 Disable' : '✅ Enable'}`, 'sw_cb_toggle'),
        ]);
        buttons.push([
          Markup.button.callback('3 losses', 'sw_cb_streak_3'),
          Markup.button.callback('4 losses', 'sw_cb_streak_4'),
          Markup.button.callback('5 losses', 'sw_cb_streak_5'),
        ]);
        buttons.push([
          Markup.button.callback('30m pause', 'sw_cb_pause_30'),
          Markup.button.callback('60m', 'sw_cb_pause_60'),
          Markup.button.callback('120m', 'sw_cb_pause_120'),
        ]);
        buttons.push([Markup.button.callback('⬅️ Back', 'sw_settings')]);
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
      } catch (e) { logger.error(`sw_cfg_cb error: ${e.message}`); }
    });

    this.bot.action('sw_cb_toggle', async (ctx) => {
      try {
        const te = swte();
        te.cbEnabled = !te.cbEnabled;
        te.saveConfig();
        await ctx.answerCbQuery(`Circuit breaker ${te.cbEnabled ? 'enabled' : 'disabled'}`);
        await showSwSettings(ctx);
      } catch (e) { logger.error(`sw_cb_toggle error: ${e.message}`); }
    });

    this.bot.action('sw_cb_override', async (ctx) => {
      try {
        const te = swte();
        te.cbOverrideUntil = Date.now() + 4 * 60 * 60 * 1000;
        await ctx.answerCbQuery('Circuit breaker overridden — trading resumed');
        await showSwSettings(ctx);
      } catch (e) { logger.error(`sw_cb_override error: ${e.message}`); }
    });

    for (const n of [3, 4, 5]) {
      this.bot.action(`sw_cb_streak_${n}`, async (ctx) => {
        try {
          swte().cbStreak = n; swte().saveConfig();
          await ctx.answerCbQuery(`CB triggers after ${n} losses`);
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_cb_streak error: ${e.message}`); }
      });
    }
    for (const m of [30, 60, 120]) {
      this.bot.action(`sw_cb_pause_${m}`, async (ctx) => {
        try {
          swte().cbPauseMinutes = m; swte().saveConfig();
          await ctx.answerCbQuery(`CB pause: ${m} minutes`);
          await showSwSettings(ctx);
        } catch (e) { logger.error(`sw_cb_pause error: ${e.message}`); }
      });
    }

    // sw_ EXCHANGES
    this.bot.action('sw_cfg_exchanges', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = swte();
        const exchanges = ['binance', 'bybit'];
        let desc = `🌊 <b>SWING — EXCHANGES</b>\n\n`;
        desc += `Enable/disable exchanges for swing trades.\nDisabled exchanges won't receive new trades.\n\n`;
        for (const ex of exchanges) {
          const disabled = te.disabledExchanges?.has(ex);
          const hasKey = !!(te.exchanges[ex]?.apiKey);
          desc += `${disabled ? '❌' : '✅'} <b>${ex}</b>${hasKey ? '' : ' (no API key)'}\n`;
        }
        await ctx.editMessageText(desc, {
          parse_mode: 'HTML',
          reply_markup: Markup.inlineKeyboard([
            exchanges.map(ex => {
              const disabled = te.disabledExchanges?.has(ex);
              return Markup.button.callback(`${disabled ? '❌' : '✅'} ${ex}`, `sw_ex_${ex}`);
            }),
            [Markup.button.callback('⬅️ Back', 'sw_settings')],
          ]).reply_markup,
        });
      } catch (e) { logger.error(`sw_cfg_exchanges error: ${e.message}`); }
    });
    for (const exId of ['binance', 'bybit']) {
      this.bot.action(`sw_ex_${exId}`, async (ctx) => {
        try {
          const te = swte();
          if (!te.disabledExchanges) te.disabledExchanges = new Set();
          if (te.disabledExchanges.has(exId)) { te.disabledExchanges.delete(exId); }
          else { te.disabledExchanges.add(exId); }
          te.saveConfig();
          await ctx.answerCbQuery(`${exId}: ${te.disabledExchanges.has(exId) ? 'disabled' : 'enabled'}`);
          await ctx.deleteMessage().catch(() => {});
          await showSwSettings(ctx, true);
        } catch (e) { logger.error(`sw_ex toggle error: ${e.message}`); }
      });
    }

    // === DEMAND ZONE SETTINGS PANEL (dz_ prefix) — paper only ===
    const dzte = () => this.dzTradeExecutor;
    const showDzSettings = async (ctx, isNew = false) => {
      const te = dzte();
      if (!te) return;
      await te.recalcDailyPnL?.();
      const openTrades = await db.getOpenTrades('demandzone').catch(() => []);
      const paperTrades = openTrades.filter(t => t.mode === 'paper');
      const liveTrades = openTrades.filter(t => t.mode === 'live');
      const paperClosedPnl = await db.getTodayPnL('paper', 'demandzone').catch(() => 0);
      const liveClosedPnl = await db.getTodayPnL('live', 'demandzone').catch(() => 0);
      const paperOpenPartials = paperTrades.reduce((s, t) => s + (parseFloat(t.realized_pnl) || 0), 0);
      const liveOpenPartials = liveTrades.reduce((s, t) => s + (parseFloat(t.realized_pnl) || 0), 0);
      const paperPnl = paperClosedPnl + paperOpenPartials;
      const livePnl = liveClosedPnl + liveOpenPartials;
      const [paperAll, liveAll] = await Promise.all([
        db.getTradeStatsBySource('demandzone', 'paper').catch(() => ({})),
        db.getTradeStatsBySource('demandzone', 'live').catch(() => ({})),
      ]);
      const sUsd = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
      const allLine = (s) => `${sUsd(parseFloat(s.total_pnl) || 0)} (${(parseInt(s.total) || 0) - (parseInt(s.open) || 0)} closed)`;
      const cbStatus = await te.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
      const cbLine = !cbStatus.enabled ? '🔓 Circuit Breaker: <b>OFF</b>'
        : cbStatus.active ? `🚨 Circuit Breaker: <b>PAUSED ${cbStatus.minsLeft}m</b> (${cbStatus.streak} losses)`
        : cbStatus.overrideUntil ? '⏭️ Circuit Breaker: <b>OVERRIDDEN</b>'
        : `🛡️ Circuit Breaker: <b>ON</b> (${te.cbStreak} losses → ${te.cbPauseMinutes}m pause)`;
      const dzCbLabel = cbStatus.active ? `🚨 CB: PAUSED ${cbStatus.minsLeft}m`
        : !cbStatus.enabled ? '🔓 CB: OFF' : '🛡️ CB: ON';

      const text =
        `🎯 <b>DEMAND ZONE SETTINGS</b>\n\n` +
        `${te.mode === 'paper' ? '📝' : '💰'} Mode: <b>${te.mode.toUpperCase()}</b> | ${te.enabled ? '✅ ON' : '❌ OFF'}\n` +
        `💵 Size: <b>$${te.maxPositionSize}</b>/trade\n` +
        `⚡ Leverage: <b>${te.defaultLeverage}x</b>\n` +
        `🛡️ Daily Loss: <b>$${te.maxDailyLoss}</b> | Per-Trade: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n` +
        `🔰 Loss Buffer: <b>${te.lossBufferPct}%</b> (closes at $${te.maxLossPerTrade > 0 ? (te.maxLossPerTrade * te.lossBufferPct / 100).toFixed(1) : '—'})\n` +
        `🔄 Breakeven: <b>${te.profitProtectLevPnl}% ROI</b> (${(te.profitProtectLevPnl / te.defaultLeverage).toFixed(2)}% price @ ${te.defaultLeverage}x)\n` +
        `📐 Risk-Fit: <b>${te.riskFitSizing ? 'ON' : 'OFF'}</b>${te.riskFitSizing ? ' (shrinks size to cap loss)' : ' (full size)'}\n` +
        `🎚️ Conf-Scale: <b>${te.confidenceScaling ? 'ON' : 'OFF'}</b>${te.confidenceScaling ? ' (low score = smaller size)' : ' (always full size)'}\n` +
        `📊 Max Positions: <b>${te.maxConcurrentPositions}</b>\n` +
        `📈 Paper P&L today: <b>${sUsd(paperPnl)}</b> (${paperTrades.length} open) · all time <b>${allLine(paperAll)}</b>\n` +
        `💰 Live P&L today: <b>${sUsd(livePnl)}</b> (${liveTrades.length} open) · all time <b>${allLine(liveAll)}</b>\n` +
        `🏦 Exchanges: <b>${te.disabledExchanges?.size ? `${te.disabledExchanges.size} off` : 'All ON'}</b>\n` +
        `💧 Min Live Vol: <b>$${(te.minLiveVolume / 1e6).toFixed(0)}M</b>${te.minLiveVolume > 0 ? '' : ' (OFF)'}\n` +
        `🕐 Hours: <b>${te.tradingHours?.length ? te.tradingHours.map(([s,e]) => `${String(s).padStart(2,'0')}-${String(e).padStart(2,'0')}`).join(', ') : '24/7'}</b> UTC\n` +
        `📊 Min Score: <b>${te.minOcScore || 30}+</b>\n` +
        `📋 Total Open: <b>${openTrades.length}/${te.maxConcurrentPositions}</b>\n` +
        `${cbLine}\n\n` +
        `Tap any button to configure:`;

      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback(`${te.mode === 'paper' ? '📝' : '🔴'} Mode: ${te.mode.toUpperCase()}`, 'dz_cfg_mode'),
         Markup.button.callback(`${te.enabled ? '✅ ON' : '⛔ OFF'}`, 'dz_cfg_toggle')],
        [Markup.button.callback(`💵 Size: $${te.maxPositionSize}`, 'dz_cfg_size'),
         Markup.button.callback(`⚡ Lev: ${te.defaultLeverage}x`, 'dz_cfg_lev')],
        [Markup.button.callback(`🛡️ Daily: $${te.maxDailyLoss}`, 'dz_cfg_dailyloss'),
         Markup.button.callback(`🔒 Trade: ${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}`, 'dz_cfg_tradeloss')],
        [Markup.button.callback(`🔰 Buffer: ${te.lossBufferPct}%`, 'dz_cfg_lossbuf'),
         Markup.button.callback(`🔄 BE: ${te.profitProtectLevPnl}% ROI`, 'dz_cfg_be')],
        [Markup.button.callback(`📊 Pos: ${te.maxConcurrentPositions}`, 'dz_cfg_maxpos'),
         Markup.button.callback(`📐 Risk-Fit: ${te.riskFitSizing ? 'ON' : 'OFF'}`, 'dz_cfg_riskfit')],
        [Markup.button.callback(`🎚️ Conf: ${te.confidenceScaling ? 'ON' : 'OFF'}`, 'dz_cfg_confscale'),
         Markup.button.callback(dzCbLabel, 'dz_cfg_cb')],
        [Markup.button.callback(`🏦 Exchanges${te.disabledExchanges?.size ? ` (${te.disabledExchanges.size} off)` : ''}`, 'dz_cfg_exchanges'),
         Markup.button.callback(`💧 Vol: $${(te.minLiveVolume / 1e6).toFixed(0)}M`, 'dz_cfg_minvol')],
        [Markup.button.callback(`🕐 Hours: ${te.tradingHours?.length ? te.tradingHours.length + ' windows' : '24/7'}`, 'dz_cfg_hours')],
        [Markup.button.callback(`🎯 TP1: ${(te.tp1ClosePct * 100).toFixed(0)}%`, 'dz_cfg_tp1'),
         Markup.button.callback(`🎯 TP2: ${(te.tp2ClosePct * 100).toFixed(0)}%`, 'dz_cfg_tp2')],
        [Markup.button.callback(`📊 Min Score: ${te.minOcScore || 30}+`, 'dz_cfg_minscore')],
        [Markup.button.callback('📊 Perf Stats', 'dz_perf_btn')],
        [Markup.button.callback(`📋 Positions (${openTrades.length})`, 'dz_trades'),
         Markup.button.callback('🔄 Refresh', 'dz_settings')],
        [Markup.button.callback('⬅️ Panel', 'panel_main')],
      ]);

      if (isNew) {
        await ctx.replyWithHTML(text, keyboard);
      } else {
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup });
      }
    };

    this._showDzSettings = showDzSettings;
    this.bot.command('dzsettings', async (ctx) => { await showDzSettings(ctx, true); });
    this.bot.action('dz_settings', async (ctx) => {
      try { await ctx.answerCbQuery(); } catch (e) {}
      try { await showDzSettings(ctx); } catch (e) { logger.error(`dz_settings error: ${e.message}`); }
    });
    this.bot.action('dz_refresh', async (ctx) => {
      try { await ctx.answerCbQuery(); } catch (e) {}
      try { await showDzSettings(ctx); } catch (e) { logger.error(`dz_refresh error: ${e.message}`); }
    });

    // dz_ MODE
    this.bot.action('dz_cfg_mode', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — TRADE MODE</b>\n\n` +
          `Current: <b>${te.mode.toUpperCase()}</b> ${te.mode === 'paper' ? '📝' : '💰'}\n\n` +
          `📝 <b>Paper</b> — Simulated trades, no real funds\n` +
          `💰 <b>Live</b> — Real orders on exchange`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`📝 Paper${ocCheck('paper', te.mode)}`, 'dz_mode_paper'),
             Markup.button.callback(`💰 Live${ocCheck('live', te.mode)}`, 'dz_mode_live')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_mode error: ${e.message}`); }
    });
    this.bot.action('dz_mode_paper', async (ctx) => {
      try {
        dzte().mode = 'paper'; dzte().enabled = true; dzte().saveConfig();
        await ctx.answerCbQuery('Paper mode activated');
        await showDzSettings(ctx);
      } catch (e) { logger.error(`dz_mode_paper error: ${e.message}`); }
    });
    this.bot.action('dz_mode_live', async (ctx) => {
      try {
        const te = dzte();
        await ctx.editMessageText(
          `⚠️ <b>SWITCH DZ TO LIVE?</b>\n\n` +
          `Real funds will be used for demand zone trades.\n\n` +
          `💵 Size: $${te.maxPositionSize}/trade\n` +
          `⚡ Leverage: ${te.defaultLeverage}x\n` +
          `📊 Max positions: ${te.maxConcurrentPositions}`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('✅ Yes, go LIVE', 'dz_mode_live_yes')],
            [Markup.button.callback('❌ Cancel', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_mode_live error: ${e.message}`); }
    });
    this.bot.action('dz_mode_live_yes', async (ctx) => {
      try {
        dzte().mode = 'live'; dzte().enabled = true; dzte().saveConfig();
        await ctx.answerCbQuery('🔴 LIVE TRADING ACTIVATED');
        await showDzSettings(ctx);
      } catch (e) { logger.error(`dz_mode_live_yes error: ${e.message}`); }
    });

    // dz_ TOGGLE
    this.bot.action('dz_cfg_toggle', async (ctx) => {
      try {
        const te = dzte();
        te.enabled = !te.enabled; te.saveConfig();
        await ctx.answerCbQuery(te.enabled ? 'DZ trading enabled' : 'DZ trading disabled');
        await showDzSettings(ctx);
      } catch (e) { logger.error(`dz_cfg_toggle error: ${e.message}`); }
    });

    this.bot.action('dz_cfg_riskfit', async (ctx) => {
      try {
        const te = dzte();
        te.riskFitSizing = !te.riskFitSizing; te.saveConfig();
        await ctx.answerCbQuery(`Risk-fit sizing ${te.riskFitSizing ? 'ON — size shrinks to cap loss at SL' : 'OFF — full size, loss cap enforced by checker'}`);
        await showDzSettings(ctx);
      } catch (e) { logger.error(`dz_cfg_riskfit error: ${e.message}`); }
    });

    this.bot.action('dz_cfg_confscale', async (ctx) => {
      try {
        const te = dzte();
        te.confidenceScaling = !te.confidenceScaling; te.saveConfig();
        await ctx.answerCbQuery(`Confidence scaling ${te.confidenceScaling ? 'ON — low score = 50-75% size' : 'OFF — always full size'}`);
        await showDzSettings(ctx);
      } catch (e) { logger.error(`dz_cfg_confscale error: ${e.message}`); }
    });

    // dz_ MIN LIVE VOLUME
    this.bot.action('dz_cfg_minvol', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        const curM = (te.minLiveVolume / 1e6).toFixed(0);
        await ctx.editMessageText(
          `🎯 <b>DZ — MIN LIVE VOLUME</b>\n\n` +
          `Current: <b>$${curM}M</b> 24h quote volume\n\n` +
          `<i>Live trades are skipped if the token's 24h volume is below this threshold.\nLow volume = wide spreads = massive slippage on entry/exit.\nPaper trades are unaffected.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`Off${te.minLiveVolume === 0 ? ' ✓' : ''}`, 'dz_minvol_0'),
             Markup.button.callback(`$2M${te.minLiveVolume === 2000000 ? ' ✓' : ''}`, 'dz_minvol_2'),
             Markup.button.callback(`$5M${te.minLiveVolume === 5000000 ? ' ✓' : ''}`, 'dz_minvol_5')],
            [Markup.button.callback(`$10M${te.minLiveVolume === 10000000 ? ' ✓' : ''}`, 'dz_minvol_10'),
             Markup.button.callback(`$20M${te.minLiveVolume === 20000000 ? ' ✓' : ''}`, 'dz_minvol_20'),
             Markup.button.callback(`$50M${te.minLiveVolume === 50000000 ? ' ✓' : ''}`, 'dz_minvol_50')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_minvol error: ${e.message}`); }
    });
    for (const vol of [0, 2, 5, 10, 20, 50]) {
      this.bot.action(`dz_minvol_${vol}`, async (ctx) => {
        try {
          const te = dzte();
          te.minLiveVolume = vol * 1000000;
          te.saveConfig();
          await ctx.answerCbQuery(`Min live volume: ${vol === 0 ? 'OFF' : `$${vol}M`}`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_minvol set error: ${e.message}`); }
      });
    }

    // /dzsetsize custom command
    this.bot.command('dzsetsize', async (ctx) => {
      const amount = parseFloat(ctx.message.text.split(' ')[1]);
      if (!amount || amount < 1 || amount > 10000) {
        return ctx.replyWithHTML('Usage: <code>/dzsetsize 75</code>\nMin $1, Max $10000');
      }
      dzte().maxPositionSize = amount; dzte().saveConfig();
      ctx.replyWithHTML(`✅ DZ position size set to <b>$${amount}</b>`);
    });

    this.bot.action('dz_trades', async (ctx) => {
      try { await ctx.answerCbQuery('Loading trades...'); } catch (e) {}
      try {
        const trades = await db.getOpenTrades('demandzone');
        if (!trades.length) {
          return ctx.editMessageText(
            `📋 <b>DZ POSITIONS</b>\n\n<i>No open positions.</i>`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('🔄 Refresh', 'dz_trades')],
              [Markup.button.callback('⬅️ Settings', 'dz_settings')],
            ]).reply_markup }
          );
        }
        const te = dzte();
        let msg = `📋 <b>DZ POSITIONS</b> (${trades.length})\n\n`;
        let totalPnl = 0;
        for (const t of trades) {
          let currentPrice = null;
          try {
            const pairs = [`${t.symbol}/USDT:USDT`, `${t.symbol}/USDT`];
            for (const [, ex] of Object.entries(te.exchanges)) {
              for (const pair of pairs) {
                if (ex.markets?.[pair]) {
                  const ticker = await ex.fetchTicker(pair);
                  currentPrice = ticker.last;
                  break;
                }
              }
              if (currentPrice) break;
            }
          } catch (e) { /* skip */ }
          const isLong = t.direction === 'long';
          const pnlPct = currentPrice
            ? (isLong ? ((currentPrice - t.entry_price) / t.entry_price) * 100
                      : ((t.entry_price - currentPrice) / t.entry_price) * 100)
            : 0;
          const pnlLev = pnlPct * (t.leverage || 1);
          const pnlUsd = (pnlPct / 100) * (t.position_size || 0);
          totalPnl += pnlUsd;
          const icon = pnlPct > 0 ? '🟢' : pnlPct < -5 ? '🔴' : '🟡';
          const dir = isLong ? '⬆️' : '⬇️';
          const tpHit = [t.hit_tp1 ? 'TP1✅' : '', t.hit_tp2 ? 'TP2✅' : '', t.hit_tp3 ? 'TP3✅' : ''].filter(Boolean).join(' ') || 'none';
          const _age = Math.round((Date.now() - new Date(t.created_at).getTime()) / 60000);
          const _ageStr = _age < 60 ? `${_age}m` : _age < 1440 ? `${Math.round(_age / 60)}h` : `${Math.round(_age / 1440)}d`;
          const _d = new Date(t.created_at);
          const openTime = `${_d.getUTCDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][_d.getUTCMonth()]} ${String(_d.getUTCHours()).padStart(2,'0')}:${String(_d.getUTCMinutes()).padStart(2,'0')}`;
          msg += `${icon}${dir} <b>${t.symbol}</b> (${t.exchange || 'unknown'}) · ${_ageStr} · ${openTime}\n`;
          msg += `Entry: $${t.entry_price.toPrecision(6)} → $${currentPrice ? currentPrice.toPrecision(6) : '?'}\n`;
          msg += `PnL: <b>${pnlLev >= 0 ? '+' : ''}${pnlLev.toFixed(1)}%</b> ($${pnlUsd.toFixed(2)}) | ${t.leverage}x\n`;
          msg += `TP: ${tpHit} | SL: $${t.stop_loss.toPrecision(6)}\n`;
          msg += `Size: $${(t.position_size || 0).toFixed(2)} | ${t.mode}\n\n`;
        }
        msg += `<b>Total unrealized PnL: ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}</b>`;
        if (msg.length > 4000) msg = msg.slice(0, 3990) + '\n\n<i>…truncated</i>';

        const closeButtons = trades.reduce((rows, t, i) => {
          if (i % 3 === 0) rows.push([]);
          rows[rows.length - 1].push(Markup.button.callback(`❌ ${t.symbol}`, `dz_close_${t.id}`));
          return rows;
        }, []);

        await ctx.editMessageText(msg, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          ...closeButtons,
          [Markup.button.callback('🛑 Close All DZ', 'dz_closeall_trades')],
          [Markup.button.callback('🔄 Refresh', 'dz_trades')],
          [Markup.button.callback('⬅️ Settings', 'dz_settings')],
        ]).reply_markup });
      } catch (e) {
        if (e.message?.includes('message is not modified')) return;
        logger.error(`dz_trades error: ${e.message}`);
        ctx.editMessageText('❌ Failed to load trades.', { reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback('⬅️ Back', 'dz_settings')],
        ]).reply_markup }).catch(() => {});
      }
    });

    this.bot.action(/^dz_close_(\d+)$/, async (ctx) => {
      const tradeId = parseInt(ctx.match[1]);
      await ctx.answerCbQuery(`Closing DZ trade #${tradeId}...`);
      try {
        const te = dzte();
        const result = await te.closeSingleTrade(tradeId);
        if (!result) return ctx.answerCbQuery('Trade not found or already closed', { show_alert: true });
        const { trade, pnlUsd } = result;
        await this.sendRaw(
          `✅ <b>DZ MANUAL CLOSE</b> ${trade.symbol} (${trade.exchange || 'unknown'})\n\n` +
          `PnL: ${pnlUsd >= 0 ? '🟢' : '🔴'} ${pnlUsd >= 0 ? '+' : ''}$${pnlUsd.toFixed(2)}\nMode: ${trade.mode}`
        );
        const remaining = await db.getOpenTrades('demandzone');
        if (!remaining.length) {
          await ctx.editMessageText('📋 <b>DZ POSITIONS</b>\n\n<i>All positions closed.</i>', {
            parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('🔄 Refresh', 'dz_trades')],
              [Markup.button.callback('⬅️ Settings', 'dz_settings')],
            ]).reply_markup
          });
        } else {
          await ctx.editMessageText('✅ Trade closed. Tap Refresh to reload.', {
            parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('🔄 Refresh', 'dz_trades')],
              [Markup.button.callback('⬅️ Settings', 'dz_settings')],
            ]).reply_markup
          });
        }
      } catch (e) {
        logger.error(`dz_close error: ${e.message}`);
        ctx.answerCbQuery(`Failed: ${e.message}`, { show_alert: true });
      }
    });

    this.bot.action('dz_closeall_trades', async (ctx) => {
      await ctx.answerCbQuery('Closing all DZ positions...');
      try {
        const count = await dzte().closeAllPositions();
        await this.sendRaw(`🛑 <b>ALL DZ POSITIONS CLOSED</b>\n\n${count} trade(s) closed.`);
        await ctx.editMessageText('📋 <b>DZ POSITIONS</b>\n\n<i>All positions closed.</i>', {
          parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('🔄 Refresh', 'dz_trades')],
            [Markup.button.callback('⬅️ Settings', 'dz_settings')],
          ]).reply_markup
        });
      } catch (e) {
        logger.error(`dz_closeall error: ${e.message}`);
        ctx.answerCbQuery(`Failed: ${e.message}`, { show_alert: true });
      }
    });

    // dz_ SIZE
    this.bot.action('dz_cfg_size', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — POSITION SIZE</b>\n\nCurrent: <b>$${te.maxPositionSize}</b> per trade\n\n<i>Custom: type /dzsetsize 75 for any amount</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$5${ocCheck(5, te.maxPositionSize)}`, 'dz_size_5'),
             Markup.button.callback(`$10${ocCheck(10, te.maxPositionSize)}`, 'dz_size_10'),
             Markup.button.callback(`$15${ocCheck(15, te.maxPositionSize)}`, 'dz_size_15')],
            [Markup.button.callback(`$20${ocCheck(20, te.maxPositionSize)}`, 'dz_size_20'),
             Markup.button.callback(`$25${ocCheck(25, te.maxPositionSize)}`, 'dz_size_25'),
             Markup.button.callback(`$50${ocCheck(50, te.maxPositionSize)}`, 'dz_size_50')],
            [Markup.button.callback(`$100${ocCheck(100, te.maxPositionSize)}`, 'dz_size_100'),
             Markup.button.callback(`$250${ocCheck(250, te.maxPositionSize)}`, 'dz_size_250'),
             Markup.button.callback(`$500${ocCheck(500, te.maxPositionSize)}`, 'dz_size_500')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_size error: ${e.message}`); }
    });
    for (const size of [5, 10, 15, 20, 25, 50, 100, 250, 500]) {
      this.bot.action(`dz_size_${size}`, async (ctx) => {
        try {
          dzte().maxPositionSize = size; dzte().saveConfig();
          await ctx.answerCbQuery(`Size: $${size}`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_size error: ${e.message}`); }
      });
    }

    // dz_ LEVERAGE
    this.bot.action('dz_cfg_lev', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — LEVERAGE</b>\n\nCurrent: <b>${te.defaultLeverage}x</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3x${ocCheck(3, te.defaultLeverage)}`, 'dz_lev_3'),
             Markup.button.callback(`5x${ocCheck(5, te.defaultLeverage)}`, 'dz_lev_5'),
             Markup.button.callback(`10x${ocCheck(10, te.defaultLeverage)}`, 'dz_lev_10')],
            [Markup.button.callback(`15x${ocCheck(15, te.defaultLeverage)}`, 'dz_lev_15'),
             Markup.button.callback(`20x${ocCheck(20, te.defaultLeverage)}`, 'dz_lev_20')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_lev error: ${e.message}`); }
    });
    for (const lev of [3, 5, 10, 15, 20]) {
      this.bot.action(`dz_lev_${lev}`, async (ctx) => {
        try {
          dzte().defaultLeverage = lev; dzte().saveConfig();
          await ctx.answerCbQuery(`Leverage: ${lev}x`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_lev error: ${e.message}`); }
      });
    }

    // dz_ DAILY LOSS LIMIT
    this.bot.action('dz_cfg_dailyloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — DAILY LOSS LIMIT</b>\n\nCurrent: <b>$${te.maxDailyLoss}</b>\nToday P&L: <b>$${te.dailyPnL.toFixed(2)}</b>\n\n<i>Trading stops for the day when losses hit this limit.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`$10${ocCheck(10, te.maxDailyLoss)}`, 'dz_dl_10'),
             Markup.button.callback(`$25${ocCheck(25, te.maxDailyLoss)}`, 'dz_dl_25'),
             Markup.button.callback(`$50${ocCheck(50, te.maxDailyLoss)}`, 'dz_dl_50')],
            [Markup.button.callback(`$100${ocCheck(100, te.maxDailyLoss)}`, 'dz_dl_100'),
             Markup.button.callback(`$200${ocCheck(200, te.maxDailyLoss)}`, 'dz_dl_200'),
             Markup.button.callback(`$500${ocCheck(500, te.maxDailyLoss)}`, 'dz_dl_500')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_dailyloss error: ${e.message}`); }
    });
    for (const dl of [10, 25, 50, 100, 200, 500]) {
      this.bot.action(`dz_dl_${dl}`, async (ctx) => {
        try {
          dzte().maxDailyLoss = dl; dzte().saveConfig();
          await ctx.answerCbQuery(`Daily loss limit: $${dl}`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_dl error: ${e.message}`); }
      });
    }

    // dz_ PER-TRADE LOSS CAP
    this.bot.action('dz_cfg_tradeloss', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — PER-TRADE LOSS CAP</b>\n\nCurrent: <b>${te.maxLossPerTrade > 0 ? `$${te.maxLossPerTrade}` : 'Off'}</b>\n\n<i>Each trade is auto-closed if its unrealized loss reaches this amount.\nUse /dzmaxloss for any custom value.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`Off${ocCheck(0, te.maxLossPerTrade)}`, 'dz_tl_0'),
             Markup.button.callback(`$5${ocCheck(5, te.maxLossPerTrade)}`, 'dz_tl_5'),
             Markup.button.callback(`$10${ocCheck(10, te.maxLossPerTrade)}`, 'dz_tl_10')],
            [Markup.button.callback(`$15${ocCheck(15, te.maxLossPerTrade)}`, 'dz_tl_15'),
             Markup.button.callback(`$20${ocCheck(20, te.maxLossPerTrade)}`, 'dz_tl_20'),
             Markup.button.callback(`$30${ocCheck(30, te.maxLossPerTrade)}`, 'dz_tl_30')],
            [Markup.button.callback(`$50${ocCheck(50, te.maxLossPerTrade)}`, 'dz_tl_50'),
             Markup.button.callback(`$75${ocCheck(75, te.maxLossPerTrade)}`, 'dz_tl_75'),
             Markup.button.callback(`$100${ocCheck(100, te.maxLossPerTrade)}`, 'dz_tl_100')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_tradeloss error: ${e.message}`); }
    });
    for (const tl of [0, 5, 10, 15, 20, 30, 50, 75, 100]) {
      this.bot.action(`dz_tl_${tl}`, async (ctx) => {
        try {
          dzte().maxLossPerTrade = tl; dzte().saveConfig();
          await ctx.answerCbQuery(tl > 0 ? `Trade cap: $${tl}` : 'Trade cap disabled');
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_tl error: ${e.message}`); }
      });
    }

    this.bot.command('dzmaxloss', async (ctx) => {
      const input = ctx.message.text.split(' ')[1];
      if (!input) return ctx.replyWithHTML('Usage: <code>/dzmaxloss 25</code>\nRange: $1 — $10,000 per trade. Use <code>/dzmaxloss 0</code> to disable.');
      const loss = parseFloat(input);
      if (input === '0' || input.toLowerCase() === 'off') {
        dzte().maxLossPerTrade = 0; dzte().saveConfig();
        return ctx.replyWithHTML('✅ DZ per-trade loss cap <b>disabled</b>');
      }
      if (!loss || loss < 1 || loss > 10000) return ctx.replyWithHTML('Usage: <code>/dzmaxloss 25</code>\nRange: $1 — $10,000');
      dzte().maxLossPerTrade = loss; dzte().saveConfig();
      ctx.replyWithHTML(`✅ DZ per-trade loss cap set to <b>$${loss}</b>`);
    });

    // dz_ LOSS BUFFER
    this.bot.action('dz_cfg_lossbuf', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        const effCap = te.maxLossPerTrade > 0 ? `$${(te.maxLossPerTrade * te.lossBufferPct / 100).toFixed(1)}` : '—';
        await ctx.editMessageText(
          `🔰 <b>DZ — LOSS BUFFER</b>\n\n` +
          `Current: <b>${te.lossBufferPct}%</b> (closes at ${effCap} of $${te.maxLossPerTrade} cap)\n\n` +
          `<i>Closes trade early to avoid overshooting the loss cap.\n100% = close exactly at cap (may overshoot).\n80% = close at 80% of cap (safer).</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`60%${ocCheck(60, te.lossBufferPct)}`, 'dz_buf_60'),
             Markup.button.callback(`70%${ocCheck(70, te.lossBufferPct)}`, 'dz_buf_70'),
             Markup.button.callback(`80%${ocCheck(80, te.lossBufferPct)}`, 'dz_buf_80')],
            [Markup.button.callback(`90%${ocCheck(90, te.lossBufferPct)}`, 'dz_buf_90'),
             Markup.button.callback(`100%${ocCheck(100, te.lossBufferPct)}`, 'dz_buf_100')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_lossbuf error: ${e.message}`); }
    });
    for (const pct of [60, 70, 80, 90, 100]) {
      this.bot.action(`dz_buf_${pct}`, async (ctx) => {
        try {
          dzte().lossBufferPct = pct; dzte().saveConfig();
          await ctx.answerCbQuery(`Loss buffer: ${pct}%`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_buf error: ${e.message}`); }
      });
    }

    // dz_ BREAKEVEN THRESHOLD
    this.bot.action('dz_cfg_be', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        const pricePct = (te.profitProtectLevPnl / te.defaultLeverage).toFixed(2);
        await ctx.editMessageText(
          `🔄 <b>DZ — BREAKEVEN TRIGGER</b>\n\n` +
          `Current: <b>${te.profitProtectLevPnl}% leveraged ROI</b>\n` +
          `At ${te.defaultLeverage}x leverage = <b>${pricePct}%</b> price move\n\n` +
          `<i>Once a trade reaches this ROI, SL moves to entry (breakeven).\nLower = safer (triggers sooner), higher = gives more room.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3%${ocCheck(3, te.profitProtectLevPnl)}`, 'dz_be_3'),
             Markup.button.callback(`5%${ocCheck(5, te.profitProtectLevPnl)}`, 'dz_be_5'),
             Markup.button.callback(`8%${ocCheck(8, te.profitProtectLevPnl)}`, 'dz_be_8')],
            [Markup.button.callback(`10%${ocCheck(10, te.profitProtectLevPnl)}`, 'dz_be_10'),
             Markup.button.callback(`12%${ocCheck(12, te.profitProtectLevPnl)}`, 'dz_be_12'),
             Markup.button.callback(`15%${ocCheck(15, te.profitProtectLevPnl)}`, 'dz_be_15')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_be error: ${e.message}`); }
    });
    for (const roi of [3, 5, 8, 10, 12, 15]) {
      this.bot.action(`dz_be_${roi}`, async (ctx) => {
        try {
          dzte().profitProtectLevPnl = roi; dzte().saveConfig();
          await ctx.answerCbQuery(`Breakeven at ${roi}% ROI`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_be error: ${e.message}`); }
      });
    }

    // dz_ CIRCUIT BREAKER
    this.bot.action('dz_cfg_cb', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        const cb = await te.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
        let text = '🎯 <b>DZ — CIRCUIT BREAKER</b>\n\n';
        text += `Status: ${cb.active ? `🚨 <b>PAUSED</b> — ${cb.minsLeft}m remaining (${cb.streak} losses)` : cb.enabled ? '✅ Armed' : '🔓 Disabled'}\n`;
        text += `Trigger: <b>${te.cbStreak} consecutive losses</b>\n`;
        text += `Pause: <b>${te.cbPauseMinutes} minutes</b>\n\n`;
        if (cb.active) text += '<i>Trading is paused. Override to resume immediately.</i>';
        else if (!cb.enabled) text += '<i>Circuit breaker is disabled — no pause on losing streaks.</i>';
        else text += '<i>Will auto-pause trading after consecutive losses.</i>';

        const buttons = [];
        if (cb.active) {
          buttons.push([Markup.button.callback('⏭️ Override — Resume Now', 'dz_cb_override')]);
        }
        buttons.push([
          Markup.button.callback(`${te.cbEnabled ? '🔓 Disable' : '✅ Enable'}`, 'dz_cb_toggle'),
        ]);
        buttons.push([
          Markup.button.callback('3 losses', 'dz_cb_streak_3'),
          Markup.button.callback('4 losses', 'dz_cb_streak_4'),
          Markup.button.callback('5 losses', 'dz_cb_streak_5'),
        ]);
        buttons.push([
          Markup.button.callback('30m pause', 'dz_cb_pause_30'),
          Markup.button.callback('60m', 'dz_cb_pause_60'),
          Markup.button.callback('120m', 'dz_cb_pause_120'),
        ]);
        buttons.push([Markup.button.callback('⬅️ Back', 'dz_settings')]);
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
      } catch (e) { logger.error(`dz_cfg_cb error: ${e.message}`); }
    });

    this.bot.action('dz_cb_toggle', async (ctx) => {
      try {
        const te = dzte();
        te.cbEnabled = !te.cbEnabled; te.saveConfig();
        await ctx.answerCbQuery(`Circuit breaker ${te.cbEnabled ? 'enabled' : 'disabled'}`);
        await showDzSettings(ctx);
      } catch (e) { logger.error(`dz_cb_toggle error: ${e.message}`); }
    });

    this.bot.action('dz_cb_override', async (ctx) => {
      try {
        const te = dzte();
        te.cbOverrideUntil = Date.now() + 4 * 60 * 60 * 1000;
        await ctx.answerCbQuery('Circuit breaker overridden — trading resumed');
        await showDzSettings(ctx);
      } catch (e) { logger.error(`dz_cb_override error: ${e.message}`); }
    });

    for (const n of [3, 4, 5]) {
      this.bot.action(`dz_cb_streak_${n}`, async (ctx) => {
        try {
          dzte().cbStreak = n; dzte().saveConfig();
          await ctx.answerCbQuery(`CB triggers after ${n} losses`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_cb_streak error: ${e.message}`); }
      });
    }
    for (const m of [30, 60, 120]) {
      this.bot.action(`dz_cb_pause_${m}`, async (ctx) => {
        try {
          dzte().cbPauseMinutes = m; dzte().saveConfig();
          await ctx.answerCbQuery(`CB pause: ${m} minutes`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_cb_pause error: ${e.message}`); }
      });
    }

    // dz_ EXCHANGES
    this.bot.action('dz_cfg_exchanges', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        const exchanges = ['binance', 'bybit'];
        let desc = `🎯 <b>DZ — EXCHANGES</b>\n\n`;
        desc += `Enable/disable exchanges for demand zone trades.\nDisabled exchanges won't receive new trades.\n\n`;
        for (const ex of exchanges) {
          const disabled = te.disabledExchanges?.has(ex);
          const hasKey = !!(te.exchanges[ex]?.apiKey);
          desc += `${disabled ? '❌' : '✅'} <b>${ex}</b>${hasKey ? '' : ' (no API key)'}\n`;
        }
        await ctx.editMessageText(desc, {
          parse_mode: 'HTML',
          reply_markup: Markup.inlineKeyboard([
            exchanges.map(ex => {
              const disabled = te.disabledExchanges?.has(ex);
              return Markup.button.callback(`${disabled ? '❌' : '✅'} ${ex}`, `dz_ex_${ex}`);
            }),
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup,
        });
      } catch (e) { logger.error(`dz_cfg_exchanges error: ${e.message}`); }
    });
    for (const exId of ['binance', 'bybit']) {
      this.bot.action(`dz_ex_${exId}`, async (ctx) => {
        try {
          const te = dzte();
          if (!te.disabledExchanges) te.disabledExchanges = new Set();
          if (te.disabledExchanges.has(exId)) { te.disabledExchanges.delete(exId); }
          else { te.disabledExchanges.add(exId); }
          te.saveConfig();
          await ctx.answerCbQuery(`${exId}: ${te.disabledExchanges.has(exId) ? 'disabled' : 'enabled'}`);
          await ctx.deleteMessage().catch(() => {});
          await showDzSettings(ctx, true);
        } catch (e) { logger.error(`dz_ex toggle error: ${e.message}`); }
      });
    }

    // dz_ MAX POSITIONS
    this.bot.action('dz_cfg_maxpos', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — MAX CONCURRENT POSITIONS</b>\n\nCurrent: <b>${te.maxConcurrentPositions}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`3${ocCheck(3, te.maxConcurrentPositions)}`, 'dz_pos_3'),
             Markup.button.callback(`5${ocCheck(5, te.maxConcurrentPositions)}`, 'dz_pos_5'),
             Markup.button.callback(`7${ocCheck(7, te.maxConcurrentPositions)}`, 'dz_pos_7')],
            [Markup.button.callback(`10${ocCheck(10, te.maxConcurrentPositions)}`, 'dz_pos_10'),
             Markup.button.callback(`15${ocCheck(15, te.maxConcurrentPositions)}`, 'dz_pos_15')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_maxpos error: ${e.message}`); }
    });
    for (const pos of [3, 5, 7, 10, 15]) {
      this.bot.action(`dz_pos_${pos}`, async (ctx) => {
        try {
          dzte().maxConcurrentPositions = pos; dzte().saveConfig();
          await ctx.answerCbQuery(`Max positions: ${pos}`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_pos error: ${e.message}`); }
      });
    }

    // dz_ MIN SCORE
    this.bot.action('dz_cfg_minscore', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        const cur = te.minOcScore || 30;
        await ctx.editMessageText(
          `🎯 <b>DZ — MIN SCORE</b>\n\n` +
          `Current: <b>${cur}+</b>\n\n` +
          `<i>Lower = more trades (incl. weaker setups).\nHigher = fewer trades, only strongest zones.\n\nToday's SAGA scored 34 — would need ≤34 to catch it.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`25+${ocCheck(25, cur)}`, 'dz_minscore_25'),
             Markup.button.callback(`30+${ocCheck(30, cur)}`, 'dz_minscore_30'),
             Markup.button.callback(`35+${ocCheck(35, cur)}`, 'dz_minscore_35')],
            [Markup.button.callback(`40+${ocCheck(40, cur)}`, 'dz_minscore_40'),
             Markup.button.callback(`45+${ocCheck(45, cur)}`, 'dz_minscore_45'),
             Markup.button.callback(`50+${ocCheck(50, cur)}`, 'dz_minscore_50')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_minscore error: ${e.message}`); }
    });
    for (const score of [25, 30, 35, 40, 45, 50]) {
      this.bot.action(`dz_minscore_${score}`, async (ctx) => {
        try {
          dzte().minOcScore = score; dzte().saveConfig();
          await ctx.answerCbQuery(`Min DZ score: ${score}+`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_minscore error: ${e.message}`); }
      });
    }

    // dz_ TP1 EXIT %
    this.bot.action('dz_cfg_tp1', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — TP1 CLOSE %</b>\n\n` +
          `Current: <b>${(te.tp1ClosePct * 100).toFixed(0)}%</b> of position closed at TP1\n\n` +
          `<i>Higher = bank more profit early (safer).\nLower = keep more for TP2/TP3 (bigger upside).</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`25%${ocCheck(0.25, te.tp1ClosePct)}`, 'dz_tp1_25'),
             Markup.button.callback(`33%${ocCheck(0.33, te.tp1ClosePct)}`, 'dz_tp1_33'),
             Markup.button.callback(`50%${ocCheck(0.50, te.tp1ClosePct)}`, 'dz_tp1_50')],
            [Markup.button.callback(`67%${ocCheck(0.67, te.tp1ClosePct)}`, 'dz_tp1_67'),
             Markup.button.callback(`75%${ocCheck(0.75, te.tp1ClosePct)}`, 'dz_tp1_75'),
             Markup.button.callback(`100%${ocCheck(1.0, te.tp1ClosePct)}`, 'dz_tp1_100')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_tp1 error: ${e.message}`); }
    });
    for (const pct of [25, 33, 50, 67, 75, 100]) {
      this.bot.action(`dz_tp1_${pct}`, async (ctx) => {
        try {
          dzte().tp1ClosePct = pct / 100; dzte().saveConfig();
          await ctx.answerCbQuery(`TP1 closes ${pct}%`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_tp1 error: ${e.message}`); }
      });
    }

    // dz_ TP2 EXIT %
    this.bot.action('dz_cfg_tp2', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = dzte();
        await ctx.editMessageText(
          `🎯 <b>DZ — TP2 CLOSE %</b>\n\n` +
          `Current: <b>${te.tp2ClosePct >= 1 ? 'ALL (100%)' : (te.tp2ClosePct * 100).toFixed(0) + '%'}</b> of remaining closed at TP2\n\n` +
          `<i>100% = close everything at TP2, trade done.\nLower % keeps a runner for TP3.</i>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback(`33%${ocCheck(0.33, te.tp2ClosePct)}`, 'dz_tp2_33'),
             Markup.button.callback(`50%${ocCheck(0.50, te.tp2ClosePct)}`, 'dz_tp2_50'),
             Markup.button.callback(`75%${ocCheck(0.75, te.tp2ClosePct)}`, 'dz_tp2_75')],
            [Markup.button.callback(`ALL (100%)${ocCheck(1.0, te.tp2ClosePct)}`, 'dz_tp2_100')],
            [Markup.button.callback('⬅️ Back', 'dz_settings')],
          ]).reply_markup }
        );
      } catch (e) { logger.error(`dz_cfg_tp2 error: ${e.message}`); }
    });
    for (const pct of [33, 50, 75, 100]) {
      this.bot.action(`dz_tp2_${pct}`, async (ctx) => {
        try {
          dzte().tp2ClosePct = pct / 100; dzte().saveConfig();
          await ctx.answerCbQuery(`TP2 closes ${pct}%`);
          await showDzSettings(ctx);
        } catch (e) { logger.error(`dz_tp2 error: ${e.message}`); }
      });
    }

    // dz_ PERF STATS BUTTON
    this.bot.action('dz_perf_btn', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        await ctx.editMessageText(await this._dzPerfText(30), { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback('⬅️ Back', 'dz_settings')],
        ]).reply_markup });
      } catch (e) { logger.error(`dz_perf_btn error: ${e.message}`); }
    });

    this.bot.command('whale', async (ctx) => {
      const args = ctx.message.text.split(' ').slice(1);
      if (args.length < 3) {
        return ctx.replyWithHTML(
          '🐋 <b>WHALE TRACKER</b>\n\n' +
          '<b>What it does:</b>\n' +
          'Monitors large token transfers on-chain. Detects when tokens move in/out of exchange wallets — the same activity Flams watches before calling coins like BULLA.\n\n' +
          '<b>Usage:</b>\n' +
          '<code>/whale TOKEN CHAIN CONTRACT_ADDRESS</code>\n\n' +
          '<b>Examples:</b>\n' +
          '<code>/whale BULLA ethereum 0x1234...abcd</code>\n' +
          '<code>/whale KOMA bsc 0x5678...efgh</code>\n' +
          '<code>/whale BONK solana So11111...mint</code>\n\n' +
          '<b>Supported Chains (Etherscan V2 — one API key):</b>\n' +
          '• <code>ethereum</code> / <code>eth</code> — ERC-20 tokens ✅ Free\n' +
          '• <code>polygon</code> — Polygon tokens ✅ Free\n' +
          '• <code>arbitrum</code> — Arbitrum tokens ✅ Free\n' +
          '• <code>bsc</code> / <code>bnb</code> — BEP-20 tokens (needs separate BSCSCAN key or paid Etherscan)\n' +
          '• <code>base</code> — Base tokens (needs paid Etherscan plan)\n' +
          '• <code>optimism</code> — Optimism tokens (needs paid Etherscan plan)\n' +
          '• <code>avalanche</code> — Avalanche tokens (needs paid Etherscan plan)\n' +
          '• <code>solana</code> / <code>sol</code> — SPL tokens (requires SOLSCAN_API_KEY)\n\n' +
          '<b>NOT supported:</b> Robinhood chain, Sui, Aptos, TON\n\n' +
          '<b>How to read results:</b>\n' +
          '📤 <b>WITHDRAWAL</b> = Tokens leaving exchange → Bullish (accumulation)\n' +
          '📥 <b>DEPOSIT</b> = Tokens entering exchange → Bearish (sell pressure)\n' +
          '🔄 <b>TRANSFER</b> = Wallet-to-wallet move\n\n' +
          '<b>Where to find contract addresses:</b>\n' +
          '• CoinGecko → token page → Contract field\n' +
          '• CoinMarketCap → token page → Contracts section\n' +
          '• DEXScreener → pair page → token address\n\n' +
          '<b>API Keys needed (all free):</b>\n' +
          '• Etherscan: etherscan.io/apis (free, no card)\n' +
          '• BSCScan: bscscan.com/apis (free, no card)\n' +
          '• Solscan: pro-api.solscan.io (free tier available)\n\n' +
          '<i>Note: This tracks on-chain activity only. Our bot trades futures perps on Binance/Bybit/MEXC — it does NOT trade spot, DEX, Solana, or other L1/L2 chains directly.</i>'
        );
        return;
      }

      const [symbol, chain, address] = args;
      ctx.reply(`🐋 Checking whale activity for $${symbol.toUpperCase()} on ${chain}...`);

      try {
        let alerts = [];
        const c = chain.toLowerCase();
        const evmChains = ['ethereum', 'eth', 'bsc', 'bnb', 'polygon', 'arbitrum', 'base', 'optimism', 'avalanche', 'robinhood', 'rhood', 'solana', 'sol'];
        if (c === 'solana' || c === 'sol') {
          alerts = await this.onchainTracker.checkEvmWhales(address, symbol.toUpperCase(), c);
        } else if (evmChains.includes(c)) {
          alerts = await this.onchainTracker.checkEvmWhales(address, symbol.toUpperCase(), c);
        } else {
          return ctx.replyWithHTML(
            `❌ Chain <b>${chain}</b> is not supported.\n\n` +
            '<b>Supported EVM:</b> ethereum, bsc, polygon, arbitrum, base, optimism, avalanche, robinhood\n' +
            '<b>Supported non-EVM:</b> solana\n\n' +
            'Use <code>/whale</code> without args for full guide.'
          );
        }

        if (!alerts.length) {
          return ctx.replyWithHTML(
            `🐋 No recent whale transactions found for <b>$${symbol.toUpperCase()}</b> on ${chain}.\n\n` +
            '<i>This could mean:\n' +
            '• The contract address is wrong\n' +
            '• No large transfers in recent blocks\n' +
            '• The API key for this chain is not set</i>'
          );
        }

        for (const alert of alerts.slice(0, 5)) {
          ctx.replyWithHTML(formatWhaleAlert(alert));
        }
      } catch (err) {
        ctx.reply(`Whale check failed: ${err.message}`);
        logger.error(`/whale error: ${err.message}`);
      }
    });


    // Test chart generation — /testchart BTC or /testchart ETH long
    this.bot.command('testchart', async (ctx) => {
      const args = ctx.message.text.split(' ').slice(1);
      const symbol = (args[0] || 'BTC').toUpperCase();
      const direction = (args[1] || 'long').toLowerCase();

      await ctx.replyWithHTML(`📊 Generating test chart for <b>${symbol}</b>...`);

      try {
        const exchange = Object.values(this.tradeExecutor.exchanges)[0];
        if (!exchange) return ctx.replyWithHTML('❌ No exchange available');

        const pair = `${symbol}/USDT:USDT`;
        const ohlcv = await exchange.fetchOHLCV(pair, '1h', undefined, 60);
        if (!ohlcv || ohlcv.length < 10) return ctx.replyWithHTML('❌ Not enough candle data');

        const lastCandle = ohlcv[ohlcv.length - 1];
        const price = lastCandle[4];
        const atr = ohlcv.slice(-14).reduce((sum, c) => sum + (c[2] - c[3]), 0) / 14;
        const isLong = direction === 'long';

        const mockSignal = {
          symbol,
          pair,
          exchange: Object.keys(this.tradeExecutor.exchanges)[0],
          direction,
          score: 82,
          currentPrice: price,
          tp1: isLong ? price + atr * 3 : price - atr * 3,
          tp2: isLong ? price + atr * 6 : price - atr * 6,
          tp3: isLong ? price + atr * 10 : price - atr * 10,
          stopLoss: isLong ? price - atr * 3 : price + atr * 3,
        };

        const chartBuf = generateSignalChart(ohlcv, mockSignal);
        if (!chartBuf) return ctx.replyWithHTML('❌ Chart generation failed — canvas may not be installed');

        const fmtP = (p) => p >= 1000 ? p.toFixed(1) : p >= 1 ? p.toFixed(2) : p >= 0.01 ? p.toFixed(4) : p.toPrecision(4);
        const caption =
          `🎯 <b>TEST CHART — ${symbol}/USDT ${direction.toUpperCase()}</b>

` +
          `Entry: ${fmtP(price)}
` +
          `TP1: ${fmtP(mockSignal.tp1)}
` +
          `TP2: ${fmtP(mockSignal.tp2)}
` +
          `TP3: ${fmtP(mockSignal.tp3)}
` +
          `SL: ${fmtP(mockSignal.stopLoss)}

` +
          `<i>Mock signal — levels based on ATR. This is what real signal charts look like.</i>`;

        await ctx.replyWithPhoto({ source: chartBuf }, { caption, parse_mode: 'HTML' });
      } catch (err) {
        await ctx.replyWithHTML(`❌ Error: ${err.message}`);
      }
    });

    this.bot.command('flows', async (ctx) => {
      const args = ctx.message.text.split(' ').slice(1);

      // No args: run full flow scanner across all perp tokens
      if (args.length === 0) {
        if (!this.flowScanner) {
          return ctx.replyWithHTML('❌ Flow scanner not initialized.');
        }
        ctx.replyWithHTML('🏦 Scanning all perp tokens for exchange flows... this takes 1-2 min.');
        try {
          const results = await this.flowScanner.scan();
          if (!results.length) {
            return ctx.replyWithHTML(
              '🏦 No significant exchange flows detected across perp tokens.\n\n' +
              '<i>This means no major exchange withdrawals/deposits in recent blocks. ' +
              'The scanner checks the top 30 perp tokens by volume for transfers to/from 35+ known exchange wallets.</i>'
            );
          }
          const msg = this.flowScanner.formatAlerts(results, 8);
          if (msg) await ctx.replyWithHTML(msg);

          // Send setup chart images for top flow tokens
          const charted = results.filter(r => r.flowScore >= 15).slice(0, 3);
          for (const token of charted) {
            try {
              const exchange = this.tradeExecutor?.exchanges?.[token.exchange];
              if (!exchange) continue;
              const ohlcv = await exchange.fetchOHLCV(token.pair, '1h', undefined, 60);
              if (!ohlcv || ohlcv.length < 10) continue;
              const dir = token.flow.outflowCount > token.flow.inflowCount ? 'long' : token.flow.inflowCount > token.flow.outflowCount ? 'short' : 'neutral';
              const chartInfo = {
                symbol: token.symbol, exchange: token.exchange,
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
              };
              const chartBuf = generateSetupChart(ohlcv, chartInfo);
              if (chartBuf) {
                await ctx.replyWithPhoto({ source: chartBuf }, {
                  caption: `📸 <b>${token.symbol}</b> Flow Snapshot — Score: ${token.flowScore}`,
                  parse_mode: 'HTML',
                });
              }
            } catch (e) {
              logger.debug(`/flows chart failed for ${token.symbol}: ${e.message}`);
            }
          }
          return;
        } catch (err) {
          ctx.replyWithHTML(`❌ Flow scan failed: ${err.message}`);
          logger.error(`/flows error: ${err.message}`);
        }
        return;
      }

      // With args: check specific token
      if (args.length === 1) {
        // Just symbol — auto-resolve contract address
        const symbol = args[0].toUpperCase();
        ctx.replyWithHTML(`🏦 Resolving contract and checking flows for <b>$${symbol}</b>...`);
        try {
          const contract = await this.onchainTracker.resolveContractAddress(symbol);
          if (!contract) {
            return ctx.replyWithHTML(
              `❌ Could not find contract address for <b>$${symbol}</b> on CoinGecko.\n\n` +
              'Try with explicit contract address:\n' +
              `<code>/flows ${symbol} 0xcontract... chain</code>`
            );
          }
          const chainKey = this.flowScanner?.mapChain(contract.chain) || contract.chain;
          const flow = await this.onchainTracker.analyzeExchangeFlows(contract.address, symbol, chainKey);
          if (!flow) {
            return ctx.replyWithHTML(
              `🏦 No exchange flow data for <b>$${symbol}</b> on ${contract.chain}.\n\n` +
              `<i>Contract: ${contract.address}\nChain: ${contract.chain}\n` +
              'No recent transfers detected involving known exchange wallets.</i>'
            );
          }
          return ctx.replyWithHTML(this.formatFlowResult(symbol, flow, contract));
        } catch (err) {
          ctx.replyWithHTML(`❌ Flow check failed: ${err.message}`);
          logger.error(`/flows ${symbol} error: ${err.message}`);
        }
        return;
      }

      // With symbol + contract address + optional chain
      const [symbol, address, chain] = args;
      ctx.replyWithHTML(`🏦 Checking exchange flows for <b>$${symbol.toUpperCase()}</b>...`);
      try {
        const chainName = chain || 'ethereum';
        const flow = await this.onchainTracker.analyzeExchangeFlows(address, symbol.toUpperCase(), chainName);
        if (!flow) {
          return ctx.replyWithHTML(
            `🏦 No exchange flow data for <b>$${symbol.toUpperCase()}</b>.\n\n` +
            '<i>No recent transfers involving known exchange wallets. ' +
            'Check the contract address is correct.</i>'
          );
        }
        return ctx.replyWithHTML(this.formatFlowResult(symbol.toUpperCase(), flow, { chain: chainName, address }));
      } catch (err) {
        ctx.replyWithHTML(`❌ Flow check failed: ${err.message}`);
        logger.error(`/flows error: ${err.message}`);
      }
    });
  }

  // ═══════════════════════════════════════════════
  // INTERACTIVE SETTINGS PANEL (inline buttons)
  // ═══════════════════════════════════════════════
  setupSettingsPanel() {
    const te = () => this.tradeExecutor;
    const check = (val, current) => val === current ? ' ✅' : '';

    // ── MAIN SETTINGS PANEL ──
    this.bot.action('cfg_main', async (ctx) => {
      await ctx.answerCbQuery();
      await this.showSettingsMain(ctx);
    });

    this.bot.command('settings', async (ctx) => {
      if (!te()) return ctx.reply('Trade executor not initialized.');
      await this.showSettingsMain(ctx, true);
    });

    this.bot.action('cfg_main_new', async (ctx) => {
      await ctx.answerCbQuery();
      if (!te()) return ctx.reply('Trade executor not initialized.');
      await this.showSettingsMain(ctx, true);
    });

    // ── TRADE MODE ──
    this.bot.action('cfg_mode', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `⚙️ <b>TRADE MODE</b>\n\n` +
        `Current: <b>${t.mode.toUpperCase()}</b> ${t.mode === 'paper' ? '📝' : '💰'}\n\n` +
        `📝 <b>Paper</b> — Simulated trades, no real funds.\nPerfect for testing strategies risk-free.\n\n` +
        `💰 <b>Live</b> — Real orders on exchange.\nRequires API keys. Real profit and loss.`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`📝 Paper${check('paper', t.mode)}`, 'cfg_mode_paper'),
           Markup.button.callback(`💰 Live${check('live', t.mode)}`, 'cfg_mode_live')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    this.bot.action('cfg_mode_paper', async (ctx) => {
      te().mode = 'paper';
      te().enabled = true;
      te().saveConfig();
      await ctx.answerCbQuery('Paper mode activated');
      await this.showSettingsMain(ctx);
    });
    this.bot.action('cfg_mode_live', async (ctx) => {
      const t = te();
      // Show confirmation before enabling live
      ctx.editMessageText(
        `⚠️ <b>SWITCH TO LIVE TRADING?</b>\n\n` +
        `This will use <b>real funds</b> on your exchange accounts.\n\n` +
        `Every signal that passes your filters will place real orders.\n` +
        `Make sure your risk settings are correct before enabling.\n\n` +
        `Current settings:\n` +
        `💵 Size: $${t.maxPositionSize}/trade\n` +
        `⚡ Leverage: ${t.defaultLeverage}x\n` +
        `🔒 Max loss/trade: ${t.maxLossPerTrade > 0 ? `$${t.maxLossPerTrade}` : 'No cap ⚠️'}\n` +
        `🛡️ Daily loss limit: $${t.maxDailyLoss}`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback('✅ Yes, go LIVE', 'cfg_mode_live_confirm')],
          [Markup.button.callback('❌ Cancel', 'cfg_main')],
        ]).reply_markup }
      );
    });
    this.bot.action('cfg_mode_live_confirm', async (ctx) => {
      te().mode = 'live';
      te().enabled = true;
      te().saveConfig();
      await ctx.answerCbQuery('🔴 LIVE TRADING ACTIVATED');
      await this.showSettingsMain(ctx);
    });

    // ── ENABLE / DISABLE ──
    this.bot.action('cfg_toggle', async (ctx) => {
      const t = te();
      t.enabled = !t.enabled;
      t.saveConfig();
      await ctx.answerCbQuery(t.enabled ? 'Trading ENABLED' : 'Trading DISABLED');
      await this.showSettingsMain(ctx);
    });

    this.bot.action('cfg_riskfit', async (ctx) => {
      const t = te();
      t.riskFitSizing = !t.riskFitSizing; t.saveConfig();
      await ctx.answerCbQuery(`Risk-fit sizing ${t.riskFitSizing ? 'ON' : 'OFF'}`);
      await this.showSettingsMain(ctx);
    });

    // ── POSITION SIZE ──
    this.bot.action('cfg_size', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `💵 <b>POSITION SIZE</b>\n\n` +
        `Current: <b>$${t.maxPositionSize}</b> per trade\n` +
        `${t.riskPct > 0 ? `⚠️ Risk-based sizing is active (${t.riskPct}%) — this acts as the max cap.\n` : ''}\n` +
        `How much USDT to allocate per trade.\nWith DCA, this is split into 3 entries (1/3 each).\n\n` +
        `<i>Custom: type /setsize 12 for any amount</i>`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`$5${check(5, t.maxPositionSize)}`, 'cfg_size_5'),
           Markup.button.callback(`$10${check(10, t.maxPositionSize)}`, 'cfg_size_10'),
           Markup.button.callback(`$15${check(15, t.maxPositionSize)}`, 'cfg_size_15')],
          [Markup.button.callback(`$20${check(20, t.maxPositionSize)}`, 'cfg_size_20'),
           Markup.button.callback(`$25${check(25, t.maxPositionSize)}`, 'cfg_size_25'),
           Markup.button.callback(`$50${check(50, t.maxPositionSize)}`, 'cfg_size_50')],
          [Markup.button.callback(`$100${check(100, t.maxPositionSize)}`, 'cfg_size_100'),
           Markup.button.callback(`$250${check(250, t.maxPositionSize)}`, 'cfg_size_250'),
           Markup.button.callback(`$500${check(500, t.maxPositionSize)}`, 'cfg_size_500')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const size of [5, 10, 15, 20, 25, 50, 100, 250, 500]) {
      this.bot.action(`cfg_size_${size}`, async (ctx) => {
        te().maxPositionSize = size;
        te().saveConfig();
        await ctx.answerCbQuery(`Position size: $${size}`);
        ctx.editMessageText(
          `✅ Position size set to <b>$${size}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('💵 Change Size', 'cfg_size'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }

    // ── RISK % SIZING ──
    this.bot.action('cfg_risk', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `📊 <b>RISK-BASED SIZING</b>\n\n` +
        `Current: <b>${t.riskPct > 0 ? `${t.riskPct}% of balance` : 'OFF (fixed size)'}</b>\n\n` +
        `Instead of a fixed dollar amount, risk a % of your balance per trade.\n` +
        `Example: 2% of $1000 = $20 per trade.\n\n` +
        `🟢 <b>1%</b> — Conservative. Survives 50+ losing trades.\n` +
        `🟡 <b>2%</b> — Standard. Good balance of growth vs protection.\n` +
        `🟠 <b>3%</b> — Moderate. Faster growth, faster drawdown.\n` +
        `🔴 <b>5%</b> — Aggressive. High risk, high reward.`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`OFF (fixed $)${check(0, t.riskPct)}`, 'cfg_risk_0'),
           Markup.button.callback(`1%${check(1, t.riskPct)}`, 'cfg_risk_1')],
          [Markup.button.callback(`2%${check(2, t.riskPct)}`, 'cfg_risk_2'),
           Markup.button.callback(`3%${check(3, t.riskPct)}`, 'cfg_risk_3')],
          [Markup.button.callback(`5%${check(5, t.riskPct)}`, 'cfg_risk_5'),
           Markup.button.callback(`10%${check(10, t.riskPct)}`, 'cfg_risk_10')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const pct of [0, 1, 2, 3, 5, 10]) {
      this.bot.action(`cfg_risk_${pct}`, async (ctx) => {
        te().riskPct = pct;
        te().saveConfig();
        const label = pct === 0 ? 'OFF — using fixed size' : `${pct}% of balance`;
        await ctx.answerCbQuery(`Risk sizing: ${label}`);
        ctx.editMessageText(
          `✅ Risk-based sizing: <b>${label}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('📊 Change Risk %', 'cfg_risk'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }

    // ── LEVERAGE ──
    this.bot.action('cfg_lev', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `⚡ <b>LEVERAGE</b>\n\n` +
        `Current: <b>${t.defaultLeverage}x</b>${t.dynamicLeverage ? ' (dynamic)' : ' (fixed)'}\n\n` +
        `Multiplies your position size and both gains and losses.\n\n` +
        `🟢 <b>2-3x</b> — Safe. Small moves, small risk.\n` +
        `🟡 <b>5x</b> — Standard. Balanced risk/reward.\n` +
        `🟠 <b>10x</b> — Aggressive. 10% move = 100% gain or loss.\n` +
        `🔴 <b>20x</b> — Very risky. Liquidation is close.\n\n` +
        `<b>Dynamic leverage</b> adjusts automatically:\n` +
        `Conf ⭐⭐⭐⭐⭐ = 2x base | ⭐⭐⭐⭐ = 1x | ⭐⭐⭐ = 0.6x`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`2x${check(2, t.defaultLeverage)}`, 'cfg_lev_2'),
           Markup.button.callback(`3x${check(3, t.defaultLeverage)}`, 'cfg_lev_3'),
           Markup.button.callback(`5x${check(5, t.defaultLeverage)}`, 'cfg_lev_5')],
          [Markup.button.callback(`10x${check(10, t.defaultLeverage)}`, 'cfg_lev_10'),
           Markup.button.callback(`15x${check(15, t.defaultLeverage)}`, 'cfg_lev_15'),
           Markup.button.callback(`20x${check(20, t.defaultLeverage)}`, 'cfg_lev_20')],
          [Markup.button.callback(`Dynamic: ${t.dynamicLeverage ? '✅ ON' : '❌ OFF'}`, 'cfg_dynlev_toggle')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const lev of [2, 3, 5, 10, 15, 20]) {
      this.bot.action(`cfg_lev_${lev}`, async (ctx) => {
        te().defaultLeverage = lev;
        te().saveConfig();
        await ctx.answerCbQuery(`Leverage: ${lev}x`);
        ctx.editMessageText(
          `✅ Default leverage set to <b>${lev}x</b>${te().dynamicLeverage ? '\nDynamic mode ON — actual leverage scales with confidence.' : ''}`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('⚡ Change Leverage', 'cfg_lev'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }
    this.bot.action('cfg_dynlev_toggle', async (ctx) => {
      const t = te();
      t.dynamicLeverage = !t.dynamicLeverage;
      t.saveConfig();
      await ctx.answerCbQuery(`Dynamic leverage: ${t.dynamicLeverage ? 'ON' : 'OFF'}`);
      // Re-render leverage panel
      ctx.editMessageText(
        `⚡ <b>LEVERAGE</b>\n\nDynamic leverage: <b>${t.dynamicLeverage ? '✅ ON' : '❌ OFF'}</b>\nBase: <b>${t.defaultLeverage}x</b>`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`2x${check(2, t.defaultLeverage)}`, 'cfg_lev_2'),
           Markup.button.callback(`3x${check(3, t.defaultLeverage)}`, 'cfg_lev_3'),
           Markup.button.callback(`5x${check(5, t.defaultLeverage)}`, 'cfg_lev_5')],
          [Markup.button.callback(`10x${check(10, t.defaultLeverage)}`, 'cfg_lev_10'),
           Markup.button.callback(`15x${check(15, t.defaultLeverage)}`, 'cfg_lev_15'),
           Markup.button.callback(`20x${check(20, t.defaultLeverage)}`, 'cfg_lev_20')],
          [Markup.button.callback(`Dynamic: ${t.dynamicLeverage ? '✅ ON' : '❌ OFF'}`, 'cfg_dynlev_toggle')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });

    // ── DAILY LOSS LIMIT ──
    this.bot.action('cfg_dailyloss', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `🛡️ <b>DAILY LOSS LIMIT</b>\n\n` +
        `Current: <b>$${t.maxDailyLoss}</b>\n` +
        `Today's P&L: $${t.dailyPnL.toFixed(2)}\n\n` +
        `When total daily losses reach this limit, the bot stops opening new trades until midnight UTC.\n` +
        `Existing positions remain open with their own SL.`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`$50${check(50, t.maxDailyLoss)}`, 'cfg_dloss_50'),
           Markup.button.callback(`$100${check(100, t.maxDailyLoss)}`, 'cfg_dloss_100'),
           Markup.button.callback(`$200${check(200, t.maxDailyLoss)}`, 'cfg_dloss_200')],
          [Markup.button.callback(`$500${check(500, t.maxDailyLoss)}`, 'cfg_dloss_500'),
           Markup.button.callback(`$1000${check(1000, t.maxDailyLoss)}`, 'cfg_dloss_1000'),
           Markup.button.callback(`$2500${check(2500, t.maxDailyLoss)}`, 'cfg_dloss_2500')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const loss of [50, 100, 200, 500, 1000, 2500]) {
      this.bot.action(`cfg_dloss_${loss}`, async (ctx) => {
        te().maxDailyLoss = loss;
        te().saveConfig();
        await ctx.answerCbQuery(`Daily loss limit: $${loss}`);
        ctx.editMessageText(
          `✅ Daily loss limit set to <b>$${loss}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('🛡️ Change Limit', 'cfg_dailyloss'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }

    // ── PER-TRADE LOSS CAP ──
    this.bot.action('cfg_tradeloss', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `🔒 <b>PER-TRADE LOSS CAP</b>\n\n` +
        `Current: <b>${t.maxLossPerTrade > 0 ? `$${t.maxLossPerTrade}` : 'OFF'}</b>\n\n` +
        `Caps the maximum USDT you can lose on a single trade.\n` +
        `When risk-based sizing is active, this overrides if the calculated size would exceed the cap.\n\n` +
        `<i>This limits position size, not the stop loss distance.</i>`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`OFF${check(0, t.maxLossPerTrade)}`, 'cfg_tloss_0'),
           Markup.button.callback(`$10${check(10, t.maxLossPerTrade)}`, 'cfg_tloss_10'),
           Markup.button.callback(`$25${check(25, t.maxLossPerTrade)}`, 'cfg_tloss_25')],
          [Markup.button.callback(`$50${check(50, t.maxLossPerTrade)}`, 'cfg_tloss_50'),
           Markup.button.callback(`$100${check(100, t.maxLossPerTrade)}`, 'cfg_tloss_100'),
           Markup.button.callback(`$250${check(250, t.maxLossPerTrade)}`, 'cfg_tloss_250')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const loss of [0, 10, 25, 50, 100, 250]) {
      this.bot.action(`cfg_tloss_${loss}`, async (ctx) => {
        te().maxLossPerTrade = loss;
        te().saveConfig();
        const label = loss === 0 ? 'OFF' : `$${loss}`;
        await ctx.answerCbQuery(`Per-trade loss cap: ${label}`);
        ctx.editMessageText(
          `✅ Per-trade loss cap: <b>${label}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('🔒 Change Cap', 'cfg_tradeloss'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }

    // ── MAX POSITIONS ──
    this.bot.action('cfg_maxpos', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `📊 <b>MAX CONCURRENT POSITIONS</b>\n\n` +
        `Current: <b>${t.maxConcurrentPositions}</b>\n\n` +
        `How many trades can be open at the same time.\n` +
        `Lower = more focused, less capital spread.\n` +
        `Higher = more opportunities, but more exposure.\n\n` +
        `🟢 <b>1-2</b> — Very focused. Best for small accounts.\n` +
        `🟡 <b>3-5</b> — Balanced. Standard for most strategies.\n` +
        `🟠 <b>8-10</b> — Wide net. Needs larger capital.`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`1${check(1, t.maxConcurrentPositions)}`, 'cfg_mpos_1'),
           Markup.button.callback(`2${check(2, t.maxConcurrentPositions)}`, 'cfg_mpos_2'),
           Markup.button.callback(`3${check(3, t.maxConcurrentPositions)}`, 'cfg_mpos_3')],
          [Markup.button.callback(`4${check(4, t.maxConcurrentPositions)}`, 'cfg_mpos_4'),
           Markup.button.callback(`5${check(5, t.maxConcurrentPositions)}`, 'cfg_mpos_5'),
           Markup.button.callback(`6${check(6, t.maxConcurrentPositions)}`, 'cfg_mpos_6')],
          [Markup.button.callback(`7${check(7, t.maxConcurrentPositions)}`, 'cfg_mpos_7'),
           Markup.button.callback(`8${check(8, t.maxConcurrentPositions)}`, 'cfg_mpos_8'),
           Markup.button.callback(`10${check(10, t.maxConcurrentPositions)}`, 'cfg_mpos_10')],
          [Markup.button.callback(`15${check(15, t.maxConcurrentPositions)}`, 'cfg_mpos_15'),
           Markup.button.callback(`20${check(20, t.maxConcurrentPositions)}`, 'cfg_mpos_20')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const pos of [1, 2, 3, 4, 5, 6, 7, 8, 10, 15, 20]) {
      this.bot.action(`cfg_mpos_${pos}`, async (ctx) => {
        te().maxConcurrentPositions = pos;
        te().saveConfig();
        await ctx.answerCbQuery(`Max positions: ${pos}`);
        ctx.editMessageText(
          `✅ Max concurrent positions: <b>${pos}</b>`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('📊 Change', 'cfg_maxpos'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }

    // ── MIN CONFIDENCE ──
    this.bot.action('cfg_conf', async (ctx) => {
      await ctx.answerCbQuery();
      const t = te();
      ctx.editMessageText(
        `⭐ <b>MINIMUM CONFIDENCE</b>\n\n` +
        `Current: <b>${t.minConfidence}/5</b> ${'⭐'.repeat(t.minConfidence)}\n\n` +
        `Signals below this confidence level are ignored.\n` +
        `Confidence is based on how many indicators align.\n\n` +
        `⭐ <b>1</b> — Trade everything. Maximum trades, lowest quality.\n` +
        `⭐⭐ <b>2</b> — Very loose. Catches most opportunities.\n` +
        `⭐⭐⭐ <b>3</b> — Moderate. Decent filter.\n` +
        `⭐⭐⭐⭐ <b>4</b> — Strict. Only strong setups. <i>(Recommended)</i>\n` +
        `⭐⭐⭐⭐⭐ <b>5</b> — Maximum. Only the best of the best.`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback(`⭐ 1${check(1, t.minConfidence)}`, 'cfg_conf_1'),
           Markup.button.callback(`⭐⭐ 2${check(2, t.minConfidence)}`, 'cfg_conf_2')],
          [Markup.button.callback(`⭐⭐⭐ 3${check(3, t.minConfidence)}`, 'cfg_conf_3'),
           Markup.button.callback(`⭐⭐⭐⭐ 4${check(4, t.minConfidence)}`, 'cfg_conf_4')],
          [Markup.button.callback(`⭐⭐⭐⭐⭐ 5${check(5, t.minConfidence)}`, 'cfg_conf_5')],
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const conf of [1, 2, 3, 4, 5]) {
      this.bot.action(`cfg_conf_${conf}`, async (ctx) => {
        te().minConfidence = conf;
        te().saveConfig();
        await ctx.answerCbQuery(`Min confidence: ${conf}/5`);
        ctx.editMessageText(
          `✅ Minimum confidence: <b>${conf}/5</b> ${'⭐'.repeat(conf)}`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('⭐ Change', 'cfg_conf'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }

    // ── SIGNAL FILTER ──
    this.bot.action('cfg_filter', async (ctx) => {
      await ctx.answerCbQuery();
      await this.showFilterPanel(ctx);
    });
    const signalTypes = ['BREAKOUT', 'VOLUME_SPIKE', 'LISTING', 'FUNDING_SHORT', 'ZONE_ENTRY'];
    for (const type of signalTypes) {
      this.bot.action(`cfg_filt_${type}`, async (ctx) => {
        const t = te();
        if (t.signalFilter.has(type)) {
          t.signalFilter.delete(type);
        } else {
          t.signalFilter.add(type);
        }
        t.saveConfig();
        await ctx.answerCbQuery(`${type}: ${t.signalFilter.has(type) ? 'ON' : 'OFF'}`);
        await this.showFilterPanel(ctx);
      });
    }
    this.bot.action('cfg_filt_all', async (ctx) => {
      te().signalFilter.clear();
      te().saveConfig();
      await ctx.answerCbQuery('All signal types enabled');
      await this.showFilterPanel(ctx);
    });

    // ── EXCLUDED SYMBOLS ──
    this.bot.action('cfg_exclude', async (ctx) => {
      await ctx.answerCbQuery();
      await this.showExcludePanel(ctx);
    });
    const excludeTokens = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX'];
    for (const token of excludeTokens) {
      this.bot.action(`cfg_excl_${token}`, async (ctx) => {
        const t = te();
        if (!t.excludedSymbols) t.excludedSymbols = new Set();
        if (t.excludedSymbols.has(token)) {
          t.excludedSymbols.delete(token);
        } else {
          t.excludedSymbols.add(token);
        }
        t.saveConfig();
        await ctx.answerCbQuery(`${token}: ${t.excludedSymbols.has(token) ? 'excluded' : 'allowed'}`);
        await this.showExcludePanel(ctx);
      });
    }
    this.bot.action('cfg_excl_clear', async (ctx) => {
      const t = te();
      if (!t.excludedSymbols || t.excludedSymbols.size === 0) {
        t.excludedSymbols = new Set(excludeTokens);
      } else {
        t.excludedSymbols = new Set();
      }
      t.saveConfig();
      await ctx.answerCbQuery(t.excludedSymbols.size ? 'All excluded' : 'All cleared');
      await this.showExcludePanel(ctx);
    });

    // ── EXCHANGES TOGGLE ──
    this.bot.action('cfg_exchanges', async (ctx) => {
      await ctx.answerCbQuery();
      await this.showExchangesPanel(ctx);
    });
    const exchangeIds = ['binance', 'bybit'];
    for (const exId of exchangeIds) {
      this.bot.action(`cfg_ex_${exId}`, async (ctx) => {
        const t = te();
        if (!t.disabledExchanges) t.disabledExchanges = new Set();
        if (t.disabledExchanges.has(exId)) {
          t.disabledExchanges.delete(exId);
        } else {
          t.disabledExchanges.add(exId);
        }
        t.saveConfig();
        await ctx.answerCbQuery(`${exId}: ${t.disabledExchanges.has(exId) ? 'disabled' : 'enabled'}`);
        await this.showExchangesPanel(ctx);
      });
    }

    // ── TRADING HOURS (shared helper for all modes) ──
    const presets = {
      '24/7': [],
      'US Session': [[13, 21]],
      'EU Session': [[7, 16]],
      'Asia Session': [[0, 8]],
      'EU + US': [[7, 21]],
      'Best Hours': [[8, 14], [20, 23]],
    };

    const showHoursPanel = async (ctx, executor, prefix, backAction) => {
      const te = executor;
      const h = new Date().getUTCHours();
      const active = te.tradingHours?.length
        ? te.tradingHours.some(([s, e]) => s <= e ? (h >= s && h < e) : (h >= s || h < e))
        : true;
      let text = `🕐 <b>TRADING HOURS</b>\n\n`;
      text += `Current: <b>${te.tradingHours?.length ? te.tradingHours.map(([s,e]) => `${String(s).padStart(2,'0')}:00-${String(e).padStart(2,'0')}:00`).join(', ') : '24/7 (no restriction)'}</b> UTC\n`;
      text += `Now: <b>${String(h).padStart(2,'0')}:00 UTC</b> — ${active ? '✅ Trading active' : '❌ Outside hours'}\n\n`;
      text += `<b>Presets:</b>\n`;
      text += `• 24/7 — No restriction\n`;
      text += `• US — 13:00-21:00 UTC (NY open → close)\n`;
      text += `• EU — 07:00-16:00 UTC (London open → close)\n`;
      text += `• Asia — 00:00-08:00 UTC (Tokyo/HK)\n`;
      text += `• EU+US — 07:00-21:00 UTC (full western session)\n`;
      text += `• Best — 08:00-14:00 + 20:00-23:00 UTC\n\n`;
      text += `<i>Custom: /sethours ${prefix === 'cfg' ? '' : prefix.replace('_cfg','') + ' '}8-14,20-23</i>`;

      const buttons = [
        [Markup.button.callback('24/7', `${prefix}_hours_247`),
         Markup.button.callback('US 13-21', `${prefix}_hours_us`),
         Markup.button.callback('EU 7-16', `${prefix}_hours_eu`)],
        [Markup.button.callback('Asia 0-8', `${prefix}_hours_asia`),
         Markup.button.callback('EU+US 7-21', `${prefix}_hours_euus`),
         Markup.button.callback('Best', `${prefix}_hours_best`)],
        [Markup.button.callback('⬅️ Back', backAction)],
      ];
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
    };

    const registerHoursHandlers = (prefix, getExecutor, refreshFn) => {
      this.bot.action(`${prefix}_hours`, async (ctx) => {
        try {
          await ctx.answerCbQuery();
          await showHoursPanel(ctx, getExecutor(), prefix, prefix === 'cfg' ? 'cfg_main' : prefix.replace('_cfg', '_settings'));
        } catch (e) { logger.error(`${prefix}_hours error: ${e.message}`); }
      });
      const presetMap = { '247': '24/7', us: 'US Session', eu: 'EU Session', asia: 'Asia Session', euus: 'EU + US', best: 'Best Hours' };
      for (const [key, name] of Object.entries(presetMap)) {
        this.bot.action(`${prefix}_hours_${key}`, async (ctx) => {
          try {
            const te = getExecutor();
            te.tradingHours = presets[name];
            te.saveConfig();
            await ctx.answerCbQuery(`Hours: ${name}`);
            await refreshFn(ctx);
          } catch (e) { logger.error(`${prefix}_hours_${key} error: ${e.message}`); }
        });
      }
    };

    // Register for all modes
    registerHoursHandlers('cfg', () => te(), (ctx) => this.showSettingsMain(ctx));
    registerHoursHandlers('oc_cfg', () => this.onchainTradeExecutor, (ctx) => this._showOcSettings(ctx));
    registerHoursHandlers('sw_cfg', () => this.swingTradeExecutor, (ctx) => this._showSwSettings(ctx));
    registerHoursHandlers('dz_cfg', () => this.dzTradeExecutor, (ctx) => this._showDzSettings(ctx));

    // /sethours command: /sethours [mode] 8-14,20-23
    this.bot.command('sethours', async (ctx) => {
      if (!this.isAdmin(ctx)) return;
      const args = (ctx.message.text || '').split(/\s+/).slice(1);
      if (args.length === 0) {
        return ctx.replyWithHTML('Usage: <code>/sethours [mode] hours</code>\nMode: main, onchain, swing, dz (default: main)\nHours: <code>8-14,20-23</code> or <code>off</code> for 24/7\nExamples:\n<code>/sethours 8-14,20-23</code>\n<code>/sethours dz 13-21</code>\n<code>/sethours swing off</code>');
      }
      const modeMap = {
        main: () => this.tradeExecutor,
        onchain: () => this.onchainTradeExecutor,
        oc: () => this.onchainTradeExecutor,
        swing: () => this.swingTradeExecutor,
        sw: () => this.swingTradeExecutor,
        dz: () => this.dzTradeExecutor,
      };
      let modeName = 'main', hoursStr;
      if (modeMap[args[0]?.toLowerCase()]) {
        modeName = args[0].toLowerCase();
        hoursStr = args[1];
      } else {
        hoursStr = args[0];
      }
      const executor = (modeMap[modeName] || (() => this.tradeExecutor))();
      if (!executor) return ctx.reply('Executor not available');
      if (hoursStr === 'off' || hoursStr === '24/7') {
        executor.tradingHours = [];
      } else {
        const parsed = hoursStr.split(',').map(r => {
          const [s, e] = r.split('-').map(Number);
          return (!isNaN(s) && !isNaN(e) && s >= 0 && s <= 23 && e >= 0 && e <= 23) ? [s, e] : null;
        }).filter(Boolean);
        if (parsed.length === 0) return ctx.reply('Invalid format. Use: 8-14,20-23');
        executor.tradingHours = parsed;
      }
      executor.saveConfig();
      const display = executor.tradingHours.length
        ? executor.tradingHours.map(([s,e]) => `${String(s).padStart(2,'0')}:00-${String(e).padStart(2,'0')}:00`).join(', ')
        : '24/7 (no restriction)';
      ctx.replyWithHTML(`Trading hours for <b>${modeName}</b> set to: <b>${display}</b> UTC`);
    });

    // ── BALANCE ──
    this.bot.action('cfg_balance', async (ctx) => {
      await ctx.answerCbQuery('Fetching balances...');
      const t = te();
      const balances = await t.getAllBalances();

      let balText = '';
      let totalBal = 0;
      for (const [id, b] of Object.entries(balances)) {
        const icon = b.error ? '❌' : '✅';
        balText += `${icon} <b>${id}</b>: $${b.total.toFixed(2)} total${b.free > 0 && b.free !== b.total ? ` ($${b.free.toFixed(2)} free)` : ''}${b.used > 0 ? ` ($${b.used.toFixed(2)} in use)` : ''}\n`;
        totalBal += b.total;
      }
      if (!Object.keys(balances).length) balText = '<i>No exchange API keys configured</i>\n';

      const paperBal = t.paperBalance;
      ctx.editMessageText(
        `💰 <b>ACCOUNT BALANCES</b>\n\n` +
        `<b>═══ Exchange Accounts ═══</b>\n${balText}\n` +
        `<b>═══ Paper Account ═══</b>\n` +
        `📝 Paper Balance: <b>$${paperBal.toFixed(2)}</b>\n\n` +
        `Active mode: <b>${t.mode.toUpperCase()}</b> ${t.mode === 'paper' ? `(using $${paperBal.toFixed(2)})` : `(using $${totalBal.toFixed(2)} across exchanges)`}\n` +
        `${t.riskPct > 0 ? `Risk sizing: ${t.riskPct}% = $${((t.mode === 'paper' ? paperBal : totalBal) * t.riskPct / 100).toFixed(2)}/trade` : `Fixed sizing: $${t.maxPositionSize}/trade`}\n\n` +
        `<i>⚠️ Binance futures min order: $5 notional\nBybit futures min order: $5 notional\nIf trade size too small for DCA, bot enters full position at once.\nLeverage auto-adjusts if token max is lower than your setting.</i>`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback('🔄 Refresh Balances', 'cfg_balance')],
          ...(t.mode === 'paper' ? [
            [Markup.button.callback(`$500${check(500, Math.round(t.paperBalance))}`, 'cfg_bal_500'),
             Markup.button.callback(`$1000${check(1000, Math.round(t.paperBalance))}`, 'cfg_bal_1000'),
             Markup.button.callback(`$2500${check(2500, Math.round(t.paperBalance))}`, 'cfg_bal_2500')],
            [Markup.button.callback(`$5000${check(5000, Math.round(t.paperBalance))}`, 'cfg_bal_5000'),
             Markup.button.callback(`$10000${check(10000, Math.round(t.paperBalance))}`, 'cfg_bal_10000'),
             Markup.button.callback(`$25000${check(25000, Math.round(t.paperBalance))}`, 'cfg_bal_25000')],
          ] : []),
          [Markup.button.callback('⬅️ Back', 'cfg_main')],
        ]).reply_markup }
      );
    });
    for (const bal of [500, 1000, 2500, 5000, 10000, 25000]) {
      this.bot.action(`cfg_bal_${bal}`, async (ctx) => {
        if (te().mode !== 'paper') return ctx.answerCbQuery('Only available in paper mode');
        te().paperBalance = bal;
        te().saveConfig();
        await ctx.answerCbQuery(`Paper balance: $${bal}`);
        ctx.editMessageText(
          `✅ Paper balance set to <b>$${bal}</b>${te().riskPct > 0 ? `\nTrade size: $${(bal * te().riskPct / 100).toFixed(2)} (${te().riskPct}%)` : ''}`,
          { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('💰 Change Balance', 'cfg_balance'), Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup }
        );
      });
    }

    // ── ACTIVE TRADES ──
    this.bot.action('cfg_trades', async (ctx) => {
      await ctx.answerCbQuery('Loading trades...');
      try {
        const trades = await db.getOpenTrades();
        if (!trades.length) {
          return ctx.editMessageText(
            `📋 <b>ACTIVE TRADES</b>\n\n<i>No open positions.</i>`,
            { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('🔄 Refresh', 'cfg_trades')],
              [Markup.button.callback('⬅️ Settings', 'cfg_main')],
            ]).reply_markup }
          );
        }

        const te = this.tradeExecutor;
        let msg = `📋 <b>ACTIVE TRADES</b> (${trades.length})\n\n`;
        let totalPnl = 0;

        for (const t of trades) {
          let currentPrice = null;
          try {
            const pairs = [`${t.symbol}/USDT:USDT`, `${t.symbol}/USDT`];
            for (const [, ex] of Object.entries(te.exchanges)) {
              for (const pair of pairs) {
                if (ex.markets?.[pair]) {
                  const ticker = await ex.fetchTicker(pair);
                  currentPrice = ticker.last;
                  break;
                }
              }
              if (currentPrice) break;
            }
          } catch (e) { /* skip */ }

          const isLong = t.direction === 'long';
          const pnlPct = currentPrice
            ? (isLong ? ((currentPrice - t.entry_price) / t.entry_price) * 100
                      : ((t.entry_price - currentPrice) / t.entry_price) * 100)
            : 0;
          const pnlLev = pnlPct * (t.leverage || 1);
          const pnlUsd = (pnlPct / 100) * (t.position_size || 0);
          totalPnl += pnlUsd;

          const icon = pnlPct > 0 ? '🟢' : pnlPct < -5 ? '🔴' : '🟡';
          const dir = isLong ? '⬆️' : '⬇️';
          const dca = t.dca_filled_3 ? '3/3' : t.dca_filled_2 ? '2/3' : '1/3';
          const tpHit = [t.hit_tp1 ? 'TP1✅' : '', t.hit_tp2 ? 'TP2✅' : '', t.hit_tp3 ? 'TP3✅' : ''].filter(Boolean).join(' ') || 'none';
          const _age = Math.round((Date.now() - new Date(t.created_at).getTime()) / 60000);
          const _ageStr = _age < 60 ? `${_age}m` : _age < 1440 ? `${Math.round(_age / 60)}h` : `${Math.round(_age / 1440)}d`;
          const _d = new Date(t.created_at);
          const openTime = `${_d.getUTCDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][_d.getUTCMonth()]} ${String(_d.getUTCHours()).padStart(2,'0')}:${String(_d.getUTCMinutes()).padStart(2,'0')}`;

          const kind = strategyTag(t);
          msg += `${icon}${dir} <b>${t.symbol}</b> (${t.exchange}) · ${_ageStr} · ${openTime}\n`;
          if (kind) msg += `${kind}\n`;
          msg += `Entry: $${t.entry_price.toPrecision(6)} → $${currentPrice ? currentPrice.toPrecision(6) : '?'}\n`;
          msg += `PnL: <b>${pnlLev >= 0 ? '+' : ''}${pnlLev.toFixed(1)}%</b> ($${pnlUsd.toFixed(2)}) | ${t.leverage}x\n`;
          msg += `DCA: ${dca} | TP: ${tpHit} | SL: $${t.stop_loss.toPrecision(6)}\n`;
          msg += `Size: $${(t.position_size || 0).toFixed(2)} | ${t.mode}\n\n`;
        }

        msg += `<b>Total unrealized PnL: ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}</b>`;

        const closeButtons = trades.reduce((rows, t, i) => {
          if (i % 3 === 0) rows.push([]);
          const pnlIcon = totalPnl >= 0 ? '' : '';
          rows[rows.length - 1].push(Markup.button.callback(`❌ ${t.symbol}`, `close_trade_${t.id}`));
          return rows;
        }, []);

        ctx.editMessageText(msg, {
          parse_mode: 'HTML',
          reply_markup: Markup.inlineKeyboard([
            ...closeButtons,
            [Markup.button.callback('🛑 Close All', 'close_all_trades')],
            [Markup.button.callback('🔄 Refresh', 'cfg_trades')],
            [Markup.button.callback('⬅️ Settings', 'cfg_main')],
          ]).reply_markup,
        });
      } catch (e) {
        if (e.message?.includes('message is not modified')) return;
        logger.error(`Active trades panel error: ${e.message}`);
        ctx.editMessageText('❌ Failed to load trades.', {
          reply_markup: Markup.inlineKeyboard([[Markup.button.callback('⬅️ Back', 'cfg_main')]]).reply_markup,
        });
      }
    });

    // ── CLOSE SINGLE TRADE ──
    this.bot.action(/^close_trade_(\d+)$/, async (ctx) => {
      const tradeId = parseInt(ctx.match[1]);
      await ctx.answerCbQuery(`Closing trade #${tradeId}...`);
      try {
        const result = await this.tradeExecutor.closeSingleTrade(tradeId);
        if (!result) {
          return ctx.answerCbQuery('Trade not found or already closed', { show_alert: true });
        }
        const { trade, pnlUsd } = result;
        const pnlSign = pnlUsd >= 0 ? '+' : '';
        await this.sendRaw(
          `✅ <b>MANUAL CLOSE</b> ${trade.symbol}\n\n` +
          `PnL: ${pnlUsd >= 0 ? '🟢' : '🔴'} ${pnlSign}$${pnlUsd.toFixed(2)}\n` +
          `Mode: ${trade.mode}`
        );
        await this.refreshTradesPanel(ctx);
      } catch (e) {
        logger.error(`Manual close error: ${e.message}`);
        ctx.answerCbQuery(`Failed: ${e.message}`, { show_alert: true });
      }
    });

    // ── CLOSE ALL TRADES ──
    this.bot.action('close_all_trades', async (ctx) => {
      await ctx.answerCbQuery('Closing all positions...');
      try {
        const count = await this.tradeExecutor.closeAllPositions();
        await this.sendRaw(`🛑 <b>ALL POSITIONS CLOSED</b>\n\n${count} trade(s) closed manually.`);
        await this.refreshTradesPanel(ctx);
      } catch (e) {
        logger.error(`Close all error: ${e.message}`);
        ctx.answerCbQuery(`Failed: ${e.message}`, { show_alert: true });
      }
    });

    // ── MAIN CIRCUIT BREAKER CONTROLS ──
    this.bot.action('cfg_cb', async (ctx) => {
      try {
        await ctx.answerCbQuery();
        const te = this.tradeExecutor;
        const cb = await te.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
        let text = '🛡️ <b>CIRCUIT BREAKER — Main</b>\n\n';
        text += `Status: ${cb.active ? `🚨 <b>PAUSED</b> — ${cb.minsLeft}m remaining (${cb.streak} losses)` : cb.enabled ? '✅ Armed' : '🔓 Disabled'}\n`;
        text += `Trigger: <b>${te.cbStreak} consecutive losses</b>\n`;
        text += `Pause: <b>${te.cbPauseMinutes} minutes</b>\n\n`;
        if (cb.active) text += '<i>Trading is paused. Override to resume immediately.</i>';
        else if (!cb.enabled) text += '<i>Circuit breaker is disabled — no pause on losing streaks.</i>';
        else text += '<i>Will auto-pause trading after consecutive losses.</i>';

        const buttons = [];
        if (cb.active) {
          buttons.push([Markup.button.callback('⏭️ Override — Resume Now', 'cfg_cb_override')]);
        }
        buttons.push([
          Markup.button.callback(`${te.cbEnabled ? '🔓 Disable' : '✅ Enable'}`, 'cfg_cb_toggle'),
        ]);
        buttons.push([
          Markup.button.callback('3 losses', 'cfg_cb_streak_3'),
          Markup.button.callback('4 losses', 'cfg_cb_streak_4'),
          Markup.button.callback('5 losses', 'cfg_cb_streak_5'),
        ]);
        buttons.push([
          Markup.button.callback('30m pause', 'cfg_cb_pause_30'),
          Markup.button.callback('60m', 'cfg_cb_pause_60'),
          Markup.button.callback('120m', 'cfg_cb_pause_120'),
        ]);
        buttons.push([Markup.button.callback('⬅️ Back', 'cfg_main')]);
        await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
      } catch (e) { logger.error(`cfg_cb error: ${e.message}`); }
    });

    this.bot.action('cfg_cb_toggle', async (ctx) => {
      try {
        const te = this.tradeExecutor;
        te.cbEnabled = !te.cbEnabled;
        te.saveConfig();
        await ctx.answerCbQuery(`Circuit breaker ${te.cbEnabled ? 'enabled' : 'disabled'}`);
        await this.showSettingsMain(ctx);
      } catch (e) { logger.error(`cfg_cb_toggle error: ${e.message}`); }
    });

    this.bot.action('cfg_cb_override', async (ctx) => {
      try {
        const te = this.tradeExecutor;
        te.cbOverrideUntil = Date.now() + 4 * 60 * 60 * 1000;
        await ctx.answerCbQuery('Circuit breaker overridden — trading resumed');
        await this.showSettingsMain(ctx);
      } catch (e) { logger.error(`cfg_cb_override error: ${e.message}`); }
    });

    for (const n of [3, 4, 5]) {
      this.bot.action(`cfg_cb_streak_${n}`, async (ctx) => {
        try {
          this.tradeExecutor.cbStreak = n; this.tradeExecutor.saveConfig();
          await ctx.answerCbQuery(`CB triggers after ${n} losses`);
          await this.showSettingsMain(ctx);
        } catch (e) { logger.error(`cfg_cb_streak error: ${e.message}`); }
      });
    }
    for (const m of [30, 60, 120]) {
      this.bot.action(`cfg_cb_pause_${m}`, async (ctx) => {
        try {
          this.tradeExecutor.cbPauseMinutes = m; this.tradeExecutor.saveConfig();
          await ctx.answerCbQuery(`CB pause: ${m} minutes`);
          await this.showSettingsMain(ctx);
        } catch (e) { logger.error(`cfg_cb_pause error: ${e.message}`); }
      });
    }
  }

  async refreshTradesPanel(ctx) {
    try {
      ctx.editMessageText(
        `📋 <b>ACTIVE TRADES</b>\n\n<i>Updated. Tap Refresh to reload.</i>`,
        { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([
          [Markup.button.callback('🔄 Refresh', 'cfg_trades')],
          [Markup.button.callback('⬅️ Settings', 'cfg_main')],
        ]).reply_markup }
      );
    } catch (e) { /* ignore */ }
  }

  // Render the main settings panel
  async showSettingsMain(ctx, isNewMessage = false) {
    const t = this.tradeExecutor;
    await t.recalcDailyPnL();
    const [paperPnl, livePnl, paperToday, liveToday] = await Promise.all([
      db.getAllTimePnL(t.pnlResetDate || null, 'paper').catch(() => 0),
      db.getAllTimePnL(t.pnlResetDate || null, 'live').catch(() => 0),
      db.getTodayPnL('paper').catch(() => 0),
      db.getTodayPnL('live').catch(() => 0),
    ]);
    const balance = await t.getBalance();
    const sizeDisplay = t.riskPct > 0
      ? `${t.riskPct}% ($${(balance * t.riskPct / 100).toFixed(2)})`
      : `$${t.maxPositionSize}`;
    const filterDisplay = t.signalFilter.size > 0 ? [...t.signalFilter].join(', ') : 'All';

    // Always fetch live balances
    const liveBalances = await t.getAllBalances();
    let totalFree = 0;
    const parts = [];
    for (const [id, b] of Object.entries(liveBalances)) {
      const display = b.total > 0 ? b.total : b.free;
      if (!b.error) parts.push(`${id}: $${display.toFixed(2)}`);
      totalFree += display;
    }
    const liveBalLine = parts.length ? parts.join(' | ') : 'No API keys';

    let balLine = '';
    if (t.mode === 'paper') {
      balLine = `📝 Paper: <b>$${t.paperBalance.toFixed(2)}</b>\n💰 Live: ${liveBalLine}`;
    } else {
      balLine = `💰 Live: <b>$${totalFree.toFixed(2)}</b> (${liveBalLine})\n📝 Paper: $${t.paperBalance.toFixed(2)}`;
    }

    const text =
      `⚙️ <b>TRADING SETTINGS</b>\n\n` +
      `${t.mode === 'paper' ? '📝' : '💰'} Mode: <b>${t.mode.toUpperCase()}</b> | ${t.enabled ? '✅ ON' : '❌ OFF'}\n` +
      `${balLine}\n` +
      `💵 Size: <b>${sizeDisplay}</b>/trade\n` +
      `⚡ Leverage: <b>${t.defaultLeverage}x</b>${t.dynamicLeverage ? ' (dynamic)' : ''}\n` +
      `🛡️ Daily Loss: <b>$${t.maxDailyLoss}</b> | Per-Trade: <b>${t.maxLossPerTrade > 0 ? `$${t.maxLossPerTrade}` : 'Off'}</b>\n` +
      `📐 Risk-Fit: <b>${t.riskFitSizing ? 'ON' : 'OFF'}</b>${t.riskFitSizing ? ' (shrinks size to cap loss)' : ' (full size)'}\n` +
      `📊 Max Positions: <b>${t.maxConcurrentPositions}</b>\n` +
      `⭐ Min Confidence: <b>${t.minConfidence}/5</b>\n` +
      `🔍 Filter: <b>${filterDisplay}</b>\n` +
      `📈 Today: 📝 <b>${paperToday >= 0 ? '+' : ''}$${paperToday.toFixed(2)}</b> | 💰 <b>${liveToday >= 0 ? '+' : ''}$${liveToday.toFixed(2)}</b>\n` +
      `📊 Total: 📝 <b>${paperPnl >= 0 ? '+' : ''}$${paperPnl.toFixed(2)}</b> | 💰 <b>${livePnl >= 0 ? '+' : ''}$${livePnl.toFixed(2)}</b>\n` +
      `${t.excludedSymbols?.size ? `🚫 Excluded: <b>${[...t.excludedSymbols].join(', ')}</b>\n` : ''}` +
      `\n${this.getRiskAdvisory(t, totalFree)}\n` +
      `Tap any button below to configure:`;

    const openTrades = await db.getOpenTrades().catch(() => []);
    const cbStatus = await t.getCircuitBreakerStatus().catch(() => ({ active: false, enabled: true }));
    const cbBtnLabel = cbStatus.active ? `🚨 CB: PAUSED ${cbStatus.minsLeft}m`
      : !cbStatus.enabled ? '🔓 CB: OFF' : '🛡️ CB: ON';

    const keyboard = Markup.inlineKeyboard([
      [Markup.button.callback(`${t.mode === 'paper' ? '📝' : '🔴'} Mode: ${t.mode.toUpperCase()}`, 'cfg_mode'),
       Markup.button.callback(`${t.enabled ? '✅ Trading ON' : '⛔ Trading OFF'}`, 'cfg_toggle')],
      [Markup.button.callback(`💵 Size: $${t.maxPositionSize}`, 'cfg_size'),
       Markup.button.callback(`📊 Risk: ${t.riskPct > 0 ? `${t.riskPct}%` : 'OFF'}`, 'cfg_risk')],
      [Markup.button.callback(`⚡ Leverage: ${t.defaultLeverage}x`, 'cfg_lev'),
       Markup.button.callback(`💰 Balance`, 'cfg_balance')],
      [Markup.button.callback(`🛡️ Daily Loss: $${t.maxDailyLoss}`, 'cfg_dailyloss'),
       Markup.button.callback(`🔒 Trade Cap: ${t.maxLossPerTrade > 0 ? `$${t.maxLossPerTrade}` : 'Off'}`, 'cfg_tradeloss')],
      [Markup.button.callback(`📊 Positions: ${t.maxConcurrentPositions}`, 'cfg_maxpos'),
       Markup.button.callback(`⭐ Confidence: ${t.minConfidence}/5`, 'cfg_conf')],
      [Markup.button.callback(`🔍 Signal Filter`, 'cfg_filter'),
       Markup.button.callback(`🚫 Excluded (${t.excludedSymbols?.size || 0})`, 'cfg_exclude')],
      [Markup.button.callback(`📐 Risk-Fit: ${t.riskFitSizing ? 'ON' : 'OFF'}`, 'cfg_riskfit'),
       Markup.button.callback(`🏦 Exchanges${t.disabledExchanges?.size ? ` (${t.disabledExchanges.size} off)` : ''}`, 'cfg_exchanges')],
      [Markup.button.callback(`🕐 Hours: ${t.tradingHours?.length ? t.tradingHours.length + ' windows' : '24/7'}`, 'cfg_hours'),
       Markup.button.callback(cbBtnLabel, 'cfg_cb')],
      [Markup.button.callback(`📋 Trades (${openTrades.length})`, 'cfg_trades'),
       Markup.button.callback('🔄 Refresh', 'cfg_main')],
      [Markup.button.callback('⬅️ Panel', 'panel_main'),
       Markup.button.callback('🛑 Kill Switch', 'action_stop')],
    ]);

    if (isNewMessage) {
      await ctx.replyWithHTML(text, keyboard);
    } else {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard.reply_markup });
    }
  }

  getRiskAdvisory(t, balance) {
    const tips = [];
    const size = t.maxPositionSize;
    const lev = t.defaultLeverage;
    const cap = t.maxLossPerTrade;
    // Check if max loss cap is set
    if (!cap || cap <= 0) {
      tips.push('⚠️ No per-trade loss cap — set one to protect against big drops');
    }

    // Check reward:risk ratio — TP1 partial (33%) vs max loss
    if (cap > 0) {
      const typicalTP1Pct = 7;
      const tp1Profit = (typicalTP1Pct / 100) * (size * 0.33);
      const ratio = tp1Profit / cap;
      if (ratio < 0.5) {
        tips.push(`📐 Low R:R — TP1 earns ~$${tp1Profit.toFixed(2)} vs $${cap} risk (${ratio.toFixed(1)}:1). Increase leverage or size`);
      }
      const roomPct = (cap / size) * 100;
      if (roomPct < 1.5) {
        tips.push(`🔒 Loss cap too tight — only ${roomPct.toFixed(1)}% room, most trades will hit it. Increase cap or reduce size`);
      }
    }

    // Check if leverage is too low for the size
    if (lev < 10 && size <= 15) {
      tips.push(`⚡ Low leverage (${lev}x) with small size ($${size}) — wins too small to cover losses. Try 10x`);
    }

    // Check balance vs position size
    if (balance > 0) {
      const marginNeeded = size / lev;
      const maxPositions = t.maxConcurrentPositions;
      const totalMargin = marginNeeded * maxPositions;
      if (totalMargin > balance * 0.9) {
        tips.push(`💰 Tight balance — ${maxPositions} positions need ~$${totalMargin.toFixed(0)} margin, you have $${balance.toFixed(0)}`);
      }
      // Risk per trade vs balance
      if (cap > 0 && cap > balance * 0.1) {
        tips.push(`🎯 Risk per trade ($${cap}) is ${(cap / balance * 100).toFixed(0)}% of balance — keep under 5-10%`);
      }
    }

    // Check daily loss vs balance
    if (balance > 0 && t.maxDailyLoss > balance * 0.3) {
      tips.push(`🛡️ Daily loss limit ($${t.maxDailyLoss}) is ${(t.maxDailyLoss / balance * 100).toFixed(0)}% of balance — consider lowering`);
    }

    if (tips.length === 0) {
      return '✅ <i>Risk settings look good</i>\n';
    }
    return `💡 <b>Risk Notes:</b>\n${tips.map(t => `  ${t}`).join('\n')}\n`;
  }

  // Render the signal filter panel
  async showFilterPanel(ctx) {
    const t = this.tradeExecutor;
    const types = ['BREAKOUT', 'VOLUME_SPIKE', 'LISTING', 'FUNDING_SHORT', 'ZONE_ENTRY'];
    const noFilter = t.signalFilter.size === 0;

    const typeDescriptions = {
      BREAKOUT: '🚀 Technical breakout with indicator confluence',
      VOLUME_SPIKE: '📊 Unusual volume spike (3x+ average)',
      LISTING: '🆕 New exchange listing detected',
      FUNDING_SHORT: '📉 Extreme funding rate reversal',
    };

    let desc = `🔍 <b>SIGNAL TYPE FILTER</b>\n\n`;
    desc += `${noFilter ? '✅ Trading <b>ALL</b> signal types' : `Trading only: <b>${[...t.signalFilter].join(', ')}</b>`}\n\n`;
    desc += `Toggle which signal types trigger auto-trades:\n\n`;
    for (const type of types) {
      const active = noFilter || t.signalFilter.has(type);
      desc += `${active ? '✅' : '❌'} ${typeDescriptions[type]}\n`;
    }
    desc += `\n<i>Tap to toggle each type. "All Types" clears the filter.</i>`;

    ctx.editMessageText(desc, {
      parse_mode: 'HTML',
      reply_markup: Markup.inlineKeyboard([
        [Markup.button.callback(`${noFilter ? '✅' : '☑️'} All Types`, 'cfg_filt_all')],
        ...types.map(type => [
          Markup.button.callback(
            `${(noFilter || t.signalFilter.has(type)) ? '✅' : '❌'} ${type}`,
            `cfg_filt_${type}`
          ),
        ]),
        [Markup.button.callback('⬅️ Back', 'cfg_main')],
      ]).reply_markup,
    });
  }

  async showExcludePanel(ctx) {
    const t = this.tradeExecutor;
    const commonTokens = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX'];
    const noExclusions = !t.excludedSymbols || t.excludedSymbols.size === 0;

    let desc = `🚫 <b>EXCLUDED TOKENS</b>\n\n`;
    desc += noExclusions
      ? `No tokens excluded — bot trades <b>all</b> tokens.\n\n`
      : `Excluded: <b>${[...t.excludedSymbols].join(', ')}</b>\n\n`;
    desc += `Toggle tokens to exclude from auto-trading.\n`;
    desc += `Large caps like BTC/ETH move slower and need different strategies.\n\n`;
    desc += `<i>Tap to toggle. Excluded tokens won't trigger trades.</i>`;

    ctx.editMessageText(desc, {
      parse_mode: 'HTML',
      reply_markup: Markup.inlineKeyboard([
        ...commonTokens.reduce((rows, token, i) => {
          if (i % 4 === 0) rows.push([]);
          const excluded = t.excludedSymbols?.has(token);
          rows[rows.length - 1].push(Markup.button.callback(
            `${excluded ? '🚫' : '✅'} ${token}`, `cfg_excl_${token}`
          ));
          return rows;
        }, []),
        [Markup.button.callback(noExclusions ? '🚫 Exclude All Above' : '✅ Clear All', 'cfg_excl_clear')],
        [Markup.button.callback('⬅️ Back', 'cfg_main')],
      ]).reply_markup,
    });
  }

  async showExchangesPanel(ctx) {
    const t = this.tradeExecutor;
    const exchanges = ['binance', 'bybit'];
    let desc = `🏦 <b>EXCHANGE TOGGLE</b>\n\n`;
    desc += `Enable/disable exchanges for auto-trading.\n`;
    desc += `Disabled exchanges won't receive new trades.\n\n`;
    for (const ex of exchanges) {
      const disabled = t.disabledExchanges?.has(ex);
      const hasKey = !!(this.tradeExecutor.exchanges[ex]?.apiKey);
      desc += `${disabled ? '❌' : '✅'} <b>${ex}</b>${hasKey ? '' : ' (no API key)'}\n`;
    }

    ctx.editMessageText(desc, {
      parse_mode: 'HTML',
      reply_markup: Markup.inlineKeyboard([
        exchanges.map(ex => {
          const disabled = t.disabledExchanges?.has(ex);
          return Markup.button.callback(`${disabled ? '❌' : '✅'} ${ex}`, `cfg_ex_${ex}`);
        }),
        [Markup.button.callback('⬅️ Back', 'cfg_main')],
      ]).reply_markup,
    });
  }

  async sendSignal(signal) {
    // Fan out: channel + every approved user's DM + virtual paper accounts
    try {
      // Generate chart snapshot
      let chartBuf = null;
      try {
        const exchange = this.tradeExecutor.exchanges[signal.exchange];
        if (exchange) {
          const pair = signal.pair || `${signal.symbol}/USDT:USDT`;
          const ohlcv = await exchange.fetchOHLCV(pair, '1h', undefined, 60);
          if (ohlcv && ohlcv.length >= 10) {
            chartBuf = generateSignalChart(ohlcv, signal);
          }
        }
      } catch (e) {
        logger.debug(`Chart generation skipped: ${e.message}`);
      }

      const msgText = formatSignalMessage(signal);
      const sendToChat = async (chatId) => {
        if (chartBuf) {
          try {
            await this.bot.telegram.sendPhoto(chatId, { source: chartBuf }, {
              caption: msgText.length <= 1024 ? msgText : `🎯 ${signal.symbol} ${signal.direction.toUpperCase()} — Score ${signal.score}`,
              parse_mode: 'HTML',
            });
            if (msgText.length > 1024) {
              await this.bot.telegram.sendMessage(chatId, msgText, { parse_mode: 'HTML' });
            }
          } catch (photoErr) {
            logger.debug(`Photo send failed, falling back to text: ${photoErr.message}`);
            await this.bot.telegram.sendMessage(chatId, msgText, { parse_mode: 'HTML' });
          }
        } else {
          await this.bot.telegram.sendMessage(chatId, msgText, { parse_mode: 'HTML' });
        }
      };

      if (this.channelId) {
        await sendToChat(this.channelId);
      }
      logger.info(`Signal sent: ${signal.type} ${signal.symbol}`);

      // Open virtual paper trades for followers
      if (this.userPaperEngine) {
        await this.userPaperEngine.openForFollowers(signal);
      }

      // DM all active users
      const users = await db.getActiveUsers();
      for (const u of users) {
        if (this.isChannelChat(u.telegram_id)) continue;   // already sent to the channel chat above
        try {
          await sendToChat(u.telegram_id);
        } catch (e) {
          if (!String(e.message).includes('blocked')) logger.debug(`DM to ${u.telegram_id}: ${e.message}`);
        }
      }
    } catch (err) {
      logger.error(`Failed to send signal: ${err.message}`);
    }
  }

  async sendListingAlert(listing) {
    if (!this.channelId) return;
    try {
      await this.bot.telegram.sendMessage(this.channelId, formatListingAlert(listing), { parse_mode: 'HTML' });
      logger.info(`Listing alert sent: ${listing.symbol} on ${listing.exchange}`);
    } catch (err) {
      logger.error(`Failed to send listing alert: ${err.message}`);
    }
  }

  formatFlowResult(symbol, flow, contract) {
    const arrow = flow.bias === 'bullish' ? '🟢' : flow.bias === 'bearish' ? '🔴' : '🔄';
    let msg = `🏦 <b>EXCHANGE FLOW — $${symbol}</b>\n\n`;
    msg += `${arrow} <b>Bias: ${flow.bias.toUpperCase()}</b>\n`;
    msg += `📤 Withdrawals (outflow): ${flow.outflowCount}\n`;
    msg += `📥 Deposits (inflow): ${flow.inflowCount}\n`;
    if (flow.exchanges.length) msg += `🏛 Exchanges: ${flow.exchanges.join(', ')}\n`;
    msg += `📊 Total transfers scanned: ${flow.totalTxs}\n`;
    msg += `⛓ Chain: ${contract.chain}\n\n`;

    if (flow.outflowCount > flow.inflowCount && flow.outflowCount >= 3) {
      msg += '🟢 <b>ACCUMULATION DETECTED</b>\n';
      msg += '<i>More tokens leaving exchanges than entering. Smart money is withdrawing to cold storage — reducing sell-side supply. This is the leading indicator before major moves.</i>\n';
    } else if (flow.inflowCount > flow.outflowCount && flow.inflowCount >= 3) {
      msg += '🔴 <b>DISTRIBUTION WARNING</b>\n';
      msg += '<i>More tokens entering exchanges than leaving. Holders may be preparing to sell. Exercise caution on long positions.</i>\n';
    } else {
      msg += '🔄 <b>BALANCED FLOW</b>\n';
      msg += '<i>Roughly equal inflow and outflow — no strong directional signal.</i>\n';
    }

    msg += `\n<i>Contract: ${contract.address.slice(0, 20)}...</i>`;
    return msg;
  }

  async sendWhaleAlert(alert) {
    if (!this.channelId) return;
    try {
      const msg = alert.type === 'arkham_flow'
        ? this.onchainTracker.formatArkhamAlert(alert)
        : formatWhaleAlert(alert);
      if (msg) await this.bot.telegram.sendMessage(this.channelId, msg, { parse_mode: 'HTML' });
    } catch (err) {
      logger.error(`Failed to send whale alert: ${err.message}`);
    }
  }

  // Muted only where the owner reads them (the channel chat); other users' DMs are unaffected
  alertMuted(category) { return !!category && this.alertMutes.has(category); }

  async sendRaw(message, category = null) {
    if (!this.channelId || this.alertMuted(category)) return;
    try {
      if (message.length > 4000) {
        const parts = [];
        let remaining = message;
        while (remaining.length > 0) {
          if (remaining.length <= 4000) { parts.push(remaining); break; }
          let cut = remaining.lastIndexOf('\n', 4000);
          if (cut < 2000) cut = 4000;
          parts.push(remaining.slice(0, cut));
          remaining = remaining.slice(cut);
        }
        for (const part of parts) {
          await this.bot.telegram.sendMessage(this.channelId, part, { parse_mode: 'HTML' });
        }
      } else {
        await this.bot.telegram.sendMessage(this.channelId, message, { parse_mode: 'HTML' });
      }
    } catch (err) {
      logger.error(`Failed to send message: ${err.message}`);
    }
  }

  async sendRawPhoto(photoBuf, caption, category = null) {
    if (!this.channelId || this.alertMuted(category)) return;
    try {
      await this.bot.telegram.sendPhoto(this.channelId, { source: photoBuf }, {
        caption: caption && caption.length <= 1024 ? caption : undefined,
        parse_mode: 'HTML',
      });
    } catch (err) {
      logger.error(`Failed to send photo: ${err.message}`);
    }
  }

  async sendSpotSignal(token, setup) {
    if (!this.spotChannelId) return;
    try {
      const dir = setup.direction || 'long';
      const dirEmoji = dir === 'long' ? '🟢' : '🔴';
      const price = token.price;
      const score = token.score;
      const signals = (token.signals || []).slice(0, 4).map(s => `  • ${s}`).join('\n');
      const tracking = token._alertTracking;
      const isFirst = !tracking || tracking.alertCount <= 1;

      let msg = `${dirEmoji} <b>SPOT SIGNAL — ${token.symbol}</b>\n\n`;
      msg += `💰 Price: <b>$${price}</b>\n`;
      msg += `📊 Score: <b>${score}/100</b>\n`;
      msg += `📈 Direction: <b>${dir.toUpperCase()}</b>\n`;
      if (setup.tp1) msg += `🎯 TP1: $${parseFloat(setup.tp1).toPrecision(6)}\n`;
      if (setup.tp2) msg += `🎯 TP2: $${parseFloat(setup.tp2).toPrecision(6)}\n`;
      if (setup.stopLoss) msg += `🛑 SL: $${parseFloat(setup.stopLoss).toPrecision(6)}\n`;
      msg += `\n📡 <b>Signals:</b>\n${signals}\n`;
      if (token.exchange) msg += `\n📊 ${token.exchange.toUpperCase()}`;
      if (isFirst) msg += `\n\n⚡ <i>First alert after daily reset — historically 73% accurate for longs</i>`;
      msg += `\n\n<i>${new Date().toUTCString()}</i>`;

      await this.bot.telegram.sendMessage(this.spotChannelId, msg, { parse_mode: 'HTML' });
      logger.info(`Spot signal sent to channel: ${token.symbol} ${dir}`);
    } catch (err) {
      logger.error(`Failed to send spot signal: ${err.message}`);
    }
  }

  // check: { verdict, oi1h, topAgeMin, high24, cisdScore, cisdFlags }, levels: channelLevels(price)
  // Returns the channel message id (for the follow-up reply), or null
  async sendPumpSignal(token, setup, check, levels) {
    if (!this.pumpChannelId) return null;
    try {
      const ctx = setup.onchainContext || {};
      const price = token.price;
      const p = (v) => Number(v).toPrecision(6);
      const pumpPct = parseFloat(ctx.priceChange || token.priceChange || 0);
      const oi4h = parseFloat(ctx.oiChange4h || token.oiChange4h || 0);
      const oi1h = check.oi1h != null ? parseFloat(check.oi1h) : null;
      const exhScore = ctx.exhaustionScore || 0;
      const fundingBias = ctx.fundingBias || token.fundingBias || 'unknown';
      const rsi = ctx.rsi5m != null ? Number(ctx.rsi5m).toFixed(0) : 'N/A';
      const cisdFlags = (check.cisdFlags || []).join(' + ') || 'none';
      const topAge = check.topAgeMin != null ? Math.round(check.topAgeMin) : null;
      const belowHigh = check.high24 ? ((check.high24 - price) / check.high24) * 100 : null;
      const R = PUMP_RULES;
      const maxSpot = this.pumpAutoTrader?.config?.maxSpotSharePct ?? DEFAULT_MAX_SPOT_SHARE;
      const spot = spotInfo(check.spot, maxSpot);

      let grade = '⚪ WEAK';
      if (pumpPct >= 40 && oi4h >= 30 && oi4h < 100 && exhScore >= 7 && fundingBias !== 'long') grade = '🟢 PERFECT';
      else if (pumpPct >= 40 && oi4h >= 30 && oi4h < 100) grade = '🟡 STRONG';
      else if (pumpPct >= 40) grade = '🟠 PUMP ONLY';

      const watching = `  → 👀 Watching every ${R.followUpEveryMin} min for up to ${R.followUpMaxMin / 60}h — I'll reply here when it's time to enter ⬇️`;
      const verdicts = {
        oi_building:
          `⛔ <b>DON'T SHORT YET — OI STILL BUILDING</b>\n` +
          `  → OI +${oi1h?.toFixed(0)}% in the last hour (over ${R.maxOi1h}%) — the pump is still being fuelled\n` +
          `  → Recent signals like this squeezed 9–18% first or kept pumping\n${watching}`,
        top_fresh:
          `⏳ <b>WAIT — TOP ${topAge == null ? 'UNKNOWN' : `ONLY ${topAge}m OLD`}</b>\n` +
          `  → Short only after ${R.minTopAgeMin}m+ with no new high (signals fired at the top mostly squeezed first)\n${watching}`,
        enter: spot.verdict === 'spot_led'
          ? `🟡 <b>ENTRY RULES MET — BUT SPOT-LED PUMP</b>\n` +
            `  → No new high for ${topAge}m · CISD ${check.cisdScore}/4 (${cisdFlags})\n` +
            `  → Spot buying is ${spot.pct.toFixed(1)}% of futures volume (over ${maxSpot}%): real demand, these kept pumping in the 30-day test\n` +
            `  → Higher risk: skip it, or short with a smaller size`
          : `✅ <b>ENTER — TOP HOLDING + 1H REVERSAL</b>\n` +
            `  → No new high for ${topAge}m · CISD ${check.cisdScore}/4 (${cisdFlags})`,
        no_cisd:
          `🟡 <b>CAUTION — TOP HOLDING, NO 1H REVERSAL YET</b>\n` +
          `  → No new high for ${topAge}m, but CISD 0 — wait for a red candle / lower high\n${watching}`,
        recheck:
          `🔎 <b>RULES MET — CONFIRMING IN ~${R.followUpEveryMin} MIN</b>\n` +
          `  → No new high for ${topAge}m · CISD ${check.cisdScore}/4 (${cisdFlags})\n` +
          `  → Signals that met the rules on the first look were stopped out more often — one more check filters the ones still pushing up\n` +
          `  → ✅ ENTER comes as a reply below if it still holds`,
      };

      // Runner coin (check.side 'long', levels from pumpAutoTrader.runnerLevels): the post is a long, with the same
      // entry rules — the bot buys at the moment the short would have entered
      const long = check.side === 'long';
      const watchingLong = `  → 👀 Watching every ${R.followUpEveryMin} min for up to ${R.followUpMaxMin / 60}h — I'll reply here when it's time to buy ⬇️`;
      const longVerdicts = {
        oi_building:
          `⏳ <b>WAIT — OI STILL BUILDING</b>\n` +
          `  → OI +${oi1h?.toFixed(0)}% in the last hour (over ${R.maxOi1h}%)\n${watchingLong}`,
        top_fresh:
          `⏳ <b>WAIT — TOP ${topAge == null ? 'UNKNOWN' : `ONLY ${topAge}m OLD`}</b>\n` +
          `  → The tested entry is after ${R.minTopAgeMin}m+ with no new high and a 1H reversal\n${watchingLong}`,
        no_cisd:
          `⏳ <b>WAIT — TOP HOLDING, NO 1H REVERSAL YET</b>\n` +
          `  → No new high for ${topAge}m, but CISD 0\n${watchingLong}`,
        recheck:
          `✅ <b>BUY NOW — LONG</b>\n` +
          `  → No new high for ${topAge}m · CISD ${check.cisdScore}/4 (${cisdFlags}) — the tested entry is now`,
      };

      // No-spot coin decided by the switch (check.switch, levels from pumpAutoTrader.switchLevels): the bot trades
      // it now, at the signal, in this direction — so the post says so, with the bot's own levels
      const sw = check.switch;
      let msg;
      if (sw) {
        const run7 = `${sw.run7dClosed >= 0 ? '+' : ''}${Number(sw.run7dClosed).toFixed(0)}%`;
        msg = long
          ? `🟢 <b>NO-SPOT PUMP — ${escapeHtml(token.symbol)} (LONG)</b>\n✅ <b>BUY NOW — LONG</b>\n` +
            `  → No spot market · 7-day run <b>${run7}</b> (12–50% zone): futures-only pumps at this stage kept running in our tests\n\n`
          : `🔴 <b>NO-SPOT PUMP — ${escapeHtml(token.symbol)} (SHORT)</b>\n✅ <b>SELL NOW — SHORT</b>\n` +
            `  → No spot market · 7-day run <b>${run7}</b> (50–${sw.shortTo}% zone): futures-only pumps this stretched faded in our tests\n\n`;
      } else {
        msg = long
          ? `🟢 <b>PUMP RUNNER — ${escapeHtml(token.symbol)} (LONG)</b>\n🚀 No spot market · already <b>+${Number(check.run7d).toFixed(0)}%</b> in 7 days\n\n`
          : `🔴 <b>PUMP EXHAUSTION — ${escapeHtml(token.symbol)}</b>\n${grade}\n\n`;
        msg += `${(long ? longVerdicts : verdicts)[check.verdict]}\n`;
      }
      const run = long || sw ? null : runLabel(check.run7d);
      if (run) msg += `${run.line}\n`;
      msg += `\n`;
      msg += `💰 Price: <b>$${price}</b>\n`;
      msg += `📈 Pump: <b>+${pumpPct.toFixed(1)}%</b>\n`;
      msg += `📊 OI 4H: <b>${oi4h >= 0 ? '+' : ''}${oi4h.toFixed(0)}%</b> · OI 1H: <b>${oi1h == null ? 'N/A' : `${oi1h >= 0 ? '+' : ''}${oi1h.toFixed(0)}%`}</b>${oi1h != null && oi1h > R.maxOi1h ? ' ⛔' : ''}\n`;
      // ✅ / ⏳ marks are the short's ENTER rules — left off switch posts, which enter now
      if (check.high24) msg += `🔝 24H High: <b>$${p(check.high24)}</b> (${belowHigh.toFixed(1)}% above price) · ${topAge}m ago${sw ? '' : topAge >= R.minTopAgeMin ? ' ✅' : ' ⏳'}\n`;
      msg += `🔄 CISD 1H: <b>${check.cisdScore}/4</b> (${cisdFlags})${!sw && check.cisdScore >= R.minCisd ? ' ✅' : ''}\n`;
      if (!long) msg += `🔥 Exhaustion: <b>${exhScore}/10</b> · 💵 Funding: <b>${fundingBias}</b> · 📉 RSI 5m: <b>${rsi}</b>\n`;
      msg += `${spot.line}\n`;
      msg += `${koreaLine(check.korea)}\n`;
      if (sw) {
        const sgn = long ? '+' : '−';
        msg += `\n<b>Plan (${long ? 'long' : 'short'}) — enter now:</b>\n`;
        msg += levels.tps.map((tp, i) => `🎯 TP${i + 1}: $${p(tp)} (${sgn}${levels.tpPcts[i]}%)`).join('\n');
        msg += `\n🛑 SL: $${p(levels.stopLoss)} (${long ? '−' : '+'}${levels.slPct}%) · moves to entry at TP1\n`;
        msg += `⚙️ Max <b>${R.maxLeverage}x</b> (an ${levels.slPct}% SL = ${levels.slPct * R.maxLeverage}% of margin) · Exit style: <b>TPs only</b>\n`;
        msg += `<i>Entry is at this signal — no ✅ ENTER follow-up for this one</i>`;
      } else if (long) {
        const minRun = this.pumpAutoTrader?.config?.runnerMinRun7d ?? 20;
        msg += `\n<b>Plan (long):</b>\n`;
        msg += levels.tps.map((tp, i) => `🎯 TP${i + 1}: $${p(tp)} (+${levels.tpPcts[i]}%)`).join('\n');
        msg += `\n🛑 SL: $${p(levels.stopLoss)} (−${levels.slPct}%) · moves to entry at TP1\n`;
        msg += `⚙️ Max <b>${R.maxLeverage}x</b> (an ${levels.slPct}% SL = ${levels.slPct * R.maxLeverage}% of margin) · Exit style: <b>TPs only</b> · full size\n`;
        msg += `<i>Futures-only pumps already up ${minRun}%+ this week paid more as longs than as shorts in our tests</i>`;
      } else {
        msg += altMarketLine(check.altMarket);
        msg += `\n<b>Plan (short):</b>\n`;
        msg += levels.tps.map((tp, i) => `🎯 TP${i + 1}: $${p(tp)} (−${R.tpPcts[i]}%)`).join('\n');
        msg += `\n🛑 SL: $${p(levels.stopLoss)} (+${R.slPct}%)\n`;
        msg += `⚙️ Max <b>${R.maxLeverage}x</b> (an ${R.slPct}% SL = ${R.slPct * R.maxLeverage}% of margin) · Exit style: <b>TPs only</b>${run ? ` · ${run.size}` : ''}\n`;
        msg += `<i>Clean dumps took 10–22h to bottom — don't trail tight</i>`;
      }
      if (token.exchange) msg += `\n\n📊 ${token.exchange.toUpperCase()}`;
      msg += `\n<i>${new Date().toUTCString()}</i>`;

      const sent = await this.bot.telegram.sendMessage(this.pumpChannelId, msg, { parse_mode: 'HTML' });
      logger.info(`Pump signal sent to channel: ${token.symbol} ${long ? 'LONG' : 'short'} (${check.verdict})`);
      return sent?.message_id || null;
    } catch (err) {
      logger.error(`Failed to send pump signal: ${err.message}`);
      return null;
    }
  }

  // Reply under a pump signal from the 5-minute watcher.
  // u: { kind: 'enter'|'new_high'|'missed'|'expired', symbol, signalPrice, ageMin, price?, top?, cisd?, oi1h?, belowHigh?, levels? }
  // Returns the reply's message id (an ENTER reply is where the channel trade tracker replies), or null
  async sendPumpFollowUp(replyToId, u) {
    if (!this.pumpChannelId) return null;
    try {
      const p = (v) => Number(v).toPrecision(6);
      const R = PUMP_RULES;
      const sym = escapeHtml(u.symbol);
      const after = `${Math.round(u.ageMin)}m after the signal`;
      const now = u.price != null
        ? `Price now $${p(u.price)} (${u.price >= u.signalPrice ? '+' : ''}${(((u.price - u.signalPrice) / u.signalPrice) * 100).toFixed(1)}% since signal)`
        : '';
      const long = u.side === 'long';
      let msg;
      if (u.kind === 'enter' && long) {
        // u.levels from pumpAutoTrader.runnerLevels
        const oi = u.oi1h != null ? `OI 1H ${u.oi1h >= 0 ? '+' : ''}${u.oi1h.toFixed(0)}%` : 'OI 1H n/a';
        msg = `✅ <b>${sym} — BUY NOW (long)</b>\n` +
          `Top $${p(u.top.high24)} held ${Math.round(u.top.topAgeMin)}m · ${oi} · CISD ${u.cisd.score}/4 on ${u.cisd.tf} (${(u.cisd.flags || []).join(' + ') || 'none'})\n` +
          `${spotInfo(u.spot, 0).line}\n` +
          `${koreaLine(u.korea)}\n` +
          `${now} · ${after}\n\n` +
          u.levels.tps.map((tp, i) => `🎯 TP${i + 1}: $${p(tp)} (+${u.levels.tpPcts[i]}%)`).join('\n') +
          `\n🛑 SL: $${p(u.levels.stopLoss)} (−${u.levels.slPct}%) · moves to entry at TP1\n⚙️ Max ${R.maxLeverage}x · Exit: TPs only · full size`;
      } else if (u.kind === 'new_high' && long) {
        msg = `⚠️ <b>${sym} — NEW HIGH $${p(u.top.high24)}, PUMP CONTINUING</b>\n${now} · ${after}\n` +
          `⏳ Not yet — the long still waits for the top to hold ${R.minTopAgeMin}m+.`;
      } else if (u.kind === 'missed' && long) {
        const gaveBack = u.retrace != null ? ` — it has given back ${Math.round(u.retrace * 100)}% of the pump` : '';
        msg = `❌ <b>${sym} — NO ENTRY, PUMP FADED</b>\n` +
          `Price is ${u.belowHigh.toFixed(1)}% below the top $${p(u.top.high24)}${gaveBack} · ${after}\n` +
          `Too much of the pump is gone before the entry confirmed — skip it. Watch stopped.`;
      } else if (u.kind === 'enter') {
        const oi = u.oi1h != null ? `OI 1H ${u.oi1h >= 0 ? '+' : ''}${u.oi1h.toFixed(0)}%` : 'OI 1H n/a';
        const maxSpot = this.pumpAutoTrader?.config?.maxSpotSharePct ?? DEFAULT_MAX_SPOT_SHARE;
        const spot = spotInfo(u.spot, maxSpot);
        const head = spot.verdict === 'spot_led'
          ? `🟡 <b>${sym} — ENTRY RULES MET, BUT SPOT-LED PUMP</b>\n` +
            `<i>Real spot buying is behind this pump — these kept running in the 30-day test. Higher risk: skip it, or short with a smaller size.</i>\n`
          : `✅ <b>${sym} — ENTER NOW (short)</b>\n`;
        msg = head +
          `Top $${p(u.top.high24)} held ${Math.round(u.top.topAgeMin)}m · ${oi} · CISD ${u.cisd.score}/4 on ${u.cisd.tf} (${(u.cisd.flags || []).join(' + ') || 'none'})\n` +
          `${spot.line}\n` +
          `${koreaLine(u.korea)}\n` +
          `${now} · ${after}\n\n` +
          u.levels.tps.map((tp, i) => `🎯 TP${i + 1}: $${p(tp)} (−${R.tpPcts[i]}%)`).join('\n') +
          `\n🛑 SL: $${p(u.levels.stopLoss)} (+${R.slPct}%)\n⚙️ Max ${R.maxLeverage}x · Exit: TPs only${runLabel(u.run7d) ? ` · ${runLabel(u.run7d).size}` : ''}`;
      } else if (u.kind === 'new_high') {
        msg = `⚠️ <b>${sym} — NEW HIGH $${p(u.top.high24)}, PUMP CONTINUING</b>\n${now} · ${after}\n` +
          `❌ Don't short yet — still watching for the top to hold ${R.minTopAgeMin}m+.`;
      } else if (u.kind === 'missed') {
        const gaveBack = u.retrace != null ? ` — it has given back ${Math.round(u.retrace * 100)}% of the pump` : '';
        msg = `❌ <b>${sym} — NO ENTRY, ALREADY DUMPED</b>\n` +
          `Price is ${u.belowHigh.toFixed(1)}% below the top $${p(u.top.high24)}${gaveBack} · ${after}\n` +
          `Most of the move happened before the entry rules confirmed — don't chase it. Watch stopped.`;
      } else {
        msg = `⌛ <b>${sym} — NO ENTRY WITHIN ${R.followUpMaxMin / 60}H</b>\nThe entry rules never lined up. Watch stopped — skip this one.`;
      }
      const sent = await this.bot.telegram.sendMessage(this.pumpChannelId, msg, {
        parse_mode: 'HTML',
        ...(replyToId ? { reply_parameters: { message_id: replyToId, allow_sending_without_reply: true } } : {}),
      });
      logger.info(`Pump follow-up sent: ${u.symbol} ${long ? 'LONG ' : ''}(${u.kind})`);
      return sent?.message_id || null;
    } catch (err) {
      logger.error(`Failed to send pump follow-up: ${err.message}`);
      return null;
    }
  }

  // Trade update from the channel tracker (TP / stop / entry / 48h), as a reply under the post that said enter
  async sendPumpReply(replyToId, html) {
    if (!this.pumpChannelId) return null;
    try {
      const sent = await this.bot.telegram.sendMessage(this.pumpChannelId, html, {
        parse_mode: 'HTML',
        ...(replyToId ? { reply_parameters: { message_id: replyToId, allow_sending_without_reply: true } } : {}),
      });
      return sent?.message_id || null;
    } catch (err) {
      logger.error(`Failed to send pump trade update: ${err.message}`);
      return null;
    }
  }

  // The "channel" can be the owner's own DM — don't send them every alert twice
  isChannelChat(chatId) { return !!this.channelId && String(chatId) === String(this.channelId); }

  async broadcastToUsers(message) {
    try {
      const users = await db.getActiveUsers();
      for (const u of users) {
        if (this.isChannelChat(u.telegram_id)) continue;   // already got it via sendRaw
        try {
          await this.bot.telegram.sendMessage(u.telegram_id, message, { parse_mode: 'HTML' });
        } catch (e) {
          if (!String(e.message).includes('blocked')) logger.debug(`Broadcast DM ${u.telegram_id}: ${e.message}`);
        }
      }
    } catch (e) { logger.error(`broadcastToUsers: ${e.message}`); }
  }

  async broadcastPhotoToUsers(photoBuf, caption) {
    try {
      const users = await db.getActiveUsers();
      for (const u of users) {
        if (this.isChannelChat(u.telegram_id)) continue;   // already got it via sendRawPhoto
        try {
          await this.bot.telegram.sendPhoto(u.telegram_id, { source: photoBuf }, {
            caption: caption && caption.length <= 1024 ? caption : undefined,
            parse_mode: 'HTML',
          });
        } catch (e) {
          if (!String(e.message).includes('blocked')) logger.debug(`Broadcast photo DM ${u.telegram_id}: ${e.message}`);
        }
      }
    } catch (e) { logger.error(`broadcastPhotoToUsers: ${e.message}`); }
  }

  async loadAlertMutes() {
    this.alertMutes = new Set(await db.getAlertMutes().catch(() => []));
  }

  async launch() {
    await this.loadAlertMutes().catch(() => {});
    // Register command menu (shows in Telegram UI)
    await this.bot.telegram.setMyCommands([
      { command: 'start', description: 'Start the bot' },
      { command: 'menu', description: 'Open the control panel' },
      { command: 'signals', description: 'View active trading signals' },
      { command: 'scan', description: 'Run a live market scan' },
      { command: 'trending', description: 'Social sentiment & trending coins' },
      { command: 'funding', description: 'Funding rate extremes' },
      { command: 'intel', description: 'Full market intelligence brief' },
      { command: 'dex', description: 'DEX trending tokens (pre-CEX alpha)' },
      { command: 'whale', description: 'Track on-chain whale activity' },
      { command: 'stats', description: 'Signal performance & win rate' },
      { command: 'review', description: 'Review past signal performance' },
      { command: 'analyse', description: 'Full analysis report (usage: /analyse 7)' },
      { command: 'trade', description: 'Auto-trading status & config' },
      { command: 'positions', description: 'View open trade positions' },
      { command: 'pnl', description: 'Trade P&L and performance' },
      { command: 'stop', description: 'Kill switch — close all & disable' },
      { command: 'trademode', description: 'Switch paper/live mode' },
      { command: 'settings', description: 'Interactive settings panel (buttons)' },
      { command: 'risk', description: 'Risk management panel' },
      { command: 'setsize', description: 'Set position size (e.g. /setsize 100)' },
      { command: 'setleverage', description: 'Set leverage (e.g. /setleverage 10)' },
      { command: 'dynlev', description: 'Dynamic leverage on/off' },
      { command: 'setloss', description: 'Set daily loss limit' },
      { command: 'setmaxloss', description: 'Set max loss per trade' },
      { command: 'setpositions', description: 'Set max concurrent positions' },
      { command: 'setconfidence', description: 'Set min signal confidence' },
      { command: 'filter', description: 'Filter signal types to trade' },
      { command: 'balance', description: 'View/set paper balance' },
      { command: 'alertperf', description: 'Onchain/flow alert P&L tracker' },
      { command: 'onchaintrade', description: 'Onchain auto-trade status & control' },
      { command: 'onchainsize', description: 'Set onchain position size' },
      { command: 'onchainlev', description: 'Set onchain leverage' },
      { command: 'onchainloss', description: 'Set onchain daily loss limit' },
      { command: 'onchainmaxloss', description: 'Set onchain max loss per trade' },
      { command: 'onchainpositions', description: 'Set onchain max positions' },
      { command: 'onchainminscore', description: 'Set min onchain score (30-100)' },
      { command: 'onchainsettings', description: 'Onchain settings panel' },
      { command: 'onchainstats', description: 'Onchain trading P&L stats' },
      { command: 'onchainopen', description: 'View open onchain positions' },
      { command: 'onchainclose', description: 'Close onchain position by symbol' },
      { command: 'onchainstop', description: 'Close all onchain positions' },
      { command: 'guide', description: 'How to start paper trading' },
      { command: 'follow', description: 'Auto-paper every signal' },
      { command: 'unfollow', description: 'Stop auto-papering' },
      { command: 'buy', description: 'Open manual paper long' },
      { command: 'sell', description: 'Open manual paper short' },
      { command: 'closetrade', description: 'Close a paper position' },
      { command: 'mypositions', description: 'Your open paper positions' },
      { command: 'mypaper', description: 'Your paper portfolio overview' },
      { command: 'mypnl', description: 'Your paper P&L history' },
      { command: 'setmysize', description: 'Set your paper margin size' },
      { command: 'setmyleverage', description: 'Set your paper leverage' },
      { command: 'onchainfollow', description: 'Auto-paper onchain signals' },
      { command: 'onchainunfollow', description: 'Stop onchain auto-paper' },
      { command: 'setmyscore', description: 'Set min onchain score' },
      { command: 'setmyloss', description: 'Set daily loss limit' },
      { command: 'setmymaxloss', description: 'Set per-trade max loss' },
      { command: 'setmypositions', description: 'Set max concurrent positions' },
      { command: 'myonchain', description: 'Your open onchain positions' },
      { command: 'myonchainstats', description: 'Onchain paper P&L stats' },
      { command: 'mysettings', description: 'View all your settings' },
      { command: 'dzopen', description: 'Open demand zone paper trades' },
      { command: 'dzperf', description: 'Demand zone performance stats' },
      { command: 'dzstats', description: 'Demand zone quick P&L' },
      { command: 'dzclose', description: 'Close a DZ paper trade' },
      { command: 'panel', description: 'Trading control panel' },
      { command: 'alerts', description: 'Turn alert types on or off' },
      { command: 'smcalerts', description: 'SMC zone / 3/4 / A+ alerts for the top 50 coins' },
      { command: 'swingsettings', description: 'Swing trade settings' },
      { command: 'dzsettings', description: 'Demand zone settings' },
      { command: 'flow', description: 'Whales, retail, OI & level of a coin (/flow BEAMX)' },
      { command: 'help', description: 'Show all commands & signal types' },
    ]);

    // a 409 from the old container during a deploy no longer kills a freshly started bot (see pollingLaunch.js)
    await launchPolling(this.bot, { log: m => logger.warn(m) });
    logger.info('Telegram bot launched');
  }

  stop() {
    this.bot.stop('SIGTERM');
  }
}

module.exports = TelegramBot;
