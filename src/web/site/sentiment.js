'use strict';
/* Crypto Fear & Greed for the desk's Market panel (GET /api/site/fng, signed-in users, rate limited):
   - CoinMarketCap's index (the dial on coinmarketcap.com, updated through the day): now, yesterday, last week, last month,
     the year's high and low, and the last 90 days
   - alternative.me's index (the older one many sites quote): one value a day, the last 90 days
   Both are public. CoinMarketCap's answer can't be read by a browser on another site, so the server reads both, at most
   every 10 minutes, and keeps one shared copy. */
const logger = require('../../utils/logger');

const HDR = { 'User-Agent': 'Mozilla/5.0 (ReplayDesk)', Accept: 'application/json' };
const C = { d: null, at: 0, errs: [], busy: null };
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const clip = s => String(s || '').slice(0, 40);

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: HDR });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
// one reading: score 0–100, its name ("Extreme fear" …), time in ms
const pt = (v, name, tSec) => (num(v) != null && num(tSec) ? { v: num(v), name: clip(name), t: num(tSec) * 1000 } : null);

async function cmc() {
  const e = Math.floor(Date.now() / 1000);
  const j = await get(`https://api.coinmarketcap.com/data-api/v3/fear-greed/chart?start=${e - 100 * 86400}&end=${e}`);
  const d = j && j.data;
  if (!d || !Array.isArray(d.dataList) || !d.dataList.length) throw new Error('no data');
  const hv = d.historicalValues || {}, one = x => (x ? pt(x.score, x.name, x.timestamp) : null);
  const hist = d.dataList.map(one).filter(Boolean).sort((a, b) => a.t - b.t).slice(-90);
  if (!hist.length) throw new Error('no data');
  return { now: one(hv.now) || hist[hist.length - 1], yesterday: one(hv.yesterday), week: one(hv.lastWeek), month: one(hv.lastMonth),
    yearHigh: one(hv.yearlyHigh), yearLow: one(hv.yearlyLow), hist };
}

async function alt() {
  const at = Date.now(), j = await get('https://api.alternative.me/fng/?limit=90');
  const raw = (j && Array.isArray(j.data) && j.data) || [];
  const L = raw.map(x => pt(x.value, x.value_classification, x.timestamp)).filter(Boolean).sort((a, b) => b.t - a.t);   // newest first
  if (!L.length) throw new Error('no data');
  const wait = num(raw[0] && raw[0].time_until_update);
  return { now: L[0], yesterday: L[1] || null, week: L[7] || null, month: L[30] || null,
    next: wait != null && wait >= 0 ? at + wait * 1000 : null, hist: L.slice().reverse() };
}

async function refresh() {
  const errs = [], got = {};
  await Promise.all([['cmc', cmc, 'CoinMarketCap'], ['alt', alt, 'alternative.me']].map(async ([k, f, name]) => {
    try { got[k] = await f(); } catch (e) { errs.push(`${name}: ${e.message}`); }
  }));
  const old = C.d || {};
  if (got.cmc || got.alt) C.d = { cmc: got.cmc || old.cmc || null, alt: got.alt || old.alt || null };   // a failed source keeps its last copy
  C.errs = errs; C.at = Date.now();
  if (errs.length === 2) logger.warn(`[web] fear & greed: ${errs.join('; ')}`);
}

async function fng() {
  if (Date.now() - C.at > (C.d ? 10 : 2) * 60e3 && !C.busy) C.busy = refresh().finally(() => { C.busy = null; });
  if (C.busy && !C.d) await C.busy;   // the first call waits; later ones get the cached copy while it refreshes
  return { at: C.at, cmc: (C.d && C.d.cmc) || null, alt: (C.d && C.d.alt) || null, errors: C.errs };
}

module.exports = { fng };
