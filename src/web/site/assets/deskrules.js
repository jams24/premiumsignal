/* ReplayDesk · My rules: the trader's own checklist.
   - the list: written in the "My trading rules" window (Indicators → My rules, or the pencil on the panel)
   - on the chart: a small panel dragged anywhere over it (kept as a share of the free room, so it stays in view on any size)
   - before a real order (admin desk): RD.rulesGate(what) opens the checklist first; the ticket goes on to its own review only
     after Continue. The ticks start empty every time. Bot-paper orders are not asked about.
   Settings: rd-rules-v1 (synced to the account; the panel's place and size are this device's own). */
(function () {
  'use strict';
  const RD = window.__rd, pop = document.querySelector('[data-indpop]'), main = document.querySelector('.dk-chart');
  if (!RD || !pop || !main) return;
  const u = RD.util, { esc, ic } = u, KEY = 'rd-rules-v1', MAX = 30, LEN = 200;
  const real = !!document.querySelector('[data-xmodal]');   // the desk that can place real orders
  const P = Object.assign({ on: false, ask: true, all: true, list: [], x: 0.02, y: 0.45, min: u.phone() }, RD.store.get(KEY, null) || {});
  function fix() {
    P.list = (Array.isArray(P.list) ? P.list : []).filter(r => r && r.id && typeof r.t === 'string').slice(0, MAX);
    for (const k of ['x', 'y']) if (!(P[k] >= 0 && P[k] <= 1)) P[k] = k === 'x' ? 0.02 : 0.45;
  }
  fix();
  const save = () => RD.store.set(KEY, P);
  const rules = () => P.list.filter(r => r.t.trim());
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // ---------------------------------------------------------------- the panel on the chart
  const el = document.createElement('div');
  el.className = 'rl'; el.hidden = true; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'My rules');
  main.appendChild(el);
  function room() {   // the chart without its price and time axes
    let w = 0, h = 0; try { w = RD.chart.priceScale('right').width(); h = RD.chart.timeScale().height(); } catch (e) { /* not drawn yet */ }
    const c = RD.box; return { W: Math.max(0, c.clientWidth - w - el.offsetWidth), H: Math.max(0, c.clientHeight - h - el.offsetHeight) };
  }
  function place() { if (el.hidden) return; const r = room(); el.style.left = Math.round(P.x * r.W) + 'px'; el.style.top = Math.round(P.y * r.H) + 'px'; }
  function paint() {
    el.hidden = !P.on; if (!P.on) return;
    const L = rules();
    el.classList.toggle('min', !!P.min);
    el.innerHTML = `<div class="rl-h" title="Drag to move">${ic('list-checks')}<b>My rules</b>${P.min ? `<span>${L.length}</span>` : ''}
        <button type="button" data-rl="edit" aria-label="Edit my rules" title="Edit my rules">${ic('pencil')}</button>
        <button type="button" data-rl="min" aria-label="${P.min ? 'Show the list' : 'Minimise'}" aria-expanded="${!P.min}" title="${P.min ? 'Show the list' : 'Minimise'}">${ic(P.min ? 'chevron-down' : 'chevron-up')}</button>
        <button type="button" data-rl="hide" aria-label="Hide from the chart" title="Hide from the chart (back on in Indicators)">${ic('x')}</button></div>
      ${P.min ? '' : L.length ? `<ol>${L.map(r => `<li>${esc(r.t.trim())}</li>`).join('')}</ol>` : '<button type="button" class="rl-add" data-rl="edit">Add your first rule</button>'}`;
    place();
  }
  let D = null;
  // the chart must not see presses on the panel (no panning, no chart menu, no drawing)
  for (const ev of ['mousedown', 'mouseup', 'dblclick', 'contextmenu', 'wheel']) el.addEventListener(ev, e => e.stopPropagation(), { passive: true });
  el.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
  el.addEventListener('pointerdown', e => {
    e.stopPropagation();
    if (D || e.button !== 0 || e.target.closest('button') || (e.pointerType === 'touch' && !e.target.closest('.rl-h'))) return;   // a finger on the list scrolls it
    e.preventDefault(); const r = el.getBoundingClientRect(); D = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top }; el.classList.add('drag');
    try { el.setPointerCapture(e.pointerId); } catch (x) { /* gone already */ }
  });
  el.addEventListener('pointermove', e => {
    if (!D || e.pointerId !== D.id) return;
    const m = RD.box.getBoundingClientRect(), r = room(), f = (v, n) => (n > 0 ? Math.max(0, Math.min(1, v / n)) : 0);
    P.x = f(e.clientX - m.left - D.dx, r.W); P.y = f(e.clientY - m.top - D.dy, r.H); place();
  });
  const drop = e => { if (!D || e.pointerId !== D.id) return; D = null; el.classList.remove('drag'); save(); };
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, drop);
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-rl]'); if (!b) return;
    if (b.dataset.rl === 'edit') { edit(); return; }
    if (b.dataset.rl === 'min') { P.min = !P.min; save(); paint(); const f = el.querySelector('[data-rl="min"]'); if (f) f.focus(); return; }
    P.on = false; changed(); RD.toast('My rules hidden. Turn them back on in Indicators.');
  });
  if (window.ResizeObserver) new ResizeObserver(place).observe(RD.box);
  RD.on('load', place);
  RD.chart.timeScale().subscribeSizeChange(place);   // the price axis gets its width after the first candles, and changes with the coin

  // ---------------------------------------------------------------- Indicators → My rules
  const sec = document.createElement('div'); sec.className = 'rl-sec';
  pop.insertBefore(document.createElement('hr'), pop.firstChild); pop.insertBefore(sec, pop.firstChild);
  const opt = (k, text, sub) => `<label${sub ? ' class="dk-sub"' : ''}><input type="checkbox" data-rlo="${k}"${P[k] ? ' checked' : ''}> ${text}</label>`;
  function menu() {
    const n = rules().length;
    sec.innerHTML = opt('on', 'My rules on the chart') + (real ? opt('ask', 'Check my rules before every real trade') : '') +
      `<button type="button" class="rl-edit" data-rledit>${ic('pencil')} ${n ? `Edit my rules (${n})` : 'Write my rules'}</button>`;
  }
  function setOpt(k, v) {
    P[k] = v; changed();
    if (k === 'on' && v && !rules().length && md.hidden) edit();
  }
  sec.addEventListener('change', e => { const k = e.target.dataset.rlo; if (k) setOpt(k, e.target.checked); });
  sec.addEventListener('click', e => { if (e.target.closest('[data-rledit]')) edit(); });
  function changed() { save(); menu(); paint(); }

  // ---------------------------------------------------------------- windows: the editor and the check before a trade
  const modal = label => {
    const m = document.createElement('div'); m.className = 'dk-modal'; m.hidden = true; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', label);
    m.innerHTML = '<div class="dk-mbox rl-box"></div>'; document.body.appendChild(m);
    m.addEventListener('click', e => { if (e.target === m) RD.closeModals(); });
    return m;
  };
  const head = t => `<div class="dk-mhead"><h2>${t}</h2><button type="button" class="dk-ib" data-act="close-modal" aria-label="Close">${ic('x')}</button></div>`;
  const md = modal('My trading rules'), mb = md.firstChild;
  function rows() {
    mb.querySelector('[data-rlrows]').innerHTML = P.list.map((r, i) => `<li data-id="${esc(r.id)}"><i>${i + 1}</i><input value="${esc(r.t)}" maxlength="${LEN}" aria-label="Rule ${i + 1}">
      <button type="button" data-rlm="up" aria-label="Move rule ${i + 1} up" title="Move up"${i ? '' : ' disabled'}>${ic('chevron-up')}</button><button type="button" data-rlm="down" aria-label="Move rule ${i + 1} down" title="Move down"${i < P.list.length - 1 ? '' : ' disabled'}>${ic('chevron-down')}</button>
      <button type="button" data-rlm="del" aria-label="Delete rule ${i + 1}" title="Delete">${ic('trash-2')}</button></li>`).join('');
  }
  function edit() {
    mb.innerHTML = head('My trading rules') + `<ol class="rl-rows" data-rlrows></ol>
      <div class="rl-new"><input data-rlnew maxlength="4000" autocomplete="off" placeholder="Add a rule, e.g. Stop is behind the last swing" aria-label="New rule"><button type="button" class="btn btn-secondary btn-sm" data-rladd>Add</button></div>
      <div class="rl-opts">${opt('on', 'Show on the chart')}${real ? opt('ask', 'Check my rules before every real trade') + opt('all', 'Every rule must be ticked to continue') : ''}</div>
      <div class="xbtns"><button type="button" class="btn btn-primary btn-sm" data-act="close-modal">Done</button></div>`;
    rows(); RD.openModal(md); mb.querySelector('[data-rlnew]').focus();
  }
  function add(text) {
    const L = String(text).split(/\r?\n/).map(s => s.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').trim().slice(0, LEN)).filter(Boolean); if (!L.length) return;
    const left = MAX - P.list.length;
    if (L.length > left) RD.toast(`Up to ${MAX} rules.`, 'down');
    P.list = P.list.concat(L.slice(0, left).map(t => ({ id: newId(), t }))); changed(); rows();
    const o = mb.querySelector('[data-rlrows]'); o.scrollTop = o.scrollHeight;
  }
  const addNow = () => { const i = mb.querySelector('[data-rlnew]'); add(i.value); i.value = ''; i.focus(); };
  mb.addEventListener('click', e => {
    if (e.target.closest('[data-rladd]')) { addNow(); return; }
    const b = e.target.closest('[data-rlm]'); if (!b) return;
    const i = P.list.findIndex(r => r.id === b.closest('li').dataset.id), k = b.dataset.rlm; if (i < 0) return;
    const L = P.list.slice(), [r] = L.splice(i, 1); if (k !== 'del') L.splice(i + (k === 'up' ? -1 : 1), 0, r);
    P.list = L; changed(); rows();
  });
  mb.addEventListener('input', e => { const li = e.target.closest('li'); if (!li) return; P.list = P.list.map(r => (r.id === li.dataset.id ? { id: r.id, t: e.target.value } : r)); changed(); });
  mb.addEventListener('change', e => { const k = e.target.dataset.rlo; if (k) setOpt(k, e.target.checked); });
  mb.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-rlnew]') && !e.isComposing) { e.preventDefault(); addNow(); } });
  mb.addEventListener('paste', e => {   // a whole list pasted at once: one rule a line
    if (!e.target.matches('[data-rlnew]')) return; const t = (e.clipboardData || { getData: () => '' }).getData('text');
    if (/\n/.test(t.trim())) { e.preventDefault(); add(t); }
  });
  new MutationObserver(() => { if (md.hidden && P.list.some(r => !r.t.trim())) { P.list = rules(); changed(); } }).observe(md, { attributes: true, attributeFilter: ['hidden'] });   // emptied rules go

  const gm = modal('Check your rules'), gb = gm.firstChild;
  let G = null;   // the check that is open: { done(ok) }
  const settle = ok => { const g = G; G = null; if (g) g.done(ok); };
  function count() {
    const I = [...gb.querySelectorAll('[data-rlt]')], left = I.filter(i => !i.checked).length, b = gb.querySelector('[data-rlgo]');
    b.disabled = P.all && left > 0; b.textContent = !left ? 'Continue to the order' : P.all ? `${left} left to tick` : `Continue with ${left} not ticked`;
  }
  // what: a line about the order ("Short RECALL · market"). Resolves true = go on, false = closed. No rules or switched off: true at once
  RD.rulesGate = what => {
    const L = rules(); if (!P.ask || !L.length) return Promise.resolve(true);
    if (G) return Promise.resolve(false);
    return new Promise(done => {
      gb.innerHTML = head('Check your rules') + `<p class="t2">${esc(what)}. Tick each rule this trade follows.</p>
        <div class="rl-ticks">${L.map(r => `<label><input type="checkbox" data-rlt> <span>${esc(r.t.trim())}</span></label>`).join('')}</div>
        <div class="xbtns"><button type="button" class="btn btn-ghost" data-act="close-modal">Cancel</button><button type="button" class="xgo" data-rlgo></button></div>`;
      RD.openModal(gm); G = { done }; count(); gb.querySelector('[data-rlt]').focus();
    });
  };
  gb.addEventListener('change', count);
  gb.addEventListener('click', e => { const b = e.target.closest('[data-rlgo]'); if (b && !b.disabled) { settle(true); RD.closeModals(); } });
  new MutationObserver(() => { if (gm.hidden) settle(false); }).observe(gm, { attributes: true, attributeFilter: ['hidden'] });

  // from another device or tab. A list being edited here is left alone (what is typed is saved, and goes out)
  RD.ext.apply[KEY] = o => { const { x, y, min } = P; Object.assign(P, o, { x, y, min }); fix(); menu(); paint(); if (!md.hidden && !mb.querySelector('[data-rlrows]').contains(document.activeElement)) rows(); };
  menu(); paint();
  window.__rdRules = { P, add, edit };   // tests
})();
