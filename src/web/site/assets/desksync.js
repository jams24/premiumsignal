/* ReplayDesk · settings sync (server: src/web/site/sync.js). Loaded before the desk's other scripts.
   The desk keeps its settings in localStorage; this file mirrors them to the account in small pieces and brings other
   devices' changes in. The page comes with the account's settings inside it, so they are in localStorage before desk.js
   reads them. A write to a synced key is noticed (Storage.setItem), compared with what was last in sync (SH: piece → hash)
   and sent; every 10 s a visible page (60 s hidden) asks for what others changed and applies it without a reload where the
   desk has a hook (RD.ext.apply[key] or its own storage listener). The rest waits for the next time the desk opens.
   First copy: from a desktop browser only. A device joining later takes the account's settings; what it had is kept in
   rd-sync-bak. Per device, never synced: coin / timeframe, sizes, layout, sound and notifications, open paper trades. */
(function () {
  'use strict';
  const el = document.getElementById('dk-sync'); if (!el) return;
  let D; try { D = JSON.parse(el.textContent); } catch (e) { return; }
  if (!D || !D.owner) return;
  const LS = window.localStorage; let raw0; try { raw0 = Storage.prototype.setItem; LS.getItem('x'); } catch (e) { return; }
  const put = (k, s) => { try { raw0.call(LS, k, s); return true; } catch (e) { return false; } };

  // how each key is cut: f = one piece per field (skip = this device's own), l = list by id, d = drawings { SYM: [{ id }] }, w = whole
  const SPEC = {
    'rd-ui-v1': { f: 1, skip: ['sym', 'ex', 'tf', 'margin', 'lev', 'qtk', 'bmin', 'smin', 'bh', 'lg', 'aplusAlert', 'aplusRing', 'aplusRingTrig', 'aplusFull'] },
    'rd-nyo-v1': { f: 1 }, 'rd-sess-v1': { f: 1 }, 'rd-ovp-v1': { f: 1 }, 'rd-bias-v1': { f: 1 }, 'rd-trend-v1': { f: 1 }, 'rd-struct-v1': { f: 1 },
    'rd-htfc-v1': { f: 1, skip: ['view', 'prev', 'xf', 'cw', 'ch', 'yf'] }, 'rd-tl-v1': { f: 1 }, 'rd-tmclr': { f: 1 },
    'rd-cmp-v1': { f: 1, skip: ['on', 'sym', 'tf', 'lg'] }, 'rd-coach-v1': { f: 1, skip: ['min', 'pos'] }, 'rd-mk-v1': { f: 1 }, 'rd-rules-v1': { f: 1, skip: ['x', 'y', 'min'] },
    'rd-alerts-v1': { l: 1 }, 'rd-draw-v1': { d: 1 }, 'rd-wl-v1': { w: 1 }, 'rd-theme': { w: 1, raw: 1 },
  };
  for (const k of ['rd-mk-imp', 'rd-mk-calcur', 'rd-mk-caltz', 'rd-mk-fgsrc', 'rd-mk-nwtab', 'rd-mk-zrtf', 'rd-mk-zrdays', 'rd-mk-zrmk', 'rd-mk-eqtf', 'rd-mk-eqdays', 'rd-mk-eqmk', 'rd-mk-hlcoin',
    'rd-rx-lines', 'rd-rx-days', 'rd-rx-kind', 'rd-au-skips', 'rd-adm-sigdays', 'rd-adm-sigmarks', 'rd-adm-bcdays', 'rd-adm-bcf', 'rd-adm-bafrom', 'rd-adm-bakeep']) SPEC[k] = { w: 1 };
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k), obj = v => v && typeof v === 'object' && !Array.isArray(v);
  const baseOf = p => { const i = p.indexOf('|'); return i < 0 ? p : p.slice(0, i); };

  const read = k => { try { const s = LS.getItem(k); return s == null ? undefined : SPEC[k].raw ? s : JSON.parse(s); } catch (e) { return undefined; } };
  function cut(k, v, out = {}) {   // a key's value → its pieces
    const S = SPEC[k]; if (v === undefined) return out;
    if (S.w) out[k] = v;
    else if (S.f) { if (obj(v)) for (const f in v) if (!(S.skip || []).includes(f) && v[f] !== undefined) out[k + '|' + f] = v[f]; }
    else if (S.l) { if (Array.isArray(v)) for (const x of v) if (x && x.id != null) out[k + '|' + x.id] = x; }
    else if (obj(v)) for (const s in v) if (Array.isArray(v[s])) for (const x of v[s]) if (x && x.id != null) out[k + '|' + s + '|' + x.id] = x;
    return out;
  }
  const local = () => { const o = {}; for (const k in SPEC) cut(k, read(k), o); return o; };
  // the same value has the same text whatever order its fields come back in (the database sorts them)
  const canon = v => (Array.isArray(v) ? '[' + v.map(x => canon(x === undefined ? null : x)).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v));
  const hash = v => { const s = canon(v) || ''; let a = 0xdeadbeef, b = 0x41c6ce57; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); } return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length.toString(36); };

  // what was last in sync on this browser (all its tabs): piece → hash
  const SHK = 'rd-sync-v1';
  const shGet = () => { try { const s = JSON.parse(LS.getItem(SHK) || 'null'); return s && s.owner === D.owner && obj(s.h) ? s.h : null; } catch (e) { return null; } };
  const shPut = h => put(SHK, JSON.stringify({ owner: D.owner, h }));

  // put pieces into a key: ch = { piece: [value] | [] }; other pieces and this device's own fields stay
  function patch(k, ch) {
    const S = SPEC[k]; let v = read(k);
    if (S.w) { const c = ch[k]; if (!c) return; if (c.length) put(k, S.raw ? String(c[0]) : JSON.stringify(c[0])); else LS.removeItem(k); return; }
    if (S.l) { v = Array.isArray(v) ? v.slice() : []; } else v = obj(v) ? v : {};
    for (const p in ch) {
      const sub = p.slice(k.length + 1), c = ch[p];
      if (S.f) { if (c.length) v[sub] = c[0]; else delete v[sub]; continue; }
      const j = S.d ? sub.lastIndexOf('|') : 0, id = S.d ? sub.slice(j + 1) : sub, list = S.d ? (v[sub.slice(0, j)] = v[sub.slice(0, j)] || []) : v;
      const i = list.findIndex(x => x && String(x.id) === id);
      if (c.length) { if (i >= 0) list[i] = c[0]; else list.push(c[0]); } else if (i >= 0) list.splice(i, 1);
    }
    if (S.l) v.sort((a, b) => (a.at || 0) - (b.at || 0));
    put(k, JSON.stringify(v));
  }

  let rev = D.rev || 0, seeded = !!D.seeded, wait = false, seedNow = false, busy = false, again = false, t = 0, lastOk = D.offline ? 0 : Date.now(), err = '', first = false, fails = 0;
  const pend = {};   // changes to settings this page can't switch while open
  const group = ch => { const g = {}; for (const p in ch) { const k = baseOf(p); if (own(SPEC, k) && !(SPEC[k].f && (SPEC[k].skip || []).includes(p.slice(k.length + 1)))) (g[k] = g[k] || {})[p] = ch[p]; } return g; };
  // the account's whole state → this browser. Edits made here that never got out win; everything else is the account's.
  function adopt(state) {
    const sh = shGet(), L = local(), h = {}, ch = {};
    if (!sh) { const bak = {}; for (const k in SPEC) { const s = LS.getItem(k); if (s != null) bak[k] = s; } if (Object.keys(bak).length) put('rd-sync-bak', JSON.stringify({ at: Date.now(), v: bak })); first = true; }
    const mine = p => !!sh && (own(L, p) ? sh[p] !== hash(L[p]) : own(sh, p));   // changed or deleted here since the last sync
    for (const p in state) { if (!state[p].length) continue; if (mine(p)) { if (own(sh, p)) h[p] = sh[p]; continue; } h[p] = hash(state[p][0]); if (!own(L, p) || hash(L[p]) !== h[p]) ch[p] = state[p]; }
    for (const p in L) if (!own(state, p) && !mine(p)) ch[p] = [];
    const g = group(ch); for (const k in g) patch(k, g[k]);
    shPut(h);
  }
  const small = () => window.matchMedia('(max-width: 899px)').matches || window.matchMedia('(pointer: coarse)').matches || /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  if (!D.offline) {
    if (seeded) adopt(D.state || {});
    else if (small()) wait = true;
    else if (LS.getItem('rd-ui-v1')) seedNow = true;   // a desktop browser the desk has been used in
    else wait = true;
  }
  { const th = read('rd-theme'); if ((th === 'light' || th === 'dark') && document.documentElement.dataset.theme !== th) document.documentElement.dataset.theme = th; }

  // ---------------------------------------------------------------- out
  function diff() {
    const sh = shGet() || {}, L = local(), ch = {}, h = {};
    for (const p in L) { const x = hash(L[p]); if (sh[p] !== x) { ch[p] = [L[p]]; h[p] = x; } }
    for (const p in sh) if (!own(L, p)) { ch[p] = []; h[p] = null; }
    for (const p in ch) if (JSON.stringify(ch[p]).length > 60000) { delete ch[p]; delete h[p]; }   // too big for the account: stays here
    return { ch, h, n: Object.keys(ch).length };
  }
  const soon = ms => { clearTimeout(t); t = setTimeout(run, ms); };
  Storage.prototype.setItem = function (k, v) { raw0.call(this, k, v); if (this === LS && own(SPEC, k)) soon(700); };
  const live = k => { const RD = window.__rd; return k === 'rd-draw-v1' || k === 'rd-alerts-v1' || k === 'rd-theme' || !!(RD && RD.ext && RD.ext.apply && RD.ext.apply[k]); };
  function show(k) {   // the open desk takes the key's new value
    const RD = window.__rd;
    if (k === 'rd-theme') { const v = read(k); if (v === 'light' || v === 'dark') document.documentElement.dataset.theme = v; return; }
    if (k === 'rd-draw-v1' || k === 'rd-alerts-v1') { const e = new StorageEvent('storage', { key: k, newValue: LS.getItem(k), storageArea: LS }); e.rdSync = true; window.dispatchEvent(e); return; }
    let v = read(k); const S = SPEC[k];
    if (S.f && obj(v)) { v = Object.assign({}, v); for (const f of S.skip || []) delete v[f]; }
    if (v !== undefined) try { RD.ext.apply[k](v); } catch (e) { console.error(e); }
  }
  function take(state) {   // changes from other devices → this page
    const sh = shGet() || {}, L = local(), g = group(state); let n = 0;
    for (const k in g) {
      if (!live(k)) { Object.assign(pend, g[k]); continue; }
      const ch = {};
      for (const p in g[k]) {
        const c = g[k][p], x = c.length ? hash(c[0]) : undefined, cur = own(L, p) ? hash(L[p]) : undefined;
        if (cur !== sh[p] && cur !== x) continue;   // edited here meanwhile: ours goes out next and wins
        if (x === undefined) delete sh[p]; else sh[p] = x;
        if (cur !== x) { ch[p] = c; n++; }
      }
      if (Object.keys(ch).length) { patch(k, ch); shPut(sh); show(k); }
    }
    shPut(sh);
    return n;
  }
  const call = async (body, keep) => {
    const r = await fetch('/api/site/sync' + (body ? '' : '?since=' + rev), body ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: !!keep } : { credentials: 'same-origin', cache: 'no-store' });
    let j = {}; try { j = await r.json(); } catch (e) { /* not JSON */ } return { s: r.status, j };
  };
  async function run(force) {
    clearTimeout(t);
    if (busy) { again = true; return; }
    busy = true; let more = false;
    try {
      let r;
      if (force === 'all' || seedNow) {   // this browser's settings become the account's
        const d = {}, L = local(), h = {}; for (const p in L) { d[p] = [L[p]]; h[p] = hash(L[p]); }
        if (force === 'all' && seeded) { const full = await fetch('/api/site/sync?since=0', { credentials: 'same-origin', cache: 'no-store' }).then(x => x.json()); for (const p in full.state) if (!own(d, p) && own(SPEC, baseOf(p))) d[p] = []; rev = full.rev; }
        r = await call({ seed: !seeded, since: rev, changes: d });
        if (r.s === 409 && r.j.error === 'seeded') { location.reload(); return; }   // another desktop browser was first: take its copy
        if (r.s === 200) { seeded = true; seedNow = wait = false; rev = r.j.rev; for (const p in pend) delete pend[p]; shPut(h); toast('☁ Settings sync is on. This browser\'s settings are now on your account.'); more = true; }
      } else if (wait) {   // a phone before the first copy
        r = await call(null); if (r.s === 200 && r.j.seeded) { location.reload(); return; }
      } else {
        const d = diff();
        if (d.n) {
          const ks = Object.keys(d.ch); let ch = d.ch, size = 0, cutOff = false; ch = {};
          for (const p of ks) { const z = JSON.stringify(d.ch[p]).length; if (size + z > 700000) { cutOff = true; break; } size += z; ch[p] = d.ch[p]; }
          r = await call({ since: rev, changes: ch }, size < 50000);
          if (r.s === 200) {
            const sh = shGet() || {}; for (const p in ch) { if (d.h[p] == null) delete sh[p]; else sh[p] = d.h[p]; delete pend[p]; } shPut(sh);
            rev = r.j.rev; note(take(r.j.state || {})); more = cutOff;
          } else if (r.s === 409) { seeded = false; wait = small(); seedNow = !wait; more = !wait; }
        } else { r = await call(null); if (r.s === 200 && r.j.seeded) { rev = r.j.rev; note(take(r.j.state || {})); } }
      }
      if (r.s === 200) { lastOk = Date.now(); err = ''; fails = 0; } else if (r.s !== 409) { fails++; err = r.s === 401 ? 'Sign in again to sync.' : (r.j && r.j.message) || 'Could not sync. Trying again.'; }
    } catch (e) { fails++; err = 'No connection. Changes are kept and sent later.'; }
    busy = false; paint();
    if (again || more) { again = false; soon(more ? 50 : 300); } else soon(Math.min(300000, (document.hidden ? 60000 : 10000) * (1 + Math.min(fails, 8))));
  }
  function toast(m) { const RD = window.__rd; if (RD && RD.toast) RD.toast(m); }
  let noted = 0; const note = n => { if (n && !document.hidden && Date.now() - noted > 20000) { noted = Date.now(); toast('☁ Updated from your other device.'); } };

  // another tab of this browser changed a setting: this tab takes it too, or its next save would put the old value back
  window.addEventListener('storage', e => { if (e.rdSync || !e.key || !own(SPEC, e.key) || e.newValue == null) return; if (e.key !== 'rd-draw-v1' && e.key !== 'rd-alerts-v1' && live(e.key)) show(e.key); });
  document.addEventListener('visibilitychange', () => { run(); });   // leaving: send what is waiting · back: get what changed
  window.addEventListener('pageshow', e => { if (e.persisted) run(); });
  window.addEventListener('online', () => run());

  // ---------------------------------------------------------------- the account menu's line
  const line = () => document.querySelector('[data-sync-line]');
  function paint() {
    const b = line(); if (!b) return; const s = b.querySelector('span');
    s.textContent = err || (wait ? (small() ? 'Settings sync: open the desk on your computer once to start it' : 'Settings sync: starts from the browser you use the desk in') : !lastOk ? 'Settings sync: connecting…' : 'Settings synced across your devices');
  }
  let armed = 0;
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-sync-all]'); if (!b) return; e.preventDefault(); e.stopPropagation();
    if (small() && !seeded) { toast('Open the desk on your computer first: the first copy comes from there.'); return; }
    if (Date.now() - armed > 5000) { armed = Date.now(); b.textContent = 'Tap again: replaces every device\'s settings'; setTimeout(() => { b.textContent = 'Use this device\'s settings everywhere'; }, 5000); return; }
    armed = 0; b.textContent = 'Use this device\'s settings everywhere'; run('all');
  }, true);
  window.__rdSync = { run, diff, local, get rev() { return rev; }, get wait() { return wait; }, get seeded() { return seeded; }, get err() { return err; }, pend, hash };   // tests
  window.addEventListener('load', () => { paint(); if (first) toast('☁ Your account\'s settings are on this device now.'); soon(seedNow ? 1200 : 2500); });
})();
