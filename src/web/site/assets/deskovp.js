/* ReplayDesk · New York 8 AM profile (Indicators, and the NY button in the left toolbar). From a Faiz SMC video (1 Jan 2027: "can
   we have another volume profile like this?", "why can't it stretch like the one next beside"; rules read from its captions):
     1. the high and low of the 08:00 New York hour (the 8 AM hourly candle);
     2. after 09:00, the first 1-minute candle that trades past either one is the sweep;
     3. the volume profile runs from 08:00 to the candle before the sweep. Until there is one, it is the profile so far.
   Value area (70%) purple, the rest grey, POC orange, VAH / VAL purple; the high and low run on to 16:00 New York.
   Either edge can be dragged to stretch it over other candles (kept for that coin and day; double-click an edge = back to the
   rule). It can also end at a set time instead of the sweep. Built from 1-minute candles (1,000 rows, as in the video), so the
   numbers are the same on every timeframe (a stretch longer than a day uses 5m, than 6 days 15m). Weekdays, 1m–1H charts.
   Only candles closed by the clock count, so a replay never sees the sweep early. Settings: rd-ovp-v1. */
(function () {
  'use strict';
  const RD = window.__rd, pop = document.querySelector('[data-indpop]');
  if (!RD || !pop || !RD.vpBuild) return;
  const { U, S } = RD, u = RD.util, X = RD.ext, store = RD.store;
  const { esc, fp, MIN, HOUR, DAY } = u;
  const ROWS = 1000, CAP = 30, DEF = { on: false, from: '08:00', to: '09:30', end: 'sweep', days: 'new', hl: true, carry: false, cut: {} };
  const P = Object.assign({}, DEF, store.get('rd-ovp-v1', null) || {});
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/, mins = s => +s.slice(0, 2) * 60 + +s.slice(3);
  const good = (a, b) => HHMM.test(a || '') && HHMM.test(b || '') && mins(b) - mins(a) >= 10;
  const win = () => (good(P.from, P.to) ? [P.from, P.to] : [DEF.from, DEF.to]);
  const light = () => document.documentElement.dataset.theme === 'light';
  const VA = () => (light() ? '#9333ea' : '#b57bf7'), POC = () => (light() ? '#d97706' : '#f5a524');

  // ---------------------------------------------------------------- New York's clock → UTC
  const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const offC = new Map();
  function off(d0) {   // ms New York is behind UTC on that date (read at midday: the clocks change at night)
    if (offC.has(d0)) return offC.get(d0);
    const t = d0 + 15 * HOUR, p = {}; for (const x of NY.formatToParts(new Date(t))) p[x.type] = +x.value;
    const v = t - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute); offC.set(d0, v); return v;
  }
  const at = (d0, m) => d0 + m * MIN + off(d0);
  const weekday = d0 => { const w = new Date(d0).getUTCDay(); return w !== 0 && w !== 6; };
  const nyT = t => new Date(t - off(Math.floor((t - 5 * HOUR) / DAY) * DAY)).toISOString();   // its New York date and time
  const hm = t => nyT(t).slice(11, 16);
  const cutKey = d0 => [U.ex, U.sym, d0].join('|');
  let DR = null;   // the edge being dragged: { d0, a, b }
  const cutOf = d0 => { if (DR && DR.d0 === d0) return [DR.a, DR.b]; const c = P.cut && P.cut[cutKey(d0)]; return Array.isArray(c) && c[1] > c[0] ? c : null; };
  // d0 = the New York date, as its UTC midnight → { a, b: the latest it can end, h: when its first hour closes, end: where the lines stop }
  function span(d0) {
    const c = cutOf(d0), [f, t] = win(), a = at(d0, mins(f)), shut = Math.max(at(d0, 16 * 60), a + 2 * HOUR);
    if (c) return { a: c[0], b: c[1], h: 0, end: Math.max(shut, c[1] + HOUR), cut: true };
    if (P.end === 'time') { const b = at(d0, mins(t)); return { a, b, h: 0, end: Math.max(shut, b + HOUR) }; }
    return { a, b: shut, h: a + HOUR, end: shut };
  }
  // the sweep: the first candle after the opening hour that trades past that hour's high or low
  function sweep(ks, w, now) {
    if (!w.h || now < w.h) return null;
    let H = -Infinity, L = Infinity;
    for (const k of ks) {
      if (k[0] + k[6] > now) break;
      if (k[0] < w.h) { H = Math.max(H, k[2]); L = Math.min(L, k[3]); } else if (H > -Infinity && (k[2] > H || k[3] < L)) return { t: k[0], up: k[2] > H, dn: k[3] < L };
    }
    return null;
  }

  // ---------------------------------------------------------------- data: each window's 1-minute candles, fetched once
  const D = { key: '', days: new Map(), busy: false, err: '', gen: 0 };
  const tfOK = () => !!(u.TF[U.tf] && u.TF[U.tf].ms <= HOUR);
  const noVol = () => U.ex === 'fx' && !u.volOK(U.ex, U.sym);
  const keyOf = () => [U.ex, U.sym, ...win(), P.end].join('|');
  const resOf = w => { const d = w.b - w.a; return d <= 26 * HOUR ? '1m' : d <= 6 * DAY ? '5m' : '15m'; };
  function wanted() {   // the days to draw: [d0, …], newest first
    const B = S.bars, n = B.length; if (!n) return [];
    const now = Math.min(u.nowT(), B[n - 1][0] + u.TF[U.tf].ms), out = []; let skipped = 0;
    let lo = B[0][0], hi = now;
    if (P.days === 'all') { const r = RD.chart.timeScale().getVisibleLogicalRange(); if (r) { lo = B[Math.max(0, Math.min(n - 1, Math.floor(r.from)))][0]; hi = Math.min(now, B[Math.max(0, Math.min(n - 1, Math.ceil(r.to)))][0] + u.TF[U.tf].ms); } }
    for (let d0 = Math.floor(hi / DAY) * DAY, k = 0; k < 400 && out.length < (P.days === 'all' ? CAP : 1); d0 -= DAY, k++) {
      if (!weekday(d0)) continue;
      const w = span(d0); if (w.end < lo) break;
      if (w.a + MIN > hi) continue;
      const c = D.days.get(d0);
      if (c && c.done && c.empty) { if (++skipped > 5) break; continue; }   // a holiday: the day before it instead (a feed that is down: stop after a week)
      out.push(d0);
    }
    return out;
  }
  const need = d0 => { const c = D.days.get(d0), w = span(d0); return !c || (c.empty && Date.now() - c.at > 5 * MIN) || (!c.done && c.to < Math.min(w.b, Math.floor(Date.now() / MIN) * MIN) && Date.now() - c.at > 4000); };
  async function load() {
    if (DR) return;
    if (!P.on || !tfOK() || noVol()) return;
    const key = keyOf(); if (key !== D.key) { D.key = key; D.days = new Map(); D.gen++; D.busy = false; D.err = ''; }
    if (D.busy) return;
    const todo = wanted().filter(need); for (const [d0, c] of D.days) if (c.empty && todo.length < 6 && !todo.includes(d0) && need(d0)) todo.push(d0);
    if (!todo.length) return;
    const g = D.gen, sym = U.sym, ex = U.ex; D.busy = true; let i = 0, bad = '';
    const one = async () => {
      while (i < todo.length && g === D.gen) {
        const d0 = todo[i++], w = span(d0), c0 = D.days.get(d0), from = c0 && !c0.empty ? c0.to : w.a, to = Math.min(w.b, Math.floor(Date.now() / MIN) * MIN);
        if (to <= from) continue;
        try {
          const res = resOf(w), ks = (res === '1m' ? (await u.fetchRange(sym, '1m', from, to, ex)).map(k => [k[0], k[1], k[2], k[3], k[4], k[5], MIN])
            : (await u.fetchSpan(sym, from, to, res, ex)).map(k => [k[0], k[1], k[2], k[3], k[4], k[5], k[k.length - 1]])); if (g !== D.gen) return;
          const now = span(d0); if (now.a !== w.a || now.b !== w.b) continue;   // stretched meanwhile
          const all = (c0 && !c0.empty ? c0.ks : []).concat(ks.filter(k => k[0] >= from && k[0] + k[6] <= to)), L = all[all.length - 1];
          const done = (to >= w.b && (Date.now() > w.b + 20 * MIN || (!!L && L[0] + L[6] >= w.b))) || !!sweep(all, w, to);   // a late feed (US30, NAS100) fills in first
          D.days.set(d0, { ks: all, to: done ? w.b : L ? L[0] + L[6] : w.a, done, empty: !all.some(k => k[5] > 0), at: Date.now() });
        } catch (e) { bad = e.message || String(e); if (g === D.gen && !c0) D.days.set(d0, { ks: [], to: w.a, done: false, at: Date.now() + 20000 }); }
      }
    };
    await Promise.all([one(), one(), one()]);
    if (g !== D.gen) return;
    D.busy = false; D.err = bad; RD.req(); if (RD.legend) RD.legend();
    if (wanted().some(need)) soon();
  }
  let tm = 0; const soon = (ms = 120) => { if (!tm) tm = setTimeout(() => { tm = 0; load(); }, ms); };

  // ---------------------------------------------------------------- one day's profile, up to the clock
  function profile(d0) {
    const c = D.key === keyOf() ? D.days.get(d0) : null, w = span(d0), now = u.nowT(), dragging = !!(DR && DR.d0 === d0);
    let ks = c && c.ks.length && !dragging ? c.ks : null, quick = false;
    if (!ks && w.cut && S.bars.length) {   // while it is dragged, and until its own candles are in: the chart's
      const ms = u.TF[U.tf].ms; ks = S.bars.filter(b => b[0] >= w.a && b[0] < w.b).map(b => [b[0], b[1], b[2], b[3], b[4], b[5], ms]); quick = true;
    }
    if (!ks || !ks.length) return null;
    const sw = sweep(ks, w, now), b = sw ? sw.t : w.b;
    let n = 0; while (n < ks.length && ks[n][0] < b && (quick || ks[n][0] + ks[n][6] <= now)) n++;
    if (!n) return null;
    const pk = [n, ks.length, w.a, b, quick, quick ? ks[n - 1][5] : ''].join('|'), box = c && !quick ? c : QK;
    if (box.pk === pk && box.pd === d0) return box.pv;
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < n; i++) { if (ks[i][3] < lo) lo = ks[i][3]; if (ks[i][2] > hi) hi = ks[i][2]; }
    const V = hi > lo ? RD.vpBuild(0, n - 1, lo, hi, ROWS, ks) : null;
    box.pk = pk; box.pd = d0;
    return (box.pv = V && { d0, w: { a: w.a, b, end: w.end, h: w.h, cut: !!w.cut }, sw, lo, hi, n, quick, N: V.N, bw: V.bw, tot: V.tot, max: V.max, up: V.up, dn: V.dn, poc: V.pocP, vah: V.vah, val: V.val, forming: !sw && now < b });
  }
  const QK = {};

  // ---------------------------------------------------------------- drawing
  const T = { dbg: null };   // what the last frame drew (tests)

  // ---------------------------------------------------------------- stretching: a grip on each edge of the newest profile
  const host = RD.box, G = ['a', 'b'].map(k => { const e = document.createElement('div'); e.className = 'ov-grip'; e.hidden = true; e.dataset.ovpGrip = k; e.title = 'Drag to stretch the profile. Double-click: back to where it was'; e.innerHTML = '<i></i>'; host.appendChild(e); return e; });
  const hideGrips = () => { for (const e of G) e.hidden = true; };
  let GQ = null;   // the profile the grips belong to
  function grips(q, x0, x1, W) {
    const free = (RD.TOOL === 'cursor' || RD.TOOL === 'cross') && !RD.PICK; GQ = q;
    const PH = host.clientHeight - RD.chart.timeScale().height(), ya = RD.p2y(q.hi), yb = RD.p2y(q.lo); if (ya == null || yb == null) return hideGrips();
    const mid = Math.max(30, Math.min(PH - 30, (ya + yb) / 2)), hh = Math.max(56, Math.min(PH, yb) - Math.max(0, ya)), top = Math.max(0, Math.min(PH - hh, mid - hh / 2));
    const qt = document.querySelector('.dk-qt'), hr = host.getBoundingClientRect(), qr = qt && !qt.hidden ? qt.getBoundingClientRect() : null;   // the Buy / Sell box lies over the chart
    G.forEach((e, i) => {
      const x = i ? x1 : x0; e.hidden = !free || x < 0 || x > W - 2; if (e.hidden) return;
      let t = top, h = hh, c = hh / 2;
      if (qr && qr.width && x > qr.left - hr.left - 8 && x < qr.right - hr.left + 8) {   // its grip steps clear of the box, above or below it
        const a = qr.top - hr.top, b = qr.bottom - hr.top;
        if (t + c > a - 20 && t + c < b + 20) { if (b + 42 <= PH) { h = Math.max(h, b + 42 - t); c = b + 22 - t; } else { const t2 = Math.min(t, a - 42); h += t - t2; t = t2; c = a - 22 - t; } }
      }
      e.style.transform = `translate(${Math.round(x)}px, ${Math.round(t)}px)`; e.style.height = Math.round(h) + 'px'; e.firstChild.style.top = Math.round(c) + 'px';
    });
  }
  function edgeT(x) {   // the candle boundary nearest to x, as a time
    const B = S.bars, n = B.length, ts = RD.chart.timeScale(), x0 = ts.logicalToCoordinate(0), i = Math.max(0, Math.min(n, Math.round((x - x0) / (ts.options().barSpacing || 6) + 0.5)));
    return i < n ? B[i][0] : B[n - 1][0] + u.TF[U.tf].ms;
  }
  function unstretch(d0) { if (!P.cut || !P.cut[cutKey(d0)]) return false; const c = Object.assign({}, P.cut); delete c[cutKey(d0)]; P.cut = c; D.days.delete(d0); render(); changed(); return true; }
  G.forEach((e, i) => {
    let id = null, moved = false, last = 0, dx = 0, sx = 0;
    const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
    e.addEventListener('pointerdown', ev => {
      if (ev.button || !GQ) return; stop(ev); const q = GQ;
      if (Date.now() - last < 400) { last = 0; if (unstretch(q.d0)) RD.toast('Back to the profile’s own start and end.'); return; }
      last = Date.now(); id = ev.pointerId; moved = false; sx = ev.clientX; e.setPointerCapture(id); e.classList.add('on');
      const r = host.getBoundingClientRect(), t = i ? (q.forming ? Math.min(q.w.b, u.nowT()) : q.w.b) : q.w.a, half = (RD.chart.timeScale().options().barSpacing || 6) / 2; dx = ev.clientX - r.left - (RD.t2x(t) - half);
    });
    e.addEventListener('pointermove', ev => {
      if (id !== ev.pointerId || !GQ) return; stop(ev); if (!moved && Math.abs(ev.clientX - sx) < 3) return;
      const q = GQ, ms = u.TF[U.tf].ms, B = S.bars, end = B[B.length - 1][0] + ms;
      if (!DR) { DR = { d0: q.d0, sym: cutKey(q.d0), a: q.w.a, b: Math.min(q.w.b, end) }; }
      moved = true; const t = edgeT(ev.clientX - host.getBoundingClientRect().left - dx), MAX = 30 * DAY;
      if (i) DR.b = Math.min(DR.a + MAX, Math.max(DR.a + 2 * ms, t)); else DR.a = Math.max(DR.b - MAX, Math.min(DR.b - 2 * ms, t));
      RD.req(); if (RD.legend) RD.legend();
    });
    const drop = (ev, keep) => {
      if (id !== ev.pointerId) return; id = null; e.classList.remove('on'); const d = DR; DR = null; if (!d) return; last = 0;
      if (keep && moved && d.sym === cutKey(d.d0)) {
        const c = Object.assign({}, P.cut, { [d.sym]: [d.a, d.b] }), ks = Object.keys(c); for (const k of ks.slice(0, Math.max(0, ks.length - 60))) delete c[k];
        P.cut = c; D.days.delete(d.d0); render(); changed(); RD.toast(`Profile stretched to ${label(d.a, d.b)} New York. Double-click an edge to undo.`);
      } else { RD.req(); if (RD.legend) RD.legend(); }
    };
    e.addEventListener('pointerup', ev => { ev.stopPropagation(); drop(ev, true); });
    e.addEventListener('pointercancel', ev => drop(ev, false)); e.addEventListener('lostpointercapture', ev => drop(ev, true));
    for (const n of ['dblclick', 'click', 'contextmenu']) e.addEventListener(n, stop);
  });
  const label = (a, b) => { const x = nyT(a), y = nyT(b), one = x.slice(0, 10) === y.slice(0, 10), d = z => `${+z.slice(8, 10)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+z.slice(5, 7) - 1]} `; return one ? `${hm(a)}–${hm(b)}` : `${d(x)}${hm(a)} – ${d(y)}${hm(b)}`; };

  X.draw.push((g, W, z) => {
    if (z === 'top') { T.dbg = []; if (!DR) hideGrips(); }
    if (!P.on || !tfOK() || noVol()) return;
    const days = wanted(); if (z === 'top' && (D.key !== keyOf() || days.some(need))) soon();
    const A = u.hexA, now = u.nowT(), COL = RD.COL, half = (RD.chart.timeScale().options().barSpacing || 6) / 2, tx = t => { const x = RD.t2x(t); return x == null ? null : x - half; };
    days.forEach((d0, ix) => {
      const q = profile(d0); if (!q) return;
      const x0 = tx(q.w.a), xb = tx(q.forming ? Math.max(now, q.w.a + MIN) : q.w.b), xe = tx(Math.min(now, q.w.end)); if (x0 == null || xb == null) return;
      const x1 = Math.max(xb, x0 + 4), xr = Math.min(W, Math.max(x1, xe == null ? x1 : xe)); if (xr < 0 || x0 > W) return;
      if (z === 'bottom') {
        const wm = Math.min(Math.max((x1 - x0) * 0.55, 56), Math.max(360, W * 0.45)), rows = new Map();
        g.fillStyle = A(COL.muted, light() ? 0.05 : 0.06); const yh = RD.p2y(q.hi), yl = RD.p2y(q.lo); if (yh != null && yl != null) g.fillRect(x0, yh, x1 - x0, yl - yh);
        // rows thinner than a pixel share one line, the widest wins: no darker stripes where they overlap
        for (let j = 0; j < q.N; j++) {
          if (!q.tot[j]) continue;
          const ya = RD.p2y(q.lo + (j + 1) * q.bw), yb = RD.p2y(q.lo + j * q.bw); if (ya == null || yb == null) continue;
          const y = Math.round(ya), h = Math.max(1, Math.round(yb) - y), w = wm * q.tot[j] / q.max, inVA = j >= q.dn && j <= q.up, o = rows.get(y);
          if (!o || w > o.w) rows.set(y, { y, h, w, inVA: inVA || !!(o && o.inVA) });
        }
        for (const r of rows.values()) { g.fillStyle = r.inVA ? A(VA(), light() ? 0.3 : 0.36) : A(COL.muted, light() ? 0.26 : 0.3); g.fillRect(x0, r.y, r.w, r.h > 3 ? r.h - 1 : r.h); }
        return;
      }
      const line = (p, a, b, c, lw, dash) => { const y = RD.p2y(p); if (y == null || b <= 0 || a >= W) return null; g.strokeStyle = c; g.lineWidth = lw; g.setLineDash(dash || []); g.beginPath(); g.moveTo(Math.max(0, a), Math.round(y) + 0.5); g.lineTo(Math.min(W, b), Math.round(y) + 0.5); g.stroke(); g.setLineDash([]); return y; };
      const hn = q.w.h && win()[0] === '08:00' ? '8 AM ' : '', HI = hn ? '8 AM high' : 'High', LO = hn ? '8 AM low' : 'Low', wide = ix === 0 || x1 - x0 > 70, L = [[q.vah, 'VAH', VA(), 1.25], [q.poc, 'POC', POC(), 1.75], [q.val, 'VAL', VA(), 1.25]];
      for (const [p, nm, c, lw] of L) {
        line(p, x0, x1, c, lw);
        if (P.carry) line(p, x1, xr, A(c, 0.75), 1, [5, 4]);
      }
      if (P.hl) for (const p of [q.hi, q.lo]) line(p, x0, xr, A(COL.text, 0.5), 1);
      if (wide) {   // names just after the window; ones that would touch step apart
        const tags = L.map(([p, nm, c]) => ({ t: `${nm} ${fp(p)}`, y: RD.p2y(p), c })); if (P.hl) tags.push({ t: `${HI}${q.w.h && now < q.w.h ? ' so far' : ''} ${fp(q.hi)}`, y: (RD.p2y(q.hi) ?? NaN) - 9, c: COL.muted }, { t: `${LO}${q.w.h && now < q.w.h ? ' so far' : ''} ${fp(q.lo)}`, y: (RD.p2y(q.lo) ?? NaN) + 9, c: COL.muted });
        const ok = tags.filter(t => t.y != null && isFinite(t.y)).sort((a, b) => a.y - b.y); for (let i = 1; i < ok.length; i++) if (ok[i].y - ok[i - 1].y < 15) ok[i].y = ok[i - 1].y + 15;
        const xl = Math.max(4, x1 + 5), fits = xl < W - 92; for (const t of ok) RD.label(g, t.t, fits ? xl : W - 4, t.y, t.c, fits ? 'left' : 'right');
      }
      if (ix === 0) grips(q, x0, x1, W);
      T.dbg.push({ a: q.w.a, b: q.w.b, cut: q.w.cut, quick: q.quick, sw: q.sw, d0, x0, x1, xr, poc: q.poc, vah: q.vah, val: q.val, hi: q.hi, lo: q.lo, n: q.n, forming: q.forming });
    });
  });

  const dayName = d0 => new Date(d0).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  if (X.legend) X.legend.push(() => {
    if (!P.on) return '';
    const [f, t] = win(), no = x => `<span class="ss-leg">NY ${esc(P.end === 'time' ? f + '–' + t : f)} profile <em class="ss-why">· ${esc(x)}</em></span>`;
    if (!tfOK()) return no('on 1m–1H charts only');
    if (noVol()) return no('no volume for this market');
    const q = wanted().map(profile).find(Boolean);
    if (!q) return no(D.err ? 'could not load its 1-minute candles, trying again' : D.busy || !D.days.size ? 'loading' : U.ex === 'fx' ? 'no volume from the feed for these hours' : 'no 1-minute candles for these hours');
    const head = 'NY ' + label(q.w.a, q.forming ? Math.min(u.nowT(), q.w.b) : q.w.b), st = q.w.cut ? 'stretched' : q.sw ? `${win()[0] === '08:00' ? '8 AM' : 'first hour'} ${q.sw.up && q.sw.dn ? 'high and low' : q.sw.up ? 'high' : 'low'} swept ${hm(q.sw.t)}` : q.forming ? (q.w.h && u.nowT() >= q.w.h ? 'no sweep yet' : 'so far') : q.w.h ? 'no sweep that day' : '';
    return `<span title="Volume profile of ${esc(head)}, from ${q.n} ${q.quick ? 'of the chart’s candles' : 'candles'}. POC = the price with the most volume, VA = the range holding 70% of it, then the high and low.">${esc(head)} <em>${esc(dayName(q.d0))}${st ? ' · ' + esc(st) : ''}</em> · POC <b style="color:${POC()}">${fp(q.poc)}</b> · VA <b>${fp(q.val)}–${fp(q.vah)}</b>${u.phone() ? '' : ` · range <b>${fp(q.lo)}–${fp(q.hi)}</b>`}</span>`;
  });

  // ---------------------------------------------------------------- the menu section, right under Volume profile
  const box = document.createElement('div'); box.className = 'ss-box ov-box';
  const after = pop.querySelector('.dk-indlearn[data-vpopts]'); if (after) after.after(box); else pop.insertBefore(box, pop.querySelector('p'));
  function render() {
    const [a, b] = win(), seg = (k, v, t) => `<button type="button" data-ovp-${k}="${v}" aria-pressed="${P[k] === v}" class="${P[k] === v ? 'on' : ''}">${t}</button>`, n = Object.keys(P.cut || {}).filter(k => k.startsWith(U.ex + '|' + U.sym + '|')).length;
    box.innerHTML = `<label title="From a Faiz SMC video. Mark the high and low of the 08:00 New York hour; the first candle after 09:00 that trades past one of them is the sweep; the volume profile runs from 08:00 to the candle before it. Purple = the value area (70% of the volume), orange = POC, grey = the rest. Drag an edge on the chart to stretch it. Built from 1-minute candles. Weekdays, 1m–1H charts. Not tested yet: practice, not a signal."><input type="checkbox" data-ovp="on"${P.on ? ' checked' : ''}> New York 8 AM profile</label>
      <div class="ss-opts" data-ovp-opts${P.on ? '' : ' hidden'}>
        <div class="dk-smcall" role="group" aria-label="Where the profile ends" title="At the sweep: the candle before price first trades past the 8 AM hour's high or low, as in the video. Set time: always the same minutes."><span>Ends</span>${seg('end', 'sweep', 'At the sweep')}${seg('end', 'time', 'Set time')}</div>
        <div class="dk-smcall" role="group" aria-label="New York 8 AM profile days"><span>Days</span>${seg('days', 'new', 'Newest')}${seg('days', 'all', 'All on screen')}</div>
        <label class="ss-sub"><input type="checkbox" data-ovp="hl"${P.hl ? ' checked' : ''}> High / low lines until 16:00</label>
        <label class="ss-sub"><input type="checkbox" data-ovp="carry"${P.carry ? ' checked' : ''}> Carry POC and value area too</label>
        <div class="ss-grid"><span>${P.end === 'time' ? 'New York time' : 'Starts, New York time'}</span><input data-ovp-t="from" value="${a}" inputmode="numeric" maxlength="5" aria-label="Profile start, New York time">${P.end === 'time' ? `<input data-ovp-t="to" value="${b}" inputmode="numeric" maxlength="5" aria-label="Profile end, New York time">` : '<span></span>'}</div>
        ${a !== DEF.from || b !== DEF.to ? '<button type="button" class="ss-reset" data-ovp-reset>Back to the usual times</button>' : ''}${n ? `<button type="button" class="ss-reset" data-ovp-uncut>Undo the stretch on ${esc(u.coin(U.sym))}</button>` : ''}
        <p class="ss-hint">Drag either edge on the chart to stretch it.</p>
      </div>`;
  }
  // ---------------------------------------------------------------- its button in the left toolbar, under the range profile's
  const rail = document.querySelector('[data-tools]'), near = rail && rail.querySelector('[data-tool="vrp"]'), btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'dk-tool ov-tool'; btn.dataset.ovpTool = '';
  btn.title = 'New York 8 AM profile: the volume from 08:00 New York until price sweeps the 8 AM hour’s high or low. Click to show or hide it, drag its edges to stretch it; more settings in Indicators'; btn.setAttribute('aria-label', 'New York 8 AM profile');
  btn.innerHTML = '<svg viewBox="0 0 20 12" aria-hidden="true"><path class="g" d="M2 1h5M2 11h4"/><path class="v" d="M2 3.5h10M2 8.5h9"/><path class="p" d="M2 6h16"/></svg><b>NY</b>';
  if (near) near.after(btn);
  function btnUI() { btn.classList.toggle('on', !!P.on); btn.setAttribute('aria-pressed', String(!!P.on)); }
  // switched on from the toolbar: bring the newest profile into view when it is off screen
  let showAt = 0;
  function bring() {
    if (!showAt) return; if (Date.now() - showAt > 15000 || !P.on) { showAt = 0; return; }
    const q = wanted().map(profile).find(Boolean); if (!q) { setTimeout(bring, 300); return; }
    showAt = 0;
    const B = S.bars, ts = RD.chart.timeScale(), r = ts.getVisibleLogicalRange(), ms = u.TF[U.tf].ms; if (!B.length || !r) return;
    if (q.w.a < B[0][0]) { RD.toast('That morning is further back than this chart has loaded: scroll left, or pick 5m.'); return; }
    let i = 0, j = B.length; while (i < j) { const m = (i + j) >> 1; if (B[m][0] + ms <= q.w.a) i = m + 1; else j = m; }
    const e = i + Math.ceil((q.w.b - q.w.a) / ms), w = r.to - r.from;
    if (e > r.from + w * 0.05 && i < r.to - w * 0.05 && i >= r.from) return;
    const from = Math.max(-5, i - w * 0.2); ts.setVisibleLogicalRange({ from, to: from + w });
  }
  btn.addEventListener('click', () => {
    P.on = !P.on; render(); btnUI(); changed();
    if (!P.on) return;
    if (!tfOK()) RD.toast('The New York 8 AM profile shows on 1m to 1H charts.'); else if (noVol()) RD.toast('This market has no volume to build the profile from.');
    else { if (u.TF[U.tf].ms > 15 * MIN) RD.toast('New York 8 AM profile is on. It is short: 5m or 1m shows it best.'); showAt = Date.now(); bring(); }
  });
  btnUI();
  const redraw = () => { RD.req(); if (RD.legend) RD.legend(); };
  const changed = () => { store.set('rd-ovp-v1', P); soon(0); redraw(); };
  X.apply['rd-ovp-v1'] = o => { Object.assign(P, DEF, o); D.key = ''; render(); btnUI(); soon(0); redraw(); };
  box.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.ovp) { P[t.dataset.ovp] = t.checked; if (t.dataset.ovp === 'on') { box.querySelector('[data-ovp-opts]').hidden = !P.on; btnUI(); if (P.on && !tfOK()) RD.toast('The New York 8 AM profile shows on 1m to 1H charts.'); } changed(); return; }
    if (t.dataset.ovpT) {
      const v = t.value.trim().replace(/^(\d):/, '0$1:').replace(/^(\d\d)(\d\d)$/, '$1:$2'), [a, b] = win(), nx = t.dataset.ovpT === 'from' ? [v, b] : [a, v];
      if (P.end !== 'time' && HHMM.test(v) && mins(v) <= 14 * 60 && !good(v, b)) nx[1] = '16:00';
      if (!good(nx[0], nx[1])) { RD.toast(HHMM.test(v) ? 'The end must be at least 10 minutes after the start, on the same day.' : 'Use 24-hour time, like 08:00 or 13:30.', 'down'); t.value = t.dataset.ovpT === 'from' ? a : b; return; }
      [P.from, P.to] = nx; render(); changed();
    }
  });
  box.addEventListener('click', e => {
    const d = e.target.closest('[data-ovp-days]'), en = e.target.closest('[data-ovp-end]');
    const later = () => setTimeout(render, 0);
    if (d) { P.days = d.dataset.ovpDays; later(); changed(); }
    else if (en) { P.end = en.dataset.ovpEnd; later(); changed(); }
    else if (e.target.closest('[data-ovp-uncut]')) { const c = Object.assign({}, P.cut); for (const k in c) if (k.startsWith(U.ex + '|' + U.sym + '|')) { D.days.delete(+k.split('|')[2]); delete c[k]; } P.cut = c; later(); changed(); }
    else if (e.target.closest('[data-ovp-reset]')) { P.from = DEF.from; P.to = DEF.to; later(); changed(); }
  });
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-ovp-t]')) e.target.blur(); });
  render();
  RD.on('load', () => { render(); if (P.on) { soon(0); RD.req(); } });
  setInterval(() => { if (P.on && !document.hidden) { soon(0); if (RD.legend) RD.legend(); } }, 15000);
  if (P.on) soon(300);
  window.__rdOvp = { bring, P, D, T, wanted, profile, span, load };   // for tests
})();
