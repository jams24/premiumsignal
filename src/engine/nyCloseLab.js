const logger = require('../utils/logger');
const db = require('../db/database');
const SMC = require('../web/smcEngine');
const { escapeHtml } = require('../utils/formatting');
const { PumpSwitchPaper, stepSwitch, pnlUsd } = require('./pumpSwitchPaper');

// 🗽 PAPER lab: short pump coins at the New York close (16:00, every day) when a 15m order block above price held.
// The user's idea (30 Dec 2026), tested as written before the results. A coin counts when
//   1. it had a 🔥 pump-short signal (spot market) in the 24h before the close, traded or skipped;
//   2. a 15m supply order block (the desk's smcEngine) is 0–24h old, not closed above, its bottom ≤ 10% above price;
//   3. a 15m candle touched that block in the last 6.5h (the New York session) and price is back under it at 16:00.
// Short with the replay's fixed plan. Average per trade after fees and real funding: Dec–May +0.52% (293 trades),
// Jun–18 Oct +1.46% (223), 19 Oct–28 Dec on the bot's own signals +3.12% (34); shorting every such coin +0.33 / +0.21 /
// +1.09. Small and uneven (Apr, May 2026 lost). No-spot switch shorts were ≈ 0, so they are left out.
// Jun–Nov 2025, rebuilt later and never used for the rule: +1.37% (280).
// Own tables, public market data only, never through a TradeExecutor: no orders, no channel post, not in max open or the
// daily stop. onOpened hands each new paper short to PumpAutoTrader.enterNyClose, which trades it only when 🗽 real is on. The plan and size are fixed (not /autopump's), so later settings changes can't blur the comparison.
const M = 60000, H = 3600000, Q = 15 * M;
const RULES = {
  closeMin: 16 * 60,          // New York minutes after midnight
  startAfterMin: 1,           // the 15:45 candle has settled
  lateMin: 15,                // after a restart: still checked up to here (15 min late tested about the same), then the day is missed
  signalMs: 24 * H, boxMaxAgeMs: 24 * H, sessionMs: 6.5 * H, maxDistPct: 10,
  bars: 600, minBars: 150,
  position: 150, tp1: 7, slPct: 8, beAt: 4.5, beStop: 5,
  settleMs: 3 * M,            // funding is charged on the hour: minutes after it wait until the exchange has listed the rate
  fundingWaitMs: 6 * H,       // no funding history for this long after the exit → closed without it, marked
  goal: 30,                   // paper trades before it is compared with the test
};

const nyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
// New York date, minutes since its midnight, and today's 16:00 there in ms (right in summer and winter time)
function nyClock(now = Date.now()) {
  const p = nyFmt.formatToParts(now).reduce((o, x) => { o[x.type] = x.value; return o; }, {});
  const min = Number(p.hour) * 60 + Number(p.minute);
  return { day: `${p.year}-${p.month}-${p.day}`, min, close: Math.floor(now / M) * M - (min - RULES.closeMin) * M };
}

// bars: 15m candles [ts, o, h, l, c]; T: the close (ms); price: now. Uses only candles closed by T.
// → { zone: { top, bot, t, conf } | null, touched, bars, why }
function findSetup(bars, T, price) {
  const b = (bars || []).filter(k => k[0] + Q <= T).sort((x, y) => x[0] - y[0]).slice(-RULES.bars);
  if (b.length < RULES.minBars || b[b.length - 1][0] !== T - Q) return { zone: null, touched: false, bars: b.length, why: 'candles missing' };
  const c = b[b.length - 1][4];
  // the engine closes a candle when the next one starts: a flat one after the last lets it count
  const base = b.map(k => k.slice(0, 5)).concat([[T, c, c, c, c]]);
  const z = SMC.analyze(base, base.length - 1, { tf: Q }).zones
    .filter(x => x.type === 'supply' && !x.broken && x.conf <= T && x.conf > T - RULES.boxMaxAgeMs && x.bot > c && x.bot / c - 1 <= RULES.maxDistPct / 100)
    .sort((x, y) => x.bot - y.bot)[0];
  if (!z) return { zone: null, touched: false, bars: b.length, why: 'no order block above' };
  const zone = { top: z.top, bot: z.bot, t: z.t, conf: z.conf };
  const from = Math.max(z.conf, T - RULES.sessionMs);
  const touched = b.some(k => k[0] >= from && k[2] >= z.bot);
  if (!touched) return { zone, touched, bars: b.length, why: 'block not touched' };
  if (!(price < z.bot)) return { zone, touched, bars: b.length, why: 'price back in the block' };
  return { zone, touched, bars: b.length, why: null };
}

// Funding a short received (+) or paid (−), in % of the full position. remLog: [[candle ts, share still open after it], …]
function fundingPct(history, entryAt, remLog, until) {
  let sum = 0;
  for (const f of history || []) {
    const t = Math.floor(f.timestamp / M) * M;
    if (!(f.timestamp > entryAt) || t > until || !isFinite(f.fundingRate)) continue;
    let rem = 1;
    for (const [ts, r] of remLog) { if (ts < t) rem = r; else break; }
    sum += rem * f.fundingRate * 100;
  }
  return sum;
}

class NyCloseLab extends PumpSwitchPaper {
  constructor({ exchanges, tell, enabled = () => true, retryMs = 3000, onOpened = null, realOn = () => false }) {
    super({ exchanges, tell, table: 'pump_nyclose_paper', name: 'NY-close lab', icon: '🗽' });
    this.enabled = enabled;
    this.retryMs = retryMs;
    this.onOpened = onOpened;   // async ({ day, signalId, symbol, exchangeId, price, zone }) => void
    this.realOn = realOn;       // for the wording of the DM only
    this.doneDay = null;
    this.scanning = false;
  }

  // Every minute: the daily check at the New York close, then the open paper trades
  async tick(now = Date.now()) {
    await this.scanIfDue(now).catch(e => logger.warn(`${this.name} check failed: ${e.message}`));
    await this.check(now);
  }

  async scanIfDue(now = Date.now()) {
    const c = nyClock(now), late = c.min - RULES.closeMin;
    if (late < RULES.startAfterMin || late > RULES.lateMin || this.scanning || this.doneDay === c.day || !this.enabled()) return null;
    this.scanning = true;
    const t0 = Date.now();
    try {
      const { rows } = await db.query('SELECT day FROM pump_nyclose_runs WHERE day = $1', [c.day]);
      if (rows.length) { this.doneDay = c.day; return null; }
      const res = await this.scan(c.day, c.close, () => now + (Date.now() - t0));
      await db.query('INSERT INTO pump_nyclose_runs (day, checked, opened, detail) VALUES ($1, $2, $3, $4) ON CONFLICT (day) DO NOTHING',
        [c.day, res.checked.length, res.opened.length, JSON.stringify(res.checked)]);
      this.doneDay = c.day;
      // Real trades last, once the day is stored: a restart in the middle can miss one, never place it twice
      if (this.onOpened) for (const o of res.opened) {
        await this.onOpened({ day: c.day, signalId: o.signalId, symbol: o.symbol, exchangeId: o.exchangeId, price: o.price, zone: o.zone })
          .catch(e => logger.error(`${this.name} real trade ${o.symbol} failed: ${e.message}`));
      }
      return res;
    } finally { this.scanning = false; }
  }

  async retry(fn) {
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) { if (i >= 2) throw e; await new Promise(r => setTimeout(r, this.retryMs)); }
    }
  }

  async scan(day, T, clock = Date.now) {
    const { rows } = await db.query(
      `SELECT DISTINCT ON (symbol) id, symbol, confluence->>'exchange' AS exchange FROM pump_signals
       WHERE created_at >= $1 AND created_at < $2 AND direction = 'short' AND confluence->>'hasSpot' = 'true'
       ORDER BY symbol, created_at DESC`, [new Date(T - RULES.signalMs), new Date(T)]);
    const checked = [], opened = [];
    for (const s of rows) {
      const ex = this.exchanges[s.exchange] || this.exchanges.binance, pair = `${s.symbol}/USDT:USDT`;
      let why = null;
      try {
        const bars = await this.retry(() => ex.fetchOHLCV(pair, '15m', T - RULES.bars * Q, RULES.bars));
        const tk = await this.retry(() => ex.fetchTicker(pair)), price = tk?.last > 0 ? tk.last : null;
        const f = price ? findSetup(bars, T, price) : { why: 'no live price' };
        why = f.why;
        if (!why) {
          const id = await this.open(day, s, price, f.zone, new Date(clock()));
          if (id) { opened.push({ id, signalId: s.id, symbol: s.symbol, exchangeId: this.exchanges[s.exchange] ? s.exchange : 'binance', price, zone: f.zone }); why = 'opened'; } else why = 'already open for today';
        }
      } catch (e) { why = `failed: ${String(e.message).slice(0, 80)}`; logger.warn(`${this.name} ${s.symbol}: ${e.message}`); }
      checked.push({ s: s.symbol, why });
    }
    logger.info(`${this.name} ${day}: ${checked.length} coin(s) checked, ${opened.length} opened${opened.length ? ` (${opened.map(o => o.symbol).join(', ')})` : ''}`);
    if (opened.length) await this.tell(this.openText(opened, checked.length)).catch(() => {});
    return { checked, opened };
  }

  async open(day, s, price, z, at) {
    const { rows } = await db.query(
      `INSERT INTO ${this.table} (day, signal_id, symbol, exchange, side, entry_price, entry_at, position_usd, box_top, box_bot, box_at, stop_pct, tp1_pct, be_at_pct, be_stop_pct)
       VALUES ($1, $2, $3, $4, 'short', $5, $14, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (day, symbol) DO NOTHING RETURNING id`,
      [day, s.id, s.symbol, this.exchanges[s.exchange] ? s.exchange : 'binance', price, RULES.position, z.top, z.bot, new Date(z.t), -RULES.slPct, RULES.tp1, RULES.beAt, RULES.beStop, at]);
    return rows[0]?.id ?? null;
  }

  openText(list, n) {
    const p = (v) => Number(v).toPrecision(5);
    const one = list.map(o => `🔴 <b>${escapeHtml(o.symbol)}</b> sold $${p(o.price)} · block $${p(o.zone.bot)}–${p(o.zone.top)}\n` +
      `      🛑 $${p(o.price * 1.08)} · 🎯 ${[RULES.tp1, 12, 20, 30].map(t => '$' + p(o.price * (1 - t / 100))).join(' · ')}`);
    return `🗽 <b>NY-CLOSE LAB — ${list.length} paper short${list.length > 1 ? 's' : ''}</b>\n` +
      `<i>${this.realOn() ? 'Paper record. Real trades are ON: each one follows in its own message.' : 'Paper only, no real order.'} Pump coins that touched a 15m order block in the New York session and closed back under it (${n} checked).</i>\n\n` +
      `${one.slice(0, 12).join('\n')}${one.length > 12 ? `\n… and ${one.length - 12} more in the log` : ''}\n\n` +
      `$${RULES.position} paper each · stop +8%, to entry after TP1 · closes after 48h · funding counted\n<i>Log and on/off: /autopump → 🗽 NY-close lab</i>`;
  }

  // As the switch lab's, plus the funding: rem_log keeps how much was open when, funding_pct what the short got or paid
  async checkOne(r, now) {
    const ex = this.exchanges[r.exchange] || this.exchanges.binance; if (!ex) return;
    const pair = `${r.symbol}/USDT:USDT`, entryAt = new Date(r.entry_at).getTime(), hour = Math.floor(now / H) * H;
    const until = now - hour < RULES.settleMs ? hour : now;
    let since = r.last_candle != null ? Number(r.last_candle) + M : Math.floor(entryAt / M) * M + M;
    const candles = [];
    for (let i = 0; i < 5 && since + M <= until; i++) {
      const batch = await ex.fetchOHLCV(pair, '1m', since, 1000);
      const done = (batch || []).filter(c => c[0] >= since && c[0] + M <= until);
      if (!done.length) break;
      candles.push(...done); since = done[done.length - 1][0] + M;
      if (batch.length < 1000) break;
    }
    if (!candles.length) return;
    let state = {
      side: 'short', entry: Number(r.entry_price), entryAt, hit: r.hit, rem: Number(r.rem), realizedPct: Number(r.realized_pct), stopPct: Number(r.stop_pct),
      bestPct: r.best_pct == null ? -Infinity : Number(r.best_pct), lastCandle: r.last_candle, tpPcts: [Number(r.tp1_pct), 12, 20, 30], beAt: Number(r.be_at_pct) || 0, beStop: Number(r.be_stop_pct ?? 5),
    };
    const log = Array.isArray(r.rem_log) ? r.rem_log.slice() : [];
    let closed = null;
    for (const c of candles) {
      const was = state.rem, x = stepSwitch(state, [c]);
      state = x.state; closed = x.closed;
      if (state.rem !== was) log.push([c[0], state.rem]);
      if (closed) break;
    }
    const last = Number(state.lastCandle);
    // funding: read again whenever an hour passed since the last look, and at the close
    let funding = Number(r.funding_pct) || 0, ok = true;
    if (closed || Math.floor(last / H) > Math.floor(Number(r.last_candle ?? entryAt) / H)) {
      try { funding = fundingPct(await ex.fetchFundingRateHistory(pair, entryAt, 100), entryAt, log, last); } catch (e) {
        ok = false;
        if (closed && now - last < RULES.fundingWaitMs) throw new Error(`funding not read, closing later: ${e.message}`);
        logger.warn(`${this.name} ${r.symbol} funding: ${e.message}`);
      }
    }
    const best = isFinite(state.bestPct) ? state.bestPct : null;
    const vals = [r.id, state.hit, state.rem, state.realizedPct, state.stopPct, best, last, JSON.stringify(log), funding];
    const set = 'hit = $2, rem = $3, realized_pct = $4, stop_pct = $5, best_pct = $6, last_candle = $7, rem_log = $8, funding_pct = $9';
    if (!closed) { await db.query(`UPDATE ${this.table} SET ${set} WHERE id = $1`, vals); return; }
    const pos = Number(r.position_usd), pnl = pnlUsd(state.realizedPct + funding, pos);
    await db.query(`UPDATE ${this.table} SET ${set}, status = 'closed', close_reason = $10, exit_price = $11, pnl_usd = $12, funding_ok = $13, closed_at = $14 WHERE id = $1`,
      [...vals, closed.reason, closed.price, pnl, ok, new Date(last + M)]);
    const s = await this.stats().catch(() => null), usd = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
    const why = { stop: state.stopPct <= -RULES.slPct ? 'stopped at +8%' : 'tighter stop hit (+5%)', entry: 'TP1, rest closed at entry', tp4: 'all targets hit', time: '48h limit, closed at market' }[closed.reason];
    await this.tell(`🗽 <b>NY-close lab closed — ${escapeHtml(r.symbol)}</b> (paper)\n${why} · <b>${usd(pnl)}</b> on $${pos.toFixed(0)}` +
      ` · funding ${ok ? usd(funding / 100 * pos) : 'could not be read'}${s ? `\n${this.summaryLine(s)}` : ''}`).catch(() => {});
    logger.info(`${this.name} closed: ${r.symbol} ${closed.reason} ${pnl.toFixed(2)} (funding ${funding.toFixed(3)}%)`);
  }

  view(r, price) {
    const v = super.view(r, price);
    if (r.status === 'open') v.pnl += (Number(r.funding_pct) || 0) / 100 * v.pos;
    return v;
  }

  async stats() {
    const { rows } = await db.query(`SELECT status, pnl_usd, position_usd, funding_pct FROM ${this.table}`);
    const c = rows.filter(r => r.status === 'closed'), sum = (f) => c.reduce((a, r) => a + f(r), 0);
    return {
      closed: c.length, open: rows.length - c.length, wins: c.filter(r => Number(r.pnl_usd) > 0).length, pnl: sum(r => Number(r.pnl_usd) || 0),
      funding: sum(r => (Number(r.funding_pct) || 0) / 100 * Number(r.position_usd)),
      avgPct: c.length ? sum(r => (Number(r.pnl_usd) || 0) / Number(r.position_usd) * 100) / c.length : null,
    };
  }

  summaryLine(s) {
    const pct = s.avgPct == null ? '' : ` · average ${s.avgPct >= 0 ? '+' : ''}${s.avgPct.toFixed(2)}% a trade`;
    return `So far: ${s.closed} of ${RULES.goal} closed · ${s.wins} won · <b>${s.pnl >= 0 ? '+' : '-'}$${Math.abs(s.pnl).toFixed(2)}</b>${pct} · ${s.open} open`;
  }

  async lastRun() {
    const { rows } = await db.query('SELECT day, checked, opened, detail, created_at FROM pump_nyclose_runs ORDER BY day DESC LIMIT 1');
    return rows[0] || null;
  }
}

module.exports = { NyCloseLab, findSetup, fundingPct, nyClock, RULES };
