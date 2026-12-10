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
  const P = Object.assign({ on: false, size: 50, internal: true, sw: true, color: false, all: true }, store.get('rd-struct-v1', null) || {});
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
  X.draw.push((g, W, z) => {
    if (z !== 'top') return;
    LAST = null;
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
      g.strokeStyle = ink(b.dir, big ? 0.6 : 0.38); g.lineWidth = 1; g.setLineDash(big ? [] : [2, 3]);
      g.beginPath(); g.moveTo(x0, y + 0.5); g.lineTo(x1, y + 0.5); g.stroke(); g.setLineDash([]);
      const txt = (big ? '' : 'i') + b.kind;
      g.font = big ? '600 10px "Geist Mono", ui-monospace, monospace' : '500 8.5px "Geist Mono", ui-monospace, monospace';
      g.fillStyle = ink(b.dir, big ? 0.75 : 0.5);
      g.fillText(txt, (x0 + x1) / 2, y + (b.dir === 1 ? -7 : 8));
      (big ? out.s : out.i).push({ kind: txt, dir: b.dir, p: b.p, fromT: b.fromT, t: b.t, x0, x1, y });
    }
    if (P.sw && P.strong !== false) {
      const ts = RD.chart.timeScale(), xr = Math.min(W, u.l2xOf(ts, S.bars.length - 1 + 20) ?? W);
      const one = (e, high) => {
        if (!e) return;
        const x0 = t2x(e.t), y = p2y(e.p); if (x0 == null || y == null || x0 > W) return;
        const strong = high ? r.trend === -1 : r.trend === 1, txt = `${strong ? 'Strong' : 'Weak'} ${high ? 'High' : 'Low'}`;
        g.strokeStyle = ink(high ? -1 : 1, 0.55); g.lineWidth = 1; g.setLineDash([]);
        g.beginPath(); g.moveTo(Math.max(0, x0), y + 0.5); g.lineTo(xr, y + 0.5); g.stroke();
        g.font = '500 9px "Geist Mono", ui-monospace, monospace'; g.textAlign = 'right'; g.fillStyle = ink(high ? -1 : 1, 0.7);
        g.fillText(txt, xr - 2, y + (high ? -7 : 8)); g.textAlign = 'center';
        out.strong.push({ txt, p: e.p, t: e.t, x0, xr, y });
      };
      one(r.trT, true); one(r.trB, false);
    }
    g.textAlign = 'left';
    out.trend = r.trend; out.itrend = r.itrend;
    LAST = out;
  });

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
      </div>`;
    // 'color' is off by default (checkbox shows P.color)
    const c = menu.querySelector('[data-st="color"]'); if (c) c.checked = !!P.color;
  }
  menuHtml();
  const redraw = () => { save(); CK = ''; RD.req(); };
  menu.addEventListener('change', e => {
    if (e.target.matches('[data-st-on]')) { P.on = e.target.checked; menu.querySelector('[data-st-opts]').hidden = !P.on; redraw(); return; }
    const k = e.target.dataset.st; if (!k) return;
    P[k] = e.target.checked; redraw();
  });
  menu.addEventListener('click', e => {
    const s = e.target.closest('[data-st-size]'), a = e.target.closest('[data-st-all]');
    if (s) { P.size = +s.dataset.stSize; menu.querySelectorAll('[data-st-size]').forEach(x => { const on = +x.dataset.stSize === P.size; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); }); redraw(); }
    if (a) { P.all = a.dataset.stAll === '1'; menu.querySelectorAll('[data-st-all]').forEach(x => x.classList.toggle('on', (x.dataset.stAll === '1') === P.all)); redraw(); }
  });
  RD.structLines = { P, calc, get, get last() { return LAST; } };   // for tests and the curious
  if (P.on) RD.req();
})();
