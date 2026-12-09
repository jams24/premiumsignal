// Desk auto-trade (admin; ReplayDesk /app → Real → Auto trade). You switch it on for a chart (coin + exchange) and one setup:
// the A+ setup on a timeframe, or RD ▲ / ▼. While it is on, the server takes that setup whenever it appears, with the desk closed:
// - read a few seconds after every minute with the chart's own rules and data: A+ = src/web/smcEngine.js on 3 days of 1-minute
//   candles + 300 structure candles (as src/collectors/aplusWatch.js), RD = src/web/rdEngine.js on 4 days of 1-minute candles
//   (the code deskpoi.js draws with), closed candles only, from the exchange the trade goes to;
// - placed through the bot's own order path (telegramBot webTrade.open → executeManual: the Real ticket's and /long · /short's
//   code), so the executor runs the stop and target and Telegram reports every step under "🤖 Auto-trade".
// The plan is the chart's: A+ = market order at once, the setup's stop and target. RD = limit in the middle of the 1-minute gap,
// cancelled when not filled in 30 minutes, stop past the move, target 3R, closed after 6 hours. Exit style "Hold to TP1" (no
// breakeven or trailing before it) with TP1 = the target; when the bot's TP1 has closed its share, this closes the rest, so the
// whole trade leaves at the target as tested (a minute or so later on the part that is left).
// Money: the bot's paper account unless a chart is set to Live (confirmed on the page); Live also needs /webtrade on in Telegram.
// Limits: one trade at a time per chart, at most `maxOpen` auto trades open, `maxDay` trades a day per chart, a daily loss
// stop, and the chart's days and hours (New York time). Turning auto trading off stops new trades; trades already placed keep
// their plan (stop, target, the RD 30-minute cancel and 6-hour exit).
// Tested: both setups lost after fees in our backtests (8 coins, Jan 2023 – Aug 2026, also on Wednesday–Friday New York hours).
// NY open plan (our own strategy, the desk's 🗽 indicator): read once a weekday at 08:00 New York with the desk's own rules
// (src/web/site/assets/desknyo.js CORE: the morning 00:00 UTC → 08:00 NY in 1-minute candles, yesterday's UTC day, the morning
// POC). ▼ SELL day = market sell at the open, stop 1%, TP1–TP4 at 1/2/3/4%. On an accumulation day (a SELL day whose
// yesterday NY session 08:00–17:00 moved under 0.75× its usual range, with under 10% of the morning profile's volume in its
// top fifth) it still sells; the BUY at the open it would have made is only RECORDED (never traded, store 'desk_auto_acc')
// and scored with the plan's exits at 14:30 NY. ▲ BUY day = limit buy at the morning POC until
// 10:30 NY, stop 0.2% under PDH / POC (at least 0.3%), TP1–TP4 at 1–4R, stop to entry once price is +0.5R up. Both use the
// exit style "TPs only" (the stop until TP1, then to entry while TP2–TP4 close in steps); anything still open at 14:30 NY is
// closed. One trade a weekday; the chart's "thin mornings too" off skips mornings under 80% of their usual volume.
const SMC = require('../web/smcEngine');
const RDE = require('../web/rdEngine');
const NYO = require('../web/site/assets/desknyo.js');   // the NY open plan's rules (CORE), the code the chart draws with
const simApi = require('../web/simApi');
const siteDb = require('../web/site/db');
const logger = require('../utils/logger');

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR, M15 = 15 * MIN, H4 = 4 * HOUR;
const AP_DAYS = 3, HIST = 300, RD_DAYS = 4, LOAD_DAYS = 4;
const LATE = 2 * MIN;              // a setup first seen later than this (the server was busy or restarting) is not taken
const RD_FILL = RDE.FILL * MIN, RD_HOLD = RDE.HOLD * MIN;
const TFS = { '5m': { ms: 5 * MIN, iv: '5m' }, '15m': { ms: M15, iv: '15m' }, '30m': { ms: 30 * MIN, iv: '15m', merge: 2 }, '1H': { ms: HOUR, iv: '1h' }, '4H': { ms: H4, iv: '4h' } };
const HOURS = {
  any: { name: 'Any time', ok: () => true },
  ny: { name: 'New York session 08:00–17:00', ok: (t, n) => n.min >= 480 && n.min < 1020 },
  nyoc: { name: 'New York open + close 08–10, 15–17', ok: (t, n) => (n.min >= 480 && n.min < 600) || (n.min >= 900 && n.min < 1020) },
  opens: { name: 'London + New York opens 07–11, 13–17 UTC', ok: t => !!RDE.sessOf(t) },
};
const SETUPS = { aplus: 'A+', rd: 'RD', nyo: 'NY open plan' };
const NYO_BE = 0.5, NYO_HIST_DAYS = 32, NYO_SESS_DAYS = 22;   // BUY: stop to entry at +0.5R · thin check: the 20 weekday mornings before today · accumulation: 21 NY sessions (1h candles)
const MAX_CHARTS = 6, MAX_LOG = 150, MAX_BODY = 4096, CHUNK = 1440 * MIN, CLOSE_TRIES = 5;
// an exchange that bans the IP (418) is left alone 5 minutes, one that says "too many requests" 1 minute — that exchange only
// (a 5-minute pause for every chart on 7 Dec 2026 made the 08:00 NY open read 6 minutes late on SOL and BTC)
const BACKOFF = 5 * MIN, BACKOFF_429 = MIN;
// every outside step has a time limit, so one that never answers can't stop the minute loop (8 Dec 2026: the loop stopped
// before 08:00 New York and nothing was read until a restart at 10:00)
const WAIT_OPEN = 90e3, WAIT_CALL = 20e3, WAIT_MANAGE = 60e3, STUCK = 4 * MIN;
const NYO_TRIES = 3, NYO_GAP = 12e3;   // the 08:00 read: a failed try is repeated 12 s later, up to 3 tries in that minute
const CFG_KEY = 'desk_auto', LOG_KEY = 'desk_auto_log', ACC_KEY = 'desk_auto_acc', MAX_ACC = 400;
const DEFAULTS = { on: false, dayLoss: 25, maxOpen: 2, charts: [] };
const CHART_DEFAULTS = { setup: 'aplus', tf: '5m', side: 'both', mode: 'paper', margin: 100, lev: 10, days: [3, 4, 5], hours: 'ny', maxDay: 3, on: true };
const TESTED = 'Tested: A+ and RD ▲ / ▼ lost after fees in our backtests (8 coins, Jan 2023 – Aug 2026), also on Wednesday–Friday in New York hours.';
const TESTED_NYO = 'NY open plan, tested before trading it: Binance BTC 1-minute candles, Jan 2023 – Nov 2026, fees in: ▼ SELL 294 trades +21.7R, ▲ BUY 43 trades +13.2R, positive in both halves (with the bot\'s 25% TP1 close the same, +35R). ETH and SOL made a little; BNB, DOGE and ADA lost: a BTC plan. Accumulation days still sell; the BUY they point to is only recorded (it beat the SELL 2023–25 but lost on all 5 BTC accumulation days of 2026).';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const coinOf = s => String(s).replace(/USDT$/, '');
const precFor = p => (p > 0 ? Math.min(8, Math.max(2, 4 - Math.floor(Math.log10(p)))) : 4);
const fp = v => (v == null || !isFinite(v) ? '—' : (+v).toFixed(precFor(+v)));
const nextTurn = () => new Promise(r => setImmediate(r));
function within(pr, ms, what) {   // pr, or an error after ms (the step itself may still finish later)
  let t;
  const out = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms); if (t.unref) t.unref(); });
  return Promise.race([Promise.resolve(pr), out]).finally(() => clearTimeout(t));
}
const msOf = v => { const x = v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(x) ? x : null; };   // pg gives Date objects
const firstAt = (B, t) => { let lo = 0, hi = B.length; while (lo < hi) { const m = (lo + hi) >> 1; if (B[m][0] < t) lo = m + 1; else hi = m; } return lo; };

// New York weekday (0 = Sunday), date and minute of the day
const NYF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function ny(t) {
  const p = {}; for (const x of NYF.formatToParts(new Date(t))) p[x.type] = x.value;
  return { wd: WD.indexOf(p.weekday), day: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}

// A+ stop or target after the trigger, up to the clock (a candle that reaches both counts as the stop), as on the chart
function apOutcome(s, B, end) {
  for (let i = firstAt(B, s.t + 1); i < B.length && B[i][0] + MIN <= end; i++) {
    const k = B[i];
    if (s.dir === -1 ? k[2] >= s.stop : k[3] <= s.stop) return 'stop';
    if (s.dir === -1 ? k[3] <= s.target : k[2] >= s.target) return 'target';
  }
  return null;
}

function mergeTo(ks, ms) {   // 15m candles → 30m (Binance and Bybit both start 30m candles on the half hour)
  const out = [];
  for (const k of ks) {
    const t = Math.floor(k[0] / ms) * ms, b = out[out.length - 1];
    if (b && b[0] === t) { b[2] = Math.max(b[2], k[2]); b[3] = Math.min(b[3], k[3]); b[4] = k[4]; b[5] += k[5]; } else out.push([t, k[1], k[2], k[3], k[4], k[5]]);
  }
  return out;
}

const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
function cleanSym(s) { const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24); return /^[A-Z0-9]{2,20}USDT$/.test(c) ? c : null; }

// one chart's settings from the page: every field checked, anything else ignored → { chart } or { error }
function cleanChart(p, cur) {
  const c = { ...CHART_DEFAULTS, ...(cur || {}) };
  const sym = cleanSym(p.sym != null ? p.sym : c.sym);
  if (!sym) return { error: 'Auto trade works on Binance / Bybit USDT coins (not FX).' };
  c.sym = sym;
  const ex = p.ex != null ? p.ex : c.ex;
  if (ex !== 'binance' && ex !== 'bybit') return { error: 'Pick Binance or Bybit.' };
  c.ex = ex;
  if (p.setup != null) { if (!SETUPS[p.setup]) return { error: 'Pick A+, RD or the NY open plan.' }; c.setup = p.setup; }
  if (c.setup === 'aplus') {
    if (p.tf != null) { if (!TFS[p.tf]) return { error: 'A+ timeframe: 5m, 15m, 30m, 1H or 4H.' }; c.tf = p.tf; }
    if (!TFS[c.tf]) c.tf = '5m';
  } else c.tf = '';
  if (p.side != null) { if (!['both', 'long', 'short'].includes(p.side)) return { error: 'Side: both, long or short.' }; c.side = p.side; }
  if (p.mode != null) { if (!['paper', 'live'].includes(p.mode)) return { error: 'Account: paper or live.' }; c.mode = p.mode; }
  if (p.margin != null) { const v = num(p.margin, 1, 10000); if (v == null) return { error: 'Margin: 1 – 10,000 USDT.' }; c.margin = Math.round(v * 100) / 100; }
  if (p.lev != null) { const v = num(p.lev, 1, 50); if (v == null) return { error: 'Leverage: 1 – 50×.' }; c.lev = Math.round(v); }
  if (p.days != null) {
    if (!Array.isArray(p.days)) return { error: 'Pick the days.' };
    const d = [...new Set(p.days.map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 6))].sort();
    if (!d.length) return { error: 'Pick at least one day.' };
    c.days = d;
  }
  if (p.hours != null) { if (!HOURS[p.hours]) return { error: 'Pick the hours.' }; c.hours = p.hours; }
  if (p.maxDay != null) { const v = num(p.maxDay, 1, 20); if (v == null) return { error: 'Trades a day: 1 – 20.' }; c.maxDay = Math.round(v); }
  if (c.setup === 'nyo') {   // the plan's own clock: one trade a weekday, 08:00–14:30 New York
    if (p.thin != null) c.thin = p.thin !== false;
    if (c.thin == null) c.thin = true;
    c.days = c.days.filter(d => d >= 1 && d <= 5);
    if (!c.days.length) return { error: 'The NY open plan trades Monday to Friday: pick at least one weekday.' };
    c.hours = 'any'; c.maxDay = 1;
  } else delete c.thin;
  if (p.on != null) c.on = p.on === true;
  c.id = [c.sym, c.ex, c.setup, c.tf].join('|');
  return { chart: c };
}

function cleanCfg(v) {
  const c = { ...DEFAULTS, ...(v && typeof v === 'object' ? v : {}) };
  c.on = c.on === true;
  c.dayLoss = num(c.dayLoss, 0, 100000) ?? DEFAULTS.dayLoss;
  c.maxOpen = Math.round(num(c.maxOpen, 1, 10) ?? DEFAULTS.maxOpen);
  const seen = new Set();
  c.charts = (Array.isArray(c.charts) ? c.charts : []).map(x => cleanChart(x || {}, x).chart).filter(x => x && !seen.has(x.id) && seen.add(x.id)).slice(0, MAX_CHARTS);
  return c;
}

const label = p => `${SETUPS[p.setup]}${p.setup === 'aplus' ? ' ' + p.tf : ''}`;
const sideWord = d => (d === 1 ? 'long' : 'short');

const dbStore = {
  async load(k) { const r = await siteDb.q('SELECT value FROM web_settings WHERE key = $1', [k]); return r.rows[0] ? r.rows[0].value : null; },
  async save(k, v) { await siteDb.q('INSERT INTO web_settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()', [k, JSON.stringify(v)]); },
};

class DeskAuto {
  // send(html): the owner's Telegram DM. trade(): the bot's webTrade (open / manage / isOn / order / trade / tradeForOrder).
  // klines, store and now can be replaced in tests.
  constructor({ send, trade, klines, store, now } = {}) {
    this.send = send;
    this.T = typeof trade === 'function' ? trade : () => trade;
    this.kl = klines || { binance: simApi.binanceKlines, bybit: simApi.bybitKlines };
    this.store = store || dbStore;
    this.now = now || Date.now;
    this.cfg = cleanCfg(DEFAULTS);
    this.acc = [];   // accumulation-day BUY records (never traded)
    this.plans = [];           // every setup this acted on (placed, skipped, failed), newest last; active ones are managed
    this.seq = 0;
    this.data = new Map();     // sym|ex → { base, all: closed 1m candles, hist: { tf: older structure candles } }
    this.marks = new Map();    // chart id → { seen: conf of the last setup read, note, at }
    this.pauseEx = {};         // exchange → time its rate-limit pause ends
    this.running = false;
    this.runAt = 0;            // when the running check started
    this.gen = 0;
    this.retryGap = NYO_GAP;
    this.wait = { open: WAIT_OPEN, call: WAIT_CALL, manage: WAIT_MANAGE };   // time limits (tests shorten them)
    this.timer = null;
    this.err = '';
    this.lossNote = '';        // the New York day the daily loss stop was reported
    this.loaded = false;
  }

  async load() {
    for (let i = 0; i < 12; i++) {
      if (this.store !== dbStore || siteDb.ready()) {
        const [c, l, a] = await Promise.all([this.store.load(CFG_KEY), this.store.load(LOG_KEY), this.store.load(ACC_KEY)]);
        this.acc = Array.isArray(a) ? a.slice(-MAX_ACC) : [];
        this.cfg = cleanCfg(c || DEFAULTS);
        if (l && Array.isArray(l.plans)) { this.plans = l.plans.slice(-MAX_LOG); this.seq = Number(l.seq) || this.plans.reduce((a, p) => Math.max(a, p.id || 0), 0); }
        this.loaded = true;
        return this.cfg;
      }
      await new Promise(r => setTimeout(r, 5000));
    }
    logger.warn('[AUTO DESK] settings not loaded: accounts database not ready');
    return this.cfg;
  }

  async saveCfg() { await this.store.save(CFG_KEY, this.cfg); }
  async saveAcc() { try { await this.store.save(ACC_KEY, this.acc); } catch (e) { logger.warn(`[AUTO DESK] accumulation record not saved: ${e.message}`); } }

  // accumulation days: the BUY at the 08:00 open the plan points to, RECORDED only (never sent to the bot), then scored at
  // 14:30 New York on the day's 1-minute candles with the plan's own exits (stop 1%, TP1–TP4 at 1–4%, fees in)
  accAdd(ch, sig) {
    const id = ch.id + '|' + sig.key; if (this.acc.some(a => a.id === id)) return;
    const T = NYO.times(Math.floor(sig.conf / DAY) * DAY);
    this.acc.push({ id, chart: ch.id, sym: ch.sym, ex: ch.ex, mode: ch.mode, d0: T.b0, at: T.ny, end: T.end, entry: sig.entry, stop: sig.entry * 0.99, rq: sig.nyo.rq, top20: sig.nyo.top20, res: null });
    if (this.acc.length > MAX_ACC) this.acc = this.acc.slice(-MAX_ACC);
    this.accDirty = true;
  }
  async accScore(a) {
    const ks = await this.kl[a.ex](a.sym, '1m', a.at, a.end - MIN), G = NYO.grid(ks, a.at, a.end, a.end);
    if (!G.ok(0)) { a.res = { kind: 'nodata' }; return; }
    const e = G.O[0], st = e * 0.99, x = NYO.ladder(G, 1, 0, e, st, G.n, NYO.F_MKT, true, 0, null);
    Object.assign(a, { entry: e, stop: st, res: x ? { Ra: x.Ra, kind: x.kind, tp: x.tp, exit: x.px } : { kind: 'nodata' } });
  }
  accSummary() {
    const done = this.acc.filter(a => a.res && a.res.Ra != null), R = done.reduce((s, a) => s + a.res.Ra, 0);
    return { n: this.acc.length, done: done.length, won: done.filter(a => a.res.Ra > 0).length, lost: done.filter(a => a.res.Ra < 0).length, R: Math.round(R * 100) / 100, rows: this.acc.slice(-12).reverse() };
  }
  async saveLog() {
    const keep = this.plans.filter(p => p.st === 'wait' || p.st === 'open'), rest = this.plans.filter(p => !(p.st === 'wait' || p.st === 'open'));
    if (this.plans.length > MAX_LOG) this.plans = this.plans.filter(p => keep.includes(p) || rest.indexOf(p) >= rest.length - (MAX_LOG - keep.length));
    try { await this.store.save(LOG_KEY, { seq: this.seq, plans: this.plans }); } catch (e) { logger.warn(`[AUTO DESK] log not saved: ${e.message}`); }
  }

  start() {
    if (this.timer) return;
    // a few seconds after each minute (the A+ watch runs at +4 s), when the minute's candle has closed. The next minute is
    // booked before this one runs, so a check that hangs can't stop the loop (tick() then starts a fresh one after STUCK).
    const next = () => { this.timer = setTimeout(run, MIN - (Date.now() % MIN) + 6000); };
    const run = () => { next(); this.tick().catch(e => { this.err = e.message; logger.error(`[AUTO DESK] ${e.message}`); }); };
    next();
  }

  stop() { clearTimeout(this.timer); this.timer = null; }

  async deliver(html) {
    if (!this.send) return;
    try { await within(this.send(html), this.wait.call, 'Telegram'); } catch (e) { logger.warn(`[AUTO DESK] Telegram send failed: ${e.message}`); }
  }

  via(p) { return `🤖 <b>Auto-trade</b> · ${esc(label(p))} ${sideWord(p.dir)} · ${esc(coinOf(p.sym))}${p.mode === 'live' ? ' · 💰 LIVE' : ' · 📝 paper'}`; }

  // ---------------------------------------------------------------- candles
  async fetch1m(sym, ex, from, to) {
    let ks = [];
    for (let t = from; t < to; t += CHUNK) ks = ks.concat(await this.kl[ex](sym, '1m', t, Math.min(t + CHUNK, to) - 1));
    return ks;
  }

  async candles(sym, ex, end) {
    const key = sym + '|' + ex;
    let c = this.data.get(key);
    if (!c || end - c.base > DAY) {
      const from = Math.floor((end - LOAD_DAYS * DAY) / H4) * H4;
      const ks = (await this.fetch1m(sym, ex, from, end)).filter(k => k[0] + MIN <= end);
      if (ks.length < 120) throw new Error(`no 1-minute candles for ${coinOf(sym)} on ${ex}`);
      c = { base: end, all: ks, hist: {} };
      this.data.set(key, c);
      return c;
    }
    const last = c.all[c.all.length - 1][0];
    if (last + MIN < end) {
      const ks = await this.kl[ex](sym, '1m', last + MIN, end - 1);
      for (const k of ks) if (k[0] > c.all[c.all.length - 1][0] && k[0] + MIN <= end) c.all.push(k);
    }
    return c;
  }

  // the newest setup of this chart, read the chart's way → { sig, note } (sig: { key, dir, t, conf, entry, stop, target, R, ok })
  async read(ch, c, end) {
    if (ch.setup === 'nyo') return this.nyoRead(ch, c, end);
    if (ch.setup === 'aplus') {
      const T = TFS[ch.tf], from = Math.floor((c.base - AP_DAYS * DAY) / T.ms) * T.ms;
      if (!c.hist[ch.tf]) {
        let h = await this.kl[ch.ex](ch.sym, T.iv, from - HIST * T.ms, from - 1);
        if (T.merge) h = mergeTo(h, T.ms);
        c.hist[ch.tf] = h.filter(k => k[0] + T.ms <= from);
      }
      const B = c.all.slice(firstAt(c.all, from));
      if (B.length < 30) return { sig: null, note: 'loading' };
      const h = c.hist[ch.tf], A = SMC.analyze(B, B.length - 1, { tf: T.ms, hist: h.length ? { k: h, step: T.ms } : null });
      const s = A.setups.length ? A.setups[A.setups.length - 1] : null, g = A.leg;
      const note = g && !g.dead && g.brk && g.sweep && g.trig ? `sweep done: a 1m close ${g.dir === -1 ? 'below' : 'above'} ${fp(g.trig.p)} triggers a ${g.dir === -1 ? 'short' : 'long'}` : 'waiting for a setup';
      if (!s) return { sig: null, note };
      const done = apOutcome(s, B, end), px = B[B.length - 1][4];
      const ok = !done && (s.dir === 1 ? px > s.stop && px < s.target : px < s.stop && px > s.target);
      return { note, sig: { key: 'ap' + s.t, dir: s.dir, t: s.t, conf: s.conf, entry: s.entry, stop: s.stop, target: s.target, R: s.R, ok, why: done ? `price already reached the ${done}` : ok ? '' : 'price already past the stop or target', px } };
    }
    const from = Math.floor((c.base - RD_DAYS * DAY) / M15) * M15, K = c.all.slice(firstAt(c.all, from)), n = K.length;
    if (n < 120) return { sig: null, note: 'loading' };
    const out = RDE.scan(K, n), s = out.sigs.length ? out.sigs[out.sigs.length - 1] : null;
    const w = out.live.find(x => x.lv) || out.live[0];
    const note = w ? (w.lv ? `in a 15m gap: a 1m close ${w.side === 1 ? 'above' : 'below'} ${fp(w.lv.p)} gives RD ${w.side === 1 ? '▲' : '▼'} (${w.left} min left)` : `in a 15m gap, waiting for a 1m ${w.side === 1 ? 'lower high' : 'higher low'}`) : 'waiting for price to reach a 15m gap';
    if (!s) return { sig: null, note };
    // 'open': the rules count a fill on the candle that showed the signal (the 1m gap can come one candle after the break),
    // before anyone could have placed the limit; it is placed now if price is back on the limit's side
    const r = RDE.result(K, n, s), px = K[n - 1][4], alive = r.kind === 'wait' || r.kind === 'open';
    const ok = alive && (s.dir === 1 ? px > s.entry : px < s.entry);
    return { note, sig: { key: 'rd' + s.t, dir: s.dir, t: s.t, conf: s.conf, entry: s.entry, stop: s.stop, target: s.target, R: RDE.TGT, ok, why: !alive ? `price already reached the ${r.kind === 'stop' ? 'stop' : 'target'}` : ok ? '' : 'price already past the limit', px } };
  }

  // NY open plan: today's read at 08:00 New York, the desk's way (desknyo.js day(): the morning's 1-minute candles from 00:00
  // UTC, yesterday's UTC day, the morning POC) → { sig, note }. One setup a day (key nyo + the UTC date, conf = 08:00 NY).
  async nyoRead(ch, c, end) {
    const d0 = Math.floor(end / DAY) * DAY;
    if (!NYO.weekday(d0)) return { sig: null, note: 'weekend: no NY open plan today' };
    const T = NYO.times(d0), nyM = Math.round((T.ny - T.b0) / MIN);
    if (end >= T.end) return { sig: null, note: 'today’s plan is over (out by 14:30 New York); the next read is at 08:00 New York on a weekday' };
    const G = NYO.grid(c.all.slice(firstAt(c.all, T.b0)), T.b0, T.end, end), me = Math.min(nyM, Math.floor((end - T.b0) / MIN));
    const prev = c.all.slice(firstAt(c.all, d0 - DAY), firstAt(c.all, d0));
    if (prev.length < 22 * 60) return { sig: null, note: 'yesterday’s candles are incomplete on this exchange: no read today' };
    let h = -Infinity, l = Infinity; for (const k of prev) { if (k[2] > h) h = k[2]; if (k[3] < l) l = k[3]; }
    const pd = { o: prev[0][1], h, l, c: prev[prev.length - 1][4] }, pre = NYO.range(G, 0, me);
    if (!pre.n) return { sig: null, note: 'waiting for the morning (00:00 UTC → 08:00 New York)' };
    const P = NYO.poc(G, 0, me, pre.l, pre.h), set = NYO.setOf(pd, pre, P);
    const what = set === 'S1' ? 'a ▼ SELL day (green yesterday, ranging under PDH)' : set === 'L2' ? 'a ▲ BUY day (broke PDH and held, POC above it)' : 'no setup';
    if (end < T.ny) return { sig: null, note: `reads at 08:00 New York · so far ${what} · PDH ${fp(pd.h)} · morning POC ${fp(P)}` };
    if (set !== 'S1' && set !== 'L2') return { sig: null, note: `no trade today: ${set === 'S2' ? 'the morning broke PDL and its POC held there' : set === 'L1' ? 'the morning swept toward PDL and held' : 'neither a SELL nor a BUY morning'}` };
    if (pre.n < 0.9 * nyM) return { sig: null, note: 'gaps in the morning candles on this exchange: no trade today' };
    const last = c.all[c.all.length - 1][4], open = G.ok(nyM) ? G.O[nyM] : last;   // at 08:00 the open is the 07:59 close
    const base = { key: 'nyo' + d0, t: T.ny, conf: T.ny, px: last, nyo: { set, pdh: pd.h, pdl: pd.l, poc: P, open, lim: T.lim, end: T.end } };
    let thinWhy = '';
    if (ch.thin === false) {
      const ratio = await this.nyoRatio(ch, d0, G, nyM);
      base.nyo.ratio = ratio;
      if (ratio != null && ratio < NYO.THIN) thinWhy = `thin morning (volume ${ratio.toFixed(2)}× normal): this chart skips thin mornings`;
    }
    if (set === 'S1') {   // accumulation day? (yesterday's NY session tight, a thin top on the morning profile): still a SELL, its BUY recorded
      const sess = await this.nyoSess(ch, d0).catch(() => null), top = NYO.topShare(G, 0, me, pre.l, pre.h);
      const acc = !!sess && top != null && sess.rq < NYO.RANGED && top < NYO.TOP_FADE;
      Object.assign(base.nyo, { rq: sess ? sess.rq : null, top20: top, acc });
      const note = `▼ SELL day: sold the 08:00 open, stop 1%, TP1–TP4 at 1–4%, out by 14:30 New York${acc ? ` · accumulation day (yesterday's NY session ${sess.rq.toFixed(2)}× its usual range, ${(100 * top).toFixed(1)}% of the morning volume in its top fifth): the BUY is recorded, not traded` : ''}`;
      return { note, sig: { ...base, dir: -1, entry: last, stop: last * 1.01, target: last * 0.99, R: 4, ok: !thinWhy, why: thinWhy } };
    }
    let st = Math.min(pd.h, P) * (1 - 0.002); if (P - st < 0.003 * P) st = P * (1 - 0.003);
    if (!(P < open)) return { note: `▲ BUY day, but no trade: the POC ${fp(P)} is not under the 08:00 open ${fp(open)}`, sig: { ...base, dir: 1, entry: P, stop: st, target: P + (P - st), R: 4, ok: false, why: `no trade: the morning POC ${fp(P)} is not under the 08:00 open ${fp(open)}` } };
    // no 1-minute candle since 08:00 has reached the POC: the tested limit would still be waiting, so a late read can place it
    let touched = false; for (let m = nyM, mEnd = Math.floor((end - T.b0) / MIN); m < mEnd; m++) if (G.ok(m) && G.L[m] <= P) { touched = true; break; }
    base.nyo.untouched = !touched;
    const note = `▲ BUY day: limit at the morning POC ${fp(P)} until 10:30 New York, stop ${fp(st)}, TP1–TP4 at 1–4R, stop to entry at +0.5R, out by 14:30`;
    return { note, sig: { ...base, dir: 1, entry: P, stop: st, target: P + (P - st), R: 4, ok: !thinWhy, why: thinWhy } };
  }

  // yesterday's New York session against the 20 before it (1h candles, cached for the day) → NYO.sessRatio() or null
  async nyoSess(ch, d0) {
    this.nyoSessC = this.nyoSessC || new Map();
    const key = ch.sym + '|' + ch.ex + '|' + d0;
    if (!this.nyoSessC.has(key)) {
      const h1 = await this.kl[ch.ex](ch.sym, '1h', d0 - NYO_SESS_DAYS * DAY, d0 - 1);
      for (const k of [...this.nyoSessC.keys()]) if (!k.endsWith('|' + d0)) this.nyoSessC.delete(k);
      this.nyoSessC.set(key, NYO.sessRatio(h1, d0, d0));
    }
    return this.nyoSessC.get(key);
  }

  // today's morning volume against the 20 weekday mornings before it (1h candles, cached for the day) → ratio or null
  async nyoRatio(ch, d0, G, nyM) {
    this.nyoHist = this.nyoHist || new Map();
    const key = ch.sym + '|' + ch.ex + '|' + d0;
    let avg = this.nyoHist.get(key);
    if (avg === undefined) {
      const h1 = await this.kl[ch.ex](ch.sym, '1h', d0 - NYO_HIST_DAYS * DAY, d0 - 1), mv = [];
      for (let x = d0 - NYO_HIST_DAYS * DAY; x < d0; x += DAY) {
        if (!NYO.weekday(x)) continue;
        const Tx = NYO.times(x), mo = NYO.hourSpan(h1, x, Tx.ny, d0);
        if (mo.n >= 0.9 * (Tx.ny - x) / HOUR) mv.push(mo.v);
      }
      const h20 = mv.slice(-20);
      avg = h20.length === 20 ? h20.reduce((a, v) => a + v, 0) / 20 : null;
      for (const k of [...this.nyoHist.keys()]) if (!k.endsWith('|' + d0)) this.nyoHist.delete(k);
      this.nyoHist.set(key, avg);
    }
    if (!(avg > 0)) return null;
    let v = 0; for (let m = 0; m < nyM; m++) if (G.ok(m)) v += G.V[m];
    return v / avg;
  }

  // ---------------------------------------------------------------- the day so far (New York date): trades placed, and the
  // closed ones' P&L for each account (a paper loss never stops live trades)
  today(t) {
    const d = ny(t).day, mine = this.plans.filter(p => p.placedAt && p.st !== 'fail' && p.st !== 'skip' && ny(p.placedAt).day === d);
    const pnl = { paper: 0, live: 0 };
    for (const p of this.plans) if (p.st === 'done' && p.pnl != null && ny(p.endAt || p.placedAt).day === d) pnl[p.mode === 'live' ? 'live' : 'paper'] += p.pnl;
    for (const k of Object.keys(pnl)) pnl[k] = Math.round(pnl[k] * 100) / 100;
    return { day: d, placed: mine.length, pnl, mine };
  }
  active() { return this.plans.filter(p => p.st === 'wait' || p.st === 'open'); }

  // a new setup on a chart: take it, or write down why not
  // first: the chart's first read since it was switched on or the server started (see tick())
  async consider(ch, sig, end, first = false, hint = '') {
    const base = { chart: ch.id, sym: ch.sym, ex: ch.ex, setup: ch.setup, tf: ch.tf, mode: ch.mode, margin: ch.margin, lev: ch.lev,
      key: ch.id + '|' + sig.key, dir: sig.dir, t: sig.t, conf: sig.conf, entry: sig.entry, stop: sig.stop, target: sig.target, R: sig.R, seenAt: this.now() };
    if (this.plans.some(p => p.key === base.key)) return null;
    if (ch.setup === 'nyo' && sig.nyo && sig.nyo.acc) this.accAdd(ch, sig);   // recorded whether or not the SELL is placed
    const skip = why => this.log({ ...base, st: 'skip', why, ...(sig.nyo ? { nyo: sig.nyo } : {}) });
    // a BUY day's limit can still go in late while price hasn't reached the POC since 08:00 (until 10:30): the same trade as tested
    const lateBuy = ch.setup === 'nyo' && sig.dir === 1 && sig.nyo && sig.nyo.untouched === true && end < sig.nyo.lim;
    if (end - sig.conf > LATE && !lateBuy) {
      const why = ch.setup === 'nyo' && sig.dir === 1 && sig.nyo && !sig.nyo.untouched && end < sig.nyo.lim ? ' (price has already been down to the POC since 08:00)' : '';
      return skip(first && ch.setup === 'nyo'
        ? `switched on (or the server restarted) after 08:02 New York: the plan enters at 08:00, so today's ${sig.dir === -1 ? 'SELL' : 'BUY'} was not taken${why} · the next read is 08:00 New York on the next weekday`
        : `found too late: first read at ${new Date(end).toISOString().slice(11, 16)} UTC${hint ? ` (before that: ${hint})` : ' (the server was busy or restarting)'}${why}`);
    }
    if (ch.setup === 'nyo' && sig.nyo) {   // the plan's days: a SELL day or a BUY day
      const dk = sig.nyo.set === 'S1' ? 'short' : 'long';
      if (ch.side !== 'both' && dk !== ch.side) return skip(`${dk === 'short' ? 'SELL' : 'BUY'} day: this chart takes ${ch.side === 'short' ? 'SELL' : 'BUY'} days only`);
    } else if (ch.side !== 'both' && sideWord(sig.dir) !== ch.side) return skip(`${sideWord(sig.dir)}: this chart takes ${ch.side}s only`);
    const n = ny(sig.t);
    if (!ch.days.includes(n.wd)) return skip(`${WD[n.wd]} is not one of this chart's days`);
    if (!HOURS[ch.hours].ok(sig.t, n)) return skip(`outside the hours (${HOURS[ch.hours].name})`);
    if (!sig.ok) return skip(sig.why);
    if (this.active().some(p => p.chart === ch.id)) return skip('this chart already has a trade running');
    const day = this.today(this.now());
    if (day.mine.filter(p => p.chart === ch.id).length >= ch.maxDay) return skip(`already ${ch.maxDay} trade${ch.maxDay === 1 ? '' : 's'} today on this chart`);
    if (this.active().length >= this.cfg.maxOpen) return skip(`${this.cfg.maxOpen} auto trade${this.cfg.maxOpen === 1 ? ' is' : 's are'} already open`);
    const lost = day.pnl[ch.mode === 'live' ? 'live' : 'paper'];
    if (this.cfg.dayLoss > 0 && lost <= -this.cfg.dayLoss) {
      const k = day.day + '|' + ch.mode;
      if (this.lossNote !== k) { this.lossNote = k; await this.deliver(`🤖 <b>Auto-trade stopped for today (${ch.mode === 'live' ? 'live money' : 'paper'})</b>\nThose auto trades lost ${Math.abs(lost).toFixed(2)} today (your daily stop: ${this.cfg.dayLoss}). New ${ch.mode === 'live' ? 'live' : 'paper'} setups are skipped until the New York day ends.`); }
      return skip(`daily loss stop: −${Math.abs(lost).toFixed(2)} today (${ch.mode})`);
    }
    const T = this.T();
    if (!T || !T.open) return skip('the bot is still starting');
    if (ch.mode === 'live') {
      let on; try { on = await within(T.isOn(), this.wait.call, 'checking web trading'); } catch (e) { return skip(e.message); }
      if (!on) return skip('web trading is off: send /webtrade on in Telegram');
    }

    const rd = ch.setup === 'rd', nyo = ch.setup === 'nyo', limit = rd || (nyo && sig.dir === 1);
    const order = { symbol: coinOf(ch.sym), direction: sideWord(sig.dir), mode: ch.mode, margin: ch.margin, leverage: ch.lev, exchange: ch.ex, chartExchange: ch.ex };
    if (nyo) {   // TPs only: the stop until TP1, then to entry while TP2–TP4 close in steps (the plan's ladder)
      const riskPct = Math.abs(sig.entry - sig.stop) / sig.entry * 100;
      Object.assign(order, { exitStyle: 'tponly', ...(sig.dir === -1 ? { slPct: 1, tpPcts: [1, 2, 3, 4] } : { limitPrice: sig.entry, slPrice: sig.stop, tpPcts: [1, 2, 3, 4].map(k => k * riskPct) }) });
    } else Object.assign(order, { slPrice: sig.stop, tp1Price: sig.target, exitStyle: 'hold', ...(rd ? { limitPrice: sig.entry } : {}) });
    const p = this.log({ ...base, st: 'placing', kind: limit ? 'limit' : 'market', placedAt: this.now(), ...(nyo ? { nyo: sig.nyo } : {}) });
    logger.info(`[AUTO DESK] ${label(ch)} ${order.direction} ${ch.sym} on ${ch.ex} (${ch.mode}) ${limit ? 'limit ' + sig.entry : 'market'} · stop ${sig.stop} · target ${sig.target}`);
    let r;
    const pr = Promise.resolve().then(() => T.open(order, this.via(p)));
    try { r = await within(pr, this.wait.open, 'placing the order'); } catch (e) {
      r = { error: e.message + ' (if it goes through later, this takes it over)' };
      pr.then(x => this.lateOpen(p, x)).catch(() => {});
    }
    if (r && r.ok) this.placed(p, r);
    else if (r && r.open) {   // the bot keeps one trade per coin (yours, another chart's or the bot's own)
      p.st = 'skip'; p.why = `the bot already has a ${r.open.direction} open on ${coinOf(ch.sym)}`;
    } else {
      p.st = 'fail';
      p.why = (r && (r.error || (r.errors && r.errors[0]))) || 'not placed';
      await this.deliver(`${this.via(p)}\n⚠️ <b>Not placed</b>: ${esc(p.why)}`);
    }
    await this.saveLog();
    return p;
  }

  placed(p, r) {
    if (r.kind === 'limit') { p.st = 'wait'; p.oid = r.id; } else { p.st = 'open'; p.tid = r.id; if (r.entry > 0) p.fill = r.entry; p.fillAt = this.now(); }
    if (p.setup === 'nyo' && r.setup && r.setup.stopLoss > 0) p.stop = r.setup.stopLoss;   // the bot's own stop (1% from its entry for a SELL)
  }

  // the order path answered after WAIT_OPEN: a trade it placed after all is managed as usual (14:30 close, stop to entry)
  async lateOpen(p, r) {
    if (p.st !== 'fail' || !r || !r.ok) return;
    this.placed(p, r); p.why = ''; p.note = 'placed late: the order took over 90 s';
    await this.saveLog();
    await this.deliver(`${this.via(p)}\n✅ Placed after all (the order took over 90 s); the auto-trader manages it as planned.`);
  }

  log(p) {
    const e = { id: ++this.seq, ...p };
    this.plans.push(e);
    return e;
  }

  // ---------------------------------------------------------------- the trades already placed
  async manage(p, now) {
    const T = this.T();
    if (!T || !T.order) return;
    if (p.st === 'wait') {
      const o = await within(T.order(p.oid), this.wait.call, 'reading the limit order');
      if (o) {
        if (now >= (p.setup === 'nyo' && p.nyo ? p.nyo.lim : p.conf + RD_FILL)) {   // RD: 30 minutes · NY open plan: 10:30 New York
          const r = await within(T.manage({ action: 'cancel', id: p.oid, auto: true }, this.via(p)), this.wait.manage, 'cancelling the limit');
          if (r && r.ok) { p.st = 'done'; p.res = 'nofill'; p.endAt = now; return true; }
          p.note = (r && r.error) || 'cancel failed';   // filled meanwhile: found next minute
        }
        return false;
      }
      const t = await within(T.tradeForOrder(p.oid), this.wait.call, 'reading the trade');
      if (t) { p.st = 'open'; p.tid = t.id; return true; }
      if (now >= (p.setup === 'nyo' && p.nyo ? p.nyo.lim : p.conf + RD_FILL)) { p.st = 'done'; p.res = 'nofill'; p.endAt = now; return true; }   // our cancel went through after all
      p.st = 'done'; p.res = 'gone'; p.why = 'the limit order was cancelled or expired outside the auto-trader'; p.endAt = now;
      return true;
    }
    if (p.st !== 'open') return false;
    const t = await within(T.trade(p.tid), this.wait.call, 'reading the trade');
    if (!t) { p.st = 'done'; p.res = 'gone'; p.endAt = now; return true; }
    if (t.status === 'open') {
      let ch = false;
      if (!p.fill && t.entry_price > 0) { p.fill = +t.entry_price; ch = true; }
      if (!p.fillAt || (p.kind === 'limit' && !p.filledAt)) { p.fillAt = msOf(t.created_at) || now; p.filledAt = true; ch = true; }
      const nyo = p.setup === 'nyo' && p.nyo;
      // NY open plan: the bot runs the stop and TP1–TP4 (TPs only); this closes what is left at 14:30 New York, and moves a
      // BUY's stop to entry once price has been +0.5R up (before TP1, which moves it there anyway)
      let why = nyo ? (now >= p.nyo.end ? 'time' : null) : t.hit_tp1 ? 'target' : p.setup === 'rd' && now >= p.fillAt + RD_HOLD ? 'time' : null;
      if (nyo && !why && p.dir === 1 && !p.be && !t.hit_tp1 && p.fill > 0 && p.stop > 0 && p.fill > p.stop) {
        const be = await this.nyoBreakeven(p, now);
        if (be === 'out') why = 'be';
        else if (be) ch = true;
      }
      if (why && (p.tries || 0) < CLOSE_TRIES) {
        p.closing = why;
        let r; try { r = await within(T.manage({ action: 'close', id: p.tid, auto: true }, this.via(p)), this.wait.manage, 'closing the trade'); } catch (e) { r = { error: e.message }; }
        if (!(r && r.ok)) {
          p.tries = (p.tries || 0) + 1;
          p.note = (r && r.error) || 'close failed';
          const at = why === 'target' ? 'the target' : why === 'be' ? 'entry (+0.5R reached, then back)' : nyo ? '14:30 New York' : 'the 6-hour limit';
          if (p.tries >= CLOSE_TRIES) await this.deliver(`${this.via(p)}\n⚠️ Could not close the trade at ${at} (${esc(p.note)}). The bot still runs its stop and TPs; close it by hand if you want it out.`);
        }
        return true;
      }
      return ch;
    }
    p.st = 'done';
    p.pnl = Math.round(((Number(t.pnl_usd) || 0) + (Number(t.realized_pnl) || 0)) * 100) / 100;
    p.exit = t.exit_price != null ? +t.exit_price : null;
    p.res = p.closing || (/stop|sl/i.test(t.close_reason || '') ? 'stop' : /tp/i.test(t.close_reason || '') ? 'target' : /manual/i.test(t.close_reason || '') ? 'manual' : (t.close_reason || 'closed'));
    p.endAt = msOf(t.closed_at) || now;
    return true;
  }

  // NY open plan BUY: once a closed 1-minute candle after the fill reached +0.5R, the stop goes to entry (as tested). Price
  // already back at the entry → 'out' (the tested stop at entry would fire next minute). → true when something changed.
  async nyoBreakeven(p, now) {
    const T = this.T(), end = Math.floor(now / MIN) * MIN, trig = p.fill + NYO_BE * (p.fill - p.stop);
    // the fill minute only checks the stop; once due, only the last minute's close is needed
    const from = p.beDue ? end - MIN : Math.max(p.beFrom || 0, Math.floor(p.fillAt / MIN) * MIN + MIN);
    if (from >= end) return false;
    const ks = (await this.kl[p.ex](p.sym, '1m', from, end - 1)).filter(k => k[0] >= from && k[0] + MIN <= end);
    if (!ks.length) return false;
    p.beFrom = ks[ks.length - 1][0] + MIN;
    if (!p.beDue) { if (!ks.some(k => k[2] >= trig)) return false; p.beDue = true; }
    const px = ks[ks.length - 1][4];
    if (!(px > p.fill * 1.0005)) { p.note = 'was +0.5R up, back at the entry: closing'; return 'out'; }
    let r; try { r = await within(T.manage({ action: 'stop', id: p.tid, price: p.fill, auto: true }, this.via(p)), this.wait.manage, 'moving the stop'); } catch (e) { r = { error: e.message }; }
    if (r && r.ok) { p.be = true; p.note = 'stop moved to entry at +0.5R'; }
    else p.note = `stop to entry failed (${(r && r.error) || 'no answer'}): tries again next minute`;
    return true;
  }

  // ---------------------------------------------------------------- every minute
  // the NY open plan's 08:00 read (its first 2 minutes on a weekday)?
  nyoDue(end) {
    const d0 = Math.floor(end / DAY) * DAY; if (!NYO.weekday(d0)) return false;
    const T = NYO.times(d0); return end >= T.ny && end - T.ny <= LATE;
  }

  // candles + the chart's read; the NY open plan's 08:00 read tries again a few seconds later when it fails (not on a ban)
  async readChart(ch, end) {
    for (let i = 0; ; i++) {
      try {
        const c = await this.candles(ch.sym, ch.ex, end);
        return await this.read(ch, c, end);
      } catch (e) {
        if (ch.setup !== 'nyo' || i >= NYO_TRIES - 1 || !this.nyoDue(end) || /418|banned/i.test(e.message)) throw e;
        logger.warn(`[AUTO DESK] ${coinOf(ch.sym)} NY open read failed (${e.message}), again in ${Math.round(this.retryGap / 1000)} s`);
        await new Promise(r => setTimeout(r, this.retryGap));
      }
    }
  }

  async tick() {
    if (!this.loaded) return;
    const t0 = this.now();
    if (this.running) {
      if (t0 - this.runAt < STUCK) return;
      const mins = Math.round((t0 - this.runAt) / MIN);
      this.err = `a check hung for ${mins} minutes (no answer from an exchange, Telegram or the database): started a fresh one`;
      logger.error(`[AUTO DESK] ${this.err}`);
      await this.deliver(`🤖 <b>Auto-trade</b>\n⚠️ A check hung for ${mins} minutes (no answer from an exchange, Telegram or the database). A fresh check has started.`);
    }
    const gen = ++this.gen;
    this.running = true; this.runAt = t0;
    try {
      const now = this.now(), end = Math.floor(now / MIN) * MIN;
      let changed = false;
      for (const p of this.active()) {
        try { if (await this.manage(p, now)) changed = true; } catch (e) { p.note = e.message; logger.warn(`[AUTO DESK] managing #${p.id}: ${e.message}`); }
      }
      if (this.cfg.on) {
        const want = new Set(this.cfg.charts.filter(c => c.on).map(c => c.sym + '|' + c.ex));
        for (const k of [...this.data.keys()]) if (!want.has(k)) this.data.delete(k);
        for (const k of [...this.marks.keys()]) if (!this.cfg.charts.some(c => c.id === k && c.on)) this.marks.delete(k);
        for (const ch of this.cfg.charts) {
          if (!ch.on || !this.cfg.on) continue;
          const m = this.marks.get(ch.id) || { seen: null, note: '', at: 0, err: '' };
          this.marks.set(ch.id, m);
          if ((this.pauseEx[ch.ex] || 0) > this.now()) { m.hint = `${ch.ex} rate limit pause`; continue; }
          try {
            const { sig, note } = await this.readChart(ch, end);
            m.note = note; m.at = this.now(); m.err = '';
            const conf = sig ? sig.conf : 0;
            if (m.seen == null) {   // the first read only remembers: setups already on the chart are not news
              m.seen = conf;        // (except today's NY open read, within 2 minutes of 08:00: a restart then; the log stops doubles)
              // a NY open plan trade day found later (switched on, or a restart, after 08:02) is logged as skipped, so the
              // page says why nothing was placed today; once a day (the log key), not on days the plan had no trade
              if (sig && ch.setup === 'nyo' && (end - sig.conf <= LATE || sig.ok) && await this.consider(ch, sig, end, true)) changed = true;
            } else if (sig && conf > m.seen) { m.seen = conf; if (await this.consider(ch, sig, end, false, m.hint || '')) changed = true; }
            m.hint = '';
          } catch (e) {
            m.err = e.message; m.hint = e.message.slice(0, 120);
            const ban = /418|banned/i.test(e.message);
            if (ban || /too many|429|rate limit/i.test(e.message)) {
              this.pauseEx[ch.ex] = this.now() + (ban ? BACKOFF : BACKOFF_429);
              logger.warn(`[AUTO DESK] ${ch.ex} rate limited, its charts wait ${ban ? 5 : 1} minute${ban ? 's' : ''}: ${e.message}`);
            }
          }
          await nextTurn();
        }
      }
      for (const a of this.acc) {
        if (a.res || now < a.end + MIN) continue;
        try { await this.accScore(a); this.accDirty = true; } catch (e) { logger.warn(`[AUTO DESK] accumulation record ${a.id}: ${e.message}`); }
      }
      if (this.accDirty) { this.accDirty = false; await this.saveAcc(); }
      if (changed) await this.saveLog();
      if (this.gen === gen) this.err = '';
    } finally { if (this.gen === gen) this.running = false; }
  }

  // ---------------------------------------------------------------- the page
  status() {
    const now = this.now(), day = this.today(now);
    const charts = this.cfg.charts.map(ch => {
      const m = this.marks.get(ch.id), run = this.active().find(p => p.chart === ch.id);
      return { id: ch.id, at: m ? m.at : 0, note: m ? m.note : '', err: m ? m.err : '', busy: run ? run.id : 0,
        today: day.mine.filter(p => p.chart === ch.id).length, inHours: HOURS[ch.hours].ok(now, ny(now)) && ch.days.includes(ny(now).wd) };
    });
    const px = p => { const c = this.data.get(p.sym + '|' + p.ex); return c && c.all.length ? c.all[c.all.length - 1][4] : null; };
    const plans = this.plans.slice(-40).reverse().map(p => {
      const q = { ...p };
      if (p.st === 'open') { const x = px(p), e = p.fill || p.entry; if (x && e) q.nowR = Math.round((x - e) * p.dir / Math.abs(e - p.stop) * 100) / 100; }
      return q;
    });
    return { charts, plans, acc: this.accSummary(), today: { placed: day.placed, pnl: day.pnl, day: day.day }, open: this.active().length, paused: Object.values(this.pauseEx).some(t => t > now), err: this.err };
  }

  async handle(req, url, res) {
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (url.pathname !== '/api/autotrade') return json(404, { error: 'Not found' });
    try {
      if (req.method === 'POST') {
        if (!/^application\/json/i.test(req.headers['content-type'] || '')) return json(415, { error: 'JSON only' });
        const b = await new Promise((resolve, reject) => {
          let n = 0; const parts = [];
          req.on('data', d => { n += d.length; if (n <= MAX_BODY) parts.push(d); });
          req.on('end', () => { if (n > MAX_BODY) return reject(new Error('Request too large')); try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { reject(new Error('Invalid JSON')); } });
          req.on('error', reject);
        });
        const err = await this.apply(b && typeof b === 'object' ? b : {});
        if (err) return json(err.code || 400, { error: err.error, needConfirm: !!err.needConfirm });
      } else if (req.method !== 'GET') return json(405, { error: 'Method not allowed' });
      const T = this.T();
      let webTrading = null;
      try { webTrading = T && T.isOn ? await T.isOn() : null; } catch (e) { webTrading = null; }
      json(200, { cfg: this.cfg, status: this.status(), webTrading, now: this.now(), tested: TESTED, testedNyo: TESTED_NYO, max: MAX_CHARTS, hours: Object.fromEntries(Object.entries(HOURS).map(([k, v]) => [k, v.name])) });
    } catch (e) { json(/too large|invalid json/i.test(e.message) ? 400 : 500, { error: e.message }); }
  }

  // the page's changes → null, or { error, code?, needConfirm? }
  async apply(b) {
    if (!this.loaded) return { error: 'Starting up, try again in a minute', code: 503 };
    const c = this.cfg;
    if (b.action === 'master') {
      const on = b.on === true;
      if (on && !c.on && c.charts.some(x => x.on && x.mode === 'live') && b.confirm !== true) return { error: 'A chart is set to live money: confirm to start.', needConfirm: true, code: 409 };
      if (on !== c.on) { c.on = on; await this.saveCfg(); await this.deliver(on ? `🤖 <b>Auto-trade ON</b>\n${this.summary()}` : '🤖 <b>Auto-trade OFF</b>\nNo new trades. Trades already placed keep their stop, target and plan.'); }
      return null;
    }
    if (b.action === 'limits') {
      const dl = b.dayLoss != null ? num(b.dayLoss, 0, 100000) : c.dayLoss, mo = b.maxOpen != null ? num(b.maxOpen, 1, 10) : c.maxOpen;
      if (dl == null) return { error: 'Daily loss stop: 0 (off) – 100,000 USDT.' };
      if (mo == null) return { error: 'Open auto trades: 1 – 10.' };
      c.dayLoss = Math.round(dl * 100) / 100; c.maxOpen = Math.round(mo);
      await this.saveCfg();
      return null;
    }
    if (b.action === 'save') {
      const p = b.chart && typeof b.chart === 'object' ? b.chart : {};
      const old = c.charts.find(x => x.id === p.id) || null;
      const r = cleanChart(p, old);
      if (r.error) return { error: r.error };
      const ch = r.chart, same = c.charts.find(x => x.id === ch.id);
      if (!same && !old && c.charts.length >= MAX_CHARTS) return { error: `Up to ${MAX_CHARTS} charts: remove one first.` };
      const wasLive = (same || old) && (same || old).mode === 'live' && (same || old).on;
      if (ch.mode === 'live' && ch.on && !wasLive && b.confirm !== true) return { error: 'Live money: confirm first.', needConfirm: true, code: 409 };
      c.charts = c.charts.filter(x => x.id !== ch.id && (!old || x.id !== old.id));
      c.charts.push(ch);
      if (old && old.id !== ch.id) this.marks.delete(old.id);
      await this.saveCfg();
      if (ch.mode === 'live' && ch.on && !wasLive) await this.deliver(`🤖 <b>Auto-trade: LIVE money on ${esc(coinOf(ch.sym))}</b>\n${esc(this.chartLine(ch))}\n${c.on ? 'Auto trading is on: the next setup is placed with real money.' : 'Auto trading is off until you switch it on.'}`);
      return null;
    }
    if (b.action === 'remove' || b.action === 'pause') {
      const ch = c.charts.find(x => x.id === b.id);
      if (!ch) return { error: 'That chart is not on the list.' };
      if (b.action === 'remove') c.charts = c.charts.filter(x => x !== ch);
      else {
        const on = b.on === true;
        if (on && !ch.on && ch.mode === 'live' && b.confirm !== true) return { error: 'Live money: confirm first.', needConfirm: true, code: 409 };
        ch.on = on;
      }
      this.marks.delete(ch.id);
      await this.saveCfg();
      return null;
    }
    return { error: 'Unknown action' };
  }

  chartLine(ch) {
    const days = ch.days.length === 7 ? 'every day' : ch.days.map(d => WD[d]).join(' ');
    if (ch.setup === 'nyo') return `${coinOf(ch.sym)} ${ch.ex} · NY open plan · ${ch.side === 'both' ? 'SELL + BUY days' : ch.side === 'short' ? 'SELL days only' : 'BUY days only'} · ${ch.mode === 'live' ? 'LIVE' : 'paper'} $${ch.margin} × ${ch.lev} · ${days} · 08:00–14:30 New York${ch.thin === false ? ' · skips thin mornings' : ''}`;
    return `${coinOf(ch.sym)} ${ch.ex} · ${label(ch)} · ${ch.side === 'both' ? 'long + short' : ch.side + ' only'} · ${ch.mode === 'live' ? 'LIVE' : 'paper'} $${ch.margin} × ${ch.lev} · ${days} · ${HOURS[ch.hours].name}`;
  }

  summary() {
    const on = this.cfg.charts.filter(c => c.on), tested = [...new Set(on.map(c => (c.setup === 'nyo' ? TESTED_NYO : TESTED)))];
    return (on.length ? on.map(c => '• ' + esc(this.chartLine(c))).join('\n') : 'No chart is switched on yet.') +
      `\nLimits: ${this.cfg.maxOpen} open at a time${this.cfg.dayLoss > 0 ? `, stop for the day at −$${this.cfg.dayLoss}` : ''}.\n<i>${esc((tested.length ? tested : [TESTED]).join(' '))}</i>`;
  }
}

module.exports = { DeskAuto, cleanChart, cleanCfg, ny, apOutcome, mergeTo, HOURS, TFS, DEFAULTS, CHART_DEFAULTS, MAX_CHARTS, LATE, TESTED_NYO };
