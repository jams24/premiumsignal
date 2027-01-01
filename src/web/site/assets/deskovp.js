/* ReplayDesk · New York open profile (Indicators → New York open profile): the volume profile of 08:00–09:30 New York, the
   90 minutes before the US stock open (Faiz SMC video, 1 Jan 2027: "can we have another volume profile like this?").
   Drawn from 08:00 to the right: the value area (the 70% of the volume around the fullest price) purple, the rest grey, POC
   orange, VAH / VAL purple lines; the window's high and low run on to 16:00 New York, the levels price sweeps or breaks after
   the open. Always built from 1-minute candles (100 rows), so the numbers are the same on every timeframe; weekdays only,
   1m–1H charts. Only candles closed by the clock count: in a replay, or before 09:30, it is the profile so far.
   The two times are on New York's clock (summer time included) and can be changed. Settings: rd-ovp-v1. */
(function () {
  'use strict';
  const RD = window.__rd, pop = document.querySelector('[data-indpop]');
  if (!RD || !pop || !RD.vpBuild) return;
  const { U, S } = RD, u = RD.util, X = RD.ext, store = RD.store;
  const { esc, fp, MIN, HOUR, DAY } = u;
  const ROWS = 100, CAP = 30, DEF = { on: false, from: '08:00', to: '09:30', days: 'new', hl: true, carry: false };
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
  const span = d0 => { const [a, b] = win(), t1 = at(d0, mins(b)); return { a: at(d0, mins(a)), b: t1, end: Math.max(at(d0, 16 * 60), t1 + HOUR) }; };   // d0 = the New York date, as its UTC midnight

  // ---------------------------------------------------------------- data: each window's 1-minute candles, fetched once
  const D = { key: '', days: new Map(), busy: false, err: '', gen: 0 };
  const tfOK = () => !!(u.TF[U.tf] && u.TF[U.tf].ms <= HOUR);
  const noVol = () => U.ex === 'fx' && !u.volOK(U.ex, U.sym);
  const keyOf = () => [U.ex, U.sym, ...win()].join('|');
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
          const ks = await u.fetchRange(sym, '1m', from, to, ex); if (g !== D.gen) return;
          const all = (c0 && !c0.empty ? c0.ks : []).concat(ks.filter(k => k[0] >= from && k[0] + MIN <= to));
          const done = to >= w.b && (Date.now() > w.b + 20 * MIN || (all.length > 0 && all[all.length - 1][0] + MIN >= w.b));   // a late feed (US30, NAS100) fills in first
          D.days.set(d0, { ks: all, to: done ? w.b : all.length ? all[all.length - 1][0] + MIN : w.a, done, empty: !all.some(k => k[5] > 0), at: Date.now() });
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
    const c = D.key === keyOf() ? D.days.get(d0) : null; if (!c || !c.ks.length) return null;
    const w = span(d0), now = u.nowT(); let n = c.ks.length; while (n && c.ks[n - 1][0] + MIN > now) n--;
    if (!n) return null;
    if (c.pk === n + '|' + c.ks.length) return c.pv;
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < n; i++) { if (c.ks[i][3] < lo) lo = c.ks[i][3]; if (c.ks[i][2] > hi) hi = c.ks[i][2]; }
    const V = hi > lo ? RD.vpBuild(0, n - 1, lo, hi, ROWS, c.ks) : null;
    c.pk = n + '|' + c.ks.length;
    return (c.pv = V && { d0, w, lo, hi, n, N: V.N, bw: V.bw, tot: V.tot, max: V.max, up: V.up, dn: V.dn, poc: V.pocP, vah: V.vah, val: V.val, forming: now < w.b });
  }

  // ---------------------------------------------------------------- drawing
  const T = { dbg: null };   // what the last frame drew (tests)
  X.draw.push((g, W, z) => {
    if (z === 'top') T.dbg = [];
    if (!P.on || !tfOK() || noVol()) return;
    const days = wanted(); if (z === 'top' && (D.key !== keyOf() || days.some(need))) soon();
    const A = u.hexA, now = u.nowT(), COL = RD.COL;
    days.forEach((d0, ix) => {
      const q = profile(d0); if (!q) return;
      const x0 = RD.t2x(q.w.a), xb = RD.t2x(q.forming ? Math.max(now, q.w.a + MIN) : q.w.b), xe = RD.t2x(Math.min(now, q.w.end)); if (x0 == null || xb == null) return;
      const x1 = Math.max(xb, x0 + 4), xr = Math.min(W, Math.max(x1, xe == null ? x1 : xe)); if (xr < 0 || x0 > W) return;
      if (z === 'bottom') {
        const wm = Math.min(Math.max((RD.t2x(q.w.b) - x0) * 0.55, 56), 360), rows = new Map();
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
      const wide = ix === 0 || (RD.t2x(q.w.b) - x0) > 70, L = [[q.vah, 'VAH', VA(), 1.25], [q.poc, 'POC', POC(), 1.75], [q.val, 'VAL', VA(), 1.25]];
      for (const [p, nm, c, lw] of L) {
        line(p, x0, x1, c, lw);
        if (P.carry) line(p, x1, xr, A(c, 0.75), 1, [5, 4]);
      }
      if (P.hl) for (const p of [q.hi, q.lo]) line(p, x0, xr, A(COL.text, 0.5), 1);
      if (wide) {   // names just after the window; ones that would touch step apart
        const tags = L.map(([p, nm, c]) => ({ t: `${nm} ${fp(p)}`, y: RD.p2y(p), c })); if (P.hl) tags.push({ t: `${q.forming ? 'High so far' : 'High'} ${fp(q.hi)}`, y: (RD.p2y(q.hi) ?? NaN) - 9, c: COL.muted }, { t: `${q.forming ? 'Low so far' : 'Low'} ${fp(q.lo)}`, y: (RD.p2y(q.lo) ?? NaN) + 9, c: COL.muted });
        const ok = tags.filter(t => t.y != null && isFinite(t.y)).sort((a, b) => a.y - b.y); for (let i = 1; i < ok.length; i++) if (ok[i].y - ok[i - 1].y < 15) ok[i].y = ok[i - 1].y + 15;
        const xl = Math.max(4, x1 + 5), fits = xl < W - 92; for (const t of ok) RD.label(g, t.t, fits ? xl : W - 4, t.y, t.c, fits ? 'left' : 'right');
      }
      T.dbg.push({ d0, x0, x1, xr, poc: q.poc, vah: q.vah, val: q.val, hi: q.hi, lo: q.lo, n: q.n, forming: q.forming });
    });
  });

  const dayName = d0 => new Date(d0).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  if (X.legend) X.legend.push(() => {
    if (!P.on) return '';
    const [a, b] = win(), head = `NY ${a}–${b}`, no = t => `<span class="ss-leg">${esc(head)} profile <em class="ss-why">· ${esc(t)}</em></span>`;
    if (!tfOK()) return no('on 1m–1H charts only');
    if (noVol()) return no('no volume for this market');
    const q = wanted().map(profile).find(Boolean);
    if (!q) return no(D.err ? 'could not load its 1-minute candles, trying again' : D.busy || !D.days.size ? 'loading' : U.ex === 'fx' ? 'no volume from the feed for these hours' : 'no 1-minute candles for these hours');
    return `<span title="Volume profile of ${esc(a)}–${esc(b)} New York, from ${q.n} one-minute candles. POC = the price with the most volume, VA = the range holding 70% of it, then the window's low and high.">${esc(head)} <em>${esc(dayName(q.d0))}${q.forming ? ', so far' : ''}</em> · POC <b style="color:${POC()}">${fp(q.poc)}</b> · VA <b>${fp(q.val)}–${fp(q.vah)}</b>${u.phone() ? '' : ` · range <b>${fp(q.lo)}–${fp(q.hi)}</b>`}</span>`;
  });

  // ---------------------------------------------------------------- the menu section, right under Volume profile
  const box = document.createElement('div'); box.className = 'ss-box ov-box';
  const after = pop.querySelector('.dk-indlearn[data-vpopts]'); if (after) after.after(box); else pop.insertBefore(box, pop.querySelector('p'));
  function render() {
    const [a, b] = win(), dayBtn = (v, t) => `<button type="button" data-ovp-days="${v}" aria-pressed="${P.days === v}" class="${P.days === v ? 'on' : ''}">${t}</button>`;
    box.innerHTML = `<label title="The volume profile of the 90 minutes before the US stock open, 08:00–09:30 New York. Purple = the value area (70% of the volume), orange = POC, the price with the most volume, grey = the rest. Its high and low run on to 16:00 New York. Built from 1-minute candles, so the numbers are the same on every timeframe. Weekdays, 1m–1H charts. Not tested yet: practice, not a signal."><input type="checkbox" data-ovp="on"${P.on ? ' checked' : ''}> New York open profile (${a}–${b})</label>
      <div class="ss-opts" data-ovp-opts${P.on ? '' : ' hidden'}>
        <div class="dk-smcall" role="group" aria-label="New York open profile days"><span>Days</span>${dayBtn('new', 'Newest')}${dayBtn('all', 'All on screen')}</div>
        <label class="ss-sub"><input type="checkbox" data-ovp="hl"${P.hl ? ' checked' : ''}> High / low lines until 16:00</label>
        <label class="ss-sub"><input type="checkbox" data-ovp="carry"${P.carry ? ' checked' : ''}> Carry POC and value area too</label>
        <div class="ss-grid"><span>New York time</span><input data-ovp-t="from" value="${a}" inputmode="numeric" maxlength="5" aria-label="Profile start, New York time"><input data-ovp-t="to" value="${b}" inputmode="numeric" maxlength="5" aria-label="Profile end, New York time"></div>
        ${a !== DEF.from || b !== DEF.to ? '<button type="button" class="ss-reset" data-ovp-reset>Back to 08:00–09:30</button>' : ''}
      </div>`;
  }
  // ---------------------------------------------------------------- its button in the left toolbar, under the range profile's
  const rail = document.querySelector('[data-tools]'), near = rail && rail.querySelector('[data-tool="vrp"]'), btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'dk-tool ov-tool'; btn.dataset.ovpTool = '';
  btn.title = 'New York open profile: the volume profile of 08:00–09:30 New York, the 90 minutes before the US stock open. Click to show or hide it; days, lines and times are in Indicators'; btn.setAttribute('aria-label', 'New York open profile');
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
    if (!tfOK()) RD.toast('The New York open profile shows on 1m to 1H charts.'); else if (noVol()) RD.toast('This market has no volume to build the profile from.');
    else { if (u.TF[U.tf].ms > 15 * MIN) RD.toast('New York open profile is on. It is only 90 minutes wide: 5m or 1m shows it best.'); showAt = Date.now(); bring(); }
  });
  btnUI();
  const redraw = () => { RD.req(); if (RD.legend) RD.legend(); };
  const changed = () => { store.set('rd-ovp-v1', P); soon(0); redraw(); };
  X.apply['rd-ovp-v1'] = o => { Object.assign(P, DEF, o); render(); btnUI(); soon(0); redraw(); };
  box.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.ovp) { P[t.dataset.ovp] = t.checked; if (t.dataset.ovp === 'on') { box.querySelector('[data-ovp-opts]').hidden = !P.on; btnUI(); if (P.on && !tfOK()) RD.toast('The New York open profile shows on 1m to 1H charts.'); } changed(); return; }
    if (t.dataset.ovpT) {
      const v = t.value.trim().replace(/^(\d):/, '0$1:').replace(/^(\d\d)(\d\d)$/, '$1:$2'), [a, b] = win(), nx = t.dataset.ovpT === 'from' ? [v, b] : [a, v];
      if (!good(nx[0], nx[1])) { RD.toast(HHMM.test(v) ? 'The end must be at least 10 minutes after the start, on the same day.' : 'Use 24-hour time, like 08:00 or 13:30.', 'down'); t.value = t.dataset.ovpT === 'from' ? a : b; return; }
      [P.from, P.to] = nx; render(); changed();
    }
  });
  box.addEventListener('click', e => {
    const d = e.target.closest('[data-ovp-days]');
    if (d) { P.days = d.dataset.ovpDays; render(); changed(); }
    else if (e.target.closest('[data-ovp-reset]')) { P.from = DEF.from; P.to = DEF.to; render(); changed(); }
  });
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-ovp-t]')) e.target.blur(); });
  render();
  RD.on('load', () => { if (P.on) { soon(0); RD.req(); } });
  setInterval(() => { if (P.on && !document.hidden) { soon(0); if (RD.legend) RD.legend(); } }, 15000);
  if (P.on) soon(300);
  window.__rdOvp = { bring, P, D, T, wanted, profile, span, load };   // for tests
})();
