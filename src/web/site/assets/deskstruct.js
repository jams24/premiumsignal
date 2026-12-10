/* ReplayDesk · Structure lines (Indicators → Structure lines): market structure drawn the way it looks on the user's
   screenshot of a TradingView structure script (Lewis Kelly's "Read Market Structure Like a Pro" chart) — two levels:
     · Swing structure: BOS / CHoCH from the big swings. Solid grey line from the swing high (low) to the candle that CLOSED
       past it, label in the middle (above for a break up, below for a break down).
     · Internal structure: iBOS / iCHoCH from the small swings inside them (5 candles). Dotted, fainter, smaller label.
       A small swing at the same price as the big one is left to the big one (no double line).
     · Strong / weak high and low: the highest high and lowest low since the last big swing, running to the right. The
       high that the last big break down started from is "strong" (sellers defended it), the one price is pushing at is "weak".
   A swing is a candle whose high (low) stays above (below) the next N candles: N = Swing size for the big ones, 5 for the
   small ones; highs and lows alternate. CHoCH = a break against the current trend of that level, BOS = with it. Only closed
   candles break (a full body close, a wick through is not a break); in a replay only the candles up to the clock.
   Different from SMC's CHoCH / BOS ticks (one level of short swings, dashed colour lines). Settings in this browser: rd-struct-v1. */
(function () {
  'use strict';
  const RD = window.__rd;
  const pop = document.querySelector('[data-indpop]');
  if (!RD || !pop) return;
  const { U, S } = RD, u = RD.util, X = RD.ext, store = RD.store;
  const { esc } = u;

  const SIZES = [20, 50, 100];
  const P = Object.assign({ on: false, size: 50, internal: true, sw: true, color: false, all: true, lv: false, lvTaken: false, weight: 'normal' }, store.get('rd-struct-v1', null) || {});
  if (!SIZES.includes(P.size)) P.size = 50;
  const save = () => store.set('rd-struct-v1', P);
  const IN = 5;

  // ---------------------------------------------------------------- the reading (closed candles B[0..n-1])
  function calc(B, n, size) {
    const breaks = [];
    const mk = s => ({ s, leg: null, top: null, btm: null, trend: 0 });
    const sw = mk(size), it = mk(IN);
    let trT = null, trB = null;   // trailing extremes since the last big swing high / low: { p, i }
    const pivots = (T, i) => {
      const s = T.s, k = i - s; if (k < 0) return;
      let hi = -Infinity, lo = Infinity;
      for (let j = k + 1; j <= i; j++) { if (B[j][2] > hi) hi = B[j][2]; if (B[j][3] < lo) lo = B[j][3]; }
      const leg = B[k][2] > hi ? 0 : B[k][3] < lo ? 1 : T.leg;
      if (leg == null || leg === T.leg) { T.leg = leg; return; }
      T.leg = leg;
      if (leg === 0) { T.top = { p: B[k][2], i: k, x: false }; if (T === sw) trT = { p: B[k][2], i: k }; }
      else { T.btm = { p: B[k][3], i: k, x: false }; if (T === sw) trB = { p: B[k][3], i: k }; }
    };
    const brk = (T, i, tier) => {
      const c = B[i][4];
      if (T.top && !T.top.x && c > T.top.p && (tier === 's' || !sw.top || T.top.p !== sw.top.p)) {
        breaks.push({ tier, kind: T.trend === -1 ? 'CHoCH' : 'BOS', dir: 1, fromT: B[T.top.i][0], t: B[i][0], p: T.top.p });
        T.top.x = true; T.trend = 1;
      }
      if (T.btm && !T.btm.x && c < T.btm.p && (tier === 's' || !sw.btm || T.btm.p !== sw.btm.p)) {
        breaks.push({ tier, kind: T.trend === 1 ? 'CHoCH' : 'BOS', dir: -1, fromT: B[T.btm.i][0], t: B[i][0], p: T.btm.p });
        T.btm.x = true; T.trend = -1;
      }
    };
    for (let i = 0; i < n; i++) {
      pivots(sw, i); pivots(it, i);
      brk(it, i, 'i'); brk(sw, i, 's');
      if (trT && B[i][2] > trT.p) trT = { p: B[i][2], i };
      if (trB && B[i][3] < trB.p) trB = { p: B[i][3], i };
    }
    return { breaks, trend: sw.trend, itrend: it.trend, trT: trT && { p: trT.p, t: B[trT.i][0], i: trT.i }, trB: trB && { p: trB.p, t: B[trB.i][0], i: trB.i } };
  }
  let CK = '', CR = null;
  function get() {
    const B = S.bars; if (!B || B.length < 30) return null;
    let n = B.length; if (u.nextB(B[n - 1][0], U.tf) > u.nowT()) n--;   // the forming candle can't break anything yet
    const key = [S.key, B.length, B[0][0], B[n - 1][0], B[n - 1][4], P.size].join('|');
    if (key !== CK) { CK = key; CR = calc(B, n, P.size); CR.n = n; }
    // the strong / weak lines also follow the forming candle (a new high is a new high)
    const r = Object.assign({}, CR);
    for (let i = CR.n; i < B.length; i++) {
      if (r.trT && B[i][2] > r.trT.p) r.trT = { p: B[i][2], t: B[i][0], i };
      if (r.trB && B[i][3] < r.trB.p) r.trB = { p: B[i][3], t: B[i][0], i };
    }
    return r;
  }

  // ---------------------------------------------------------------- drawing
  let LAST = null;   // what was drawn (tests)
  const hexA = u.hexA, COL = RD.COL;
  // how strong the lines are (Faint / Normal / Bold): his chart is faint, but on a busy desk chart they got lost
  const WT = () => ({ faint: { a: 0.7, w: 1 }, normal: { a: 1, w: 1.5 }, bold: { a: 1.15, w: 2 } }[P.weight] || { a: 1, w: 1.5 });
  const A = a => Math.min(1, a * WT().a);
  function haloText(g, txt, x, y, fill) {   // text with an outline in the chart background, so it reads over candles
    g.save(); g.lineJoin = 'round'; g.lineWidth = 3; g.strokeStyle = hexA(COL.bg && COL.bg.length === 7 ? COL.bg : '#0b0e14', 0.9); g.strokeText(txt, x, y); g.fillStyle = fill; g.fillText(txt, x, y); g.restore();
  }
  X.draw.push((g, W, z) => {
    if (z !== 'top') return;
    LAST = null;
    drawLevels(g, W);
    if (!P.on) return;
    const r = get(); if (!r) return;
    const t2x = RD.t2x, p2y = RD.p2y, out = { s: [], i: [], strong: [] };
    const ink = (dir, a) => hexA(P.color ? (dir === 1 ? COL.up : COL.down) : COL.text, a);
    const sel = r.breaks.filter(b => (b.tier === 's' && P.sw) || (b.tier === 'i' && P.internal));
    const list = P.all ? sel : [...sel.filter(b => b.tier === 's').slice(-4), ...sel.filter(b => b.tier === 'i').slice(-8)];
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const b of list) {
      const x0 = t2x(b.fromT), x1 = t2x(b.t), y = p2y(b.p);
      if (x0 == null || x1 == null || y == null || x1 < -20 || x0 > W + 20) continue;
      const big = b.tier === 's';
      g.strokeStyle = ink(b.dir, A(big ? 0.85 : 0.6)); g.lineWidth = big ? WT().w : Math.max(1, WT().w - 0.5); g.setLineDash(big ? [] : [3, 3]);
      g.beginPath(); g.moveTo(x0, y + 0.5); g.lineTo(x1, y + 0.5); g.stroke(); g.setLineDash([]);
      const txt = (big ? '' : 'i') + b.kind;
      g.font = big ? '700 10.5px "Geist Mono", ui-monospace, monospace' : '600 9.5px "Geist Mono", ui-monospace, monospace';
      haloText(g, txt, (x0 + x1) / 2, y + (b.dir === 1 ? -8 : 9), ink(b.dir, A(big ? 0.95 : 0.8)));
      (big ? out.s : out.i).push({ kind: txt, dir: b.dir, p: b.p, fromT: b.fromT, t: b.t, x0, x1, y });
    }
    if (P.sw && P.strong !== false) {
      const ts = RD.chart.timeScale(), xr = Math.min(W, u.l2xOf(ts, S.bars.length - 1 + 25) ?? W);
      const one = (e, high) => {
        if (!e) return;
        const x0 = t2x(e.t), y = p2y(e.p); if (x0 == null || y == null || x0 > W) return;
        const strong = high ? r.trend === -1 : r.trend === 1, txt = `${strong ? 'Strong' : 'Weak'} ${high ? 'High' : 'Low'}`;
        g.strokeStyle = ink(high ? -1 : 1, A(0.85)); g.lineWidth = WT().w; g.setLineDash([]);
        g.beginPath(); g.moveTo(Math.max(0, x0), y + 0.5); g.lineTo(xr, y + 0.5); g.stroke();
        g.font = '700 10px "Geist Mono", ui-monospace, monospace'; g.textAlign = 'right';
        haloText(g, txt, xr - 2, y + (high ? -8 : 9), ink(high ? -1 : 1, A(0.95))); g.textAlign = 'center';
        out.strong.push({ txt, p: e.p, t: e.t, x0, xr, y });
      };
      one(r.trT, true); one(r.trB, false);
    }
    g.textAlign = 'left';
    out.trend = r.trend; out.itrend = r.itrend;
    LAST = out;
  });

  // ---------------------------------------------------------------- key levels (liquidity), as on his chart
  // Sessions on New York's clock (his settings "2000-0000 0200-0500 0700-1000"): Asia 20:00–00:00, London 02:00–05:00,
  // New York 07:00–10:00. The newest one of each that has started: its high and low run from the session's start (a
  // vertical joins them there) to the right, labelled Asia H / Ldn L / NY H... PDH / PDL = the last finished day (the
  // chart's own daily candles, UTC), PWH / PWL = last week (Mon–Sun), each from the candle that made it. A level drops off
  // once a later candle trades through it (liquidity taken); "Keep taken" leaves it faded, up to the candle that took it.
  const NYF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const OFF = {};
  function nyOff(t) {   // New York wall clock minus UTC (ms), per hour
    const k = Math.floor(t / 36e5); if (OFF[k] != null) return OFF[k];
    const p = {}; for (const x of NYF.formatToParts(new Date(k * 36e5))) p[x.type] = +x.value;
    return (OFF[k] = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - k * 36e5);
  }
  const nyAt = (y, m, d, hh, mm) => { const g = Date.UTC(y, m, d, hh, mm); let t = g - nyOff(g); t = g - nyOff(t); return t; };
  const nyDay = t => { const l = new Date(t + nyOff(t)); return [l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()]; };
  const KZ = [{ k: 'asia', n: 'Asia', a: 20, b: 24 }, { k: 'ldn', n: 'Ldn', a: 2, b: 5 }, { k: 'ny', n: 'NY', a: 7, b: 10 }];
  const firstAt = (B, t) => { let lo = 0, hi = B.length; while (lo < hi) { const m = (lo + hi) >> 1; if (B[m][0] < t) lo = m + 1; else hi = m; } return lo; };
  function levelOf(B, from, to, name, start, sess) {   // high / low of the candles opening in [from, to), and whether a later one took them
    const i0 = firstAt(B, from), i1 = firstAt(B, to); if (i1 <= i0) return [];
    let h = -Infinity, l = Infinity, ih = i0, il = i0;
    for (let i = i0; i < i1; i++) { if (B[i][2] > h) { h = B[i][2]; ih = i; } if (B[i][3] < l) { l = B[i][3]; il = i; } }
    const out = [{ name: name + (sess ? ' H' : 'H'), hi: true, p: h, t: sess ? start : B[ih][0], tx: B[ih][0] }, { name: name + (sess ? ' L' : 'L'), hi: false, p: l, t: sess ? start : B[il][0], tx: B[il][0] }];
    for (const v of out) for (let i = i1; i < B.length; i++) if (v.hi ? B[i][2] > v.p : B[i][3] < v.p) { v.taken = B[i][0]; break; }
    return out;
  }
  function sessLevels(B) {
    const tf = u.TF[U.tf]; if (!tf || tf.ms > u.HOUR || !B.length) return [];
    const last = B[B.length - 1][0], [y, m, d] = nyDay(last), out = [];
    for (const z of KZ) {
      for (let back = 0; back < 8; back++) {
        const dd = new Date(Date.UTC(y, m, d - back)), Y = dd.getUTCFullYear(), M = dd.getUTCMonth(), D = dd.getUTCDate();
        const a = nyAt(Y, M, D, z.a, 0), b = nyAt(Y, M, D, z.b, 0);
        if (a > last) continue;
        const L = levelOf(B, a, b, z.n, a, true); if (!L.length) continue;
        const live = u.nowT() < b;
        for (const v of L) { v.sess = z.k; v.live = live; v.end = b; if (live) delete v.taken; out.push(v); }
        break;
      }
    }
    return out;
  }
  // daily candles for PDH / PDL / PWH / PWL: fetched once a day per market (in a replay, the days before the clock's day)
  const DC = { key: '', ks: null, busy: false, at: 0 };
  function dayCandles() {
    const t = u.nowT(), d0 = u.bucket(t, '1D'), key = [U.ex, U.sym, d0].join('|');
    if (DC.key === key && (DC.ks || DC.busy || Date.now() - DC.at < 30e3)) return DC.key === key ? DC.ks : null;
    DC.key = key; DC.ks = null; DC.busy = true; DC.at = Date.now();
    Promise.resolve(u.api(U.ex).klines(U.sym, '1D', { end: d0 - 1, limit: 16 })).then(ks => {
      if (DC.key !== key) return;
      DC.ks = (ks || []).map(k => k.map(Number)).filter(k => k[0] < d0); DC.busy = false; RD.req();
    }).catch(() => { if (DC.key === key) { DC.busy = false; DC.at = Date.now(); } });
    return null;
  }
  function dayLevels(B) {
    const tf = u.TF[U.tf]; if (!tf || tf.ms > 4 * u.HOUR) return [];
    const ks = dayCandles(); if (!ks || !ks.length) return [];
    const t = u.nowT(), d0 = u.bucket(t, '1D'), w0 = u.bucket(t, '1W'), out = [];
    const span = (name, from, to, H, L) => {   // the level from the day / week candles; the line from the chart candle that made it
      const lv = levelOf(B, from, to, name, from, false);
      for (const [v, p, hi] of [[lv.find(x => x.hi), H, true], [lv.find(x => !x.hi), L, false]]) {
        const o = { name: name + (hi ? 'H' : 'L'), hi, p, t: from, tx: null };
        if (v && Math.abs(v.p - p) <= Math.abs(p) * 2e-4) { o.t = v.t; o.tx = v.tx; }   // the candle is on the chart: start there
        for (let i = firstAt(B, to); i < B.length; i++) if (hi ? B[i][2] > p : B[i][3] < p) { o.taken = B[i][0]; break; }
        out.push(o);
      }
    };
    if (P.lvPd !== false) { const k = ks[ks.length - 1]; if (k && k[0] < d0) span('PD', k[0], k[0] + u.DAY, k[2], k[3]); }
    if (P.lvPw !== false) {
      const wk = ks.filter(k => k[0] >= w0 - 7 * u.DAY && k[0] < w0);
      if (wk.length) span('PW', w0 - 7 * u.DAY, w0, Math.max(...wk.map(k => k[2])), Math.min(...wk.map(k => k[3])));
    }
    return out;
  }
  let LVLAST = null;   // tests
  function drawLevels(g, W) {
    LVLAST = null;
    if (!P.lv) return;
    const B = S.bars; if (!B || !B.length) return;
    const t2x = RD.t2x, p2y = RD.p2y, ts = RD.chart.timeScale();
    const xr = Math.min(W - 4, u.l2xOf(ts, B.length - 1 + 25) ?? W - 4);
    const all = [...(P.lvSess !== false ? sessLevels(B) : []), ...dayLevels(B)].filter(v => P.lvTaken || !v.taken);
    const ink = a => hexA(COL.text, a), drawn = [], used = [];
    g.font = '700 10px "Geist Mono", ui-monospace, monospace'; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const v of all) {
      const y = p2y(v.p); let x0 = t2x(v.t);
      if (y == null) continue;
      if (x0 == null) x0 = v.t < B[0][0] ? 0 : null;
      if (x0 == null || x0 > xr) continue;
      const x1 = v.taken ? (t2x(v.taken) ?? xr) : xr, a = v.taken ? 0.35 : 0.85;
      g.strokeStyle = ink(A(a)); g.lineWidth = v.taken ? 1 : WT().w; g.setLineDash(v.live ? [4, 3] : []);
      g.beginPath(); g.moveTo(Math.max(0, x0), y + 0.5); g.lineTo(x1, y + 0.5); g.stroke(); g.setLineDash([]);
      if (!v.taken) {   // the label at the right end, above a high / under a low, nudged off another label
        let ly = y + (v.hi ? -7 : 8); while (used.some(u2 => Math.abs(u2 - ly) < 10)) ly += v.hi ? -10 : 10;
        used.push(ly); haloText(g, v.name, xr - 2, ly, ink(A(0.95)));
      }
      drawn.push({ name: v.name, p: v.p, t: v.t, taken: v.taken || null, live: !!v.live, x0, x1, y, sess: v.sess || null, end: v.end || null });
    }
    // a session's high and low joined at its start, like a bracket
    for (const k of ['asia', 'ldn', 'ny']) {
      const h = drawn.find(v => v.sess === k && / H$/.test(v.name)), l = drawn.find(v => v.sess === k && / L$/.test(v.name));
      if (h && l && h.x0 > 0) { g.strokeStyle = ink(A(0.7)); g.lineWidth = 1; g.beginPath(); g.moveTo(h.x0 + 0.5, h.y); g.lineTo(h.x0 + 0.5, l.y); g.stroke(); }
    }
    g.textAlign = 'left';
    LVLAST = drawn;
  }

  // ---------------------------------------------------------------- the menu section (inside Indicators, after BOS)
  const menu = document.createElement('div');
  menu.className = 'st-box';
  const bosL = pop.querySelector('[data-ind="bos"]'), anchor = bosL && bosL.closest('label');
  if (anchor) anchor.after(menu); else pop.appendChild(menu);
  function menuHtml() {
    const sz = v => `<button type="button" data-st-size="${v}" aria-pressed="${P.size === v}"${P.size === v ? ' class="on"' : ''}>${v}</button>`;
    const cb = (k, txt, tip) => `<label class="dk-sub" title="${esc(tip)}"><input type="checkbox" data-st="${k}"${P[k] !== false ? ' checked' : ''}> ${txt}</label>`;
    menu.innerHTML = `<label title="Market structure on two levels, like the TradingView structure script on Lewis Kelly's chart: solid grey BOS / CHoCH lines from the big swings, dotted iBOS / iCHoCH from the small ones inside them, and the strong / weak high and low. A line runs from the swing to the candle that CLOSED past it (a wick through is not a break). Separate from SMC's own CHoCH / BOS ticks. Closed candles only; replays see only up to the clock."><input type="checkbox" data-st-on${P.on ? ' checked' : ''}> Structure lines: BOS · iBOS · strong / weak</label>
      <div data-st-opts${P.on ? '' : ' hidden'}>
        <div class="dk-smcall" role="group" aria-label="Swing size"><span>Swing size</span>${SIZES.map(sz).join('')}</div>
        ${cb('sw', 'Swing BOS / CHoCH (solid)', 'Breaks of the big swings: a swing high (low) stays above (below) the next Swing-size candles.')}
        ${cb('internal', 'Internal iBOS / iCHoCH (dotted)', 'Breaks of the small swings inside the big ones (5 candles each side of the swing).')}
        ${cb('strong', 'Strong / weak high & low', 'The highest high and lowest low since the last big swing, running to the right. Strong = the one the last big break started from (defended), weak = the one price is pushing at (likely to be taken).')}
        ${cb('color', 'Green / red instead of grey', 'Colour the lines by direction instead of the grey on his chart.')}
        <div class="dk-smcall" role="group" aria-label="How much of the chart"><span>Show</span><button type="button" data-st-all="1"${P.all ? ' class="on"' : ''}>Whole chart</button><button type="button" data-st-all="0"${P.all ? '' : ' class="on"'}>Recent</button></div>
        <div class="dk-smcall" role="group" aria-label="Line strength"><span>Lines</span>${[['faint', 'Faint'], ['normal', 'Normal'], ['bold', 'Bold']].map(([v, t]) => `<button type="button" data-st-wt="${v}"${(P.weight || 'normal') === v ? ' class="on"' : ''}>${t}</button>`).join('')}</div>
      </div>
      <label title="The liquidity on his chart: the newest Asia / London / New York session high and low (his New York-time windows: Asia 20:00–00:00, London 02:00–05:00, New York 07:00–10:00), the previous day and previous week high and low. Lines run to the right with a small label (NY H, Ldn L, PDL, PWH...) and drop off once price trades through them. He waits for untaken lows like NY L / PDL under price to be taken before buying."><input type="checkbox" data-st-lv${P.lv ? ' checked' : ''}> Key levels: session · day · week highs &amp; lows</label>
      <div data-st-lvopts${P.lv ? '' : ' hidden'}>
        ${cb('lvSess', 'Sessions, New York time: Asia 20–00 · Ldn 02–05 · NY 07–10', 'The newest session of each kind that has started (1m–1H charts). A session still running is dashed. Its high and low are joined at its start.')}
        ${cb('lvPd', 'Previous day high / low (PDH / PDL)', 'The last finished daily candle of this market (UTC days like the 1D chart). 1m–4H charts.')}
        ${cb('lvPw', 'Previous week high / low (PWH / PWL)', 'Last week, Monday to Sunday. 1m–4H charts.')}
        ${cb('lvTaken', 'Keep taken ones (faded, to the candle that took them)', 'Off: a level disappears once a candle trades through it, as on his chart.')}
      </div>`;
    // 'color' is off by default (checkbox shows P.color)
    const c = menu.querySelector('[data-st="color"]'); if (c) c.checked = !!P.color;
    const kt = menu.querySelector('[data-st="lvTaken"]'); if (kt) kt.checked = !!P.lvTaken;
  }
  menuHtml();
  const redraw = () => { save(); CK = ''; RD.req(); };
  menu.addEventListener('change', e => {
    if (e.target.matches('[data-st-lv]')) { P.lv = e.target.checked; menu.querySelector('[data-st-lvopts]').hidden = !P.lv; redraw(); return; }
    if (e.target.matches('[data-st-on]')) { P.on = e.target.checked; menu.querySelector('[data-st-opts]').hidden = !P.on; redraw(); return; }
    const k = e.target.dataset.st; if (!k) return;
    P[k] = e.target.checked; redraw();
  });
  menu.addEventListener('click', e => {
    const s = e.target.closest('[data-st-size]'), a = e.target.closest('[data-st-all]'), w = e.target.closest('[data-st-wt]');
    if (w) { P.weight = w.dataset.stWt; menu.querySelectorAll('[data-st-wt]').forEach(x => x.classList.toggle('on', x.dataset.stWt === P.weight)); redraw(); }
    if (s) { P.size = +s.dataset.stSize; menu.querySelectorAll('[data-st-size]').forEach(x => { const on = +x.dataset.stSize === P.size; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); }); redraw(); }
    if (a) { P.all = a.dataset.stAll === '1'; menu.querySelectorAll('[data-st-all]').forEach(x => x.classList.toggle('on', (x.dataset.stAll === '1') === P.all)); redraw(); }
  });
  RD.structLines = { P, calc, get, get last() { return LAST; }, get levels() { return LVLAST; }, sessLevels, nyAt, nyOff };   // for tests and the curious
  if (P.on || P.lv) RD.req();
})();
