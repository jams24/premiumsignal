// ReplayDesk · desk settings on the account: watchlist, drawings, indicators, price alerts, NY plan… follow the account to
// every device it is signed in on (browser side: assets/desksync.js). One row per small piece ("rd-ui-v1|ema20",
// "rd-draw-v1|BTCUSDT|<id>"), so two devices changing different things never overwrite each other; on the same piece the
// last one to arrive wins. v is a JSON array: [value], or [] = deleted (kept 30 days so open pages hear about it).
// rev counts the saves of an account: a page asks for everything after the rev it has. An account starts empty: only a
// desktop browser may put the first copy in (seed), and only once, so a phone never decides the starting settings.
const { q } = require('./db');

const MAX_KEYS = 4000, MAX_VAL = 60000, MAX_TOTAL = 3e6, MAX_POST = 4000;
const KEY = /^rd-[a-z0-9-]{1,30}(\|[^\u0000-\u001f]{1,140})?$/;

const rowsOf = r => { const o = {}; for (const x of r.rows) o[x.k] = x.v; return o; };

async function get(owner, since) {
  // one statement = one snapshot: the rev always belongs to the rows it comes with
  const r = await q(`SELECT m.rev, s.k, s.v FROM web_sync_meta m LEFT JOIN web_sync s ON s.owner = m.owner AND s.rev > $2 ${since > 0 ? '' : "AND s.v <> '[]'::jsonb"} WHERE m.owner = $1`, [owner, since > 0 ? since : 0]);
  if (!r.rows.length) return { seeded: false, rev: 0, state: {} };
  return { seeded: true, rev: Number(r.rows[0].rev), state: rowsOf({ rows: r.rows.filter(x => x.k != null) }) };
}

function clean(ch) {
  if (!ch || typeof ch !== 'object' || Array.isArray(ch)) return null;
  const o = {}, ks = Object.keys(ch);
  if (ks.length > MAX_POST) return null;
  for (const k of ks) {
    const v = ch[k];
    if (!KEY.test(k) || !Array.isArray(v) || v.length > 1) continue;
    const s = JSON.stringify(v);
    if (s.length > MAX_VAL || s.includes('\\u0000')) continue;
    o[k] = v;
  }
  return o;
}

async function post(owner, b, mobile) {
  const ch = clean(b.changes); if (!ch) return { status: 400, body: { error: 'body' } };
  const data = JSON.stringify(ch), since = Number.isInteger(b.since) && b.since > 0 ? b.since : 0;
  if (b.seed === true) {
    if (mobile) return { status: 403, body: { error: 'seed', message: 'The first copy comes from a desktop browser.' } };
    const r = await q(`WITH m AS (INSERT INTO web_sync_meta (owner, rev) VALUES ($1, 1) ON CONFLICT (owner) DO NOTHING RETURNING rev),
      w AS (INSERT INTO web_sync (owner, k, v, rev) SELECT $1, e.key, e.value, m.rev FROM m, jsonb_each($2::jsonb) e RETURNING 1) SELECT rev FROM m`, [owner, data]);
    if (!r.rows.length) return { status: 409, body: Object.assign({ error: 'seeded' }, await get(owner, 0)) };   // another browser was first
    return { status: 200, body: { ok: true, rev: 1, state: {} } };
  }
  const size = (await q('SELECT count(*)::int n, coalesce(sum(length(v::text)), 0)::int b FROM web_sync WHERE owner = $1', [owner])).rows[0];
  if (size.n + Object.keys(ch).length > MAX_KEYS * 2 || size.b + data.length > MAX_TOTAL * 2) return { status: 413, body: { error: 'size', message: 'Too many saved settings.' } };
  // the meta row's lock lines the saves up, so a rev is never visible before the ones under it
  const r = await q(`WITH m AS (UPDATE web_sync_meta SET rev = rev + 1, updated_at = now() WHERE owner = $1 RETURNING rev),
    w AS (INSERT INTO web_sync (owner, k, v, rev) SELECT $1, e.key, e.value, m.rev FROM m, jsonb_each($2::jsonb) e
      ON CONFLICT (owner, k) DO UPDATE SET v = excluded.v, rev = excluded.rev, at = now() RETURNING 1) SELECT rev FROM m`, [owner, data]);
  if (!r.rows.length) return { status: 409, body: { error: 'unseeded', seeded: false } };
  const rev = Number(r.rows[0].rev), all = await get(owner, since);
  for (const k in ch) if (all.rev === rev) delete all.state[k];   // what this page just sent needn't come back
  return { status: 200, body: { ok: true, rev: all.rev, state: all.state } };
}

module.exports = { get, post, clean };
