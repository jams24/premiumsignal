'use strict';
/* Interbank FX candles for the desk.
   TradingView's FX charts (FX:USDJPY, OANDA:USDJPY…) show the interbank market. The exchanges' FX perps (Bybit USDJPYUSDT,
   EURUSDUSDT…) are separate, thin contracts: on 21 Nov 2026 Bybit's USDJPY sat ~0.20 yen under interbank on average, wicked
   further, and kept printing flat candles all weekend. So FX pairs get their own feed: Yahoo Finance's chart data (the source
   our FX research used), fetched here because browsers can't (no CORS), cached and shared so many viewers make few calls.
   Yahoo keeps 1m candles for 30 days, 5m / 15m for 60 days, 1h for 730 days, daily for decades. 4H and 1D are built from 1h
   (Yahoo's own daily FX bars close near the day's open price), 1W and 1M from 1D, on the desk's UTC buckets (weeks from
   Monday, months from the 1st);
   days older than 730 days come from Yahoo's daily bars with each close set to the next day's open. FX closes at the
   weekend: no candles then, like TradingView. Known gaps vs TradingView: Yahoo's week starts Monday 00:00 UTC (TradingView
   has ~2 thin hours from Sunday 22:00), and TradingView's FX days end 17:00 New York, ours at 00:00 UTC.
   Volume: spot FX has no shared volume (Yahoo's is 0), so the main USD pairs carry the volume of their CME currency future
   (6E = EUR/USD …; Yahoo's continuous front month, in contracts), summed on the same candle grid. Volume only: no buy / sell
   split, so no order flow. The yen, Canadian dollar, Swiss franc and peso futures are quoted the other way round (USD per
   unit), which doesn't matter for volume. No future (crosses, DXY on ICE): volume 0. CME's daily break (22:00–23:00 UTC in
   winter) and its holidays have no volume.
   Spot gold XAUUSD (11 Dec 2026) is the exception: Yahoo has no spot gold, so its prices come from Dukascopy's chart feed
   with Swissquote's live quote for the minute in progress (see "spot gold"), any date back to ~2003 on every timeframe;
   volume = COMEX gold futures (GC) like the pairs above. */
const https = require('https');

const MIN = 60e3, HOUR = 36e5, DAY = 864e5, WEEK = 7 * DAY, WEEK_OFF = 4 * DAY;
const UA = 'Mozilla/5.0';

// [desk symbol, Yahoo symbol, name, CME future (volume)]
const LIST = [
  ['EURUSD', 'EURUSD=X', 'Euro / US dollar', '6E'], ['GBPUSD', 'GBPUSD=X', 'British pound / US dollar', '6B'], ['USDJPY', 'JPY=X', 'US dollar / Japanese yen', '6J'],
  ['AUDUSD', 'AUDUSD=X', 'Australian dollar / US dollar', '6A'], ['NZDUSD', 'NZDUSD=X', 'New Zealand dollar / US dollar', '6N'], ['USDCAD', 'CAD=X', 'US dollar / Canadian dollar', '6C'],
  ['USDCHF', 'CHF=X', 'US dollar / Swiss franc', '6S'],
  ['EURJPY', 'EURJPY=X', 'Euro / Japanese yen'], ['GBPJPY', 'GBPJPY=X', 'British pound / Japanese yen'], ['AUDJPY', 'AUDJPY=X', 'Australian dollar / Japanese yen'],
  ['CADJPY', 'CADJPY=X', 'Canadian dollar / Japanese yen'], ['CHFJPY', 'CHFJPY=X', 'Swiss franc / Japanese yen'], ['NZDJPY', 'NZDJPY=X', 'New Zealand dollar / Japanese yen'],
  ['EURGBP', 'EURGBP=X', 'Euro / British pound'], ['EURCHF', 'EURCHF=X', 'Euro / Swiss franc'], ['EURAUD', 'EURAUD=X', 'Euro / Australian dollar'],
  ['EURCAD', 'EURCAD=X', 'Euro / Canadian dollar'], ['EURNZD', 'EURNZD=X', 'Euro / New Zealand dollar'], ['GBPCHF', 'GBPCHF=X', 'British pound / Swiss franc'],
  ['GBPAUD', 'GBPAUD=X', 'British pound / Australian dollar'], ['GBPCAD', 'GBPCAD=X', 'British pound / Canadian dollar'], ['GBPNZD', 'GBPNZD=X', 'British pound / New Zealand dollar'],
  ['AUDCAD', 'AUDCAD=X', 'Australian dollar / Canadian dollar'], ['AUDNZD', 'AUDNZD=X', 'Australian dollar / New Zealand dollar'], ['AUDCHF', 'AUDCHF=X', 'Australian dollar / Swiss franc'],
  ['NZDCAD', 'NZDCAD=X', 'New Zealand dollar / Canadian dollar'], ['NZDCHF', 'NZDCHF=X', 'New Zealand dollar / Swiss franc'], ['CADCHF', 'CADCHF=X', 'Canadian dollar / Swiss franc'],
  ['USDMXN', 'MXN=X', 'US dollar / Mexican peso', '6M'], ['USDZAR', 'ZAR=X', 'US dollar / South African rand'], ['USDTRY', 'TRY=X', 'US dollar / Turkish lira'],
  ['USDCNH', 'CNH=X', 'US dollar / Chinese yuan (offshore)'], ['USDSGD', 'SGD=X', 'US dollar / Singapore dollar'], ['USDHKD', 'HKD=X', 'US dollar / Hong Kong dollar'],
  ['USDSEK', 'SEK=X', 'US dollar / Swedish krona'], ['USDNOK', 'NOK=X', 'US dollar / Norwegian krone'], ['USDPLN', 'PLN=X', 'US dollar / Polish zloty'],
  ['DXY', 'DX-Y.NYB', 'US dollar index'],
];
const PAIRS = new Map(LIST.map(([s, y, name, fut]) => [s, { s, y, name, d: /JPY$/.test(s) || s === 'DXY' ? 3 : 5, fut: fut || null,
  F: fut ? { s: fut, y: fut + '=F', d: 8, vol: true } : null, cat: 'Forex' }]));   // F: the future, read through the same calls (volume only)
// Index futures on the same feed (added 30 Nov 2026): NAS100 = CME E-mini Nasdaq-100 (NQ=F, Yahoo's continuous front month),
// the closest free stand-in for a broker's "US100 cash" CFD: it trades ~23 h a weekday like the CFD and carries real CME
// volume (its own, so the volume profile works). Differences: it sits a little above the cash index (fair value, shrinking
// to expiry) and jumps when Yahoo rolls to the next quarter's contract; Yahoo's CME data is ~10 minutes behind, so it is for
// replay, backtests and levels, not live timing (QQQUSDT on Binance / Bybit is live and moves with it). Yahoo's daily futures
// bars close at the settlement, so the FX fix for old daily bars (close = next day's open) is not used here (idx).
PAIRS.set('NAS100', { s: 'NAS100', y: 'NQ=F', name: 'Nasdaq 100 (US100, NDX) · CME futures NQ, ~10 min delayed', d: 2, k: '0.25', fut: 'NQ', F: null, vol: true, idx: true, cat: 'Index' });
// US30 (added 27 Dec 2026) = CME E-mini Dow Jones ($5) (YM=F), the same way; whole points. No live stand-in: neither
// exchange lists a Dow perpetual (DIAUSDT is the DIA crypto coin, not the Dow ETF; checked 27 Dec 2026).
PAIRS.set('US30', { s: 'US30', y: 'YM=F', name: 'Dow Jones 30 (US30, DJI, DJ30, DOW) · CME futures YM, ~10 min delayed', d: 2, k: '1', fut: 'YM', F: null, vol: true, idx: true, cat: 'Index' });
// Spot gold (added 11 Dec 2026): the XAU/USD forex traders chart. Brokers quote it, not an exchange, and Yahoo dropped
// XAUUSD=X, so its prices come from Dukascopy (a Swiss forex bank) — see "spot gold" below. Volume: COMEX gold futures (GC).
PAIRS.set('XAUUSD', { s: 'XAUUSD', duka: 'XAU/USD', sq: 'XAU/USD', name: 'Gold / US dollar (spot gold, forex XAU/USD)', d: 3, k: '0.001', fut: 'GC',
  F: { s: 'GC', y: 'GC=F', d: 8, vol: true }, cat: 'Metals' });
// US stocks (added 18 Dec 2026): the stock itself from Yahoo, regular session only (09:30–16:00 New York = 14:30–21:00 UTC
// in winter, 13:30–20:00 in summer — TradingView's default stock chart), live, with its real share volume (so the volume
// profile works). The exchanges' stock perps are young (NVDAUSDT: Binance since 26 Mar 2026, Bybit since 6 May 2026); here
// daily candles go back to the listing (NVDA: Jan 1999, split-adjusted), 1h 2 years, 5m / 15m / 30m 60 days, 1m 30 days.
// Daily candles are Yahoo's own (the session's OHLC, no FX fix); 1H / 4H see stockHours below. 4 decimals kept so the
// split-adjusted early years (NVDA ~$0.04 in 1999) keep their shape; the desk shows 2 (k).
for (const [s, name] of [['NVDA', 'NVIDIA Corporation (Nasdaq: NVDA) · US stock, regular hours']])
  PAIRS.set(s, { s, y: s, name, d: 4, k: '0.01', fut: null, F: null, vol: true, idx: true, stock: true, cat: 'Stock' });

// desk timeframe → Yahoo interval, how far back Yahoo keeps it, and how candles are bucketed
const IV = {
  '1m': { y: '1m', ms: MIN, keep: 29.5 * DAY, span: 7 * DAY },
  '5m': { y: '5m', ms: 5 * MIN, keep: 59 * DAY, span: 59 * DAY },
  '15m': { y: '15m', ms: 15 * MIN, keep: 59 * DAY, span: 59 * DAY },
  '30m': { y: '15m', ms: 30 * MIN, keep: 59 * DAY, span: 59 * DAY },   // two 15m candles each (shares their cache), the way 4H is built from 1h
  '1H': { y: '60m', ms: HOUR, keep: 729 * DAY, span: 729 * DAY },
  '2H': { y: '60m', ms: 2 * HOUR, keep: 729 * DAY, span: 729 * DAY },   // two 1h candles each, like 4H
  '4H': { y: '60m', ms: 4 * HOUR, keep: 729 * DAY, span: 729 * DAY },
  '6H': { y: '60m', ms: 6 * HOUR, keep: 729 * DAY, span: 729 * DAY },   // six / eight 1h candles each, on the UTC 6- / 8-hour grid (as Binance)
  '8H': { y: '60m', ms: 8 * HOUR, keep: 729 * DAY, span: 729 * DAY },
  '1D': { y: '60m', ms: DAY, keep: Infinity, span: Infinity },
  '1W': { y: '60m', ms: WEEK, keep: Infinity, span: Infinity },
  '1M': { y: '60m', ms: 31 * DAY, keep: 40 * 365 * DAY, span: Infinity },   // Yahoo's daily FX goes back to ~2003 (DXY 1971)
};

// ---------------------------------------------------------------- upstream: one queue, a small cache
const cache = new Map();   // key → { at, ttl, v } or { p } while in flight
function remember(key, ttl, fn) {
  const c = cache.get(key), now = Date.now();
  if (c && c.p) return c.p;
  if (c && now - c.at < c.ttl) { cache.delete(key); cache.set(key, c); return Promise.resolve(c.v); }
  const p = fn().then(v => { cache.set(key, { at: Date.now(), ttl, v }); trim(); return v; }, e => { cache.delete(key); throw e; });
  cache.set(key, { p });
  return p;
}
function trim() { while (cache.size > 400) cache.delete(cache.keys().next().value); }

let running = 0; const waiting = [];
function queued(fn) {
  return new Promise((ok, no) => {
    const go = () => { running++; fn().then(ok, no).finally(() => { running--; const n = waiting.shift(); if (n) n(); }); };
    if (running < 3) go(); else waiting.push(go);
  });
}
function getJSON(url) {
  return queued(() => new Promise((ok, no) => {
    const req = https.get(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, timeout: 15000 }, res => {
      let body = '', size = 0;
      res.setEncoding('utf8');
      res.on('data', d => { size += d.length; if (size > 12e6) { req.destroy(new Error('FX feed answer too big')); return; } body += d; });
      res.on('end', () => {
        let j = null; try { j = JSON.parse(body); } catch (e) { /* not json */ }
        if (res.statusCode === 429) return no(new Error('The FX feed is busy. Try again in a minute.'));
        const err = j && j.chart && j.chart.error;
        if (err) return no(new Error(err.description || err.code || 'FX feed error'));
        if (res.statusCode !== 200 || !j) return no(new Error('FX feed answered HTTP ' + res.statusCode));
        ok(j);
      });
    });
    req.on('timeout', () => req.destroy(new Error('The FX feed did not answer in time')));
    req.on('error', no);
  }));
}

// raw candles [t, o, h, l, c, v] from Yahoo for [from, to] (ms), cleaned and put on whole buckets (v: the futures' volume, else 0)
async function chart(P, yiv, from, to, ttl) {
  // futures volume: Yahoo gives the first intraday candle of a window volume 0 and a candle starting at its end a partial
  // one, so the window is asked wider each side and the first intraday candle Yahoo sends is left out (daily bars are fine)
  let pad = P.vol ? (yiv === '1d' ? 4 * DAY : 2 * IVMS[yiv]) : 0, skip = P.vol && yiv !== '1d' ? 1 : 0, lo = from - (IVMS[yiv] || DAY), hi = to;
  let p1 = Math.floor((from - pad) / 1000), p2 = Math.ceil((to + pad) / 1000), key = '';
  if (P.stock && yiv !== '1d') {
    // stocks: the same Yahoo quirk, but a padded edge often lands in the shut hours, where the first candle Yahoo sends
    // is the session's first one. So stock windows run on whole UTC days instead: midnight UTC is always shut, so no
    // edge cuts a candle. Callers filter to what they asked for (the rows here are the whole days); live and history
    // windows can then cover the same days, so they are cached apart
    lo = Math.floor(from / DAY) * DAY; if (lo < Date.now() - YKEEP[yiv]) lo += DAY;   // past Yahoo's limit: the next day
    hi = Math.ceil(to / DAY) * DAY; pad = 0; skip = 0;
    if (lo >= hi) return [];
    p1 = lo / 1000; p2 = hi / 1000; key = ttl < HOUR ? '|l' : '|h';
  }
  return remember(`c|${P.y}|${yiv}|${p1}|${p2}${key}`, ttl, async () => {
    const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(P.y)}?interval=${yiv}&period1=${p1}&period2=${p2}&includePrePost=false`);
    const r = j.chart && j.chart.result && j.chart.result[0];
    if (!r || !r.timestamp) return [];
    const q = r.indicators.quote[0], f = 10 ** P.d, rd = v => Math.round(v * f) / f, out = [];
    for (let i = skip; i < r.timestamp.length; i++) {
      const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
      if (o == null || h == null || l == null || c == null || !(c > 0)) continue;
      let t = r.timestamp[i] * 1000;
      if (yiv === '1d') {   // Yahoo dates days at London midnight (23:00 UTC in summer): the UTC weekday it belongs to
        t = Math.floor((t + 3 * HOUR) / DAY) * DAY;
        const wd = new Date(t).getUTCDay(); if (wd === 6) t -= DAY; else if (wd === 0) t += DAY;
      } else t = Math.floor(t / IVMS[yiv]) * IVMS[yiv];
      if (t < lo || t > hi) continue;
      out.push([t, rd(o), rd(Math.max(o, h, c)), rd(Math.min(o, l, c)), rd(c), P.vol ? +(q.volume && q.volume[i]) || 0 : 0]);
    }
    return dedupe(out);
  });
}
const IVMS = { '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '30m': 30 * MIN, '60m': HOUR };
const YKEEP = { '1m': 29.5 * DAY, '5m': 59 * DAY, '15m': 59 * DAY, '30m': 59 * DAY, '60m': 729 * DAY };   // how far back Yahoo keeps each
// candles into buckets: first open, highest high, lowest low, last close
const dayKey = t => { let d = Math.floor(t / DAY) * DAY; const wd = new Date(d).getUTCDay(); if (wd === 0) d += DAY; else if (wd === 6) d -= DAY; return d; };   // weekend hours join Monday / Friday
const weekKey = t => Math.floor((t - WEEK_OFF) / WEEK) * WEEK + WEEK_OFF;
const monthKey = t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
// a window of raw candles. Live windows are two calls: the history (cached for hours, on whole days so viewers share it)
// and the last two days (cached for seconds), so a live 1D chart doesn't fetch two years of 1h every 20 s
async function rawRange(P, yiv, from, to, live, ttl, keep) {
  const now = Date.now(), ms = IVMS[yiv] || DAY;
  if (!live) return chart(P, yiv, Math.floor(from / ms) * ms, Math.ceil(to / ms) * ms, 6 * HOUR);
  const cut = Math.floor((now - 2 * DAY) / DAY) * DAY, end = Math.ceil(now / ttl) * ttl;
  if (from >= cut) return chart(P, yiv, Math.floor(from / Math.max(ms, MIN)) * Math.max(ms, MIN), end, ttl);
  const hFrom = Math.max(Math.floor(from / DAY) * DAY, Math.ceil((now - keep) / HOUR) * HOUR);
  const [a, b] = await Promise.all([chart(P, yiv, hFrom, cut, 6 * HOUR), chart(P, yiv, cut, end, ttl)]);
  return dedupe(a.concat(b));
}
// candles into buckets (volume added up)
function merge(rows, key) {
  const out = [];
  for (const r of rows.sort((a, b) => a[0] - b[0])) {
    const t = key(r[0]), l = out[out.length - 1];
    if (l && l[0] === t) { l[2] = Math.max(l[2], r[2]); l[3] = Math.min(l[3], r[3]); l[4] = r[4]; l[5] += r[5] || 0; } else out.push([t, r[1], r[2], r[3], r[4], r[5] || 0]);
  }
  return out;
}
// the same candle twice (two windows meeting, Yahoo's forming candle): one candle, the larger volume (not added twice)
function dedupe(rows) {
  const out = [];
  for (const r of rows.sort((a, b) => a[0] - b[0])) {
    const l = out[out.length - 1];
    if (l && l[0] === r[0]) { l[2] = Math.max(l[2], r[2]); l[3] = Math.min(l[3], r[3]); l[4] = r[4]; l[5] = Math.max(l[5], r[5] || 0); } else out.push([r[0], r[1], r[2], r[3], r[4], r[5] || 0]);
  }
  return out;
}

// ---------------------------------------------------------------- spot gold (XAU/USD)
// Prices: Dukascopy's chart feed (the one its own web charts use), the MIDDLE of its bid and ask candles — TradingView's
// "Gold Spot / U.S. Dollar" (Pyth) matched to cents on a checked candle (9 Dec 04:30 30m: O/C +0.001/+0.006; bid alone sat
// $0.25 under, ask $0.25 over). Finished candles of every
// size back to ~2003, a finished minute within ~10 s, nothing at the weekend or in the daily 22:00–23:00 UTC break (21:00
// in summer) — the same shape as a broker's chart. It sends no forming candle, so the newest candle is built here from the
// finished minutes in it plus, for the minute in progress, Swissquote's public live quote (mid of bid / ask; within ~$0.30
// of Dukascopy's in a check on 11 Dec 2026), sampled when viewers ask. Days on 00:00 UTC like the rest of the desk (brokers'
// daily candles end 17:00 New York). Volume comes from the GC future in klines below, for the windows Yahoo keeps.
function makeQueue(max) {
  let run = 0; const wait = [];
  return fn => new Promise((ok, no) => {
    const go = () => { run++; fn().then(ok, no).finally(() => { run--; const n = wait.shift(); if (n) n(); }); };
    if (run < max) go(); else wait.push(go);
  });
}
const gQueue = makeQueue(3);
function getText(url, headers) {
  return gQueue(() => new Promise((ok, no) => {
    const req = https.get(url, { headers: Object.assign({ 'User-Agent': UA, Accept: '*/*' }, headers), timeout: 15000 }, res => {
      let body = '', size = 0;
      res.setEncoding('utf8');
      res.on('data', d => { size += d.length; if (size > 12e6) { req.destroy(new Error('Gold feed answer too big')); return; } body += d; });
      res.on('end', () => (res.statusCode === 200 ? ok(body) : no(new Error('The gold feed answered HTTP ' + res.statusCode))));
    });
    req.on('timeout', () => req.destroy(new Error('The gold feed did not answer in time')));
    req.on('error', no);
  }));
}
const HMERGE = new Set(['2H', '6H', '8H']);   // spot gold: chart candles merged from Dukascopy's 1h
const DIV = { '1m': '1MIN', '5m': '5MIN', '15m': '15MIN', '30m': '30MIN', '1H': '1HOUR', '2H': '1HOUR', '4H': '4HOUR', '6H': '1HOUR', '8H': '1HOUR', '1D': '1DAY', '1W': '1DAY', '1M': '1DAY' };
const DUKA = 'https://freeserv.dukascopy.com/2.0/?path=chart/', DREF = { Referer: DUKA + 'index' };
// one call: up to `limit` (≤ 5,000) finished candles from ts forward (N, open time ≥ ts) or back (P, ≤ ts), oldest first
function dukaSide(P, iv, ts, dir, limit, side) {
  return getText(`${DUKA}json3&splits=true&stocks=true&time_direction=${dir}&jsonp=_cb&offer_side=${side}&instrument=${encodeURIComponent(P.duka)}&interval=${iv}&timestamp=${Math.round(ts)}&limit=${limit}`, DREF).then(txt => {
    const m = /_cb\((\[[\s\S]*\])\)/.exec(txt);
    if (!m) throw new Error('The gold feed answered oddly');
    return new Map(JSON.parse(m[1]).map(x => [+x[0], x.map(Number)]));
  });
}
function duka(P, iv, ts, dir, limit, ttl) {
  return remember(`d|${P.duka}|${iv}|${dir}|${ts}|${limit}`, ttl, async () => {
    const [B, A] = await Promise.all([dukaSide(P, iv, ts, dir, limit, 'B'), dukaSide(P, iv, ts, dir, limit, 'A')]);
    const f = 10 ** P.d, rd = v => Math.round(v * f) / f, out = [];
    for (const [t, b] of B) {
      const a = A.get(t); if (!a) continue;   // a candle only one side has (rare, at the edges): left out
      const [o, h, l, c] = [1, 2, 3, 4].map(i => (b[i] + a[i]) / 2);
      if (!(t > 0 && o > 0 && h > 0 && l > 0 && c > 0)) continue;
      out.push([t, rd(o), rd(Math.max(o, h, c)), rd(Math.min(o, l, c)), rd(c), 0]);
    }
    return dedupe(out);
  });
}
// up to `need` finished candles from ts (forward or back), in calls of ≤ 5,000
async function dukaPage(P, iv, ts, dir, need, ttl) {
  let rows = [], cur = ts;
  while (rows.length < need) {
    const n = Math.min(5000, need - rows.length), got = await duka(P, iv, cur, dir, n, ttl);
    if (!got.length) break;
    rows = dir === 'N' ? rows.concat(got) : got.concat(rows);
    if (got.length < n) break;
    cur = dir === 'N' ? got[got.length - 1][0] + 1 : got[0][0] - 1;
  }
  return dedupe(rows);
}
// Swissquote's live quote (mid of bid / ask), shared for 1.5 s
function sqQuote(P) {
  return remember('sq|' + P.s, 1500, async () => {
    const j = JSON.parse(await getText(`https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${P.sq}`, { Accept: 'application/json' }));
    const x = (Array.isArray(j) && (j.find(z => z.topo && z.topo.platform === 'SwissquoteLtd') || j[0])) || null;
    const pr = x && x.spreadProfilePrices && (x.spreadProfilePrices.find(z => z.spreadProfile === 'prime') || x.spreadProfilePrices[0]);
    if (!pr || !(pr.bid > 0) || !(pr.ask >= pr.bid)) throw new Error('no quote');
    return { bid: (+pr.bid + +pr.ask) / 2, ts: +x.ts || 0 };   // bid = the mid here
  });
}
// the minute in progress from Swissquote samples, while the market trades. `mins` = the newest finished minutes. Shown
// only once the minute before it is out (Dukascopy's lag ~10 s), so no finished minute is ever skipped on the chart.
const SQM = new Map();
async function sqMinute(P, mins) {
  const now = Date.now(), t = Math.floor(now / MIN) * MIN, last = mins[mins.length - 1];
  if (!last || last[0] >= t || last[0] < t - 3 * MIN) return null;   // the market is shut or in its daily break
  let q = null; try { q = await sqQuote(P); } catch (e) { return null; }
  if (!(now - q.ts < 60e3)) return null;
  let m = SQM.get(P.s);
  if (!m || m.t !== t) { const o = last[0] === t - MIN ? last[4] : q.bid; m = { t, o, h: o, l: o, c: o }; SQM.set(P.s, m); }
  m.c = q.bid; m.h = Math.max(m.h, q.bid); m.l = Math.min(m.l, q.bid);
  if (last[0] !== t - MIN) return null;
  const f = 10 ** P.d, rd = v => Math.round(v * f) / f;
  return [t, rd(m.o), rd(m.h), rd(m.l), rd(m.c), 0];
}
// spot gold candles for the desk's window (oldest first; volume 0, added in klines). Live windows end with the forming
// candle built from the finished minutes in it (+ the Swissquote minute).
async function goldRows(P, tf, o) {
  const { fwd, start, to, limit, now } = o, I = IV[tf], day = tf === '1D' || tf === '1W' || tf === '1M', iv = DIV[tf];
  const per = tf === '1W' ? 6 : tf === '1M' ? 23 : tf === '1D' ? 1.2 : HMERGE.has(tf) ? IV[tf].ms / HOUR : 1;   // source candles per chart candle (days incl. Sunday's hour; 2H / 6H / 8H = 1h candles)
  const need = Math.min(30000, Math.ceil(limit * per) + 2), H6 = 6 * HOUR, tsLive = Math.ceil(now / 5000) * 5000;
  const live = !fwd && now - to < 2 * HOUR;
  let rows;
  if (fwd) {   // a forward window that may reach today gets the short cache
    const reach = start + limit * I.ms * 1.6 + 3 * DAY >= now - 2 * HOUR;
    rows = await dukaPage(P, iv, start, 'N', need, reach ? 5000 : H6);
  } else rows = await dukaPage(P, iv, live ? tsLive : to, 'P', need, live ? 5000 : H6);
  rows = rows.slice();
  if (live) {
    const key = day ? dayKey : (t => Math.floor(t / I.ms) * I.ms), k0 = key(now);
    const from = day ? k0 - 3 * HOUR : k0;   // a Monday's day starts with Sunday evening's hour
    const want = Math.ceil((now - from) / MIN) + 3, n = [20, 70, 250, 1700].find(x => x >= want) || 1700;
    const mins = await duka(P, '1MIN', tsLive, 'P', n, 5000);
    const sq = await sqMinute(P, mins);
    const cur = mins.concat(sq ? [sq] : []).filter(r => key(r[0]) === k0);
    if (tf === '1m') rows = dedupe(rows.concat(cur));
    else if (day) rows = rows.concat(cur);   // merged into days below
    else if (cur.length) rows = dedupe(rows.filter(r => r[0] < k0).concat(merge(cur, key)));
  }
  if (day) { rows = merge(rows, dayKey); if (tf === '1W') rows = merge(rows, weekKey); if (tf === '1M') rows = merge(rows, monthKey); }
  if (HMERGE.has(tf)) rows = merge(rows, t => Math.floor(t / I.ms) * I.ms);
  return rows;
}
async function goldTicker(P) {
  const now = Date.now();
  const [mins, days] = await Promise.all([duka(P, '1MIN', Math.ceil(now / 5000) * 5000, 'P', 3, 5000), duka(P, '1DAY', Math.ceil(now / HOUR) * HOUR, 'P', 6, 10 * MIN)]);
  if (!mins.length) throw new Error('no gold price');
  const sq = await sqMinute(P, mins), px = sq ? sq[4] : mins[mins.length - 1][4];
  const d = merge(days.slice(), dayKey).filter(r => r[0] < dayKey(now)), prev = d.length ? d[d.length - 1][4] : null;
  return { px, chg: prev > 0 ? (px / prev - 1) * 100 : null, vol: 0 };
}

// stock hours on the desk's UTC grid. Yahoo's hour bars start at :30 (09:30 New York), half way through a UTC hour, so
// the last 60 days are built from its 30m bars into whole UTC hours (14:00 = 14:30–15:00, 15:00 = 15:00–16:00 … in winter),
// the same hours as a 1m–30m chart. Older days only have the hour bars: each is drawn at the UTC hour it starts in
// (14:00 holds 14:30–15:30), the same seven candles a day, so the chart joins up. 2H / 4H: those hours in 2- / 4-hour UTC buckets.
async function stockHours(P, tf, from, to, live, ttl, now) {
  const cut = Math.ceil((now - YKEEP['30m']) / DAY) * DAY;
  const [old, recent] = await Promise.all([
    from < cut ? chart(P, '60m', from, Math.min(cut, to), 6 * HOUR) : [],
    to > cut ? rawRange(P, '30m', Math.max(from, cut), to, live, ttl, YKEEP['30m']) : [],
  ]);
  let rows = dedupe(old.filter(r => r[0] < cut).concat(merge(recent.slice(), t => Math.floor(t / HOUR) * HOUR)));
  if (tf !== '1H') rows = merge(rows, t => Math.floor(t / IV[tf].ms) * IV[tf].ms);
  return rows;
}

// the desk's klines call: up to `limit` candles, either from `start` forward or ending at `end` (default: now)
async function klines(sym, tf, o = {}) {
  const P = PAIRS.get(sym), I = IV[tf];
  if (!P) throw Object.assign(new Error('Unknown FX pair'), { status: 400 });
  if (!I) throw Object.assign(new Error('Unknown timeframe'), { status: 400 });
  const now = Date.now(), limit = Math.max(1, Math.min(1000, o.limit | 0 || 1000));
  const fwd = o.start != null;
  let to = fwd ? (o.end != null ? o.end : o.start + limit * I.ms) : (o.end != null ? o.end : now);
  to = Math.min(to, now);
  // spot gold: the prices come from Dukascopy over any span; the GC future's volume (Yahoo) only where Yahoo keeps it
  let gold = null;
  if (P.duka) {
    gold = await goldRows(P, tf, { fwd, start: o.start, to: fwd && o.end == null ? now : to, limit, now });
    if (fwd) gold = gold.filter(r => r[0] >= o.start && (o.end == null || r[0] <= o.end)).slice(0, limit);
    else gold = gold.filter(r => r[0] <= to).slice(-limit);
    if (!gold.length) return [];
    to = Math.min(now, gold[gold.length - 1][0] + I.ms);
  }
  // the markets are shut ~2 days a week: ask for 1.45× the time plus a weekend so `limit` candles come back. Stocks trade
  // 6.5 hours a weekday (~1 day in 5): 5.6× for 1m–1H, 4.5× for 2H (4 two-hour candles a day), 3.6× for 4H (2–3 four-hour
  // candles a day), 3× for 6H and 2.4× for 8H (2 a day), plus holidays
  const more = P.stock ? (I.ms >= DAY ? 1.5 : I.ms >= 8 * HOUR ? 2.4 : I.ms >= 6 * HOUR ? 3 : I.ms >= 4 * HOUR ? 3.6 : I.ms >= 2 * HOUR ? 4.5 : 5.6) : 1.45;
  let from = gold ? gold[0][0] : fwd ? o.start : to - limit * I.ms * more - (P.stock ? 5 : 3) * DAY;
  // stock windows are asked on whole days (chart): 1m over 5 days stays inside Yahoo's 8 days a call
  from = Math.max(from, now - I.keep, to - (P.stock && tf === '1m' ? 5 * DAY : I.span));
  if (gold && !(from < to)) return gold.map(r => r.slice());
  if (!(from < to)) return [];
  const live = now - to < 2 * HOUR;
  const ttl = live ? (I.ms <= MIN ? 6e3 : I.ms <= 15 * MIN ? 10e3 : 20e3) : 6 * HOUR;
  // round the window so viewers share cache entries: live ones to the TTL, older ones to the candle
  const q = live ? Math.max(I.ms, MIN) : I.ms;
  const qFrom = Math.floor(from / q) * q, qTo = live ? Math.ceil(now / ttl) * ttl : Math.ceil(to / q) * q;
  const build = async P => {
    let rows;
    if (P.stock && (tf === '1D' || tf === '1W' || tf === '1M')) {
      rows = await rawRange(P, '1d', from, to, live, ttl, Infinity);   // the exchange's own daily candles, back to the listing
      if (tf === '1W') rows = merge(rows, weekKey);
      if (tf === '1M') rows = merge(rows, monthKey);
    } else if (P.stock && ['1H', '2H', '4H', '6H', '8H'].includes(tf)) rows = await stockHours(P, tf, qFrom, live ? now : qTo, live, ttl, now);
    else if (tf === '1D' || tf === '1W' || tf === '1M') {
      const hKeep = IV['1H'].keep, hFrom = Math.max(from, now - hKeep + DAY);
      rows = hFrom < to ? merge(await rawRange(P, '60m', hFrom, to, live, ttl, hKeep), dayKey) : [];
      if (from < hFrom) {   // older than Yahoo's 1h history: its daily bars, each close = the next day's open
        const old = await chart(P, '1d', Math.floor(from / DAY) * DAY, Math.ceil(Math.min(to, hFrom) / DAY) * DAY, 6 * HOUR);
        const first = rows.length ? rows[0][0] : Infinity;
        const fixed = old.map((r, i) => { const n = old[i + 1]; const c = n && !P.idx ? n[1] : r[4]; return [r[0], r[1], Math.max(r[2], c), Math.min(r[3], c), c, r[5]]; });
        rows = fixed.filter(r => r[0] < first).concat(rows);
      }
      if (tf === '1W') rows = merge(rows, weekKey);
      if (tf === '1M') rows = merge(rows, monthKey);
    } else {
      rows = await rawRange(P, I.y, qFrom, live ? now : qTo, live, ttl, I.keep);
      if (['2H', '4H', '6H', '8H'].includes(tf)) rows = merge(rows, t => Math.floor(t / I.ms) * I.ms);
      if (tf === '30m') rows = merge(rows, t => Math.floor(t / (30 * MIN)) * 30 * MIN);
    }
    return rows;
  };
  // the pair's candles; the main USD pairs take their CME future's volume, candle by candle (a failed futures call:
  // volume 0, the chart still loads — the desk fills the last half hour again on its live checks)
  const [spot, fut] = await Promise.all([gold || build(P), P.F ? build(P.F).catch(() => null) : null]);
  let rows = spot.map(r => r.slice());   // the cache's rows stay as they are
  if (fut) { const v = new Map(fut.map(r => [r[0], r[5]])); for (const r of rows) r[5] = v.get(r[0]) || 0; }
  rows = rows.filter(r => r[0] >= (fwd ? o.start : -Infinity) && r[0] <= to);
  rows = fwd ? rows.slice(0, limit) : rows.slice(-limit);
  return rows.map(r => [r[0], r[1], r[2], r[3], r[4], r[5] || 0]);   // volume: the CME future's (contracts), 0 without one
}

// last price + change on the day for every pair (Yahoo's spark call, 20 symbols a request; spot gold from its own feed)
async function tickers() {
  return remember('tickers', 30e3, async () => {
    const all = [...PAIRS.values()].filter(P => P.y), out = {};
    const gold = await Promise.all([...PAIRS.values()].filter(P => P.duka).map(P => goldTicker(P).then(t => [P.s, t], () => null)));
    for (const g of gold) if (g) out[g[0]] = g[1];
    for (let i = 0; i < all.length; i += 20) {
      const part = all.slice(i, i + 20);
      const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/spark?symbols=${part.map(p => encodeURIComponent(p.y)).join(',')}&range=1d&interval=15m`);
      for (const P of part) {
        const v = j[P.y]; if (!v || !v.close) continue;
        const c = v.close.filter(x => x != null); if (!c.length) continue;
        const px = c[c.length - 1], prev = +v.chartPreviousClose, f = 10 ** P.d;
        out[P.s] = { px: Math.round(px * f) / f, chg: prev > 0 ? (px / prev - 1) * 100 : null, vol: 0 };
      }
    }
    return out;
  });
}

const pairs = () => [...PAIRS.values()].map(P => ({ s: P.s, k: P.k || (1 / 10 ** P.d).toFixed(P.d), name: P.name, fut: P.fut, cat: P.cat, idx: !!P.idx }));

// GET /api/site/fx/pairs · /api/site/fx/tickers · /api/site/fx/klines?s=USDJPY&tf=15m&limit=1000[&start=ms][&end=ms]
async function route(res, url, json) {
  const p = url.pathname.slice('/api/site/fx/'.length), q = url.searchParams;
  try {
    if (p === 'pairs') return json(res, 200, { pairs: pairs() });
    if (p === 'tickers') return json(res, 200, { t: await tickers() });
    if (p === 'klines') {
      const n = k => { const v = q.get(k); if (v == null || v === '') return null; const x = +v; return isFinite(x) ? x : NaN; };
      const start = n('start'), end = n('end'), limit = n('limit');
      if ([start, end, limit].some(v => Number.isNaN(v))) return json(res, 400, { error: 'bad', message: 'Bad number' });
      return json(res, 200, { k: await klines(String(q.get('s') || ''), String(q.get('tf') || ''), { start, end, limit }) });
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    return json(res, e.status || 502, { error: 'fx', message: e.message });
  }
}

module.exports = { route, klines, tickers, pairs, PAIRS, IV };
