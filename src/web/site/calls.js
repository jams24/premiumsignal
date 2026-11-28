// ReplayDesk · "My calls" for the NY open plan (Indicators → NY open plan → 🎯 My calls). At 08:00 New York on a weekday the
// user calls Buy / Sell / Skip before the plan's read shows; the browser scores each call with the plan's exits. Saved here
// so the calls follow the account (and the key-only admin, as owner "admin"). The first call for a coin and day stands:
// a call is never changed after the day has been seen.
const { q } = require('./db');

const DAY = 864e5, MAX_POST = 400, SEND = 3000;
const SYM = /^[\w.:/-]{1,40}$/, EX = /^\w{1,12}$/;

function clean(c) {
  if (!c || typeof c !== 'object') return null;
  const d0 = +c.d0, side = +c.side;
  if (!Number.isInteger(d0) || d0 % DAY !== 0 || d0 < Date.UTC(2017, 0, 1) || d0 > Date.now() + 2 * DAY) return null;
  const w = new Date(d0).getUTCDay(); if (w === 0 || w === 6) return null;
  if (![1, 0, -1].includes(side) || typeof c.sym !== 'string' || !SYM.test(c.sym)) return null;
  const o = { sym: c.sym, d0, side, mode: c.mode === 'live' ? 'live' : 'replay', at: Number.isFinite(+c.at) ? Math.round(+c.at) : 0, wt: Date.now() };
  if (typeof c.ex === 'string' && EX.test(c.ex)) o.ex = c.ex;
  return o;
}

async function get(owner) {
  const r = await q('SELECT data FROM web_nyo_calls WHERE owner = $1 ORDER BY d0 DESC LIMIT $2', [owner, SEND]);
  return { calls: r.rows.map(x => x.data) };
}

async function post(owner, b) {
  const seen = new Set(), list = [];
  for (const c of (Array.isArray(b && b.calls) ? b.calls.slice(0, MAX_POST) : []).map(clean)) if (c && !seen.has(c.sym + c.d0)) { seen.add(c.sym + c.d0); list.push(c); }
  if (!list.length) return { status: 200, body: { ok: true, saved: 0 } };
  const vals = [], args = [owner];
  list.forEach((c, i) => { vals.push(`($1, $${i * 4 + 2}, $${i * 4 + 3}, $${i * 4 + 4}, $${i * 4 + 5})`); args.push(c.sym, c.d0, c.wt, JSON.stringify(c)); });
  const r = await q(`INSERT INTO web_nyo_calls (owner, sym, d0, wt, data) VALUES ${vals.join(', ')} ON CONFLICT (owner, sym, d0) DO NOTHING`, args);
  return { status: 200, body: { ok: true, saved: r.rowCount } };
}

module.exports = { get, post, clean };
