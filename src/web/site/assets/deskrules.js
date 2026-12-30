/* ReplayDesk · My rules: the trader's own checklist.
   - the list: written in the "My trading rules" window (Indicators → My rules, or the pencil on the panel)
   - on the chart: a small panel dragged anywhere over it (kept as a share of the free room, so it stays in view on any size)
   - before a real order (admin desk): RD.rulesGate(what) opens the checklist first; the ticket goes on to its own review only
     after Continue. The ticks start empty every time. Bot-paper orders are not asked about.
   A rule is { id, t: its text, m: its formatting }. m = [[length, 'bius' letters, text colour, highlight], …], the lengths adding up
   to the text's; no m = plain. Anything else is ignored, so a rule is never lost to its formatting.
   Settings: rd-rules-v1 (synced to the account; the panel's place and size are this device's own). */
(function () {
  'use strict';
  const RD = window.__rd, pop = document.querySelector('[data-indpop]'), main = document.querySelector('.dk-chart');
  if (!RD || !pop || !main) return;
  const u = RD.util, { esc, ic } = u, KEY = 'rd-rules-v1', MAX = 30, LEN = 200;
  const real = !!document.querySelector('[data-xmodal]');   // the desk that can place real orders
  const P = Object.assign({ on: false, ask: true, all: true, size: 1, list: [], x: 0.02, y: 0.45, min: u.phone() }, RD.store.get(KEY, null) || {});
  function fix() {
    P.list = (Array.isArray(P.list) ? P.list : []).filter(r => r && r.id && typeof r.t === 'string').slice(0, MAX);
    for (const k of ['x', 'y']) if (!(P[k] >= 0 && P[k] <= 1)) P[k] = k === 'x' ? 0.02 : 0.45;
    if (![0, 1, 2].includes(P.size)) P.size = 1;
  }
  fix();
  const save = () => RD.store.set(KEY, P);
  const rules = () => P.list.filter(r => r.t.trim());
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // ---------------------------------------------------------------- formatting: one style text a character ('bi|r|y') while working, runs when kept
  const COL = { r: 'Red', o: 'Orange', y: 'Yellow', g: 'Green', b: 'Blue', p: 'Purple', k: 'Pink' }, FMT = { b: 'Bold', i: 'Italic', u: 'Underline', s: 'Strikethrough' }, NONE = '||';
  const sty = (f, c, h) => [...'bius'].filter(x => String(f || '').includes(x)).join('') + '|' + (COL[c] ? c : '') + '|' + (COL[h] ? h : '');
  function styles(r) {
    const o = [], m = Array.isArray(r.m) ? r.m : [], plain = () => Array(r.t.length).fill(NONE); let n = 0;
    for (const x of m) { if (!Array.isArray(x) || !(x[0] > 0) || (n += x[0]) > r.t.length) return plain(); const v = sty(x[1], x[2], x[3]); for (let i = 0; i < x[0]; i++) o.push(v); }
    return o.length === r.t.length ? o : plain();
  }
  const runs = st => { const o = []; st.forEach((v, i) => { if (i && v === st[i - 1]) o[o.length - 1][0]++; else o.push([1, v]); }); return o; };
  function rule(id, t, st) { const r = { id, t }; if (st.some(v => v !== NONE)) r.m = runs(st).map(([n, v]) => [n, ...v.split('|')]); return r; }
  function rich(r) {
    let i = 0;
    return runs(styles(r)).map(([n, v]) => { const x = esc(r.t.slice(i, i += n)), [f, c, h] = v.split('|'); return v === NONE ? x : `<span data-rf="${f}" data-c="${c}" data-h="${h}">${x}</span>`; }).join('');
  }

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
    el.classList.toggle('min', !!P.min); el.dataset.size = P.size;
    el.innerHTML = `<div class="rl-h" title="Drag to move">${ic('list-checks')}<b>My rules</b>${P.min ? `<span>${L.length}</span>` : ''}
        <button type="button" data-rl="edit" aria-label="Edit my rules" title="Edit my rules">${ic('pencil')}</button>
        <button type="button" data-rl="min" aria-label="${P.min ? 'Show the list' : 'Minimise'}" aria-expanded="${!P.min}" title="${P.min ? 'Show the list' : 'Minimise'}">${ic(P.min ? 'chevron-down' : 'chevron-up')}</button>
        <button type="button" data-rl="hide" aria-label="Hide from the chart" title="Hide from the chart (back on in Indicators)">${ic('x')}</button></div>
      ${P.min ? '' : L.length ? `<ol>${L.map(r => `<li>${rich(r)}</li>`).join('')}</ol>` : '<button type="button" class="rl-add" data-rl="edit">Add your first rule</button>'}`;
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
  const EDITABLE = (() => { const d = document.createElement('div'); try { d.contentEditable = 'plaintext-only'; return 'plaintext-only'; } catch (e) { return 'true'; } })();
  function rows() {
    mb.querySelector('[data-rlrows]').innerHTML = P.list.map((r, i) => `<li data-id="${esc(r.id)}"><i>${i + 1}</i><div class="rl-in" contenteditable="${EDITABLE}" role="textbox" aria-label="Rule ${i + 1}">${rich(r)}</div>
      <button type="button" data-rlm="up" aria-label="Move rule ${i + 1} up" title="Move up"${i ? '' : ' disabled'}>${ic('chevron-up')}</button><button type="button" data-rlm="down" aria-label="Move rule ${i + 1} down" title="Move down"${i < P.list.length - 1 ? '' : ' disabled'}>${ic('chevron-down')}</button>
      <button type="button" data-rlm="del" aria-label="Delete rule ${i + 1}" title="Delete">${ic('trash-2')}</button></li>`).join('');
    bar();
  }

  // ---- the format bar: works on the words selected in a rule, or on the whole rule when none are
  let S = null;   // { id, a, b }: where the cursor was last
  const at = id => P.list.findIndex(r => r.id === id), boxOf = id => { const li = [...mb.querySelectorAll('.rl-rows li')].find(x => x.dataset.id === id); return li && li.querySelector('.rl-in'); };
  function selIn() {
    const s = getSelection(); if (!s.rangeCount) return null;
    const r = s.getRangeAt(0), n = r.commonAncestorContainer, box = (n.nodeType === 1 ? n : n.parentElement || mb).closest('.rl-in'); if (!box || !mb.contains(box)) return null;
    const pos = (c, o) => { const q = document.createRange(); q.selectNodeContents(box); q.setEnd(c, o); return q.toString().length; };
    return { id: box.parentElement.dataset.id, a: pos(r.startContainer, r.startOffset), b: pos(r.endContainer, r.endOffset) };
  }
  function setSel(box, a, b) {
    const f = n => { const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT); let t, left = n; while ((t = w.nextNode())) { if (left <= t.length) return [t, left]; left -= t.length; } return [box, box.childNodes.length]; };
    getSelection().setBaseAndExtent(...f(a), ...f(b)); S = { id: box.parentElement.dataset.id, a, b };
  }
  const span = () => { const i = S ? at(S.id) : -1; if (i < 0) return null; const n = P.list[i].t.length; return S.a < S.b ? [i, S.a, Math.min(S.b, n)] : [i, 0, n]; };
  function bar() {
    const B = mb.querySelector('[data-rlbar]'); if (!B) return; B.hidden = !P.list.length;
    const p = span(), st = p ? styles(P.list[p[0]]).slice(p[1], p[2]) : [];
    for (const b of B.querySelectorAll('[data-fk]')) { const { fk, fv } = b.dataset, k = 'fch'.indexOf(fk); b.setAttribute('aria-pressed', !!st.length && st.every(v => { const x = v.split('|')[k]; return fk === 'f' ? x.includes(fv) : x === fv; })); }
    for (const li of mb.querySelectorAll('.rl-rows li')) li.classList.toggle('on', !!p && li.dataset.id === S.id);
  }
  // undo: the browser's own can't follow text that is redrawn, so the editor keeps its own steps (typing in one go = one step)
  let UN = [], RE = [], last = '', lastAt = 0;
  const step = kind => { const now = Date.now(); if (!kind || kind !== last || now - lastAt > 900) { UN.push(P.list); if (UN.length > 100) UN.shift(); } RE = []; last = kind || ''; lastAt = now; };
  function undo(back) { const from = back ? UN : RE, to = back ? RE : UN; if (!from.length) return; to.push(P.list); P.list = from.pop(); last = ''; changed(); const id = S && S.id; rows(); const b = id && boxOf(id); if (b) { b.focus(); const n = b.textContent.length; setSel(b, n, n); } }
  const put = (i, r) => { P.list = P.list.map((x, j) => (j === i ? r : x)); changed(); };
  function redraw(i, a, b) { const box = boxOf(P.list[i].id); if (!box) return; const f = document.activeElement === box; box.innerHTML = rich(P.list[i]); if (f) setSel(box, a, b); bar(); }
  function format(k, v) {   // k: f = a letter of bius (on ↔ off), c = colour, h = highlight ('' = none), x = plain
    const p = span(); if (!p) { RD.toast('Click in a rule first, or select some of its words.'); return; }
    const [i, a, b] = p, r = P.list[i], st = styles(r); if (a >= b) return;
    const all = k === 'f' && st.slice(a, b).every(x => x.split('|')[0].includes(v));
    for (let j = a; j < b; j++) { const [f, c, h] = st[j].split('|'); st[j] = k === 'x' ? NONE : sty(k !== 'f' ? f : all ? f.replace(v, '') : f + v, k === 'c' ? v : c, k === 'h' ? v : h); }
    step(); put(i, rule(r.id, r.t, st)); redraw(i, S.a, S.b);
  }
  function typed(box, whole) {   // what is in the box now → the rule
    const i = at(box.parentElement.dataset.id); if (i < 0) return; const st = []; let t = '';
    const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) { const e = n.parentElement.closest('[data-rf]'), v = e ? sty(e.dataset.rf, e.dataset.c, e.dataset.h) : NONE; t += n.data.replace(/[\s\u00a0]/g, ' '); while (st.length < t.length) st.push(v); }
    const long = t.length > LEN; if (long) { t = t.slice(0, LEN); st.length = t.length; }
    step('t' + P.list[i].id); put(i, rule(P.list[i].id, t, st));
    if (whole && (long || [...box.querySelectorAll('*')].some(e => e.dataset.rf === undefined))) { const q = selIn() || { a: t.length, b: t.length }; redraw(i, Math.min(q.a, t.length), Math.min(q.b, t.length)); }
  }
  function paste(text) {   // plain text over the selection, in the style of the letter before it
    const q = selIn(); if (!q) return; const i = at(q.id), r = P.list[i], st = styles(r);
    const t = text.replace(/\s+/g, ' ').slice(0, Math.max(0, LEN - r.t.length + q.b - q.a)), v = st[q.a - 1] || st[q.a] || NONE; if (!t) return;
    st.splice(q.a, q.b - q.a, ...Array(t.length).fill(v)); step(); put(i, rule(r.id, r.t.slice(0, q.a) + t + r.t.slice(q.b), st)); redraw(i, q.a + t.length, q.a + t.length);
  }
  document.addEventListener('selectionchange', () => { if (md.hidden) return; const s = selIn(); if (s) { S = s; bar(); } });
  const sw = (k, what) => `<div class="rl-sws" role="group" aria-label="${what}"><em aria-hidden="true">${what}</em><button type="button" class="no" data-fk="${k}" data-fv="" aria-label="${what}: none" title="None"></button>${Object.keys(COL).map(c => `<button type="button" data-fk="${k}" data-fv="${c}" aria-label="${what}: ${COL[c].toLowerCase()}" title="${COL[c]}"></button>`).join('')}</div>`;
  const BAR = `<div class="rl-bar" data-rlbar role="toolbar" aria-label="Format" hidden><div class="rl-fs">${Object.keys(FMT).map(f => `<button type="button" data-fk="f" data-fv="${f}" aria-label="${FMT[f]}" title="${FMT[f]}">${f.toUpperCase()}</button>`).join('')}<button type="button" class="cl" data-fclear>Clear format</button></div>
      ${sw('c', 'Text')}${sw('h', 'Highlight')}<p>Select words to format them. With nothing selected, the whole rule changes.</p></div>`;
  function edit() {
    S = null; UN = []; RE = []; last = '';
    mb.innerHTML = head('My trading rules') + `${BAR}<ol class="rl-rows" data-rlrows></ol>
      <div class="rl-new"><input data-rlnew maxlength="4000" autocomplete="off" placeholder="Add a rule, e.g. Stop is behind the last swing" aria-label="New rule"><button type="button" class="btn btn-secondary btn-sm" data-rladd>Add</button></div>
      <div class="rl-opts">${opt('on', 'Show on the chart')}${real ? opt('ask', 'Check my rules before every real trade') + opt('all', 'Every rule must be ticked to continue') : ''}<div class="rl-size" role="group" aria-label="Text size on the chart"><span>Text size on the chart</span>${['Small', 'Normal', 'Large'].map((t, i) => `<button type="button" data-rlsize="${i}" aria-pressed="${P.size === i}">${t}</button>`).join('')}</div></div>
      <div class="xbtns"><button type="button" class="btn btn-primary btn-sm" data-act="close-modal">Done</button></div>`;
    rows(); RD.openModal(md); mb.querySelector('[data-rlnew]').focus();
  }
  function add(text) {
    const L = String(text).split(/\r?\n/).map(s => s.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').trim().slice(0, LEN)).filter(Boolean); if (!L.length) return;
    const left = MAX - P.list.length;
    if (L.length > left) RD.toast(`Up to ${MAX} rules.`, 'down');
    if (left > 0) { step(); P.list = P.list.concat(L.slice(0, left).map(t => ({ id: newId(), t }))); const r = P.list[P.list.length - 1]; S = { id: r.id, a: 0, b: 0 }; changed(); rows(); }   // the format bar is on the new rule
    const o = mb.querySelector('[data-rlrows]'); o.scrollTop = o.scrollHeight;
  }
  const addNow = () => { const i = mb.querySelector('[data-rlnew]'); add(i.value); i.value = ''; i.focus(); };
  mb.addEventListener('click', e => {
    if (e.target.closest('[data-rladd]')) { addNow(); return; }
    const z = e.target.closest('[data-rlsize]'); if (z) { P.size = +z.dataset.rlsize; changed(); mb.querySelectorAll('[data-rlsize]').forEach(x => x.setAttribute('aria-pressed', x === z)); return; }
    const f = e.target.closest('[data-fk]'); if (f) { format(f.dataset.fk, f.dataset.fv); return; }
    if (e.target.closest('[data-fclear]')) { format('x'); return; }
    const b = e.target.closest('[data-rlm]'); if (!b) return;
    const i = P.list.findIndex(r => r.id === b.closest('li').dataset.id), k = b.dataset.rlm; if (i < 0) return;
    const L = P.list.slice(), [r] = L.splice(i, 1); if (k !== 'del') L.splice(i + (k === 'up' ? -1 : 1), 0, r);
    step(); P.list = L; changed(); rows();
  });
  mb.addEventListener('mousedown', e => { if (e.target.closest('[data-rlbar] button')) e.preventDefault(); });   // the words stay selected
  mb.addEventListener('input', e => { const b = e.target.closest('.rl-in'); if (b) typed(b, !e.isComposing); });
  mb.addEventListener('compositionend', e => { const b = e.target.closest('.rl-in'); if (b) typed(b, true); });
  mb.addEventListener('beforeinput', e => {
    if (!e.target.closest('.rl-in')) return; const t = e.inputType, f = { formatBold: 'b', formatItalic: 'i', formatUnderline: 'u', formatStrikeThrough: 's' }[t];
    if (t === 'historyUndo' || t === 'historyRedo') { e.preventDefault(); undo(t === 'historyUndo'); } else if (f) { e.preventDefault(); format('f', f); } else if (t === 'insertParagraph' || t === 'insertLineBreak' || /^format/.test(t)) e.preventDefault();
  });
  mb.addEventListener('drop', e => { if (e.target.closest && e.target.closest('.rl-in')) e.preventDefault(); });
  mb.addEventListener('change', e => { const k = e.target.dataset.rlo; if (k) setOpt(k, e.target.checked); });
  mb.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.target.matches('[data-rlnew]')) return; const k = e.key.toLowerCase();
    if (k === 'z' || k === 'y') { e.preventDefault(); undo(k === 'z' && !e.shiftKey); } else if ('biu'.includes(k) && e.target.closest('.rl-in')) { e.preventDefault(); format('f', k); }
  });
  mb.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-rlnew]') && !e.isComposing) { e.preventDefault(); addNow(); } });
  mb.addEventListener('paste', e => {   // a whole list pasted at once: one rule a line
    const t = (e.clipboardData || { getData: () => '' }).getData('text');
    if (e.target.closest('.rl-in')) { e.preventDefault(); paste(t); return; }
    if (!e.target.matches('[data-rlnew]')) return;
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
        <div class="rl-ticks">${L.map(r => `<label><input type="checkbox" data-rlt> <span>${rich(r)}</span></label>`).join('')}</div>
        <div class="xbtns"><button type="button" class="btn btn-ghost" data-act="close-modal">Cancel</button><button type="button" class="xgo" data-rlgo></button></div>`;
      RD.openModal(gm); G = { done }; count(); gb.querySelector('[data-rlt]').focus();
    });
  };
  gb.addEventListener('change', count);
  gb.addEventListener('click', e => { const b = e.target.closest('[data-rlgo]'); if (b && !b.disabled) { settle(true); RD.closeModals(); } });
  new MutationObserver(() => { if (gm.hidden) settle(false); }).observe(gm, { attributes: true, attributeFilter: ['hidden'] });

  // from another device or tab. A list being edited here is left alone (what is typed is saved, and goes out)
  RD.ext.apply[KEY] = o => { const { x, y, min } = P; Object.assign(P, o, { x, y, min }); fix(); UN = []; RE = []; menu(); paint(); if (!md.hidden && !mb.querySelector('[data-rlrows]').contains(document.activeElement)) rows(); };
  menu(); paint();
  window.__rdRules = { P, add, edit };   // tests
})();
