// Price alerts on the pump bot's coins (desk Watchlist → 🤖 Bot coins → 🔔), checked by the server every minute: a hit
// reaches the owner's Telegram DM with the desk closed, and the open desk (GET /api/botalerts). Set by hand on any coin in
// the list (a price, a plan level, a % from now), or by the auto rule on each new coin the bot skipped (falls / rises X%
// from the signal price, breaks the pump top). Read-only: public candles and the bot's own signal log. It never trades.
const simApi = require('../web/simApi');
const siteDb = require('../web/site/db');
const logger = require('../utils/logger');

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SETTING = 'bot_coin_alerts';
const MAX_ACTIVE = 60, MAX_KEEP = 150, MAX_EVENTS = 60, MAX_LINES = 8, MAX_BODY = 8192, COINS_PER_TICK = 30;
const KEEP_DONE = 3 * DAY, MAX_UNTIL = 30 * DAY, BACKOFF = 5 * MIN;
const STATES = ['skipped', 'noenter', 'unposted', 'paper'];
const FALLS = [0, 5, 10, 15, 20, 30], RISES = [0, 5, 10, 20, 30], HOURS = [6, 24, 72, 168];
const AUTO = { on: false, states: ['skipped', 'noenter', 'unposted'], tags: [], fall: 10, rise: 0, top: true, hours: 24, since: 0 };
const SETTLE = 3 * MIN, LOOKBACK = HOUR, AUTO_EVERY = 2 * MIN;   // a signal's decision can take a moment · after a restart, read back an hour

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hm = t => new Date(t).toISOString().slice(11, 16);
const coinName = s => String(s).replace(/USDT$/, '');
const precFor = p => (p > 0 ? Math.min(8, Math.max(2, 4 - Math.floor(Math.log10(p)))) : 4);
const fpx = v => (+v).toFixed(precFor(+v));
const pctTxt = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + '%';
const nextTurn = () => new Promise(r => setImmediate(r));
const num = v => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? +v : NaN);
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function cleanCoin(s) {
  const c = String(s || '').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 30);
  return c.length > 4 && c.endsWith('USDT') ? c : null;
}

// the signal an alert was set from (shown in the message), never trusted beyond plain values
function cleanSig(g) {
  if (!g || typeof g !== 'object') return null;
  const t = num(g.t), price = num(g.price), pumpPct = num(g.pumpPct);
  return { t: t > 0 ? t : null, price: price > 0 ? price : null, pumpPct: isFinite(pumpPct) ? pumpPct : null,
    state: STATES.concat('traded', 'waiting').includes(g.state) ? g.state : null, tag: str(g.tag, 40), kind: g.kind === 'switch' ? 'switch' : 'short',
    side: g.side === 'long' ? 'long' : 'short' };
}

function cleanAlert(a) {
  if (!a || typeof a !== 'object') return null;
  const sym = cleanCoin(a.sym), p = num(a.p), dir = a.dir === 1 || a.dir === -1 ? a.dir : 0;
  if (!sym || !(p > 0) || !isFinite(p) || !dir) return null;
  const at = num(a.at), until = num(a.until), fired = num(a.fired), hit = num(a.hit), ref = num(a.ref);
  return { id: str(a.id, 24) || newId(), sym, ex: a.ex === 'bybit' ? 'bybit' : 'binance', p, dir, ref: ref > 0 ? ref : null,
    what: str(a.what, 48), note: str(a.note, 60), by: a.by === 'auto' ? 'auto' : 'you', at: at > 0 ? at : Date.now(),
    until: until > 0 ? until : 0, fired: fired > 0 ? fired : 0, hit: hit > 0 ? hit : null, sig: cleanSig(a.sig) };
}

function cleanAuto(p, cur, now = Date.now()) {
  const c = { ...AUTO, ...cur };
  if (!p || typeof p !== 'object') return c;
  if (p.on !== undefined) { const on = p.on === true; if (on && !c.on) c.since = now; c.on = on; }
  if (Array.isArray(p.states)) c.states = STATES.filter(s => p.states.includes(s));
  if (Array.isArray(p.tags)) c.tags = [...new Set(p.tags.map(t => str(t, 30)).filter(Boolean))].slice(0, 20);   // skip reasons; none = every reason
  if (p.fall !== undefined && FALLS.includes(+p.fall)) c.fall = +p.fall;
  if (p.rise !== undefined && RISES.includes(+p.rise)) c.rise = +p.rise;
  if (p.top !== undefined) c.top = p.top === true;
  if (p.hours !== undefined && HOURS.includes(+p.hours)) c.hours = +p.hours;
  if (p.since !== undefined && num(p.since) > 0) c.since = num(p.since);
  return c;
}

function cleanCfg(v) {
  const c = v && typeof v === 'object' ? v : {}, au = c.auto && typeof c.auto === 'object' ? c.auto : {};
  return {
    alerts: (Array.isArray(c.alerts) ? c.alerts : []).map(cleanAlert).filter(Boolean).slice(-MAX_KEEP),
    auto: { ...cleanAuto({ ...au, on: undefined, since: undefined }, AUTO), on: au.on === true, since: num(au.since) > 0 ? num(au.since) : 0 },
    done: (Array.isArray(c.done) ? c.done : []).map(x => str(x, 60)).filter(Boolean).slice(-400),
    site: typeof c.site === 'string' && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(c.site) ? c.site : '',
  };
}

function chartLink(a, site) {
  const base = (process.env.PUBLIC_URL || site || '').replace(/\/+$/, '');
  return /^https:/.test(base) ? `${base}/app#chart=${encodeURIComponent(a.sym)}/5m/${a.ex}` : '';
}

// one alert that hit → a few plain lines
function lines(a, now) {
  const g = a.sig, from = g && g.price ? ` (${pctTxt((a.hit / g.price - 1) * 100)} from the signal at ${fpx(g.price)})` : '';
  const why = g ? `${g.state === 'traded' ? 'Traded' : g.state === 'unposted' ? 'Not posted' : g.state === 'noenter' ? 'No ENTER' : g.state === 'paper' ? 'Paper only' : 'Skipped'}${g.tag && !/^(not posted|paper only)$/.test(g.tag) ? ': ' + g.tag : ''}` +
    ` · ${g.kind === 'switch' ? 'switch ' + g.side : 'pump short'}${g.pumpPct != null ? ' +' + Math.round(g.pumpPct) + '%' : ''}${g.t ? ' · signal ' + ago(now - g.t) + ' ago' : ''}` : '';
  const wick = a.dir === 1 ? a.hit < a.p : a.hit > a.p;
  return { title: `${coinName(a.sym)} ${a.dir === 1 ? 'rose to' : 'fell to'} ${fpx(a.p)}`,
    body: `Now ${fpx(a.hit)}${from}${wick ? ', it touched the level on a wick' : ''}.${!g && a.ref ? ` Set ${ago(now - a.at)} ago at ${fpx(a.ref)}.` : ''}${a.what ? ' Alert: ' + a.what + (a.by === 'auto' ? ' (auto)' : '') + '.' : ''}${why ? ' ' + why + '.' : ''}${a.note ? ' Note: ' + a.note : ''}` };
}
const ago = ms => { const m = Math.max(0, Math.round(ms / MIN)); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd'; };

function message(list, now, site) {
  const shown = list.slice(0, MAX_LINES);
  return `🔔 <b>Bot coin alert${list.length > 1 ? 's' : ''}</b> · ${hm(now)} UTC\n\n` + shown.map(a => {
    const l = lines(a, now), u = chartLink(a, site);
    return `<b>${esc(l.title)}</b>\n${esc(l.body)}${u ? `\n<a href="${esc(u)}">Open chart</a>` : ''}`;
  }).join('\n\n') + (list.length > shown.length ? `\n\n+${list.length - shown.length} more` : '') + '\n\n<i>A price alert, not a signal</i>';
}

const dbStore = {
  async load() { const r = await siteDb.q('SELECT value FROM web_settings WHERE key = $1', [SETTING]); return r.rows[0] ? r.rows[0].value : null; },
  async save(v) { await siteDb.q('INSERT INTO web_settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()', [SETTING, JSON.stringify(v)]); },
};

class BotCoinAlerts {
  // send(html) delivers one message to the owner's DM. klines, signals, store and now can be replaced in tests.
  constructor({ send, klines, signals, store, now } = {}) {
    this.send = send;
    this.kl = klines || { binance: simApi.binanceKlines, bybit: simApi.bybitKlines };
    this.signals = signals || (days => simApi.botSignals(days));
    this.store = store || dbStore;
    this.now = now || Date.now;
    this.cfg = cleanCfg(null);
    this.chk = new Map();      // alert id → the newest 1m candle already read (it may still have been open)
    this.seen = new Map();     // ex|sym → when its candles were last read (the oldest go first when there are many coins)
    this.autoAt = 0;
    this.events = [];
    this.seq = this.now();
    this.pause = 0;
    this.running = false;
    this.timer = null;
    this.last = null;
    this.sendErr = '';
  }

  async load() {
    for (let i = 0; i < 12; i++) {
      if (this.store !== dbStore || siteDb.ready()) {
        const v = await this.store.load();
        if (v) this.cfg = cleanCfg(v);
        return this.cfg;
      }
      await new Promise(r => setTimeout(r, 5000));
    }
    logger.warn('[BOT ALERTS] not loaded: accounts database not ready');
    return this.cfg;
  }

  async save() { await this.store.save(this.cfg); }

  waiting(t = this.now()) { return this.cfg.alerts.filter(a => !a.fired && !(a.until && a.until <= t)); }

  // keeps every waiting alert and the newest few that hit or ran out (for the desk's list), drops the rest
  trim() {
    const t = this.now(), wait = new Set(this.waiting(t).map(a => a.id));
    const done = this.cfg.alerts.filter(a => !wait.has(a.id) && t - (a.fired || a.until || a.at) < KEEP_DONE);
    this.cfg.alerts = this.cfg.alerts.filter(a => wait.has(a.id) || done.includes(a)).slice(-MAX_KEEP);
  }

  async price(sym, ex) {
    const t = this.now(), ks = await this.kl[ex](sym, '1m', Math.floor(t / MIN) * MIN - 3 * MIN, t);
    return ks.length ? +ks[ks.length - 1][4] : null;
  }

  // a new alert: rises to / falls to from the price now (as the desk's own alerts)
  async add(raw, by = 'you') {
    const a = cleanAlert({ ...raw, id: null, dir: 1, by, at: this.now(), fired: 0, hit: null });   // dir: set from the price below
    if (!a) throw new Error('An alert needs a coin and a price');
    if (a.until && (a.until <= this.now() || a.until - this.now() > MAX_UNTIL)) a.until = Math.min(this.now() + MAX_UNTIL, Math.max(a.until, this.now() + HOUR));
    if (this.waiting().length >= MAX_ACTIVE) throw new Error(`Up to ${MAX_ACTIVE} alerts at a time: delete some first`);
    if (this.waiting().some(x => x.sym === a.sym && x.ex === a.ex && Math.abs(x.p / a.p - 1) < 1e-6)) throw new Error(`${coinName(a.sym)} already has an alert at ${fpx(a.p)}`);
    const px = raw.px > 0 ? +raw.px : await this.price(a.sym, a.ex).catch(() => null);
    if (!(px > 0)) throw new Error(`No ${coinName(a.sym)} price on ${a.ex} right now. Try again in a minute`);
    if (Math.abs(a.p / px - 1) < 1e-4) throw new Error(`That is ${coinName(a.sym)}'s price now (${fpx(px)}): pick a level above or below it`);
    a.dir = a.p > px ? 1 : -1; a.ref = px;
    this.cfg.alerts.push(a); this.trim();
    await this.save();
    return a;
  }

  async del(id) {
    const n = this.cfg.alerts.length;
    this.cfg.alerts = this.cfg.alerts.filter(a => a.id !== id);
    if (this.cfg.alerts.length !== n) { this.chk.delete(id); await this.save(); }
  }

  async clearDone() {
    const w = new Set(this.waiting().map(a => a.id));
    this.cfg.alerts = this.cfg.alerts.filter(a => w.has(a.id));
    await this.save();
  }

  async setAuto(patch, site) {
    this.cfg.auto = cleanAuto(patch, this.cfg.auto, this.now());
    if (site !== undefined) this.cfg.site = site;
    await this.save();
    return this.cfg.auto;
  }

  start() {
    if (this.timer) return;
    const next = () => { this.timer = setTimeout(() => this.tick().catch(e => logger.error(`[BOT ALERTS] ${e.message}`)).finally(next), MIN - (Date.now() % MIN) + 7000); };
    next();
  }

  stop() { clearTimeout(this.timer); this.timer = null; }

  async deliver(html) {
    if (!this.send) return false;
    try { await this.send(html); this.sendErr = ''; return true; } catch (e) { this.sendErr = 'Telegram did not take the last alert'; logger.warn(`[BOT ALERTS] Telegram send failed: ${e.message}`); return false; }
  }

  // The auto rule: each new coin the bot skipped (signals after the rule was turned on, once they are decided) gets its alerts
  async autoRule() {
    const A = this.cfg.auto;
    if (!A.on || !A.states.length || !(A.fall || A.rise || A.top) || this.now() - this.autoAt < AUTO_EVERY) return;
    this.autoAt = this.now();
    const j = await this.signals(2);
    const done = new Set(this.cfg.done);
    const items = (j.signals || []).map(s => ({ ...s, key: 's' + s.id })).concat((j.unposted || []).map(u => ({ ...u, key: 'u' + u.symbol + '|' + u.t })));
    let changed = false;
    for (const s of items.sort((a, b) => a.t - b.t)) {
      if (done.has(s.key) || !(s.t >= A.since) || s.state === 'waiting' || this.now() - s.t < SETTLE) continue;
      done.add(s.key); changed = true;
      if (!A.states.includes(s.state)) continue;
      if (A.tags.length && s.state === 'skipped' && !A.tags.includes(s.tag)) continue;
      await this.autoAdd(s, A).catch(e => logger.warn(`[BOT ALERTS] auto alerts for ${s.symbol}: ${e.message}`));
      await nextTurn();
    }
    if (changed) { this.cfg.done = [...done].slice(-400); await this.save(); }
  }

  async autoAdd(s, A) {
    const sym = cleanCoin(s.symbol), ex = s.ex === 'bybit' ? 'bybit' : 'binance', base = +s.price;
    if (!sym || !(base > 0)) return;
    const px = await this.price(sym, ex).catch(() => null);
    if (!(px > 0)) return;
    let top = s.high24 > 0 ? +s.high24 : null;
    if (A.top && !top) {   // a coin that was never posted has no top on record: its last 24 hours
      const t = this.now(), ks = await this.kl[ex](sym, '1h', t - DAY, t).catch(() => []);
      if (ks.length) top = Math.max(...ks.map(k => +k[2]));
    }
    const sig = { t: s.t, price: base, pumpPct: s.pumpPct, state: s.state, tag: s.tag, kind: s.kind, side: s.side };
    const want = [];
    if (A.fall) want.push({ p: base * (1 - A.fall / 100), what: `falls ${A.fall}% from the signal` });
    if (A.rise) want.push({ p: base * (1 + A.rise / 100), what: `rises ${A.rise}% from the signal` });
    if (A.top && top) want.push({ p: top * 1.001, what: 'breaks the pump top' });
    const until = this.now() + A.hours * HOUR;
    for (const w of want) {
      if (Math.abs(w.p / px - 1) < 0.002) continue;   // already there: nothing to wait for
      if ((w.what.startsWith('falls') && px <= w.p) || (!w.what.startsWith('falls') && px >= w.p)) continue;   // already passed it
      try { await this.add({ sym, ex, p: w.p, what: w.what, until, sig, px }, 'auto'); } catch (e) { if (!/already has an alert/.test(e.message)) throw e; }
    }
  }

  async tick() {
    if (this.running || this.now() < this.pause) return;
    this.running = true;
    const t0 = this.now();
    try {
      await this.autoRule().catch(e => logger.warn(`[BOT ALERTS] auto rule: ${e.message}`));
      const by = new Map();
      for (const a of this.waiting(t0)) { const k = a.ex + '|' + a.sym; if (!by.has(k)) by.set(k, []); by.get(k).push(a); }
      const coins = [...by.keys()].sort((x, y) => (this.seen.get(x) || 0) - (this.seen.get(y) || 0)).slice(0, COINS_PER_TICK);
      const hits = [];
      let fails = 0;
      for (const k of coins) {
        const [ex, sym] = k.split('|'), as = by.get(k);
        // candles that opened after the alert was set (after a restart: the last hour of them)
        const st = a => this.chk.get(a.id) || Math.max(Math.ceil(a.at / MIN) * MIN, Math.floor((t0 - LOOKBACK) / MIN) * MIN);
        try {
          // always down to the newest candle: its close is the price now, which counts even in the minute the alert was set
          const ks = await this.kl[ex](sym, '1m', Math.min(...as.map(st), Math.floor(this.now() / MIN) * MIN), this.now());
          this.seen.set(k, this.now());
          const lastK = ks.length ? ks[ks.length - 1] : null;
          for (const a of as) {
            let hi = lastK ? +lastK[4] : -Infinity, lo = lastK ? +lastK[4] : Infinity;
            for (const c of ks) if (c[0] >= st(a)) { if (+c[2] > hi) hi = +c[2]; if (+c[3] < lo) lo = +c[3]; }
            if (a.dir === 1 ? hi >= a.p : lo <= a.p) { a.fired = this.now(); a.hit = lastK ? +lastK[4] : a.p; hits.push(a); this.chk.delete(a.id); }
            else if (lastK && lastK[0] >= st(a)) this.chk.set(a.id, lastK[0]);
          }
        } catch (e) {   // a timeout or a hiccup: the next minute reads the same candles again
          fails++;
          if (/too many|429|418|banned|rate limit/i.test(e.message)) { this.pause = this.now() + BACKOFF; logger.warn(`[BOT ALERTS] rate limited, waiting 5 minutes: ${e.message}`); break; }
          logger.debug(`[BOT ALERTS] ${sym} candles: ${e.message}`);
        }
        await nextTurn();
      }
      const before = this.cfg.alerts.length; this.trim();
      if (hits.length || this.cfg.alerts.length !== before) await this.save();
      if (hits.length) {
        for (const a of hits) {
          const l = lines(a, this.now());
          this.events.push({ id: ++this.seq, at: this.now(), sym: a.sym, ex: a.ex, dir: a.dir, alert: a.id, tone: a.dir === 1 ? 'up' : 'down', title: '🔔 ' + l.title, body: l.body });
        }
        this.events = this.events.slice(-MAX_EVENTS);
        await this.deliver(message(hits, this.now(), this.cfg.site));
      }
      this.last = { at: this.now(), ms: this.now() - t0, coins: coins.length, fails };
    } finally { this.running = false; }
  }

  status() {
    return { waiting: this.waiting().length, max: MAX_ACTIVE, at: this.last ? this.last.at : 0, fails: this.last ? this.last.fails : 0, paused: this.pause > this.now(), sendErr: this.sendErr };
  }

  view(since) {
    return { alerts: this.cfg.alerts, auto: this.cfg.auto, status: this.status(), last: this.seq,
      events: Number.isFinite(since) && since > 0 ? this.events.filter(e => e.id > since) : [] };
  }

  // GET /api/botalerts?since=<id> · POST { add } | { del } | { clearDone } | { auto }
  async handle(req, url, res) {
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (url.pathname !== '/api/botalerts') return json(404, { error: 'Not found' });
    try {
      let added = null;
      if (req.method === 'POST') {
        const body = await new Promise((resolve, reject) => {
          let n = 0; const parts = [];
          req.on('data', d => { n += d.length; if (n <= MAX_BODY) parts.push(d); });
          req.on('end', () => { if (n > MAX_BODY) return reject(new Error('Request too large')); try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { reject(new Error('Invalid JSON')); } });
          req.on('error', reject);
        });
        const b = body && typeof body === 'object' ? body : {};
        const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
        const site = /^(localhost|127\.)/.test(host) ? '' : `https://${host}`;
        if (b.add) { added = await this.add({ ...b.add, px: undefined }); if (site && site !== this.cfg.site) { this.cfg.site = site; await this.save(); } }
        else if (typeof b.del === 'string') await this.del(b.del);
        else if (b.clearDone) await this.clearDone();
        else if (b.auto) {
          const was = this.cfg.auto.on, auto = await this.setAuto(b.auto, site || this.cfg.site);
          if (auto.on && !was) {
            const what = [auto.fall && `falls ${auto.fall}% from the signal price`, auto.rise && `rises ${auto.rise}% from the signal price`, auto.top && 'breaks the pump top'].filter(Boolean).join(' or ');
            await this.deliver(`🔔 <b>Bot coin auto alerts on</b>\nEach new coin the bot skips (${auto.states.map(s => ({ skipped: 'skipped by a rule', noenter: 'no ENTER', unposted: 'not posted', paper: 'paper only' })[s]).join(', ')}) ${auto.tags.length && auto.states.includes('skipped') ? `(skip reasons: ${esc(auto.tags.join(', '))}) ` : ''}gets an alert here when it ${esc(what || '…')}, for ${auto.hours < 24 ? auto.hours + ' hours' : auto.hours / 24 + ' day' + (auto.hours > 24 ? 's' : '')}.\n\n<i>Price alerts, not signals</i>`);
          }
        }
      } else if (req.method !== 'GET') return json(405, { error: 'Method not allowed' });
      json(200, { ...this.view(Number(url.searchParams.get('since'))), added });
    } catch (e) { json(/too large|invalid json/i.test(e.message) ? 400 : /needs|already|price now|price on|at a time/i.test(e.message) ? 422 : 500, { error: e.message }); }
  }
}

module.exports = { BotCoinAlerts, cleanAlert, cleanAuto, cleanCfg, message, lines, AUTO, STATES, MAX_ACTIVE, FALLS, RISES, HOURS };
