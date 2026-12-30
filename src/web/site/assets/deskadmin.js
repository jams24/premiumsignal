/* ReplayDesk admin layer (/app, admins only; loads after desk.js and uses its window.__rd handles).
   Real trades go through the bot with the same endpoints and bot functions as the classic Simulator's Real ticket
   (src/web/tradeApi.js → telegramBot webTrade: the /long · /short panel builder, executeManual, the /mpositions buttons):
   - Real tab: the order ticket; the bot previews its exact order as you type (places nothing), you review it in a dialog
     and confirm; or send it to the Telegram panel and tap ✅ there
   - Real bottom tab + chart: the bot's live positions and limit orders; stop / TP / limit lines can be dragged, every
     change is confirmed in a dialog first; close, breakeven, take 25/50/75 %, cancel
   - Signals tab: recent pump signals and the bot's trades — open the chart, or replay from the signal / entry
   - Positioning card: funding, whales vs retail, open interest for the coin on the chart
   Every write carries a one-time request id (a double click is refused by the server) and the bot reports it in Telegram. */
(() => {
  'use strict';
  const RD = window.__rd, rx = document.querySelector('[data-rx]');
  if (!RD || !rx) return;
  const { fp, money, pct, esc, coin, tshort, num, ic, phone } = RD.util;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const MIN = 60e3, DAY = 864e5;
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };
  const base = s => String(s || '').toUpperCase().replace(/USDT$/, '');
  const pair = s => base(s) + 'USDT';
  const exOf = e => (/bybit/i.test(e || '') ? 'bybit' : 'binance');
  const onChart = s => pair(s) === RD.U.sym;
  const sgn = v => money(v, true);
  const ago = t => { const m = Math.round((Date.now() - t) / MIN); return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm ago' : Math.floor(m / 1440) + 'd ago'; };
  const age = t => { const m = Math.max(0, Math.round((Date.now() - t) / MIN)); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : Math.floor(m / 1440) + 'd ' + (Math.floor(m / 60) % 24) + 'h'; };
  // prices from the bot: the chart's precision for the coin on the chart, otherwise by size
  const fmtP = v => { if (v == null || !isFinite(v)) return '—'; const d = Math.max(2, Math.min(8, 4 - Math.floor(Math.log10(Math.abs(+v) || 1)))); return (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: d }); };
  const px = (v, sym) => (sym && onChart(sym) ? fp(v) : fmtP(v));
  const mv = (dir, entry, v) => (dir === 'long' ? v - entry : entry - v) / entry;   // move in our favour, as a fraction
  const fromE = (v, e) => pct((v / e - 1) * 100);
  const nonce = () => { const a = new Uint8Array(12); crypto.getRandomValues(a); return Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); };
  const firstLines = t => String(t || '').split('\n').filter(Boolean).slice(0, 2).join(' · ').slice(0, 220);

  // ------------------------------------------------------------------ the bot's API (same origin, admin session)
  async function call(path, body, ms = 20000) {
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: ac.signal,
        headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
      let j = null; try { j = await r.json(); } catch (e) { /* not json */ }
      if (!r.ok) {
        const er = new Error((j && (j.error || (j.errors && j.errors[0]))) || (r.status === 401 ? 'Your admin session ended — sign in again.' : 'HTTP ' + r.status));
        er.status = r.status; er.data = j; throw er;
      }
      return j || {};
    } catch (e) {
      if (e.name === 'AbortError') { const er = new Error('The bot did not answer in time. Check Telegram before you try again — it may have gone through.'); er.timeout = true; throw er; }
      throw e;
    } finally { clearTimeout(to); }
  }

  // a write with a fresh request id. The server spaces writes 2 s apart (Telegram panels 3 s) and refuses a too-early one
  // before it does anything, so that refusal is retried once, with a new id, after the gap.
  async function write(path, b, ms) {
    try { return await call(path, Object.assign({}, b, { nonce: nonce() }), ms); } catch (e) {
      if (e.status !== 429) throw e;
      await new Promise(r => setTimeout(r, 3100));
      return call(path, Object.assign({}, b, { nonce: nonce() }), ms);
    }
  }

  // ------------------------------------------------------------------ confirm dialog (every real-money write goes through it)
  const xm = $('[data-xmodal]'), xb = $('[data-xbox]');
  let XC = null;
  // o: { title, tone: up|down|warn, html, ok (button label; none = information only), run: async () => message, after(), cancel() }
  function ask(o) {
    XC = o; o.busy = false; o.done = false;
    xb.innerHTML = `<div class="xh ${o.tone || ''}"><h2>${o.title}</h2><button type="button" class="dk-ib" data-act="close-modal" aria-label="Close">${ic('x')}</button></div>
      <div class="xbody">${o.html}</div><p class="xerr" data-xerr role="alert" hidden></p>
      <div class="xbtns"><button type="button" class="btn btn-ghost" data-xno>${o.ok ? 'Cancel' : 'Close'}</button>${o.ok ? `<button type="button" class="xgo ${o.tone || ''}" data-xok>${o.ok}</button>` : ''}</div>`;
    RD.openModal(xm);
    const no = xb.querySelector('[data-xno]'); if (no) no.focus();   // never the confirm button: Enter must not place an order
  }
  new MutationObserver(() => {   // closed with Cancel, Esc or the backdrop: undo what the dialog was about (a dragged line)
    if (xm.hidden && XC && !XC.done && !XC.busy) { const c = XC; XC = null; if (c.cancel) c.cancel(); }
  }).observe(xm, { attributes: true, attributeFilter: ['hidden'] });
  // the review's size row: typing waits a moment, Enter / leaving the field / a leverage chip asks the bot at once
  xb.addEventListener('input', e => { if (e.target.closest('[data-xs]') && XC && XC.requoteSoon) XC.requoteSoon(); });
  xb.addEventListener('change', e => { if (e.target.closest('[data-xs]') && XC && XC.requote) XC.requote(); });
  xb.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.closest('[data-xs]')) { e.preventDefault(); e.stopPropagation(); if (XC && XC.requote) XC.requote(); } });
  xb.addEventListener('click', async e => {
    if (e.target.closest('[data-xno]')) { RD.closeModals(); return; }
    const pick = e.target.closest('[data-xpct]');
    if (pick && XC && XC.onPick) { $$('[data-xpct]', xb).forEach(b => b.classList.toggle('on', b === pick)); XC.onPick(+pick.dataset.xpct); return; }
    const lv = e.target.closest('[data-xlev]');
    if (lv && XC && XC.requote) { const li = xb.querySelector('[data-xs="lev"]'); if (li) li.value = lv.dataset.xlev; XC.requote(); return; }
    const okb = e.target.closest('[data-xok]'); if (!okb || !XC || XC.busy || okb.disabled) return;
    const c = XC; c.busy = true; okb.disabled = true; okb.innerHTML = '<span class="spin-s"></span> Sending to the bot…';
    const err = xb.querySelector('[data-xerr]'); err.hidden = true;
    try {
      const msg = await c.run();
      c.done = true; c.busy = false;
      if (XC === c) { XC = null; RD.closeModals(); }
      if (msg) RD.toast(msg, 'up');
      if (c.after) c.after(true);
    } catch (er) {
      c.busy = false;
      if (XC !== c || xm.hidden) { RD.toast('Not done: ' + er.message, 'down'); if (c.cancel) c.cancel(); return; }
      err.textContent = er.message; err.hidden = false;
      if (er.timeout) { okb.innerHTML = 'Check Telegram'; return; }   // may have gone through: no blind retry
      okb.disabled = false; okb.innerHTML = c.ok;
    }
  });
  const kv = rows => `<dl class="xkv">${rows.filter(Boolean).map(([k, v, c]) => `<dt>${k}</dt><dd${c ? ` class="${c}"` : ''}>${v}</dd>`).join('')}</dl>`;

  // ------------------------------------------------------------------ the bot's live positions and limit orders
  const L = { d: null, at: 0, err: null, web: null, busy: false, pend: {} };   // pend: line key → price while its move is confirmed
  async function poll(fresh) {
    if (L.busy || (document.hidden && !fresh)) return;
    L.busy = true;
    try { const d = await call('/api/trade/positions' + (fresh ? '?fresh=1' : '')); L.d = d; L.web = !!d.webTrading; L.err = null; L.at = Date.now(); } catch (e) { L.err = e.message; }
    finally { L.busy = false; paint(); }
  }
  const markOf = p => (!RD.R.on && onChart(p.symbol) && exOf(p.exchange) === RD.U.ex && RD.S.lastPx ? RD.S.lastPx : p.price);
  function live(p) {   // P&L at the freshest price we have (the chart's stream for the coin on the chart)
    const m = markOf(p);
    if (!m || !p.entry) return { m: m || null, pnl: p.pnl, mvPct: p.pct };
    const f = mv(p.direction, p.entry, m);
    return { m, pnl: (+p.size || 0) * f + (+p.realized || 0), mvPct: f * 100 };
  }
  // the bot's TP ladder: each TP closes a share of what is still open (TP1, TP2 from the executor, TP3 half, TP4 the rest)
  function ladder(dir, entry, size, realized, tps, fr) {
    fr = Array.isArray(fr) && fr.length ? fr : [0.33, 0.5, 0.5, 1];
    let left = size, bank = realized || 0; const out = [];
    for (const tp of tps || []) {
      if (tp.hit || !(tp.price > 0) || left <= 1e-9) continue;
      const f = Math.min(1, fr[tp.n - 1] != null ? fr[tp.n - 1] : 1), q = tp.n >= 4 ? left : left * f, book = q * mv(dir, entry, tp.price);
      bank += book; left -= q;
      out.push({ n: tp.n, price: tp.price, q, share: size > 0 ? q / size : 0, book, bank, left, total: bank + left * mv(dir, entry, tp.price) });
    }
    return out;
  }
  const kindTag = k => { const s = String(k || 'bot'); return `<span class="rx-tag">${esc(s === 'auto pump' ? 'Auto pump' : s.charAt(0).toUpperCase() + s.slice(1))}</span>`; };
  const sideTag = dir => `<span class="sd ${dir === 'long' ? 'up' : 'down'}">${dir === 'long' ? 'LONG' : 'SHORT'}</span>`;
  const offTitle = 'Web trading is off — send /webtrade on in Telegram to manage from here';

  // ------------------------------------------------------------------ closed live trades (Real → Closed): every live trade,
  // placed here, in Telegram or by the bot, from the bot's own trade records (read only)
  const H = { view: store.get('rd-rx-view', 'open') === 'closed' ? 'closed' : 'open', days: [7, 30, 90].includes(+store.get('rd-rx-days', 30)) ? +store.get('rd-rx-days', 30) : 30,
    kind: ['all', 'manual', 'auto', 'bot'].includes(store.get('rd-rx-kind', 'all')) ? store.get('rd-rx-kind', 'all') : 'all', d: null, err: null, at: 0, busy: false };
  async function loadHist(force) {
    if (H.busy || (!force && H.at && H.d && H.d.days === H.days && Date.now() - H.at < 30000)) return;
    H.busy = true;
    try { H.d = await call('/api/trade/history?days=' + H.days); H.err = null; } catch (e) { H.err = e.message; }
    finally { H.busy = false; H.at = Date.now(); if (RD.BTAB === 'real') RD.renderBottom(); }
  }
  const kGroup = t => (t.kind === 'manual' ? 'manual' : t.kind === 'auto pump' ? 'auto' : 'bot');
  const ended = t => {
    const r = String(t.reason || ''), tp = (t.tps || []).lastIndexOf(true) + 1;
    // where the stop sat when it filled: at entry (moved to break-even) or past it in profit (moved / trailed)
    const at = t.entry && t.exit ? mv(t.direction, t.entry, t.exit) : null, st = at == null ? '' : Math.abs(at) < 0.0006 ? 'Break-even stop' : at > 0 ? 'Stop in profit' : 'Stop';
    const w = r === 'sl' ? (tp ? `${st || 'Stop'} after TP${tp}` : st || 'Stop') : r === 'manual_close' ? 'Closed by hand' : /^tp\d$/.test(r) ? r.toUpperCase() + (r === 'tp4' ? ' · all targets' : '')
      : r === 'max_loss' ? 'Max-loss cap' : r === 'time_exit' ? 'Time exit' : r === 'invalidated' ? '4H invalidation' : r === 'thesis_broken' ? 'Thesis broken' : /liquid/.test(r) ? 'Liquidated' : r || '—';
    return tp && r !== 'sl' && !/^tp/.test(r) ? `${w} · TP${tp} hit` : w;
  };
  const held = t => { if (!t.closed || !t.opened) return '—'; const m = Math.max(0, Math.round((t.closed - t.opened) / MIN)); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : Math.floor(m / 1440) + 'd ' + (Math.floor(m / 60) % 24) + 'h'; };
  const whenC = t => { const d = new Date(t); return d.toISOString().slice(5, 10).replace('-', '/') + ' ' + d.toISOString().slice(11, 16); };
  const tally = a => { const w = a.filter(t => t.pnl > 0), l = a.filter(t => !(t.pnl > 0)), s = v => v.reduce((x, t) => x + (t.pnl || 0), 0);
    return { n: a.length, pnl: s(a), win: a.length ? w.length / a.length * 100 : 0, avgW: w.length ? s(w) / w.length : null, avgL: l.length ? s(l) / l.length : null, size: a.reduce((x, t) => x + (t.size || 0), 0) }; };
  let histMemo = { k: '', h: '' };
  function closedView() {
    const mk = [H.at, H.days, H.kind, H.err, H.busy, Math.floor(Date.now() / 60000), RD.U.sym].join('|');
    if (histMemo.k === mk && H.d && H.d.days === H.days) { loadHist(); return histMemo.h; }
    const h = closedHtml(); histMemo = { k: mk, h }; return h;
  }
  function closedHtml() {
    if (!H.d || H.d.days !== H.days) { loadHist(); return `<div class="pt-empty">${H.err ? `Could not read the closed trades: ${esc(H.err)}` : 'Loading your closed live trades…'}</div>`; }
    loadHist();   // refreshes when older than 30 s
    const all = H.d.trades || [], list = H.kind === 'all' ? all : all.filter(t => kGroup(t) === H.kind);
    const T0 = tally(list), today = tally(list.filter(t => t.closed >= Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())));
    const seg = (attr, v, label, on) => `<button type="button" data-act="${attr}" data-v="${v}"${on ? ' class="on"' : ''}>${label}</button>`;
    const split = ['manual', 'auto', 'bot'].map(k => { const a = all.filter(t => kGroup(t) === k); if (!a.length) return ''; const x = tally(a);
      return `<span class="rxh-k"><em>${k === 'manual' ? 'Manual (web + Telegram)' : k === 'auto' ? 'Auto pump' : 'Bot signals'}</em><b class="${x.pnl >= 0 ? 'up' : 'down'}">${sgn(x.pnl)}</b><span class="muted">${x.n} trade${x.n === 1 ? '' : 's'} ·${x.win.toFixed(0)}% won</span></span>`; }).join('');
    let h = `<div class="rxb-bar rxh-bar"><span class="rxh-seg" role="group" aria-label="Period">${[7, 30, 90].map(d => seg('rx-days', d, d + ' days', H.days === d)).join('')}</span>
      <span class="rxh-seg" role="group" aria-label="Which trades">${[['all', 'All'], ['manual', 'Manual'], ['auto', 'Auto pump'], ['bot', 'Bot']].map(([k, l]) => seg('rx-kind', k, l, H.kind === k)).join('')}</span>
      <span class="rxb-r"><span class="muted">${H.err ? `<span class="down">${esc(H.err)}</span>` : H.at ? 'Updated ' + ago(H.at) : ''}</span>
      <button type="button" class="rxb-btn" data-act="rx-hist" title="Read the closed trades again">${ic('refresh-cw')} Reload</button></span></div>`;
    h += `<div class="rxb-bar"><span class="rxb-k"><em>P&amp;L · ${H.days} days</em><b class="${T0.pnl >= 0 ? 'up' : 'down'}">${sgn(T0.pnl)}</b></span>
      <span class="rxb-k"><em>Today (UTC)</em><b class="${today.pnl >= 0 ? 'up' : 'down'}">${today.n ? sgn(today.pnl) : '—'}</b></span>
      <span class="rxb-k"><em>Trades · won</em><b>${T0.n} · ${T0.win.toFixed(0)}%</b></span>
      <span class="rxb-k"><em>Avg win · avg loss</em><b><span class="up">${T0.avgW != null ? sgn(T0.avgW) : '—'}</span> · <span class="down">${T0.avgL != null ? sgn(T0.avgL) : '—'}</span></b></span>
      <span class="rxb-k" title="P&amp;L per $100 of position: the same trades at any size"><em>Per $100 traded</em><b class="${T0.pnl >= 0 ? 'up' : 'down'}">${T0.size ? sgn(T0.pnl / T0.size * 100) : '—'}</b></span>
      ${H.kind === 'all' ? `<span class="rxh-split">${split}</span>` : ''}</div>`;
    if (!list.length) return h + `<div class="pt-empty">No closed live trades${H.kind === 'all' ? '' : ' of this kind'} in the last ${H.days} days.</div>`;
    const sz = t => (t.size ? money(t.size) : '—');
    // TP partial closes: the total is TPs + the rest; the exit / move columns are for the part closed last
    const parts = t => (t.partPnl ? `<div class="sub" title="Profit from the TP partial closes + the part that closed last">TPs ${sgn(t.partPnl)} · rest ${t.lastPnl == null ? '—' : sgn(t.lastPnl)}</div>` : '');
    const restNote = t => (t.rest != null && t.size && t.rest < t.size * 0.98 ? `<div class="sub" title="What was still open when it closed">${money(t.rest)} left</div>` : '');
    const mvP = t => (t.entry && t.exit ? mv(t.direction, t.entry, t.exit) * 100 : null);
    h += `<table class="pt rxt rxh"><thead><tr><th>Closed (UTC)</th><th>Trade</th><th>Size</th><th>Entry → exit</th><th>P&amp;L</th><th>How it ended</th><th>Held</th></tr></thead><tbody>${list.map(t => {
      const m = mvP(t);
      return `<tr data-rxgo="${esc(pair(t.symbol))}|${exOf(t.exchange)}" title="#${t.id} · opened ${t.opened ? new Date(t.opened).toUTCString() : '?'}"><td class="mono">${whenC(t.closed)}</td>
        <td>${sideTag(t.direction)}<b>${esc(base(t.symbol))}</b> <span class="muted">${t.leverage || '?'}×</span> ${kindTag(t.kind)}<div class="sub">${esc(t.exchange || '')}</div></td>
        <td>${sz(t)}${restNote(t)}</td><td>${fmtP(t.entry)} → ${fmtP(t.exit)}<div class="sub ${m != null && m >= 0 ? 'up' : 'down'}">${m != null ? (t.partPnl ? 'rest ' : '') + pct(m) : ''}</div></td>
        <td class="${(t.pnl || 0) >= 0 ? 'up' : 'down'}"><b>${t.pnl == null ? '—' : sgn(t.pnl)}</b>${parts(t)}</td><td>${esc(ended(t))}</td><td>${held(t)}</td></tr>`;
    }).join('')}</tbody></table>`;
    h += `<div class="p-cards">${list.map(t => { const m = mvP(t);
      return `<div class="pc rxc"><div class="pc-h" data-rxgo="${esc(pair(t.symbol))}|${exOf(t.exchange)}"><span>${sideTag(t.direction)}<b>${esc(base(t.symbol))}</b> <span class="muted">${t.leverage || '?'}×</span> ${kindTag(t.kind)}</span><b class="${(t.pnl || 0) >= 0 ? 'up' : 'down'}">${t.pnl == null ? '—' : sgn(t.pnl)}</b></div>
        <dl><div><dt>Closed</dt><dd>${whenC(t.closed)}</dd></div><div><dt>Size</dt><dd>${sz(t)}${restNote(t)}</dd></div><div><dt>Move</dt><dd class="${m != null && m >= 0 ? 'up' : 'down'}">${m != null ? (t.partPnl ? 'rest ' : '') + pct(m) : '—'}</dd></div>
        <div><dt>Entry</dt><dd>${fmtP(t.entry)}</dd></div><div><dt>Exit</dt><dd>${fmtP(t.exit)}</dd></div><div><dt>Held</dt><dd>${held(t)}</dd></div></dl>
        <div class="sub">${esc(ended(t))}</div>${parts(t)}</div>`; }).join('')}</div>`;
    return h;
  }
  const viewSeg = () => { const d = L.d, n = d ? (d.positions || []).length + (d.orders || []).length : 0;
    return `<div class="rxv-seg" role="tablist" aria-label="Open or closed real trades"><button type="button" role="tab" data-act="rx-view" data-v="open" aria-selected="${H.view === 'open'}"${H.view === 'open' ? ' class="on"' : ''}>Open${d ? ' · ' + n : ''}</button><button type="button" role="tab" data-act="rx-view" data-v="closed" aria-selected="${H.view === 'closed'}"${H.view === 'closed' ? ' class="on"' : ''}>Closed · history</button></div>`; };
  RD.ext.bottom.real = () => viewSeg() + (H.view === 'closed' ? closedView() : openView());
  function openView() {
    const d = L.d;
    if (!d) return `<div class="pt-empty">${L.err ? `Could not reach the bot: ${esc(L.err)}` : "Loading the bot's live positions…"}</div>`;
    const P = d.positions || [], O = d.orders || [], web = L.web;
    const rows = P.map(p => Object.assign({ p }, live(p)));
    const tot = rows.reduce((s, r) => s + (r.pnl || 0), 0), bank = P.reduce((s, p) => s + (+p.realized || 0), 0);
    const dis = web ? '' : ` disabled title="${offTitle}"`;
    let h = `<div class="rxb-bar"><span class="rxb-k"><em>Open P&amp;L</em><b class="${tot >= 0 ? 'up' : 'down'}">${sgn(tot)}</b></span>
      <span class="rxb-k"><em>Banked on open trades</em><b>${sgn(bank)}</b></span><span class="rxb-k"><em>Positions</em><b>${P.length}</b></span><span class="rxb-k"><em>${O.length ? ordName(O) : 'Limit orders'}</em><b>${O.length}</b></span>
      <span class="rxb-wt ${web ? 'on' : ''}"><i></i><span>${web ? 'Web trading on' : 'View only — send <code>/webtrade on</code> in Telegram to manage from here'}</span></span>
      <span class="rxb-r"><span class="muted" title="${L.at ? new Date(L.at).toUTCString() : ''}">${L.err ? `<span class="down">${esc(L.err)}</span>` : L.at ? 'Updated ' + ago(L.at) : ''}</span>
      <button type="button" class="rxb-btn" data-act="rx-fresh" title="Reload, and ask the exchange about orders on its book">${ic('refresh-cw')} Check exchange</button></span></div>`;
    if (!P.length && !O.length) return h + '<div class="pt-empty">No live positions or limit orders. Place one from the Real tab, or let the bot trade.</div>';
    if (P.length) {
      h += `<table class="pt rxt"><thead><tr><th>Position</th><th>Size</th><th>Entry</th><th>Mark</th><th>P&amp;L</th><th>Stop</th><th>Take profits</th><th></th></tr></thead><tbody>${rows.map(({ p, m, pnl, mvPct }) => {
        const S = p.symbol, stopPnl = p.stop ? (+p.size || 0) * mv(p.direction, p.entry, p.stop) + (+p.realized || 0) : null;
        const tps = (p.tps || []).map(t => t.hit ? `<span class="tpc hit" title="TP${t.n} hit">TP${t.n} ✓</span>`
          : `<button type="button" class="tpc" data-rxe="tp${t.n}" data-id="${p.id}"${dis} title="${web ? 'Move TP' + t.n : offTitle}">TP${t.n} ${px(t.price, S)}</button>`).join('');
        return `<tr data-rxgo="${esc(pair(S))}|${exOf(p.exchange)}"><td>${sideTag(p.direction)}<b>${esc(base(S))}</b> <span class="muted">${p.leverage}×</span> ${kindTag(p.kind)}<div class="sub">${esc(p.exchange || '')} · open ${age(p.opened)}${p.atBreakeven ? ' · stop at entry' : ''}</div></td>
          <td>${money(+p.size)}<div class="sub">margin ${money(+p.margin)}</div></td><td>${px(p.entry, S)}</td><td>${px(m, S)}</td>
          <td class="${(pnl || 0) >= 0 ? 'up' : 'down'}">${pnl == null ? '—' : sgn(pnl)}<div class="sub">${pct(mvPct)}${p.realized ? ' · banked ' + sgn(+p.realized) : ''}</div></td>
          <td><button type="button" class="rx-ed down" data-rxe="stop" data-id="${p.id}"${dis} title="${web ? 'Move the stop' : offTitle}">${p.stop ? px(p.stop, S) : 'add'}</button><div class="sub">${stopPnl != null ? 'if hit ' + sgn(stopPnl) : ''}</div></td>
          <td><div class="tps">${tps || '<span class="muted">—</span>'}</div></td>
          <td><span class="acts"><button type="button" data-rxa="be" data-id="${p.id}"${dis}>Breakeven</button><button type="button" data-rxa="take" data-id="${p.id}"${dis}>Take…</button><button type="button" class="x" data-rxa="close" data-id="${p.id}"${dis}>Close</button></span></td></tr>`;
      }).join('')}</tbody></table>`;
    }
    if (O.length) {
      h += `<div class="rxt-h">${ordName(O)}</div><table class="pt rxt"><thead><tr><th>Order</th><th>${O.every(o => o.stopEntry) ? 'Entry' : 'Limit'}</th><th>Price now</th><th>Size</th><th>Stop</th><th>TP1</th><th>Where</th><th></th></tr></thead><tbody>${O.map(o => {
        const S = o.symbol, away = o.price ? Math.abs(o.limitPrice / o.price - 1) * 100 : null, ex = o.onExchange;
        return `<tr data-rxgo="${esc(pair(S))}|${exOf(o.exchange)}"><td>${sideTag(o.direction)}<b>${esc(base(S))}</b> <span class="muted">${o.leverage}×</span><div class="sub">${esc(o.exchange || '')}${o.expiresAt ? ' · expires ' + tshort(o.expiresAt) : ''}</div></td>
          <td><button type="button" class="rx-ed" data-rxe="limit" data-id="${o.id}"${dis}>${px(o.limitPrice, S)}</button></td><td>${px(o.price, S)}<div class="sub">${away != null ? away.toFixed(2) + '% away' : ''}</div></td>
          <td>${money((+o.margin || 0) * (+o.leverage || 0))}<div class="sub">margin ${money(+o.margin)}</div></td>
          <td><button type="button" class="rx-ed down" data-rxe="ostop" data-id="${o.id}"${dis}>${o.stop ? px(o.stop, S) : 'add'}</button></td>
          <td><button type="button" class="rx-ed up" data-rxe="otp" data-id="${o.id}"${dis}>${o.tp1 ? px(o.tp1, S) : 'add'}</button></td>
          <td>${o.stopEntry ? 'Stop entry on the exchange' : o.onBook ? 'On the order book' : 'Bot watches the price'}${ex ? `<div class="sub">${ex.error ? 'exchange: ' + esc(ex.error) : 'exchange: ' + esc(ex.status || '?') + (ex.filled ? ` · filled ${ex.filled}/${ex.amount}` : '')}</div>` : ''}</td>
          <td><span class="acts"><button type="button" class="x" data-rxa="cancel" data-id="${o.id}"${dis}>Cancel</button></span></td></tr>`;
      }).join('')}</tbody></table>`;
    }
    h += `<div class="p-cards">${rows.map(({ p, m, pnl, mvPct }) => `<div class="pc rxc"><div class="pc-h" data-rxgo="${esc(pair(p.symbol))}|${exOf(p.exchange)}"><span>${sideTag(p.direction)}<b>${esc(base(p.symbol))}</b> <span class="muted">${p.leverage}×</span> ${kindTag(p.kind)}</span><span class="pc-pnl ${(pnl || 0) >= 0 ? 'up' : 'down'}">${pnl == null ? '—' : sgn(pnl)}</span></div>
        <dl><div><dt>Entry</dt><dd>${px(p.entry, p.symbol)}</dd></div><div><dt>Mark</dt><dd>${px(m, p.symbol)}</dd></div><div><dt>Move</dt><dd class="${(mvPct || 0) >= 0 ? 'up' : 'down'}">${pct(mvPct)}</dd></div>
        <div><dt>Stop</dt><dd><button type="button" class="rx-ed down" data-rxe="stop" data-id="${p.id}"${dis}>${p.stop ? px(p.stop, p.symbol) : 'add'}</button></dd></div><div><dt>Size</dt><dd>${money(+p.size)}</dd></div><div><dt>Open</dt><dd>${age(p.opened)}</dd></div></dl>
        <div class="tps">${(p.tps || []).map(t => t.hit ? `<span class="tpc hit">TP${t.n} ✓</span>` : `<button type="button" class="tpc" data-rxe="tp${t.n}" data-id="${p.id}"${dis}>TP${t.n} ${px(t.price, p.symbol)}</button>`).join('')}</div>
        <div class="acts"><button type="button" data-rxa="be" data-id="${p.id}"${dis}>Breakeven</button><button type="button" data-rxa="take" data-id="${p.id}"${dis}>Take…</button><button type="button" class="x" data-rxa="close" data-id="${p.id}"${dis}>Close</button></div></div>`).join('')}
      ${O.length ? `<div class="rxt-h">${ordName(O)}</div>` : ''}${O.map(o => `<div class="pc rxc"><div class="pc-h" data-rxgo="${esc(pair(o.symbol))}|${exOf(o.exchange)}"><span>${sideTag(o.direction)}<b>${esc(base(o.symbol))}</b> ${o.stopEntry ? 'stop entry' : 'limit'}</span><b class="mono">${px(o.limitPrice, o.symbol)}</b></div>
        <dl><div><dt>Now</dt><dd>${px(o.price, o.symbol)}</dd></div><div><dt>Stop</dt><dd><button type="button" class="rx-ed down" data-rxe="ostop" data-id="${o.id}"${dis}>${o.stop ? px(o.stop, o.symbol) : 'add'}</button></dd></div><div><dt>TP1</dt><dd><button type="button" class="rx-ed up" data-rxe="otp" data-id="${o.id}"${dis}>${o.tp1 ? px(o.tp1, o.symbol) : 'add'}</button></dd></div></dl>
        <div class="acts"><button type="button" data-rxe="limit" data-id="${o.id}"${dis}>Move limit</button><button type="button" class="x" data-rxa="cancel" data-id="${o.id}"${dis}>Cancel</button></div></div>`).join('')}</div>`;
    return h;
  };

  // ------------------------------------------------------------------ managing a position / order (always confirmed)
  const posById = id => ((L.d && L.d.positions) || []).find(p => p.id === id);
  const ordById = id => ((L.d && L.d.orders) || []).find(o => o.id === id);
  const manage = a => write('/api/trade/manage', a, 60000).then(r => firstLines(r.text) || 'Done — Telegram has the details.');
  // after a confirmed change: reload once the poll in flight is done; a dragged line keeps its new price until then
  const settle = key => () => { H.at = 0; const go = () => (L.busy ? setTimeout(go, 250) : poll(true).then(() => { if (key) { delete L.pend[key]; RD.syncLines(); } })); go(); };
  const unpend = key => () => { delete L.pend[key]; RD.syncLines(); };
  const head = p => `${sideTag(p.direction)}<b>${esc(base(p.symbol))}</b> · ${esc(p.exchange || '')} · ${p.leverage}×`;

  function askStop(p, v, key) {
    const L2 = p.direction === 'long', m = live(p).m;
    if (m && (L2 ? v >= m : v <= m)) { RD.toast(`A ${p.direction}'s stop has to be ${L2 ? 'below' : 'above'} the price now (${px(m, p.symbol)}).`, 'down'); if (key) unpend(key)(); return; }
    const at = (+p.size || 0) * mv(p.direction, p.entry, v) + (+p.realized || 0);
    ask({ title: 'Move the stop', tone: 'warn', ok: 'Move stop', html: `<p class="xlead">${head(p)}</p>${kv([['Stop now', px(p.stop, p.symbol)], ['New stop', `<b>${px(v, p.symbol)}</b> · ${fromE(v, p.entry)} from entry`],
      ['If it fills', sgn(at), at >= 0 ? 'up' : 'down'], ['Price now', px(m, p.symbol)]])}<p class="xnote">Placed on the exchange first; if the exchange refuses it, the old stop stays.</p>`,
      run: () => manage({ action: 'stop', id: p.id, price: v }), after: settle(key), cancel: key && unpend(key) });
  }
  function askTp(p, n, v, key) {
    const L2 = p.direction === 'long', m = live(p).m;
    if (m && (L2 ? v <= m : v >= m)) { RD.toast(`TP${n} has to be ${L2 ? 'above' : 'below'} the price now (${px(m, p.symbol)}).`, 'down'); if (key) unpend(key)(); return; }
    const old = (p.tps || []).find(t => t.n === n);
    ask({ title: `Move TP${n}`, tone: 'up', ok: `Move TP${n}`, html: `<p class="xlead">${head(p)}</p>${kv([[`TP${n} now`, old ? px(old.price, p.symbol) : '—'], [`New TP${n}`, `<b>${px(v, p.symbol)}</b> · ${fromE(v, p.entry)} from entry`], ['Price now', px(m, p.symbol)]])}
      <p class="xnote">The TP orders on the exchange are re-placed; the stop stays where it is.</p>`, run: () => manage({ action: 'tp', id: p.id, level: n, price: v }), after: settle(key), cancel: key && unpend(key) });
  }
  function ordName(O) { return O.every(o => o.stopEntry) ? 'Stop entries' : O.some(o => o.stopEntry) ? 'Waiting orders' : 'Limit orders'; }
  function askOrder(o, kind, v, key) {
    const what = { limit: o.stopEntry ? 'Move the stop entry' : 'Move the limit', ostop: 'Change the stop', otp: 'Change TP1' }[kind];
    const action = { limit: 'move_limit', ostop: 'order_stop', otp: 'order_tp' }[kind];
    const note = { limit: 'The bot checks the new order, cancels the old one and places the new one. Stops and TPs you typed stay put; the others keep their distance.',
      ostop: 'Nothing changes on the exchange now: the bot places this stop when the order fills.', otp: 'TP2–TP4 follow as for a typed TP1. Placed when the order fills.' }[kind];
    const now = { limit: o.limitPrice, ostop: o.stop, otp: o.tp1 }[kind];
    ask({ title: what, tone: 'warn', ok: what.replace(/^Change/, 'Set'), html: `<p class="xlead">${sideTag(o.direction)}<b>${esc(base(o.symbol))}</b> ${o.stopEntry ? 'stop entry' : 'limit'} · ${esc(o.exchange || '')}</p>
      ${kv([['Now', px(now, o.symbol)], ['New', `<b>${px(v, o.symbol)}</b>`], ['Price now', px(o.price, o.symbol)]])}<p class="xnote">${note}</p>`,
      run: () => manage({ action, id: o.id, price: v }), after: settle(key), cancel: key && unpend(key) });
  }
  function action(kind, id) {
    if (!L.web) { RD.toast(offTitle, 'down'); return; }
    if (kind === 'cancel') {
      const o = ordById(id); if (!o) return;
      ask({ title: o.stopEntry ? 'Cancel the stop entry' : 'Cancel the limit order', tone: 'down', ok: 'Cancel order', html: `<p class="xlead">${sideTag(o.direction)}<b>${esc(base(o.symbol))}</b> ${o.stopEntry ? 'stop entry' : 'limit'} at ${px(o.limitPrice, o.symbol)}</p>${kv([['Size', money((+o.margin || 0) * (+o.leverage || 0))], ['Where', o.stopEntry ? 'Waiting on the exchange' : o.onBook ? 'On the exchange order book' : 'The bot watches the price']])}`,
        run: () => manage({ action: 'cancel', id }), after: settle() });
      return;
    }
    const p = posById(id); if (!p) return;
    const { m, pnl } = live(p);
    if (kind === 'close') {
      ask({ title: `Close ${esc(base(p.symbol))} at market`, tone: 'down', ok: 'Close position', html: `<p class="xlead">${head(p)}</p>${kv([['Entry', px(p.entry, p.symbol)], ['Price now', px(m, p.symbol)],
        ['P&amp;L now', `<b>${pnl == null ? '—' : sgn(pnl)}</b>`, (pnl || 0) >= 0 ? 'up' : 'down'], ['Open size', money(+p.size)]])}<p class="xnote">Closes everything still open with a market order, through the bot.</p>`,
        run: () => manage({ action: 'close', id }), after: settle() });
    } else if (kind === 'be') {
      if (m && mv(p.direction, p.entry, m) <= 0) { RD.toast('The trade has to be in profit before the stop can go to the entry.', 'down'); return; }
      ask({ title: 'Stop to breakeven', tone: 'warn', ok: 'Move stop to entry', html: `<p class="xlead">${head(p)}</p>${kv([['Stop now', px(p.stop, p.symbol)], ['New stop', `<b>${px(p.entry, p.symbol)}</b> (entry)`], ['Price now', px(m, p.symbol)]])}`,
        run: () => manage({ action: 'breakeven', id }), after: settle() });
    } else if (kind === 'take') {
      const est = f => (m ? (+p.size || 0) * f * mv(p.direction, p.entry, m) : null);
      const o = { title: `Take profit on ${esc(base(p.symbol))}`, tone: 'up', pctV: 50, html: `<p class="xlead">${head(p)}</p><div class="xpick">${[25, 50, 75].map(v => `<button type="button" data-xpct="${v}"${v === 50 ? ' class="on"' : ''}>${v}%</button>`).join('')}</div>
        <div data-xest>${kv([['Closes', money((+p.size || 0) * 0.5)], ['Banks now ≈', sgn(est(0.5)), (est(0.5) || 0) >= 0 ? 'up' : 'down']])}</div><p class="xnote">At market. TPs are re-placed for the rest; the stop stays.</p>`,
        ok: 'Take 50%', run: () => manage({ action: 'take', id, pct: o.pctV }), after: settle() };
      o.onPick = v => { o.pctV = v; o.ok = `Take ${v}%`; const b = xb.querySelector('[data-xok]'); if (b && !o.busy) b.textContent = o.ok;
        xb.querySelector('[data-xest]').innerHTML = kv([['Closes', money((+p.size || 0) * v / 100)], ['Banks now ≈', sgn(est(v / 100)), (est(v / 100) || 0) >= 0 ? 'up' : 'down']]); };
      ask(o);
    }
  }
  // click a stop / TP / limit in the table: type the new price, then Enter, Save or clicking anywhere else asks to confirm
  // (nothing is sent before the confirm dialog's own button). Esc drops it; switching window / tab keeps the box open.
  function editCell(btn) {
    if (!L.web) { RD.toast(offTitle, 'down'); return; }
    const kind = btn.dataset.rxe, id = +btn.dataset.id, isOrd = ['limit', 'ostop', 'otp'].includes(kind);
    const it = isOrd ? ordById(id) : posById(id); if (!it) return;
    const cur = isOrd ? { limit: it.limitPrice, ostop: it.stop, otp: it.tp1 }[kind] : kind === 'stop' ? it.stop : ((it.tps || []).find(t => 'tp' + t.n === kind) || {}).price;
    const wrap = document.createElement('span'), inp = document.createElement('input'), ok = document.createElement('button');
    wrap.className = 'rx-inw';
    inp.className = 'rx-in mono'; inp.inputMode = 'decimal'; inp.value = cur != null ? String(cur) : ''; inp.setAttribute('aria-label', 'New price');
    inp.title = 'Enter or Save to review the change · Esc to cancel';
    ok.type = 'button'; ok.className = 'rx-ok'; ok.textContent = 'Save'; ok.title = 'Review the change (nothing is sent until you confirm)';
    wrap.append(inp, ok);
    btn.replaceWith(wrap); inp.focus(); inp.select();
    let done = false;
    const end = go => {
      if (done) return; done = true;
      const v = num(inp.value), typed = inp.value.trim() !== '';
      inp.blur(); RD.renderBottom();
      if (!go) return;
      if (!(v > 0)) { if (typed || go === 'enter') RD.toast('Type a price.', 'down'); return; }
      if (cur != null && Math.abs(v - cur) < 1e-12) return;
      if (isOrd) askOrder(it, kind, v); else if (kind === 'stop') askStop(it, v); else askTp(it, +kind.slice(2), v);
    };
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') end('enter'); else if (e.key === 'Escape') end(false); });
    ok.addEventListener('mousedown', e => e.preventDefault());   // keep the box focused so the click lands on Save
    ok.addEventListener('click', e => { e.stopPropagation(); end('enter'); });
    // clicking elsewhere on the page = done typing → review it; the window losing focus (another app, tab, a screenshot) is not
    inp.addEventListener('blur', () => { if (!done && document.hasFocus()) end('away'); });
  }

  // ------------------------------------------------------------------ real levels on the chart (live chart only)
  RD.ext.lines.push(() => {
    const W = [], d = L.d, C = RD.COL, LS = RD.LS;
    if (RD.R.on) return W;
    const at = (key, price) => (L.pend[key] != null ? L.pend[key] : price);
    const dragHint = L.web ? '<br><small>Drag the line to move it — you confirm first.</small>' : '<br><small>Web trading is off: view only.</small>';
    if (d) {
      for (const p of d.positions || []) {
        if (!onChart(p.symbol)) continue;
        const S = p.symbol, size = +p.size || 0, bank = +p.realized || 0, { pnl } = live(p);
        const hd = `<b>REAL ${esc(p.direction)} ${esc(base(S))}</b> · ${esc(p.exchange || '')} · ${p.leverage}×`;
        W.push({ key: 'rxe' + p.id, price: p.entry, color: C.warn, style: LS.Solid, w: 2, title: `REAL ${p.direction.toUpperCase()} ${pnl == null ? '' : sgn(pnl)}`,
          tip: () => { const l = live(p); return `${hd}<br>Entry ${px(p.entry, S)} · now ${px(l.m, S)}<br>P&amp;L <b>${l.pnl == null ? '—' : sgn(l.pnl)}</b> (${pct(l.mvPct)})${bank ? ` · banked ${sgn(bank)}` : ''}<br>${money(size)} open · margin ${money(+p.margin)}`; } });
        if (p.stop) {
          const key = 'rxs' + p.id, lose = v => size * mv(p.direction, p.entry, v) + bank;
          W.push({ key, price: at(key, p.stop), color: C.down, style: LS.Solid, w: 2, title: `REAL SL ${sgn(lose(at(key, p.stop)))}`, dragTitle: v => `REAL SL ${fp(v)} ${sgn(lose(v))}`,
            tip: () => `${hd}<br><b>Stop ${px(p.stop, S)}</b> · ${fromE(p.stop, p.entry)} from entry${p.atBreakeven ? ' (at entry)' : ''}<br>If it fills: ${sgn(lose(p.stop))}${bank ? ' incl. the banked ' + sgn(bank) : ''} · before fees${dragHint}`,
            drag: L.web ? { commit: v => { L.pend[key] = v; RD.syncLines(); askStop(p, v, key); } } : undefined });
        }
        const lad = ladder(p.direction, p.entry, size, bank, p.tps || [], p.closeFr);
        lad.forEach((x, i) => {
          const key = 'rxt' + p.id + '_' + x.n;
          W.push({ key, price: at(key, x.price), color: C.up, style: i ? LS.Dashed : LS.Solid, w: i ? 1 : 2, title: `REAL TP${x.n} ${sgn(x.total)}`, dragTitle: v => `REAL TP${x.n} ${fp(v)}`,
            tip: () => `${hd}<br><b>TP${x.n} ${px(x.price, S)}</b> · ${fromE(x.price, p.entry)} from entry<br>Closes ${(x.share * 100).toFixed(0)}% (${money(x.q)}) → books ${sgn(x.book)}<br>P&amp;L if price gets here ≈ <b>${sgn(x.total)}</b>${x.n === 1 ? '<br><small>Then the stop moves to the entry.</small>' : ''}${i === lad.length - 1 && lad.length > 1 ? `<br>All TPs hit: banked ≈ ${sgn(x.bank)}` : ''}${dragHint}`,
            drag: L.web ? { commit: v => { L.pend[key] = v; RD.syncLines(); askTp(p, x.n, v, key); } } : undefined });
        });
      }
      for (const o of d.orders || []) {
        if (!onChart(o.symbol)) continue;
        const S = o.symbol, size = (+o.margin || 0) * (+o.leverage || 0), E = +o.limitPrice;
        const oName = o.stopEntry ? 'stop entry' : 'limit', hd = `<b>REAL ${esc(o.direction)} ${oName} ${esc(base(S))}</b> · ${money(size)} when it fills`;
        const kL = 'rxo' + o.id, kS = 'rxos' + o.id, kT = 'rxot' + o.id;
        W.push({ key: kL, price: at(kL, E), color: C.warn, style: LS.Dashed, w: 2, title: `REAL ${o.direction === 'long' ? 'BUY' : 'SELL'} ${o.stopEntry ? 'STOP ENTRY' : 'LIMIT'}`, dragTitle: v => `REAL ${o.stopEntry ? 'STOP ENTRY' : 'LIMIT'} ${fp(v)}`,
          tip: () => `${hd}<br>${o.stopEntry ? `Stop entry ${px(E, S)} · the exchange enters at market when price reaches it` : `Limit ${px(E, S)} · ${o.onBook ? 'on the exchange order book' : 'the bot enters when price touches it'}`}${dragHint}`,
          drag: L.web ? { commit: v => { L.pend[kL] = v; RD.syncLines(); askOrder(o, 'limit', v, kL); } } : undefined });
        if (o.stop) W.push({ key: kS, price: at(kS, o.stop), color: C.down, style: LS.Dashed, w: 1, title: `LIMIT SL ${sgn(size * mv(o.direction, E, o.stop))}`, dragTitle: v => `LIMIT SL ${fp(v)}`,
          tip: () => `${hd}<br><b>Stop ${px(o.stop, S)}</b> · ${fromE(o.stop, E)} from the limit<br>If it fills at the limit and stops: ${sgn(size * mv(o.direction, E, o.stop))}${dragHint}`,
          drag: L.web ? { commit: v => { L.pend[kS] = v; RD.syncLines(); askOrder(o, 'ostop', v, kS); } } : undefined });
        if (o.tp1) W.push({ key: kT, price: at(kT, o.tp1), color: C.up, style: LS.Dashed, w: 1, title: 'LIMIT TP1', dragTitle: v => `LIMIT TP1 ${fp(v)}`,
          tip: () => `${hd}<br><b>TP1 ${px(o.tp1, S)}</b> · ${fromE(o.tp1, E)} from the limit${dragHint}`,
          drag: L.web ? { commit: v => { L.pend[kT] = v; RD.syncLines(); askOrder(o, 'otp', v, kT); } } : undefined });
      }
    }
    // the ticket being filled in (dashed, draggable like the paper ticket) and the bot's preview levels
    const pv = T.pv && T.pvKey === JSON.stringify(body()) ? T.pv : null, show = paneOpen() || hasInput();
    if (show) {
      // levels you typed always show; the bot's preview (from your saved /long · /short settings) follows the
      // "Plan lines on the chart" switch in the ticket — it is only a preview, nothing is on the exchange
      const plan = T.lines && pv;
      const pTip = what => () => `<b>Preview · ${what}</b><br>Where the bot would put it if you review this order now (your saved settings). Nothing is placed.<br><small>${what === 'stop' || what === 'TP1' ? 'Drag it to set your own · ' : ''}hide: Real tab → Plan lines on the chart</small>`;
      const tl = (f, v, color, title, tip) => { if (v > 0) W.push({ key: 'rxk' + f, price: v, color, style: LS.LargeDashed, w: 1, title, tip, drag: { ticket: true, set: x => setF(f, x) } }); };
      if (T.entry !== 'market') tl('limit', val('limit'), C.warn, T.entry === 'stop' ? 'Real stop entry' : 'Real limit');
      if (val('stop')) tl('stop', val('stop'), C.down, 'Real stop'); else if (plan) tl('stop', pv.stopLoss, C.down, 'Plan stop', pTip('stop'));
      if (T.tp === 'price' && val('tp')) tl('tp', val('tp'), C.up, 'Real TP1'); else if (plan && pv.tps) tl('tp', pv.tps[0], C.up, 'Plan TP1', pTip('TP1'));
      if (plan && pv.tps) pv.tps.slice(1).forEach((v, i) => { if (v > 0) W.push({ key: 'rxkp' + i, price: v, color: RD.util.hexA(C.up, 0.55), style: LS.Dotted, w: 1, title: 'Plan TP' + (i + 2), tip: pTip('TP' + (i + 2)) }); });
    }
    return W;
  });

  // ------------------------------------------------------------------ the real ticket
  const T = { lines: store.get('rd-rx-lines', true) !== false, side: 'long', entry: 'market', tp: 'plan', mode: 'live', ex: '', pv: null, pvKey: '', pvAt: 0, pvErr: null, pvOpen: null, pvBusy: false, pvT: null, pvGen: 0, busy: false, ll: false, llV: '', llS: null };
  const F = n => rx.querySelector(`[data-rf="${n}"]`);
  const val = n => num(F(n).value);
  const setF = (n, v) => { F(n).value = v == null ? '' : String(v); if (n === 'tp' && T.tp !== 'price') T.tp = 'price'; schedule(); renderT(); };
  const hasInput = () => ['limit', 'stop', 'tp'].some(n => F(n).value.trim() !== '');
  const paneOpen = () => !$('[data-pane="real"]').hidden && !(RD.realSub && RD.realSub() === 'auto') && (!phone() || $('.dk-side').classList.contains('open'));
  const refPx = () => (T.entry !== 'market' ? val('limit') : RD.S.lastPx);
  // 'Market · stop at last low' (RD.lastSwing): follows new swings while on; typing / picking the stop, a % button or another
  // entry type turns it off
  function llSync() {
    if (!T.ll) return;
    const f = F('stop');
    if (f.value !== T.llV || T.entry !== 'market') { T.ll = false; T.llS = null; return; }
    const s = RD.lastSwing(T.side === 'long' ? 1 : -1); T.llS = s;
    const v = s ? String(s.p) : '';
    if (document.activeElement !== f && f.value !== v) { f.value = v; schedule(); RD.syncLines(); }
    T.llV = f.value;
  }
  function check() {
    const e = refPx(), errs = [], short = T.side === 'short', where = T.entry === 'stop' ? 'stop entry' : T.entry === 'limit' ? 'limit' : 'price now';
    if (RD.U.ex === 'fx' && RD.util.FXSTK && RD.util.FXSTK[RD.U.sym]) { errs.push(`This chart is the ${RD.U.sym} stock itself (Nasdaq prices, US hours, chart only). To trade it live, open ${RD.util.FXSTK[RD.U.sym]} from the search (Binance or Bybit): the 24/7 perpetual of the same stock. It follows the stock in US hours and moves on its own at night and at the weekend.`); return errs; }
    if (RD.U.ex === 'fx' && RD.util.FXIDX && RD.util.FXIDX[RD.U.sym]) { const x = RD.util.IDX[RD.U.sym]; errs.push(`This chart is CME ${x.name} futures data, about 10 minutes behind (price only). ${x.perp ? `To trade the ${x.name} live, open ${x.perp} from the search (Binance or Bybit): it moves with it, at about 1/${x.n} of the price.` : `Binance and Bybit have no ${x.name} perpetual, so it can’t be traded live from here.`}`); return errs; }
    if (RD.U.ex === 'fx' && RD.util.GOLD && RD.util.GOLD[RD.U.sym]) { errs.push('This chart is spot gold (XAU/USD forex prices, chart only). To trade gold, open XAUUSDT (Binance or Bybit) from the search: that perpetual is a separate market, trades at the weekend too and its price sits a few dollars away.'); return errs; }
    if (RD.U.ex === 'fx') { errs.push('This chart is interbank FX (price only). To trade the pair, open its Bybit row from the search: that perpetual is a separate market and its price can sit ~20 pips away.'); return errs; }
    const lim = val('limit'), stop = val('stop'), tp = val('tp'), m = val('margin'), lev = val('lev');
    if (T.entry === 'limit' && !(lim > 0)) errs.push('Set the limit price — type it or pick it on the chart.');
    if (T.entry === 'stop') {
      const now = RD.S.lastPx;
      if (T.mode !== 'live') errs.push('Stop entries are for live orders only.');
      else if (L.web === false) errs.push('Stop entries need web trading on — send /webtrade on in Telegram.');
      else if (!(lim > 0)) errs.push('Set the stop entry price — type it or pick it on the chart.');
      else if (now && (short ? lim >= now : lim <= now)) errs.push(short ? 'A sell stop goes below the price now. Above it, use Limit.' : 'A buy stop goes above the price now. Below it, use Limit.');
    }
    if (Number.isNaN(stop)) errs.push('The stop is not a price.');
    else if (e && stop && (short ? stop <= e : stop >= e)) errs.push(`A ${T.side}'s stop has to be ${short ? 'above' : 'below'} the ${where}.`);
    if (T.tp === 'price') { if (!(tp > 0)) errs.push("Set the TP1 price, or use the bot's TP plan."); else if (e && (short ? tp >= e : tp <= e)) errs.push(`TP1 has to be ${short ? 'below' : 'above'} the ${where}.`); }
    if (Number.isNaN(m) || (m && m > 100000)) errs.push('Margin must be a positive number.');
    if (Number.isNaN(lev) || (lev && (lev < 1 || lev > 125))) errs.push('Leverage must be 1–125.');
    return errs;
  }
  function body() {
    const b = { symbol: base(RD.U.sym), direction: T.side, mode: T.mode, chartExchange: RD.U.ex };
    if (T.ex) b.exchange = T.ex;
    if (T.entry !== 'market' && val('limit') > 0) b.limitPrice = val('limit');
    if (T.entry === 'stop') b.entryKind = 'stop';
    if (val('stop') > 0) b.slPrice = val('stop');
    if (T.tp === 'price' && val('tp') > 0) b.tp1Price = val('tp');
    if (val('margin') > 0) b.margin = val('margin');
    if (val('lev') > 0) b.leverage = Math.round(val('lev'));
    return b;
  }
  function schedule(now) { clearTimeout(T.pvT); T.pvT = setTimeout(preview, now ? 0 : 450); }
  async function preview() {
    if (!paneOpen() || RD.R.on || !RD.S.lastPx) return;
    if (check().length) { T.pv = null; T.pvErr = null; T.pvOpen = null; renderT(); return; }
    const b = body(), key = JSON.stringify(b), g = ++T.pvGen;
    T.pvBusy = true; renderPv();
    try {
      const r = await call('/api/trade/preview', b);
      if (g !== T.pvGen) return;
      Object.assign(T, { pv: r.setup || null, pvKey: key, pvAt: Date.now(), pvErr: null, pvOpen: null });
      if (r.webTrading != null) L.web = !!r.webTrading;
    } catch (e) {
      if (g !== T.pvGen) return;
      Object.assign(T, { pv: null, pvKey: '', pvErr: e.message, pvOpen: (e.data && e.data.open) || null, pvAt: Date.now() });
    } finally { if (g === T.pvGen) { T.pvBusy = false; renderT(); RD.syncLines(); } }
  }
  function orderRows(s, full) {
    const P = v => fmtP(v), long = s.direction === 'long', tps = (s.tps || []).filter(v => v > 0);
    const sh = s.closeShares || [], size = +s.posSize || 0, E = +s.entry || +s.market;
    const tpTxt = tps.map((v, i) => `<span class="tpl">TP${i + 1} ${P(v)}${sh[i] ? ` <em>${Math.round(sh[i] * 100)}%</em>` : ''}${full && E ? ` <em class="up">${sgn(size * (sh[i] || 0) * mv(s.direction, E, v))}</em>` : ''}</span>`).join('');
    return kv([
      ['Entry', s.stopEntry ? `stop entry <b>${P(s.entry)}</b> <em>market order when price reaches it</em>` : s.entryType === 'limit' ? `limit <b>${P(s.entry)}</b> <em>${s.onBook ? 'on the order book' : 'bot enters at the touch'}</em>` : `market ≈ <b>${P(s.market)}</b>`],
      ['Stop', `${P(s.stopLoss)} <em>${s.slPct != null ? (long ? '−' : '+') + (+s.slPct).toFixed(2) + '%' : ''}</em>`, 'down'],
      ['Take profits', `<span class="tpls">${tpTxt || '—'}</span>`],
      ['Position', `${money(size)} <em>= ${money(+s.margin)} × ${s.leverage}×${s.exLeverage > s.leverage ? ` · margin saver runs ${s.exLeverage}×` : ''}</em>`],
      ['Max loss', `<b>${money(+s.maxLoss)}</b> <em>at the stop, fees in</em>`, 'down'],
      full && ['Fees', money(+s.fees)], ['Liquidation', P(s.liqPrice), 'warn'],
      s.freeBalance != null && ['Free balance', money(+s.freeBalance)],
    ]);
  }
  const notes = s => (s.warnings || []).map(w => `<p class="xwarn">${ic('triangle-alert')} ${esc(w)}</p>`).join('') + (s.errors || []).map(w => `<p class="xbad">${ic('circle-x')} ${esc(w)}</p>`).join('');
  function renderPv() {
    const el = $('[data-rx-pv]'), errs = check();
    let h = '';
    if (RD.R.on) h = '';
    else if (errs.length) h = `<p class="xbad">${ic('circle-x')} ${esc(errs[0])}</p>`;
    else if (T.pvOpen) h = `<div class="rx-open">${ic('info')} <span>You already have an open <b>${esc(String(T.pvOpen.direction || '').toUpperCase())}</b> on ${esc(base(RD.U.sym))} (${esc(T.pvOpen.mode || '')}).</span><button type="button" class="btn btn-secondary btn-sm" data-act="rx-show">Show it</button></div>`;
    else if (T.pvErr) h = `<p class="xbad">${ic('circle-x')} ${esc(T.pvErr)}</p>`;
    else if (T.pv && T.pvKey === JSON.stringify(body())) {
      const s = T.pv;
      const exNote = s.exchange && exOf(s.exchange) !== RD.U.ex ? `<p class="rx-exn">${ic('info')} <span>The chart shows <b>${RD.U.ex === 'bybit' ? 'Bybit' : 'Binance'}</b> prices; this order goes to <b>${esc(String(s.exchange).charAt(0).toUpperCase() + String(s.exchange).slice(1))}</b> (your saved exchange). Prices can differ a little — change it under Account, exchange.</span></p>` : '';
      const wt = waitText(s.symbol || RD.U.sym, s.entryType === 'market'), wNote = wt ? `<p class="rx-exn">${ic('info')} <span>${esc(wt)}</span></p>` : '';
      h = `<div class="rx-pvh"><span>${ic('bot')} The bot's order</span><span class="muted">${esc(String(s.exchange || '').toUpperCase())} · ${s.mode === 'live' ? 'live money' : "bot's paper"}${T.pvBusy ? ' · updating…' : ''}</span></div>${orderRows(s, false)}${exNote}${wNote}${notes(s)}`;
    } else h = `<div class="rx-pvh"><span>${ic('bot')} The bot's order</span><span class="muted">${T.pvBusy ? 'asking the bot…' : ''}</span></div><p class="muted rx-wait">${T.pvBusy ? '<span class="spin-s"></span> ' : ''}The bot works out the exact order — entry, stop, TPs, size and max loss — as you fill this in.</p>`;
    if (el._h !== h) { el.innerHTML = h; el._h = h; }
  }
  function renderT() {
    llSync();
    const short = T.side === 'short', web = L.web, rp = RD.R.on, c = coin(RD.U.sym);
    const llb = $('[data-rll]', rx); llb.setAttribute('aria-pressed', String(T.ll)); llb.textContent = `Market · stop at last ${short ? 'high' : 'low'}`;
    $$('[data-rside]', rx).forEach(b => b.classList.toggle('on', b.dataset.rside === T.side));
    $$('[data-rentry]', rx).forEach(b => b.classList.toggle('on', b.dataset.rentry === T.entry));
    for (const [a, v] of [['rtp', T.tp], ['rmode', T.mode], ['rex', T.ex]]) $$(`[data-${a}]`, rx).forEach(b => { const on = b.dataset[a] === v; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    $('[data-rx-limrow]', rx).hidden = T.entry === 'market';
    $('[data-rx-limname]', rx).textContent = T.entry === 'stop' ? 'Stop entry price' : 'Limit price';
    $('[data-rx-tprow]', rx).hidden = T.tp !== 'price';
    $('[data-rx-replay]', rx).hidden = !rp;
    $('[data-rx-form]', rx).disabled = rp;
    const e = refPx(), note = (n, v) => { const el = rx.querySelector(`[data-rn="${n}"]`); el.textContent = v; };
    const st = val('stop'), tp = val('tp'), lim = val('limit');
    note('stop', (T.ll ? (T.llS ? `last ${short ? 'high' : 'low'} ${fmtP(T.llS.v)} · ` : `no ${short ? 'swing high above' : 'swing low below'} the price holds on this chart`) : '') + (e && st > 0 ? fromE(st, e) + (T.entry === 'stop' ? ' from entry' : T.entry === 'limit' ? ' from limit' : ' from price') : ''));
    note('tp', e && tp > 0 ? fromE(tp, e) : '');
    note('limit', RD.S.lastPx && lim > 0 ? fromE(lim, RD.S.lastPx) + ' from price' : '');
    for (const n of ['limit', 'stop', 'tp', 'margin', 'lev']) { const v = val(n); F(n).classList.toggle('bad', Number.isNaN(v)); }
    const go = $('[data-act="rx-review"]', rx), errs = check();
    go.className = 'tk2-go ' + (short ? 'down' : 'up');
    go.disabled = rp || !RD.S.lastPx || !!errs.length || T.busy || !!T.pvOpen;
    go.innerHTML = T.busy ? '<span class="spin-s"></span> Asking the bot…' : `Review ${T.mode === 'live' ? 'LIVE' : 'bot-paper'} ${short ? 'short' : 'long'} ${esc(c)}`;
    $('[data-act="rx-tg"]', rx).disabled = rp || !!errs.length || T.entry === 'stop';   // the Telegram panel has market and limit only
    const wt = $('[data-rx-wt]', rx);
    wt.className = 'rx-wt' + (web ? ' on' : web === false ? ' off' : '');
    wt.textContent = web == null ? 'Checking the bot…' : web ? 'Web trading on' : 'Web trading off — Telegram ✅ only';
    renderPv();
  }
  // your own checklist first (deskrules.js), before a real order's review or its Telegram panel; bot-paper goes straight on
  const rulesOK = async () => T.mode !== 'live' || !RD.rulesGate || RD.rulesGate(`${T.side === 'short' ? 'Short' : 'Long'} ${coin(RD.U.sym)} · ${T.entry === 'stop' ? 'stop entry' : T.entry}${T.entry !== 'market' && val('limit') > 0 ? ' ' + fmtP(val('limit')) : ''} · real money`);
  async function review() {
    if (check().length || T.busy || RD.R.on || !(await rulesOK())) return;
    if (check().length || T.busy || RD.R.on) return;   // the price can have crossed a level while the rules were read
    const b = body();
    T.busy = true; renderT();
    let r;
    try { r = await call('/api/trade/preview', b); } catch (e) { T.busy = false; T.pvErr = e.message; T.pvOpen = (e.data && e.data.open) || null; renderT(); return; }
    T.busy = false;
    if (r.webTrading != null) L.web = !!r.webTrading;
    const s = r.setup; Object.assign(T, { pv: s, pvKey: JSON.stringify(b), pvAt: Date.now(), pvErr: null, pvOpen: null }); renderT(); RD.syncLines();
    const long = s.direction === 'long', liveM = s.mode === 'live';
    const title = `${liveM ? 'Live' : "Bot's paper"} ${long ? 'long' : 'short'} ${esc(s.symbol)} <span class="xex">${esc(String(s.exchange || '').toUpperCase())}</span>`;
    const lead = `<p class="xlead">${liveM ? '<span class="rx-badge sm"><i></i>Real money</span> ' : ''}The bot will place exactly this order${liveM ? ' with your exchange account' : ''}:</p>`;
    // cur = what the dialog shows and what Place sends: always the same body the bot last priced. Changing the margin or
    // leverage here asks the bot again; Place stays locked until the new exact order is on screen.
    const cur = { b, s, gen: 0, stale: false };
    const placeLbl = x => `Place ${x.mode === 'live' ? 'LIVE' : 'paper'} ${long ? 'long' : 'short'} · max loss ${money(+x.maxLoss)}`;
    const okLbl = x => ((x.errors || []).length ? 'Fix the problems above first' : !L.web ? `${ic('send')} Send to Telegram` : placeLbl(x));
    const stopNote = x => (x.stopEntry && !(x.errors || []).length ? '<p class="xnote">The exchange enters at market when price reaches your level, so a fast move can fill past it and lose more than the max loss shown. The bot adds your stop and TPs within seconds of the fill.</p>' : '');
    const waitNote = x => { const t = waitText(x.symbol || RD.U.sym, x.entryType === 'market'); return t ? `<p class="xnote">${esc(t)}</p>` : ''; };
    const tail = x => notes(x) + stopNote(x) + waitNote(x) + ((x.errors || []).length ? '<p class="xnote">Change the size above, or fix it in the ticket and review again.</p>'
      : !L.web ? `<p class="xnote">Web trading is off, so this desk can't place it. Send it to your Telegram /${x.direction} panel and tap ✅ there — or send <code>/webtrade on</code> first.</p>` : '');
    const levs = [2, 3, 5, 10, 20];
    const sizeRow = x => `<div class="xsize" data-xsize><label>Margin<span class="xin"><i>$</i><input inputmode="decimal" autocomplete="off" data-xs="margin" value="${+x.margin || ''}" aria-label="Margin in dollars"></span></label>` +
      `<label>Leverage<span class="xin"><input inputmode="numeric" autocomplete="off" data-xs="lev" value="${+x.leverage || ''}" aria-label="Leverage"><i>×</i></span></label>` +
      `<span class="xlevs" role="group" aria-label="Leverage">${levs.map(l => `<button type="button" data-xlev="${l}"${+x.leverage === l ? ' class="on"' : ''}>${l}×</button>`).join('')}</span>` +
      `<p class="xsnote" data-xsnote>Change the size here — the bot works the exact order out again before you can place it.</p></div>`;
    const ctx = {
      title, tone: long ? 'up' : 'down', html: lead + sizeRow(s) + `<div class="xrows" data-xrows>${orderRows(s, true)}${tail(s)}</div>`, ok: okLbl(s),
      run: async () => {
        if (cur.stale) throw new Error('The size changed — wait for the new order.');
        const body = cur.b, x = cur.s;
        if ((x.errors || []).length) throw new Error((x.errors || [])[0]);
        if (!L.web) return sendPanel(body);
        const res = await write('/api/trade/open', body, 60000);
        return res.stopEntry ? `Stop entry #${res.id} placed on ${String(x.exchange || 'the exchange').toUpperCase()}. The bot sets the stop and TPs right after it fills.`
          : res.kind === 'limit' ? `Limit order #${res.id} placed${res.onBook ? ' on the exchange order book' : ''}. The bot sets the stop and TPs when it fills.`
          : `${long ? 'Long' : 'Short'} ${x.symbol} opened at ${fmtP(res.entry)} with its stop and TPs.`;
      },
      after: () => { if (!L.web) return; for (const n of ['limit', 'stop', 'tp']) F(n).value = ''; T.llV = ''; T.entry = 'market'; T.tp = 'plan'; T.pv = null; renderT(); RD.syncLines(); poll(true); RD.setBTab('real'); },
    };
    ask(ctx);
    const okb = () => xb.querySelector('[data-xok]'), sNote = () => xb.querySelector('[data-xsnote]');
    const lockOk = (txt, on) => { const k = okb(); if (!k) return; k.disabled = on; k.innerHTML = txt; ctx.ok = txt; };
    if ((s.errors || []).length) lockOk(okLbl(s), true);
    let qT = null;
    async function requote() {
      clearTimeout(qT);
      if (XC !== ctx || ctx.busy) return;
      const mi = xb.querySelector('[data-xs="margin"]'), li = xb.querySelector('[data-xs="lev"]');
      const m = num(mi.value), l = num(li.value);
      const bad = !(m > 0) || m > 100000 ? 'Margin must be a positive number of dollars.' : !(l >= 1 && l <= 125) ? 'Leverage must be 1–125.' : '';
      mi.classList.toggle('bad', !(m > 0) || m > 100000); li.classList.toggle('bad', !(l >= 1 && l <= 125));
      $$('[data-xlev]', xb).forEach(btn => btn.classList.toggle('on', +btn.dataset.xlev === Math.round(l)));
      if (bad) { cur.stale = true; sNote().className = 'xsnote xbad'; sNote().textContent = bad; lockOk(okLbl(cur.s), true); return; }
      const nb = Object.assign({}, cur.b, { margin: m, leverage: Math.round(l) });
      if (JSON.stringify(nb) === JSON.stringify(cur.b)) { cur.stale = false; sNote().className = 'xsnote'; sNote().textContent = 'Change the size here — the bot works the exact order out again before you can place it.'; lockOk(okLbl(cur.s), !!(cur.s.errors || []).length); return; }
      const g = ++cur.gen; cur.stale = true;
      lockOk('<span class="spin-s"></span> Asking the bot for the new order…', true);
      sNote().className = 'xsnote'; sNote().textContent = `${money(m)} × ${Math.round(l)}× — asking the bot…`;
      let r2;
      try { r2 = await call('/api/trade/preview', nb); } catch (e) {
        if (g !== cur.gen || XC !== ctx) return;
        sNote().className = 'xsnote xbad'; sNote().textContent = 'The bot did not accept it: ' + e.message; lockOk(okLbl(cur.s), true); return;
      }
      if (g !== cur.gen || XC !== ctx) return;
      const x = r2.setup; cur.b = nb; cur.s = x; cur.stale = false;
      if (r2.webTrading != null) L.web = !!r2.webTrading;
      xb.querySelector('[data-xrows]').innerHTML = orderRows(x, true) + tail(x);
      sNote().className = 'xsnote ok'; sNote().textContent = `Updated: ${money(+x.margin)} × ${x.leverage}× = ${money(+x.posSize)} position · max loss ${money(+x.maxLoss)}. The ticket has this size too.`;
      lockOk(okLbl(x), !!(x.errors || []).length);
      F('margin').value = String(m); F('lev').value = String(Math.round(l));   // the ticket follows what you set here
      Object.assign(T, { pv: x, pvKey: JSON.stringify(body()), pvAt: Date.now(), pvErr: null, pvOpen: null }); renderT(); RD.syncLines();
    }
    ctx.requote = requote;
    ctx.requoteSoon = () => { if (ctx.busy) return; clearTimeout(qT); cur.stale = true; lockOk('Waiting for you to finish typing…', true); qT = setTimeout(requote, 600); };
  }
  async function sendPanel(b) {
    const r = await write('/api/trade/panel', b);
    const p = r.panel;
    return p && p.entry ? `Sent to Telegram: ${b.direction} ${b.symbol} — tap ✅ in the panel to place it.` : 'Sent to Telegram — tap ✅ in the /' + b.direction + ' panel to place it.';
  }
  function fitMargin() {
    const risk = val('risk'), e = refPx(), stop = val('stop') || (T.pv && T.pv.stopLoss), lev = val('lev') || (T.pv && T.pv.leverage);
    if (!(risk > 0)) return RD.toast('Type how many dollars you accept to lose at the stop.', 'down');
    if (!e) return RD.toast(T.entry === 'stop' ? 'Set the stop entry price first.' : T.entry === 'limit' ? 'Set the limit price first.' : 'Wait for the price.', 'down');
    if (!(stop > 0)) return RD.toast('Set a stop first (or let the bot preview its saved stop).', 'down');
    if (!(lev > 0)) return RD.toast('Set the leverage first.', 'down');
    const dist = Math.abs(e - stop) / e; if (!(dist > 0)) return RD.toast('The stop is at the entry.', 'down');
    const pos = risk / (dist + 0.001), margin = Math.floor(pos / lev * 100) / 100;   // 0.1 %: taker fee in and out
    F('margin').value = margin; schedule(); renderT();
    RD.toast(`Margin ${money(margin)} × ${lev}× = ${money(margin * lev)}: the stop ${(dist * 100).toFixed(2)}% away loses ≈ ${money(risk)} with fees.`);
  }

  // ------------------------------------------------------------------ trading on the chart: the real-money side
  // The chart's menu (right-click, long-press, the + at the price axis) gets a Real section: this coin's real position and
  // limit order (stop / TP / limit here, close, cancel — each through its confirm dialog), or a new real limit order planned
  // on the chart. A ⚡ real plan and the chart's Real Buy / Sell fill this ticket and open the review: the bot's exact order,
  // then Place. Nothing real is sent from the menu itself.
  const openReal = () => { if (RD.realSub) RD.realSub('order'); if (phone()) RD.openSheet('real'); else RD.sideTab('real'); };
  const needWeb = f => () => { if (!L.web) { RD.toast(offTitle, 'down'); return; } f(); };
  RD.ext.realActive = () => !$('[data-pane="real"]').hidden;
  RD.ext.realSize = () => ({ margin: val('margin') > 0 ? val('margin') : null, lev: val('lev') > 0 ? Math.round(val('lev')) : null });
  // your saved size (/long · /short settings), as the bot's last preview read it while the ticket's own fields were blank —
  // the chart's plan bar uses it to show the $ at the stop / target when its size is left blank
  RD.ext.realSaved = side => { const s = T.pv; if (!s || s.direction !== (side === 1 ? 'long' : 'short')) return null; const m = !(val('margin') > 0) ? +s.margin : null, l = !(val('lev') > 0) ? +s.leverage : null; return m > 0 || l > 0 ? { margin: m > 0 ? m : null, lev: l > 0 ? l : null } : null; };
  RD.ext.quickReal = q => {
    if (RD.R.on) { RD.toast('Real trading is on the live chart: exit the replay first.', 'down'); return; }
    if (q.keep) {   // Real Buy / Sell on the chart: the ticket as it is, at market, on that side
      if (T.side !== q.side) { F('stop').value = ''; F('tp').value = ''; T.tp = 'plan'; T.llV = ''; }   // 'stop at last low' on: refilled for this side
      T.side = q.side; T.entry = 'market'; F('limit').value = '';
    } else {
      T.side = q.side; T.entry = q.kind === 'market' ? 'market' : q.kind === 'stop' ? 'stop' : 'limit';
      F('limit').value = q.entry ? RD.util.rt(q.entry) : ''; F('stop').value = q.sl ? q.sl : ''; F('tp').value = q.tp ? q.tp : ''; T.tp = q.tp ? 'price' : 'plan';
      if ('margin' in q) F('margin').value = q.margin > 0 ? String(q.margin) : '';   // the plan bar's size (blank = saved)
      if ('lev' in q) F('lev').value = q.lev > 0 ? String(q.lev) : '';
    }
    Object.assign(T, { pv: null, pvErr: null, pvOpen: null });
    openReal(); renderT(); RD.syncLines();
    const errs = check();
    if (errs.length) { RD.toast(errs[0], 'down'); return; }
    review().then(() => {   // refused before the dialog: say why where you clicked
      if (T.pvOpen) RD.toast(T.pvOpen.mode === 'live' ? `You already have a real ${T.pvOpen.direction || ''} on ${base(RD.U.sym)} — one real trade per coin. It is in the Real tab below.` : `You already have a bot-paper ${T.pvOpen.direction || ''} on ${base(RD.U.sym)} — one bot-paper trade per coin (a live one is fine beside it).`, 'down');
      else if (T.pvErr && xm.hidden) RD.toast('The bot did not accept it: ' + T.pvErr, 'down');
    });
  };
  // The bot keeps one position a coin. An open real position blocks a new order on that coin; waiting orders don't:
  // a coin can have a buy limit below and a sell limit above (or stop entries) at once, and when one fills the bot
  // cancels the others (manualLimitOrders checkRealOrder: a trade open on the coin → its other orders come off).
  function coinOrders(sym = RD.U.sym) { const b = base(sym); return ((L.d && L.d.orders) || []).filter(q => base(q.symbol) === b); }
  function oneOrd(o) { return `${o.direction} ${o.stopEntry ? 'stop entry' : 'limit'} ${px(+o.limitPrice, o.symbol)}`; }
  // "your long limit 44,159.3 stays too · …" — the line a new order on a coin with waiting orders shows
  function waitText(sym, market) { const O = coinOrders(sym); if (!O.length) return '';
    const w = O.map(oneOrd).join(' and ');
    return market ? `Your ${w} on ${base(sym)} will be cancelled once this opens: the bot keeps one position a coin.`
      : `Your ${w} on ${base(sym)} stays too. The bot keeps one position a coin: when one fills, it cancels the other${O.length > 1 ? 's' : ''}.`; }
  RD.ext.realBusy = () => { const b = base(RD.U.sym), p = ((L.d && L.d.positions) || []).find(q => base(q.symbol) === b); return p ? `Real ${p.direction} open on ${b}` : ''; };
  RD.ext.realWaiting = () => coinOrders().map(oneOrd).join(' + ');
  RD.ext.menu.push(ctx => {
    if (ctx.replay) return '';
    const v = ctx.price, b = base(ctx.sym), d = L.d || {}, items = [], off = L.web === false;
    const opts = (o) => Object.assign({ dis: off }, o);
    for (const p of (d.positions || []).filter(q => base(q.symbol) === b).slice(0, 2)) {
      const L2 = p.direction === 'long', lv = live(p), m = lv.m;
      items.push(`<p class="tm-h2"><i class="rdot"></i>Real ${esc(p.direction)} · ${esc(p.exchange || '')} · <span class="${(lv.pnl || 0) >= 0 ? 'up' : 'down'}">${lv.pnl == null ? '—' : sgn(lv.pnl)}</span></p>`);
      if (m && (L2 ? v < m : v > m)) items.push(ctx.item(`Move the real stop to ${fp(v)}`, `stop now ${px(p.stop, p.symbol)}`, needWeb(() => askStop(p, v)), opts({ icon: 'shield', tone: 'warn' })));
      else if (m) { const open = (p.tps || []).filter(t => !t.hit); if (open.length) items.push(ctx.chips(`Real TP to ${fp(v)}:`, open.map(t => [`TP${t.n}`, needWeb(() => askTp(p, t.n, v))]), opts({ icon: 'target', tone: 'up' }))); }
      items.push(ctx.item('Close the real position at market', '', () => action('close', p.id), opts({ icon: 'circle-x', tone: 'down' })));
    }
    for (const o of (d.orders || []).filter(q => base(q.symbol) === b).slice(0, 2)) {
      const L2 = o.direction === 'long', lim = +o.limitPrice, oName = o.stopEntry ? 'stop entry' : 'limit', canMove = o.stopEntry ? (L2 ? v > ctx.px : v < ctx.px) : (L2 ? v < ctx.px : v > ctx.px);
      items.push(`<p class="tm-h2"><i class="rdot"></i>Real ${esc(o.direction)} ${oName} ${px(lim, o.symbol)}</p>`);
      if (canMove) items.push(ctx.item(`Move the real ${oName} to ${fp(v)}`, '', needWeb(() => askOrder(o, 'limit', v)), opts({ icon: 'crosshair' })));
      if (L2 ? v < lim : v > lim) items.push(ctx.item(`Real order stop at ${fp(v)}`, `now ${px(o.stop, o.symbol)}`, needWeb(() => askOrder(o, 'ostop', v)), opts({ icon: 'shield', tone: 'warn' })));
      else items.push(ctx.item(`Real order TP1 at ${fp(v)}`, `now ${px(o.tp1, o.symbol)}`, needWeb(() => askOrder(o, 'otp', v)), opts({ icon: 'target', tone: 'up' })));
      items.push(ctx.item(`Cancel the real ${oName}${o.stopEntry ? '' : ' order'}`, '', () => action('cancel', o.id), opts({ icon: 'circle-x', tone: 'down' })));
    }
    const hasPos = (d.positions || []).some(q => base(q.symbol) === b), nOrd = items.length;
    if (nOrd && !hasPos) items.push(`<p class="tm-note">You can add another order: the bot keeps one position a coin, so when one fills it cancels the other.</p>`);
    if (!hasPos) {   // a new real order: a limit waits for price to come back, a stop entry goes with the move
      const side = ctx.below ? 'long' : 'short';
      if (!ctx.realFirst) items.push(ctx.item(`⚡ Real ${side} limit from ${fp(v)}`, 'then click the stop and TP1 — you review it before it is placed', () => RD.qStart(v, true), { icon: 'zap', tone: ctx.below ? 'up' : 'down' }));
      items.push(ctx.item(`Real ticket: ${side} limit at ${fp(v)}`, 'fill the ticket, set the rest there', () => { T.side = side; T.entry = 'limit'; F('stop').value = ''; F('tp').value = ''; setF('limit', v); RD.syncLines(); openReal(); }, { icon: 'crosshair' }));
      const stopSide = ctx.below ? 'short' : 'long';
      items.push(ctx.item(`Real ticket: ${ctx.below ? 'sell' : 'buy'} stop at ${fp(v)}`, `${stopSide} when price ${ctx.below ? 'falls' : 'rises'} to here`, () => { T.side = stopSide; T.entry = 'stop'; F('stop').value = ''; F('tp').value = ''; setF('limit', v); RD.syncLines(); openReal(); }, { icon: ctx.below ? 'arrow-down-right' : 'arrow-up-right', tone: ctx.below ? 'down' : 'up' }));
      const e0 = refPx(), okS = e0 && (T.side === 'long' ? v < e0 : v > e0), okT = e0 && (T.side === 'long' ? v > e0 : v < e0);
      if (okS) items.push(ctx.item(`Real ticket: stop at ${fp(v)}`, `${T.side} ticket`, () => { setF('stop', v); RD.syncLines(); openReal(); }, { icon: 'shield' }));
      if (okT) items.push(ctx.item(`Real ticket: TP1 at ${fp(v)}`, `${T.side} ticket`, () => { setF('tp', v); RD.syncLines(); openReal(); }, { icon: 'target' }));
    }
    if (off) items.push('<p class="tm-note">Web trading is off — the ⚡ plan can still go to your Telegram panel. Send <code>/webtrade on</code> to act from here.</p>');
    return ctx.sec('<i class="rdot"></i>Real money', items, 'tm-real');
  });

  // ------------------------------------------------------------------ what the bot did with a pump signal
  // The server sends state (traded | skipped | paper | noenter | waiting | unposted), a short tag and the full note
  // (simApi botDecision). The mark is the same in the Watchlist → Bot coins, the Signals tab and the chart's Signal tag.
  const cap = t => String(t || '').charAt(0).toUpperCase() + String(t || '').slice(1);
  function markText(s) {
    if (s.state === 'traded') {
      const tr = s.trade || {};
      return `${s.kind === 'switch' ? '🔀 Switch' : '🤖 Auto'} ${s.side || 'short'}${tr.mode === 'paper' ? ' (paper)' : ''} · ${tr.status === 'open' ? 'open' : s.tag}`;
    }
    if (s.state === 'skipped') return '⏭ Skipped · ' + s.tag;   // a day-off / lab paper result is in the note
    if (s.state === 'paper') return '📝 Paper only' + (s.paper && s.paper.status === 'closed' && s.paper.pnl != null ? ' · ' + sgn(+s.paper.pnl) : '');
    if (s.state === 'noenter') return '⌛ ' + (s.tag === 'no ENTER' ? 'No ENTER' : cap(s.tag));
    if (s.state === 'waiting') return s.tag === 'sweep wait' ? '🎯 Waiting for the sweep' : '👀 Watching for ENTER';
    if (s.state === 'unposted') return '⏸ Not posted';
    return cap(s.tag || '');
  }
  const markTone = s => (s.state === 'traded' ? (s.trade && s.trade.status === 'open' ? 'warn' : s.trade && +s.trade.pnl < 0 ? 'down' : 'up') : s.state);
  const botMark = s => (s.state ? `<span class="bm ${markTone(s)}" title="${esc(s.note || '')}">${esc(markText(s))}</span>` : '');
  // the chart tag: the signal and what came of it, in a few words (the Bot short / Exit tags show the trade itself)
  const tagWord = s => (s.state === 'traded' ? '' : s.state === 'skipped' ? ' · skipped: ' + s.tag : s.state === 'paper' ? ' · paper only' : s.state === 'noenter' ? ' · ' + s.tag : s.state === 'waiting' ? ' · ' + s.tag : '');

  // ------------------------------------------------------------------ signals: recent pump signals and the bot's trades
  // the bot sends signal / trade times as epoch ms (simApi iso()); older rows or other callers may send ISO text: read both
  const tms = v => (v == null || v === "" ? NaN : typeof v === "number" ? v : /^\d{9,}$/.test(String(v)) ? +v : Date.parse(v));
  const G = { tab: store.get('rd-adm-sigtab', 'sig'), days: store.get('rd-adm-sigdays', 14), q: '', sigs: [], unposted: [], trades: [], at: 0, err: null, busy: false, show: store.get('rd-adm-sigmarks', true),
    cleared: store.get('rd-adm-sigclr', null) || {} };   // { SUIUSDT: t } from the old 🤖 Clear: moved into the desk's trade-marks clear on load
  const saveClr = () => store.set('rd-adm-sigclr', G.cleared);
  const sigBox = $('[data-sigs]');
  async function loadSigs(force) {
    if (G.busy || (!force && Date.now() - G.at < 120000)) return;
    G.busy = true; if (!G.at) renderSigs();
    try {
      const [s, t] = await Promise.all([call(`/api/sim/signals?days=${G.days}`), call(`/api/sim/trades?days=${G.days}`)]);
      G.sigs = s.signals || []; G.unposted = s.unposted || []; G.trades = t.trades || []; G.err = null; G.at = Date.now();
    } catch (e) { G.err = e.message; } finally { G.busy = false; renderSigs(); markKey = ''; marksTick(); }
  }
  const sigVisible = () => !$('[data-pane="sig"]').hidden;
  function renderSigs() {
    const q = G.q.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const top = `<div class="sg-top"><div class="rx-seg" role="tablist"><button type="button" data-sgtab="sig" class="${G.tab === 'sig' ? 'on' : ''}">Pump signals <b>${G.sigs.length}</b></button><button type="button" data-sgtab="tr" class="${G.tab === 'tr' ? 'on' : ''}">Bot trades <b>${G.trades.length}</b></button></div>
      <div class="sg-tools"><span class="fld-in"><input data-sgq placeholder="Filter coin" value="${esc(G.q)}" autocomplete="off" spellcheck="false" aria-label="Filter by coin"></span>
      <select data-sgdays aria-label="Period">${[3, 7, 14, 30, 60].map(d => `<option value="${d}"${d === G.days ? ' selected' : ''}>${d} days</option>`).join('')}</select>
      <button type="button" class="dk-ib" data-act="sg-reload" aria-label="Reload" title="Reload">${ic('refresh-cw')}</button></div>
      <label class="sg-show"><input type="checkbox" data-sgshow${G.show ? ' checked' : ''}> Show them on the chart (never past the replay clock)</label>${Object.keys(G.cleared).length ? `<p class="sg-clr">Tags cleared on ${Object.keys(G.cleared).map(s => esc(base(s))).join(', ')} · <button type="button" class="lnk" data-act="sg-unclear">show them all again</button></p>` : ''}</div>`;
    let list = '';
    if (G.err) list = `<p class="xbad">${ic('circle-x')} ${esc(G.err)}</p>`;
    else if (!G.at) list = '<div class="pt-empty"><div><span class="spin-s"></span> Loading signals…</div></div>';
    else if (G.tab === 'sig') {
      const rows = G.sigs.filter(s => !q || base(s.symbol).includes(q));
      list = rows.length ? rows.map(s => {
        const t = tms(s.t), weak = s.pumpPct != null && s.pumpPct < 40, here = onChart(s.symbol);
        return `<div class="sg${here ? ' here' : ''}" data-sgo="${esc(s.symbol)}|${t}"><div class="sg-h"><b>${esc(base(s.symbol))}</b>${s.direction ? `<span class="sd ${s.direction === 'long' ? 'up' : 'down'}">${esc(String(s.direction).toUpperCase())}</span>` : ''}${weak ? '<span class="sg-weak">WEAK</span>' : ''}<time title="${esc(new Date(t).toUTCString())}">${ago(t)}</time></div>
          ${s.state ? `<div class="sg-bm">${botMark(s)}</div>` : ''}<div class="sg-m"><span>Pump <b>${s.pumpPct != null ? '+' + Math.round(s.pumpPct) + '%' : '—'}</b></span>${s.score != null ? `<span>Score <b>${esc(s.score)}</b></span>` : ''}${s.funding != null ? `<span>Funding <b>${(+s.funding).toFixed(4)}%</b></span>` : ''}${s.price ? `<span>@ <b>${fmtP(+s.price)}</b></span>` : ''}</div>
          <div class="sg-a"><button type="button" data-sgact="chart">${ic('chart-candlestick')} Chart</button><button type="button" data-sgact="replay">${ic('rewind')} Replay from the signal</button></div></div>`;
      }).join('') : `<div class="pt-empty">No pump signals${q ? ' for ' + esc(q) : ''} in the last ${G.days} days.</div>`;
    } else {
      const rows = G.trades.filter(t => !q || base(t.symbol).includes(q));
      list = rows.length ? rows.map(t => {
        const t0 = tms(t.t), open = !t.t1, pnl = t.pnl != null ? +t.pnl : null;
        return `<div class="sg${onChart(t.symbol) ? ' here' : ''}" data-sgo="${esc(t.symbol)}|${t0 - 15 * MIN}|${exOf(t.exchange)}"><div class="sg-h"><b>${esc(base(t.symbol))}</b>${sideTag(t.direction)}<span class="muted">#${t.id}</span><time title="${esc(new Date(t0).toUTCString())}">${ago(t0)}</time></div>
          <div class="sg-m"><span>${open ? '<b class="warn">Open</b>' : `P&amp;L <b class="${(pnl || 0) >= 0 ? 'up' : 'down'}">${pnl == null ? '—' : sgn(pnl)}</b>`}</span>${t.reason ? `<span>${esc(String(t.reason).replace(/_/g, ' '))}</span>` : ''}<span>${esc(t.exchange || '')}</span><span>entry <b>${fmtP(+t.entry)}</b></span></div>
          <div class="sg-a"><button type="button" data-sgact="chart">${ic('chart-candlestick')} Chart</button><button type="button" data-sgact="replay">${ic('rewind')} Replay 15 min before entry</button></div></div>`;
      }).join('') : `<div class="pt-empty">No bot trades${q ? ' for ' + esc(q) : ''} in the last ${G.days} days.</div>`;
    }
    const focusQ = document.activeElement && document.activeElement.matches && document.activeElement.matches('[data-sgq]');
    sigBox.innerHTML = top + `<div class="sg-list">${list}</div>`;
    if (focusQ) { const i = sigBox.querySelector('[data-sgq]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  }
  function tagList(all, sym = RD.U.sym) {   // all: ignore Clear (to count what it hides) · sym: the chart's coin (the Compare chart's too)
    const C = RD.COL, M = [], here = s => pair(s) === sym, kept = t => !(G.cleared[sym] >= t);
    for (const s of G.sigs) if (here(s.symbol) && (all || kept(tms(s.t)))) {
      const sw = s.kind === 'switch', long = sw && s.side === 'long';
      M.push({ t: tms(s.t), position: long ? 'belowBar' : 'aboveBar', color: C.warn, shape: long ? 'arrowUp' : 'arrowDown', text: (sw ? 'Switch ' + s.side : 'Signal') + (s.pumpPct != null ? ' +' + Math.round(s.pumpPct) + '%' : '') + tagWord(s), tm: true });
    }
    for (const u of G.unposted) if (here(u.symbol) && (all || kept(tms(u.t)))) M.push({ t: tms(u.t), position: 'aboveBar', color: C.muted, shape: 'circle', text: 'Not posted' + (u.pumpPct != null ? ' +' + Math.round(u.pumpPct) + '%' : '') + (u.run7d != null ? ' · 7d ' + (u.run7d >= 0 ? '+' : '') + Math.round(u.run7d) + '%' : ''), tm: true });
    for (const t of G.trades) if (here(t.symbol) && (all || kept(tms(t.t)))) {
      const sh = t.direction === 'short';
      M.push({ t: tms(t.t), position: sh ? 'aboveBar' : 'belowBar', color: C.pri, shape: sh ? 'arrowDown' : 'arrowUp', text: `Bot ${t.direction}`, tm: true });
      if (t.t1) M.push({ t: tms(t.t1), position: sh ? 'belowBar' : 'aboveBar', color: (+t.pnl || 0) >= 0 ? C.up : C.down, shape: 'circle', text: 'Exit ' + (t.pnl != null ? sgn(+t.pnl) : ''), tm: true });
    }
    return M;
  }
  RD.ext.marks.push(() => (G.show ? tagList() : []));
  RD.ext.botMarks = sym => (G.show ? tagList(false, sym) : []);   // the Compare chart's coin
  // Clear / Show cleared for these tags is the desk's "trade marks · Clear" legend button (they are tagged tm). Clears made with the old
  // 🤖 button move over to it once.
  if (Object.keys(G.cleared).length && RD.ext.tmAdopt) { RD.ext.tmAdopt(G.cleared); G.cleared = {}; saveClr(); }
  let markKey = '';
  function marksTick() {   // markers follow new candles and the replay clock (they never show what is still in the future)
    const b = RD.S.bars, k = `${RD.U.sym}|${RD.U.tf}|${b.length}|${b.length ? b[0][0] : 0}|${Math.floor(RD.util.nowT() / MIN)}|${G.at}|${G.show}|${G.cleared[RD.U.sym] || 0}`;
    if (k !== markKey) { markKey = k; RD.setMarkers(); }
  }

  // ------------------------------------------------------------------ Watchlist → Bot coins
  // Every coin the pump bot signalled in the last 24 h / 3 / 7 days, newest first: what it traded (auto shorts, switch longs /
  // shorts, with the result), what it skipped and why, signals that never said ✅ ENTER, and no-spot pumps it left out.
  // A coin's row opens its chart (on the signal's exchange); ⏪ replays from that signal. Its own sub-tab at the top of the
  // Watchlist (My coins | 🤖 Bot coins), so a long Watchlist never pushes it out of sight.
  const BC = { days: store.get('rd-adm-bcdays', 3), f: store.get('rd-adm-bcf', 'all'), sigs: [], unposted: [], at: 0, err: null, busy: false, px: {}, pxAt: 0, q: '',
    sub: store.get('rd-adm-wlsub', 'bot') };
  const bcBox = $('[data-wlbot]');
  const watchOn = () => { const p = $('[data-pane="watch"]'); return !!p && !p.hidden && BC.sub === 'bot' && (!phone() || !!(p.closest('.dk-side') || {}).classList?.contains('open')); };
  function wlSub(v) {
    BC.sub = v === 'mine' ? 'mine' : 'bot'; store.set('rd-adm-wlsub', BC.sub);
    $$('[data-wlsub]').forEach(b => { const on = b.dataset.wlsub === BC.sub; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    $$('[data-wlsubpane]').forEach(p => { p.hidden = p.dataset.wlsubpane !== BC.sub; });
    if (BC.sub === 'bot') { renderBC(); loadBC(); pricesBC(true); }
  }
  async function loadBC(force) {
    if (!bcBox || BC.busy || (!force && Date.now() - BC.at < 120000)) return;
    BC.busy = true; if (!BC.at) renderBC();
    try { const j = await call('/api/sim/signals?days=7'); BC.sigs = j.signals || []; BC.unposted = j.unposted || []; BC.err = null; BC.at = Date.now(); }
    catch (e) { BC.err = e.message; } finally { BC.busy = false; renderBC(); pricesBC(true); }
  }
  function bcGroups(days = BC.days) {   // → [{ sym, ex, list }] per coin, newest signal first; list unfiltered
    const cut = Date.now() - days * DAY, by = new Map();
    const all = BC.sigs.concat(BC.unposted).map(s => ({ ...s, t: tms(s.t) })).filter(s => s.t >= cut).sort((a, b) => b.t - a.t);
    for (const s of all) { const k = pair(s.symbol); if (!by.has(k)) by.set(k, { sym: k, ex: exOf(s.ex), list: [] }); by.get(k).list.push(s); }
    return [...by.values()];
  }
  const isSkip = s => s.state !== 'traded' && s.state !== 'waiting';
  const bcKeep = s => BC.f === 'all' || (BC.f === 'traded' ? s.state === 'traded' : isSkip(s));
  // the search box: a coin's name (PHAROS), or words from the rows (switch, short, long, auto, paper, day off…); every word must match.
  // A word that is part of a listed coin's name means that coin (PUMP is the coin, not "Pump short").
  function bcSearch(groups) {
    const words = BC.q.toLowerCase().split(/\s+/).map(w => w.replace(/^\$/, '').replace(/(.)[/-]?usdt?$/, '$1')).filter(Boolean);
    const nm = g => base(g.sym).toLowerCase();
    for (const w of words) {
      const coin = groups.some(g => nm(g).includes(w));
      groups = coin ? groups.filter(g => nm(g).includes(w))
        : groups.map(g => ({ ...g, list: g.list.filter(s => (markText(s) + ' ' + bcMeta(s)).toLowerCase().includes(w)) })).filter(g => g.list.length);
    }
    return groups;
  }
  const bcMeta = s => (s.state === 'unposted' ? 'No-spot pump' : s.kind === 'switch' ? 'Switch ' + s.side : 'Pump short') + (s.pumpPct != null ? ' +' + Math.round(s.pumpPct) + '%' : '') + ' · ' + ago(s.t);

  // ---- Bot coins → 🔔 alerts (the server checks them every minute: src/collectors/botCoinAlerts.js)
  // A Telegram DM with the desk closed, a toast + chime on an open desk, a dashed line on the coin's chart. Set by hand from a
  // signal's 🔔 (signal price, pump top, the plan's TP1 / stop, % from the signal or from now, any price, a note, how long it
  // waits) or by the auto rule on each new coin the bot skips (which kinds, which skip reasons, falls / rises X%, pump top).
  const BA = { list: [], auto: null, status: null, last: 0, at: 0, err: null, busy: false, open: '', panel: store.get('rd-adm-bapanel', false),
    keep: store.get('rd-adm-bakeep', 24), from: store.get('rd-adm-bafrom', 'now'), cust: '', note: '' };
  const BA_STATES = [['skipped', 'Skipped by a rule'], ['noenter', 'No ENTER'], ['unposted', 'Not posted'], ['paper', 'Paper only']];
  const BA_TAGS = ['BTC pause', 'day off', 'max open', 'daily loss stop', 'spot-led', 'no spot', 'crowd skip', 'squeeze skip', 'WEAK + funding', 'already open',
    'margin too small', 'exchange refused', 'no sweep', 'sweep missed', 'at the sweep', 'not traded', 'error'];
  const KEEPS = [[6, '6h'], [24, '24h'], [72, '3d'], [168, '7d'], [720, '30d']];
  const keepTxt = h => (KEEPS.find(k => k[0] === h) || [0, h + 'h'])[1];
  const baWaiting = () => { const t = Date.now(); return BA.list.filter(a => !a.fired && !(a.until && a.until <= t)); };
  const baOn = sym => baWaiting().filter(a => a.sym === sym);
  const left = t => { const m = Math.max(0, Math.round((t - Date.now()) / MIN)); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd ' + (Math.floor(m / 60) % 24) + 'h'; };
  const nowPx = sym => { const d = BC.px[sym]; return d && d.px > 0 ? d.px : null; };
  function baTake(j) {
    if (!j) return;
    BA.list = j.alerts || []; BA.auto = j.auto || BA.auto; BA.status = j.status || null; BA.at = Date.now(); BA.err = null;
    if (BA.last) for (const e of j.events || []) baRing(e);   // the first load only learns where the alerts are up to
    if (j.last) BA.last = Math.max(BA.last, j.last);
    RD.syncLines();
  }
  async function loadBA() {
    if (BA.busy) return;
    BA.busy = true;
    try { baTake(await call('/api/botalerts' + (BA.last ? '?since=' + BA.last : ''))); } catch (e) { BA.err = e.message; } finally { BA.busy = false; }
    renderBC();
  }
  async function baPost(body, okMsg) {
    let j = null;
    try { j = await call('/api/botalerts' + (BA.last ? '?since=' + BA.last : ''), body); baTake(j); if (okMsg) RD.toast(okMsg, 'up'); } catch (e) { RD.toast(e.message, 'down'); loadBA(); }
    renderBC();
    return j;
  }
  async function baAdd(o) {
    const j = await baPost({ add: { ...o, until: Date.now() + BA.keep * 3600e3 } }), a = j && j.added;
    if (a) RD.toast(`🔔 Alert set: ${base(a.sym)} ${a.dir === 1 ? 'rises to' : 'falls to'} ${fmtP(a.p)} (now ${fmtP(a.ref)}, ${pct((a.p / a.ref - 1) * 100)}). Telegram + this desk, for ${keepTxt(BA.keep)}.`, 'up');
    return !!a;
  }
  const baAuto = patch => { BA.auto = { ...BA.auto, ...patch }; renderBC();
    return baPost({ auto: patch }, patch.on === true ? '🔔 Auto alerts on: each new coin the bot skips gets its alerts in Telegram and here.' : patch.on === false ? 'Auto alerts off. Alerts already set keep waiting.' : ''); };
  const baChime = () => { if (RD.sound) RD.sound.start('ba', 'coin'); };   // desksound.js: not while muted
  function baRing(e) {
    if (RD.sound && !RD.sound.claim('ba' + e.id)) return;   // another desk tab has it
    RD.toast(e.title + ' · ' + e.body, e.tone);
    baChime();
    if (RD.sound) RD.sound.played(e.title);
    if ((document.hidden || !document.hasFocus()) && 'Notification' in window && Notification.permission === 'granted') {
      try { const n = new Notification(e.title, { body: e.body, tag: 'rd-ba' + e.id, icon: '/icon.svg' }); n.onclick = () => { window.focus(); n.close(); RD.setSymbol(e.sym, e.ex); }; } catch (x) { /* not allowed here */ }
    }
  }
  // the one-tap levels for a signal: its own price, the pump top, the plan's TP1 / stop, % from the signal, % from now
  function baPresets(s, sym) {
    const now = nowPx(sym), sp = +s.price, out = [];
    const add = (p, label, what, grp = 'lvl') => { if (p > 0 && isFinite(p)) out.push({ p, label, what, grp, d: now ? (p / now - 1) * 100 : null }); };
    if (sp > 0) add(sp, 'Signal price', 'back to the signal price');
    if (s.high24 > 0) add(s.high24 * 1.001, 'Pump top', 'breaks the pump top');
    const side = s.kind === 'switch' && s.side === 'long' ? 'long' : 'short', W = side === 'long' ? 'Long' : 'Short';
    if (s.tp1 > 0) add(+s.tp1, W + ' TP1', side + ' plan TP1');
    if (s.stop > 0) add(+s.stop, W + ' stop', side + ' plan stop');
    if (sp > 0) for (const v of [-20, -10, 10, 20]) add(sp * (1 + v / 100), (v > 0 ? '+' : '−') + Math.abs(v) + '%', `${v > 0 ? 'rises' : 'falls'} ${Math.abs(v)}% from the signal`, 'sig');
    if (now) for (const v of [-10, -5, 5, 10]) add(now * (1 + v / 100), (v > 0 ? '+' : '−') + Math.abs(v) + '%', `${Math.abs(v)}% ${v > 0 ? 'above' : 'below'} the price when set`, 'now');
    return out;
  }
  // the typed level: a price (0.185) or a % (−8%, +12%) from now or from the signal price
  function baCustom(s, sym) {
    const raw = String(BA.cust || '').trim().replace(/[−–]/g, '-').replace(/,/g, '').replace(/\s+/g, '');
    const m = raw.match(/^([+-]?\d*\.?\d+)%$/);
    if (m) {
      const v = +m[1], sig = BA.from === 'signal', ref = sig ? +s.price : nowPx(sym);
      if (!v) return { err: 'Type a % other than 0, like −8% or +12%.' };
      if (!(ref > 0)) return { err: sig ? 'This signal has no price on record. Use “from now”.' : `No live ${base(sym)} price yet. Try again in a moment.` };
      return { p: ref * (1 + v / 100), what: `${Math.abs(v)}% ${v > 0 ? 'above' : 'below'} ${sig ? 'the signal price' : 'the price when set'}` };
    }
    const p = parseFloat(raw);
    return /^\d*\.?\d+$/.test(raw) && p > 0 ? { p, what: '' } : { err: 'Type a price (like 0.185) or a % (like −8% or +12%).' };
  }
  const baItem = a => {
    const t = Date.now(), out = !a.fired && a.until && a.until <= t;
    return `<li class="${a.fired ? 'hit' : out ? 'out' : ''}" data-bago="${esc(a.sym)}|${a.ex}"><span class="wb-ai">${a.fired ? '✓' : out ? '⌛' : '🔔'} <b>${esc(base(a.sym))}</b> ${a.dir === 1 ? 'rises to' : 'falls to'} <span class="mono">${fmtP(a.p)}</span>${a.what ? ' · ' + esc(a.what) : ''}${a.by === 'auto' ? ' · auto' : ''}${a.note ? ' · “' + esc(a.note) + '”' : ''}
      <small>${a.fired ? 'hit ' + ago(a.fired) + (a.hit ? ' · price then ' + fmtP(a.hit) : '') : out ? 'ran out ' + ago(a.until) : (a.until ? left(a.until) + ' left' : 'no end') + (a.ref ? ' · set at ' + fmtP(a.ref) : '')}</small></span>
      <button type="button" class="dk-ib" data-badel="${esc(a.id)}" aria-label="Delete this alert" title="Delete">${ic('x')}</button></li>`;
  };
  function baPreRows(s, sym, have) {
    const P = baPresets(s, sym), off = x => have(x.p) || (x.d != null && Math.abs(x.d) < 0.05);
    const away = x => (x.d != null ? `<i class="${x.d < 0 ? 'down' : 'up'}">${pct(x.d)}</i>` : '');
    const big = P.filter(x => x.grp === 'lvl').map(x => `<button type="button" data-bap="${x.p}" data-baw="${esc(x.what)}"${off(x) ? ' disabled' : ''}><b>${esc(x.label)}</b><span class="mono">${fmtP(x.p)}</span>${away(x)}</button>`).join('');
    const row = (grp, name) => { const L = P.filter(x => x.grp === grp); return L.length ? `<div class="wb-prow"><span>${name}</span>${L.map(x => `<button type="button" data-bap="${x.p}" data-baw="${esc(x.what)}" title="${esc(fmtP(x.p))}${x.d != null ? ' · ' + esc(pct(x.d)) + ' from now' : ''}"${off(x) ? ' disabled' : ''}><b>${esc(x.label)}</b></button>`).join('')}</div>` : ''; };
    return `<div class="wb-pre">${big}</div>${row('sig', 'From signal')}${row('now', 'From now')}`;
  }
  function baBox(s, g) {
    const sym = g.sym, mine = baOn(sym), have = p => mine.some(a => Math.abs(a.p / p - 1) < 1e-6);
    return `<div class="wb-al" data-wbalp>
      <p class="wb-alh">Alert me when ${esc(base(sym))} reaches… <span>Telegram + this desk, checked every minute</span></p>
      ${baPreRows(s, sym, have)}
      <div class="wb-cust px"><input type="text" class="mono" inputmode="text" autocomplete="off" data-bacp placeholder="Price, or % like −8%" value="${esc(BA.cust)}" aria-label="Alert price, or a percent">
        <div class="rx-seg" role="group" aria-label="A percent is counted from">${['now', 'signal'].map(v => `<button type="button" data-bafrom="${v}" class="${BA.from === v ? 'on' : ''}">% from ${v}</button>`).join('')}</div></div>
      <div class="wb-cust"><input type="text" autocomplete="off" maxlength="60" data-bacn placeholder="Note (optional)" value="${esc(BA.note)}" aria-label="Note for the alert"><button type="button" class="mk-btn" data-bacadd>${ic('bell')} Add</button></div>
      <div class="wb-keep"><span>Waits for</span><div class="rx-seg" role="group" aria-label="How long the alert waits">${KEEPS.map(([h, l]) => `<button type="button" data-bakeep="${h}" class="${BA.keep === h ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      ${mine.length ? `<ul class="wb-als">${mine.map(baItem).join('')}</ul>` : ''}
    </div>`;
  }
  function baPanel() {
    const A = BA.auto || {}, w = baWaiting(), wi = new Set(w.map(a => a.id)), st = BA.status;
    const done = BA.list.filter(a => !wi.has(a.id)).sort((x, y) => (y.fired || y.until || 0) - (x.fired || x.until || 0));
    const seg = (attr, cur, opts) => `<div class="rx-seg" role="group">${opts.map(([v, l]) => `<button type="button" data-${attr}="${v}" class="${String(cur) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const chip = (attr, v, on, l) => `<button type="button" class="wb-chip${on ? ' on' : ''}" data-${attr}="${esc(v)}" aria-pressed="${on}">${esc(l)}</button>`;
    const states = A.states || [], tags = A.tags || [];
    if (!BA.at) return `<div class="wb-ap"><p class="wl-note">${BA.err ? esc(BA.err) : '<span class="spin-s"></span> Loading the alerts…'}</p></div>`;
    return `<div class="wb-ap">
      <div class="wb-auto"><label class="mk-sw"><input type="checkbox" data-baauto${A.on ? ' checked' : ''}><span></span><b>Auto alerts on new skipped coins</b></label>
        <p class="wb-sub">Each new coin the bot skips gets its alerts by itself, here and in Telegram (desk closed too). Coins already skipped: use 🔔 on the coin.</p></div>
      <div class="wb-opts${A.on ? '' : ' off'}">
        <div class="wb-opt"><span>Coins</span><div class="wb-chips">${BA_STATES.map(([v, l]) => chip('bast', v, states.includes(v), l)).join('')}</div></div>
        ${states.includes('skipped') ? `<div class="wb-opt"><span>Skip reasons</span><div class="wb-chips">${chip('batag', '*', !tags.length, 'Any')}${BA_TAGS.map(v => chip('batag', v, tags.includes(v), v)).join('')}</div></div>` : ''}
        <div class="wb-opt"><span>Falls from signal</span>${seg('bafall', A.fall, [0, 5, 10, 15, 20, 30].map(v => [v, v ? v + '%' : 'Off']))}</div>
        <div class="wb-opt"><span>Rises from signal</span>${seg('barise', A.rise, [0, 5, 10, 20, 30].map(v => [v, v ? v + '%' : 'Off']))}</div>
        <div class="wb-opt"><span>Breaks the pump top</span>${seg('batop', A.top ? 1 : 0, [[0, 'Off'], [1, 'On']])}</div>
        <div class="wb-opt"><span>Each waits for</span>${seg('bahours', A.hours, [[6, '6h'], [24, '24h'], [72, '3d'], [168, '7d']])}</div>
      </div>
      <div class="wb-alist"><p class="wb-alt"><b>Waiting ${w.length}</b>${done.length ? `<button type="button" class="wb-lnk" data-act="ba-clear">Clear ${done.length} hit / ran out</button>` : ''}</p>
        ${w.length || done.length ? `<ul class="wb-als">${w.concat(done.slice(0, 12)).map(baItem).join('')}</ul>` : '<p class="wl-note">No alerts yet. Tap 🔔 on a coin below, or turn on the auto alerts.</p>'}</div>
      <p class="wb-foot">${st && st.sendErr ? `<span class="down">${esc(st.sendErr)}</span> · ` : ''}${st && st.at ? 'Server checked ' + ago(st.at) : 'The server checks every minute'}${st && st.paused ? ' · paused 5 min (exchange rate limit)' : ''} · up to ${st ? st.max : 60} waiting</p>
    </div>`;
  }
  function bcFind(key) {   // 'SYM|t' → { s, g }
    const i = key.lastIndexOf('|'), sym = key.slice(0, i), t = +key.slice(i + 1);
    for (const g of bcGroups()) if (g.sym === sym) { const s = g.list.find(x => x.t === t); if (s) return { s, g }; }
    return null;
  }
  const baSig = s => ({ t: s.t, price: s.price, pumpPct: s.pumpPct, state: s.state, tag: s.tag, kind: s.kind, side: s.side });
  async function baAddCustom() {
    const f = BA.open && bcFind(BA.open); if (!f) return;
    const c = baCustom(f.s, f.g.sym);
    if (c.err) { RD.toast(c.err, 'down'); const i = bcBox.querySelector('[data-bacp]'); if (i) i.focus(); return; }
    if (await baAdd({ sym: f.g.sym, ex: f.g.ex, p: c.p, what: c.what, note: BA.note, sig: baSig(f.s) })) { BA.cust = ''; BA.note = ''; renderBC(); }
  }
  if (RD.ext.lines) RD.ext.lines.push(() => baWaiting().filter(a => a.sym === RD.U.sym).map(a => ({
    key: 'ba' + a.id, price: a.p, color: '#a78bfa', style: RD.LS.Dashed, w: 1, title: '🤖🔔 ' + fp(a.p),
    tip: () => `<b>🔔 Bot coin alert</b> when ${esc(base(a.sym))} ${a.dir === 1 ? 'rises to' : 'falls to'} ${fp(a.p)}${a.what ? '<br>' + esc(a.what) : ''}${a.note ? '<br>' + esc(a.note) : ''}<br><small>Telegram + desk · delete it in Watchlist → 🤖 Bot coins → Alerts</small>`,
  })));

  function renderBC() {
    if (!bcBox) return;
    const ae = document.activeElement, fk = ae && bcBox.contains(ae) && ['[data-bacp]', '[data-bacn]', '[data-bcq]'].find(q => ae.matches(q));
    const sel = fk ? [ae.selectionStart, ae.selectionEnd] : null;
    const q = BC.q.trim(), every = bcGroups(), groups = bcSearch(every), n = { all: groups.length, traded: groups.filter(g => g.list.some(s => s.state === 'traded')).length, skipped: groups.filter(g => g.list.some(isSkip)).length };
    const rows = groups.map(g => ({ ...g, list: g.list.filter(bcKeep) })).filter(g => g.list.length);
    const seg = (attr, cur, opts) => `<div class="rx-seg" role="group">${opts.map(([v, l, c]) => `<button type="button" data-${attr}="${v}" class="${String(cur) === String(v) ? 'on' : ''}">${l}${c != null ? ` <b>${c}</b>` : ''}</button>`).join('')}</div>`;
    const period = BC.days === 1 ? '24 hours' : BC.days + ' days';
    const nb = $('[data-wb-n]'); if (nb) { nb.textContent = every.length; nb.hidden = !BC.at || !every.length; }
    let body;
    if (BC.err && !BC.at) body = `<p class="xbad">${ic('circle-x')} ${esc(BC.err)}</p>`;
    else if (!BC.at) body = '<p class="wl-note"><span class="spin-s"></span> Loading the bot\'s coins…</p>';
    else if (!rows.length && q) {
      const wide = (BC.days < 7 || BC.f !== 'all') && bcSearch(bcGroups(7)).length;
      body = `<p class="wl-note">No ${BC.f === 'all' ? '' : BC.f + ' '}pump coins match “${esc(q)}” in the last ${period}.${wide ? ` <button type="button" class="lnk" data-act="bc-wide">Show ${wide} from all of the last 7 days</button>` : ''}</p>`;
    } else if (!rows.length) body = `<p class="wl-note">No ${BC.f === 'all' ? '' : BC.f + ' '}pump coins in the last ${period}.</p>`;
    else body = rows.map(g => {
      const d = BC.px[g.sym], shown = g.list.slice(0, q ? 20 : 3), more = g.list.length - shown.length, nb = baOn(g.sym).length;
      return `<div class="wb${g.sym === RD.U.sym ? ' on' : ''}" data-wbgo="${esc(g.sym)}|${g.ex}">
        <div class="wb-h"><b>${esc(base(g.sym))}</b>${g.ex === 'bybit' ? '<span class="wb-ex">Bybit</span>' : ''}${nb ? `<span class="wb-bell" title="${nb} alert${nb === 1 ? '' : 's'} waiting">${ic('bell')}${nb}</span>` : ''}${d ? `<span class="mono">${fmtP(d.px)}</span><span class="chg ${d.chg < 0 ? 'down' : 'up'}">${pct(d.chg)}</span>` : ''}</div>
        ${shown.map(s => { const k = g.sym + '|' + s.t, open = BA.open === k;
          return `<div class="wb-s"><div class="wb-l">${botMark(s)}<button type="button" class="wb-rp wb-bl${open ? ' on' : ''}" data-wbal="${s.t}" aria-expanded="${open}" aria-label="Set an alert on ${esc(base(g.sym))}" title="Set an alert (Telegram + desk)">${ic('bell')}</button><button type="button" class="wb-rp" data-wbrp="${s.t}" aria-label="Replay ${esc(base(g.sym))} from this signal" title="Replay from this signal">${ic('rewind')}</button></div><p class="wb-meta">${esc(bcMeta(s))}</p>${s.note ? `<p class="wb-n">${esc(s.note)}</p>` : ''}${open ? baBox(s, g) : ''}</div>`; }).join('')}
        ${more > 0 ? `<p class="wb-more">+${more} earlier signal${more === 1 ? '' : 's'} on ${esc(base(g.sym))}</p>` : ''}</div>`;
    }).join('');
    const panel = BA.panel && !q;   // a search shows its coins right under the box, not below the open alerts panel
    const nw = baWaiting().length, au = BA.auto && BA.auto.on;
    bcBox.innerHTML = `<div class="wb-top"><div class="wb-t"><p class="wb-sub">Every pump coin the bot signalled: what it traded, what it skipped and why.</p><button type="button" class="dk-ib" data-act="bc-reload" aria-label="Reload the bot's coins" title="Reload">${ic('refresh-cw')}</button></div>
      <div class="wb-q">${ic('search')}<input type="text" data-bcq placeholder="Search coin, or switch, short, auto…" value="${esc(BC.q)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="Search the bot's coins">${BC.q ? `<button type="button" data-act="bc-qx" aria-label="Clear the search" title="Clear (Esc)">${ic('x')}</button>` : ''}</div>
      <div class="wb-seg">${seg('bcd', BC.days, [[1, '24h'], [3, '3d'], [7, '7d']])}${seg('bcf', BC.f, [['all', 'All', n.all], ['traded', 'Traded', n.traded], ['skipped', 'Skipped', n.skipped]])}</div>
      <button type="button" class="wb-abtn${panel ? ' on' : ''}" data-act="ba-panel" aria-expanded="${panel}">${ic('bell')}<span>Alerts</span><b>${nw}</b>${au ? '<em>auto on</em>' : ''}${ic(panel ? 'chevron-up' : 'chevron-down')}</button>
      ${panel ? baPanel() : ''}</div>
      <div class="wb-list">${body}</div>`;
    if (fk) { const i = bcBox.querySelector(fk); if (i) { i.focus({ preventScroll: true }); try { i.setSelectionRange(sel[0], sel[1]); } catch (e) { /* */ } } }
  }
  async function pricesBC(force) {   // the 24h price and change, as in the Watchlist rows (browser → exchange)
    if (!bcBox || !BC.at || document.hidden || !watchOn() || (!force && Date.now() - BC.pxAt < 15000)) return;
    BC.pxAt = Date.now();
    const all = bcGroups(), hit = BC.q.trim() ? new Set(bcSearch(all).map(g => g.sym)) : null;
    const want = (hit ? all.filter(g => hit.has(g.sym)) : all).slice(0, 30);
    await Promise.allSettled(want.map(g => RD.util.api(g.ex).ticker(g.sym).then(d => { BC.px[g.sym] = d; })));
    renderBC();
  }
  let bcQT = 0;
  function bcQ(v) { BC.q = v; renderBC(); clearTimeout(bcQT); bcQT = setTimeout(() => pricesBC(true), 400); }
  if (bcBox) {
    $$('[data-wlsub]').forEach(b => b.addEventListener('click', () => wlSub(b.dataset.wlsub)));
    bcBox.addEventListener('click', e => {
      const t = e.target;
      if (t.closest('[data-act="bc-reload"]')) { loadBC(true); loadBA(); return; }
      if (t.closest('[data-act="bc-qx"]')) { bcQ(''); bcBox.querySelector('[data-bcq]').focus(); return; }
      if (t.closest('[data-act="bc-wide"]')) { BC.days = 7; BC.f = 'all'; store.set('rd-adm-bcdays', 7); store.set('rd-adm-bcf', 'all'); renderBC(); pricesBC(true); return; }
      const d = t.closest('[data-bcd]'); if (d) { BC.days = +d.dataset.bcd; store.set('rd-adm-bcdays', BC.days); renderBC(); pricesBC(true); return; }
      const f = t.closest('[data-bcf]'); if (f) { BC.f = f.dataset.bcf; store.set('rd-adm-bcf', BC.f); renderBC(); return; }
      // alerts: the panel, the auto rule, a signal's 🔔 box
      if (t.closest('[data-act="ba-panel"]')) { if (BC.q.trim()) { BC.q = ''; BA.panel = true; } else BA.panel = !BA.panel; store.set('rd-adm-bapanel', BA.panel); renderBC(); if (BA.panel) loadBA(); return; }
      if (t.closest('[data-act="ba-clear"]')) { baPost({ clearDone: true }); return; }
      const del = t.closest('[data-badel]'); if (del) { baPost({ del: del.dataset.badel }); return; }
      if (BA.auto) {
        const sv = t.closest('[data-bast]'); if (sv) { const c = new Set(BA.auto.states || []), v = sv.dataset.bast; if (c.has(v)) c.delete(v); else c.add(v); baAuto({ states: BA_STATES.map(x => x[0]).filter(x => c.has(x)) }); return; }
        const tg = t.closest('[data-batag]'); if (tg) { const v = tg.dataset.batag, c = new Set(BA.auto.tags || []); if (v === '*') c.clear(); else if (c.has(v)) c.delete(v); else c.add(v); baAuto({ tags: [...c] }); return; }
        for (const [a, k] of [['bafall', 'fall'], ['barise', 'rise'], ['bahours', 'hours']]) { const b = t.closest(`[data-${a}]`); if (b) { baAuto({ [k]: +b.dataset[a] }); return; } }
        const tp = t.closest('[data-batop]'); if (tp) { baAuto({ top: tp.dataset.batop === '1' }); return; }
      }
      const fr = t.closest('[data-bafrom]'); if (fr) { BA.from = fr.dataset.bafrom; store.set('rd-adm-bafrom', BA.from); renderBC(); return; }
      const kp = t.closest('[data-bakeep]'); if (kp) { BA.keep = +kp.dataset.bakeep; store.set('rd-adm-bakeep', BA.keep); renderBC(); return; }
      const pr = t.closest('[data-bap]');
      if (pr) { const fd = BA.open && bcFind(BA.open); if (fd) baAdd({ sym: fd.g.sym, ex: fd.g.ex, p: +pr.dataset.bap, what: pr.dataset.baw, note: BA.note, sig: baSig(fd.s) }).then(ok => { if (ok) { BA.note = ''; renderBC(); } }); return; }
      if (t.closest('[data-bacadd]')) { baAddCustom(); return; }
      const go = t.closest('[data-bago]');
      if (go && !t.closest('[data-wbgo]')) { const [sym, ex] = go.dataset.bago.split('|'); if (RD.R.on) RD.exitReplay(); RD.setSymbol(sym, ex); if (phone()) RD.closeSheets(); setTimeout(renderBC, 50); return; }
      if (t.closest('.wb-ap, [data-wbalp]')) return;   // typing, or a gap between the buttons
      const row = t.closest('[data-wbgo]'); if (!row) return;
      const al = t.closest('[data-wbal]');
      if (al) { const k = row.dataset.wbgo.split('|')[0] + '|' + al.dataset.wbal; BA.open = BA.open === k ? '' : k; BA.cust = ''; BA.note = ''; renderBC(); if (BA.open) { pricesBC(true); loadBA(); } return; }
      const [sym, ex] = row.dataset.wbgo.split('|'), rp = t.closest('[data-wbrp]');
      if (RD.ext.tmUnclear) RD.ext.tmUnclear(sym);   // opened to review: its chart tags come back
      if (rp) { RD.openAt(sym, ex, +rp.dataset.wbrp); }
      else { if (RD.R.on) RD.exitReplay(); RD.setSymbol(sym, ex); }
      if (phone()) RD.closeSheets();
      setTimeout(renderBC, 50);
    });
    bcBox.addEventListener('input', e => { if (e.target.matches('[data-bacp]')) BA.cust = e.target.value; else if (e.target.matches('[data-bacn]')) BA.note = e.target.value; else if (e.target.matches('[data-bcq]')) bcQ(e.target.value); });
    bcBox.addEventListener('keydown', e => {
      if (e.target.matches('[data-bcq]')) {   // Enter opens the first coin, Esc clears
        if (e.key === 'Escape' && BC.q) { e.preventDefault(); e.stopPropagation(); bcQ(''); }
        else if (e.key === 'Enter' && BC.q.trim()) { e.preventDefault(); const h = bcBox.querySelector('.wb-list .wb-h'); if (h) h.click(); }
        return;
      }
      if (e.key === 'Enter' && e.target.matches('[data-bacp], [data-bacn]')) { e.preventDefault(); baAddCustom(); }
    });
    bcBox.addEventListener('change', e => { if (e.target.matches('[data-baauto]')) baAuto({ on: e.target.checked }); });
    RD.on('pane', p => { if (p === 'watch') { renderBC(); loadBC(); pricesBC(true); } });
    RD.on('sym', () => { if (watchOn()) renderBC(); RD.syncLines(); });
    setInterval(() => { if (watchOn() && !document.hidden) { loadBC(); pricesBC(); } }, 15000);
    // new hits reach an open desk within ~30 s (Telegram has them at once)
    setInterval(() => { if (baWaiting().length || (BA.auto && BA.auto.on) || (BA.panel && watchOn())) loadBA(); }, 30000);
    wlSub(BC.sub); loadBC(); loadBA();   // loaded at start too, so the 🤖 Bot coins tab shows its count
  }

  // ------------------------------------------------------------------ positioning for the coin on the chart
  const FL = { sym: '', d: null, err: null, at: 0, busy: false };
  async function loadFlow(force) {
    const sym = base(RD.U.sym);
    if (RD.R.on || !paneOpen() || FL.busy || (!force && FL.sym === sym && Date.now() - FL.at < 60000)) { renderFlow(); return; }
    FL.busy = true; if (FL.sym !== sym) { FL.d = null; FL.err = null; } FL.sym = sym; renderFlow();
    try { FL.d = await call(`/api/sim/flow?symbol=${encodeURIComponent(sym)}&exchange=${RD.U.ex}`); FL.err = null; } catch (e) { FL.d = null; FL.err = e.message; }
    finally { FL.busy = false; FL.at = Date.now(); if (FL.sym === sym) renderFlow(); }
  }
  const ratio = s => (s && s.ratio != null ? (+s.ratio).toFixed(2) : '—');
  const longPct = s => (s && s.now != null ? Math.round(+s.now <= 1 ? s.now * 100 : +s.now) + '% long' : '');
  const chg = v => (v == null ? '—' : `<span class="${v >= 0 ? 'up' : 'down'}">${pct(v)}</span>`);
  const usdS = v => (v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(0) + 'K' : money(v));
  function renderFlow() {
    const el = $('[data-rx-flow]'); if (!el) return;
    const d = FL.d, sym = base(RD.U.sym);
    let h = `<div class="rf-h"><span>${ic('users')} Positioning · ${esc(sym)}</span><button type="button" class="dk-ib" data-act="rf-reload" aria-label="Reload positioning" title="Reload">${ic('refresh-cw')}</button></div>`;
    if (RD.R.on) h += '<p class="muted rf-p">Live data — shown on the live chart.</p>';
    else if (FL.busy && !d) h += '<p class="muted rf-p"><span class="spin-s"></span> Loading funding, whales and retail…</p>';
    else if (FL.err) h += `<p class="muted rf-p">No positioning data for ${esc(sym)}: ${esc(FL.err)}</p>`;
    else if (d) {
      const f = d.funding != null ? +d.funding : null;
      h += kv([
        ['Funding', f == null ? '—' : `<b class="${f >= 0 ? 'up' : 'down'}">${f >= 0 ? '+' : ''}${f.toFixed(4)}%</b> <em>${f >= 0.05 ? 'longs pay a lot' : f <= -0.05 ? 'shorts pay a lot' : f >= 0 ? 'longs pay' : 'shorts pay'}</em>`],
        ['Whales <em>top traders</em>', `L/S <b>${ratio(d.whales)}</b> <em>${longPct(d.whales)}</em>`],
        ['Retail <em>all accounts</em>', `L/S <b>${ratio(d.retail || d.retailBybit)}</b> <em>${longPct(d.retail || d.retailBybit)}</em>`],
        ['Open interest', `1h ${chg(d.oi1)} · 4h ${chg(d.oi4)}${d.oiUsd ? ` <em>${usdS(+d.oiUsd)}</em>` : ''}`],
        d.taker != null && ['Taker buy/sell 1h', `<b>${(+d.taker).toFixed(2)}</b> <em>${d.taker >= 1.1 ? 'buyers hit harder' : d.taker <= 0.9 ? 'sellers hit harder' : 'even'}</em>`],
      ]);
      if (d.reading) h += `<p class="rf-read">${esc(d.reading)}</p>`;
      if (d.oiReading) h += `<p class="rf-read">${esc(d.oiReading)}</p>`;
      h += `<p class="muted rf-foot">Binance top traders and all accounts${d.retailBybit ? ' · Bybit retail' : ''} · ${ago(d.at || FL.at)}</p>`;
    } else h += '<p class="muted rf-p">Open the Real tab on a live chart to load it.</p>';
    el.innerHTML = h;
  }

  // ------------------------------------------------------------------ header chip, counts, repaint
  const wtEl = $('[data-wt]');
  function paint() {
    const d = L.d, n = d ? (d.positions || []).length + (d.orders || []).length : 0;
    $$('[data-cnt="real"]').forEach(e => { e.textContent = n; e.classList.toggle('live', n > 0); });
    if (wtEl && L.web != null) {
      wtEl.hidden = false; wtEl.classList.toggle('on', L.web);
      wtEl.querySelector('span').textContent = L.web ? 'Web trading on' : 'Web trading off';
      wtEl.title = L.web ? 'This desk can place and manage real trades. Turn it off with /webtrade off in Telegram.' : 'View only. Send /webtrade on in Telegram to trade from this desk.';
    }
    renderT(); RD.syncLines();
    if (RD.BTAB === 'real') RD.renderBottom();
  }

  // ------------------------------------------------------------------ events
  const linesBox = rx.querySelector('[data-rx-lines]');
  if (linesBox) {
    linesBox.checked = T.lines;
    linesBox.addEventListener('change', () => { T.lines = linesBox.checked; store.set('rd-rx-lines', T.lines); RD.syncLines(); });
  }
  rx.addEventListener('input', e => {
    if (!e.target.matches('[data-rf]')) return;
    if (e.target.dataset.rf === 'risk') return;
    schedule(); renderT(); RD.syncLines();
  });
  document.addEventListener('click', e => {
    const t = e.target;
    const a = t.closest('[data-act]');
    if (a) {
      const k = a.dataset.act;
      if (k === 'rx-review') review();
      else if (k === 'rx-tg') {
        if (check().length) return;
        rulesOK().then(ok => {
          if (!ok || RD.R.on) return;
          const bad = check()[0]; if (bad) { RD.toast(bad, 'down'); return; }
          const b = body(); a.disabled = true;
          return sendPanel(b).then(m => RD.toast(m, 'up'), er => RD.toast('Not sent: ' + er.message, 'down')).finally(() => { a.disabled = false; });
        });
      } else if (k === 'rx-clear') { for (const n of ['limit', 'stop', 'tp', 'margin', 'lev', 'risk']) F(n).value = ''; Object.assign(T, { entry: 'market', tp: 'plan', pv: null, pvErr: null, pvOpen: null }); schedule(); renderT(); RD.syncLines(); }
      else if (k === 'rx-fit') fitMargin();
      else if (k === 'rx-fresh') { a.disabled = true; poll(true).finally(() => { a.disabled = false; }); }
      else if (k === 'rx-view') { H.view = a.dataset.v === 'closed' ? 'closed' : 'open'; store.set('rd-rx-view', H.view); if (H.view === 'closed') loadHist(true); RD.renderBottom(); }
      else if (k === 'rx-days') { H.days = +a.dataset.v; store.set('rd-rx-days', H.days); loadHist(true); RD.renderBottom(); }
      else if (k === 'rx-kind') { H.kind = a.dataset.v; store.set('rd-rx-kind', H.kind); RD.renderBottom(); }
      else if (k === 'rx-hist') { a.disabled = true; loadHist(true); }
      else if (k === 'rx-show') { RD.setBTab('real'); if (phone()) RD.openSheet('pos'); }
      else if (k === 'rf-reload') loadFlow(true);
      else if (k === 'sg-reload') loadSigs(true);
      else if (k === 'sg-unclear') { G.cleared = {}; saveClr(); markKey = ''; marksTick(); RD.legend(); renderSigs(); }
      return;
    }
    if (!t.closest) return;
    const sd = t.closest('[data-rside]'); if (sd) { T.side = sd.dataset.rside; for (const n of ['stop', 'tp']) F(n).value = ''; T.llV = ''; schedule(); renderT(); RD.syncLines(); return; }
    const en = t.closest('[data-rentry]'); if (en) { T.entry = en.dataset.rentry; if (T.entry === 'limit' && !F('limit').value && RD.S.lastPx) F('limit').value = RD.util.rt(RD.S.lastPx); schedule(); renderT(); RD.syncLines(); return; }
    for (const [attr, key] of [['rtp', 'tp'], ['rmode', 'mode'], ['rex', 'ex']]) { const b = t.closest(`[data-${attr}]`); if (b && rx.contains(b)) { T[key] = b.dataset[attr]; schedule(); renderT(); RD.syncLines(); return; } }
    const rl = t.closest('[data-rll]');
    if (rl) {
      T.ll = !T.ll;
      if (T.ll) { T.entry = 'market'; F('limit').value = ''; T.llV = F('stop').value; }   // llSync (in renderT) fills the stop
      else { if (F('stop').value === T.llV) F('stop').value = ''; T.llS = null; }
      schedule(); renderT(); RD.syncLines(); return;
    }
    const lv = t.closest('[data-rlev]'); if (lv) { F('lev').value = lv.dataset.rlev; schedule(); renderT(); return; }
    const sp = t.closest('[data-rstop]'); if (sp) { const e0 = refPx(); if (!e0) return RD.toast('Set the entry first.', 'down'); const f = +sp.dataset.rstop / 100; setF('stop', RD.util.rt(T.side === 'long' ? e0 * (1 - f) : e0 * (1 + f))); RD.syncLines(); return; }
    const tpp = t.closest('[data-rtpp]'); if (tpp) { const e0 = refPx(); if (!e0) return RD.toast('Set the entry first.', 'down'); const f = +tpp.dataset.rtpp / 100; setF('tp', RD.util.rt(T.side === 'long' ? e0 * (1 + f) : e0 * (1 - f))); RD.syncLines(); return; }
    const pk = t.closest('[data-pick-x]');
    if (pk) {
      e.preventDefault(); const f = pk.dataset.pickX;
      if (pk.classList.contains('on')) { RD.clearPick(); return; }
      RD.startPick('field', f, v => { setF(f, v); RD.syncLines(); if (phone()) RD.openSheet('real'); }, { limit: 'real limit price', stop: 'real stop', tp: 'real TP1' }[f]);
      return;
    }
    const ra = t.closest('[data-rxa]'); if (ra) { action(ra.dataset.rxa, +ra.dataset.id); return; }
    const re = t.closest('[data-rxe]'); if (re && re.tagName === 'BUTTON') { editCell(re); return; }
    const sgt = t.closest('[data-sgtab]'); if (sgt) { G.tab = sgt.dataset.sgtab; store.set('rd-adm-sigtab', G.tab); renderSigs(); return; }
    const sga = t.closest('[data-sgo]');
    if (sga) {
      const [sym, ts, ex] = sga.dataset.sgo.split('|'), when = +ts, act = t.closest('[data-sgact]');
      if (G.cleared[pair(sym)]) { delete G.cleared[pair(sym)]; saveClr(); markKey = ''; }   // opened to review: its tags come back
      if (RD.ext.tmUnclear) RD.ext.tmUnclear(pair(sym));
      if (act && act.dataset.sgact === 'replay') { if (!isFinite(when) || when <= 0) { RD.toast('This row has no readable time, so the replay cannot start.', 'down'); return; } RD.openAt(pair(sym), ex || RD.U.ex, when); if (phone()) RD.closeSheets(); }
      else { if (RD.R.on) RD.exitReplay(); RD.setSymbol(pair(sym), ex || undefined); if (phone()) RD.closeSheets(); }
      setTimeout(renderSigs, 50);
      return;
    }
    const go = t.closest('[data-rxgo]');
    if (go && !t.closest('button, input')) { const [sym, ex] = go.dataset.rxgo.split('|'); if (RD.R.on) RD.exitReplay(); RD.setSymbol(sym, ex); if (phone()) RD.closeSheets(); return; }
    if (t.closest('[data-wt]')) RD.toast(L.web ? 'Web trading is on: this desk can place and manage real trades. /webtrade off in Telegram turns it off.' : 'Web trading is off: real trades are view-only here. Send /webtrade on in Telegram, or use Send to Telegram and tap ✅ there.');
  });
  sigBox.addEventListener('input', e => { if (e.target.matches('[data-sgq]')) { G.q = e.target.value; renderSigs(); } });
  sigBox.addEventListener('change', e => {
    if (e.target.matches('[data-sgdays]')) { G.days = +e.target.value; store.set('rd-adm-sigdays', G.days); loadSigs(true); }
    else if (e.target.matches('[data-sgshow]')) { G.show = e.target.checked; store.set('rd-adm-sigmarks', G.show); markKey = ''; marksTick(); }
  });
  RD.on('sym', () => { for (const n of ['limit', 'stop', 'tp']) F(n).value = ''; Object.assign(T, { pv: null, pvErr: null, pvOpen: null }); renderT(); schedule(); if (sigVisible()) renderSigs(); });
  RD.on('mode', () => { renderT(); RD.syncLines(); renderFlow(); if (!RD.R.on) schedule(); });
  RD.on('pane', p => { if (p === 'real') { schedule(true); loadFlow(); } if (p === 'sig') { renderSigs(); loadSigs(); } });
  let tickN = 0;
  RD.on('tick', () => {
    marksTick();
    if (++tickN % 4 === 0) renderT();   // notes (% from the price) follow the market without redrawing every frame
    if (paneOpen() && !RD.R.on && FL.sym !== base(RD.U.sym) && RD.S.lastPx) loadFlow();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

  // ------------------------------------------------------------------ start
  window.__rdAdmin = { L, T, G, FL, poll, ladder };   // for tests
  renderT(); renderFlow(); renderSigs();
  poll(); setInterval(poll, 5000);
  setInterval(() => { if (paneOpen() && !RD.R.on && !T.busy && Date.now() - T.pvAt > 30000 && !check().length) schedule(true); }, 5000);
  loadSigs(); setInterval(() => loadSigs(), 5 * 60000);
  if (location.hash === '#real') { if (phone()) RD.openSheet('real'); else RD.sideTab('real'); RD.setBTab('real'); }
})();
