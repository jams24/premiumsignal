/* ReplayDesk · Live HTF candle (Indicators → Live HTF candle): the forming daily candle (or 4H / weekly) drawn to the right
   of the chart and updated with every tick, so a lower timeframe can be read against the day's candle — is price above or
   below the day's open, has the day already made its low, how big is the range ("power of three": open → the move against
   the day → the real move).
     · The candle sits in the empty space after the newest candle; with no room it pins to the right edge on a backdrop.
     · Its width follows the chart's zoom; its prices follow the price axis, so zooming / dragging the axis keeps it in step.
     · Range box: from the candle's start to the candle, between its high and low (dotted). Open line, optional 50% line.
     · Up to 5 candles: the ones before it stand to its left (closed candles from the exchange).
     · Days are UTC like the desk's own 1D chart; weeks from Monday. In a replay the forming candle is built only from the
       candles up to the replay clock (the part before the first loaded candle is fetched as smaller candles that ended
       before it), so it never shows the future.
   Hover the candles for their numbers. Settings in this browser: rd-htfc-v1. */
(function () {
  'use strict';
  const RD = window.__rd;
  const pop = document.querySelector('[data-indpop]');
  if (!RD || !pop) return;
  const { U, S } = RD, u = RD.util, X = RD.ext, store = RD.store;
  const { esc, fp, MIN, HOUR, DAY, WEEK, TF } = u;
  const COL = RD.COL;

  // view: min (a chip in the corner) · S · M · L (width follows the zoom) · max (a big fixed candle with its prices)
  // xf: where the user dragged it, as a share of the chart's width (null = right after the newest candle)
  const VIEWS = ['min', 'S', 'M', 'L', 'max'], VNAME = { min: 'Chip', S: 'S', M: 'M', L: 'L', max: 'Max' };
  // view 'free': a width the user set by dragging the candle's edge handles (P.cw px, fixed — zoom doesn't change it)
  const P = Object.assign({ on: false, tf: 'auto', n: 1, box: true, open: true, mid: false, view: 'M', prev: 'M', xf: null, cw: null, ch: null, yf: null, lock: false }, store.get('rd-htfc-v1', null) || {});
  const CWMIN = 6, CWMAX = 140;
  const okView = v => VIEWS.includes(v) || (v === 'free' && P.cw >= CWMIN && P.cw <= CWMAX);
  if (!['auto', '4H', '1D', '1W'].includes(P.tf)) P.tf = 'auto';
  if (![1, 3, 5].includes(P.n)) P.n = 1;
  if (!okView(P.view)) P.view = 'M';
  if (!okView(P.prev) || P.prev === 'min') P.prev = 'M';
  if (P.xf != null && !(P.xf >= 0 && P.xf <= 1)) P.xf = null;
  P.lock = P.lock === true;   // locked: no dragging, resizing, − / +, Delete — it can't be moved by mistake
  // floating: squeezed / stretched up-down by its top or bottom handle (P.ch px tall, centre at P.yf of the pane height).
  // Then it has its own price scale and carries its prices; null = on the chart's price axis
  const CHMIN = 24;
  if (P.ch != null && !(P.ch >= CHMIN && P.ch <= 4000)) P.ch = null;
  if (P.yf != null && !(P.yf >= 0 && P.yf <= 1)) P.yf = null;
  const save = () => store.set('rd-htfc-v1', P);

  // which candle: Auto = 1D on 1m–1H charts, 1W on 4H–1D; it has to be bigger than the chart's own candles
  const autoOf = tf => !TF[tf] ? null : TF[tf].ms < 4 * HOUR ? '1D' : TF[tf].ms < WEEK ? '1W' : null;
  const htfOf = tf => (P.tf === 'auto' ? autoOf(tf) : P.tf);
  const usable = tf => { const h = htfOf(tf); return h && TF[tf] && TF[h].ms > TF[tf].ms && tf !== '1M' ? h : null; };

  // ---------------------------------------------------------------- data
  // closed candles before the forming one, from the exchange (fetched once per candle period / market)
  const PREV = { key: '', list: [], busy: '', fail: { key: '', at: 0 } };
  function prevCheck(htf, b0) {
    const want = P.n - 1;
    if (want <= 0) return;
    const key = `${U.ex}|${U.sym}|${htf}|${b0}|${want}`;
    if (PREV.key === key || PREV.busy === key || (PREV.fail.key === key && Date.now() - PREV.fail.at < 30e3)) return;
    PREV.busy = key;
    u.api().klines(U.sym, htf, { end: b0 - 1, limit: want + 1 }).then(k => {
      if (PREV.busy !== key) return; PREV.busy = '';
      PREV.key = key;
      PREV.list = (k || []).filter(c => c[0] < b0).slice(-want).map(c => ({ t: c[0], o: +c[1], h: +c[2], l: +c[3], c: +c[4], closed: true }));
      RD.req(); if (RD.legend) RD.legend();
    }).catch(() => { if (PREV.busy === key) { PREV.busy = ''; PREV.fail = { key, at: Date.now() }; } });
  }
  // the forming candle's part before the chart's first loaded candle (a 1m chart holds less than a day): smaller candles
  // that all ended before that first candle, so in a replay nothing past the clock is read
  const GAP = { key: '', agg: null, busy: '', fail: { key: '', at: 0 } };
  function gapOf(htf, b0, first) {
    if (first <= b0) return { none: true };
    const key = `${U.ex}|${U.sym}|${htf}|${b0}|${first}`;
    if (GAP.key === key) return GAP.agg || { none: true };
    if (GAP.busy === key || (GAP.fail.key === key && Date.now() - GAP.fail.at < 30e3)) return null;   // loading
    GAP.busy = key;
    const res = htf === '1W' ? '1H' : htf === '1D' ? '15m' : '5m';
    u.fetchSpan(U.sym, b0, first, res, U.ex).then(ks => {
      if (GAP.busy !== key) return; GAP.busy = '';
      let o = null, h = -Infinity, l = Infinity;
      for (const k of ks || []) { if (k[0] < b0 || k[0] >= first) continue; if (o == null) o = +k[1]; if (+k[2] > h) h = +k[2]; if (+k[3] < l) l = +k[3]; }
      GAP.key = key; GAP.agg = o == null ? { none: true } : { o, h, l };
      RD.req(); if (RD.legend) RD.legend();
    }).catch(() => { if (GAP.busy === key) { GAP.busy = ''; GAP.fail = { key, at: Date.now() }; } });
    return null;
  }
  // the chart's candles inside [b0, e0): the closed ones are summed once per new candle, the newest one every frame
  let FC = { key: '', lo: -1, o: null, h: -Infinity, l: Infinity };
  function formCandle(htf, b0, e0) {
    const B = S.bars, n = B.length; if (!n) return null;
    const key = `${U.ex}|${U.sym}|${U.tf}|${b0}|${B[0][0]}|${n}|${B[n - 1][0]}`;
    if (FC.key !== key) {
      let lo = 0, hi = n;
      while (lo < hi) { const m = (lo + hi) >> 1; if (B[m][0] < b0) lo = m + 1; else hi = m; }
      const f = { key, lo, o: null, h: -Infinity, l: Infinity };
      for (let i = lo; i < n - 1 && B[i][0] < e0; i++) { if (f.o == null) f.o = B[i][1]; if (B[i][2] > f.h) f.h = B[i][2]; if (B[i][3] < f.l) f.l = B[i][3]; }
      FC = f;
    }
    let o = FC.o, h = FC.h, l = FC.l, c = null;
    const L = B[n - 1];
    if (L[0] >= b0 && L[0] < e0) { if (o == null) o = L[1]; h = Math.max(h, L[2]); l = Math.min(l, L[3]); c = L[4]; }
    else if (FC.lo < n - 1 && B[n - 2] && B[n - 2][0] >= b0) c = B[n - 2][4];
    if (o == null) return { empty: true };   // nothing traded in this candle yet (FX weekend, a fresh day before its first tick)
    const gap = gapOf(htf, b0, B[0][0]);
    if (!gap) return { loading: true };
    if (!gap.none) { o = gap.o; h = Math.max(h, gap.h); l = Math.min(l, gap.l); }
    return { t: b0, o, h, l, c: c == null ? o : c, end: e0 };
  }

  // ---------------------------------------------------------------- formatting
  const span = ms => { const m = Math.max(0, Math.round(ms / MIN)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; };
  const pctS = v => (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
  const DN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const short = (t, htf) => { const d = new Date(t); return htf === '4H' ? String(d.getUTCHours()).padStart(2, '0') + ':00' : htf === '1W' ? `${d.getUTCDate()} ${MN[d.getUTCMonth()]}` : DN[d.getUTCDay()]; };
  const long = (t, htf) => { const d = new Date(t), day = `${DN[d.getUTCDay()]} ${d.getUTCDate()} ${MN[d.getUTCMonth()]}`; return htf === '4H' ? `${day} ${String(d.getUTCHours()).padStart(2, '0')}:00 UTC` : htf === '1W' ? `week of ${day}` : day; };

  // ---------------------------------------------------------------- drawing
  const isLight = () => document.documentElement.dataset.theme === 'light';
  function colors() {
    if (U.candles !== 'mono') return { up: COL.up, dn: COL.down, upW: COL.up, dnW: COL.down, edge: null };
    const ink = isLight() ? '#131722' : '#d7dbe3';
    return { up: isLight() ? '#d9dce1' : '#eef0f4', dn: isLight() ? '#131722' : '#2a2f3a', upW: ink, dnW: ink, edge: ink };
  }
  let HOV = null, LAST = null;   // pointer over the candles (pane px) · what the last frame drew (hit-test + tests)
  let SELC = false, RS = null;   // selected like a drawing (outline + side handles) · a handle being dragged
  // the live close: a marker that flashes green / red on every tick, so the stream shows even when the candle is squeezed small
  const LIVE = { key: '', c: null, dir: 1, at: 0, t: 0 };
  const ICON_LOCK = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const ICON_OPEN = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.8"/></svg>';
  const NOHOVER = !!(window.matchMedia && window.matchMedia('(hover: none)').matches);   // phones: no hover → the prices stay shown
  function gapW(cw) { return Math.max(5, Math.round(cw * 0.5)); }   // the space between candles
  const S2 = { dbg: null };
  X.draw.push((g, W, z) => {
    if (z !== 'top') return;
    LAST = null; S2.dbg = null;
    if (!P.on) { pillSync(null); return; }
    if (P.view === 'min') { pillSync(chipOf(W)); S2.dbg = { view: 'min' }; return; }
    LAST = paint(g, W); S2.dbg = LAST && LAST.dbg;
    pillSync(LAST && LAST.pill);
  });
  // the minimised view: a chip in the chart's top-right corner with the candle's move from its open
  function chipOf(W) {
    const htf = usable(U.tf); if (!htf || !S.bars.length) return null;
    const now = u.nowT(), b0 = u.bucket(now, htf), e0 = u.nextB(now, htf), k = formCandle(htf, b0, e0);
    const chg = k && !k.empty && !k.loading ? (k.c / k.o - 1) * 100 : null;
    return { x: W - 8, y: 8, side: 'left', min: true,
      html: `<span class="hc-grip" data-hcmin title="${htf} candle, minimised: click to show it">${htf}${chg == null ? '' : ` <b class="${chg >= 0 ? 'up' : 'down'}">${pctS(chg)}</b>`}</span><button type="button" data-hcz="1" title="Show the candle" aria-label="Show the candle">+</button>` };
  }
  function paint(g, W) {
    const htf = usable(U.tf); if (!htf) return null;
    const B = S.bars; if (!B.length) return null;
    const now = u.nowT(), b0 = u.bucket(now, htf), e0 = u.nextB(now, htf);
    prevCheck(htf, b0);
    const cur = formCandle(htf, b0, e0);
    const prev = P.n > 1 && PREV.key.startsWith(`${U.ex}|${U.sym}|${htf}|${b0}|`) ? PREV.list : [];
    const list = prev.slice(); if (cur && !cur.empty && !cur.loading) list.push(cur);
    if (!list.length) return null;
    const p2y = RD.p2y, t2x = RD.t2x, H = RD.box.clientHeight - RD.chart.timeScale().height();
    const fl = P.ch > 0;   // floating with its own scale
    let Y = p2y, fT = 0, fB = 0;
    if (fl) {
      const hi = Math.max(...list.map(k => k.h)), lo = Math.min(...list.map(k => k.l)), ch = Math.max(CHMIN, Math.min(H - 8, P.ch));
      const yc = Math.max(ch / 2 + 4, Math.min(H - ch / 2 - 4, (P.yf == null ? 0.5 : P.yf) * H));
      fT = yc - ch / 2; fB = yc + ch / 2;
      Y = p => (hi > lo ? fT + (hi - p) / (hi - lo) * ch : yc);
    }
    const ys = list.map(k => ({ k, yo: Y(k.o), yh: Y(k.h), yl: Y(k.l), yc: Y(k.c) }));
    if (ys.some(q => q.yo == null || q.yh == null || q.yl == null || q.yc == null)) return null;
    // size: S / M / L follow the zoom (the chart's candle spacing × 3, scaled); Max is a big fixed candle
    const bs = RD.chart.timeScale().options().barSpacing || 8, nC = list.length, max = P.view === 'max', free = P.view === 'free' && P.cw > 0;
    const SZ = { S: [0.65, 8, 22], M: [1, 11, 32], L: [1.6, 16, 48] }, sz = SZ[P.view] || SZ.M;
    let cw = free ? Math.round(P.cw) : max ? (nC === 1 ? 56 : nC === 3 ? 40 : 30) : Math.round(Math.max(sz[1], Math.min(sz[2], bs * 3 * sz[0]))), gp = gapW(cw);
    const big = max || fl || (free && cw >= 44);   // wide enough to carry its prices beside it (floating: always — it's off the price axis)
    // place: where it was dragged (a share of the width), else right after the newest candle, else pinned to the right edge
    const lastX = t2x(B[B.length - 1][0]), lead = Math.max(18, bs * 2.5), auto = P.xf == null;
    const x00 = lastX != null && isFinite(lastX) ? lastX + lead : null;
    const room = x00 == null ? 0 : W - 12 - x00;   // the empty space after the newest candle
    if (auto && !max && !free && nC > 1 && nC * cw + (nC - 1) * gp > room) {   // several candles: shrink them to fit that space before overlapping the chart
      const fit = Math.floor(room / (nC * 1.5 - 0.5));
      if (fit >= sz[1]) { cw = Math.min(cw, fit); gp = Math.max(5, Math.round(cw * 0.5)); }
    }
    const TW = nC * cw + (nC - 1) * gp;
    const xMax = W - 12 - TW;
    let x0, pinned = false;
    if (!auto) x0 = Math.max(4, Math.min(xMax, P.xf * W - TW / 2));
    else { x0 = x00 != null ? x00 : xMax; pinned = x0 > xMax; if (pinned) x0 = Math.max(4, xMax); }
    const backdrop = fl || pinned || (!auto && lastX != null && x0 - 8 < lastX);   // sitting over the chart's own candles, or floating
    const xOf = i => x0 + i * (cw + gp);
    const yTop = Math.min(...ys.map(q => q.yh)), yBot = Math.max(...ys.map(q => q.yl));
    const cl = colors(), A = u.hexA, ink = COL.text, dbg = { htf, view: P.view, n: list.length, cw, pinned, moved: !auto, float: fl, T: Math.round(yTop), B: Math.round(yBot), sel: SELC, x0: Math.round(x0), TW: Math.round(TW), cur: cur && !cur.empty && !cur.loading ? { o: cur.o, h: cur.h, l: cur.l, c: cur.c } : cur ? (cur.loading ? 'loading' : 'empty') : null };

    // range box, open line and 50% line of the forming candle, from its start to the candle
    const ci = list.length - 1, curQ = cur && !cur.empty && !cur.loading ? ys[ci] : null;
    const ax = curQ ? { yo: p2y(cur.o), yh: p2y(cur.h), yl: p2y(cur.l) } : null;   // always at the real prices, also when the candle floats
    if (curQ && ax.yo != null && ax.yh != null && ax.yl != null) {
      const cx = xOf(ci) + cw / 2;
      let xb = t2x(b0); if (xb == null || !isFinite(xb) || xb < 0) xb = 0;
      if (xb < cx - 6) {
        if (P.box) {
          g.fillStyle = A(ink, 0.03); g.fillRect(xb, ax.yh, cx - xb, ax.yl - ax.yh);
          g.strokeStyle = A(ink, 0.32); g.lineWidth = 1; g.setLineDash([2, 3]);
          g.strokeRect(Math.round(xb) + 0.5, Math.round(ax.yh) + 0.5, Math.round(cx - xb), Math.round(ax.yl - ax.yh)); g.setLineDash([]);
          dbg.box = true;
        }
        const hline = (y, c, dash, txt, tc) => {
          g.strokeStyle = c; g.lineWidth = 1; g.setLineDash(dash); g.beginPath(); g.moveTo(xb, Math.round(y) + 0.5); g.lineTo(cx - cw / 2 - 3, Math.round(y) + 0.5); g.stroke(); g.setLineDash([]);
          if (txt && cx - xb > 160) RD.label(g, txt, xb + 3, y - 9, tc, 'left');   // on a solid tag: readable over candles
        };
        if (P.open) { hline(ax.yo, A(COL.pri, 0.85), [4, 3], `${htf} open ${fp(cur.o)}`, COL.pri); dbg.open = true; }
        if (P.mid) { hline(p2y((cur.h + cur.l) / 2), A(COL.muted, 0.8), [1, 3], `50% ${fp((cur.h + cur.l) / 2)}`, COL.muted); dbg.mid = true; }
      }
    }
    // backdrop when it sits over the chart's own candles
    if (backdrop) {
      g.fillStyle = A(COL.bg && COL.bg.length === 7 ? COL.bg : '#0b0e14', 0.86);
      const bx = x0 - 8, by = Math.max(0, yTop - 26), bw = TW + 16, bh = Math.min(H, yBot + 22) - by;
      g.beginPath(); if (g.roundRect) g.roundRect(bx, by, bw, bh, 6); else g.rect(bx, by, bw, bh); g.fill();
      if (fl) { g.strokeStyle = A(ink, 0.22); g.lineWidth = 1; g.stroke(); }
    }
    // the candles
    ys.forEach((q, i) => {
      const k = q.k, x = Math.round(xOf(i)), up = k.c >= k.o, cx = x + cw / 2;
      const fade = k.closed ? 0.7 : 1;
      g.globalAlpha = fade;
      g.strokeStyle = up ? cl.upW : cl.dnW; g.lineWidth = Math.max(1, Math.round(cw / 12));
      g.beginPath(); g.moveTo(Math.round(cx) + 0.5, q.yh); g.lineTo(Math.round(cx) + 0.5, q.yl); g.stroke();
      const top = Math.min(q.yo, q.yc), hh = Math.max(1, Math.abs(q.yc - q.yo));
      g.fillStyle = up ? cl.up : cl.dn; g.fillRect(x, top, cw, hh);
      if (cl.edge) { g.strokeStyle = cl.edge; g.lineWidth = 1; g.strokeRect(x + 0.5, top + 0.5, cw - 1, hh - 1); }
      g.globalAlpha = 1;
      // under each candle: its day / hour / week, and the time left under the forming one
      const sub = k.closed ? (cw >= 13 ? short(k.t, htf) : '') : span(e0 - now);
      if (sub) {
        g.font = '500 9.5px "Geist Mono", ui-monospace, monospace'; g.fillStyle = A(COL.muted, k.closed ? 0.8 : 1); g.textBaseline = 'top';
        const tw = g.measureText(sub).width, tx = Math.min(W - 4 - tw / 2, cx);
        g.textAlign = 'center'; g.fillText(sub, tx, Math.min(H - 12, q.yl + (SELC ? 11 : 4)));   // clear of the bottom handle when selected g.textAlign = 'start';
      }
    });
    // live close marker on the forming candle: a small ◀ at the close, and a flash across the body when the price ticks
    if (curQ) {
      const lk = `${U.ex}|${U.sym}|${htf}|${b0}`, tnow = performance.now();
      if (LIVE.key !== lk) { LIVE.key = lk; LIVE.c = cur.c; LIVE.at = 0; }
      else if (cur.c !== LIVE.c) {
        LIVE.dir = cur.c > LIVE.c ? 1 : -1; LIVE.c = cur.c; LIVE.at = tnow;
        clearTimeout(LIVE.t); LIVE.t = setTimeout(() => RD.req(), 620);   // one more frame to fade the flash out
      }
      const xa = xOf(ci), xz = xa + cw, y = Math.round(curQ.yc) + 0.5, lc = LIVE.dir < 0 ? COL.down : COL.up, age = tnow - LIVE.at, fla = age < 600 ? 1 - age / 600 : 0;
      if (fla > 0) {
        g.fillStyle = A(lc, 0.3 * fla); g.fillRect(xa - 7, y - 6, cw + 14, 12);
        g.strokeStyle = A(lc, fla); g.lineWidth = 3; g.beginPath(); g.moveTo(xa - 8, y); g.lineTo(xz + 8, y); g.stroke();
        g.strokeStyle = A(lc, 0.85 * fla); g.lineWidth = 2; g.beginPath(); g.arc(xz + 6, y, 6 + 6 * (1 - fla), 0, Math.PI * 2); g.stroke();
      }
      g.fillStyle = A(lc, 0.8 + 0.2 * fla); g.beginPath(); g.moveTo(xz + 2, y); g.lineTo(xz + 10, y - 5); g.lineTo(xz + 10, y + 5); g.closePath(); g.fill();
      dbg.live = { c: cur.c, dir: LIVE.dir, flash: fla > 0 };
    }
    // selected (clicked, like a drawing): a dashed outline and a handle on each side to drag its width
    let hl = null, hr = null, ht = null, hb = null;
    if (SELC) {
      const sx0 = Math.round(x0 - 5) + 0.5, sx1 = Math.round(x0 + TW + 5) + 0.5, sy0 = Math.round(Math.max(6, yTop - 5)) + 0.5, sy1 = Math.round(Math.min(H - 6, yBot + 5)) + 0.5;
      const hy = (sy0 + sy1) / 2, hx = (sx0 + sx1) / 2;
      g.strokeStyle = A(COL.pri, 0.9); g.lineWidth = 1; g.setLineDash([4, 3]); g.strokeRect(sx0, sy0, sx1 - sx0, sy1 - sy0); g.setLineDash([]);
      const knob = (x, y, w, h) => { g.fillStyle = COL.bg && COL.bg.length === 7 ? COL.bg : '#0b0e14'; g.strokeStyle = COL.pri; g.lineWidth = 1.5;
        g.beginPath(); if (g.roundRect) g.roundRect(x - w / 2, y - h / 2, w, h, 3); else g.rect(x - w / 2, y - h / 2, w, h); g.fill(); g.stroke(); };
      knob(sx0, hy, 8, 18); knob(sx1, hy, 8, 18); knob(hx, sy0, 18, 8); knob(hx, sy1, 18, 8);
      hl = { x: sx0, y: hy }; hr = { x: sx1, y: hy }; ht = { x: hx, y: sy0 }; hb = { x: hx, y: sy1 };
    }
    // Max (or a hand-set width that's big enough): the forming candle's open / high / low / close beside it, nudged apart
    const kq = curQ || ys[ci], kk = kq.k, xl = xOf(ci), xr = xl + cw;
    let tagsLeft = false, tw = 0, tags = null;
    if (big) {
      tags = [['H', kk.h, kq.yh, COL.up], ['O', kk.o, kq.yo, COL.pri], ['C', kk.c, kq.yc, kk.c >= kk.o ? COL.up : COL.down], ['L', kk.l, kq.yl, COL.down]]
        .map(t => [t[0], t[1], Math.max(9, Math.min(H - 9, t[2])), t[3]]).sort((a, b) => a[2] - b[2]);
      for (let i = 1; i < tags.length; i++) if (tags[i][2] - tags[i - 1][2] < 16) tags[i][2] = tags[i - 1][2] + 16;
      g.font = '600 10.5px "Geist Mono", ui-monospace, monospace';
      tw = Math.max(...tags.map(t => g.measureText(`${t[0]} ${fp(t[1])}`).width)) + 8;
      tagsLeft = xr + 12 + tw > W - 2;   // worked out even while hidden, so the tag doesn't jump when they appear
    }
    // the mouse over the candle (or over where its prices go): only then the prices show
    const near = { x0: x0 - 16 - (tags && tagsLeft ? tw + 6 : 0), x1: x0 + TW + 16 + (tags && !tagsLeft ? tw + 12 : 0),
      y0: Math.min(yTop, tags ? tags[0][2] - 9 : yTop) - 14, y1: Math.max(yBot, tags ? tags[tags.length - 1][2] + 9 : yBot) + 14 };
    const hovNear = !!(HOV && HOV.x >= near.x0 && HOV.x <= near.x1 && HOV.y >= near.y0 && HOV.y <= near.y1);
    dbg.near = hovNear;
    if (tags) {
      if (NOHOVER || RS || DRAG || hovNear) {
        for (const t of tags) RD.label(g, `${t[0]} ${fp(t[1])}`, tagsLeft ? x0 - 6 : xr + 12, t[2], t[3], tagsLeft ? 'right' : 'left');
        dbg.tags = tags.length;
      } else dbg.tagsHidden = true;
    }
    // the tag with its controls (a page element over the chart): beside the top of the candle; in Max on the free side,
    // or under the candle when the prices took the left (above it sits the chart's own "High" label)
    const pTop = Math.max(4, Math.min(H - 26, kq.yh - 3));
    let pill;
    const sx = SELC ? 8 : 0;   // keep clear of the selection handle
    if (big) pill = tagsLeft ? { x: x0, y: Math.min(H - 26, yBot + 20), side: 'right' } : { x: x0 - 6 - sx, y: pTop, side: 'left' };
    else pill = xr + 6 + sx + (PW || 96) <= W - 2 ? { x: xr + 6 + sx, y: pTop, side: 'right' } : { x: xl - 6 - sx, y: pTop, side: 'left' };
    const c = kk.c >= kk.o ? 'up' : 'down', vi = VIEWS.indexOf(P.view), atMax = max || (free && cw >= CWMAX);
    const lockB = `<button type="button" data-hcz="lock" class="hc-lock${P.lock ? ' on' : ''}" aria-pressed="${P.lock}" title="${P.lock ? 'Locked: it can\'t be moved or resized by mistake. Click to unlock' : 'Lock it where it is (no dragging or resizing by mistake)'}" aria-label="${P.lock ? 'Unlock' : 'Lock'}">${P.lock ? ICON_LOCK : ICON_OPEN}</button>`;
    pill.locked = P.lock;
    pill.html = P.lock ? `<span class="hc-grip ${c}" title="Locked">${htf}</span>${lockB}` : `<span class="hc-grip ${c}" data-hcgrip title="Drag to move it · click the candle to select it and drag its handles · double-click: put it back">${htf}</span>` +
      `<button type="button" data-hcz="-1" title="${vi === 1 || (free && cw * 0.8 < CWMIN) ? 'Minimise to a chip' : 'Smaller'}" aria-label="Smaller">−</button>` +
      `<button type="button" data-hcz="1" title="${vi === VIEWS.length - 2 ? 'Maximise' : 'Bigger'}" aria-label="Bigger"${atMax ? ' disabled' : ''}>+</button>` +
      (auto && !fl ? '' : `<button type="button" data-hcz="home" title="${fl ? 'Back on the price axis, beside the newest candle' : 'Back beside the newest candle'}" aria-label="Put it back">↺</button>`) + lockB;
    const hit = { x0: x0 - 6, x1: x0 + TW + 6, y0: yTop - 22, y1: yBot + 16, bx0: x0 - 4, bx1: x0 + TW + 4, by0: yTop, by1: yBot, cx: x0 + TW / 2, L: x0, R: x0 + TW, T: yTop, Bt: yBot, cy: (yTop + yBot) / 2, Hh: H, fl, hl, hr, ht, hb, near, W, xOf, cw, gp, list, htf, now, e0, pill };
    if (HOV && !DRAG && !RS && HOV.x >= hit.x0 && HOV.x <= hit.x1 && HOV.y >= hit.y0 && HOV.y <= hit.y1) {
      let i = Math.floor((HOV.x - x0 + gp / 2) / (cw + gp)); i = Math.max(0, Math.min(list.length - 1, i));
      card(g, W, H, list[i], htf, xOf(i), cw, now, e0); dbg.card = i;
    }
    return Object.assign(hit, { dbg });
  }

  // ---------------------------------------------------------------- the tag: − / + (chip · S · M · L · Max), ↺, drag to move
  const box = RD.box;
  const pill = document.createElement('div');
  pill.className = 'hc-pill'; pill.hidden = true;
  box.appendChild(pill);
  let PK = '', PW = 0, DRAG = null;
  function pillSync(o) {
    if (!o) { if (!pill.hidden) pill.hidden = true; return; }
    if (PK !== o.html) { pill.innerHTML = o.html; PK = o.html; pill.classList.toggle('min', !!o.min); pill.classList.toggle('locked', !!o.locked); PW = 0; }
    if (pill.hidden) { pill.hidden = false; PW = 0; }
    const l = Math.round(o.x) + 'px', t = Math.round(o.y) + 'px', tr = o.side === 'left' ? 'translateX(-100%)' : '';
    if (pill.style.left !== l) pill.style.left = l;
    if (pill.style.top !== t) pill.style.top = t;
    if (pill.style.transform !== tr) pill.style.transform = tr;
    if (!PW) PW = pill.offsetWidth;   // measured once per content, for the next frame's side choice
  }
  const setView = v => {
    if (v === 'min' && P.view !== 'min') P.prev = P.view;
    if (v === 'min') SELC = false;
    P.view = v; save(); flip('hc-v', P.view); RD.req(); if (RD.legend) RD.legend();
  };
  // − / +: a hand-set width shrinks / grows by a fifth (below the smallest it becomes the chip); the others step the sizes
  function stepSize(d) {
    if (P.view === 'min') return d > 0 ? setView(P.prev || 'M') : null;
    if (P.view === 'free') {
      const w = Math.round(d > 0 ? P.cw * 1.25 : P.cw * 0.8);
      if (w < CWMIN) return setView('min');
      P.cw = Math.min(CWMAX, w); return setView('free');
    }
    setView(VIEWS[Math.max(0, Math.min(VIEWS.length - 1, VIEWS.indexOf(P.view) + d))]);
  }
  // the chart must not see clicks / presses on the tag (no chart menu, no panning, no drawing)
  for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'contextmenu']) pill.addEventListener(ev, e => e.stopPropagation());
  pill.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
  pill.addEventListener('click', e => {
    const b = e.target.closest('[data-hcz]');
    if (b) {
      const v = b.dataset.hcz;
      if (v === 'home') { putBack(); return; }
      if (v === 'lock') { setLock(!P.lock); return; }
      if (P.lock) return;
      stepSize(+v);
      return;
    }
    if (e.target.closest('[data-hcmin]')) setView(P.prev || 'M');
  });
  function setLock(on) {
    P.lock = on; if (on) { SELC = false; RS = null; DRAG = null; box.style.cursor = ''; }
    save(); const cb = sec.querySelector('[data-hc-lock]'); if (cb) cb.checked = on;
    RD.req(); RD.toast(on ? 'HTF candle locked — it stays where it is. Click the lock on its tag to unlock.' : 'HTF candle unlocked — you can move and resize it again.');
  }
  function putBack() { P.xf = null; P.ch = null; P.yf = null; save(); RD.req(); }   // beside the newest candle, on the price axis
  pill.addEventListener('dblclick', e => { if (!P.lock && e.target.closest('[data-hcgrip]') && (P.xf != null || P.ch != null)) putBack(); });
  // dragging: the tag (mouse or finger) or the candles themselves (mouse) move it sideways; prices stay on the price axis
  function dragStart(e, body) {
    if (!LAST) return;
    const r = box.getBoundingClientRect();
    DRAG = { id: e.pointerId, off: e.clientX - r.left - LAST.cx, offY: e.clientY - r.top - LAST.cy, sx: e.clientX, sy: e.clientY, moved: false, body };
    HOV = null; box.style.cursor = 'grabbing'; pill.classList.add('drag');
  }
  pill.addEventListener('pointerdown', e => {
    if (P.lock || !e.target.closest('[data-hcgrip]') || P.view === 'min' || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); dragStart(e, false);
  });
  const nearH = (h, x, y, ax, ay) => !!h && Math.abs(x - h.x) <= ax && Math.abs(y - h.y) <= ay;
  const handleAt = (x, y) => (!SELC || !LAST ? null : nearH(LAST.ht, x, y, 13, 7) ? 't' : nearH(LAST.hb, x, y, 13, 7) ? 'b'
    : nearH(LAST.hl, x, y, 8, 13) ? 'l' : nearH(LAST.hr, x, y, 8, 13) ? 'r' : null);
  const onBody = (x, y) => !!LAST && x >= LAST.bx0 && x <= LAST.bx1 && y >= LAST.by0 && y <= LAST.by1;
  // the candles and their handles: caught before the chart (capture on its parent) so the press doesn't pan the chart.
  // A press anywhere else on the chart drops the selection and carries on as usual.
  box.parentElement.addEventListener('pointerdown', e => {
    if (!P.on || !LAST || P.lock || P.view === 'min' || e.button !== 0) { if (SELC) { SELC = false; RD.req(); } return; }
    const r = box.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const tool = box.classList.contains('c-draw') || box.classList.contains('c-pick');   // a drawing tool / a price pick is active
    const h = !tool && e.pointerType !== 'touch' ? handleAt(x, y) : null;
    if (h) {   // resize: the other edge stays where it is
      e.preventDefault(); e.stopPropagation();
      const v = h === 't' || h === 'b';
      RS = { id: e.pointerId, side: h, L: LAST.L, R: LAST.R, T: LAST.T, B: LAST.Bt, H: LAST.Hh, n: LAST.list.length, auto: P.xf == null, W: LAST.W,
        off: v ? y - (h === 't' ? LAST.T : LAST.Bt) : x - (h === 'l' ? LAST.L : LAST.R) };   // off: the handle sits just outside the edge
      HOV = null; box.style.cursor = v ? 'ns-resize' : 'ew-resize'; return;
    }
    if (!tool && e.pointerType !== 'touch' && onBody(x, y)) { e.preventDefault(); e.stopPropagation(); dragStart(e, true); return; }
    if (SELC && !pill.contains(e.target)) { SELC = false; RD.req(); }
  }, true);
  window.addEventListener('pointermove', e => {
    if (RS && e.pointerId === RS.id && (RS.side === 't' || RS.side === 'b')) {   // up / down: it floats with its own scale
      const r = box.getBoundingClientRect(), y = e.clientY - r.top - RS.off;
      let T = RS.T, Bv = RS.B;
      if (RS.side === 't') T = Math.max(4, Math.min(Bv - CHMIN, y)); else Bv = Math.min(RS.H - 4, Math.max(T + CHMIN, y));
      T = Math.max(4, T); Bv = Math.min(RS.H - 4, Bv);
      P.ch = Math.round(Math.max(CHMIN, Bv - T)); P.yf = Math.max(0, Math.min(1, (T + Bv) / 2 / RS.H));
      RD.req(); return;
    }
    if (RS && e.pointerId === RS.id) {
      const r = box.getBoundingClientRect(), x = e.clientX - r.left - RS.off, n = RS.n;
      let L = RS.L, R = RS.R;
      if (RS.side === 'r') R = Math.max(L + CWMIN, x); else L = Math.min(R - CWMIN, x);
      // total width = n candles + (n − 1) gaps of half a candle (at least 5 px) → one candle's width
      let cw = n === 1 ? R - L : (R - L) / (1.5 * n - 0.5);
      if (n > 1 && cw * 0.5 < 5) cw = (R - L - 5 * (n - 1)) / n;
      P.cw = Math.round(Math.max(CWMIN, Math.min(CWMAX, cw))); P.view = 'free';
      if (RS.side === 'l' || !RS.auto) {   // keep the edge that isn't being dragged in place
        const tw = n * P.cw + (n - 1) * gapW(P.cw), left = RS.side === 'r' ? RS.L : RS.R - tw;
        P.xf = Math.max(0, Math.min(1, (left + tw / 2) / RS.W));
      }
      RD.req(); return;
    }
    if (!DRAG || e.pointerId !== DRAG.id || !LAST) return;
    if (!DRAG.moved && Math.abs(e.clientX - DRAG.sx) < 3 && (!(P.ch > 0) || Math.abs(e.clientY - DRAG.sy) < 3)) return;   // on the price axis only sideways counts
    DRAG.moved = true;
    const r = box.getBoundingClientRect();
    P.xf = Math.max(0, Math.min(1, (e.clientX - r.left - DRAG.off) / LAST.W));
    if (P.ch > 0) P.yf = Math.max(0, Math.min(1, (e.clientY - r.top - DRAG.offY) / LAST.Hh));   // floating: up / down too
    RD.req();
  }, true);
  const dragEnd = e => {
    if ((RS || DRAG) && e && e.clientX != null) {   // the pointer is still where it let go: keep the hover (prices, card) without waiting for a move
      const r = box.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      if (x >= 0 && y >= 0 && x <= r.width && y <= r.height) HOV = { x, y };
    }
    if (RS && (!e || e.pointerId === RS.id)) { RS = null; box.style.cursor = ''; save(); flip('hc-v', P.view); RD.req(); return; }
    if (!DRAG || (e && e.pointerId !== DRAG.id)) return;
    const moved = DRAG.moved, body = DRAG.body; DRAG = null; box.style.cursor = ''; pill.classList.remove('drag');
    if (moved) save();
    else if (body) SELC = !SELC;   // a click (no drag) on the candle selects it, like a drawing; again unselects
    RD.req();
  };
  // selected: Delete / Backspace minimise it to the chip (click the chip to bring it back), Esc unselects.
  // Capture phase, so the desk's own Delete (for drawings) doesn't also fire.
  document.addEventListener('keydown', e => {
    if (!SELC || !P.on || !LAST || P.lock) return;
    const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.key === 'Escape') { e.stopPropagation(); SELC = false; RD.req(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault(); e.stopPropagation(); setView('min');
      RD.toast(`${usable(U.tf) || 'HTF'} candle minimised to the chip at the top right — click it to bring it back.`);
    }
  }, true);
  // capture phase: runs before the tag stops the event, so a drag released over the tag still ends
  window.addEventListener('pointerup', dragEnd, true);
  window.addEventListener('pointercancel', dragEnd, true);
  // hover card: the candle's numbers
  function card(g, W, H, k, htf, x, cw, now, e0) {
    const live = !k.closed, chg = (k.c / k.o - 1) * 100, rng = (k.h / k.l - 1) * 100, pos = k.h > k.l ? (k.c - k.l) / (k.h - k.l) * 100 : 50;
    const rows = [
      [`${htf} candle · ${long(k.t, htf)}${live ? ' · forming' : ''}`, COL.text, true],
      [`O ${fp(k.o)}   H ${fp(k.h)}`, COL.text],
      [`L ${fp(k.l)}   C ${fp(k.c)}`, COL.text],
      [`${pctS(chg)} from the open · range ${rng.toFixed(2)}%`, chg >= 0 ? COL.up : COL.down],
      [`${live ? 'Price is' : 'Closed'} ${k.c >= k.o ? 'above' : 'below'} the open · ${Math.round(pos)}% up the range`, COL.muted],
    ];
    if (live) rows.push([`Closes in ${span(e0 - now)}`, COL.muted]);
    g.font = '500 11px "Geist Mono", ui-monospace, monospace';
    const w = Math.ceil(Math.max(...rows.map(r => g.measureText(r[0]).width))) + 20, h = rows.length * 16 + 12;
    let cx = x - w - 10; if (cx < 4) cx = Math.min(W - w - 4, x + cw + 10);
    const cy = Math.max(4, Math.min(H - h - 4, (HOV ? HOV.y : 40) - h / 2));
    g.fillStyle = u.hexA(COL.panel && COL.panel.length === 7 ? COL.panel : (COL.bg && COL.bg.length === 7 ? COL.bg : '#0b0e14'), 0.97);
    g.strokeStyle = u.hexA(COL.text, 0.16); g.lineWidth = 1;
    g.beginPath(); if (g.roundRect) g.roundRect(cx + 0.5, cy + 0.5, w, h, 7); else g.rect(cx + 0.5, cy + 0.5, w, h); g.fill(); g.stroke();
    g.textBaseline = 'middle';
    rows.forEach((r, i) => { g.font = (r[2] ? '600 ' : '500 ') + '11px "Geist Mono", ui-monospace, monospace'; g.fillStyle = r[1]; g.fillText(r[0], cx + 10, cy + 14 + i * 16); });
  }
  // the pointer over the candles: show the card (a redraw only when that changes) and a grab hand over the candles
  box.addEventListener('pointermove', e => {
    if (!P.on || e.pointerType === 'touch' || DRAG || RS) return;
    const r = box.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const inside = !!(LAST && x >= LAST.x0 && x <= LAST.x1 && y >= LAST.y0 && y <= LAST.y1);
    const was = !!(HOV && LAST && HOV.x >= LAST.x0 && HOV.x <= LAST.x1 && HOV.y >= LAST.y0 && HOV.y <= LAST.y1);
    const inN = p => !!(p && LAST && LAST.near && p.x >= LAST.near.x0 && p.x <= LAST.near.x1 && p.y >= LAST.near.y0 && p.y <= LAST.near.y1);
    const nearFlip = inN({ x, y }) !== inN(HOV);
    const tool = box.classList.contains('c-draw') || box.classList.contains('c-pick');
    const ha = tool || P.lock ? null : handleAt(x, y), cur = tool || P.lock ? '' : ha ? (ha === 't' || ha === 'b' ? 'ns-resize' : 'ew-resize') : onBody(x, y) ? 'grab' : '';
    if (box.style.cursor !== cur) box.style.cursor = cur;
    HOV = { x, y };
    if (inside || was || nearFlip) RD.req();
  });
  box.addEventListener('pointerleave', () => { if (!DRAG && box.style.cursor) box.style.cursor = ''; if (HOV) { HOV = null; if (P.on) RD.req(); } });

  // ---------------------------------------------------------------- legend: the forming candle in one line
  if (X.legend) X.legend.push(() => {
    if (!P.on) return '';
    const htf = usable(U.tf);
    if (!htf) return `<span class="hc-leg muted" title="Indicators → Live HTF candle">HTF candle: pick one bigger than the chart's ${esc(U.tf)}</span>`;
    const now = u.nowT(), b0 = u.bucket(now, htf), e0 = u.nextB(now, htf), k = S.bars.length ? formCandle(htf, b0, e0) : null;
    if (!k || k.loading) return `<span class="hc-leg muted">${htf} candle loading…</span>`;
    if (k.empty) return `<span class="hc-leg muted">${htf} candle: no trades yet · opens in ${span(e0 - now)}</span>`;
    const chg = (k.c / k.o - 1) * 100, up = chg >= 0;
    return `<span class="hc-leg" title="Live ${htf} candle (Indicators). Hover the candle on the chart for its numbers."><i class="hc-dot" style="background:${up ? COL.up : COL.down}"></i>${htf} ${up ? 'above' : 'below'} open <b class="${up ? 'up' : 'down'}">${pctS(chg)}</b> · range ${((k.h / k.l - 1) * 100).toFixed(2)}% · ${span(e0 - now)} left</span>`;
  });

  // ---------------------------------------------------------------- the menu section (inside Indicators, after Sessions)
  const sec = document.createElement('div');
  sec.className = 'ss-box hc-box';
  const after = pop.querySelector('.ss-box'), note = pop.querySelector(':scope > p');
  if (after) after.after(document.createElement('hr'), sec);
  else { pop.insertBefore(document.createElement('hr'), note); pop.insertBefore(sec, note); }
  function render() {
    const a = autoOf(U.tf);
    const chip = (attr, v, txt, on) => `<button type="button" class="ss-chip${on ? ' on' : ''}" data-${attr}="${v}" aria-pressed="${on}">${txt}</button>`;
    sec.innerHTML = `<label><input type="checkbox" data-hc-on${P.on ? ' checked' : ''}> Live HTF candle <em class="hc-tag">PO3</em></label>
      <div class="ss-opts" data-hc-opts${P.on ? '' : ' hidden'}>
        <div class="hc-row"><span>Candle</span><div class="ss-chips">${chip('hc-tf', 'auto', `Auto${a ? ` · ${a}` : ''}`, P.tf === 'auto')}${['4H', '1D', '1W'].map(v => chip('hc-tf', v, v, P.tf === v)).join('')}</div></div>
        <div class="hc-row" title="How many candles: the forming one, or it and the ones before it"><span>Count</span><div class="ss-chips">${[1, 3, 5].map(n => chip('hc-n', n, String(n), P.n === n)).join('')}</div></div>
        <div class="hc-row" title="Chip = minimised to a corner chip · S / M / L follow the zoom · Max = a big candle with its prices. Also the − / + on the candle's tag, or select the candle and drag its side handles for any width."><span>Size</span><div class="ss-chips">${VIEWS.map(v => chip('hc-v', v, VNAME[v], P.view === v)).join('')}</div></div>
        <label class="ss-sub"><input type="checkbox" data-hc-box${P.box ? ' checked' : ''}> Range box from the candle's start</label>
        <label class="ss-sub"><input type="checkbox" data-hc-open${P.open ? ' checked' : ''}> Open line</label>
        <label class="ss-sub"><input type="checkbox" data-hc-mid${P.mid ? ' checked' : ''}> 50% line (premium / discount)</label>
        <label class="ss-sub" title="Same as the lock on the candle's tag"><input type="checkbox" data-hc-lock${P.lock ? ' checked' : ''}> Lock it in place (no moving or resizing by mistake)</label>
        <p class="ss-hint">Works like a drawing: click the candle to select it, then drag a side handle to make it narrower or wider, or the top / bottom handle to squeeze it shorter or taller (it then floats as a mini candle with its own prices, off the price axis, and moves up and down too; the box and open line stay at the real prices), or press Delete to tuck it away as a chip (click the chip to bring it back); Esc or a click elsewhere lets go. Drag the candle or its ${esc(usable(U.tf) || '1D')} tag sideways to move it; double-click the tag (or ↺) puts it back beside the newest candle, on the price axis. − / + on the tag: smaller / bigger, down to a chip, up to Max. Its prices show only while the mouse is over it. The little ◀ marks the live close and flashes green / red on each tick. Updates live, follows the replay clock; UTC days like the 1D chart. Hover the candle for its full card.</p>
      </div>`;
  }
  // chips flip in place: re-rendering would detach the clicked button and the menu would read it as a click outside
  function flip(attr, cur) {
    const key = { 'hc-tf': 'hcTf', 'hc-n': 'hcN', 'hc-v': 'hcV' }[attr];
    sec.querySelectorAll(`[data-${attr}]`).forEach(b => { const on = b.dataset[key] === String(cur); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  }
  const changed = () => { save(); RD.req(); if (RD.legend) RD.legend(); };
  sec.addEventListener('change', e => {
    const t = e.target;
    if (t.matches('[data-hc-on]')) {
      P.on = t.checked; sec.querySelector('[data-hc-opts]').hidden = !P.on;
      if (P.on && !usable(U.tf)) RD.toast(`Pick a candle bigger than the chart's ${U.tf} to see it.`);
      changed();
    } else if (t.matches('[data-hc-box]')) { P.box = t.checked; changed(); }
    else if (t.matches('[data-hc-open]')) { P.open = t.checked; changed(); }
    else if (t.matches('[data-hc-mid]')) { P.mid = t.checked; changed(); }
    else if (t.matches('[data-hc-lock]')) setLock(t.checked);
  });
  sec.addEventListener('click', e => {
    const tf = e.target.closest('[data-hc-tf]'), n = e.target.closest('[data-hc-n]'), v = e.target.closest('[data-hc-v]');
    if (v) { setView(v.dataset.hcV); return; }
    if (tf) { P.tf = tf.dataset.hcTf; flip('hc-tf', P.tf); if (!usable(U.tf)) RD.toast(`${P.tf === 'auto' ? 'Auto' : P.tf} isn't bigger than the chart's ${U.tf} — pick a bigger candle.`); changed(); }
    else if (n) { P.n = +n.dataset.hcN; flip('hc-n', P.n); changed(); }
  });
  render();
  RD.on('load', () => { render(); if (P.on) RD.req(); });   // another timeframe: the Auto chip names its candle
  window.__rdHtf = { P, S2, get LAST() { return LAST; }, get DRAG() { return DRAG; }, get SELC() { return SELC; }, get RS() { return RS; }, pill, formCandle, usable, autoOf, PREV, GAP };   // for tests
})();
