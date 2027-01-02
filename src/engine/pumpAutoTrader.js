const logger = require('../utils/logger');
const db = require('../db/database');
const { escapeHtml } = require('../utils/formatting');
const { PUMP_RULES, channelLevels, runType } = require('../collectors/pumpSignalCheck');
const { marginSaverLeverage, liquidationPct } = require('../utils/marginSaver');
const { isTradFiMarket } = require('../utils/tradfi');
const { measureSpotShare, spotVerdict, measureBtcChange, DEFAULT_MAX_SPOT_SHARE, KOREA_GROUP_PCT } = require('../collectors/spotShare');
const { RUNNER } = require('./pumpRunnerPaper');
const { switchSide } = require('./pumpSwitchPaper');
const { crowdReading, crowdNote, isCrowded, CROWD_WARN_AT, bybitRetailNow } = require('../collectors/coinFlow');

// Owner-DM line for the Korean share at entry (info only — size and filters never use it)
function koreaNote(k) {
  if (k === undefined) return '';
  if (!k) return `🇰🇷 Korean volume: n/a\n`;
  if (!k.listed) return `🇰🇷 Korean volume: not listed on Upbit/Bithumb\n`;
  return `🇰🇷 Korean volume: ${k.pct.toFixed(1)}% of futures (${k.pct >= KOREA_GROUP_PCT ? '≥' : '&lt;'} ${KOREA_GROUP_PCT}% group · tracking only, size unchanged)\n`;
}
const koreaPct = (k) => (k ? +k.pct.toFixed(2) : null);

// Trading days (UTC): 1 = Monday … 7 = Sunday
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// 🗽 Real NY-close trades carry onchain_context.nyClose (engine/nyCloseLab.js decides them)
const isNyClose = (t) => t?.onchain_context?.nyClose === true;
const isoDay = (t) => ((new Date(t).getUTCDay() + 6) % 7) + 1;

// Owner-DM note when the executor lowered the exchange leverage so liquidation stays past the SL
function liqGuardNote(trade) {
  const g = trade?.onchainContext?.liqGuard;
  if (!g) return '';
  return ` (🛡️ liq guard: ${g.from}x → ${g.to}x, coin maintenance ${g.mmrPct}%${g.mmrKnown ? '' : ' assumed'} → liq ≈ ${liquidationPct(g.to, g.mmrPct).toFixed(1)}%, same position)`;
}

// Owner-DM line for the "buyers still in control" signs at entry (info only — see measureBuyerSigns)
function buyersNote(b) {
  if (b === undefined) return '';
  if (!b) return `🐂 Buyers in control: n/a\n`;
  if (!b.listed) return `🐂 Buyers in control: n/a (not on Binance futures)\n`;
  const sign = (v) => (v >= 0 ? '+' : '−') + Math.abs(v);
  return `🐂 Buyers in control: <b>${b.signs}/3</b> (buy/sell ${b.taker.toFixed(2)} · premium ${sign(+b.premiumPct.toFixed(3))}% · funding ${sign(+b.fundingPct.toFixed(4))}%` +
    `${b.signs === 3 ? ' · 3/3 lost in both backtests' : ''} · tracking only, size unchanged)\n`;
}
const buyersData = (b) => (b?.listed ? { signs: b.signs, taker: +b.taker.toFixed(4), premiumPct: +b.premiumPct.toFixed(4), fundingPct: +b.fundingPct.toFixed(5) } : null);
// Whales / retail reading stored on the trade (forward tracking of the crowd check)
const crowdData = (c) => (c && (c.w != null || c.g != null) ? { w: c.w, g: c.g } : null);

// Auto-trades pump-exhaustion shorts when the channel says ✅ ENTER (at signal time or from the
// follow-up watcher). Size comes from the owner's /trade panel settings; levels and exits follow the
// channel plan. Off and paper by default; live must be switched on explicitly.

const PLAN_TP_PCTS = [...PUMP_RULES.tpPcts, 30];
// TP1 choices for auto-trades. 219-trade replay ($150): 7% +$464 / 83 full stop-outs, 6% +$509 / 73, 5% +$500 / 62,
// 4% +$264 (SL reaches entry too early and bounces close the rest). Live-rule shorts, 21 Oct 2026: 6% +$869 / 106 stops /
// worst drop $129 (Jun–Oct) and +$911 / 134 / $253 (Dec–May); 5% +$777 / 95 / $104 and +$887 / 113 / $160 — less profit,
// smoother ride. The runner long has its own choice from the same list (runnerTp1Pct): 5% made $94–117 less than 6%
// in both periods (Jun–Oct +$426 vs +$543, Dec–May +$119 vs +$213); the owner chose to have it anyway.
const AUTO_TP1_PCTS = [7, 6, 5];
// BTC 7-day pause choices (pause when BTC's last 7 days are below −N%; 0 = off). 4.5-month replay (Jun–Oct, 961 trades,
// $150): no pause +$468; pause at −2% +$769 on 665 trades — the idea came from Sep–Oct and held on Jun–Aug.
const AUTO_BTC_PAUSE_PCTS = [2, 3, 5, 0];
// Crowd-skip levels (skip SHORTS when Binance whales AND retail are both ≥ N; 0 = off), for all shorts or switch shorts
// only (crowdScope). October 2026 only (Binance keeps 30 days), mostly replay trades: shorts with both ≥ 1.4/1.5/1.6 made
// −$2.58/−$1.99/−$2.13 per $150 trade (10 of 22 / 7 of 16 / 3 of 8 lost) vs +$2.2–2.7 for the other shorts. See CROWD_BT
// in coinFlow.js for the split by setup and the live trades.
const AUTO_CROWD_AT = [1.4, 1.5, 1.6, 0];
// One-tap presets in /autopump → 🐋. October 2026, $150/trade held to the rules (replay + live): shorts skipped, how many
// of them lost, P&L the skip would have saved; `live` = the live trades it would have skipped, at their REAL result.
const CROWD_PRESETS = [
  { id: 'off', at: 0, scope: 'all', label: '⛔ Off — warning only' },
  { id: 'sw16', at: 1.6, scope: 'switch', label: '🔀 Switch shorts ≥ 1.6', n: 4, lost: 2, saved: 20.85, live: 'APR +$0.34' },
  { id: 'all16', at: 1.6, scope: 'all', label: '🔥🔀 All shorts ≥ 1.6', n: 8, lost: 3, saved: 17.07, live: 'BANK +$34.51, APR +$0.34' },
  { id: 'all15', at: 1.5, scope: 'all', label: '🔥🔀 All shorts ≥ 1.5', n: 16, lost: 7, saved: 31.77, live: 'BANK +$34.51, APR +$0.34' },
  { id: 'all14', at: 1.4, scope: 'all', label: '🔥🔀 All shorts ≥ 1.4', n: 22, lost: 10, saved: 56.69, live: 'ERA +$0.67, BANK +$34.51, APR +$0.34' },
];
const CROWD_SCOPES = ['all', 'switch'];
// ⭐ A-SETUPS (research 3 Nov 2026, scratchpad clean_dump.js / clean_validate.js; pumpcheck replay, $150, fees in):
//  • exhaust short: funding at the signal < 0 AND the ENTER price ≥ 1% below the signal price (it was already falling).
//    Live 15 trades, 2 full stops, +$272 vs the other 42: 22 full stops, +$18. Replay Dec–May 123 trades: full stops 25%
//    vs 31%, $2.63 vs $1.14/trade; Jun–Oct 60: 23% vs 29%, $4.11 vs $1.58. The rest still made money in the replay.
//  • switch short: Bybit retail long/short ≥ 1.18. Replay 26 / 27 trades: full stops 12% / 7% vs 27% / 23%, $6.27 / $6.15
//    vs $2.47 / $2.72 per trade. Live only 3 (DOS, APR, LYN), all positive.
// Still ~1 in 4 (exhaust) full stops — a better trade, not a sure one. aSizeMult: ⭐ trades' margin × this (1 = off).
const A_EXHAUST_BELOW_PCT = 1;
const A_SWITCH_RETAIL = 1.18;
const A_SIZE_MULTS = [1, 1.5, 2];
function aSetupExhaust({ fundingFrac, signalPrice, price }) {
  const below = signalPrice > 0 && price > 0 ? (price / signalPrice - 1) * 100 : null;
  const ok = fundingFrac != null && isFinite(fundingFrac) && fundingFrac < 0 && below != null && below <= -A_EXHAUST_BELOW_PCT;
  return { ok, kind: 'exhaust', fundingPct: fundingFrac != null && isFinite(fundingFrac) ? fundingFrac * 100 : null, belowPct: below };
}
function aSetupSwitchShort(retailBy) {
  return { ok: retailBy != null && retailBy >= A_SWITCH_RETAIL, kind: 'switch short', retailBy };
}
function aNote(a, mult) {
  if (!a?.ok) return '';
  const size = mult > 1 ? ` · <b>size ×${mult}</b>` : '';
  if (a.kind === 'exhaust') {
    return `⭐ <b>A-setup</b>: funding ${a.fundingPct.toFixed(3)}% at the signal + entry ${Math.abs(a.belowPct).toFixed(1)}% below the signal price${size}\n` +
      `<i>   replay: full stops 23–25% vs 29–31%, $2.6–4.1 vs $1.1–1.6 per $150 trade — still about 1 in 4 stops</i>\n`;
  }
  return `⭐ <b>A-setup</b>: Bybit retail ${a.retailBy.toFixed(2)} (≥ ${A_SWITCH_RETAIL})${size}\n` +
    `<i>   replay: full stops 7–12% vs 23–27%, about $6 vs $2.5 per $150 trade — only 3 live so far</i>\n`;
}
const aData = (a) => (a ? { ok: a.ok, ...(a.kind === 'exhaust' ? { fundingPct: a.fundingPct, belowPct: a.belowPct } : { retailBy: a.retailBy }) } : null);

// 🎯 WEAK sweep entry (/autopump, config weakSweep): a WEAK signal (pump under weakBelowPumpPct, the channel's ⚪ WEAK
// grade) doesn't short at ✅ ENTER. From that moment the top = highest price of the last 24h; the bot waits for a 5m
// candle above the top, then a 5m close back under it, and shorts then (normal plan: 8% stop, same TPs). If price holds
// above the top for holdCandles candles, the new high becomes the top. No sweep within waitMin → no trade.
// Replay (WEAK shorts, $150, 12 Nov 2026): Jun–Oct 327 trades +$595 → 132 +$453 (per trade 1.82 → 3.43, losers 103 → 34),
// Dec–May 479 +$353 → 193 +$218 (0.74 → 1.13, losers 168 → 65): fewer, better trades, lower total. Real WEAK shorts
// since 10 Oct: −$78 on 43 → +$90 on 29. A stop just above the sweep high instead of 8% lost (+$93 / −$36).
const SWEEP = { weakBelowPumpPct: 40, waitMin: 120, holdCandles: 6, lateMin: 10 };
const FIVE_MIN = 5 * 60000;
// candles: closed 5m candles from the wait's start, oldest first, as { h, c }. Shared with the pump check's replay.
// → { kind: 'enter', price (the close), top, sweepHigh, index } | { kind: 'wait', top, swept }
function sweepScan(candles, top0, holdCandles = SWEEP.holdCandles) {
  let top = top0, swept = -1, high = -Infinity;
  for (let i = 0; i < candles.length; i++) {
    const { h, c } = candles[i];
    if (h > top) { if (swept < 0) swept = i; high = Math.max(high, h); }
    if (swept >= 0 && c < top) return { kind: 'enter', price: c, top, sweepHigh: high, index: i };
    if (swept >= 0 && i - swept >= holdCandles) { top = high; swept = -1; high = -Infinity; }
  }
  return { kind: 'wait', top, swept: swept >= 0 };
}   // all = pump (exhaust) + switch shorts · switch = switch shorts only
// 🚫 Skip rules (/autopump → 🚫), each off until it is turned on. No reading for the coin → the trade is not skipped.
//  • Squeeze risk, per kind of short: Binance whales long and Binance retail short at entry (whales ≥ 1.2, retail ≤ 0.9).
//  • WEAK + funding, pump shorts: pump under 40% with funding at the signal above +0.005%.
const SKIP_RULES = { squeezeWhales: 1.2, squeezeRetail: 0.9, weakFundingPct: 0.005 };
const isSqueezeRisk = (c) => !!(c && c.w != null && c.g != null && c.w >= SKIP_RULES.squeezeWhales && c.g <= SKIP_RULES.squeezeRetail);
const isWeakHotFunding = (pumpPct, fundingFrac) => pumpPct != null && fundingFrac != null && isFinite(pumpPct) && isFinite(fundingFrac) &&
  pumpPct < SWEEP.weakBelowPumpPct && fundingFrac * 100 > SKIP_RULES.weakFundingPct;
const DEFAULTS = {
  enabled: false,
  mode: 'paper',
  ownerId: null,       // admin whose /trade panel settings are used and who receives notifications
  maxOpen: 2,
  dailyLossUsd: 60,    // stop opening new auto trades after this realised loss today (UTC); 0 = no limit
  halfOnFresh: true,
  maxSpotSharePct: DEFAULT_MAX_SPOT_SHARE, // skip spot-led pumps (spot volume above this % of futures volume); 0 = off
  tp1Pct: PLAN_TP_PCTS[0],
  btcPausePct: 2,      // pause new auto trades while BTC's 7-day change is below −btcPausePct %; 0 = off
  // Skip coins with no spot market on Binance or Bybit. 4.5-month replay: no-spot shorts −$135 on 514 (only Sep
  // positive, −$212 when BTC 7d < −2%); spot share ≤ 13% with a spot market +$603 on 447, positive every month.
  skipNoSpot: false,
  // Old runner long (no-spot coins ≥ runnerMinRun7d % in 7 days, long at ENTER) — RETIRED for the switch below; its
  // two paper labs only finish their open rows. runnerMinRun7d is kept for the old lab screens.
  runnerMinRun7d: 20,
  // TP1 of switch longs (real and paper), one of AUTO_TP1_PCTS; TP2–TP4 stay +12/20/30
  runnerTp1Pct: RUNNER.tpPcts[0],
  // Tighter stop once an auto trade has been beAtPct % in profit before TP1: the stop moves from −8% to −beStopPct %
  // (0 = entry). Nothing is closed. beAtPct 0 = off. Backtest ($1000, TP1 5%) vs never moving:
  // +4.5% → −5%: Jun–Oct +$372, Dec–May +$357, October −$153, the 47 live auto trades −$62 (the best tested).
  // +4% → entry: +$217, −$966, −$296 — 65–70% of trades that touch +2–4% and fall back to entry still reach TP1.
  // A +3% trigger lost on Dec–May at every stop (−5/−6%: −$314/−$620). A safety option, off by default.
  beAtPct: 0,
  beStopPct: 5,
  // Auto-trade's own size; 0 = use the /trade panel's margin / leverage (as before). The margin saver still applies.
  autoMargin: 0,
  autoLeverage: 0,
  // No-spot coins → the 7-day-run SWITCH (engine/pumpSwitchPaper.js), at the signal: run on closed 1h candles
  // 12–50% → long, 50–switchShortTo % → short, else no trade and no channel post. Replaced the runner long (27 Oct
  // 2026): with the live bot's ~15–20 min delay the runner long was ≈ $0 in the replay (−$69 live), the switch
  // +$488 / +$591 per period ($150). switchTest = paper lab; switchLive = also open it as a real auto trade
  // (auto-trade ON, its mode, max open, daily stop) at its own size switchMargin × switchLeverage.
  switchTest: true,
  switchShortTo: 100,
  switchLive: false,
  // Per side, while switchLive is on: false = that side stays paper only (the lab keeps tracking it, the channel post
  // follows its own 📣 setting). Open trades are never touched.
  switchLiveLong: true,
  switchLiveShort: true,
  switchMargin: 30,
  switchLeverage: 5,
  // Switch LONGS' own size (0 = the switch size above). The long leg is the thinner edge ($1.0–1.3 per $150 trade,
  // t 1.6, wins 62–64% vs switch shorts $2.5–2.7, t 2.1–2.2, wins 72–76%), so it can run smaller than the shorts.
  switchLongMargin: 0,
  switchLongLeverage: 0,
  // Channel posts of new signals (/autopump 📣): 🔥 pump (exhaust) shorts, 🟢 switch longs, 🔴 switch shorts. Off = no
  // post and no channel replies under it (ENTER / new high / TP / stop); the bot still logs, watches and auto-trades it.
  channelExhaust: true,
  channelLongs: true,
  channelShorts: true,
  // Crowd check on shorts (AUTO_CROWD_AT): skip when whales and retail are both ≥ crowdSkipAt; 0 = off (the trade DM
  // still shows ⚠️ at ≥ CROWD_WARN_AT). No Binance data for the coin → never skipped. One month of evidence: off by default.
  crowdSkipAt: 0,
  crowdScope: 'all',
  // Days off (UTC weekday 1 = Mon … 7 = Sun): no new real trades that day — pump (exhaust) shorts and switch trades
  // separately. Open trades, the switch paper lab and channel posts carry on. Manual only: in the replay, turning off
  // each day that lost over the last 4–8 weeks lost money (exhaust −$42 to −$203 per period at $150/trade).
  skipDaysExhaust: [],
  skipDaysSwitch: [],
  // ⭐ A-setup size (A_SIZE_MULTS): margin × this on ⭐ trades; 1 = off (the ⭐ line still shows in the DM)
  aSizeMult: 1,
  // 🎯 WEAK sweep entry (SWEEP above): WEAK pump shorts wait for a sweep of the top and a close back under it
  weakSweep: false,
  // 🚫 Skip rules (SKIP_RULES above)
  skipSqueezeExhaust: false,
  skipSqueezeSwitch: false,
  skipWeakFunding: false,
  // 🗽 NY-close lab (engine/nyCloseLab.js): nyCloseLab = the paper lab; nyCloseLive = also open its shorts as auto trades
  // (auto-trade ON, its mode, max open, daily stop) at their own size. Fixed plan NY_PLAN, every day of the week.
  nyCloseLab: true,
  nyCloseLive: false,
  nyCloseMargin: 20,
  nyCloseLeverage: 5,
};
// The plan the lab was tested with, whatever /autopump's own TP1 and tighter stop are set to
const NY_PLAN = { tpPcts: [7, 12, 20, 30], slPct: 8, beAt: 4.5, beStop: 5, maxHoldMs: 48 * 3600000, feePct: 0.11 };
const AUTO_MAX_LEVERAGE = 10;                      // −8% SL at 10x: liquidation ≈ −9.4%, still past the stop
// Size menu buttons — margin $ and leverage. 0 = /autopump: from /trade · switch: = short · switch long: = switch
const SIZE_MARGINS = [0, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
const SIZE_LEVERAGES = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10];
// Pump shorts can go bigger too ($125–$300). Replay with switch shorts at $1,250: pump $500 → worst dip −$407 / −$855,
// pump $1,250 → −$848 / −$1,312 and the $200 daily stop hit on 12–13 days per period (live pump shorts ≈ half the replay)
const AUTO_MARGINS = [...SIZE_MARGINS, 125, 150, 200, 250, 300], AUTO_LEVERAGES = SIZE_LEVERAGES;
// Switch shorts (the stronger edge) also get bigger margins, e.g. $250 × 5x = $1,250 → ≈ −$101 at the −8% SL
const SWITCH_MARGINS = [...SIZE_MARGINS, 125, 150, 200, 250, 300], SWITCH_LEVERAGES = SIZE_LEVERAGES;
const NYC_MARGINS = AUTO_MARGINS.filter(v => v > 0), NYC_LEVERAGES = AUTO_LEVERAGES.filter(v => v > 0);
const SWITCH_LONG_MARGINS = SIZE_MARGINS, SWITCH_LONG_LEVERAGES = SIZE_LEVERAGES;
const BE_AT_PCTS = [2, 2.5, 3, 3.5, 4, 4.5, 4.8]; // trigger buttons in /autopump (only those below TP1 are shown)
const BE_STOP_PCTS = [0, 2, 3, 4, 5, 6, 7];       // new stop buttons, % from entry (0 = entry)
const BE_DEFAULT = { at: 4.5, stop: 5 };          // best in the backtest

class PumpAutoTrader {
  constructor({ executor, notify, adminIds = [], measureSpot = measureSpotShare, measureBtc = measureBtcChange, measureCrowd = crowdReading, runner = null, signalLab = null, switchLab = null, dayOffLab = null }) {
    this.executor = executor;       // onchain TradeExecutor (same engine as manual trades)
    this.runner = runner;           // PumpRunnerPaper — paper longs on no-spot runners, never real orders
    this.signalLab = signalLab;     // PumpRunnerPaper('signal') — the same long bought at the signal, paper only
    this.switchLab = switchLab;     // PumpSwitchPaper — 7-day-run switch (long / short / skip) on no-spot coins, paper only
    this.dayOffLab = dayOffLab;     // PumpDayOffPaper — real trades a 📅 day off skipped, tracked on paper
    this.notify = notify;           // async (chatId, html) => void
    this.measureSpot = measureSpot; // async (symbol) => spot share, used when the caller didn't measure it
    this.measureBtc = measureBtc;   // async (hours) => BTC % change
    this.measureCrowd = measureCrowd; // async (symbol) => { w: whales, g: retail } (Binance, latest 5m; null parts = no data)
    this.measureBybitRetail = bybitRetailNow; // async (symbol) => Bybit retail L/S ratio now, or null
    this.adminIds = adminIds;       // told about ENTERs missed while auto-trade is off and no owner is set
    this.config = { ...DEFAULTS };
    this.busy = new Set();          // signal ids being processed
    this.dailyStopNotified = null;  // UTC date we already warned about the daily stop
    this.dayOffNotified = new Set(); // 'kind:YYYY-MM-DD' days off already announced
    this.sweeps = new Map();        // 🎯 WEAK signals waiting for a sweep (key → wait), mirrored on pump_signals.sweep_state
    this.sweepRunning = false;
  }

  // Days off for 'exhaust' | 'switch' → sorted UTC weekdays (1 = Mon … 7 = Sun)
  skipDays(kind) {
    const list = kind === 'switch' ? this.config.skipDaysSwitch : this.config.skipDaysExhaust;
    return Array.isArray(list) ? [...new Set(list.map(Number).filter(d => d >= 1 && d <= 7))].sort((a, b) => a - b) : [];
  }

  // Day name when `at` (ms) falls on a day off for this kind, else null
  dayOff(kind, at = Date.now()) {
    const d = isoDay(at);
    return this.skipDays(kind).includes(d) ? DAY_NAMES[d - 1] : null;
  }

  // Skip for a day off → { reason, silent, dayOff: kind, day }. Checked after every other rule, so a day-off skip is a
  // trade that would have opened (it goes to the day-off lab). The plain note (no lab) goes out once per kind and UTC date.
  dayOffBlock(kind, at = Date.now()) {
    const day = this.dayOff(kind, at);
    if (!day) return null;
    const reason = `Day off: ${day} (UTC) is switched off for ${kind === 'switch' ? '🔀 switch trades' : '🔥 pump shorts'}. Change it in /autopump → 📅 Trading days.`;
    const key = `${kind}:${new Date(at).toISOString().slice(0, 10)}`;
    const silent = this.dayOffNotified.has(key);
    this.dayOffNotified.add(key);
    return { reason, silent, dayOff: kind, day };
  }

  // A real trade a day off skipped → the day-off lab (paper, the real trade's size and plan). Returns the lab result.
  async recordDayOff(info, kind, side, day) {
    if (!this.dayOffLab) return null;
    try {
      const c = this.config;
      const size = kind === 'switch' ? await this.switchSizing(c.ownerId, side) : await this.sizing(info.run7d);
      return await this.dayOffLab.record(info, { kind, side, day }, {
        position: size?.position || 150, tp1: side === 'long' ? this.runnerTpPcts()[0] : this.tpPcts()[0],
        beAt: Number(c.beAtPct) || 0, beStop: Math.max(0, Number(c.beStopPct ?? 5)),
      });
    } catch (e) {
      logger.warn(`Day-off lab ${info.symbol} failed: ${e.message}`);
      return null;
    }
  }

  // Closed auto trades of the last `days` days by UTC weekday of entry: 'exhaust' = pump shorts on coins with a spot
  // market, 'switch' = switch trades. Each trade's % result is also shown at today's size, so old sizes compare.
  // Retired kinds (exhaust longs, the old no-spot shorts) are left out.
  async weekdayStats(days = 56) {
    const c = this.config;
    const { rows } = await db.query(
      `SELECT t.created_at, t.direction, t.leverage, t.pnl_usd, t.realized_pnl, t.onchain_context AS ctx, s.confluence->>'hasSpot' AS has_spot
       FROM trades t LEFT JOIN pump_signals s ON s.id::text = t.onchain_context->>'pumpSignalId'
       WHERE t.source = $1 AND t.mode = $2 AND t.status = 'closed' AND t.onchain_context->>'autoPump' = 'true'
         AND t.created_at > NOW() - ($3 || ' days')::interval`,
      [this.executor.settingsKey, c.mode, String(days)]
    );
    const pos = {
      exhaust: (await this.sizing(PUMP_RULES.extendedRunPct)).position,
      switch: (await this.switchSizing(c.ownerId, 'short')).position,
    };
    const blank = () => DAY_NAMES.map(() => ({ n: 0, wins: 0, stops: 0, pnl: 0, atSize: 0 }));
    const out = { days, pos, exhaust: blank(), switch: blank() };
    for (const r of rows) {
      const ctx = r.ctx || {}, sw = ctx.switchTrade === true || ctx.switchTrade === 'true';
      if (!sw && (r.direction !== 'short' || r.has_spot === 'false')) continue;
      if (ctx.nyClose === true) continue;   // 🗽 NY-close trades ignore the days off
      const start = (Number(ctx.margin) || 0) * (Number(ctx.chosenLeverage) || Number(r.leverage) || 0);
      if (!(start > 0)) continue;
      const kind = sw ? 'switch' : 'exhaust';
      const pnl = Number(r.pnl_usd || 0) + Number(r.realized_pnl || 0), frac = pnl / start;
      const d = out[kind][isoDay(r.created_at) - 1];
      d.n++; d.pnl += pnl; d.atSize += frac * pos[kind];
      if (pnl > 0) d.wins++;
      if (frac <= -0.075) d.stops++;
    }
    return out;
  }

  async load() {
    const saved = await db.getPumpAutoConfig().catch(() => null);
    this.config = { ...DEFAULTS, ...(saved || {}) };
    return this.config;
  }

  // Merge only `changes` into the DB row, then adopt the stored result — never writes back stale keys
  async update(changes) {
    const merged = await db.mergePumpAutoConfig(changes, DEFAULTS);
    this.config = { ...DEFAULTS, ...(merged || { ...this.config, ...changes }) };
    return this.config;
  }

  // Size the owner would trade: auto-trade's own margin / leverage when set, else the /trade panel's; leverage capped at
  // AUTO_MAX_LEVERAGE so the plan SL fits before liquidation
  async sizing(run7d, ownerId = this.config.ownerId) {
    const prefs = (ownerId && await db.getManualPrefs(ownerId).catch(() => null)) || {};
    const te = this.executor, c = this.config;
    const ownMargin = Number(c.autoMargin) > 0, ownLev = Number(c.autoLeverage) > 0;
    const panelMargin = ownMargin ? Number(c.autoMargin) : prefs.margin || te.maxPositionSize || 12;
    const panelLev = ownLev ? Number(c.autoLeverage) : prefs.leverage || te.defaultLeverage || 3;
    const leverage = Math.min(panelLev, AUTO_MAX_LEVERAGE);
    const fresh = runType(run7d) === 'fresh';
    const margin = this.config.halfOnFresh && fresh ? Math.round((panelMargin / 2) * 100) / 100 : panelMargin;
    // Margin saver (panel setting, default on): same position, exchange leverage raised as far as the plan SL allows
    const marginSaver = prefs.marginSaver !== false;
    const exchangeLev = marginSaver ? marginSaverLeverage(PUMP_RULES.slPct, { chosen: leverage }) : leverage;
    const position = margin * leverage;
    return { panelMargin, panelLev, margin, leverage, position, fresh, levCapped: leverage < panelLev, marginSaver, exchangeLev, locked: position / exchangeLev, ownMargin, ownLev };
  }

  async stats() {
    const source = this.executor.settingsKey;
    const { rows } = await db.query(
      `SELECT status, pnl_usd, realized_pnl, closed_at, symbol FROM trades
       WHERE source = $1 AND onchain_context->>'autoPump' = 'true'`,
      [source]
    );
    const today = new Date().toISOString().slice(0, 10);
    const closed = rows.filter(r => r.status === 'closed');
    const closedToday = closed.filter(r => r.closed_at && new Date(r.closed_at).toISOString().slice(0, 10) === today);
    // A trade's result = last close (pnl_usd) + TP partial closes already taken (realized_pnl), as everywhere else
    const tradePnl = (r) => parseFloat(r.pnl_usd || 0) + parseFloat(r.realized_pnl || 0);
    const pnl = (list) => list.reduce((s, r) => s + tradePnl(r), 0);
    return {
      open: rows.filter(r => r.status === 'open'),
      todayCount: closedToday.length,
      todayPnl: pnl(closedToday),
      allCount: closed.length,
      allWins: closed.filter(r => tradePnl(r) > 0).length,
      allPnl: pnl(closed),
    };
  }

  // Called when a pump signal reaches ✅ ENTER. info: { signalId, symbol, exchangeId, price, run7d, via }
  async onEnter(info) {
    return this.enterShort(info);
  }

  // Every minute: open auto trades (short or runner long) whose best move since entry reached beAtPct before TP1 get
  // their stop tightened to −beStopPct % (0 = entry). Only the stop moves — nothing closes, TPs stay. Live: the new stop
  // is placed on the exchange before the old one is cancelled (updateExchangeSL), and the DB follows only if the exchange took it.
  async checkBreakeven() {
    if (this.beRunning) return;
    this.beRunning = true;
    try {
      await this.load().catch(() => {});
      const at = Number(this.config.beAtPct) || 0;
      const stopPct = Math.max(0, Number(this.config.beStopPct ?? 5));
      const open = (await db.getOpenTrades(this.executor.settingsKey)).filter(t => t.onchain_context?.autoPump === true);
      for (const t of open) {
        const ny = isNyClose(t);   // 🗽 keeps the plan it was tested with
        if (!ny && !(at > 0)) continue;
        try { await this.breakevenOne(t, ny ? NY_PLAN.beAt : at, ny ? NY_PLAN.beStop : stopPct); } catch (e) { logger.warn(`Tighter-stop check ${t.symbol} #${t.id} failed: ${e.message}`); }
      }
    } finally {
      this.beRunning = false;
    }
  }

  async breakevenOne(t, at, stopPct = 0) {
    const entry = Number(t.entry_price), sl = Number(t.stop_loss), long = t.direction === 'long';
    if (!(entry > 0) || !(sl > 0) || t.hit_tp1) return;
    const target = long ? entry * (1 - stopPct / 100) : entry * (1 + stopPct / 100);
    if (long ? sl >= target : sl <= target) return; // already at or tighter than the new stop (moved by hand, etc.)
    const ex = this.executor.exchanges[t.exchange];
    if (!ex) return;
    const pair = `${t.symbol}/USDT:USDT`;
    // Best move since entry from 1m candles that start after the entry (so no pre-entry wick counts); kept per trade
    this.bePeak = this.bePeak || new Map();
    const seen = this.bePeak.get(t.id) || { best: -Infinity, next: Math.ceil(new Date(t.created_at).getTime() / 60000) * 60000 };
    for (let page = 0; page < 5 && seen.next < Date.now(); page++) {
      const candles = await ex.fetchOHLCV(pair, '1m', seen.next, 1000);
      if (!candles?.length) break;
      for (const c of candles) {
        if (c[0] < seen.next) continue;
        seen.best = Math.max(seen.best, long ? (c[2] / entry - 1) * 100 : (1 - c[3] / entry) * 100);
      }
      // The last candle is still forming: read it again next minute
      seen.next = candles[candles.length - 1][0];
      if (candles.length < 1000) break;
      seen.next += 60000;
    }
    this.bePeak.set(t.id, seen);
    if (seen.best < at) return;
    // Price must still be clear of the new stop, or it would fill straight away; the plan stop stays until then
    const price = (await ex.fetchTicker(pair)).last;
    const room = long ? (price / target - 1) * 100 : (1 - price / target) * 100;
    if (!(room >= 0.3)) return;
    const label = stopPct > 0 ? `−${stopPct}%` : 'entry';
    if (t.mode === 'live') {
      const ok = await this.executor.updateExchangeSL(t, target);
      if (ok !== true) {
        if (!seen.rejected) await this.tell(`🛡️ ⚠️ <b>${escapeHtml(t.symbol)}: stop → ${label} rejected by the exchange</b>\nThe old stop $${Number(sl).toPrecision(6)} is still in place. I'll try again next minute.`);
        seen.rejected = true;
        return;
      }
    }
    await db.updateTradeStopLoss(t.id, target);
    this.bePeak.delete(t.id);
    logger.info(`Tighter stop: ${t.symbol} #${t.id} ${t.direction} best +${seen.best.toFixed(2)}% → SL ${sl} → ${target} (${label}, ${t.mode})`);
    const p = (v) => Number(v).toPrecision(6);
    await this.tell(
      `🛡️ <b>${escapeHtml(t.symbol)} ${t.direction.toUpperCase()} — stop moved to ${label}</b>\n` +
      `It was +${seen.best.toFixed(1)}% in profit before TP1 → SL $${p(sl)} → <b>$${p(target)}</b> (${stopPct > 0 ? label + ' from entry' : 'entry'}).\n` +
      `<i>Nothing closed and the TPs are unchanged. If price comes back, it exits at ${stopPct > 0 ? label : 'entry (≈ fees only)'} instead of −${PUMP_RULES.slPct}%.</i>`
    );
  }

  // ── SWITCH: no-spot coins, decided at the signal by the 7-day run on closed 1h candles ──
  // 'long' (12–50%) | 'short' (50–switchShortTo %) | null (no trade, no channel post)
  switchShortTo() { return this.config.switchShortTo === 80 ? 80 : 100; }
  // Real switch trades allowed on this side? (/autopump 🟢 / 🔴 real switch buttons)
  switchSideLive(side) { return side === 'long' ? this.config.switchLiveLong !== false : this.config.switchLiveShort !== false; }
  switchSide(run7dClosed) { return switchSide(run7dClosed, this.switchShortTo()); }
  // Whether a new signal goes to the channel (/autopump 📣 buttons): pump shorts, switch longs, switch shorts
  postsToChannel(side, isSwitch) {
    if (!isSwitch) return this.config.channelExhaust !== false;
    return side === 'long' ? this.config.channelLongs !== false : this.config.channelShorts !== false;
  }

  // Long levels from an entry price (switch longs, real and paper; also the old runner screens)
  runnerLevels(entry) {
    const tpPcts = this.runnerTpPcts();
    return { side: 'long', tpPcts, slPct: RUNNER.slPct, tps: tpPcts.map(p => entry * (1 + p / 100)), stopLoss: entry * (1 - RUNNER.slPct / 100) };
  }

  // Channel / trade levels for a switch trade: long = the long plan, short = the auto short's own TPs (TP1 choice) and −8% stop
  switchLevels(entry, side) {
    if (side === 'long') return this.runnerLevels(entry);
    const tpPcts = this.tpPcts();
    return { side: 'short', tpPcts, slPct: PUMP_RULES.slPct, tps: tpPcts.map(p => entry * (1 - p / 100)), stopLoss: entry * (1 + PUMP_RULES.slPct / 100) };
  }

  // Switch trades' own size (switchMargin × switchLeverage, leverage capped like the short); 0 = the short's auto size
  // (full size, never "half on fresh"). side 'long': switchLongMargin / switchLongLeverage override each part when > 0
  // (0 = the switch size). Margin saver from the /trade panel.
  async switchSizing(ownerId = this.config.ownerId, side = null) {
    const prefs = (ownerId && await db.getManualPrefs(ownerId).catch(() => null)) || {};
    const c = this.config;
    const sameM = Number(c.switchMargin) === 0, sameL = Number(c.switchLeverage) === 0;
    const short = sameM || sameL ? await this.sizing(PUMP_RULES.extendedRunPct, ownerId) : null;
    let margin = sameM ? short.margin : Number(c.switchMargin) > 0 ? Number(c.switchMargin) : 30;
    let leverage = Math.min(sameL ? short.leverage : Number(c.switchLeverage) > 0 ? Number(c.switchLeverage) : 5, AUTO_MAX_LEVERAGE);
    const longM = Number(c.switchLongMargin) || 0, longL = Number(c.switchLongLeverage) || 0;
    if (side === 'long') {
      if (longM > 0) margin = longM;
      if (longL > 0) leverage = Math.min(longL, AUTO_MAX_LEVERAGE);
    }
    const marginSaver = prefs.marginSaver !== false;
    const exchangeLev = marginSaver ? marginSaverLeverage(PUMP_RULES.slPct, { chosen: leverage }) : leverage;
    const position = margin * leverage;
    return { margin, leverage, position, marginSaver, exchangeLev, locked: position / exchangeLev, sameM, sameL,
      longOwnM: side === 'long' && longM > 0, longOwnL: side === 'long' && longL > 0 };
  }

  // Paper switch lab for a no-spot signal: same side, size and levels as a real switch trade (no order)
  async switchAtSignal(info) {
    if (!this.switchLab) return null;
    try {
      await this.load().catch(e => logger.warn(`Auto-trade config reload failed, using memory: ${e.message}`));
      const c = this.config;
      if (c.switchTest === false) return { skipped: 'off' };
      const size = await this.switchSizing(c.ownerId, info.side || this.switchSide(info.run7dClosed)).catch(() => null);
      return await this.switchLab.maybeOpen(info, {
        position: size?.position || 150, longTp1: this.runnerTpPcts()[0], shortTp1: this.tpPcts()[0],
        beAt: Number(c.beAtPct) || 0, beStop: Math.max(0, Number(c.beStopPct ?? 5)), shortTo: this.switchShortTo(),
      });
    } catch (e) {
      logger.warn(`Switch lab ${info.symbol} failed: ${e.message}`);
      return null;
    }
  }

  // Real switch trade at the signal (switchLive + auto-trade ON). info: { signalId, symbol, exchangeId, price,
  // run7dClosed, side, via }. Same guards as the short: owner, market, keys, existing position, signal already
  // traded, max open, daily loss stop. Not paused by the BTC rule (the replay didn't use it).
  async switchTrade(info) {
    await this.load().catch(e => logger.warn(`Auto-trade config reload failed, using memory: ${e.message}`));
    const c = this.config;
    if (c.switchLive !== true) return { skipped: 'switch real trades off' };
    if (!this.switchSideLive(info.side)) {
      logger.info(`Switch ${info.side} ${info.symbol}: real switch ${info.side}s are off — paper lab only`);
      return { skipped: `switch real ${info.side}s off` };
    }
    if (!c.enabled) return { skipped: 'auto-trade off' };
    const key = `W:${info.signalId ?? info.symbol}`;
    if (this.busy.has(key)) return { skipped: 'in progress' };
    this.busy.add(key);
    const label = `${info.side.toUpperCase()}`;
    try {
      const block = await this.commonBlock(info) || (info.side === 'short' ? await this.crowdBlock(info, 'switch') || await this.squeezeBlock(info, 'switch') : null) || this.dayOffBlock('switch');
      if (block) {
        const reason = typeof block === 'string' ? block : block.reason;
        const lab = block.dayOff ? await this.recordDayOff(info, 'switch', info.side, block.day) : null;
        if (!block.silent && !lab?.opened) await this.tell(`🔀 <b>Switch ${label} not placed — ${escapeHtml(info.symbol)}</b>\n${escapeHtml(reason)}`);
        return { skipped: reason, dayOffLab: lab?.opened ?? null };
      }
      return await this.openSwitchTrade(info);
    } catch (e) {
      logger.error(`Switch trade ${info.symbol} failed: ${e.message}`);
      await this.tell(`🔀 ⚠️ <b>Switch ${label} failed — ${escapeHtml(info.symbol)}</b>\n${escapeHtml(e.message)}`);
      return { error: e.message };
    } finally {
      this.busy.delete(key);
    }
  }

  async openSwitchTrade(info) {
    const c = this.config, te = this.executor, side = info.side, S = side === 'short';
    const [size0, , a] = await Promise.all([this.switchSizing(c.ownerId, side), this.readCrowd(info), S ? this.aSetupFor(info, 'switch short') : null]);
    const size = this.boostSize(size0, a);
    const L = this.switchLevels(info.price, side);
    const trade = await te.openManualTrade({
      symbol: info.symbol, exchangeId: info.exchangeId, direction: side, mode: c.mode,
      entryPrice: info.price, positionSize: size.position, leverage: size.leverage, marginSaver: size.marginSaver,
      tp1: L.tps[0], tp2: L.tps[1], tp3: L.tps[2], tp4: L.tps[3], stopLoss: L.stopLoss, atr: null, rebaseOnFill: true,
      context: { margin: size.margin, exitStyle: 'tponly', autoPump: true, switchTrade: true, pumpSignalId: info.signalId ?? null,
        run7d: info.run7dClosed ?? null, via: info.via || 'signal', koreaShare: koreaPct(info.korea), crowd: crowdData(info.crowd),
        aSetup: aData(a), sizeMult: size.mult },
    });
    if (!trade) {
      await this.tell(`🔀 ⚠️ <b>Switch ${side.toUpperCase()} NOT placed — ${escapeHtml(info.symbol)}</b>\nThe executor skipped it (existing exchange position, minimum size, liquidity or price drift).`);
      return { skipped: 'executor declined' };
    }
    const p = (v) => Number(v).toPrecision(6);
    const fill = trade.entryPrice || info.price;
    const lev = trade.leverage || size.leverage;
    const pos = trade.positionSize || size.position;
    const tps = trade.stopLoss > 0 ? [trade.tp1, trade.tp2, trade.tp3, trade.tp4].map((v, i) => v || L.tps[i]) : L.tps;
    const sl = trade.stopLoss || L.stopLoss;
    await this.tell(
      `🔀 <b>AUTO-TRADE OPENED — ${escapeHtml(info.symbol)} ${side.toUpperCase()} (switch)</b>\n` +
      `${c.mode === 'live' ? '💰 LIVE' : '📝 PAPER'} · ${info.exchangeId.toUpperCase()} · no spot market · 7-day run +${(info.run7dClosed ?? 0).toFixed(0)}% ` +
      `(${S ? `50–${this.switchShortTo()}% → short` : '12–50% → long'})\n\n` +
      `💰 Entry: <b>$${p(fill)}</b>\n` +
      `💵 $${size.margin} × ${size.leverage}x = <b>$${pos.toFixed(2)}</b> position\n` +
      `🏦 Exchange: <b>${lev}x</b> → locks <b>$${(pos / lev).toFixed(2)}</b>${lev > size.leverage ? ` (margin saver · liq ≈ ${liquidationPct(lev).toFixed(1)}%)` : ''}${liqGuardNote(trade)}\n` +
      `🎯 ${L.tpPcts.map((t, i) => `TP${i + 1} $${p(tps[i])} (${S ? '−' : '+'}${t}%)`).join(' · ')}\n` +
      `🛑 SL $${p(sl)} (${S ? '+' : '−'}${L.slPct}%) → max loss ≈ -$${(pos * L.slPct / 100).toFixed(2)} · to entry at TP1\n` +
      koreaNote(info.korea) +
      crowdNote(info.crowd, { short: S, at: this.crowdAt('switch') }) +
      aNote(a, size.mult) +
      `🛡️ Exit: TPs only · manage or close in /mpositions`
    );
    logger.info(`Switch ${side} auto-trade opened: ${info.symbol} ${c.mode} $${size.margin} × ${lev}x`);
    return { opened: trade };
  }

  async enterShort(info) {
    // Always decide on the stored config, not this process's memory (another instance or a restart may have changed it)
    await this.load().catch(e => logger.warn(`Auto-trade config reload failed, using memory: ${e.message}`));
    const c = this.config;
    if (!c.enabled) {
      logger.info(`Pump auto-trade OFF — ${info.symbol} ENTER (${info.via}) not traded`);
      const to = c.ownerId ? [c.ownerId] : this.adminIds;
      const html = `🤖 ⚠️ <b>${escapeHtml(info.symbol)} said ✅ ENTER — NOT auto-traded</b>\n` +
        `Auto-trade is <b>OFF</b>. Send /autopump → ✅ Turn ON` +
        `${c.mode === 'live' ? ' → ✅ Yes, confirm (LIVE needs the confirm tap)' : ''}.`;
      for (const id of to) await this.notify(id, html).catch(e => logger.warn(`Auto-trade notify failed: ${e.message}`));
      return { skipped: 'disabled' };
    }
    const key = info.signalId ?? `${info.symbol}:${new Date().toISOString().slice(0, 10)}`;
    if (this.busy.has(key)) return { skipped: 'in progress' };
    this.busy.add(key);
    const coin = `S:${info.symbol}`;
    try {
      // A 🗽 NY-close short being placed on this coin right now: let it finish, so the open-position check below sees it
      for (let i = 0; i < 60 && this.busy.has(`N:${info.symbol}`); i++) await new Promise(r => setTimeout(r, 500));
      this.busy.add(coin);
      const block = await this.blockReason(info);
      if (block) {
        const reason = typeof block === 'string' ? block : block.reason;
        const lab = block.dayOff ? await this.recordDayOff(info, 'exhaust', 'short', block.day) : null;
        if (!block.silent && !lab?.opened) await this.tell(`🤖 <b>Auto-trade skipped — ${escapeHtml(info.symbol)}</b>\n${escapeHtml(reason)}`);
        return { skipped: reason, dayOffLab: lab?.opened ?? null };
      }
      if (c.weakSweep && info.via !== 'sweep' && await this.startSweepWait(info)) return { waiting: 'sweep' };
      return await this.open(info);
    } catch (e) {
      logger.error(`Pump auto-trade ${info.symbol} failed: ${e.message}`);
      await this.tell(`🤖 ⚠️ <b>Auto-trade failed — ${escapeHtml(info.symbol)}</b>\n${escapeHtml(e.message)}`);
      return { error: e.message };
    } finally {
      this.busy.delete(key);
      this.busy.delete(coin);
    }
  }

  // 🎯 WEAK sweep entry: called at ✅ ENTER after every skip rule passed. A WEAK signal starts a wait instead of the
  // short (checkSweeps opens it). → true when a wait started; false = trade now as usual (not WEAK, or no top read).
  async startSweepWait(info) {
    let pumpPct = info.pumpPct ?? null;
    if (pumpPct == null && info.signalId != null) {
      const { rows } = await db.query('SELECT pump_pct FROM pump_signals WHERE id = $1', [info.signalId]).catch(() => ({ rows: [] }));
      pumpPct = rows[0]?.pump_pct != null ? Number(rows[0].pump_pct) : null;
    }
    if (pumpPct == null || !(pumpPct < SWEEP.weakBelowPumpPct)) return false;
    const now = Date.now(), pair = `${info.symbol}/USDT:USDT`;
    const ex = this.executor?.exchanges?.[info.exchangeId];
    let top = null;
    try {
      const k = ex ? await ex.fetchOHLCV(pair, '5m', now - 24 * 3600000, 300) : null;
      if (Array.isArray(k) && k.length) top = Math.max(...k.map(x => Number(x[2])));
    } catch (e) { logger.warn(`Sweep entry ${info.symbol}: reading the 24h top failed: ${e.message}`); }
    const p = (v) => Number(v).toPrecision(6);
    if (!(top > 0)) {
      await this.tell(`🎯 <b>${escapeHtml(info.symbol)}</b>: WEAK signal, but its pump top could not be read — shorting at ✅ ENTER as usual.`);
      return false;
    }
    if (info.price > 0) top = Math.max(top, info.price);
    const w = {
      key: String(info.signalId ?? `${info.symbol}:${now}`), signalId: info.signalId ?? null, symbol: info.symbol, exchangeId: info.exchangeId,
      startedAt: now, top, pumpPct, status: 'waiting',
      // What enterShort needs again at the sweep (spot share measured at ENTER is kept; BTC, max open etc. are re-checked)
      info: { signalId: info.signalId ?? null, symbol: info.symbol, exchangeId: info.exchangeId, price: info.price, run7d: info.run7d ?? null,
        spot: info.spot, korea: info.korea ?? null, buyers: info.buyers ?? null, pumpPct, enterVia: info.via },
    };
    this.sweeps.set(w.key, w);
    await this.saveSweep(w);
    await this.tell(`🎯 <b>${escapeHtml(info.symbol)} — WEAK signal, waiting for a sweep</b>\n` +
      `Pump +${pumpPct.toFixed(1)}% (WEAK: under ${SWEEP.weakBelowPumpPct}%) said ✅ ENTER at $${p(info.price)} — <b>not shorted yet</b>.\n` +
      `Shorts once price pushes above the top <b>$${p(top)}</b> and a 5-minute candle closes back under it, within ${SWEEP.waitMin / 60}h. No sweep → no trade.`);
    logger.info(`Pump auto-trade ${info.symbol}: WEAK (+${pumpPct.toFixed(1)}%) → waiting for a sweep of ${top}`);
    return true;
  }

  async saveSweep(w) {
    if (w.signalId == null) return;
    await db.saveSweepWait(w.signalId, w).catch(e => logger.warn(`Saving sweep wait ${w.symbol} failed: ${e.message}`));
  }

  async finishSweep(w, outcome) {
    this.sweeps.delete(w.key);
    w.status = 'done';
    w.outcome = outcome;
    await this.saveSweep(w);
  }

  // After a restart: waits still running (the sweep is checked on the candles since each wait started)
  async restoreSweeps() {
    const rows = await db.getActiveSweepWaits(PUMP_RULES.followUpMaxMin + SWEEP.waitMin + 60);
    for (const r of rows) if (r.sweep_state?.key) this.sweeps.set(r.sweep_state.key, r.sweep_state);
    if (this.sweeps.size) logger.info(`Restored ${this.sweeps.size} sweep wait(s): ${[...this.sweeps.values()].map(w => w.symbol).join(', ')}`);
  }

  // Every minute: each 🎯 wait → short on the sweep, or give up after SWEEP.waitMin
  async checkSweeps() {
    if (this.sweepRunning || !this.sweeps.size) return;
    this.sweepRunning = true;
    try {
      for (const w of [...this.sweeps.values()]) {
        try { await this.checkSweep(w); } catch (e) { logger.warn(`Sweep entry ${w.symbol} check failed: ${e.message}`); }
      }
    } finally {
      this.sweepRunning = false;
    }
  }

  async checkSweep(w, now = Date.now()) {
    const ex = this.executor?.exchanges?.[w.exchangeId], pair = `${w.symbol}/USDT:USDT`;
    const p = (v) => Number(v).toPrecision(6);
    const maxCandles = SWEEP.waitMin / 5;
    let candles = null;
    if (ex) {
      const k = await ex.fetchOHLCV(pair, '5m', w.startedAt - FIVE_MIN, maxCandles + 4).catch(e => { logger.warn(`Sweep entry ${w.symbol}: candles failed: ${e.message}`); return null; });
      // Closed candles that end after the wait started (the one running at ✅ ENTER counts: its earlier high is ≤ the top)
      if (Array.isArray(k)) candles = k.filter(x => x[0] + FIVE_MIN > w.startedAt && x[0] + FIVE_MIN <= now).slice(0, maxCandles).map(x => ({ t: x[0], h: Number(x[2]), c: Number(x[4]) }));
    }
    const priceNow = async () => { const tk = ex ? await ex.fetchTicker(pair).catch(() => null) : null; return Number(tk?.last) > 0 ? Number(tk.last) : null; };
    if (candles) {
      const r = sweepScan(candles, w.top);
      if (r.kind === 'enter') {
        const closedAt = candles[r.index].t + FIVE_MIN;
        await this.finishSweep(w, now - closedAt > SWEEP.lateMin * 60000 ? 'missed' : 'swept');
        if (w.outcome === 'missed') {
          await this.tell(`🎯 <b>${escapeHtml(w.symbol)} — sweep missed</b>\nThe sweep closed back under the top at ${new Date(closedAt).toISOString().slice(11, 16)} UTC while the bot was down — not traded this late.`);
          return;
        }
        const price = (await priceNow()) || r.price;
        const sweep = { top: +r.top, sweepHigh: +r.sweepHigh, close: +r.price, enterPrice: w.info.price, waitedMin: Math.round((closedAt - w.startedAt) / 60000) };
        await this.tell(`🎯 <b>${escapeHtml(w.symbol)} — sweep done</b>\nPushed to $${p(r.sweepHigh)} above the top $${p(r.top)}, then a 5-minute close at $${p(r.price)} back under it → shorting now.`);
        await this.enterShort({ ...w.info, price, via: 'sweep', sweep });
        return;
      }
      if (candles.length < maxCandles && now - w.startedAt <= (SWEEP.waitMin + 30) * 60000) return;
    } else if (now - w.startedAt <= (SWEEP.waitMin + 30) * 60000) return;
    await this.finishSweep(w, 'expired');
    const last = await priceNow();
    const move = last && w.info.price ? (last / w.info.price - 1) * 100 : null;
    await this.tell(`⌛ <b>${escapeHtml(w.symbol)} — no sweep within ${SWEEP.waitMin / 60}h, not traded</b>\n` +
      `Price didn't push above $${p(w.top)} and close back under it.` +
      (move != null ? ` ✅ ENTER was $${p(w.info.price)}, now $${p(last)} (${move >= 0 ? '+' : ''}${move.toFixed(1)}%).` : ''));
  }

  async blockReason(info) {
    const common = await this.commonBlock(info);
    if (common) return common;
    const c = this.config;

    // Falling BTC: pump shorts lost money (June crash), squeezes keep running
    if (c.btcPausePct > 0) {
      const btc7d = await this.measureBtc(168).catch(() => null);
      if (btc7d == null) return `BTC 7-day change could not be measured, so the BTC pause can't be checked — skipped to be safe.`;
      info.btc7d = btc7d;
      if (btc7d < -c.btcPausePct) return `BTC pause: BTC is ${btc7d.toFixed(1)}% over 7 days (pause below −${c.btcPausePct}%, change it in /autopump).`;
    }

    // Spot-led pumps (real spot buying behind the move) kept running in the 30-day replay — skip them
    if (c.maxSpotSharePct > 0) {
      if (info.spot === undefined) info.spot = await this.measureSpot(info.symbol).catch(() => null);
      const verdict = spotVerdict(info.spot, c.maxSpotSharePct);
      if (verdict === 'spot_led') return `Spot-led pump: spot share ${info.spot.pct.toFixed(1)}% is above your ${c.maxSpotSharePct}% limit (change it in /autopump).`;
      if (verdict === 'unknown') return `Spot share could not be measured, so the ${c.maxSpotSharePct}% spot-share rule can't be checked — skipped to be safe.`;
    }
    if (c.skipNoSpot) {
      if (info.spot === undefined) info.spot = await this.measureSpot(info.symbol).catch(() => null);
      if (!info.spot) return `Spot market could not be checked, so the no-spot rule can't be applied — skipped to be safe.`;
      if (!info.spot.hasSpot) return `No spot market on Binance or Bybit — no-spot coins are set to skip (change it in /autopump).`;
    }
    const crowd = await this.crowdBlock(info, 'exhaust');
    if (crowd) return crowd;
    const skip = await this.squeezeBlock(info, 'exhaust') || await this.weakFundingBlock(info);
    if (skip) return skip;
    // Day off last: everything else passed, so this is a trade that would have opened (→ day-off lab).
    // The replay passes the entry time in replayAt.
    return this.dayOffBlock('exhaust', info.replayAt ?? Date.now());
  }

  // Crowd skip on for this kind of short ('exhaust' | 'switch')? → its level, else 0
  crowdSkipFor(kind) {
    const at = Number(this.config.crowdSkipAt) || 0;
    if (!(at > 0)) return 0;
    return this.config.crowdScope === 'switch' && kind !== 'switch' ? 0 : at;
  }
  // Threshold shown in DMs: the skip level when it covers this kind, else the warning level
  crowdAt(kind) { return this.crowdSkipFor(kind) || CROWD_WARN_AT; }
  // Current setting in words, and the preset it matches (if any)
  crowdPreset() {
    const at = Number(this.config.crowdSkipAt) || 0, scope = this.config.crowdScope === 'switch' ? 'switch' : 'all';
    return CROWD_PRESETS.find(p => p.at === at && (at === 0 || p.scope === scope)) || null;
  }
  crowdLabel() {
    const at = Number(this.config.crowdSkipAt) || 0;
    if (!(at > 0)) return 'OFF';
    return `${this.config.crowdScope === 'switch' ? '🔀 switch shorts' : '🔥🔀 all shorts'} ≥ ${at}`;
  }

  // ⭐ size multiplier in force (1 = off)
  aMult() { const m = Number(this.config.aSizeMult); return A_SIZE_MULTS.includes(m) ? m : 1; }

  // ⭐ check for this trade. Exhaust: signal price + funding from the signal row (or info.signalPrice / signalFunding);
  // switch short: Bybit retail now (or info.bybitRetail from the signal). Never throws; no data → not ⭐.
  async aSetupFor(info, kind) {
    try {
      if (kind === 'exhaust') {
        let sp = info.signalPrice, fr = info.signalFunding;
        if ((sp == null || fr == null) && info.signalId != null) {
          const { rows } = await db.query('SELECT price, funding_rate FROM pump_signals WHERE id = $1', [info.signalId]);
          if (rows[0]) { sp = sp ?? (rows[0].price != null ? Number(rows[0].price) : null); fr = fr ?? (rows[0].funding_rate != null ? Number(rows[0].funding_rate) : null); }
        }
        return aSetupExhaust({ fundingFrac: fr, signalPrice: sp, price: info.price });
      }
      if (kind === 'switch short') {
        const by = info.bybitRetail !== undefined ? info.bybitRetail : await this.measureBybitRetail(info.symbol).catch(() => null);
        return aSetupSwitchShort(by);
      }
    } catch (e) { logger.warn(`A-setup check ${info.symbol} failed: ${e.message}`); }
    return null;
  }

  // Bigger margin on a ⭐ trade (same leverage, so the exchange locks more and the −8% stop loses more)
  boostSize(size, a) {
    const m = this.aMult();
    if (!(a?.ok) || m <= 1) return { ...size, mult: 1 };
    const margin = Math.round(size.margin * m * 100) / 100, position = margin * size.leverage;
    return { ...size, margin, position, locked: position / size.exchangeLev, mult: m };
  }

  // Whales / retail at this moment, measured once per trade attempt (info.crowd); a failed call leaves null (no block)
  async readCrowd(info) {
    if (info.crowd === undefined) info.crowd = await this.measureCrowd(info.symbol).catch(() => null);
    return info.crowd;
  }

  // Crowd skip (shorts only; kind 'exhaust' | 'switch'): skip when Binance whales AND retail are both ≥ the level and the
  // setting covers this kind. Off, not covered, or no data → null.
  async crowdBlock(info, kind) {
    const at = this.crowdSkipFor(kind);
    if (!(at > 0)) return null;
    const cr = await this.readCrowd(info);
    if (!isCrowded(cr, at)) return null;
    return `Crowd skip (${this.crowdLabel()}): whales ${cr.w.toFixed(2)} and retail ${cr.g.toFixed(2)} on Binance are both heavily long. Change it in /autopump → 🐋.`;
  }

  // 🚫 Squeeze risk on this kind of short ('exhaust' | 'switch'): whales long, retail short. Off or no data → null.
  async squeezeBlock(info, kind) {
    if ((kind === 'switch' ? this.config.skipSqueezeSwitch : this.config.skipSqueezeExhaust) !== true) return null;
    const cr = await this.readCrowd(info);
    if (!isSqueezeRisk(cr)) return null;
    return `Squeeze skip: whales ${cr.w.toFixed(2)} are long and retail ${cr.g.toFixed(2)} is short on Binance. Change it in /autopump → 🚫.`;
  }

  // 🚫 WEAK pump short with funding above neutral at the signal. Off or no data → null.
  async weakFundingBlock(info) {
    if (this.config.skipWeakFunding !== true) return null;
    let pumpPct = info.pumpPct ?? null, fr = info.signalFunding ?? null;
    if ((pumpPct == null || fr == null) && info.signalId != null) {
      const { rows } = await db.query('SELECT pump_pct, funding_rate FROM pump_signals WHERE id = $1', [info.signalId]).catch(() => ({ rows: [] }));
      if (rows[0]) {
        pumpPct = pumpPct ?? (rows[0].pump_pct != null ? Number(rows[0].pump_pct) : null);
        fr = fr ?? (rows[0].funding_rate != null ? Number(rows[0].funding_rate) : null);
      }
    }
    if (!isWeakHotFunding(pumpPct, fr)) return null;
    return `WEAK + funding skip: pump +${pumpPct.toFixed(0)}% with funding ${(fr * 100).toFixed(4)}% at the signal. Change it in /autopump → 🚫.`;
  }

  // Guards shared by the short and the runner long: owner, market, keys, existing position, signal already traded
  // (so a long never opens against a short on the same signal), max open, daily loss stop, minimum margin
  async commonBlock(info) {
    const c = this.config, te = this.executor;
    if (!c.ownerId) return 'No owner set — turn auto-trade on from /autopump.';
    const ex = te.exchanges[info.exchangeId];
    if (!ex?.markets?.[`${info.symbol}/USDT:USDT`]) return `${info.exchangeId} has no ${info.symbol}/USDT perpetual.`;
    // The scanner already leaves these out; this also covers signals logged before that, or another exchange's label
    if (isTradFiMarket(ex.markets[`${info.symbol}/USDT:USDT`])) return `${info.symbol} is a stock/ETF/commodity/FX perp on ${info.exchangeId}, not a coin — the pump rules were only tested on crypto.`;
    if (c.mode === 'live' && (!ex.apiKey || !ex.secret)) return `LIVE mode but no API keys for ${info.exchangeId} — not falling back to paper.`;

    const open = await db.getOpenTrades(te.settingsKey);
    // Only a real conflict blocks: a live position, or an auto/manual trade on the coin. The onchain scanner's own
    // paper trades share this executor but are separate rows with no exchange order (ERA 18 Oct was missed this way).
    // A live entry still checks the exchange for an existing position before ordering.
    const clash = open.find(t => t.symbol === info.symbol && (t.mode === 'live' || t.onchain_context?.manual === true));
    if (clash) return `Already have an open ${info.symbol} ${clash.mode} position.`;
    if (info.signalId != null) {
      const { rows } = await db.query(
        `SELECT 1 FROM trades WHERE source = $1 AND onchain_context->>'pumpSignalId' = $2 LIMIT 1`,
        [te.settingsKey, String(info.signalId)]
      );
      if (rows.length) return 'This signal was already auto-traded.';
    }
    const autoOpen = open.filter(t => t.onchain_context?.autoPump === true).length;
    if (autoOpen >= c.maxOpen) return `Max open auto trades reached (${autoOpen}/${c.maxOpen}).`;

    if (c.dailyLossUsd > 0) {
      const s = await this.stats();
      if (s.todayPnl <= -c.dailyLossUsd) {
        const today = new Date().toISOString().slice(0, 10);
        // Announce the daily stop once; later skips that day stay silent
        if (this.dailyStopNotified === today) return { reason: 'Daily loss stop already hit.', silent: true };
        this.dailyStopNotified = today;
        return `Daily loss stop hit: $${s.todayPnl.toFixed(2)} today (limit -$${c.dailyLossUsd}). No more auto trades until 00:00 UTC.`;
      }
    }
    const size = await this.sizing(info.run7d);
    if (!(size.margin >= 1)) return `Margin $${size.margin} is below the $1 minimum.`;
    return null;
  }

  // Targets for auto-trades: the plan with the chosen TP1 (anything not on the list falls back to the plan)
  tpPcts() {
    const tp1 = AUTO_TP1_PCTS.includes(this.config.tp1Pct) ? this.config.tp1Pct : PLAN_TP_PCTS[0];
    return [tp1, ...PLAN_TP_PCTS.slice(1)];
  }

  // Targets for switch longs: the long plan with the long's own TP1 choice
  runnerTpPcts() {
    const tp1 = AUTO_TP1_PCTS.includes(this.config.runnerTp1Pct) ? this.config.runnerTp1Pct : RUNNER.tpPcts[0];
    return [tp1, ...RUNNER.tpPcts.slice(1)];
  }

  async open(info) {
    const c = this.config, te = this.executor;
    const [size0, , a] = await Promise.all([this.sizing(info.run7d), this.readCrowd(info), this.aSetupFor(info, 'exhaust')]);
    const size = this.boostSize(size0, a);
    const entry = info.price;
    const L = channelLevels(entry);
    const tpPcts = this.tpPcts();
    const tps = tpPcts.map(p => entry * (1 - p / 100));
    const trade = await te.openManualTrade({
      symbol: info.symbol, exchangeId: info.exchangeId, direction: 'short', mode: c.mode,
      entryPrice: entry, positionSize: size.position, leverage: size.leverage, marginSaver: size.marginSaver,
      tp1: tps[0], tp2: tps[1], tp3: tps[2], tp4: tps[3], stopLoss: L.stopLoss, atr: null, rebaseOnFill: true,
      context: { margin: size.margin, exitStyle: 'tponly', autoPump: true, pumpSignalId: info.signalId ?? null, run7d: info.run7d ?? null, via: info.via, koreaShare: koreaPct(info.korea), buyers: buyersData(info.buyers), crowd: crowdData(info.crowd),
        aSetup: aData(a), sizeMult: size.mult, ...(info.sweep ? { sweep: info.sweep } : {}) },
    });
    if (!trade) {
      await this.tell(`🤖 ⚠️ <b>Auto-trade NOT placed — ${escapeHtml(info.symbol)}</b>\nThe executor skipped it (existing exchange position, minimum size, liquidity or price drift). Check the bot notification for the reason.`);
      return { skipped: 'executor declined' };
    }
    const p = (v) => Number(v).toPrecision(6);
    const fill = trade.entryPrice || entry;
    const lev = trade.leverage || size.leverage;
    const pos = trade.positionSize || size.position;
    // Live levels follow the real fill (rebaseOnFill)
    if (trade.stopLoss > 0) tps.splice(0, 4, ...[trade.tp1, trade.tp2, trade.tp3, trade.tp4].map((v, i) => v || tps[i]));
    const sl = trade.stopLoss || L.stopLoss;
    await this.tell(
      `🤖 <b>AUTO-TRADE OPENED — ${escapeHtml(info.symbol)} SHORT</b>\n` +
      `${c.mode === 'live' ? '💰 LIVE' : '📝 PAPER'} · ${info.exchangeId.toUpperCase()} · from ${info.via === 'sweep' ? `🎯 sweep entry (✅ ENTER was $${p(info.sweep?.enterPrice)}, waited ${info.sweep?.waitedMin ?? '?'} min)` : info.via === 'follow-up' ? 'follow-up ✅ ENTER' : 'signal ✅ ENTER'}\n\n` +
      `💰 Entry: <b>$${p(fill)}</b>\n` +
      `💵 $${size.margin} × ${size.leverage}x = <b>$${pos.toFixed(2)}</b> position${size.fresh && c.halfOnFresh ? ' · 🟠 half size (fresh breakout)' : ''}${size.levCapped ? ` · leverage capped ${size.panelLev}x → ${size.leverage}x` : ''}\n` +
      `🏦 Exchange: <b>${lev}x</b> → locks <b>$${(pos / lev).toFixed(2)}</b>${lev > size.leverage ? ` (margin saver · liq ≈ ${liquidationPct(lev).toFixed(1)}%)` : ''}${liqGuardNote(trade)}\n` +
      `🎯 TP1 $${p(tps[0])} (−${tpPcts[0]}%) · TP2 $${p(tps[1])} · TP3 $${p(tps[2])} · TP4 $${p(tps[3])}\n` +
      `🛑 SL $${p(sl)} (+${PUMP_RULES.slPct}%) → max loss ≈ -$${(pos * PUMP_RULES.slPct / 100).toFixed(2)}\n` +
      `${c.maxSpotSharePct > 0 && info.spot ? `🧪 Spot share: ${info.spot.hasSpot ? `${info.spot.pct.toFixed(1)}%` : 'no spot market'} (limit ${c.maxSpotSharePct}%)\n` : ''}` +
      `${info.btc7d != null ? `₿ BTC 7d: ${info.btc7d >= 0 ? '+' : ''}${info.btc7d.toFixed(1)}% (pause below −${c.btcPausePct}%)\n` : ''}` +
      koreaNote(info.korea) +
      buyersNote(info.buyers) +
      crowdNote(info.crowd, { short: true, at: this.crowdAt('exhaust') }) +
      aNote(a, size.mult) +
      `🛡️ Exit: TPs only · manage or close in /mpositions`
    );
    logger.info(`Pump auto-trade opened: ${info.symbol} ${c.mode} $${size.margin} × ${lev}x via ${info.via}`);
    return { opened: trade };
  }

  // ── 🗽 NY-CLOSE: the lab's paper shorts as real auto trades (nyCloseLive) ──
  async nyCloseSizing(ownerId = this.config.ownerId) {
    const prefs = (ownerId && await db.getManualPrefs(ownerId).catch(() => null)) || {}, c = this.config;
    const margin = Number(c.nyCloseMargin) > 0 ? Number(c.nyCloseMargin) : DEFAULTS.nyCloseMargin;
    const leverage = Math.min(Number(c.nyCloseLeverage) > 0 ? Number(c.nyCloseLeverage) : DEFAULTS.nyCloseLeverage, AUTO_MAX_LEVERAGE);
    const marginSaver = prefs.marginSaver !== false;
    const exchangeLev = marginSaver ? marginSaverLeverage(NY_PLAN.slPct, { chosen: leverage }) : leverage;
    const position = margin * leverage;
    return { margin, leverage, position, marginSaver, exchangeLev, locked: position / exchangeLev };
  }

  // Called by the lab after its daily check, one coin at a time. info: { day, signalId, symbol, exchangeId, price, zone }.
  // Guards: auto-trade ON, owner, market, keys, no open position on the coin, max open, daily loss stop. Left out on purpose,
  // as in the test: days off, spot share, BTC pause, crowd / squeeze / WEAK skips, and "signal already traded" (a signal
  // auto shorted earlier and was stopped on still counts).
  async enterNyClose(info) {
    await this.load().catch(e => logger.warn(`Auto-trade config reload failed, using memory: ${e.message}`));
    const c = this.config;
    if (c.nyCloseLive !== true) return { skipped: 'NY-close real trades off' };
    const name = escapeHtml(info.symbol), key = `N:${info.symbol}`;
    if (this.busy.has(key)) return { skipped: 'in progress' };
    this.busy.add(key);
    try {
      for (let i = 0; i < 60 && this.busy.has(`S:${info.symbol}`); i++) await new Promise(r => setTimeout(r, 500));
      let reason = null;
      if (this.busy.has(`S:${info.symbol}`)) reason = 'Another auto trade on this coin is still being placed.';
      else if (!c.enabled) reason = 'Auto-trade is OFF (turn it on in /autopump).';
      else {
        const { rows } = await db.query(
          `SELECT 1 FROM trades WHERE source = $1 AND symbol = $2 AND onchain_context->>'nyCloseDay' = $3 LIMIT 1`,
          [this.executor.settingsKey, info.symbol, info.day]);
        if (rows.length) return { skipped: 'already traded for this New York day' };
        const block = await this.commonBlock({ symbol: info.symbol, exchangeId: info.exchangeId });
        reason = block ? (typeof block === 'string' ? block : block.reason) : null;
      }
      if (reason) {
        await this.tell(`🗽 <b>NY-close short not placed — ${name}</b>\n${escapeHtml(reason)}\n<i>The paper lab still tracks it.</i>`);
        return { skipped: reason };
      }
      return await this.openNyClose(info);
    } catch (e) {
      logger.error(`NY-close trade ${info.symbol} failed: ${e.message}`);
      await this.tell(`🗽 ⚠️ <b>NY-close short failed — ${name}</b>\n${escapeHtml(e.message)}`);
      return { error: e.message };
    } finally {
      this.busy.delete(key);
    }
  }

  async openNyClose(info) {
    const c = this.config, size = await this.nyCloseSizing(), E = info.price;
    const tps = NY_PLAN.tpPcts.map(t => E * (1 - t / 100)), stop = E * (1 + NY_PLAN.slPct / 100);
    const trade = await this.executor.openManualTrade({
      symbol: info.symbol, exchangeId: info.exchangeId, direction: 'short', mode: c.mode,
      entryPrice: E, positionSize: size.position, leverage: size.leverage, marginSaver: size.marginSaver,
      tp1: tps[0], tp2: tps[1], tp3: tps[2], tp4: tps[3], stopLoss: stop, atr: null, rebaseOnFill: true,
      // nySignalId, not pumpSignalId: that one means "auto traded this signal at ENTER"
      context: { margin: size.margin, exitStyle: 'tponly', autoPump: true, nyClose: true, nyCloseDay: info.day, nySignalId: info.signalId ?? null, via: 'ny-close', sizeMult: 1 },
    });
    if (!trade) {
      await this.tell(`🗽 ⚠️ <b>NY-close short NOT placed — ${escapeHtml(info.symbol)}</b>\nThe executor skipped it (existing exchange position, minimum size, liquidity or price drift). Check the bot notification for the reason.`);
      return { skipped: 'executor declined' };
    }
    const p = (v) => Number(v).toPrecision(6), lev = trade.leverage || size.leverage, pos = trade.positionSize || size.position;
    const tp = [trade.tp1, trade.tp2, trade.tp3, trade.tp4].map((v, i) => v || tps[i]);
    await this.tell(
      `🗽 <b>AUTO-TRADE OPENED — ${escapeHtml(info.symbol)} SHORT (NY close)</b>\n` +
      `${c.mode === 'live' ? '💰 LIVE' : '📝 PAPER'} · ${info.exchangeId.toUpperCase()} · under the 15m order block $${p(info.zone.bot)}–$${p(info.zone.top)}\n\n` +
      `💰 Entry: <b>$${p(trade.entryPrice || E)}</b>\n` +
      `💵 $${size.margin} × ${size.leverage}x = <b>$${pos.toFixed(2)}</b> position\n` +
      `🏦 Exchange: <b>${lev}x</b> → locks <b>$${(pos / lev).toFixed(2)}</b>${liqGuardNote(trade)}\n` +
      `🎯 ${NY_PLAN.tpPcts.map((t, i) => `TP${i + 1} $${p(tp[i])} (−${t}%)`).join(' · ')}\n` +
      `🛑 SL $${p(trade.stopLoss || stop)} (+${NY_PLAN.slPct}%) → max loss ≈ -$${(pos * NY_PLAN.slPct / 100).toFixed(2)} · +${NY_PLAN.beStop}% once ${NY_PLAN.beAt}% in profit · to entry at TP1\n` +
      `⏰ Closes after 48h · manage or close in /mpositions`);
    logger.info(`NY-close auto-trade opened: ${info.symbol} ${c.mode} $${size.margin} × ${lev}x`);
    return { opened: trade };
  }

  // Every minute: 🗽 trades older than 48h are closed at market, as in the test (the executor's own age limit skips manual-
  // style trades). Live: booked only after the exchange confirms the position is gone; otherwise the stop is put back and
  // the close is tried again next minute. Works with auto-trade or the 🗽 switch turned off: open trades keep their plan.
  async checkNyCloseAge(now = Date.now()) {
    if (this.nyAgeRunning) return;
    this.nyAgeRunning = true;
    try {
      const open = (await db.getOpenTrades(this.executor.settingsKey)).filter(t => isNyClose(t) && now - new Date(t.created_at).getTime() >= NY_PLAN.maxHoldMs);
      for (const t of open) {
        try { await this.closeNyClose(t); } catch (e) { logger.warn(`NY-close 48h close ${t.symbol} #${t.id} failed, trying again: ${e.message}`); }
      }
    } finally { this.nyAgeRunning = false; }
  }

  async closeNyClose(row) {
    const te = this.executor, locks = (te._tradeLocks ||= new Set());
    if (locks.has(row.id)) return;
    locks.add(row.id);
    let booked = false;
    try {
      for (let i = 0; i < 40 && te._checkingId === row.id; i++) await new Promise(r => setTimeout(r, 500));
      const { rows } = await db.query("SELECT * FROM trades WHERE id = $1 AND status = 'open'", [row.id]);
      const t = rows[0];
      if (!t) { booked = true; return; }
      const ex = te.exchanges[t.exchange], pair = `${t.symbol}/USDT:USDT`, live = t.mode === 'live';
      if (!ex) throw new Error(`${t.exchange} not available`);
      const closing = (this.nyClosing ||= new Map()), seen = closing.get(t.id) || { fill: null, tried: false, told: false };
      const held = async () => (await te._fetchPositions(ex, t.exchange, [pair])).some(x => Math.abs(parseFloat(x.contracts || 0)) > 0);
      if (live) {
        if (await held()) {
          seen.tried = true; closing.set(t.id, seen);
          const fill = await te.closeExchangePosition(t);
          if (fill > 0) seen.fill = fill;
          if (await held()) {
            // The close cancels the resting orders first: put the stop back before trying again
            if (Number(t.stop_loss) > 0) await te.updateExchangeSL(t, Number(t.stop_loss));
            if (!seen.told) await this.tell(`🗽 🚨 <b>${escapeHtml(t.symbol)}: the 48h close did not go through</b>\nThe position is still open on ${escapeHtml(t.exchange)}. I'm trying again every minute — check it on the exchange.`);
            seen.told = true;
            return;
          }
        } else if (!seen.tried) return;   // gone before we closed it (stop or TP filled): the minute check books that
      }
      const price = seen.fill || (await ex.fetchTicker(pair)).last;
      if (!(price > 0)) throw new Error('no price');
      const entry = Number(t.entry_price), size = Number(t.position_size) || 0;
      const pct = (1 - price / entry) * 100, pnl = pct / 100 * size - (live ? size * NY_PLAN.feePct / 100 : 0);
      await db.closeTrade(t.id, price, pct, pnl, 'expired');
      booked = true;
      closing.delete(t.id);
      if (live) {   // a stop put back by an earlier failed try must not stay on the book
        await ex.cancelAllOrders(pair).catch(() => {});
        if (t.exchange === 'binance') await te._binanceCancelAlgoOrders(ex, ex.market(pair).id).catch(() => {});
      }
      te.dailyPnL += pnl;
      if (!live) te.paperBalance += size + pnl;
      te.saveConfig();
      const total = pnl + (Number(t.realized_pnl) || 0);
      await this.tell(`🗽 ⏰ <b>${escapeHtml(t.symbol)} SHORT closed after 48h</b> (${live ? '💰 LIVE' : '📝 PAPER'})\n$${entry.toPrecision(6)} → $${Number(price).toPrecision(6)} · result <b>${total >= 0 ? '+' : '-'}$${Math.abs(total).toFixed(2)}</b>`);
      logger.info(`NY-close ${t.symbol} #${t.id} closed after 48h @ ${price}: ${total.toFixed(2)}`);
    } finally {
      // A booked trade stays locked: a minute check that read the open list earlier must not touch it again
      if (!booked) locks.delete(row.id);
    }
  }

  // Result of the real 🗽 trades for the lab screen
  async nyCloseStats() {
    const { rows } = await db.query(
      `SELECT symbol, mode, status, pnl_usd, realized_pnl FROM trades WHERE source = $1 AND onchain_context->>'nyClose' = 'true'`, [this.executor.settingsKey]);
    const val = (r) => Number(r.pnl_usd || 0) + Number(r.realized_pnl || 0), closed = rows.filter(r => r.status === 'closed');
    return { closed: closed.length, wins: closed.filter(r => val(r) > 0).length, pnl: closed.reduce((a, r) => a + val(r), 0), open: rows.filter(r => r.status === 'open') };
  }

  async tell(html) {
    if (!this.config.ownerId) return;
    try { await this.notify(this.config.ownerId, html); } catch (e) { logger.warn(`Auto-trade notify failed: ${e.message}`); }
  }
}

module.exports = { PumpAutoTrader, NY_PLAN, NYC_MARGINS, NYC_LEVERAGES, SKIP_RULES, isSqueezeRisk, isWeakHotFunding, SWEEP, sweepScan, DAY_NAMES, PLAN_TP_PCTS, AUTO_TP1_PCTS, AUTO_BTC_PAUSE_PCTS, AUTO_CROWD_AT, CROWD_PRESETS, CROWD_SCOPES, A_SIZE_MULTS, aSetupExhaust, aSetupSwitchShort, BE_AT_PCTS, BE_STOP_PCTS, BE_DEFAULT, AUTO_MAX_LEVERAGE, AUTO_MARGINS, AUTO_LEVERAGES, SWITCH_MARGINS, SWITCH_LEVERAGES, SWITCH_LONG_MARGINS, SWITCH_LONG_LEVERAGES };
