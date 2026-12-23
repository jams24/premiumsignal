/* ReplayDesk · Structure lines (Indicators → Structure lines): market structure the way Lewis Kelly's "Read Market Structure
   Like a Pro" indicator draws it (checked against his EURUSD 15m charts of 28 Jul–14 Aug 2026: same breaks, same candles).
   His "box method": in an up trend only two levels count —
     · the PROTECTED (strong) low: the lowest point between the high that was broken and the candle that closed through it;
     · the high made since (weak). It becomes breakable once the pullback from it has broken the internal structure down.
   A close above that high = BOS (and a new box: the protected low moves up to the lowest point inside it); a close below the
   protected low = CHoCH (down trend, mirror image). Lows made inside the range are NOT swings — breaking them is only internal.
   Internal structure (iBOS / iCHoCH, dotted): the same box rule inside the range, started again from every new big high / low
   (so a pullback's first internal break is an iBOS), its swing points confirmed by Pullback-many candles without a new extreme.
   Swing structure (BOS / CHoCH): solid grey line from the swing to the candle that CLOSED past it, label in the middle.
   Strong / weak: the protected level and the high / low price is pushing at, running to the right.
   Only closed candles break (a wick through is a fake-out, not a break); in a replay only the candles up to the clock.
   Different from SMC's CHoCH / BOS ticks (one level of short swings, dashed colour lines). Settings in this browser: rd-struct-v1. */
(function () {
  'use strict';
  const RD = window.__rd;
  const pop = document.querySelector('[data-indpop]');
  if (!RD || !pop) return;
  const { U, S } = RD, u = RD.util, X = RD.ext, store = RD.store;
  const { esc } = u;

  const PBS = [2, 3, 5];
  const P = Object.assign({ on: false, pb: 3, internal: true, sw: true, color: false, all: true, lv: false, lvTaken: false, weight: 'normal' }, store.get('rd-struct-v1', null) || {});
  if (!PBS.includes(P.pb)) P.pb = 3;
  delete P.size;   // the old swing-size setting (every-pivot structure, before his box method)
  const save = () => store.set('rd-struct-v1', P);

  // ---------------------------------------------------------------- the reading (closed candles B[0..n-1])
  function calc(B, n, N) {
    const H = i => B[i][2], L = i => B[i][3], C = i => B[i][4], raw = [];
    const minL = (a, b) => { let m = { p: Infinity, i: a }; for (let k = a; k <= b; k++) if (L(k) < m.p) m = { p: L(k), i: k }; return m; };
    const maxH = (a, b) => { let m = { p: -Infinity, i: a }; for (let k = a; k <= b; k++) if (H(k) > m.p) m = { p: H(k), i: k }; return m; };
    const box = (d, a, b) => (d === 1 ? minL(a, b) : maxH(a, b));   // the protected level after a break in direction d
    // internal: it = trend (0 = not set yet: first break either way), ip = protected level, ie = the extreme since, iok = confirmed
    let it = 0, ip = null, ie = null, iok = false, ihi = null, ilo = null, ihiOk = false, iloOk = false;
    const iStart = r => { it = 0; ip = ie = null; iok = false; ihi = { p: H(r), i: r }; ilo = { p: L(r), i: r }; ihiOk = iloOk = false; };
    function iStep(i) {
      const c = C(i);
      if (it === 0) {
        if (ihiOk && c > ihi.p) { raw.push(['i', 'BOS', 1, ihi.i, i, ihi.p]); it = 1; ip = box(1, ihi.i, i); ie = { p: H(i), i }; iok = false; return 1; }
        if (iloOk && c < ilo.p) { raw.push(['i', 'BOS', -1, ilo.i, i, ilo.p]); it = -1; ip = box(-1, ilo.i, i); ie = { p: L(i), i }; iok = false; return -1; }
        if (!ihiOk) { if (H(i) > ihi.p) ihi = { p: H(i), i }; else if (i - ihi.i >= N) ihiOk = true; }
        if (!iloOk) { if (L(i) < ilo.p) ilo = { p: L(i), i }; else if (i - ilo.i >= N) iloOk = true; }
        return 0;
      }
      const d = it;
      if (d * c < d * ip.p) { raw.push(['i', 'CHoCH', -d, ip.i, i, ip.p]); it = -d; ip = box(-d, ip.i, i); ie = { p: d === 1 ? L(i) : H(i), i }; iok = false; return -d; }
      if (iok && d * c > d * ie.p) { raw.push(['i', 'BOS', d, ie.i, i, ie.p]); ip = box(d, ie.i, i); ie = { p: d === 1 ? H(i) : L(i), i }; iok = false; return d; }
      if (!iok) { const x = d === 1 ? H(i) : L(i); if (d * x > d * ie.p) ie = { p: x, i }; else if (i - ie.i >= N) iok = true; }
      return 0;
    }
    // swing (external): t = trend, pr = protected level, ex = the high / low since, ok = confirmed by an internal break against it
    let t = 0, pr = null, ex = null, ok = false;
    if (n > 0) iStart(0);
    for (let i = 1; i < n; i++) {
      const c = C(i);
      let brk = false;
      if (t !== 0 && t * c < t * pr.p) { raw.push(['s', 'CHoCH', -t, pr.i, i, pr.p]); pr = box(-t, pr.i, i); t = -t; ex = { p: t === 1 ? H(i) : L(i), i }; ok = false; brk = true; }
      else if (t !== 0 && ok && t * c > t * ex.p) { raw.push(['s', 'BOS', t, ex.i, i, ex.p]); pr = box(t, ex.i, i); ex = { p: t === 1 ? H(i) : L(i), i }; ok = false; brk = true; }
      if (brk) { iStart(i); continue; }
      const ib = iStep(i);
      if (t === 0) { if (ib) { const a = raw[raw.length - 1][3]; t = ib; pr = box(ib, a, i); ex = { p: ib === 1 ? H(i) : L(i), i }; ok = false; } continue; }
      if (!ok) {
        const x = t === 1 ? H(i) : L(i);
        if (t * x > t * ex.p) { ex = { p: x, i }; iStart(i); }   // a new big high / low: the internal count starts again from it
        else if (ib === -t) ok = true;                            // the pullback broke the internal structure: it is a swing now
      }
    }
    const pt = e => e && { p: e.p, t: B[e.i][0], i: e.i };
    return {
      breaks: raw.map(([tier, kind, dir, a, b, p]) => ({ tier, kind, dir, fromT: B[a][0], t: B[b][0], p })),
      trend: t, itrend: it, ok,
      trT: t === 1 ? pt(ex) : t === -1 ? pt(pr) : null,   // the high line: weak (pushed at) in an up trend, strong (protected) in a down trend
      trB: t === 1 ? pt(pr) : t === -1 ? pt(ex) : null,
    };
  }
  let CK = '', CR = null;
  function get() {
    const B = S.bars; if (!B || B.length < 30) return null;
    let n = B.length; if (u.nextB(B[n - 1][0], U.tf) > u.nowT()) n--;   // the forming candle can't break anything yet
    const key = [S.key, B.length, B[0][0], B[n - 1][0], B[n - 1][4], P.pb].join('|');
    if (key !== CK) { CK = key; CR = calc(B, n, P.pb); CR.n = n; }
    // the weak high / low follows the forming candle while it is still unconfirmed (a confirmed one only moves on a close)
    const r = Object.assign({}, CR);
    if (!r.ok) for (let i = CR.n; i < B.length; i++) {
      if (r.trend === 1 && r.trT && B[i][2] > r.trT.p) r.trT = { p: B[i][2], t: B[i][0], i };
      if (r.trend === -1 && r.trB && B[i][3] < r.trB.p) r.trB = { p: B[i][3], t: B[i][0], i };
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
  // the main pane's height (the chart may have indicator panes under it)
  function paneH(g) {
    try { const h = RD.chart.paneSize(0).height; if (h > 0) return h; } catch (e) { /* older chart */ }
    return g.canvas.height / (window.devicePixelRatio || 1);
  }
  // top line: the big structure in words (its lines are often off screen on 15m–1H — the range can be days wide)
  let LEG = '';
  if (X.legend) X.legend.push(() => {
    if (!P.on || !P.sw) return '';
    const r = get(); if (!r || !r.trend) return '';
    const up = r.trend === 1, hi = r.trT, lo = r.trB, last = r.breaks.filter(b => b.tier === 's').pop();
    const day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    return `<span class="tt-leg" title="His box method on this chart: the big structure is ${up ? 'bullish' : 'bearish'} until a candle closes ${up ? 'under the strong low' : 'over the strong high'} (CHoCH). Everything inside the range is internal (dotted iBOS / iCHoCH).">Structure <b class="${up ? 'up' : 'down'}">${up ? '▲' : '▼'}</b> ${up ? 'weak high' : 'strong high'} ${hi ? u.fp(hi.p) : '—'} · ${up ? 'strong low' : 'weak low'} ${lo ? u.fp(lo.p) : '—'}${last ? ` · last ${esc(last.kind)}${last.dir > 0 ? '↑' : '↓'} ${day(last.t)}` : ''}</span>`;
  });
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
      const PH = paneH(g);
      const one = (e, high) => {
        if (!e) return;
        const x0 = t2x(e.t), y = p2y(e.p); if (x0 == null || y == null || x0 > W) return;
        const strong = high ? r.trend === -1 : r.trend === 1, txt = `${strong ? 'Strong' : 'Weak'} ${high ? 'High' : 'Low'}`;
        if (y < 0 || y > PH) {   // off the top / bottom of the view: a tag on that edge, so the range is never out of sight
          const top = y < 0, ty = top ? 12 : PH - 10, tag = `${top ? '▲' : '▼'} ${txt} ${u.fp(e.p)}`;
          g.font = '700 10px "Geist Mono", ui-monospace, monospace'; g.textAlign = 'right';
          haloText(g, tag, xr - 2, ty, ink(high ? -1 : 1, A(0.95))); g.textAlign = 'center';
          out.strong.push({ txt, p: e.p, t: e.t, edge: top ? 'top' : 'bottom', y: ty });
          return;
        }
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
    const lg = [r.trend, r.trT && r.trT.p, r.trB && r.trB.p, r.breaks.length].join('|');
    if (lg !== LEG) { LEG = lg; setTimeout(() => RD.legend(), 0); }   // the top line follows a new reading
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
    const sz = v => `<button type="button" data-st-pb="${v}" aria-pressed="${P.pb === v}"${P.pb === v ? ' class="on"' : ''}>${v}</button>`;
    const cb = (k, txt, tip) => `<label class="dk-sub" title="${esc(tip)}"><input type="checkbox" data-st="${k}"${P[k] !== false ? ' checked' : ''}> ${txt}</label>`;
    menu.innerHTML = `<label title="Market structure the way Lewis Kelly's indicator draws it (his box method, checked against his EURUSD charts): after a close above a high, the lowest point between that high and the breaking candle is the protected (strong) low — lows made inside the range are not swings. BOS = a close past the swing high / low, CHoCH = a close through the protected level. Solid grey BOS / CHoCH, dotted iBOS / iCHoCH for the structure inside the range, strong / weak high and low. A wick through is a fake-out, not a break. Separate from SMC's own CHoCH / BOS ticks. Closed candles only; replays see only up to the clock."><input type="checkbox" data-st-on${P.on ? ' checked' : ''}> Structure lines: BOS · iBOS · strong / weak</label>
      <div data-st-opts${P.on ? '' : ' hidden'}>
        <div class="dk-smcall" role="group" aria-label="Pullback candles" title="How many candles without a new high / low make a pullback inside the range (internal swing). 3 matched his charts; 2 marks more small breaks, 5 fewer."><span>Pullback</span>${PBS.map(sz).join('')}</div>
        ${cb('sw', 'Swing BOS / CHoCH (solid)', 'The big structure: BOS = a close past the swing high (low), CHoCH = a close through the protected low (high). A new high is a swing once the pullback from it broke the internal structure.')}
        ${cb('internal', 'Internal iBOS / iCHoCH (dotted)', 'The structure inside the range (the pullback): same box rule, started again from every new big high / low.')}
        ${cb('strong', 'Strong / weak high & low', 'The range he trades inside: strong = the protected low (high) — a close through it is the CHoCH; weak = the high (low) price is pushing at — the target. Running to the right.')}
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
  X.apply['rd-struct-v1'] = o => { Object.assign(P, o); if (!PBS.includes(P.pb)) P.pb = 3; menuHtml(); CK = ''; RD.req(); };
  const redraw = () => { save(); CK = ''; RD.req(); };
  menu.addEventListener('change', e => {
    if (e.target.matches('[data-st-lv]')) { P.lv = e.target.checked; menu.querySelector('[data-st-lvopts]').hidden = !P.lv; redraw(); return; }
    if (e.target.matches('[data-st-on]')) { P.on = e.target.checked; menu.querySelector('[data-st-opts]').hidden = !P.on; redraw(); return; }
    const k = e.target.dataset.st; if (!k) return;
    P[k] = e.target.checked; redraw();
  });
  menu.addEventListener('click', e => {
    const s = e.target.closest('[data-st-pb]'), a = e.target.closest('[data-st-all]'), w = e.target.closest('[data-st-wt]');
    if (w) { P.weight = w.dataset.stWt; menu.querySelectorAll('[data-st-wt]').forEach(x => x.classList.toggle('on', x.dataset.stWt === P.weight)); redraw(); }
    if (s) { P.pb = +s.dataset.stPb; menu.querySelectorAll('[data-st-pb]').forEach(x => { const on = +x.dataset.stPb === P.pb; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); }); redraw(); }
    if (a) { P.all = a.dataset.stAll === '1'; menu.querySelectorAll('[data-st-all]').forEach(x => x.classList.toggle('on', (x.dataset.stAll === '1') === P.all)); redraw(); }
  });
  RD.structLines = { P, calc, get, get last() { return LAST; }, get levels() { return LVLAST; }, sessLevels, nyAt, nyOff };   // for tests and the curious
  if (P.on || P.lv) RD.req();
})();
