/* ReplayDesk · NY open plan (Indicators → "NY open plan"): our own New York open strategy, read the way we read the chart
   by hand, with every past setup played out on the chart — wins, losses and break-evens.
   The read uses yesterday (the previous UTC day: its high PDH, low PDL, green or red) and the MORNING = 00:00 UTC → 08:00
   New York (the desk's New York open line; 13:00 UTC in winter, 12:00 in summer):
     ▼ SELL  yesterday closed green; the morning pushed up to within a quarter of yesterday's range of PDH but did not hold
             above it (its high at / under PDH, or the last close before 08:00 back under it), and it is not a day that broke
             PDL with the POC holding at it. Sell at the 08:00 open, stop 1% above, TP1–TP4 at 1 / 2 / 3 / 4% (close 33%,
             then 50%, 50%, the rest), stop to entry once TP1 fills.
             Accumulation day (added 28 Nov 2026): a SELL day whose yesterday's New York session (08:00–17:00 NY) moved under
             0.75× the median of the 20 sessions before it, with under 10% of the morning profile's volume in its top fifth →
             the plan still SELLS; the BUY at the 08:00 open it points to (the same exits mirrored: stop 1% under, TP1–TP4 at
             1 / 2 / 3 / 4%) is only recorded and drawn faintly (it beat the SELL 2023–25 but lost all 5 BTC ones in 2026).
     ▲ BUY   the morning broke above PDH, the last close before 08:00 is still above it, and the morning's volume profile POC
             (the price with the most volume: 50 rows over the morning's high–low, each 1-minute candle's volume spread
             evenly over its high–low) sits at PDH or above (−0.2%). Buy limit at the POC from 08:00 to 10:30 New York, only
             when the POC is under the 08:00 open; stop 0.2% under PDH or the POC (the lower one, at least 0.3% away);
             TP1–TP4 at 1 / 2 / 3 / 4R with the same closes; stop to entry once price has gone +0.5R our way.
     Both are flat at 14:30 New York. Fees in: 0.05% market (entry at the open, stops, the 14:30 close), 0.02% limit / TP.
     Morning volume: the morning's volume against the average of the 20 weekday mornings before it. Thin = under 80%.
   The rules are the same code as the backtest that found them (Binance BTC 1-minute candles, Jan 2023 – Oct 2026: TESTED).
   Weekdays only. Data: the coin's 1-hour candles (yesterday, the morning, 20 days of morning volume) and the 1-minute
   candles of each setup day, from Binance / Bybit in this browser. Closed candles up to the clock only: in a replay the
   day's read shows at 08:00 New York and its trade plays out as the clock moves. */
(function () {
  'use strict';
  // ================================================================ the rules (plain functions: the Node test loads these)
  const MIN = 60e3, HOUR = 36e5, DAY = 864e5;
  const F_LIM = 0.0002, F_MKT = 0.0005, MINSTOP = 0.003, ROWS = 50, SELL_STOP = 0.01, BUY_BE = 0.5, THIN = 0.8;
  // ranged SELL day → BUY: yesterday's New York session moved under 0.75× its usual high–low and the morning profile has
  // under 10% of its volume in its top fifth (a thin top over heavy volume = accumulation)
  const RANGED = 0.75, TOP_FADE = 0.10;
  const LADDER = [[1, 0.33], [2, 0.5], [3, 0.5], [4, 1]];   // [R, share of what is left]
  const dowOf = (y, m, d) => new Date(Date.UTC(y, m, d)).getUTCDay();
  // US summer time: 2nd Sunday of March to the 1st Sunday of November (by the UTC date)
  const dst = (y, m, d) => { const s = 8 + ((7 - dowOf(y, 2, 1)) % 7), e = 1 + ((7 - dowOf(y, 10, 1)) % 7), v = m * 100 + d; return v >= 200 + s && v < 1000 + e; };
  const nyOff = t => { const x = new Date(t); return (dst(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()) ? 4 : 5) * HOUR; };
  const nyAt = (d0, hh, mm) => { const x = new Date(d0); return Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate(), hh, mm) + nyOff(d0); };
  const times = d0 => ({ b0: d0, ny: nyAt(d0, 8, 0), lim: nyAt(d0, 10, 30), end: nyAt(d0, 14, 30) });
  const weekday = d0 => { const w = new Date(d0).getUTCDay(); return w !== 0 && w !== 6; };

  // 1-minute candles [t, o, h, l, c, v, …] → arrays by minute from t0 to t1; candles not closed by the clock are left out
  function grid(ks, t0, t1, clock) {
    const n = Math.max(0, Math.round((t1 - t0) / MIN)), O = new Float64Array(n).fill(NaN), H = new Float64Array(n), L = new Float64Array(n), C = new Float64Array(n), V = new Float64Array(n);
    for (const k of ks) { const m = Math.round((k[0] - t0) / MIN); if (m < 0 || m >= n || k[0] + MIN > clock) continue; O[m] = +k[1]; H[m] = +k[2]; L[m] = +k[3]; C[m] = +k[4]; V[m] = +k[5]; }
    return { t0, n, O, H, L, C, V, ok: m => m >= 0 && m < n && !isNaN(O[m]) };
  }
  function range(G, a, b) { let h = -Infinity, l = Infinity, n = 0, o = NaN, c = NaN; for (let m = a; m < b; m++) if (G.ok(m)) { h = Math.max(h, G.H[m]); l = Math.min(l, G.L[m]); n++; if (isNaN(o)) o = G.O[m]; c = G.C[m]; } return { h, l, n, o, c }; }
  // the morning's point of control: ROWS rows from lo to hi, each candle's volume spread evenly over the rows its high–low covers
  function prof(G, a, b, lo, hi) {
    const w = (hi - lo) / ROWS, v = new Float64Array(ROWS); if (!(w > 0)) return null;
    for (let m = a; m < b; m++) { if (!G.ok(m) || !(G.V[m] > 0)) continue; const x = Math.max(0, Math.min(ROWS - 1, Math.floor((G.L[m] - lo) / w))), y = Math.max(0, Math.min(ROWS - 1, Math.floor((G.H[m] - lo) / w))), q = G.V[m] / (y - x + 1); for (let r = x; r <= y; r++) v[r] += q; }
    return v;
  }
  function poc(G, a, b, lo, hi) {
    const v = prof(G, a, b, lo, hi); if (!v) return NaN;
    let p = 0; for (let r = 1; r < ROWS; r++) if (v[r] > v[p]) p = r; return lo + (p + 0.5) * (hi - lo) / ROWS;
  }
  // the share of the profile's volume in its top fifth (an even spread would be 0.2)
  function topShare(G, a, b, lo, hi) {
    const v = prof(G, a, b, lo, hi); if (!v) return null;
    let t = 0, s = 0; for (let r = 0; r < ROWS; r++) { t += v[r]; if (r >= ROWS * 0.8) s += v[r]; } return t > 0 ? s / t : null;
  }
  // the New York session of the UTC day d0 (08:00–17:00 New York, as the desk's Sessions box draws it, weekends too) from
  // 1-hour candles: its high–low over its open, or null when hours are missing
  function nySession(h1, d0, clock) { const a = nyAt(d0, 8, 0), s = hourSpan(h1, a, a + 9 * HOUR, clock); return s.n >= 7 ? (s.h - s.l) / s.o : null; }
  // yesterday's session against the median of the 20 sessions before it: { rq, prev, med } or null
  function sessRatio(h1, d0, clock) {
    const prev = nySession(h1, d0 - DAY, clock); if (prev == null) return null;
    const h = []; for (let i = 2; i <= 21; i++) { const x = nySession(h1, d0 - i * DAY, clock); if (x != null) h.push(x); }
    if (h.length < 15) return null;
    h.sort((a, b) => a - b); const med = h[Math.floor(h.length / 2)];
    return med > 0 ? { rq: prev / med, prev, med } : null;
  }
  // which read the morning gives. pd = yesterday { o, h, l, c } · pre = the morning { h, l, c } · P = its POC
  function setOf(pd, pre, P) {
    const R = pd.h - pd.l, up = pd.c > pd.o, c = pre.c;
    if (pre.h > pd.h && c > pd.h && P >= pd.h * (1 - 0.002)) return 'L2';           // ▲ BUY: broke PDH, held, POC at / above it
    if (pre.l < pd.l && c < pd.l && P <= pd.l * (1 + 0.002)) return 'S2';            // broke PDL, POC held at it: no trade
    if (up && pre.h >= pd.h - 0.25 * R && (pre.h <= pd.h || c < pd.h)) return 'S1';   // ▼ SELL: green yesterday, ranged under PDH
    if (!up && pre.l <= pd.l + 0.25 * R && (pre.l >= pd.l || c > pd.l)) return 'L1';  // swept toward PDL, held: no trade (lost in every test)
    return null;
  }
  // TP1–TP4 ladder from minute j (filled at `entry`), stop first in every minute, flat at endM. checkFirst = false: the fill
  // minute only checks the stop. beAt: stop to entry once price went that many R our way (0 = only at TP1). cm = minutes
  // closed by the clock: a trade still running there comes back with done: false.
  function ladder(G, side, j, entry, stop, endM, inFee, checkFirst, beAt, cm) {
    const risk = Math.abs(entry - stop); if (!(risk > 0)) return null;
    const upto = Math.min(endM, cm == null ? endM : cm), ev = [];
    let left = 1, Rb = 0, fee = inFee * entry, s = stop, k = 0, last = -1, be = false;
    const out = (kind, m, px) => ({ Rb, Ra: Rb - fee / risk, kind, tp: k, be, ev, m, px, done: true, left: 0, stopNow: s });
    for (let m = j; m < upto; m++) {
      if (!G.ok(m)) continue; last = m;
      if (side > 0 ? G.L[m] <= s : G.H[m] >= s) { Rb += left * side * (s - entry) / risk; fee += left * F_MKT * s; ev.push({ m, k: 'out', px: s }); return out(k ? 'be' : be ? 'be0' : 'stop', m, s); }
      if (m === j && !checkFirst) continue;
      if (beAt && !be && (side > 0 ? G.H[m] >= entry + beAt * risk : G.L[m] <= entry - beAt * risk)) { be = true; s = entry; ev.push({ m, k: 'be' }); }
      while (k < LADDER.length) {
        const [x, f] = LADDER[k], tp = entry + side * x * risk;
        if (!(side > 0 ? G.H[m] >= tp : G.L[m] <= tp)) break;
        const q = k === LADDER.length - 1 ? left : left * f; Rb += q * x; fee += q * F_LIM * tp; left -= q; k++; ev.push({ m, k: 'tp', n: k, px: tp, q });
        if (k === 1) { if (!be) ev.push({ m, k: 'be' }); s = entry; be = true; }
      }
      if (left <= 1e-9) return out('target', m, entry + side * LADDER[LADDER.length - 1][0] * risk);
    }
    if (upto < endM) {   // the clock is inside the trade: what is banked so far, and where the rest stands
      const px = last >= 0 ? G.C[last] : entry;
      return { Rb, Ra: Rb - fee / risk, kind: 'open', tp: k, be, ev, m: last >= 0 ? last : j, px, done: false, left, stopNow: s, now: Rb + left * side * (px - entry) / risk - fee / risk };
    }
    if (last < 0) return null;
    Rb += left * side * (G.C[last] - entry) / risk; fee += left * F_MKT * G.C[last]; ev.push({ m: last, k: 'out', px: G.C[last] });
    return out('time', last, G.C[last]);
  }
  // one weekday's read and trade. o = { d0 (00:00 UTC), prev: yesterday { o, h, l, c }, ks: the day's 1-minute candles from
  // 00:00 UTC, clock, hist: the morning volumes of the weekdays before it (oldest first), sess: sessRatio() of the day
  // (without it no day counts as ranged), flip: true = an accumulation day buys instead (off: its BUY is only recorded, r.acc) }
  function day(o) {
    const T = times(o.d0), G = grid(o.ks || [], T.b0, T.end, o.clock), mi = t => Math.round((t - T.b0) / MIN);
    const ny = mi(T.ny), lim = mi(T.lim), end = mi(T.end), cm = Math.max(0, Math.min(end, Math.floor((o.clock - T.b0) / MIN)));
    const pd = o.prev, r = { d0: o.d0, T, pdh: pd.h, pdl: pd.l, up: pd.c > pd.o, cm, ny, lim, end, forming: cm < ny, set: null };
    const me = Math.min(ny, cm), pre = range(G, 0, me); r.pre = pre;
    if (!pre.n) { r.why = 'nodata'; return r; }
    r.poc = poc(G, 0, me, pre.l, pre.h);
    let mv = 0; for (let m = 0; m < me; m++) if (G.ok(m)) mv += G.V[m];
    const h20 = (o.hist || []).slice(-20); r.mv = mv;
    if (h20.length === 20) { r.avg = h20.reduce((a, x) => a + x, 0) / 20; r.ratio = r.avg > 0 ? mv / (r.avg * me / ny) : null; r.thin = r.forming || r.ratio == null ? null : r.ratio < THIN; }
    const s = setOf(pd, pre, r.poc);
    if (r.forming) { r.lean = s; return r; }   // still before 08:00: what it looks like so far
    if (pre.n < 0.9 * ny) { r.why = 'gap'; return r; }
    r.set = s;
    if (s !== 'S1' && s !== 'L2') return r;
    if (s === 'S1') {   // ranged? (yesterday's NY session tight, a thin top on the morning profile)
      r.rq = o.sess ? o.sess.rq : null; r.top20 = topShare(G, 0, me, pre.l, pre.h);
      r.ranged = r.rq != null && r.top20 != null && r.rq < RANGED && r.top20 < TOP_FADE;
      r.flip = r.ranged && o.flip === true;
    }
    if (!G.ok(ny)) { r.wait = true; return r; }   // the 08:00 candle has not closed yet
    r.open = G.O[ny];
    if (r.ranged) {   // accumulation day: the BUY at the open, the same exits mirrored — recorded (traded only with flip: true)
      const e = r.open, st = e * (1 - SELL_STOP);
      r.acc = { side: 1, kind: 'open', flip: true, entry: e, stop: st, tps: LADDER.map(([x]) => e + x * (e - st)), fillT: T.ny, res: ladder(G, 1, ny, e, st, end, F_MKT, true, 0, cm) };
      if (r.flip) { r.trade = r.acc; return r; }
    }
    if (s === 'S1') {
      const e = r.open, st = e * (1 + SELL_STOP);
      r.trade = { side: -1, kind: 'open', entry: e, stop: st, tps: LADDER.map(([x]) => e - x * (st - e)), fillT: T.ny, res: ladder(G, -1, ny, e, st, end, F_MKT, true, 0, cm) };
      return r;
    }
    const P = r.poc;
    if (!(P < r.open)) { r.skip = 'above'; return r; }   // the POC is not under the 08:00 open: no limit to wait at
    let st = Math.min(pd.h, P) * (1 - 0.002); if (P - st < MINSTOP * P) st = P * (1 - MINSTOP);
    r.limit = { px: P, stop: st };
    for (let m = ny; m < Math.min(lim, cm); m++) {
      if (!G.ok(m) || !(G.L[m] <= P)) continue;
      const e = Math.min(P, G.O[m]); if (e - st <= 0) { r.skip = 'gap'; return r; }
      r.trade = { side: 1, kind: 'limit', entry: e, stop: st, tps: LADDER.map(([x]) => e + x * (e - st)), fillT: T.b0 + m * MIN, res: ladder(G, 1, m, e, st, end, F_LIM, false, BUY_BE, cm) };
      return r;
    }
    r.skip = cm >= lim ? 'nofill' : 'waiting';
    return r;
  }
  // yesterday and the morning from 1-hour candles [t, o, h, l, c, v] (oldest first): the same numbers the minutes give
  function hourSpan(h1, a, b, clock) {
    let lo = 0, hi = h1.length; while (lo < hi) { const m = (lo + hi) >> 1; if (h1[m][0] < a) lo = m + 1; else hi = m; }
    let H = -Infinity, L = Infinity, o = NaN, c = NaN, v = 0, n = 0;
    for (let i = lo; i < h1.length && h1[i][0] < b; i++) { const k = h1[i]; if (k[0] + HOUR > clock) break; H = Math.max(H, +k[2]); L = Math.min(L, +k[3]); if (isNaN(o)) o = +k[1]; c = +k[4]; v += +k[5]; n++; }
    return { h: H, l: L, o, c, v, n };
  }
  const CORE = { MIN, HOUR, DAY, F_LIM, F_MKT, LADDER, ROWS, THIN, RANGED, TOP_FADE, dst, nyOff, times, weekday, grid, range, poc, topShare, nySession, sessRatio, setOf, ladder, day, hourSpan };
  if (typeof module === 'object' && module.exports) { module.exports = CORE; return; }

  // ================================================================ the desk
  const RD = window.__rd, pop = document.querySelector('[data-indpop]');
  if (!RD || !pop) return;
  const { U, R } = RD, u = RD.util, X = RD.ext, store = RD.store, { esc } = u;
  const P = Object.assign({ on: false, sell: true, buy: true, thin: true, days: 90, risk: 50, today: true, pause: true, calls: false, past: true }, store.get('rd-nyo-v1', null) || {});
  const save = () => store.set('rd-nyo-v1', P);
  const SPANS = [30, 90, 180, 365];
  if (!SPANS.includes(P.days)) P.days = 90;
  if (!(P.risk > 0)) P.risk = 50;
  const PM = P;   // the main chart's settings (a Compare chart passes its own: HO.P)
  const TESTED = 'Our own rules, tested before trading them: Binance BTC 1-minute candles, Jan 2023 – Oct 2026, every weekday, fees in. ▼ SELL 288 trades, 56% won, +0.07R a trade (normal / busy mornings +0.15R, thin about 0). ▲ BUY 43 trades, +0.31R a trade. Both together +32R = +$1,609 at $50 risk, about $35 a month, with losing stretches: 2025 −$223, worst drop −$695, 17 of 46 months down. ETH and SOL made a little, BNB, DOGE and ADA lost: this is a BTC plan. Accumulation days (a SELL day after a tight New York session, thin top on the morning profile) still sell; the BUY they point to is only recorded: it beat the SELL in 2023–25 but lost all 5 BTC accumulation days of 2026. Paper-trade it before real money.';
  const fp = v => u.fp(v), sg = (x, d = 2) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(d);
  const usd = r => (r >= 0 ? '+$' : '−$') + Math.abs(r * P.risk).toFixed(0);
  const nyHM = t => new Date(t - nyOff(t)).toISOString().slice(11, 16);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dname = d0 => { const d = new Date(d0); return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}${d.getUTCFullYear() !== new Date().getUTCFullYear() ? ' ' + d.getUTCFullYear() : ''}`; };
  const pctOf = (a, b) => (100 * Math.abs(a - b) / b).toFixed(2) + '%';
  const dayOf = t => Math.floor(t / DAY) * DAY;

  // make(HO): the plan on one chart — its candles, every day's read and trade, the boxes, marks and legend. HO = { sym(), ex(),
  // tf(), on() (its tick), loud (toasts + replay pause), t2x(t), p2y(p), box, hoverPt(), hoverBar(), fp(v), redraw(), legend() } and,
  // on the main chart only, the 🎯 calls and the picked trade: callOf(d0), hideDay(d0), openCall(), onReset(), score(clock), after(),
  // focus(), focused(), extraMarks(), extra(short). The settings (sides, thin, days, risk, today): HO.P, else the main chart's P.
  function make(HO) {
    const P = HO.P || PM, usd = r => (r >= 0 ? '+$' : '−$') + Math.abs(r * P.risk).toFixed(0);   // this chart's sides / thin / today / days / risk
    const fp = v => HO.fp(v), focus = () => (HO.focus ? HO.focus() : null), hide = d0 => !!(HO.hideDay && HO.hideDay(d0));
    // 'Past days' off: the chart draws only the day on the clock (and a trade picked from the list); the list and the numbers keep every day
    const onChart = r => !(P.past === false && r.d0 < dayOf(u.nowT()) && r.d0 !== focus());
    const tfOk = () => !!(u.TF[HO.tf()] && u.TF[HO.tf()].ms <= 4 * HOUR);
    const want = () => HO.on() && HO.ex() !== 'fx';
    // ---------------------------------------------------------------- data: 1-hour candles + each setup day's 1-minute candles
    const D = { key: '', h1: [], h1a: 0, h1b: 0, k1: new Map(), res: new Map(), busy: false, again: false, err: '', gen: 0, need: 0, got: 0, list: [], today: null, seen: null, at: 0 };
    function reset() { if (HO.onReset) HO.onReset(); D.gen++; D.key = ''; D.h1 = []; D.h1a = D.h1b = 0; D.k1 = new Map(); D.res = new Map(); D.err = ''; D.need = D.got = 0; D.list = []; D.today = null; D.seen = null; }
    function addH1(ks) { const m = new Map(D.h1.map(k => [k[0], k])); for (const k of ks) m.set(k[0], k); D.h1 = [...m.values()].sort((a, b) => a[0] - b[0]); }
    // the weekdays in view and which need their minutes: SELL / BUY candidates (decided from the hours) and the clock's own day
    function plan(clock) {
      const last = dayOf(clock), out = [];
      for (let d0 = last - P.days * DAY; d0 <= last; d0 += DAY) {
        if (!weekday(d0)) continue;
        const T = times(d0), pd = hourSpan(D.h1, d0 - DAY, d0, clock); if (pd.n < 22) continue;
        const mo = hourSpan(D.h1, d0, T.ny, clock), R0 = pd.h - pd.l, up = pd.c > pd.o, today = d0 === last;
        const cand = today || !!(P.calls && HO.callOf && HO.callOf(d0)) || (mo.n > 0 &&((mo.h > pd.h && mo.c > pd.h) || (up && mo.h >= pd.h - 0.25 * R0 && (mo.h <= pd.h || mo.c < pd.h))));
        out.push({ d0, T, pd: { o: pd.o, h: pd.h, l: pd.l, c: pd.c }, cand, today });
      }
      return out;
    }
    const minuteTo = d0 => Math.min(times(d0).end, Math.floor(Date.now() / MIN) * MIN);
    const needDay = d0 => { const c = D.k1.get(d0); return !c || c.to < minuteTo(d0); };
    async function fetchDay(d0, g) {
      const T = times(d0), c0 = D.k1.get(d0), from = c0 ? c0.to : T.b0, to = minuteTo(d0); if (from >= to) return;
      const ks = await u.fetchRange(HO.sym(), '1m', from, to, HO.ex());
      if (g !== D.gen) return;
      const c = D.k1.get(d0) || { ks: [], to: T.b0 }, lastT = c.ks.length ? c.ks[c.ks.length - 1][0] : -1;
      for (const k of ks) if (k[0] > lastT && k[0] < to) c.ks.push(k);
      c.to = to; D.k1.set(d0, c); D.res.delete(d0);
    }
    async function load() {
      if (!want()) { if (D.key) { reset(); redraw(); } return; }
      if (D.busy) { D.again = true; return; }
      const key = HO.ex() + '|' + HO.sym(); if (key !== D.key) { reset(); D.key = key; }
      const g = D.gen, clock = u.nowT(), last = dayOf(clock);
      const a = last - (P.days + 32) * DAY, b = Math.min(Math.floor(Date.now() / HOUR) * HOUR, last + DAY);
      D.busy = true; D.at = Date.now();
      try {
        if (!D.h1.length) { addH1(await u.fetchRange(HO.sym(), '1H', a, b, HO.ex())); if (g !== D.gen) return; D.h1a = a; D.h1b = b; HO.legend(); }
        else {
          if (a < D.h1a) { addH1(await u.fetchRange(HO.sym(), '1H', a, D.h1a, HO.ex())); if (g !== D.gen) return; D.h1a = a; }
          if (b > D.h1b) { addH1(await u.fetchRange(HO.sym(), '1H', D.h1b, b, HO.ex())); if (g !== D.gen) return; D.h1b = b; }
        }
        const todo = plan(clock).filter(x => x.cand && needDay(x.d0)).reverse();   // newest first: the days on screen fill in first
        D.need = todo.length; D.got = 0; if (todo.length > 1) HO.legend();
        let i = 0;
        const worker = async () => { while (i < todo.length && g === D.gen) { const x = todo[i++]; await fetchDay(x.d0, g); D.got++; if (D.got % 5 === 0 && g === D.gen) compute(); } };
        await Promise.all([worker(), worker(), worker()]);
        if (g !== D.gen) return;
        D.err = ''; D.need = D.got = 0; compute();
      } catch (e) { if (g === D.gen) { D.err = e.message || String(e); D.need = D.got = 0; HO.legend(); } }
      finally { D.busy = false; if (D.again) { D.again = false; setTimeout(load, 30); } }
    }

    // ---------------------------------------------------------------- every day's read and trade, up to the clock
    function compute() {
      if (!D.key) return;
      const clock = u.nowT(), last = dayOf(clock), days = plan(clock), L = [];
      const mv = [];   // [d0, morning volume] of every weekday with its whole morning in, oldest first (busy / thin)
      for (let d0 = dayOf(D.h1a) + DAY; d0 <= last; d0 += DAY) {
        if (!weekday(d0)) continue;
        const T = times(d0); if (T.ny > clock) continue;
        const mo = hourSpan(D.h1, d0, T.ny, clock); if (mo.n >= 0.9 * (T.ny - d0) / HOUR) mv.push([d0, mo.v]);
      }
      for (const x of days) {
        if (!x.cand) continue;
        const c = D.k1.get(x.d0); if (!c) continue;
        const fin = x.T.end <= clock && c.to >= x.T.end;
        let r = fin ? D.res.get(x.d0) : null;
        if (!r) {
          r = day({ d0: x.d0, prev: x.pd, ks: c.ks, clock, hist: mv.filter(h => h[0] < x.d0).map(h => h[1]), sess: sessRatio(D.h1, x.d0, clock) });
          if (fin) D.res.set(x.d0, r);
        }
        L.push(r);
      }
      D.list = L;
      D.today = weekday(last) ? (L.find(r => r.d0 === last) || null) : null;
      // the day's read just came in (08:00 New York): a toast, and the replay pauses if asked
      const td = D.today, sig = td && (td.set === 'S1' || td.set === 'L2') ? td.d0 + td.set + (td.flip ? 'A' : '') : '';
      if (D.seen !== null && sig && sig !== D.seen && !hide(td.d0)) {   // (a day still waiting for your 🎯 call: told after it)
        if (HO.loud && R.on && R.playing && P.pause) RD.pause();
        if (HO.loud) RD.toast(`🗽 NY open plan · ${u.coin(HO.sym())} ${td.flip ? '▲ accumulation day: buy the 08:00 open (instead of the SELL)' : td.set === 'S1' ? `▼ SELL day: sell at the 08:00 open${td.ranged ? ' · accumulation day: its BUY is recorded, not traded' : ''}` : `▲ BUY day: buy limit at the POC ${fp(td.poc)} until 10:30 NY`}`, td.set === 'S1' && !td.flip ? 'down' : 'up');
      }
      D.seen = sig;
      if (HO.score) HO.score(clock);
      redraw(); if (HO.after) HO.after();
    }
    function redraw() { HO.redraw(); }

    // what shows: trades of the ticked sides, thin mornings unless left out
    const sideOk = r => (r.set === 'S1' ? P.sell : P.buy) && (P.thin || r.thin !== true);
    // (the day waiting for your 🎯 call is left out until you call it)
    const trades = () => (HO.on() ? D.list.filter(r => r.trade && r.trade.res && sideOk(r) && !hide(r.d0)) : []);
    // accumulation days: the BUY each one points to, recorded (the plan sold) — shown with the SELL days' ticks
    const records = () => (HO.on() && P.sell ? D.list.filter(r => r.acc && !r.flip && r.acc.res && sideOk(r) && !hide(r.d0)) : []);
    const noFills = () => (HO.on() && P.buy ? D.list.filter(r => r.set === 'L2' && !r.trade && (r.skip === 'nofill' || r.skip === 'above') && sideOk(r) && !hide(r.d0)) : []);
    const state = r => { const x = r.trade.res; return !x.done ? 'open' : x.Ra > 0 ? 'win' : x.kind === 'be0' ? 'be' : 'loss'; };
    const SIGN = { win: '✓', loss: '✗', be: 'BE', open: '…' };
    const exitT = r => r.T.b0 + (r.trade.res.m + 1) * MIN;   // the close of the minute it ended (or the last minute in)
    // ---------------------------------------------------------------- marks on the candles
    function marks() {
      if (!HO.on() || !tfOk()) return [];
      const out = trades().filter(onChart).map(r => {
        // the arrow points the trade's way; its colour is the result (green won, red lost, grey break-even)
        const up = r.trade.side === 1, st = state(r), x = r.trade.res;
        const c = st === 'win' ? RD.COL.up : st === 'loss' ? RD.COL.down : st === 'open' ? (up ? RD.COL.up : RD.COL.down) : (RD.COL.muted || '#8b93a7');
        return { t: r.trade.fillT, position: up ? 'belowBar' : 'aboveBar', color: c, shape: up ? 'arrowUp' : 'arrowDown', size: 1.5, text: `NY ${up ? 'BUY' : 'SELL'} ${st === 'open' ? '…' : `${SIGN[st]} ${sg(x.Ra, 1)}R`}` };
      });
      for (const r of noFills().filter(onChart)) out.push({ t: r.T.ny, position: 'belowBar', color: u.hexA(RD.COL.muted || '#8b93a7', 0.7), shape: 'circle', text: r.skip === 'above' ? `no trade · POC ${fp(r.poc)} above open ${fp(r.open)} (1m)` : `no trade · buy limit ${fp(r.limit.px)} not filled` });   // the plan's own POC: from 1-minute candles, so it can differ from a 15m / 30m volume profile
      for (const r of records().filter(onChart)) {   // faint: a record, not a trade
        const x = r.acc.res, c = !x.done ? RD.COL.up : x.Ra > 0 ? RD.COL.up : x.Ra < 0 ? RD.COL.down : (RD.COL.muted || '#8b93a7');
        out.push({ t: r.T.ny, position: 'belowBar', color: u.hexA(c, 0.5), shape: 'arrowUp', size: 1, text: `ACC BUY ${!x.done ? '…' : `${x.Ra > 0 ? '✓' : x.Ra < 0 ? '✗' : 'BE'} ${sg(x.Ra, 1)}R`} (record)` });
      }
      if (HO.extraMarks) for (const q of HO.extraMarks()) out.push(q);
      return out;
    }

    // ---------------------------------------------------------------- boxes, fills and results
    function layout(W) {
      const ok = (...v) => v.every(q => q != null && isFinite(q)), out = [], xs = t => { const x = HO.t2x(t); return x == null ? null : Math.max(-60, Math.min(W + 60, x)); };
      for (const r of trades().filter(onChart)) {
        const t = r.trade, x0 = xs(t.fillT), open = !t.res.done, x1 = open ? W : xs(exitT(r));
        if (!ok(x0, x1) || x1 < -20 || x0 > W + 20) continue;
        const top = t.tps[t.res.done ? Math.max(0, t.res.tp - 1) : 0];
        const b = { r, x0, x1: Math.max(x1, x0 + 6), open, ye: HO.p2y(t.entry), ys: HO.p2y(t.stop), yt: HO.p2y(t.res.tp ? t.tps[t.res.tp - 1] : t.tps[0]), y4: HO.p2y(t.tps[3]), yx: HO.p2y(t.res.px), top };
        if (ok(b.ye, b.ys, b.yt, b.yx)) out.push(b);
      }
      return out;
    }
    function hovered(items) {
      const p = HO.hoverPt();
      if (p) {
        let best = null, bw = Infinity;
        for (const b of items) { const top = Math.min(b.ys, b.yt, b.ye), bot = Math.max(b.ys, b.yt, b.ye), w = b.x1 - b.x0; if (p.x >= b.x0 - 4 && p.x <= b.x1 + 4 && p.y >= top - 8 && p.y <= bot + 8 && w < bw) { best = b; bw = w; } }
        if (best) return best;
      }
      const hb = HO.hoverBar(); if (!hb) return null;
      return items.find(b => u.bucket(b.r.trade.fillT, HO.tf()) === hb[0]) || null;
    }
    const hline = (g, x0, x1, y, col, dash, w = 1) => { if (y == null) return; g.strokeStyle = col; g.lineWidth = w; g.setLineDash(dash || []); g.beginPath(); g.moveTo(x0, Math.round(y) + 0.5); g.lineTo(x1, Math.round(y) + 0.5); g.stroke(); g.setLineDash([]); };
    const POCC = () => (document.documentElement.dataset.theme === 'light' ? '#c026d3' : '#e879f9');
    function draw(g, W, z) {
      if (!HO.on() || !tfOk()) return;
      const COL = RD.COL, items = layout(W), hov = hovered(items) || items.find(b => b.r.d0 === focus()) || null;
      if (z === 'bottom') {
        const fo = focus() != null ? items.find(b => b.r.d0 === focus()) : null;   // the picked trade's day, softly shaded
        if (fo) { const xa = HO.t2x(fo.r.T.b0), xb = HO.t2x(fo.r.T.end); if (xa != null && xb != null) { g.fillStyle = u.hexA(COL.text, 0.045); g.fillRect(Math.max(0, xa), 0, Math.min(W, xb) - Math.max(0, xa), HO.box.clientHeight); } }
        for (const b of items) {
          const w = b.x1 - b.x0, big = b === hov || b.open;
          g.fillStyle = u.hexA(COL.down, big ? 0.2 : 0.11); g.fillRect(b.x0, Math.min(b.ye, b.ys), w, Math.abs(b.ys - b.ye));
          g.fillStyle = u.hexA(COL.up, big ? 0.22 : 0.13); g.fillRect(b.x0, Math.min(b.ye, b.yt), w, Math.abs(b.yt - b.ye));
        }
        return;
      }
      // today's levels: PDH / PDL, the morning POC, the 08:00 New York line
      const td = D.today;
      if (P.today && td && td.pre && td.pre.n) {
        const T = td.T, xa = HO.t2x(T.b0), xn = HO.t2x(T.ny), clock = u.nowT();
        if (xa != null && xa < W) {
          const x0 = Math.max(0, xa), lab = (t, y, c, below) => { if (y != null) RD.label(g, t, W - 4, y + (below ? 9 : -9), c, 'right'); };
          const yh = HO.p2y(td.pdh), yl = HO.p2y(td.pdl), yp = isFinite(td.poc) ? HO.p2y(td.poc) : null;
          const near = yh != null && yp != null && Math.abs(yp - yh) < 20;   // PDH and the POC close together: labels on the outer sides
          // PDH / PDL in the desk's own PDH / PDL look (cyan, filled tags); with Indicators → PDH / PDL on, that draws them already
          // (a second, amber pair on the same lines covered its tags: 21 Dec)
          if (!(RD.U.pdhl && RD.PDAY)) {
            const pc = RD.pdCol(), ink = RD.pdInk(), tag = (t, y, below) => { if (y != null) RD.label(g, t, W - 4, y + (below ? 10 : -10), ink, 'right', pc); };
            hline(g, x0, W, yh, pc, [], 2); tag(`PDH ${fp(td.pdh)}`, yh, near && yh > yp);
            hline(g, x0, W, yl, pc, [], 2); tag(`PDL ${fp(td.pdl)}`, yl, true);
          }
          if (yp != null) {   // its tag steps a row away from a PDH / PDL tag it would cover (the PDL tag sat under "Morning POC": 21 Dec)
            hline(g, x0, W, yp, u.hexA(POCC(), 0.9), [2, 3], 1.5);
            const t = `${td.forming ? 'POC so far' : 'Morning POC'} ${fp(td.poc)}`;
            const pdTags = [yh != null ? yh + (!(RD.U.pdhl && RD.PDAY) && near && yh > yp ? 10 : -10) : null, yl != null ? yl + 10 : null];
            const gap = yy => Math.min(99, ...pdTags.filter(q => q != null).map(q => Math.abs(q - yy)));
            let below = near && yp > yh; if (gap(yp + (below ? 9 : -9)) < 16 && gap(yp + (below ? -9 : 9)) > gap(yp + (below ? 9 : -9))) below = !below;   // the freer side of its line
            if (RD.edgeLabel) RD.edgeLabel(g, t, W - 4, yp + (below ? 9 : -9), POCC(), below ? 1 : -1); else lab(t, yp, POCC(), below);
          }
          if (xn != null && xn > -2 && xn < W + 2) {
            g.strokeStyle = u.hexA('#fb923c', 0.9); g.lineWidth = 1; g.setLineDash([]); g.beginPath(); g.moveTo(Math.round(xn) + 0.5, 0); g.lineTo(Math.round(xn) + 0.5, HO.box.clientHeight); g.stroke();
            RD.label(g, clock < T.ny ? '08:00 NY · the read' : '08:00 NY', xn + 3, 30, '#fb923c', 'left');
          }
        }
      }
      for (const b of items) {
        const r = b.r, t = r.trade, st = state(r), up = t.side === 1, big = b === hov || b.open, a = 0.95, c = st === 'win' ? COL.up : st === 'loss' ? COL.down : COL.text;
        if (big) {   // the trade under the pointer (or the one still running): its levels, yesterday's high and the morning POC
          const xe = b.open ? W : b.x1;
          hline(g, b.x0, xe, b.ye, COL.text); hline(g, b.x0, xe, b.ys, COL.down);
          t.tps.forEach((p, i) => { const y = HO.p2y(p), hit = t.res.tp > i; hline(g, b.x0, xe, y, u.hexA(COL.up, hit ? 0.95 : 0.45), hit ? [] : [3, 3]); if (y != null) RD.label(g, `TP${i + 1}${hit ? ' ✓' : ''} ${fp(p)}`, xe - 4, y + (up ? -9 : 9), hit ? COL.up : u.hexA(COL.up, 0.7), 'right'); });
          RD.label(g, `${up ? 'Buy' : 'Sell'} ${fp(t.entry)}`, xe - 4, b.ye + (up ? 9 : -9), COL.text, 'right');
          RD.label(g, `Stop ${fp(t.stop)}`, xe - 4, b.ys + (up ? 9 : -9), COL.down, 'right');
          const xa = Math.max(0, HO.t2x(r.T.b0) ?? b.x0), yh = HO.p2y(r.pdh), yp = HO.p2y(r.poc);
          hline(g, xa, xe, yh, u.hexA(COL.warn, 0.8), [5, 4]); if (yh != null) RD.label(g, 'PDH', xa + 2, yh - 9, COL.warn, 'left');
          hline(g, xa, b.x0, yp, u.hexA(POCC(), 0.9), [2, 3], 1.5); if (yp != null) RD.label(g, 'POC', xa + 2, yp + 9, POCC(), 'left');
          if (b.open && t.res.stopNow != null && t.res.stopNow !== t.stop) { const y = HO.p2y(t.res.stopNow); hline(g, b.x0, W, y, COL.down, [6, 3], 1.5); }
        }
        // the path: entry → each fill, a dot where each part closed
        let px = b.x0, py = b.ye;
        g.strokeStyle = u.hexA(c === COL.text ? COL.muted || COL.text : c, a); g.lineWidth = big ? 2 : 1.25; g.setLineDash([4, 3]);
        for (const e of t.res.ev) {
          if (e.k === 'be') continue;
          const x = HO.t2x(r.T.b0 + e.m * MIN), y = HO.p2y(e.px); if (x == null || y == null) continue;
          g.beginPath(); g.moveTo(px, py); g.lineTo(x, y); g.stroke(); px = x; py = y;
          g.save(); g.setLineDash([]); g.fillStyle = e.k === 'tp' ? u.hexA(COL.up, a) : u.hexA(st === 'loss' ? COL.down : COL.muted || COL.text, a); g.beginPath(); g.arc(x, y, big ? 4 : 3, 0, Math.PI * 2); g.fill(); g.restore();
        }
        g.setLineDash([]);
      }
      const placed = [];   // the result at the exit; one that would overlap another is left out (the hovered one first)
      g.font = '600 10.5px "Geist Mono", ui-monospace, monospace';
      for (const b of (hov ? [hov] : []).concat(items.filter(q => q !== hov).reverse())) {
        if (b.open) continue;
        const st = state(b.r), x = b.r.trade.res, tx = `${SIGN[st]} ${sg(x.Ra)}R`, w = g.measureText(tx).width + 8, up = b.r.trade.side === 1;
        const x0 = Math.max(2, Math.min(W - w - 2, b.x1 + 6)), y = b.yx + ((up ? 1 : -1) * (st === 'win' ? -11 : 11));
        if (placed.some(p => !(x0 + w <= p.x || x0 >= p.x + p.w || y + 8 <= p.y - 8 || y - 8 >= p.y + 8))) continue;
        placed.push({ x: x0, y, w });
        RD.label(g, tx, x0, y, '#ffffff', 'left', st === 'win' ? COL.up : st === 'loss' ? COL.down : (COL.muted || '#8b93a7'));   // a solid chip: easy to spot
      }
    }

    // ---------------------------------------------------------------- legend: totals, today, and the story of the hovered trade
    const volTxt = r => (r.ratio == null ? 'volume: not enough history' : `volume ${r.ratio.toFixed(2)}× normal${r.forming ? ' so far' : ''} (${r.forming ? (r.ratio < THIN ? 'thin pace' : 'normal pace') : r.thin ? '<b class="warn">thin</b>' : r.ratio >= 1.2 ? 'busy' : 'normal'})`);
    function morningTxt(r) {
      const pre = r.pre, pdh = r.pdh;
      if (r.set === 'L2' || r.lean === 'L2') return `the morning broke PDH ${fp(pdh)} (high ${fp(pre.h)}) and ${r.forming ? 'is' : 'closed 07:59 NY'} at ${fp(pre.c)}, above it · POC ${fp(r.poc)} ${r.poc >= pdh ? 'above' : 'at'} PDH`;
      const acc = r.set === 'S1' && r.rq != null && r.top20 != null ? ` · yesterday’s NY session ${r.rq.toFixed(2)}× its usual range, top fifth of the morning profile ${(100 * r.top20).toFixed(1)}% of the volume${r.flip ? ' → <b class="up">accumulation day</b>' : r.ranged ? ' → <b>accumulation day</b> (its BUY recorded, not traded)' : ''}` : '';
      return `yesterday ${r.up ? 'green' : 'red'}, PDH ${fp(pdh)} · morning high ${fp(pre.h)} (${pre.h <= pdh ? pctOf(pre.h, pdh) + ' under PDH' : 'over PDH, back under'}) · ${r.forming ? 'now' : '07:59 NY close'} ${fp(pre.c)} · POC ${fp(r.poc)}${acc}`;
    }
    function resTxt(r) {
      const t = r.trade, x = t.res, bits = [];
      for (const e of x.ev) {
        const hm = nyHM(r.T.b0 + e.m * MIN);
        if (e.k === 'tp') bits.push(`<b class="up">TP${e.n} ✓</b> ${hm}`);
        else if (e.k === 'be' && x.tp === 0 && t.side === 1) bits.push(`stop → entry ${hm} (+0.5R)`);
        else if (e.k === 'out') bits.push(x.kind === 'time' ? `14:30 NY close ${fp(e.px)}` : x.kind === 'stop' ? `<b class="down">stopped</b> ${hm}` : `rest out at entry ${hm}`);
      }
      const st = state(r);
      const end = !x.done ? `running: ${sg(x.now)}R (${usd(x.now)}) · stop now ${fp(x.stopNow)}` : `<b class="${st === 'win' ? 'up' : st === 'loss' ? 'down' : ''}">${sg(x.Ra)}R after fees = ${usd(x.Ra)}</b> at $${P.risk} risk`;
      return (bits.length ? bits.join(' → ') + ' → ' : '') + end;
    }
    const accWord = r => { const x = r.acc && r.acc.res; if (!x) return ''; return !x.done ? `running ${sg(x.now)}R` : `<b class="${x.Ra > 0 ? 'up' : x.Ra < 0 ? 'down' : ''}">${x.Ra > 0 ? '✓' : x.kind === 'be0' || Math.abs(x.Ra) < 0.05 ? 'BE' : '✗'} ${sg(x.Ra)}R = ${usd(x.Ra)}</b>`; };
    const accTail = r => (r.acc && !r.flip && r.acc.res ? ` · 🗂 accumulation BUY (recorded, not traded): ${accWord(r)}` : '');
    function story(r) {
      const t = r.trade, up = t.side === 1;
      const head = `<b class="${up ? 'up' : 'down'}">${t.flip ? '▲ BUY (accumulation day)' : up ? '▲ BUY' : '▼ SELL'}</b> ${dname(r.d0)}: ① ${morningTxt(r)} · ${volTxt(r)}`;
      const how = t.flip ? ` → ② bought the 08:00 NY open ${fp(t.entry)} instead of selling · stop ${fp(t.stop)} (1%)` : up ? ` → ② buy limit at the POC until 10:30 NY: filled ${fp(t.entry)} at ${nyHM(t.fillT)} NY · stop ${fp(t.stop)} (${pctOf(t.stop, t.entry)})`
        : ` → ② sold the 08:00 NY open ${fp(t.entry)} · stop ${fp(t.stop)} (1%)`;
      return `${head}${how} → ③ ${resTxt(r)}${accTail(r)}`;
    }
    const span = ms => { const m = Math.max(0, Math.round(ms / MIN)), h = Math.floor(m / 60); return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; };
    function todayTxt(short) {   // short: the phone's one-liner
      const clock = u.nowT(), last = dayOf(clock);
      if (!weekday(last)) return 'Today: weekend, no NY open plan';
      if (HO.openCall && HO.openCall()) return '';   // your 🎯 call first: the plan's read (and its lean before 08:00) shows after it
      const r = D.today; if (!r || !r.pre || !r.pre.n) return '';
      if (r.forming) {
        const lean = r.lean === 'S1' ? '<b class="down">▼ SELL setup</b>' : r.lean === 'L2' ? '<b class="up">▲ BUY setup</b>' : 'no setup';
        return short ? `Today · 08:00 NY in ${span(r.T.ny - clock)} · so far ${lean} · POC ${fp(r.poc)}${r.ratio != null ? ` · vol ${r.ratio.toFixed(1)}×` : ''}` : `Today · 08:00 NY in ${span(r.T.ny - clock)} · so far ${lean} · ${morningTxt(r)} · ${volTxt(r)}`;
      }
      if (r.set === 'S1' || r.set === 'L2') {
        const up = r.set === 'L2' || !!r.flip, h = `Today <b class="${up ? 'up' : 'down'}">${r.flip ? '▲ accumulation day (a SELL day that buys)' : up ? '▲ BUY day' : '▼ SELL day'}</b>${r.ranged && !r.flip ? ' · accumulation day (BUY recorded)' : ''}${r.thin ? ' (<b class="warn">thin morning</b>)' : ''}`;
        if (r.wait) return `${h}: the 08:00 candle is closing…`;
        if (r.trade && short) { const x = r.trade.res; return `${h} · ${up ? 'bought' : 'sold'} ${fp(r.trade.entry)} · stop ${fp(x.done ? r.trade.stop : x.stopNow)} · ${x.done ? `<b class="${x.Ra > 0 ? 'up' : 'down'}">${sg(x.Ra)}R ${usd(x.Ra)}</b>` : `TP${x.tp} · now ${sg(x.now)}R`}`; }
        if (r.trade) return `${h} · ${r.flip ? `bought the 08:00 open ${fp(r.trade.entry)}` : up ? `bought ${fp(r.trade.entry)} at ${nyHM(r.trade.fillT)} NY` : `sold the 08:00 open ${fp(r.trade.entry)}`} · stop ${fp(r.trade.stop)} · TP1 ${fp(r.trade.tps[0])} … TP4 ${fp(r.trade.tps[3])} · ${resTxt(r)}${accTail(r)}`;
        if (r.skip === 'waiting') return `${h} · buy limit at the POC <b>${fp(r.limit.px)}</b> until 10:30 NY (${span(r.T.lim - clock)} left) · stop ${fp(r.limit.stop)} · not filled yet`;
        if (r.skip === 'nofill') return `${h} · the POC limit ${fp(r.limit.px)} did not fill by 10:30 NY → no trade`;
        if (r.skip === 'above') return `${h} · but the POC ${fp(r.poc)} is above the 08:00 open → no limit to wait at, no trade`;
        return h;
      }
      const why = r.set === 'L1' ? 'swept toward PDL and held — we don’t buy that (it lost in every test)' : r.set === 'S2' ? 'broke PDL and the POC held there — no trade' : r.why === 'gap' ? 'missing candles this morning' : 'the morning set up neither a SELL (green yesterday, ranging under PDH) nor a BUY (above PDH, POC at / above it)';
      return `Today: no trade · ${why}`;
    }
    function legend() {
      if (!HO.on()) return '';
      const t = ` title="${esc(TESTED)}"`;
      if (HO.ex() === 'fx' && u.FXSTK && u.FXSTK[HO.sym()]) return `<span title="${esc('Built and tested on crypto perps (BTC first). Not tested on stocks, whose session opens at 09:30 New York, so the plan stays off here.')}">🗽 NY open plan: <b class="warn">off on ${esc(HO.sym())}</b> (not tested on stocks)</span>`;
      if (HO.ex() === 'fx' && u.FXIDX && u.FXIDX[HO.sym()]) return `<span title="${esc('Built and tested on crypto perps (BTC first). Not tested on the Nasdaq 100 futures, and this free CME feed is about 10 minutes behind, so the plan stays off here.')}">🗽 NY open plan: <b class="warn">off on ${esc(HO.sym())}</b> (not tested)</span>`;
      if (HO.ex() === 'fx') return `<span title="${esc('Tested 29 Nov 2026 on 8 FX pairs (EUR/USD, GBP/USD, USD/JPY, AUD/USD, NZD/USD, USD/CAD, USD/CHF, USD/MXN), Dukascopy 1-minute candles Jan 2023 – Nov 2026, every % number scaled to the pair’s usual day, FX costs in: 2,526 trades, −119R in 2023–24 and −35R in 2025–26. It read FX better than random days and was slightly positive before costs, but the moves are too small for the costs. Only USD/JPY made money in both halves.')}">🗽 NY open plan: <b class="warn">not for FX</b> (lost on 8 FX pairs after costs)</span>`;
      if (D.err) return `<span${t}>🗽 NY open plan: <b class="warn">${esc(u.coin(HO.sym()))} candles did not load</b> (${esc(D.err)}) · tries again on the next candle</span>`;
      if (!D.h1.length || (D.need > 1 && D.got < D.need)) return `<span${t}>🗽 NY open plan: loading${D.need > 1 ? ` ${D.got} / ${D.need} setup days` : '…'}</span>`;
      const T = trades().filter(r => r.trade.res.done), sum = (a, f) => a.reduce((s, r) => s + (f ? f(r) : r.trade.res.Ra), 0);
      const kind = r => (r.flip ? 'A1' : r.set);
      const side = (k, name) => { const Q = T.filter(r => kind(r) === k); if (!Q.length) return `${name} none`; const w = Q.filter(r => state(r) === 'win').length, l = Q.filter(r => state(r) === 'loss').length, be = Q.length - w - l; return `${name} ${Q.length}: <b class="up">${w} ✓</b> ${l} ✗${be ? ` ${be} BE` : ''} · ${sg(sum(Q), 1)}R`; };
      const bits = []; if (P.sell) { bits.push(side('S1', '▼ SELL')); if (T.some(r => r.flip)) bits.push(side('A1', '▲ accumulation BUY')); } if (P.buy) bits.push(side('L2', '▲ BUY'));
      const AR = records().filter(r => r.acc.res.done), aR = AR.reduce((q, r) => q + r.acc.res.Ra, 0);
      const recBit = AR.length ? `🗂 accumulation BUY record ${AR.length}: <b class="up">${AR.filter(r => r.acc.res.Ra > 0).length} ✓</b> ${AR.filter(r => r.acc.res.Ra < 0).length} ✗ · ${sg(aR, 1)}R (not traded)` : '';
      const all = sum(T), thin = T.filter(r => r.thin === true), busy = T.filter(r => r.thin === false);
      if (u.phone()) {   // phones: one short line each
        const sh = (k, a) => { const Q = T.filter(r => kind(r) === k); return Q.length ? `${a} ${Q.length} (<b class="up">${Q.filter(r => state(r) === 'win').length}✓</b>) ${sg(sum(Q), 1)}R` : `${a} 0`; };
        let p = `<span${t}>🗽 NY plan ${P.days}d: ${[P.sell ? sh('S1', '▼') : '', P.sell && T.some(r => r.flip) ? sh('A1', '▲acc') : '', P.buy ? sh('L2', '▲') : '', AR.length ? `🗂acc ${AR.length} ${sg(aR, 1)}R` : ''].filter(Boolean).join(' · ')} · <b class="${all >= 0 ? 'up' : 'down'}">${usd(all)}</b> at $${P.risk}${!tfOk() ? ' · <b class="warn">marks on 4H or lower</b>' : ''}</span>`;
        p += HO.extra ? HO.extra(true) : '';
        const ts = todayTxt(true); if (ts && P.today) p += `<span class="dk-wstory">${ts}</span>`;
        const hp = tfOk() && (HO.hoverPt() || HO.hoverBar()) ? hovered(layout(HO.box.clientWidth)) : null;
        if (hp) p += `<span class="dk-wstory">${story(hp.r)}</span>`;
        else { const f = HO.focused ? HO.focused() : null; if (f) p += `<span class="dk-wstory"><b>${f.k}</b> · ${story(f.r)}</span>`; }
        return p;
      }
      let s = `<span${t}>🗽 NY open plan · ${P.days}d: ${bits.join(' · ')} · total <b class="${all >= 0 ? 'up' : 'down'}">${sg(all, 1)}R = ${usd(all)}</b> at $${P.risk} risk${busy.length && thin.length ? ` · normal / busy mornings ${sg(sum(busy), 1)}R, thin ${sg(sum(thin), 1)}R` : ''}${recBit ? ' · ' + recBit : ''}${!tfOk() ? ' · <b class="warn">marks on 4H or lower</b>' : T.length ? (u.phone() ? ' · tap a trade' : ' · hover a trade') + ' for its story' : ''}</span>`;
      s += HO.extra ? HO.extra(false) : '';
      const tt = todayTxt(); if (tt && P.today) s += `<span class="dk-wstory">${tt}</span>`;
      const h = tfOk() && (HO.hoverPt() || HO.hoverBar()) ? hovered(layout(HO.box.clientWidth)) : null;
      if (h) s += `<span class="dk-wstory">${story(h.r)}</span>`;
      else { const f = HO.focused ? HO.focused() : null; if (f) s += `<span class="dk-wstory"><b>${f.k}</b> · ${story(f.r)}</span>`; }
      return s;
    }

    return { D, tfOk, want, load, reset, compute, redraw, trades, records, noFills, state, SIGN, exitT, layout, hovered, story, todayTxt, marks, draw, legend };
  }
  RD.nyoMake = make;   // the Compare chart makes its own

  // ◀ ▶ and the list: one trade picked (F.d0), shown on the chart with its levels and its story in the legend
  const F = { d0: null, listAt: 0 };
  const allTrades = () => trades().slice().sort((a, b) => a.d0 - b.d0);
  const focused = () => { if (F.d0 == null) return null; const L = allTrades(), i = L.findIndex(r => r.d0 === F.d0); return i < 0 ? null : { r: L[i], k: `trade ${i + 1} of ${L.length}` }; };
  function focusTrade(r) {
    if (!r) return; F.d0 = r.d0; redraw(); paintList();
    if (!tfOk()) { RD.toast('NY open plan trades show on 4H charts and lower.'); return; }
    if (!RD.showSpan) return;
    RD.showSpan(r.T.b0 - 3 * HOUR, r.T.end + 2 * HOUR).then(ok => { if (!ok) RD.toast(`${dname(r.d0)} is too far back for the ${U.tf} chart: switch to 15m or higher to see it.`); redraw(); }).catch(() => {});
  }
  function stepTrade(dir) {
    const L = allTrades(); if (!L.length) { RD.toast(`No NY open plan trades in the last ${P.days} days.`); return; }
    const i = L.findIndex(r => r.d0 === F.d0);
    focusTrade(L[i < 0 ? L.length - 1 : Math.max(0, Math.min(L.length - 1, i + dir))]);
  }
  function paintList() {   // the trade list in the Indicators menu (newest first); repainted only when it changes
    const el = document.querySelector('[data-nyo-trades]'); if (!el) return;
    const L = allTrades().reverse(), sig = L.map(r => r.d0 + state(r) + (r.trade.res.done ? r.trade.res.Ra.toFixed(2) : '')).join() + '|' + P.risk;
    if (el.dataset.sig === sig) {   // the same rows: only the picked one changes (rows stay in place, so a click on one stays inside the menu)
      el.querySelectorAll('[data-nyo-pick]').forEach(b => { const on = +b.dataset.nyoPick === F.d0; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      return;
    }
    el.dataset.sig = sig;
    el.innerHTML = !L.length ? '' : `<div class="nyo-th">${L.length} trade${L.length === 1 ? '' : 's'} in ${P.days} days · click one to see it on the chart</div>` + L.map(r => {
      const st = state(r), x = r.trade.res, up = r.trade.side === 1;
      return `<button type="button" class="nyo-row${r.d0 === F.d0 ? ' on' : ''}" data-nyo-pick="${r.d0}" aria-pressed="${r.d0 === F.d0}"><span>${dname(r.d0)}</span><span class="${up ? 'up' : 'down'}">${up ? '▲ BUY' : '▼ SELL'}</span><span class="${st === 'win' ? 'up' : st === 'loss' ? 'down' : ''}">${x.done ? `${SIGN[st]} ${sg(x.Ra, 1)}R ${usd(x.Ra)}` : 'running'}</span></button>`;
    }).join('');
  }
  const navBtns = () => { const n = allTrades().length; if (!n || !tfOk()) return ''; const f = focused();
    return `<button type="button" class="lg-btn" data-nyo-go="-1" title="Previous trade: shows it on the chart" aria-label="Previous NY open plan trade">◀</button><button type="button" class="lg-btn" data-nyo-go="1" title="Next trade" aria-label="Next NY open plan trade">▶</button><button type="button" class="lg-btn" data-nyo-go="list" title="Every trade in a list (Indicators menu): click one to see it">☰ ${f ? f.k : `${n} trade${n === 1 ? '' : 's'}`}</button>${f ? '<button type="button" class="lg-btn m" data-nyo-go="x" title="Stop showing this trade and go back to now" aria-label="Back to now">✕</button>' : ''}`; };

  // ---------------------------------------------------------------- 🎯 my calls: Buy / Sell / Skip at 08:00 NY, before the plan's read
  // Each weekday at 08:00 New York (a replay stops there; live, the call opens at 07:00) you call the day. The plan's read for
  // that day stays hidden until your call is in (or the call closes at 08:05). Every call is played out the same way either
  // side: in at the 08:00 open, stop 1%, TP1–TP4 at 1 / 2 / 3 / 4%, stop to entry at TP1, flat at 14:30 NY, fees in — next to
  // the plan's own trade and a coin flip on the same days. The first call for a coin and day stands, except a misclick: for
  // 30 s after a call (real time) it can be changed once, and the call keeps its first pick (was) so the list, the chart marks
  // and Export show it was changed. Kept in this browser and, signed in, on the account (/api/site/nyocalls; the server
  // allows the change only within 30 s of the first save); Export gives every call with the morning's numbers.
  const CK = 'rd-nyo-calls-v1', CWIN0 = 60 * MIN, CWIN1 = 5 * MIN, UNDO = 30e3;
  const CL = { all: store.get(CK, null) || {}, res: new Map(), srv: null, last: null, undoT: 0 };   // all: { SYM: { d0: { side, at, mode, ex, ct, was, chg, fix } } }
  const saveCalls = () => store.set(CK, CL.all);
  function callOf(d0) { const m = CL.all[U.sym]; return m ? m[d0] || null : null; }
  function openCall() {   // the day whose call is open on the clock: { d0, T, at08 }, or null
    if (!P.on || !P.calls || U.ex === 'fx') return null;
    const clock = u.nowT(), d0 = dayOf(clock); if (!weekday(d0)) return null;
    const T = times(d0); if (clock < T.ny - CWIN0 || clock >= T.ny + CWIN1 || callOf(d0)) return null;
    return { d0, T, at08: clock >= T.ny };
  }
  function hideDay(d0) { const oc = openCall(); return !!oc && oc.d0 === d0; }
  const callWord = s => (s > 0 ? '▲ Buy' : s < 0 ? '▼ Sell' : 'Skip');
  const wasWord = s => (s > 0 ? 'buy' : s < 0 ? 'sell' : 'skip');
  // a misclick: the call just made on this chart, still inside its 30 s (real time) and not changed yet → { d0, c }, or null
  function undoCall() {
    const L = CL.last; if (!L || L.sym !== U.sym) return null;
    const c = callOf(L.d0); if (!c || c.was != null || !c.ct || Date.now() - c.ct >= UNDO) return null;
    return { d0: L.d0, c };
  }
  function undoHint() {
    const uc = undoCall(); if (!uc) return;
    RD.hint(`🎯 You called <b>${callWord(uc.c.side)}</b> for ${dname(uc.d0)} · misclick? You have 30 s to change it (it’s marked as changed)`,
      [...[1, -1, 0].filter(s => s !== uc.c.side).map(s => [`Change to ${callWord(s)}`, () => changeCall(s)]), ['Keep', () => { CL.last = null; undoClose(); }]]);
  }
  function undoClose() {
    clearTimeout(CL.undoT); CL.undoT = 0;
    const hel = document.querySelector('[data-hint]'); if (hel && !hel.hidden && /misclick\?/.test(hel.textContent)) RD.hint();
    RD.legend();
  }
  function changeCall(side) {
    const uc = undoCall();
    if (!uc) { RD.toast('A call can only be changed in the 30 s after you make it.'); undoClose(); return; }
    if (side === uc.c.side) return;
    const c = uc.c; c.was = c.side; c.side = side; c.chg = Date.now(); saveCalls(); CL.last = null;
    pushCalls([Object.assign({ sym: U.sym, d0: uc.d0 }, c)]);
    CL.res.delete(uc.d0); undoClose();
    RD.toast(`🎯 ${dname(uc.d0)}: changed to ${callWord(side)} (was ${callWord(c.was)}) · it shows as changed in your calls`, side > 0 ? 'up' : side < 0 ? 'down' : undefined);
    if (D.k1.has(uc.d0)) compute(); else load();
  }
  function planWord(r) {
    if (!r || r.forming) return 'reads at 08:00';
    if (r.set === 'S1') return r.flip ? '▲ BUY at the open (accumulation day)' : `▼ SELL at the open${r.ranged ? ' (accumulation day)' : ''}`;
    if (r.set === 'L2') return r.skip === 'above' ? 'no trade (POC above the open)' : `▲ BUY limit at the POC ${fp(r.poc)}`;
    return 'no trade';
  }
  function makeCall(side) {
    const oc = openCall();
    if (!oc) { RD.toast(P.calls ? 'Calls are open from 07:00 to 08:05 New York on weekdays (a replay stops at 08:00 for them).' : 'Turn on 🎯 My calls in Indicators → NY open plan.'); return; }
    const c = { side, at: u.nowT(), mode: R.on ? 'replay' : 'live', ex: U.ex, ct: Date.now() };
    (CL.all[U.sym] = CL.all[U.sym] || {})[oc.d0] = c; saveCalls();
    pushCalls([Object.assign({ sym: U.sym, d0: oc.d0 }, c)]);
    const hel = document.querySelector('[data-hint]'); if (hel && !hel.hidden && /your call\?/.test(hel.textContent)) RD.hint();
    const td = D.today && D.today.d0 === oc.d0 ? D.today : null;
    RD.toast(`🎯 ${dname(oc.d0)}: you ${callWord(side)} · the plan: ${planWord(td)}`, side > 0 ? 'up' : side < 0 ? 'down' : undefined);
    CL.last = { sym: U.sym, d0: oc.d0 }; undoHint();
    clearTimeout(CL.undoT); CL.undoT = setTimeout(() => { CL.last = null; undoClose(); }, UNDO + 50);
    if (D.k1.has(oc.d0)) compute(); else load();
  }
  // the prompt in the desk's hint bar at 08:00 (a replay pauses there); another tool using the bar goes first
  function promptTick() {
    const oc = openCall(), hel = document.querySelector('[data-hint]'), ours = !!hel && !hel.hidden && /your call\?/.test(hel.textContent);
    if (!oc || !oc.at08) { if (ours) RD.hint(); return; }
    if (R.on && R.playing) RD.pause();
    if (!document.querySelector('.dk-legend [data-nyo-call]')) RD.legend();   // the legend's call buttons with the prompt, not a step later
    if (!hel || !hel.hidden) return;
    RD.hint(`🎯 <b>${esc(u.coin(U.sym))} · ${dname(oc.d0)} · 08:00 New York</b> — your call? The plan’s read shows after.`, [['▲ Buy', () => makeCall(1)], ['▼ Sell', () => makeCall(-1)], ['Skip', () => makeCall(0)]]);
  }
  // each called day played out both ways from the 08:00 open (finished days kept)
  function scoreCalls(clock) {
    if (!P.calls) return;
    for (const r of D.list) {
      const c = callOf(r.d0); if (!c) continue;
      const old = CL.res.get(r.d0); if (old && old.done && old.side === c.side) continue;
      const k1 = D.k1.get(r.d0); if (!k1) continue;
      const T = r.T, G = grid(k1.ks, T.b0, T.end, clock), ny = Math.round((T.ny - T.b0) / MIN), end = Math.round((T.end - T.b0) / MIN);
      const cm = Math.max(0, Math.min(end, Math.floor((clock - T.b0) / MIN)));
      if (!G.ok(ny)) { CL.res.delete(r.d0); continue; }
      const o = G.O[ny], run = s => ladder(G, s, ny, o, o * (1 - s * SELL_STOP), end, F_MKT, true, 0, cm);
      const buy = run(1), sell = run(-1); if (!buy || !sell) continue;
      CL.res.set(r.d0, { side: c.side, open: o, buy, sell, you: c.side > 0 ? buy : c.side < 0 ? sell : null, done: buy.done && sell.done });
    }
  }
  function callRows() {   // the called days in the span: { r, d0, c, side, x, you, plan, coin, done }
    const out = []; if (!P.calls) return out;
    for (const r of D.list) {
      const c = callOf(r.d0), x = c && CL.res.get(r.d0); if (!x || x.side !== c.side) continue;
      const plan = r.trade ? (r.trade.res.done ? r.trade.res.Ra : null) : 0;
      out.push({ r, d0: r.d0, c, side: c.side, x, you: x.you ? x.you.Ra : 0, plan, coin: (x.buy.Ra + x.sell.Ra) / 2, done: x.done && plan != null });
    }
    return out;
  }
  function callMarks() {   // every call in the span, scored or not yet (the result fills in once the day's candles are in)
    if (!P.calls || !tfOk()) return [];
    const col = RD.COL.pri || RD.COL.primary || '#3b82f6', m = CL.all[U.sym] || {}, clock = u.nowT(), from = dayOf(clock) - P.days * DAY, out = [];
    const sc = new Map(callRows().map(q => [q.d0, q]));
    for (const k in m) {
      const d0 = +k, c = m[k], t = times(d0).ny, chg = c.was != null ? ' (changed)' : ''; if (d0 < from || t > clock) continue;
      if (P.past === false && d0 < dayOf(clock) && d0 !== F.d0) continue;
      if (!c.side) { out.push({ t, position: 'aboveBar', color: u.hexA(RD.COL.muted || '#8b93a7', 0.8), shape: 'square', text: 'YOU skip' + chg }); continue; }
      const q = sc.get(d0), x = q && q.x.you, st = !x || !x.done ? '…' : `${x.Ra > 0 ? '✓' : '✗'} ${sg(x.Ra, 1)}R`;
      out.push({ t, position: c.side > 0 ? 'belowBar' : 'aboveBar', color: col, shape: 'circle', size: 1.3, text: `YOU ${c.side > 0 ? 'BUY' : 'SELL'}${chg} ${st}` });
    }
    return out;
  }
  function callsTxt(short) {   // the legend: today's open call (with its buttons) and the scorecard
    if (!P.calls) return '';
    const oc = openCall(), btn = (s, t) => `<button type="button" class="lg-btn" data-nyo-call="${s}">${t}</button>`;
    let s = '';
    if (oc) s += `<span class="dk-wstory lg-keep">🎯 <b>Your call</b> for ${dname(oc.d0)}${oc.at08 ? ' · it’s 08:00 New York' : ` · 08:00 NY in ${span(oc.T.ny - u.nowT())}`}: ${btn(1, '▲ Buy')} ${btn(-1, '▼ Sell')} ${btn(0, 'Skip')}${short ? '' : ' · the plan’s read for today shows after you call'}</span>`;
    const uc = undoCall();
    if (uc) s += `<span class="dk-wstory lg-keep">🎯 You called <b>${callWord(uc.c.side)}</b>${short ? '' : ` for ${dname(uc.d0)}`} · misclick? ${[1, -1, 0].filter(v => v !== uc.c.side).map(v => `<button type="button" class="lg-btn" data-nyo-chg="${v}">${callWord(v)}</button>`).join(' ')}${short ? '' : ' (30 s to change it, marked as changed)'}</span>`;
    const S = callRows().filter(q => q.done), sum = f => S.reduce((a, q) => a + f(q), 0);
    if (S.length) {
      const k = S.filter(q => !q.side).length, w = S.filter(q => q.side && q.you > 0).length, l = S.filter(q => q.side && q.you < 0).length, Y = sum(q => q.you), ch = S.filter(q => q.c.was != null).length;
      s += `<span class="dk-wstory">🎯 Your calls ${S.length}${short ? '' : ` in ${P.days}d`}: ${S.length - k} traded (<b class="up">${w} ✓</b> ${l} ✗)${k ? ` · ${k} skipped` : ''}${ch ? ` · ${ch} changed` : ''} · <b class="${Y >= 0 ? 'up' : 'down'}">you ${sg(Y, 1)}R</b> · plan ${sg(sum(q => q.plan), 1)}R · coin flip ${sg(sum(q => q.coin), 1)}R${short ? '' : ' on the same days'}</span>`;
    } else if (!oc) s += `<span class="dk-wstory">🎯 Your calls: none yet${R.on ? ' · the replay stops at 08:00 NY on weekdays for your call' : ' · open 07:00–08:05 NY on weekdays'}</span>`;
    return s;
  }
  function paintCalls() {   // the calls list in the Indicators menu (newest first), with Export
    const el = document.querySelector('[data-nyo-calllist]'); if (!el) return;
    if (!P.calls) { el.innerHTML = ''; el.dataset.sig = ''; return; }
    const L = callRows().sort((a, b) => b.d0 - a.d0), sig = L.map(q => `${q.d0}:${q.side}:${q.c.was == null ? '' : q.c.was}:${q.done ? q.you.toFixed(2) + q.plan.toFixed(2) : ''}`).join() + '|' + U.sym + P.days;
    if (el.dataset.sig === sig) return; el.dataset.sig = sig;
    const D2 = L.filter(q => q.done), sum = f => D2.reduce((a, q) => a + f(q), 0);
    el.innerHTML = `<div class="nyo-th"><span>🎯 Your calls on ${esc(u.coin(U.sym))}: ${L.length} in ${P.days} days${D2.length ? ` · you ${sg(sum(q => q.you), 1)}R · plan ${sg(sum(q => q.plan), 1)}R` : ''}</span><button type="button" class="nyo-exp" data-nyo-export${D2.length ? '' : ' disabled'} title="Every finished call with the morning's numbers, as a file">Export</button></div>` +
      L.map(q => `<button type="button" class="nyo-row" data-nyo-cpick="${q.d0}"><span>${dname(q.d0)}</span><span class="${q.side > 0 ? 'up' : q.side < 0 ? 'down' : ''}"${q.c.was != null ? ` title="Changed from ${wasWord(q.c.was)}${q.c.fix ? ': ' + esc(q.c.fix) : ''}"` : ''}>you ${q.side > 0 ? '▲ BUY' : q.side < 0 ? '▼ SELL' : 'skip'}${q.c.was != null ? ` (was ${wasWord(q.c.was)})` : ''}</span><span class="${q.done && q.you > 0 ? 'up' : q.done && q.you < 0 ? 'down' : ''}">${!q.done ? 'running' : q.side ? sg(q.you, 1) + 'R' : '—'} · plan ${!q.r.trade ? 'no trade' : q.plan == null ? '…' : sg(q.plan, 1) + 'R'}</span></button>`).join('');
  }
  function exportCalls() {
    const rows = callRows().filter(q => q.done).sort((a, b) => a.d0 - b.d0).map(q => {
      const r = q.r, n = v => (v == null || !isFinite(v) ? null : +(+v).toFixed(4));
      return { day: new Date(q.d0).toISOString().slice(0, 10), coin: U.sym, exchange: U.ex, mode: q.c.mode, called_at_ny: q.c.at ? nyHM(q.c.at) : null,
        call: q.side > 0 ? 'buy' : q.side < 0 ? 'sell' : 'skip', changed_from: q.c.was != null ? wasWord(q.c.was) : null,
        changed_after_s: q.c.was != null && q.c.chg && (q.c.ct || (q.c.mode === 'live' && q.c.at)) ? Math.round((q.c.chg - (q.c.ct || q.c.at)) / 1000) : null, change_note: q.c.fix || null, you_R: n(q.you), accumulation_day: !!r.ranged, accumulation_buy_R: r.acc && r.acc.res && r.acc.res.done ? n(r.acc.res.Ra) : null, plan_read: r.set === 'S1' ? (r.flip ? 'buy_accumulation' : 'sell') : r.set === 'L2' ? (r.trade ? 'buy' : 'buy_no_trade') : 'none', plan_R: n(q.plan),
        buy_at_open_R: n(q.x.buy.Ra), sell_at_open_R: n(q.x.sell.Ra), open_0800: n(q.x.open), yesterday: r.up ? 'green' : 'red', pdh: n(r.pdh), pdl: n(r.pdl),
        morning_high: n(r.pre && r.pre.h), morning_low: n(r.pre && r.pre.l), close_0759: n(r.pre && r.pre.c), morning_poc_1m: n(r.poc), morning_volume_vs_normal: n(r.ratio) };
    });
    const body = { plan: 'NY open plan · my calls', exits: 'each call: in at the 08:00 New York open, stop 1%, TP1–TP4 at 1/2/3/4% (close 33%, 50%, 50%, the rest), stop to entry at TP1, flat at 14:30 NY, fees in (R after fees)', calls: rows };
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 1)], { type: 'application/json' }));
    a.download = `ny-open-calls-${U.sym}-${new Date().toISOString().slice(0, 10)}.json`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  // the account's calls (signed in, or the key admin): merged in once, then each new call is sent
  async function callsLoad() {
    let r; try { r = await fetch('/api/site/nyocalls', { cache: 'no-store', credentials: 'same-origin' }); } catch (e) { return; }
    if (!r.ok) { CL.srv = false; return; }
    let d; try { d = await r.json(); } catch (e) { return; }
    CL.srv = true;
    const have = new Set(); let add = 0;
    for (const x of d.calls || []) {
      if (!x || typeof x.sym !== 'string' || !Number.isFinite(+x.d0) || ![1, 0, -1].includes(+x.side)) continue;
      have.add(x.sym + '|' + x.d0); const m = CL.all[x.sym] = CL.all[x.sym] || {}, o = m[x.d0];
      const was = x.was == null || ![1, 0, -1].includes(+x.was) ? null : +x.was;   // the account's call stands (its first pick, or a misclick fix)
      if (!o || o.side !== +x.side || (o.was == null ? null : o.was) !== was || (o.fix || '') !== (x.fix || '')) {
        m[x.d0] = Object.assign({ side: +x.side, at: +x.at || 0, mode: x.mode, ex: x.ex }, o && o.ct ? { ct: o.ct } : {}, was != null ? { was, chg: +x.chg || 0 } : {}, x.fix ? { fix: String(x.fix).slice(0, 160) } : {});
        add++;
      }
    }
    const up = []; for (const s in CL.all) for (const k in CL.all[s]) if (!have.has(s + '|' + k)) up.push(Object.assign({ sym: s, d0: +k }, CL.all[s][k]));
    if (add) { saveCalls(); CL.res.clear(); if (D.key) load(); }
    if (up.length) pushCalls(up);
  }
  function pushCalls(list) {
    if (CL.srv === false || !list.length) return;
    fetch('/api/site/nyocalls', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ calls: list.slice(0, 400) }) }).catch(() => {});
  }

  const main = make({ sym: () => U.sym, ex: () => U.ex, tf: () => U.tf, on: () => !!P.on, loud: true, t2x: t => RD.t2x(t), p2y: p => RD.p2y(p), box: RD.box,
    hoverPt: () => RD.hoverPt, hoverBar: () => RD.hoverBar, fp: v => u.fp(v), redraw: () => { RD.req(); RD.refreshMarkers(); RD.legend(); }, legend: () => RD.legend(),
    callOf: d0 => callOf(d0), hideDay: d0 => hideDay(d0), openCall: () => openCall(), onReset: () => { F.d0 = null; CL.res = new Map(); }, score: c => scoreCalls(c),
    after: () => { paintList(); paintCalls(); promptTick(); }, focus: () => F.d0, focused: () => focused(), extraMarks: () => callMarks(), extra: short => navBtns() + callsTxt(short) });
  const { D, tfOk, want, load, reset, compute, redraw, trades, records, noFills, state, SIGN, exitT, layout, hovered, story, todayTxt } = main;
  X.marks.push(main.marks); X.draw.push(main.draw); X.legend.push(main.legend);


  // ---------------------------------------------------------------- the menu section (Indicators, after Trade marks)
  const box = document.createElement('div');
  box.className = 'nyo-box';
  const after = pop.querySelector('[data-ind="winsLoss"]'), anchor = after && after.closest('label');
  if (anchor) anchor.after(box); else { const note = pop.querySelector('p'); pop.insertBefore(box, note); }
  function render() {
    box.innerHTML = `<label title="${esc('Our own New York open strategy, with every past setup played out on the chart. ▼ SELL: yesterday green, the morning (00:00 UTC → 08:00 New York) pushed up near yesterday’s high (PDH) but did not hold above it → sell at the 08:00 open, stop 1%, TP1–TP4 at 1/2/3/4%, stop to entry at TP1; on an accumulation day (yesterday’s New York session ranged tight, a thin top on the morning profile) it still sells and records the BUY it points to (faint ACC BUY marks, not traded). ▲ BUY: the morning broke PDH, stayed above it and its volume POC sits at or above PDH → buy limit at the POC until 10:30, stop under PDH, TP1–TP4 at 1–4R, stop to entry at +0.5R. Flat at 14:30 New York. ' + TESTED)}"><input type="checkbox" data-nyo-on${P.on ? ' checked' : ''}> 🗽 NY open plan: our strategy, played out</label>
      <div class="nyo-opts" data-nyo-opts${P.on ? '' : ' hidden'}>
        <label class="dk-sub"><input type="checkbox" data-nyo="sell"${P.sell ? ' checked' : ''}> ▼ SELL: green yesterday, ranged under PDH (+ 🗂 accumulation BUY record)</label>
        <label class="dk-sub"><input type="checkbox" data-nyo="buy"${P.buy ? ' checked' : ''}> ▲ BUY: broke PDH, POC held above it</label>
        <label class="dk-sub" title="Thin = the morning traded under 80% of its usual volume (the average of the 20 weekday mornings before it). In our BTC test SELL trades made about nothing on thin mornings and +0.15R a trade on the rest."><input type="checkbox" data-nyo="thin"${P.thin ? ' checked' : ''}> Thin-morning trades too</label>
        <label class="dk-sub" title="Yesterday’s high / low, the morning POC and the 08:00 New York line for the day on the clock, and the read in the top line"><input type="checkbox" data-nyo="today"${P.today ? ' checked' : ''}> Today’s levels and read</label>
        <label class="dk-sub" title="Off: the chart shows only today’s plan — the past days’ NY BUY / SELL results, your 🎯 YOU calls, no-trade notes and their boxes are hidden (a trade you pick from the list below still shows). The list and the numbers keep every day."><input type="checkbox" data-nyo="past"${P.past !== false ? ' checked' : ''}> Past days on the chart (results, calls, no-trade notes)</label>
        <label class="dk-sub"><input type="checkbox" data-nyo="pause"${P.pause ? ' checked' : ''}> Pause the replay at 08:00 NY on a setup day</label>
        <label class="dk-sub" title="Test your own read without hindsight. On every weekday at 08:00 New York the replay stops and asks: Buy, Sell or Skip? (live: the call opens at 07:00, closes 08:05). The plan’s read for that day shows only after you call. Each call is played out like the plan: in at the 08:00 open, stop 1%, TP1–TP4 at 1–4%, stop to entry at TP1, flat at 14:30 NY, fees in — next to the plan’s trade and a coin flip on the same days. The first call for a day stands (a misclick can be changed within 30 s; it shows as changed). Saved to your account; Export gives every call with the morning’s numbers."><input type="checkbox" data-nyo-callson${P.calls ? ' checked' : ''}> 🎯 My calls: I call Buy / Sell / Skip at 08:00 NY, then see the plan</label>
        <div class="dk-smcall" role="group" aria-label="How far back"><span>Back</span>${SPANS.map(d => `<button type="button" data-nyo-days="${d}" class="${P.days === d ? 'on' : ''}" aria-pressed="${P.days === d}">${d === 365 ? '1y' : d + 'd'}</button>`).join('')}</div>
        <label class="dk-sub nyo-risk">Risk a trade $ <input type="number" min="1" step="1" inputmode="numeric" value="${P.risk}" data-nyo-risk aria-label="Risk per trade in dollars"></label>
        <div class="nyo-trades" data-nyo-trades></div>
        <div class="nyo-trades nyo-calls" data-nyo-calllist></div>
      </div>`;
    paintList(); paintCalls();
  }
  X.apply['rd-nyo-v1'] = o => { const c0 = P.calls; Object.assign(P, o); if (!SPANS.includes(P.days)) P.days = 90; if (!(P.risk > 0)) P.risk = 50; render(); D.res.clear(); CL.res.clear(); if (P.calls && !c0) callsLoad(); if (P.on) load(); redraw(); };
  const changed = (reload) => { save(); D.res.clear(); if (reload) load(); else compute(); if (!D.key) redraw(); };
  box.addEventListener('change', e => {
    const t = e.target;
    if (t.matches('[data-nyo-on]')) {
      P.on = t.checked; box.querySelector('[data-nyo-opts]').hidden = !P.on; save();
      if (P.on) { if (U.ex === 'fx' && u.FXSTK && u.FXSTK[U.sym]) RD.toast(`NY open plan: off on ${U.sym} (not tested on stocks).`); else if (U.ex === 'fx' && u.FXIDX && u.FXIDX[U.sym]) RD.toast('NY open plan: off on NAS100 (not tested on it, and its free CME feed is ~10 min behind).'); else if (U.ex === 'fx') RD.toast('NY open plan: not for FX charts (tested on 8 FX pairs 2023–26: it lost after costs).'); else if (!tfOk()) RD.toast('NY open plan marks show on 4H charts and lower.'); load(); } else { reset(); redraw(); }
      return;
    }
    if (t.matches('[data-nyo-callson]')) {
      P.calls = t.checked; save(); CL.res.clear();
      if (P.calls) { callsLoad(); RD.toast('🎯 My calls on: on weekdays at 08:00 New York the replay stops and asks Buy, Sell or Skip. The plan’s read shows after you call.'); }
      else { const hel = document.querySelector('[data-hint]'); if (hel && !hel.hidden && /your call\?/.test(hel.textContent)) RD.hint(); }
      paintCalls(); load(); redraw(); return;
    }
    if (t.matches('[data-nyo]')) { P[t.dataset.nyo] = t.checked; save(); redraw(); return; }
    if (t.matches('[data-nyo-risk]')) { const v = Math.round(+t.value); if (v > 0 && v < 1e7) { P.risk = v; save(); RD.legend(); } else t.value = P.risk; }
  });
  box.addEventListener('click', e => {
    const pk = e.target.closest('[data-nyo-pick]');
    if (pk) { const r = allTrades().find(q => q.d0 === +pk.dataset.nyoPick); if (r) focusTrade(r); return; }
    if (e.target.closest('[data-nyo-export]')) { exportCalls(); return; }
    const cp = e.target.closest('[data-nyo-cpick]');
    if (cp) { const d0 = +cp.dataset.nyoCpick; if (RD.showSpan && tfOk()) RD.showSpan(d0 - 3 * HOUR, times(d0).end + 2 * HOUR).then(ok => { if (!ok) RD.toast(`${dname(d0)} is too far back for the ${U.tf} chart: switch to 15m or higher to see it.`); }).catch(() => {}); return; }
    const b = e.target.closest('[data-nyo-days]'); if (!b) return;
    P.days = +b.dataset.nyoDays; box.querySelectorAll('[data-nyo-days]').forEach(x => { const on = +x.dataset.nyoDays === P.days; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    save(); if (P.on) load();
  });
  render();
  // the legend's ◀ ▶ ✕ act on pointerdown (the legend can repaint between press and release); ☰ opens the menu on the click,
  // after the desk's own click handler has closed any open menu
  function openList() {
    const p = document.querySelector('[data-indpop]'), a = document.querySelector('[data-act="ind"]'); if (!p) return;
    const o = box.querySelector('[data-nyo-opts]'); if (o) o.hidden = false;
    p.hidden = false; if (a) a.setAttribute('aria-expanded', 'true');
    paintList(); const el = box.querySelector('[data-nyo-trades]'); if (el) { el.scrollIntoView({ block: 'nearest' }); const on = el.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' }); }
  }
  const goBtn = v => { if (v === 'x') { F.d0 = null; if (RD.showRecent) RD.showRecent(); redraw(); paintList(); } else if (v !== 'list') stepTrade(+v); };
  document.addEventListener('pointerdown', e => {
    const c = e.target.closest('.dk-legend [data-nyo-call]'); if (c) { e.preventDefault(); makeCall(+c.dataset.nyoCall); return; }
    const g = e.target.closest('.dk-legend [data-nyo-chg]'); if (g) { e.preventDefault(); changeCall(+g.dataset.nyoChg); return; }
    const b = e.target.closest('[data-nyo-go]'); if (!b) return; e.preventDefault(); if (b.dataset.nyoGo === 'list') F.listAt = Date.now(); else goBtn(b.dataset.nyoGo);
  });
  document.addEventListener('click', e => {
    const c = e.target.closest('.dk-legend [data-nyo-call]'); if (c) { if (e.detail === 0) makeCall(+c.dataset.nyoCall); return; }   // keyboard
    const g = e.target.closest('.dk-legend [data-nyo-chg]'); if (g) { if (e.detail === 0) changeCall(+g.dataset.nyoChg); return; }
    const b = e.target.closest('[data-nyo-go]');
    if (b && e.detail === 0) { if (b.dataset.nyoGo === 'list') openList(); else goBtn(b.dataset.nyoGo); return; }   // keyboard
    if (F.listAt && Date.now() - F.listAt < 2000) { F.listAt = 0; openList(); }
  });

  // ---------------------------------------------------------------- keep up with the chart
  RD.on('sym', () => { reset(); load(); });
  RD.on('mode', () => { reset(); load(); });
  RD.on('load', () => load());
  RD.on('bars', () => { promptTick(); if (want()) load(); });   // a new candle, a replay step (stops at 08:00 NY for a 🎯 call), another timeframe
  // 🎯 live: the call opens at 07:00 NY (the legend counts down), the prompt at 08:00; a prompt pushed off the bar comes back
  setInterval(() => { if (P.on && P.calls && !document.hidden && (openCall() || document.querySelector('.dk-legend [data-nyo-call]'))) { promptTick(); RD.legend(); } }, 15000);
  if (P.on && P.calls) callsLoad();
  // live: the day's minutes top up while its trade or its read is running
  setInterval(() => {
    if (!want() || R.on || document.hidden || D.busy || Date.now() - D.at < 25000) return;
    const r = D.today; if (r && (r.forming || (r.trade && !r.trade.res.done) || r.skip === 'waiting' || r.wait)) load();
  }, 5000);
  window.__rdNyo = { P, D, F, CL, openCall, makeCall, undoCall, changeCall, callRows, promptTick, callsLoad, CORE, focusTrade, stepTrade, allTrades, focused, compute, load, trades, layout, hovered, story, todayTxt, state, TESTED };
})();
