/* ReplayDesk · Directional bias (Indicators → Directional bias): a corner table like the one in Lewis Kelly's videos.
     DIRECTIONAL BIAS — weekly and daily, from the last CLOSED candle against the one before it ("candle range theory"):
       close above the previous high          → Bullish  "Close > Prev W High"   (continuation)
       close below the previous low           → Bearish  "Close < Prev W Low"
       wick above the previous high, close back inside (low held)  → Bearish  "Swept Prev W High"   (reversal)
       wick below the previous low, close back inside (high held)  → Bullish  "Swept Prev W Low"
       inside the previous candle, or both sides taken             → ----     no clear read
     MARKET STRUCTURE — 4H, 15m and 1m: the direction of the last break of structure on closed candles (the desk's own
     SMC engine, the same CHoCH / BOS ticks the chart draws, last 500 candles) and its stage:
       Shift            the last break was a CHoCH: the direction just flipped, no BOS the new way yet
       Confirmed Shift  one BOS the new way after the CHoCH
       Continuation     two or more BOS the new way (or no CHoCH in the window: the trend has run all along)
     His way of using it (video 2 Dec 2026): weekly + daily give the bias, 4H and 15m agree with it, then he waits in
     London / New York for price to take a high (shorts) and for the 1m to shift his way before entering. The last row
     says whether the four higher reads line up and whether the 1m has turned with them.
   Days are UTC and weeks start Monday, like the desk's 1D / 1W charts. In a replay only candles that had closed by the
   replay clock are read, so the table never sees ahead. On a phone it is one line in the legend.
   His indicator is not public: this is the desk's version of the rules he states. Settings in this browser: rd-bias-v1. */
(function () {
  'use strict';
  const RD = window.__rd;
  const pop = document.querySelector('[data-indpop]');
  const box = document.querySelector('[data-chart]');
  if (!RD || !pop || !box) return;
  const { U, R } = RD, u = RD.util, X = RD.ext, store = RD.store;
  const { esc, MIN } = u;

  const BIAS = [{ tf: '1W', name: 'Weekly', L: 'W' }, { tf: '1D', name: 'Daily', L: 'D' }];
  const STR = [{ tf: '4H', name: 'H4' }, { tf: '15m', name: '15M' }, { tf: '1m', name: '1M' }];
  const ALL = BIAS.map(b => b.tf).concat(STR.map(s => s.tf));
  const P = Object.assign({ on: false, pos: 'tr' }, store.get('rd-bias-v1', null) || {});
  if (!['tr', 'br'].includes(P.pos)) P.pos = 'tr';
  const save = () => store.set('rd-bias-v1', P);

  // ---------------------------------------------------------------- candles per timeframe (cached; a replay reads up to the clock only)
  const C = {};   // tf → { key, ks, busy, err, at, atEnd, atStart }
  const STRN = 500, LIMIT = 1000;   // structure: the last 500 closed candles, like the chart's "Recent" CHoCH / BOS
  const need = tf => (BIAS.some(b => b.tf === tf) ? 3 : STRN + 1);
  const keyNow = () => `${U.ex}|${U.sym}|${R.on ? 'r' : 'l'}`;
  const closedBy = (ks, ms, t) => { let j = ks.length - 1; while (j >= 0 && ks[j][0] + ms > t) j--; return j + 1; };   // how many had closed by t
  async function load(tf, t) {
    const ms = u.TF[tf].ms, c = C[tf] || (C[tf] = {}), key = keyNow();
    if (c.busy) return;
    if (c.key === key && c.err && Date.now() - c.at < 30e3) return;   // failed just now: try again in 30 s, not every tick
    if (c.key === key && c.ks && c.ks.length) {
      const before = closedBy(c.ks, ms, t);
      const fresh = R.on
        ? (t < c.ks[c.ks.length - 1][0] + ms || c.atEnd) && (before >= need(tf) || c.atStart)
        : u.bucket(Date.now(), tf) === u.bucket(c.at - 3000, tf) && Date.now() - c.at < 10 * MIN;   // live: once per new candle (3 s for the exchange to settle it)
      if (fresh && before) return;
    }
    c.busy = true;
    const now = Date.now();
    try {
      let got;
      if (R.on) {   // reach past the clock so playing on doesn't ask again every step, keeping enough candles before it
        const end = Math.min(now, t + Math.min(LIMIT - need(tf) - 20, Math.max(150, Math.ceil(40 * u.TF[U.tf].ms / ms))) * ms);
        got = await u.api(U.ex).klines(U.sym, tf, { end, limit: LIMIT });
        c.atEnd = end >= now - ms; c.atStart = got.length < LIMIT;
      } else { got = await u.api(U.ex).klines(U.sym, tf, { limit: LIMIT }); c.atEnd = true; c.atStart = got.length < LIMIT; }
      if (key !== keyNow()) return;
      Object.assign(c, { key, ks: (got || []).map(k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[5] || 0]), at: now, err: null });
    } catch (e) { Object.assign(c, { key, ks: c.key === key ? c.ks : null, at: now, err: e.message || 'no data' }); } finally { c.busy = false; }
    sched();
  }

  // ---------------------------------------------------------------- the reads
  function biasRow(b, t) {
    const c = C[b.tf], ms = u.TF[b.tf].ms;
    if (!c || c.key !== keyNow() || !c.ks) return { ...b, v: null, ctx: c && c.err ? 'no data' : '…' };
    const n = closedBy(c.ks, ms, t);
    if (n < 2) return { ...b, v: null, ctx: 'too new' };
    const A = c.ks[n - 2], B = c.ks[n - 1], L = b.L;
    const upH = B[2] > A[2], dnL = B[3] < A[3];
    let v = 0, ctx;
    if (B[4] > A[2]) { v = 1; ctx = `Close > Prev ${L} High`; }
    else if (B[4] < A[3]) { v = -1; ctx = `Close < Prev ${L} Low`; }
    else if (upH && !dnL) { v = -1; ctx = `Swept Prev ${L} High`; }
    else if (dnL && !upH) { v = 1; ctx = `Swept Prev ${L} Low`; }
    else ctx = upH ? 'Swept Both Sides' : `Inside Prev ${L}`;
    return { ...b, v, ctx, k: B, prev: A };
  }
  function strRow(s, t) {
    const c = C[s.tf], ms = u.TF[s.tf].ms;
    if (!c || c.key !== keyNow() || !c.ks) return { ...s, v: null, stage: c && c.err ? 'no data' : '…' };
    if (!window.SMC) return { ...s, v: null, stage: 'SMC did not load' };
    const n = closedBy(c.ks, ms, t);
    const closed = c.ks.slice(Math.max(0, n - STRN), n);
    if (closed.length < 12) return { ...s, v: null, stage: 'too new' };
    const l = closed[closed.length - 1], base = closed.concat([[l[0] + ms, l[4], l[4], l[4], l[4], 0]]);   // closes the last real candle
    let A;
    try { A = window.SMC.analyze(base, base.length - 1, { tf: ms }); } catch (e) { return { ...s, v: null, stage: 'error' }; }
    const br = A.breaks;
    if (!br.length) return { ...s, v: 0, stage: 'No Break Yet' };
    const last = br[br.length - 1];
    let j = br.length - 1; while (j >= 0 && br[j].kind !== 'CHoCH') j--;
    const since = br.length - 1 - j;   // BOS the new way after the last CHoCH
    const stage = j < 0 || since >= 2 ? 'Continuation' : since === 1 ? 'Confirmed Shift' : 'Shift';
    return { ...s, v: last.dir, stage, last, choch: j >= 0 ? br[j] : null };
  }
  // his checklist: the four higher reads (W, D, 4H, 15m) point one way — at least three with a read, none against —
  // then the entry waits for the 1m to shift that way
  function lineup(bias, str) {
    const hi = [bias[0].v, bias[1].v, str[0].v, str[1].v];
    if (hi.some(v => v == null)) return { side: null, txt: '…' };
    const ups = hi.filter(v => v === 1).length, dns = hi.filter(v => v === -1).length;
    const side = ups >= 3 && !dns ? 1 : dns >= 3 && !ups ? -1 : 0;
    if (!side) return { side: 0, txt: 'Mixed · no clear bias' };
    const m = str[2];
    const trig = m.v === side ? (m.stage === 'Continuation' ? '1M with it' : '1M shifted') : m.v == null ? '1M …' : 'wait for 1M shift';
    return { side, txt: `${side === 1 ? 'Longs ▲' : 'Shorts ▼'} · ${trig}`, with: m.v === side };
  }
  function read() {
    const t = u.nowT();
    const bias = BIAS.map(b => biasRow(b, t)), str = STR.map(s => strRow(s, t));
    return { t, bias, str, all: lineup(bias, str) };
  }

  // ---------------------------------------------------------------- drawing
  const el = document.createElement('div');
  el.className = 'tt db'; el.hidden = true; el.setAttribute('aria-label', 'Directional bias');
  box.appendChild(el);
  const word = v => (v === 1 ? 'Bullish' : v === -1 ? 'Bearish' : '----');
  const cls = v => (v === 1 ? 'up' : v === -1 ? 'down' : 'n');
  function place() {
    let w = 0, h = 0;
    try { w = RD.chart.priceScale('right').width(); h = RD.chart.timeScale().height(); } catch (e) { /* not drawn yet */ }
    // the Trend table in the same corner: sit beside it, further in from the price axis
    const tt = RD.trendTable, tel = box.querySelector('.tt:not(.db)');
    const beside = tt && tt.P && tt.P.on && tt.P.pos === P.pos && tel && !tel.hidden ? tel.offsetWidth + 8 : 0;
    el.style.right = (w + 8 + beside) + 'px';
    if (P.pos === 'br') { el.style.top = ''; el.style.bottom = (h + 8) + 'px'; } else { el.style.bottom = ''; el.style.top = '8px'; }
  }
  let last = '';
  function render() {
    const show = P.on && !u.phone() && !!U.sym;
    el.hidden = !show;
    if (!show) { last = ''; return; }
    const d = read(), tfNow = U.tf;
    const cell = (v, wait) => `<b class="tt-c ${v == null ? 'n' : cls(v)}">${v == null ? (wait ? '…' : '—') : word(v)}</b>`;
    const html = `<div class="tt-h">Directional bias${R.on ? ' · replay' : ''}</div>` +
      `<div class="tt-r db-th"><span>TF</span><span>Direction</span><span>Context</span></div>` +
      d.bias.map(r => `<div class="tt-r${r.tf === tfNow ? ' cur' : ''}"><span>${r.name}</span>${cell(r.v, r.ctx === '…')}<i class="db-x">${esc(r.ctx)}</i></div>`).join('') +
      `<div class="tt-h db-h2">Market structure</div>` +
      `<div class="tt-r db-th"><span>TF</span><span>Direction</span><span>Stage</span></div>` +
      d.str.map(r => `<div class="tt-r${r.tf === tfNow ? ' cur' : ''}"><span>${r.name}</span>${cell(r.v === 0 ? null : r.v, r.stage === '…')}<i class="db-x">${esc(r.stage)}</i></div>`).join('') +
      `<div class="db-f ${d.all.side == null ? 'n' : cls(d.all.side)}${d.all.with ? ' on' : ''}">${esc(d.all.txt)}</div>`;
    if (html !== last) { el.innerHTML = html; last = html; }
    place();
  }
  // phone: one line in the legend instead of a table over the candles
  if (X.legend) X.legend.push(() => {
    if (!P.on || !u.phone()) return '';
    const d = read();
    const a = v => (v === 1 ? '<b class="up">▲</b>' : v === -1 ? '<b class="down">▼</b>' : v === 0 ? '<b class="muted">–</b>' : '<b class="muted">…</b>');
    return `<span class="tt-leg" title="Directional bias">Bias ${d.bias.map(r => `${r.L} ${a(r.v)}`).join(' ')} · ${d.str.map(r => `${r.name} ${a(r.v)}`).join(' ')}${d.all.side ? ' · <em>' + esc(d.all.txt) + '</em>' : ''}</span>`;
  });

  // ---------------------------------------------------------------- when to read again
  let q = null, lastLeg = '';
  function sched() {
    if (q) return;
    q = setTimeout(() => {
      q = null;
      if (!P.on) { render(); return; }
      const t = u.nowT();
      for (const tf of ALL) load(tf, t);
      render();
      if (u.phone()) { const d = read(), k = JSON.stringify([d.bias.map(r => r.v), d.str.map(r => r.v), d.all.txt]); if (k !== lastLeg) { lastLeg = k; RD.legend(); } }
    }, R.on && R.playing ? 300 : 120);
  }
  const reset = () => { for (const k in C) delete C[k]; last = ''; sched(); };
  RD.on('load', reset);
  RD.on('sym', reset);
  RD.on('mode', reset);
  RD.on('bars', sched);
  RD.on('theme', () => { last = ''; sched(); });
  let tickAt = 0;
  RD.on('tick', () => { if (P.on && Date.now() - tickAt > 2000) { tickAt = Date.now(); sched(); } });
  setInterval(() => { if (P.on && !document.hidden && !R.on) sched(); }, 15e3);   // live: a new 1m candle closes every minute
  window.addEventListener('resize', () => { if (P.on) place(); });
  RD.chart.timeScale().subscribeSizeChange && RD.chart.timeScale().subscribeSizeChange(() => { if (P.on) place(); });

  // ---------------------------------------------------------------- the menu section (inside Indicators, after the Trend table)
  const menu = document.createElement('div');
  menu.className = 'tt-box db-box';
  const tbox = pop.querySelector('.tt-box'), note = pop.querySelector(':scope > p');
  if (tbox) tbox.after(document.createElement('hr'), menu);
  else { pop.insertBefore(document.createElement('hr'), note); pop.insertBefore(menu, note); }
  function menuHtml() {
    const btn = (v, txt) => `<button type="button" data-db-pos="${v}" aria-pressed="${P.pos === v}"${P.pos === v ? ' class="on"' : ''}>${txt}</button>`;
    menu.innerHTML = `<label title="Lewis Kelly's corner table: weekly + daily candle bias and 4H / 15m / 1m market structure"><input type="checkbox" data-db-on${P.on ? ' checked' : ''}><span>Directional bias<small class="tt-lab">Weekly · Daily bias · 4H · 15m · 1m structure</small></span></label>
      <div class="tt-opts" data-db-opts${P.on ? '' : ' hidden'}>
        <div class="tt-cap">Corner</div><div class="dk-smcall" role="group" aria-label="Corner">${btn('tr', 'Top right')}${btn('br', 'Bottom right')}</div>
        <p class="ss-hint"><b>Bias</b> (last closed week / day against the one before): close above its high = Bullish, below its low = Bearish; a wick past the high (low) that closes back inside = Bearish (Bullish) — "swept"; inside or both sides taken = no clear read. <b>Structure</b>: the last close through a swing high / low on closed candles (the chart's CHoCH / BOS). Stage: <i>Shift</i> = a CHoCH, the direction just flipped · <i>Confirmed Shift</i> = one BOS the new way since · <i>Continuation</i> = two or more. <b>Bottom row</b> = his checklist: weekly, daily, 4H and 15m agree, then he waits for price to take a high (low) in London / New York and the 1m to shift his way. UTC days, weeks from Monday; follows the replay clock. His own indicator isn't public — this is the desk's version of the rules he says. In our tests (24 Nov, 7 Dec) the daily / weekly bias was right no more often than chance on EURUSD, GBPUSD and crypto. Practice read, not a signal.</p>
      </div>`;
  }
  menuHtml();
  X.apply['rd-bias-v1'] = o => { Object.assign(P, o); if (!['tr', 'br'].includes(P.pos)) P.pos = 'tr'; menuHtml(); last = ''; lastLeg = ''; sched(); RD.legend(); };
  const changed = () => { save(); last = ''; lastLeg = ''; sched(); RD.legend(); };
  menu.addEventListener('change', e => {
    if (e.target.matches('[data-db-on]')) { P.on = e.target.checked; menu.querySelector('[data-db-opts]').hidden = !P.on; changed(); }
  });
  menu.addEventListener('click', e => {
    const b = e.target.closest('[data-db-pos]'); if (!b) return;
    P.pos = b.dataset.dbPos;
    menu.querySelectorAll('[data-db-pos]').forEach(x => { const on = x.dataset.dbPos === P.pos; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
    changed();
  });
  RD.dirBias = { read, P, render, C, biasRow, strRow, lineup };   // for tests and the curious
  if (P.on) sched();
})();
