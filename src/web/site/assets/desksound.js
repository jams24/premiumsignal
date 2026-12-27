/* ReplayDesk · sounds and alarms: the bell in the top bar. Every tab of this site that can make a sound talks over one
   BroadcastChannel: desk tabs (the A+ alarm, the A+ Watchlist, price alerts, the red news warning) and the classic dashboard
   (its simulator alerts and news warning). So from any desk tab you can stop an alarm ringing in a tab you cannot see, mute
   every tab, see what is set to make a sound (and turn it off where it runs) and what sounded lately, with the tab it came from.
   A ringing tab also puts 🔔 ALARM in front of its title, so it stands out in the tab bar.
   Every sound system this page opens (AudioContext) is tracked: while you mute, or while nothing in this tab is set to make a
   sound, they are all switched off, so no sound can come from this tab — not even one left playing by mistake — and the
   browser's speaker icon goes away. */
(function () {
  'use strict';
  const RD = window.__rd, root = document.querySelector('[data-snd]');
  if (!RD || !root) return;
  const { U, R } = RD, X = RD.ext, u = RD.util;
  const btn = root.querySelector('[data-act="snd"]'), pop = root.querySelector('[data-sndpop]');
  const TAB = 'd' + Math.random().toString(36).slice(2, 10), MUTE = 'rd-snd-mute', LOG = 'rd-snd-log', CLAIM = 'rd-snd-claim', HOLD = 10 * 60000, PRE = '🔔 ALARM · ';
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode or full */ } },
  };
  let ch = null;
  try { ch = 'BroadcastChannel' in window ? new BroadcastChannel('rd-sound') : null; } catch (e) { ch = null; }
  const post = m => { try { if (ch) ch.postMessage(Object.assign({ from: TAB }, m)); } catch (e) { /* closed */ } };
  // src: this tab's sound sources (each module adds its own); tabs: the other tabs' last state
  const S = { src: new Map(), stops: [], mutes: [], ring: null, tabs: new Map(), sent: '', asked: 0, busy: 0 };   // busy: a short sound plays until then
  const hm = t => new Date(t).toISOString().slice(11, 16);
  const where = () => `${u.coin(U.sym)} ${U.tf}${R.on ? ' replay' : ''}`;
  const muted = () => ls.get(MUTE, false) === true;

  // ---------------------------------------------------------------- every sound system of this page (desk modules open their own)
  const CTX = new Set(), Native = window.AudioContext || window.webkitAudioContext;
  if (Native) {
    try {
      const Tracked = class extends Native {
        constructor(...a) { super(...a); CTX.add(this); }
        resume() { return muted() ? Promise.resolve() : super.resume(); }   // muted: nothing on this page can switch sound back on
      };
      window.AudioContext = Tracked; if (window.webkitAudioContext) window.webkitAudioContext = Tracked;
    } catch (e) { /* an old browser: the modules' own checks still apply */ }
  }
  function hush() { if (muted()) for (const id in CH) end(id); for (const c of CTX) { try { if (c.state === 'running' && typeof c.suspend === 'function') c.suspend().catch(() => {}); } catch (e) { /* closed */ } } }

  // ---------------------------------------------------------------- the player: every alarm and beep of the desk
  // Sounds play through the browser's ordinary media player (<audio>, what a video uses), not the Web Audio system: in Safari that
  // one can go silent for good after the Mac sleeps while it still says "running". Each start loads the sound afresh. One player
  // per kind of alert (al: price alerts and news, ap: A+, ba: bot coins), so two can sound at once. A browser lets a page play only
  // after a click or key on it: the first one starts each player on a silent clip, and from then on it may play by itself.
  // Web Audio is the backup when the player fails for another reason.
  const TONES = {   // notes (Hz), seconds each, silence after, loudness
    price: [[988, 1319, 988, 1319], 0.13, 0.9, 0.6], ready: [[660, 880], 0.17, 0.7, 0.6], hit: [[880, 1175, 1568], 0.17, 0.7, 0.6],
    beep: [[880, 1320], 0.15, 0.25, 0.5], news: [[660, 880, 660], 0.15, 0.25, 0.5], coin: [[988, 1319, 988], 0.14, 0.25, 0.5], none: [[0], 0.1, 0, 0],
  };
  const SR = 11025, LONG = 60, PCM = {}, URLS = {}, subs = [];
  function pcm(k) {
    if (PCM[k]) return PCM[k];
    const [notes, sec, gap, vol] = TONES[k], n = Math.round(SR * sec), d = new Float32Array(n * notes.length + Math.round(SR * gap));
    notes.forEach((f, i) => { for (let j = 0; j < n; j++) d[i * n + j] = vol * Math.min(1, j / (SR * 0.008)) * Math.min(1, (n - j) / (SR * 0.04)) * Math.sin(2 * Math.PI * f * j / SR); });
    return (PCM[k] = d);
  }
  // the same as a .wav file. An alarm is a minute of rings, started again when it ends: Safari's own "loop" goes silent after a round or two
  function clip(k, long) {
    const id = k + (long ? '+' : ''); if (URLS[id]) return URLS[id];
    let d = pcm(k); if (long) { const one = d, n = Math.ceil(SR * LONG / one.length); d = new Float32Array(one.length * n); for (let i = 0; i < n; i++) d.set(one, i * one.length); }
    const b = new DataView(new ArrayBuffer(44 + d.length * 2)), txt = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
    txt(0, 'RIFF'); b.setUint32(4, 36 + d.length * 2, true); txt(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, SR, true); b.setUint32(28, SR * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); txt(36, 'data'); b.setUint32(40, d.length * 2, true);
    for (let i = 0; i < d.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, d[i])) * 32767, true);
    return (URLS[id] = URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' })));
  }
  // st: '' quiet · starting · playing · blocked (no click yet, or the browser's setting for this site) · failed
  const CH = {};
  for (const id of ['al', 'ap', 'ba']) {
    const c = CH[id] = { id, el: new Audio(), want: 0, kind: '', loop: false, st: '', ok: false, wake: 0, node: null, at: -1 };
    c.el.preload = 'auto';
    c.el.addEventListener('ended', () => {
      if (!c.want || c.node) return;
      if (!c.loop) { c.want = 0; put(c, ''); return; }
      const tok = c.want; c.at = -1; c.el.currentTime = 0; Promise.resolve(c.el.play()).catch(() => { if (c.want === tok) start(id, c.kind, true); });
    });
    c.el.addEventListener('play', () => { if (!c.want && !c.wake) c.el.pause(); });   // a media key must not start an old alarm
  }
  let seq = 0, back = null;
  function put(c, st) { if (c.st === st) return; c.st = st; for (const f of subs) { try { f(c.id, st); } catch (e) { console.error(e); } } }
  function end(id) {
    const c = CH[id]; c.want = 0; try { c.el.pause(); } catch (e) { /* nothing loaded */ }
    if (c.node) { try { c.node.stop(); c.node.disconnect(); } catch (e) { /* stopped */ } c.node = null; }
    put(c, '');
  }
  function backup(c, tok) {
    if (c.want !== tok) return;
    try { c.el.pause(); } catch (e) { /* nothing loaded */ }
    try {
      if (!back || back.state === 'closed') back = new window.AudioContext();
      const d = pcm(c.kind), b = back.createBuffer(1, d.length, SR); b.getChannelData(0).set(d);
      const s = back.createBufferSource(); s.buffer = b; s.loop = c.loop; s.connect(back.destination); s.start(); c.node = s;
      s.onended = () => { if (c.want === tok) { c.want = 0; c.node = null; put(c, ''); } };
      if (!c.loop) S.busy = Math.max(S.busy, Date.now() + 1500);
      if (back.state !== 'running') back.resume().catch(() => {});
      setTimeout(() => { if (c.want === tok) put(c, back.state === 'running' ? 'playing' : 'failed'); }, 500);
    } catch (e) { put(c, 'failed'); }
  }
  function start(id, kind, loop) {
    const c = CH[id]; end(id); if (muted()) return false;
    const tok = c.want = ++seq; c.kind = kind; c.loop = !!loop; c.at = -1; put(c, 'starting');
    c.el.src = clip(kind, c.loop);
    let p; try { p = c.el.play(); } catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(() => {
      if (c.want !== tok) return;
      c.ok = true; put(c, 'playing');
      setTimeout(() => { if (c.want === tok && !(c.el.currentTime > 0)) backup(c, tok); }, 1500);   // it says it plays, but its clock stands still
    }, e => {
      if (c.want !== tok) return;
      if (e && e.name === 'NotAllowedError') { c.ok = false; if (!c.loop) c.want = 0; put(c, 'blocked'); } else backup(c, tok);
    });
    return true;
  }
  function wake() {   // inside a click or key: lets every player sound later, and starts an alarm the browser was holding back
    if (muted()) return;
    for (const id in CH) {
      const c = CH[id];
      if (c.want) { if (c.loop && (c.st === 'blocked' || c.st === 'failed')) start(id, c.kind, true); continue; }
      if (c.ok || Date.now() - c.wake < 1500) continue;
      const w = c.wake = Date.now(), done = good => { if (c.wake !== w) return; c.wake = 0; if (good) c.ok = true; if (!c.want) c.el.pause(); for (const f of subs) { try { f(id, c.st); } catch (e) { console.error(e); } } };
      c.el.src = clip('none');
      try { c.el.play().then(() => done(true), () => done(false)); } catch (e) { done(false); }
    }
  }
  setInterval(() => {   // an alarm whose clock has stopped is silent: start it again
    for (const id in CH) { const c = CH[id]; if (!c.want || !c.loop || c.node || c.st !== 'playing') continue;
      const t = c.el.currentTime; if (t === c.at) start(id, c.kind, true); else c.at = t; }
  }, 3000);
  for (const ev of ['pointerdown', 'pointerup', 'click', 'keydown']) document.addEventListener(ev, wake, true);

  // ---------------------------------------------------------------- this tab's state, sent to the others when it changes
  function items() {
    const out = [];
    for (const [id, d] of S.src) { let l = ''; try { l = d.label() || ''; } catch (e) { l = ''; } if (l) out.push({ id, label: l, all: !!d.all, btn: d.btn || '' }); }
    return out;
  }
  function state(force) {
    const m = { t: 'state', page: 'desk', where: where(), items: items(), ring: S.ring };
    const k = JSON.stringify(m); if (!force && k === S.sent) return false;
    S.sent = k; post(m); return true;
  }
  const ringing = () => S.ring ? { title: S.ring, tab: TAB } : [...S.tabs].map(([tab, s]) => (s.ring ? { title: s.ring, tab } : null)).find(Boolean) || null;
  const tabName = tab => {
    if (tab === TAB) return 'this tab';
    const s = S.tabs.get(tab); if (!s) return null;
    return s.page === 'classic' ? 'the classic dashboard tab' : `another desk tab (${s.where})`;
  };

  // ---------------------------------------------------------------- stop, mute, the tab title
  function stopHere() { for (const f of S.stops) { try { f(); } catch (e) { console.error(e); } } }
  function applyMute(on) { if (on) hush(); for (const f of S.mutes) { try { f(on); } catch (e) { console.error(e); } } paint(); }
  // nothing in this tab can sound (or all muted): switch its sound systems off
  function idle() { if (muted() || (!S.ring && !items().length && Date.now() > S.busy)) hush(); }
  function setMute(on) { ls.set(MUTE, !!on); post({ t: 'mute', on: !!on }); applyMute(!!on); if (!on) wake(); }
  function setTitle() { const t = document.title.split(PRE).join(''); X.titlePre = S.ring ? PRE : ''; document.title = X.titlePre + t; }

  // what sounded lately, in every tab of this browser (newest last)
  function logIt(title, rang) {
    const L = ls.get(LOG, []);
    L.push({ at: Date.now(), title: String(title).slice(0, 140), tab: TAB, page: 'desk', where: where(), rang: !!rang });
    ls.set(LOG, L.slice(-25)); post({ t: 'played' });
  }
  // one alert, one tab: every desk tab reads the same Watchlist (and maybe the same chart), so the first tab to sound an
  // alert keeps it for 10 minutes and the others stay quiet; the bell in every tab can still stop it
  function claim(tag) {
    if (!tag) return true;
    const now = Date.now(), C = ls.get(CLAIM, {});
    for (const k of Object.keys(C)) if (!C[k] || now - C[k].at > HOLD) delete C[k];
    if (C[tag] && C[tag].tab !== TAB) return false;
    C[tag] = { tab: TAB, at: now }; ls.set(CLAIM, C); return true;
  }
  function release() { const C = ls.get(CLAIM, {}); let n = 0; for (const k of Object.keys(C)) if (C[k] && C[k].tab === TAB) { delete C[k]; n++; } if (n) ls.set(CLAIM, C); }

  function turnOff(id) { const d = S.src.get(id); if (d) { try { d.off(); } catch (e) { console.error(e); } } }

  RD.sound = {
    tab: TAB, muted, claim, contexts: () => [...CTX].map(c => c.state),
    // id: al / ap / ba · start(id, clip, loop), end(id) · state(id) (see CH) · ready(id): a click has allowed it to sound
    start, end, wake, state: id => CH[id].st, ready: id => CH[id].ok || CH[id].st === 'playing', onState(f) { subs.push(f); }, players: CH,
    // d: { label() → what it is ('' while it cannot sound), off(), all: one setting for every desk tab, btn: button text }
    source(id, d) { S.src.set(id, d); },
    onStop(f) { S.stops.push(f); },
    onMute(f) { S.mutes.push(f); },
    stopAll() { stopHere(); post({ t: 'stop' }); setTimeout(idle, 300); },
    ringing(title) { const r = title || null; if (r === S.ring) return; S.ring = r; setTitle(); state(); paint(); },
    played(title, rang) { logIt(title, rang); paint(); },
    changed() { if (state()) paint(); },
  };

  // ---------------------------------------------------------------- the bell and its panel
  function paintBell() {
    const r = ringing(), m = muted();
    btn.classList.toggle('ringing', !!r); btn.classList.toggle('muted', m && !r);
    const tip = r ? `Stop the alarm: ${r.title}${r.tab === TAB ? '' : ` (${tabName(r.tab) || 'another tab'})`}`
      : m ? 'Every sound on this site is muted. Click for sounds and alarms.' : 'Sounds and alarms: stop an alarm, mute every tab, see what made a sound';
    btn.title = tip; btn.setAttribute('aria-label', tip);
  }
  function body() {
    const esc = u.esc, r = ringing(), m = muted(), settled = Date.now() - S.asked > 600;
    let h = '<h3>Sounds and alarms</h3>';
    if (r) h += `<div class="snd-ring"><b>🔔 Ringing now</b><span>${esc(r.title)}</span><em>in ${esc(tabName(r.tab) || 'another tab')}</em></div><button type="button" class="snd-stop" data-snd="stop">Stop alarm</button>`;
    h += `<label class="snd-mute"><input type="checkbox" data-snd="mute"${m ? ' checked' : ''}> Mute every sound on this site</label>
      <p>In all tabs, the classic dashboard too, until you untick it. Alerts still show on screen, as notifications and on Telegram.</p>`;
    // what can make a sound: this tab first, then the others (a setting shared by every desk tab is listed once)
    const rows = items().map(it => ({ tab: TAB, ...it, who: `This tab (${where()})` }));
    for (const [tab, s] of S.tabs) for (const it of s.items || []) {
      if (it.all && rows.some(x => x.id === it.id && x.all)) continue;
      rows.push({ tab, ...it, who: s.page === 'classic' ? 'Classic dashboard tab' : `Desk tab (${s.where})` });
    }
    h += '<div class="snd-sec">Set to make a sound</div>';
    h += rows.length ? rows.map(x => `<div class="snd-row"><span><b>${esc(x.who)}</b>${esc(x.label)}</span><button type="button" data-snd-off="${esc(x.all ? '*' : x.tab)}|${esc(x.id)}">${esc(x.btn || 'Turn off')}</button></div>`).join('')
      : `<p>${settled ? 'Nothing in the open tabs of this site is set to make a sound, and their sound is switched off.' : 'Asking the other tabs…'}</p>`;
    if (settled) h += '<p class="snd-help"><b>Still hearing a sound?</b> It is not from a tab listed here. Check for a tab of this site that has been open since before this bell was added (reload it once), or another site or app: YouTube, Telegram, a notification. The tab playing it shows a speaker icon.</p>';
    const L = ls.get(LOG, []).slice(-8).reverse();
    h += '<div class="snd-sec">Sounded lately</div>';
    h += L.length ? '<div class="snd-log">' + L.map(e => {
      const n = tabName(e.tab), w = n ? n : (e.page === 'classic' ? 'the classic dashboard' : `a desk tab (${e.where})`) + (settled ? ', closed now' : '');
      return `<div><time>${hm(e.at)}</time><span>${esc(e.title)}${e.rang ? ' · rang' : ''}</span><em>${esc(w)}</em></div>`;
    }).join('') + '</div>' : '<p>No sound yet.</p>';
    return h + '<p class="snd-utc">Times in UTC.</p>';
  }
  function paint() { paintBell(); if (!pop.hidden) pop.innerHTML = body(); }
  function open(on) {
    pop.hidden = !on; btn.setAttribute('aria-expanded', String(on));
    if (!on) return;
    S.asked = Date.now(); post({ t: 'hi' }); paint(); setTimeout(paint, 700);
  }

  btn.addEventListener('click', e => {
    e.stopPropagation();
    const r = ringing();
    if (r) {   // the button says Stop alarm: stop it everywhere, and say where it was
      RD.sound.stopAll();
      RD.toast(`🔕 Alarm stopped: ${r.title}${r.tab === TAB ? '' : ` · it was ringing in ${tabName(r.tab) || 'another tab'}`}`, 'up');
      if (r.tab !== TAB) { const s = S.tabs.get(r.tab); if (s) S.tabs.set(r.tab, { ...s, ring: null }); }
      paint(); return;
    }
    open(pop.hidden);
  });
  pop.addEventListener('click', e => {
    if (e.target.closest('[data-snd="stop"]')) { const r = ringing(); RD.sound.stopAll(); if (r && r.tab !== TAB) { const s = S.tabs.get(r.tab); if (s) S.tabs.set(r.tab, { ...s, ring: null }); } paint(); return; }
    const off = e.target.closest('[data-snd-off]');
    if (off) {
      const [tab, id] = off.dataset.sndOff.split('|');
      if (tab === TAB || tab === '*') { turnOff(id); setTimeout(idle, 300); }
      if (tab !== TAB) post({ t: 'off', to: tab, id });
      off.disabled = true; off.textContent = 'Off';
      setTimeout(() => { state(); S.asked = Date.now(); S.tabs.clear(); post({ t: 'hi' }); paint(); setTimeout(paint, 700); }, 400);
    }
  });
  pop.addEventListener('change', e => {
    if (!e.target.matches('[data-snd="mute"]')) return;
    const on = e.target.checked; setMute(on);
    RD.toast(on ? '🔕 Every sound on this site is muted, in all tabs.' : '🔔 Sounds are back on.', on ? 'down' : 'up');
  });
  document.addEventListener('click', e => { if (!pop.hidden && !root.contains(e.target)) open(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden) open(false); });

  // ---------------------------------------------------------------- the other tabs
  if (ch) ch.onmessage = e => {
    const m = e.data || {}; if (!m.from || m.from === TAB) return;
    if (m.t === 'hi') state(true);
    else if (m.t === 'state') { S.tabs.set(m.from, m); paint(); }
    else if (m.t === 'bye') { S.tabs.delete(m.from); paint(); }
    else if (m.t === 'stop') { stopHere(); setTimeout(idle, 300); }
    else if (m.t === 'mute') applyMute(!!m.on);
    else if (m.t === 'played') { if (!pop.hidden) paint(); }
    else if (m.t === 'off' && (m.to === TAB || m.to === '*')) { turnOff(m.id); setTimeout(() => { state(); idle(); }, 300); }
  };
  window.addEventListener('storage', e => { if (e.key === MUTE) applyMute(muted()); });
  window.addEventListener('pagehide', () => { release(); post({ t: 'bye' }); });
  window.addEventListener('pageshow', e => { if (e.persisted) { post({ t: 'hi' }); state(true); } });
  setInterval(() => { if (state()) paint(); else paintBell(); idle(); }, 2000);   // a setting changed in this tab
  post({ t: 'hi' }); setTimeout(() => state(true), 50);
  paintBell();
})();
