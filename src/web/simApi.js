// Read-only data for the dashboard's Trade Simulator tab: exchange candles (public endpoints), recent pump signals
// and our own live trades to replay. It never places, changes or cancels orders.
const db = require('../db/database');
const coinFlow = require('../collectors/coinFlow');
const calActual = require('./calActual');

const STEP = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
const BYBIT_IV = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' };
const MAX_CANDLES = 3000;

// everyday names for the TradFi perps (Binance/Bybit list gold as XAUUSDT, WTI oil as CLUSDT, …).
// Not SPX (SPXUSDT is the SPX6900 crypto coin; the S&P 500 ETF is SPYUSDT) and not GAS (GASUSDT is NEO's Gas token).
// None of these names is a listed crypto ticker on Binance or Bybit (checked 13 Nov 2026).
const ALIAS = { GOLD: 'XAU', XAUUSD: 'XAU', SILVER: 'XAG', XAGUSD: 'XAG', PLATINUM: 'XPT', PALLADIUM: 'XPD',
  OIL: 'CL', WTI: 'CL', USOIL: 'CL', CRUDE: 'CL', BRENT: 'BZ', UKOIL: 'BZ', NASDAQ: 'QQQ', NAS100: 'QQQ', NDX: 'QQQ',
  SP500: 'SPY', SPX500: 'SPY', US500: 'SPY', TESLA: 'TSLA', NVIDIA: 'NVDA', APPLE: 'AAPL' };
function cleanSymbol(s) {
  s = String(s || '').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 30);   // letters in any script: Binance lists e.g. 龙虾USDT
  if (!s) return null;
  s = ALIAS[s] || ALIAS[s.replace(/USDT$/, '')] || s;
  return s.endsWith('USDT') ? s : s + 'USDT';
}

async function getJson(u) {
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j && (j.msg || j.retMsg)) || `HTTP ${r.status}`);
  return j;
}

async function binanceKlines(sym, iv, start, end) {
  const out = [];
  for (let t = start; t < end && out.length < MAX_CANDLES;) {
    // ask only for the candles needed: Binance charts weight by limit (≤99 → 1, ≤499 → 2, ≤1000 → 5, more → 10), and the
    // bot shares this IP's budget — a 4 s chart update or an alert check then costs 1, not 10
    const lim = Math.max(1, Math.min(1500, Math.floor((end - t) / STEP[iv]) + 1));
    const j = await getJson(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(sym)}&interval=${iv}&startTime=${t}&endTime=${end}&limit=${lim}`);
    if (!Array.isArray(j) || !j.length) break;
    for (const k of j) out.push([k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]);
    if (j.length < lim) break;
    t = j[j.length - 1][0] + STEP[iv];
  }
  return out;
}

async function bybitKlines(sym, iv, start, end) {
  const out = [];
  for (let t = start; t < end && out.length < MAX_CANDLES;) {
    const e = Math.min(end, t + 999 * STEP[iv]);
    const j = await getJson(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(sym)}&interval=${BYBIT_IV[iv]}&start=${t}&end=${e}&limit=1000`);
    if (j.retCode) throw new Error(j.retMsg || `Bybit error ${j.retCode}`);
    const list = (j.result?.list || []).map(k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]).reverse();
    for (const k of list) if (!out.length || k[0] > out[out.length - 1][0]) out.push(k);
    t = list.length ? list[list.length - 1][0] + STEP[iv] : e + STEP[iv];
  }
  return out;
}

// ---------- forex pairs (practice only) ----------
// Binance/Bybit list no GBPJPY, and Bybit's EURUSD/GBPUSD/USDJPY perps traded in ~6% of minutes (13 Nov 2026), so
// currency pairs come from Yahoo Finance's public chart feed instead: about 1–2 min behind, no volume, and nothing can be
// traded on it. Yahoo keeps 1m candles for 30 days (≤ 8 days a request), 5m/15m for 60 days, hourly for 2 years.
const FX_CCY = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'SEK', 'NOK', 'DKK', 'SGD', 'HKD', 'MXN', 'ZAR', 'TRY', 'PLN', 'CNH', 'HUF', 'CZK']);
function fxPair(s) {   // 'GBPJPY', 'gbp/jpy', 'GBPJPY=X' → 'GBPJPY'; anything else → null (no crypto perp base looks like this but Bybit's dead FX perps)
  s = String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (s.length === 7 && s.endsWith('X')) s = s.slice(0, 6);
  if (s.length === 10 && s.endsWith('USDT')) s = s.slice(0, 6);
  return s.length === 6 && s.slice(0, 3) !== s.slice(3) && FX_CCY.has(s.slice(0, 3)) && FX_CCY.has(s.slice(3)) ? s : null;
}
const FX_IV = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '60m', '4h': '60m', '1d': '1d' };
const FX_KEEP_DAYS = { '1m': 30, '5m': 60, '15m': 60, '1h': 729, '4h': 729, '1d': 3650 };
const fxCache = new Map();   // pair|interval → { at, from, candles }: a live chart asks every 4 s, Yahoo's candle moves once a minute

async function yahooChart(pair, yiv, start, end) {
  const q = `interval=${yiv}&period1=${Math.floor(start / 1000)}&period2=${Math.ceil(end / 1000)}&includePrePost=false`;
  let lastErr;
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${pair}%3DX?${q}`,
        { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10000) });
      const j = await r.json().catch(() => null);
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (res) return res;
      const why = (j && j.chart && j.chart.error && j.chart.error.description) || '';
      if (/data doesn.t exist/i.test(why)) return null;   // a window with no trading (weekend): Yahoo says so instead of sending nothing
      lastErr = new Error(why || `Yahoo HTTP ${r.status}`);
      if (r.status === 404 || r.status === 422) break;   // unknown pair / outside Yahoo's range: the other host says the same
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function fxKlines(pair, iv, start, end) {
  const now = Date.now(), live = now - end < 120e3, key = `${pair}|${iv}`;
  const hit = fxCache.get(key);
  if (live && hit && now - hit.at < 10e3 && start >= hit.from) return hit.candles.filter(k => k[0] >= start && k[0] <= end);
  const keepFrom = now - FX_KEEP_DAYS[iv] * 86400e3 + 3600e3;
  if (end < keepFrom) throw new Error(`Yahoo keeps ${iv} forex candles for the last ${FX_KEEP_DAYS[iv]} days only — pick a later time`);
  const from = Math.max(start, keepFrom);
  const res = await yahooChart(pair, FX_IV[iv], from, end);
  const ts = (res && res.timestamp) || [], q = (res && res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
  const step = iv === '4h' ? STEP['1h'] : STEP[iv], out = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open && q.open[i], h = q.high && q.high[i], l = q.low && q.low[i], c = q.close && q.close[i];
    if (o == null || h == null || l == null || c == null) continue;
    // Yahoo's newest entry is the latest quote (e.g. 22:29:33): file it under its minute. Daily candles start at London
    // midnight, 23:00 UTC in summer: +2 h files them under their UTC day.
    const t = Math.floor((ts[i] * 1000 + (iv === '1d' ? 7200e3 : 0)) / step) * step;
    const last = out[out.length - 1];
    if (last && last[0] === t) { last[2] = Math.max(last[2], h); last[3] = Math.min(last[3], l); last[4] = c; }
    else if (!last || t > last[0]) out.push([t, o, h, l, c, 0]);
  }
  let candles = out;
  if (iv === '4h') {   // 4H candles from the hours: 00/04/08… UTC
    candles = [];
    for (const k of out) {
      const t = Math.floor(k[0] / STEP['4h']) * STEP['4h'], b = candles[candles.length - 1];
      if (b && b[0] === t) { b[2] = Math.max(b[2], k[2]); b[3] = Math.min(b[3], k[3]); b[4] = k[4]; } else candles.push([t, k[1], k[2], k[3], k[4], 0]);
    }
  }
  candles = candles.filter(k => k[0] >= start && k[0] <= end);
  if (live) fxCache.set(key, { at: now, from: start, candles });
  return candles;
}

// ---------- news calendar ----------
// This week's economic calendar from Forex Factory's free weekly feed (no key, no "actual" numbers; next week's appears
// on Sunday), read at most once an hour, plus the Fed's FOMC meeting dates from federalreserve.gov (twice a day), so
// the next rate decision shows even when it is weeks away. Both public pages, read only.
const FF_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const FED_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
// decision days if the Fed page can't be read (from that page, 14 Nov 2026; each date is tentative until the meeting before)
const FOMC_FALLBACK = ['2026-12-09*', '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-11-17'];
const NEWS = { ff: [], ffAt: 0, ffErr: null, fed: null, fedAt: 0, fedErr: null, busy: null };
const MONTH = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function nyToUtc(y, m, d, h, min) {   // a New York wall-clock time → UTC ms (EST or EDT, whichever applies that day)
  const guess = Date.UTC(y, m, d, h + 5, min);
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(guess));
  const nyH = +p.find(x => x.type === 'hour').value, nyM = +p.find(x => x.type === 'minute').value;
  return guess + ((h - nyH) * 60 + (min - nyM)) * 60e3;
}
const fomcEvent = (y, m, d, proj, note) => ({
  t: nyToUtc(y, m, d, 14, 0), cur: 'USD', title: 'FOMC rate decision', impact: 'High', src: 'fed',
  note: 'Fed interest-rate decision; the chair\'s press conference follows 30 min later' + (proj ? ', with new projections' : '') + (note ? ` (${note})` : ''),
});
function parseFed(html, fromYear) {
  const out = [], parts = html.split(/(\d{4}) FOMC Meetings/);
  for (let i = 1; i < parts.length; i += 2) {
    const y = +parts[i]; if (y < fromYear) continue;
    const re = /fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)<([\s\S]*?)(?=fomc-meeting__month|$)/g;
    let m;
    while ((m = re.exec(parts[i + 1]))) {
      const mon = MONTH[m[1].trim().split('/').pop().trim().slice(0, 3).toLowerCase()], days = m[2].match(/\d+/g);
      if (mon == null || !days || /unscheduled|notation/i.test(m[2])) continue;
      const d = +days[days.length - 1], note = /Strategy Meeting/i.test(m[3]) ? 'strategy meeting' : '';
      out.push(fomcEvent(y, mon, d, m[2].includes('*'), note));
    }
  }
  return out;
}
async function refreshNews() {
  const now = Date.now(), jobs = [];
  if (now - NEWS.ffAt > (NEWS.ffErr ? 10 : 60) * 60e3) jobs.push((async () => {
    try {
      const r = await fetch(FF_URL, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 (cryptosignal dashboard)' } });
      if (!r.ok) throw new Error(`Forex Factory feed: HTTP ${r.status}`);
      const a = await r.json();
      if (!Array.isArray(a)) throw new Error('Forex Factory feed: not a list');
      NEWS.ff = a.map(e => ({ t: Date.parse(e.date), cur: String(e.country || ''), title: String(e.title || ''), impact: String(e.impact || ''),
        forecast: String(e.forecast || ''), previous: String(e.previous || ''), src: 'ff' })).filter(e => isFinite(e.t));
      NEWS.ffErr = null;
    } catch (e) { NEWS.ffErr = e.message; }
    NEWS.ffAt = Date.now();
  })());
  if (now - NEWS.fedAt > (NEWS.fedErr ? 60 : 12 * 60) * 60e3) jobs.push((async () => {
    try {
      const r = await fetch(FED_URL, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0 (cryptosignal dashboard)' } });
      if (!r.ok) throw new Error(`Fed calendar: HTTP ${r.status}`);
      const list = parseFed(await r.text(), new Date().getUTCFullYear() - 1);
      if (list.length < 4) throw new Error('Fed calendar: page layout changed');
      NEWS.fed = list; NEWS.fedErr = null;
    } catch (e) { NEWS.fedErr = e.message; }
    NEWS.fedAt = Date.now();
  })());
  await Promise.all(jobs);
}
async function newsEvents() {
  if (!NEWS.busy) NEWS.busy = refreshNews().finally(() => { NEWS.busy = null; });
  await NEWS.busy;
  const fed = NEWS.fed || FOMC_FALLBACK.map(s => { const [y, m, d] = s.match(/\d+/g).map(Number); return fomcEvent(y, m - 1, d, s.endsWith('*')); });
  const ff = NEWS.ff;
  // the weekly feed lists the same decision ("Federal Funds Rate", "FOMC Statement") with a forecast: keep that one
  const fedOnly = fed.filter(f => !ff.some(e => e.cur === 'USD' && Math.abs(e.t - f.t) < 3 * 3600e3 && /Federal Funds Rate|FOMC Statement/i.test(e.title)));
  const events = ff.concat(fedOnly).sort((a, b) => a.t - b.t);
  // released figures ("actual"), which the Forex Factory feed doesn't carry: Nasdaq's public calendar, matched per event
  let actualErr = null;
  try { actualErr = await calActual.addActuals(ff); } catch (e) { actualErr = 'actual figures: ' + e.message; }
  const wk = ff.length ? [Math.min(...ff.map(e => e.t)), Math.max(...ff.map(e => e.t))] : null;
  return { events, week: wk, errors: [NEWS.ffErr, NEWS.fedErr && NEWS.fed ? null : NEWS.fedErr].filter(Boolean), fedFallback: !NEWS.fed, actualErr,
    sources: { calendar: 'Forex Factory weekly feed', fomc: NEWS.fed ? 'federalreserve.gov' : 'built-in list (federalreserve.gov unreachable)', actual: 'Nasdaq economic calendar' } };
}

const iso = d => (d ? new Date(d).getTime() : null);

// The 50 biggest USDT perps by 24h volume, for the simulator's setup scan and alerts ("top coins" choice). Bybit's one
// public ticker call (Binance's all-symbol ticker costs 40 of the bot's shared request budget, so it is only the
// fallback); cached 30 min. Stablecoin perps are left out.
const TOP = { at: 0, list: null, p: null };
const STABLE = /^(USDC|FDUSD|TUSD|USDE|BUSD|DAI|USD1|USDD|PYUSD|RLUSD|XUSD|USDP|EUR|EURI)$/;
async function topCoins() {
  if (TOP.list && Date.now() - TOP.at < 30 * 60e3) return TOP.list;
  if (!TOP.p) TOP.p = (async () => {
    let rows;
    try {
      const j = await getJson('https://api.bybit.com/v5/market/tickers?category=linear');
      if (j.retCode) throw new Error(j.retMsg || `Bybit error ${j.retCode}`);
      rows = (j.result?.list || []).filter(t => /USDT$/.test(t.symbol)).map(t => ({ symbol: t.symbol.replace(/USDT$/, ''), vol: +t.turnover24h, chg: +t.price24hPcnt * 100 }));
    } catch (e) {
      const j = await getJson('https://fapi.binance.com/fapi/v1/ticker/24hr');
      rows = (Array.isArray(j) ? j : []).filter(t => /USDT$/.test(t.symbol)).map(t => ({ symbol: t.symbol.replace(/USDT$/, ''), vol: +t.quoteVolume, chg: +t.priceChangePercent }));
    }
    const list = rows.filter(r => r.vol > 0 && !STABLE.test(r.symbol)).sort((a, b) => b.vol - a.vol).slice(0, 50)
      .map((r, i) => ({ symbol: r.symbol, rank: i + 1, volUsd: Math.round(r.vol), chgPct: +r.chg.toFixed(2) }));
    if (list.length) { TOP.list = list; TOP.at = Date.now(); }
    return list;
  })().finally(() => { TOP.p = null; });
  return TOP.p;
}

// A coin's maintenance-margin tiers for the simulator's practice liquidation price: Bybit's public risk-limit list
// (Binance's leverage brackets need an API key). Cached 6 h per coin.
const MMR = new Map();
async function mmrTiers(sym) {
  const c = MMR.get(sym);
  if (c && Date.now() - c.at < 6 * 3600e3) return c.tiers;
  const j = await getJson(`https://api.bybit.com/v5/market/risk-limit?category=linear&symbol=${encodeURIComponent(sym)}`);
  if (j.retCode) throw new Error(j.retMsg || `Bybit error ${j.retCode}`);
  const tiers = (j.result?.list || []).map(t => ({ cap: +t.riskLimitValue, mmr: +t.maintenanceMargin * 100, maxLev: +t.maxLeverage }))
    .filter(t => t.cap > 0 && t.mmr >= 0 && t.maxLev > 0).sort((a, b) => a.cap - b.cap).slice(0, 12);
  if (!tiers.length) throw new Error('no risk tiers');
  if (MMR.size > 500) MMR.clear();
  MMR.set(sym, { at: Date.now(), tiers });
  return tiers;
}

// ---------- what the bot did with a pump signal (the desk's Watchlist → Bot coins and the chart's Signal tag) ----------
// The auto-trader's skip reasons in a word or two (the full sentence goes in `note`)
const SKIP_WORDS = [
  [/^BTC pause/, 'BTC pause'], [/BTC 7-day change could not/, 'BTC unknown'], [/^Spot-led/, 'spot-led'], [/Spot share could not/, 'spot unknown'],
  [/no-spot coins are set to skip|Spot market could not/, 'no spot'], [/^Crowd skip/, 'crowd skip'], [/^Squeeze skip/, 'squeeze skip'],
  [/^WEAK \+ funding/, 'WEAK + funding'], [/^Day off/, 'day off'], [/^Max open/, 'max open'], [/Daily loss stop/, 'daily loss stop'],
  [/^Already have an open/, 'already open'], [/already auto-traded/, 'already traded'], [/perpetual\.$/, 'no perp'], [/not a coin/, 'not a coin'],
  [/no API keys/, 'no API keys'], [/^No owner/, 'no owner'], [/below the \$1 minimum/, 'margin too small'], [/^switch real trades off$/, 'real switch off'],
  [/^switch real (long|short)s off$/, 'real switch $1s off'], [/^(auto-trade off|disabled)$/, 'auto-trade off'], [/^executor declined$/, 'exchange refused'],
  [/^in progress$/, 'busy'],
];
const SKIP_NOTES = {
  'disabled': 'Auto-trade was OFF (/autopump → ✅ Turn ON).', 'auto-trade off': 'Auto-trade was OFF (/autopump → ✅ Turn ON).',
  'switch real trades off': 'Real switch trades are off in /autopump — the paper lab tracks it.',
  'switch real longs off': 'Real switch longs are off in /autopump — the paper lab tracks it.',
  'switch real shorts off': 'Real switch shorts are off in /autopump — the paper lab tracks it.',
  'executor declined': 'The executor refused it: an existing exchange position, minimum size, liquidity or price drift.',
  'in progress': 'Another try at the same signal was running.',
};
const skipWord = reason => { const t = String(reason || ''); for (const [re, w] of SKIP_WORDS) { const m = t.match(re); if (m) return w.replace('$1', m[1] || ''); } return 'skipped'; };
const money2 = v => (v == null || !isFinite(+v) ? '' : (+v >= 0 ? '+$' : '−$') + Math.abs(+v).toFixed(2));
// → { kind 'short' | 'switch', side, state 'traded' | 'skipped' | 'noenter' | 'waiting' | 'paper', tag, note, trade, paper }
function botDecision(s) {
  const sw = s.sw && typeof s.sw === 'object' ? s.sw : null, kind = sw ? 'switch' : 'short', side = (sw && sw.side) || s.direction || 'short';
  const a = s.auto_state && typeof s.auto_state === 'object' ? s.auto_state : null;
  const trade = s.t_id ? { id: s.t_id, mode: s.t_mode, status: s.t_status, direction: s.t_dir, entry: s.t_entry, exit: s.t_exit,
    pnl: s.t_status === 'closed' ? s.t_pnl : null, reason: s.t_reason, t: iso(s.t_at), t1: iso(s.t_closed) } : null;
  const lab = s.d_status ? { lab: 'day off', status: s.d_status, pnl: s.d_pnl } : s.l_status ? { lab: 'switch', status: s.l_status, pnl: s.l_pnl } : null;
  const paperTail = lab ? (lab.status === 'closed' ? ` Paper result ${money2(lab.pnl)}.` : ' Paper trade still open.') : '';
  const out = (state, tag, note) => ({ kind, side, state, tag, note, trade, paper: lab });
  const ended = { sl: +trade?.pnl > 0 ? 'stop (after a TP)' : 'stop', manual_close: 'closed by hand', tp4: 'TP4' }[trade?.reason] || String(trade?.reason || '').replace(/_/g, ' ');
  if (trade) return out('traded', trade.status === 'open' ? 'open' : money2(trade.pnl) || 'closed',
    `${trade.mode === 'live' ? 'Live' : 'Paper'} ${kind === 'switch' ? 'switch ' : 'auto '}${side} #${trade.id}${trade.status === 'open' ? ' — still open' : ended ? ' — ended: ' + ended : ''}.`);
  // real switch trades of this side switched off in /autopump: a setting, not a rule — the paper lab trades it
  if (a && a.result === 'skipped' && /^switch real/.test(a.reason || '')) return out('paper', skipWord(a.reason), (SKIP_NOTES[a.reason] || String(a.reason)) + paperTail);
  if (a && a.result === 'skipped') return out('skipped', skipWord(a.reason), (SKIP_NOTES[a.reason] || String(a.reason || 'Skipped.')) + paperTail);
  if (a && a.result === 'error') return out('skipped', 'error', `The auto-trade failed: ${a.reason || 'unknown error'}.`);
  if (lab && lab.lab === 'day off') return out('skipped', 'day off', `A 📅 day off (${s.d_day || 'UTC'}) — the paper lab tracks the trade it skipped.` + paperTail);
  if (kind === 'switch') return lab ? out('paper', 'paper only', 'No real switch trade (the reason is saved from 19 Dec 2026 on) — the paper lab took it.' + paperTail)
    : out('skipped', 'not traded', 'No real switch trade (the reason is saved from 19 Dec 2026 on).');
  if (s.sp_status === 'waiting') return out('waiting', 'sweep wait', 'WEAK signal said ✅ ENTER: waiting for price to sweep the top and close back under it.');
  if (s.sp_outcome === 'expired') return out('skipped', 'no sweep', 'WEAK signal: price never swept the top within the wait — no trade.');
  if (s.sp_outcome === 'missed') return out('skipped', 'sweep missed', 'The sweep came while the bot was down — not traded that late.');
  if (s.sp_outcome === 'swept') return out('skipped', 'at the sweep', 'Swept the top, but the short was not placed at the sweep (a rule or the exchange refused it).');
  if (s.w_status === 'watching') return out('waiting', 'watching', 'Waiting for ✅ ENTER (each signal is watched for 2 hours).');
  if (s.w_outcome === 'expired') return out('noenter', 'no ENTER', 'Never said ✅ ENTER within 2 hours — nothing to trade.');
  if (s.w_outcome === 'missed') return out('noenter', 'ENTER missed', 'Price gave back half the pump before ✅ ENTER — too late to short.');
  if (s.w_outcome === 'enter') return out('skipped', 'not traded', 'Said ✅ ENTER but no trade opened (the skip reason is saved from 19 Dec 2026 on).');
  return out('noenter', 'not watched', 'This signal was not watched for ✅ ENTER.');
}

// Pump signals of the last `days` with what the bot did with each: its auto trade (pumpSignalId), the day-off / switch paper
// labs, the ✅ ENTER watch and 🎯 sweep wait, and the auto-trader's own result (auto_state, saved from 19 Dec 2026); plus the
// no-spot pumps the switch left out (pump_unposted). The plan levels (tp1, stop, the 24h top at the signal) feed the desk's
// alert presets. Used by /api/sim/signals and the bot-coin alerts (src/collectors/botCoinAlerts.js).
async function botSignals(days) {
  const r = await db.query(
    `SELECT s.id, s.symbol, s.direction, s.score, s.pump_pct, s.funding_rate, s.price, s.tp1, s.stop_loss, s.created_at,
            s.confluence->>'exchange' AS exchange, s.confluence->'switch' AS sw, s.confluence->>'high24' AS high24,
            s.watch_state->>'status' AS w_status, s.watch_state->>'outcome' AS w_outcome,
            s.sweep_state->>'status' AS sp_status, s.sweep_state->>'outcome' AS sp_outcome, s.auto_state,
            t.id AS t_id, t.mode AS t_mode, t.status AS t_status, t.direction AS t_dir, t.entry_price AS t_entry,
            t.exit_price AS t_exit, t.pnl AS t_pnl, t.close_reason AS t_reason, t.created_at AS t_at, t.closed_at AS t_closed,
            d.status AS d_status, d.pnl_usd AS d_pnl, d.day AS d_day, l.status AS l_status, l.pnl_usd AS l_pnl
       FROM pump_signals s
       LEFT JOIN (SELECT DISTINCT ON (onchain_context->>'pumpSignalId') onchain_context->>'pumpSignalId' AS sid, id, mode, status,
                         direction, entry_price, exit_price, COALESCE(pnl_usd, 0) + COALESCE(realized_pnl, 0) AS pnl, close_reason, created_at, closed_at
                    FROM trades WHERE onchain_context ? 'pumpSignalId' AND created_at > NOW() - INTERVAL '1 day' * ($1 + 1)
                   ORDER BY onchain_context->>'pumpSignalId', (mode = 'live') DESC, id DESC) t ON t.sid = s.id::text
       LEFT JOIN pump_dayoff_paper d ON d.signal_id = s.id
       LEFT JOIN pump_switch_paper l ON l.signal_id = s.id
      WHERE s.created_at > NOW() - INTERVAL '1 day' * $1 ORDER BY s.created_at DESC LIMIT 300`, [days]);
  const u = await db.query(
    `SELECT symbol, exchange, price, pump_pct, run7d, reason, created_at FROM pump_unposted
      WHERE created_at > NOW() - INTERVAL '1 day' * $1 ORDER BY created_at DESC LIMIT 200`, [days]).catch(() => ({ rows: [] }));
  const n = v => (v != null && isFinite(+v) && +v > 0 ? +v : null);
  return {
    signals: r.rows.map(s => ({ id: s.id, symbol: s.symbol, direction: s.direction, score: s.score, pumpPct: s.pump_pct,
      funding: s.funding_rate, price: s.price, tp1: n(s.tp1), stop: n(s.stop_loss), high24: n(s.high24), t: iso(s.created_at), ex: s.exchange || null, ...botDecision(s) })),
    unposted: u.rows.map(x => ({ symbol: x.symbol, ex: x.exchange || null, price: x.price, pumpPct: x.pump_pct, run7d: x.run7d,
      t: iso(x.created_at), kind: 'switch', state: 'unposted', tag: 'not posted',
      note: `No spot market · 7-day run ${x.run7d >= 0 ? '+' : ''}${Math.round(x.run7d)}% is ${x.reason || 'outside the switch zones'} — not posted, not traded` })),
  };
}

// Answers every /api/sim/* request (the caller has already checked the dashboard key).
async function handle(url, res) {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  try {
    if (url.pathname === '/api/sim/klines') {
      const sym = cleanSymbol(url.searchParams.get('symbol'));
      const iv = url.searchParams.get('interval') || '1m';
      if (!sym) return send(400, { error: 'symbol required' });
      if (!STEP[iv]) return send(400, { error: 'interval must be 1m, 5m, 15m, 1h, 4h or 1d' });
      const now = Date.now();
      const end = Math.min(Number(url.searchParams.get('end')) || now, now);
      let start = Number(url.searchParams.get('start')) || end - 300 * STEP[iv];
      if (end - start > MAX_CANDLES * STEP[iv]) start = end - MAX_CANDLES * STEP[iv];
      const want = String(url.searchParams.get('exchange') || 'auto').toLowerCase();
      const fx = fxPair(url.searchParams.get('symbol'));
      if (fx) {   // currency pair → Yahoo (whatever exchange the menu says)
        try {
          let candles = await fxKlines(fx, iv, start, end), closed = false;
          // weekend: a chart load (it sends an end; the 4 s update doesn't) shows the last session, not an empty chart
          if (!candles.length && url.searchParams.has('end') && now - end < 120e3 && end - start >= 6 * 3600e3) {
            const back = await fxKlines(fx, iv, Math.max(end - 4 * 86400e3, start - 4 * 86400e3), start);
            if (back.length) { const L = back[back.length - 1][0]; candles = back.filter(k => k[0] > L - (end - start)); closed = true; }
          }
          return send(200, { exchange: 'fx', symbol: fx, interval: iv, candles, closed, source: 'Yahoo Finance' });
        } catch (e) {
          return send(404, { error: `No ${fx} forex candles from Yahoo: ${e.message}` });
        }
      }
      if (want === 'fx') return send(404, { error: `${sym.replace(/USDT$/, '')} is not a forex pair` });
      // 'bybit-first' is for the simulator's many-coin scan: it keeps the Binance request budget for the live bot
      const order = want === 'bybit' ? ['bybit'] : want === 'binance' ? ['binance'] : want === 'bybit-first' ? ['bybit', 'binance'] : ['binance', 'bybit'];
      const errors = [];
      let emptyAt = null;
      for (const ex of order) {
        try {
          const candles = ex === 'binance' ? await binanceKlines(sym, iv, start, end) : await bybitKlines(sym, iv, start, end);
          if (candles.length) return send(200, { exchange: ex, symbol: sym, interval: iv, candles });
          errors.push(`${ex}: no candles`); if (!emptyAt) emptyAt = ex;
        } catch (e) {
          errors.push(`${ex}: ${e.message}`);
        }
      }
      // a live poll asks from the newest candle on; right at a new minute the exchange can briefly return nothing — that is "no news", not an error
      if (emptyAt && now - start <= 3 * STEP[iv]) return send(200, { exchange: emptyAt, symbol: sym, interval: iv, candles: [] });
      return send(404, { error: `No ${sym} perpetual candles for that time (${errors.join('; ')})` });
    }

    if (url.pathname === '/api/sim/signals') {
      const days = Math.min(60, Math.max(1, parseInt(url.searchParams.get('days'), 10) || 14));
      return send(200, await botSignals(days));
    }

    if (url.pathname === '/api/sim/coins') {   // every coin we have traded live, newest first (for the setup scan)
      const r = await db.query(
        `SELECT symbol, (ARRAY_AGG(exchange ORDER BY created_at DESC))[1] AS exchange, COUNT(*)::int AS n, MAX(created_at) AS last
           FROM trades WHERE mode = 'live' GROUP BY symbol ORDER BY MAX(created_at) DESC LIMIT 400`);
      return send(200, { coins: r.rows.map(c => ({ symbol: c.symbol, exchange: c.exchange, trades: c.n, t: iso(c.last) })) });
    }

    if (url.pathname === '/api/sim/top') return send(200, { coins: await topCoins() });   // biggest USDT perps by 24h volume

    if (url.pathname === '/api/sim/trades') {
      const days = Math.min(60, Math.max(1, parseInt(url.searchParams.get('days'), 10) || 14));
      const r = await db.query(
        `SELECT id, symbol, exchange, direction, entry_price, exit_price, original_stop_loss, pnl_usd + COALESCE(realized_pnl, 0) AS pnl_usd, close_reason, status, created_at, closed_at   -- TP partial closes are in realized_pnl
           FROM trades WHERE mode = 'live' AND created_at > NOW() - INTERVAL '1 day' * $1 ORDER BY id DESC LIMIT 200`, [days]);
      return send(200, {
        trades: r.rows.map(t => ({ id: t.id, symbol: t.symbol, exchange: t.exchange, direction: t.direction, entry: t.entry_price,
          exit: t.exit_price, stop: t.original_stop_loss, pnl: t.pnl_usd, reason: t.close_reason, status: t.status,
          t: iso(t.created_at), t1: iso(t.closed_at) })),
      });
    }

    if (url.pathname === '/api/sim/news') return send(200, await newsEvents());

    // 🐋 who is positioned on the coin right now: funding, whales (Binance top traders by position), retail (all
    // accounts, Binance and Bybit), open interest — the same data as /flow in Telegram (cached 60 s there)
    if (url.pathname === '/api/sim/flow') {
      const sym = cleanSymbol(url.searchParams.get('symbol'));
      if (!sym || fxPair(url.searchParams.get('symbol'))) return send(400, { error: 'a crypto perp symbol is required' });
      const d = await coinFlow.getFlow(sym, { exchange: /bybit/i.test(url.searchParams.get('exchange') || '') ? 'bybit' : 'binance' });
      if (d.error) return send(404, { error: d.error });
      const side = s => (s && s.now ? { now: s.now.long, ratio: s.now.ratio, h1: s.h1 ? s.h1.long : null, h4: s.h4 ? s.h4.long : null } : null);
      const ch = (a, b) => (a > 0 && b > 0 ? (a / b - 1) * 100 : null);
      const oi1 = d.oi ? ch(d.oi.now, d.oi.h1) : null, oi4 = d.oi ? ch(d.oi.now, d.oi.h4) : null;
      const w = d.whalesPos?.now?.ratio ?? null, r = d.retailBn?.now?.ratio ?? d.retailBy?.now?.ratio ?? null;
      return send(200, {
        symbol: d.symbol, at: Date.now(), funding: d.funding, taker: d.taker, ch1h: d.ch1h,
        whales: side(d.whalesPos), whalesAcc: side(d.whalesAcc), retail: side(d.retailBn), retailBybit: side(d.retailBy),
        oi1, oi4, oiUsd: d.oi?.usd || null, reading: coinFlow.reading(w, r), oiReading: coinFlow.oiReading(oi1, d.ch1h),
      });
    }

    // 🐋 the same positioning for a Replay: one UTC day of 5-minute points, the page reads them at its clock
    if (url.pathname === '/api/sim/flowday') {
      const sym = cleanSymbol(url.searchParams.get('symbol')), day = Math.floor(Number(url.searchParams.get('day')) / DAY) * DAY;
      if (!sym || fxPair(url.searchParams.get('symbol'))) return send(400, { error: 'a crypto perp symbol is required' });
      if (!(day > 0) || day > Date.now()) return send(400, { error: 'day must be a past UTC day (ms)' });
      return send(200, await flowDay(sym, day));
    }

    if (url.pathname === '/api/sim/mmr') {   // practice liquidation: the coin's maintenance margin by position size
      const sym = cleanSymbol(url.searchParams.get('symbol'));
      if (!sym || fxPair(url.searchParams.get('symbol'))) return send(400, { error: 'a crypto perp symbol is required' });
      try { return send(200, { symbol: sym, source: 'bybit', tiers: await mmrTiers(sym) }); } catch (e) { return send(404, { error: `No ${sym} maintenance margin from Bybit: ${e.message}` }); }
    }

    return send(404, { error: 'unknown simulator endpoint' });
  } catch (e) {
    return send(500, { error: e.message });
  }
}

// ---------- 🐋 positioning history for Replay: one UTC day at a time ----------
// The live line (/api/sim/flow) reads the newest points; a Replay needs them as they were. Binance keeps the 5-minute
// top-trader / all-account long-short, open interest and taker series for 30 days only; Bybit's retail long-short and
// open interest, and both exchanges' funding history, go back much further. Past days are kept (they don't change),
// today for a minute. Points: [time, value…] ascending; a point is the reading at `time`.
const DAY = 86400e3, FD = new Map();
async function tryJson(u) {
  try { const r = await fetch(u, { signal: AbortSignal.timeout(8000) }); if (!r.ok) return null; const j = await r.json(); return j && j.retCode ? null : j; } catch (e) { return null; }
}
async function flowDay(sym, day) {
  const key = `${sym}|${day}`, hit = FD.get(key), now = Date.now(), today = day + DAY > now;
  if (hit && (!today || now - hit.at < 60e3)) return hit.d;
  const s = day, e = Math.min(day + DAY - 1, now), P = `symbol=${sym}&period=5m&startTime=${s}&endTime=${e}&limit=500`;
  const bnOk = now - day < 29.5 * DAY;   // older: Binance answers "startTime is invalid"
  const bn = p => (bnOk ? tryJson(`https://fapi.binance.com/futures/data/${p}?${P}`) : null);
  const ratio = x => (Array.isArray(x) ? x.map(p => [+p.timestamp, +p.longAccount, +p.longShortRatio]) : []);
  const [wPos, wAcc, rBn, oiBn, tk, rBy, fBn] = await Promise.all([
    bn('topLongShortPositionRatio'), bn('topLongShortAccountRatio'), bn('globalLongShortAccountRatio'), bn('openInterestHist'), bn('takerlongshortRatio'),
    tryJson(`https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${sym}&period=5min&startTime=${s}&endTime=${e}&limit=500`),
    tryJson(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${sym}&startTime=${s - 8 * 3600e3}&endTime=${e}&limit=200`),
  ]);
  let oi = Array.isArray(oiBn) ? oiBn.map(p => [+p.timestamp, +p.sumOpenInterest, +p.sumOpenInterestValue]) : [], oiSrc = 'binance';
  if (!oi.length) {   // Bybit: 200 points a call, so the day in two halves
    oiSrc = 'bybit';
    const half = await Promise.all([[s, Math.min(s + DAY / 2 - 1, e)], [s + DAY / 2, e]].filter(([a, b]) => a <= b).map(([a, b]) =>
      tryJson(`https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=5min&startTime=${a}&endTime=${b}&limit=200`)));
    oi = half.flatMap(j => (j && j.result && j.result.list) || []).map(p => [+p.timestamp, +p.openInterest, null]).sort((a, b) => a[0] - b[0]);
  }
  let funding = Array.isArray(fBn) ? fBn.map(f => [+f.fundingTime, +f.fundingRate * 100]) : [], fSrc = 'binance';
  if (!funding.length) {
    fSrc = 'bybit';
    const j = await tryJson(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${sym}&startTime=${s - 8 * 3600e3}&endTime=${e}&limit=200`);
    funding = ((j && j.result && j.result.list) || []).map(f => [+f.fundingRateTimestamp, +f.fundingRate * 100]).sort((a, b) => a[0] - b[0]);
  }
  const d = {
    symbol: sym.replace(/USDT$/, ''), day, bnKept: bnOk,
    whales: ratio(wPos), whalesAcc: ratio(wAcc), retail: ratio(rBn),
    retailBybit: ((rBy && rBy.result && rBy.result.list) || []).map(p => [+p.timestamp, +p.buyRatio]).sort((a, b) => a[0] - b[0]),
    oi, oiSrc, taker: Array.isArray(tk) ? tk.map(p => [+p.timestamp, +p.buyVol, +p.sellVol]) : [], funding, fSrc,
  };
  FD.set(key, { at: now, d });
  while (FD.size > 300) FD.delete(FD.keys().next().value);
  return d;
}

// topCoins and the kline fetchers are also used by the Telegram SMC alerts (src/collectors/smcAlerts.js)
module.exports = { handle, cleanSymbol, topCoins, bybitKlines, binanceKlines, newsEvents, botSignals };
