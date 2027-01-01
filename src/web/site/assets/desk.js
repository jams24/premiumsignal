/* ReplayDesk trading desk (/app). TradingView Lightweight Charts 5 (window.LightweightCharts) and the simulator's SMC
   engine (window.SMC). Candles come straight from Binance / Bybit public market data in this browser. Every trade is paper:
   nothing is ever sent to an exchange or to our server; the paper account lives in this browser's localStorage.
   Replay: the chart stops at a past moment; stepping feeds finer candles (1m up to 1H charts, 5m for 4H, 15m for 1D,
   1H for 1W) into the chart and into the paper engine, so stops and targets fill in the order the market reached them. */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const root = $('[data-desk]');
  if (!root) return;
  const LC = window.LightweightCharts;
  const msgEl = $('[data-msg]');
  if (!LC) { msgEl.hidden = false; msgEl.textContent = 'The chart library did not load. Check your connection and reload the page.'; return; }

  let ICONS = {};
  try { ICONS = JSON.parse($('#dk-icons').textContent); } catch (e) { /* plain text buttons */ }
  const ic = n => ICONS[n] || '';

  // ------------------------------------------------------------------ constants & helpers
  const MIN = 60e3, HOUR = 36e5, DAY = 864e5, WEEK = 7 * DAY, WEEK_OFF = 4 * DAY;   // weeks start Monday 00:00 UTC
  const MONTH = 30.44 * DAY;   // 1M: months run 28–31 days (calendar months, from the 1st 00:00 UTC). This average only sizes
                               // requests and places drawings past the last candle; candle edges come from bucket() / nextB()
  const TF = {
    '1m': { ms: MIN, b: '1m', y: '1' }, '5m': { ms: 5 * MIN, b: '5m', y: '5' }, '15m': { ms: 15 * MIN, b: '15m', y: '15' },
    '30m': { ms: 30 * MIN, b: '30m', y: '30' },
    '1H': { ms: HOUR, b: '1h', y: '60' }, '2H': { ms: 2 * HOUR, b: '2h', y: '120' }, '4H': { ms: 4 * HOUR, b: '4h', y: '240' },
    '6H': { ms: 6 * HOUR, b: '6h', y: '360' }, '8H': { ms: 8 * HOUR, b: '8h', y: '480' },   // Bybit has no 480: its 8H is built from two 240s (bybit8)
    '1D': { ms: DAY, b: '1d', y: 'D' }, '1W': { ms: WEEK, b: '1w', y: 'W' },
    '1M': { ms: MONTH, b: '1M', y: 'M' },
  };
  const RES = { '1m': '1m', '5m': '1m', '15m': '1m', '30m': '1m', '1H': '1m', '2H': '5m', '4H': '5m', '6H': '15m', '8H': '15m', '1D': '15m', '1W': '1H', '1M': '4H' };   // replay feed per chart timeframe
  const FXRES = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '15m', '1H': '1H', '2H': '1H', '4H': '1H', '6H': '1H', '8H': '1H', '1D': '1H', '1W': '1D', '1M': '1D' };   // FX: 1m kept 30 days, 5m / 15m 60, 1H 2 years
  const resOf = (tf, ex) => ((ex || U.ex) === 'fx' ? FXRES : RES)[tf];
  const FEE_T = 0.0005, FEE_M = 0.0002, MMR = 0.005, START_BAL = 10000;
  const monthOf = (t, add) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + add, 1); };
  const bucket = (t, tf) => tf === '1M' ? monthOf(t, 0) : tf === '1W' ? Math.floor((t - WEEK_OFF) / WEEK) * WEEK + WEEK_OFF : Math.floor(t / TF[tf].ms) * TF[tf].ms;
  const nextB = (t, tf) => tf === '1M' ? monthOf(t, 1) : bucket(t, tf) + TF[tf].ms;   // when the candle holding t closes
  // the SMC engine's candle grid for a chart timeframe (weeks from Monday, months from the 1st)
  const smcOpt = tf => tf === '1M' ? { tf: TF[tf].ms, bk: t => monthOf(t, 0), next: t => monthOf(t, 1) } : { tf: TF[tf].ms, off: tf === '1W' ? WEEK_OFF : 0 };
  const floorTo = (t, ms) => Math.floor(t / ms) * ms, ceilTo = (t, ms) => Math.ceil(t / ms) * ms;
  const phone = () => window.matchMedia('(max-width: 899px)').matches;

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode or full */ } },
  };
  const U = Object.assign({ sym: 'BTCUSDT', ex: 'binance', tf: '15m', vol: true, volMa: true, volHi: true, ema20: false, ema50: false, ema200: false, smc: false, smcAll: false, smcTaken: true, smcFvg: false, tline: false, tlineHtf: true, choch: false, bos: false, eq: false, liq: false, zz: false, ob: false, kpoi: false, of: false, cvd: true, ofAbs: false, ofNum: false, rsi: false, bt: false, btMin: 'auto', vp: false, vpMode: 'vis', vpLook: 'desk', vpPrev: 'off', pdhl: false, pdhlAll: true, hilo: true, aplus: false, aplusPause: true, aplusDone: true, aplusAlert: false, aplusRing: false, aplusRingTrig: false, aplusFull: false, poi: false, poiAll: false, poiPause: true, wins: false, winsAp: true, winsRd: true, winsLoss: false, candles: 'color',
    lg: 'all', tmarks: true, magnet: false, bmin: false, smin: false, margin: 100, lev: 10, qt: true, qtk: 'mkt', bh: 0 }, store.get('rd-ui-v1', {}));
  if (!TF[U.tf]) U.tf = '15m';
  // frozen trend lines, per exchange | coin | timeframe: { at (when drawn: the clock), tf, last (newest candle used), atr, lines }
  const TLF = { live: store.get('rd-tl-v1', {}), replay: {} };
  const tlSave = () => { const k = Object.keys(TLF.live); if (k.length > 40) k.sort((a, b) => TLF.live[a].at - TLF.live[b].at).slice(0, k.length - 40).forEach(x => delete TLF.live[x]); store.set('rd-tl-v1', TLF.live); };
  { const s0 = store.get('rd-ui-v1', {}); if (U.smc && !('choch' in s0) && !('bos' in s0)) { U.choch = true; U.bos = true; } if (U.smc && !('eq' in s0)) U.eq = true; }   // SMC users keep what SMC drew
  if (!['binance', 'bybit', 'fx'].includes(U.ex)) U.ex = 'binance';
  const saveUI = () => store.set('rd-ui-v1', U);
  // extension points: the admin layer (/assets/deskadmin.js, served to admins only) adds chart lines, markers and bottom tabs
  // and listens to these events: sym (coin changed), mode (live ⇄ replay), tick (prices / clock moved), pane (side tab),
  // load (a new chart is on: coin, timeframe or replay start). menu: sections for the chart's trade menu; quickReal: takes a
  // real order planned on the chart to its review dialog; realActive: true while the Real ticket is the one in use.
  // draw: [(g, W, z)] painted on the chart (z 'bottom' under the candles, 'top' over them) · smcOff: the coach draws the SMC itself
  // legend: [() => html] more on the legend's second line · chartChips: [(price) => [label, run]] more "Chart:" chips in the menu
  const X = { lines: [], marks: [], bottom: {}, ev: {}, menu: [], quickReal: null, realActive: null, realSize: null, draw: [], smcOff: false, legend: [], chartChips: [], apply: {} };   // apply: key → f(value), a setting changed on another device or tab (desksync.js)
  // your trade history on the chart: every mark tagged tm (paper journal Buy / Sell and results, the bot's signals, trades and
  // exits). Indicators → Trade history switches them all off; Clear (🗑 menu, the legend's "trade marks · Clear") hides this coin's up to now and
  // new ones still show. Live clears are kept per coin; in a replay a clear is up to the replay clock and lasts this visit.
  const TMC = store.get('rd-tmclr', {}), TMR = {};
  const tmClr = () => (R.on ? TMR : TMC);
  const tmShown = t => !!U.tmarks && !(tmClr()[U.sym] >= t);
  X.tmShown = tmShown;
  X.tmAdopt = o => { for (const k in o) if (o[k] > 0) TMC[k] = Math.max(TMC[k] || 0, o[k]); store.set('rd-tmclr', TMC); };
  X.tmClearedAt = sym => tmClr()[sym] || 0;   // the Compare chart: its coin's trade marks up to this time are cleared
  X.tmUnclear = sym => { if (TMC[sym] || TMR[sym]) { delete TMC[sym]; delete TMR[sym]; store.set('rd-tmclr', TMC); setMarkers(); prim.req(); legend(); } };
  const emit = (n, a) => { for (const f of X.ev[n] || []) { try { f(a); } catch (e) { console.error(e); } } };
  // ⚡ plan on the chart: entry → stop → target, then confirm (paper, or the admin's real review)
  const Q = { on: false, stage: '', side: 0, entry: null, sl: null, tp: null, mkt: false, real: false, margin: null, lev: null, el: null };

  let PREC = 2, TICK = 0.01;
  const fp = (p, d = PREC) => p == null || !isFinite(p) ? '—' : (+p).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const money = (v, sign) => v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : sign && v > 0 ? '+' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = v => v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : v > 0 ? '+' : '') + Math.abs(v).toFixed(2) + '%';
  const fq = q => q >= 1000 ? q.toLocaleString('en-US', { maximumFractionDigits: 0 }) : q >= 1 ? q.toFixed(3) : q.toPrecision(3);
  const fr = r => r == null || !isFinite(r) ? '—' : (r < 0 ? '−' : r > 0 ? '+' : '') + Math.abs(r).toFixed(2) + 'R';
  const fv = v => v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : (+v).toFixed(0);
  const rt = p => +(Math.round(p / TICK) * TICK).toFixed(PREC);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const coin = s => s.replace(/USDT$/, '');
  // FX pairs with volume: their CME currency future's (contracts; site/fx.js LIST). Spot FX has no shared volume, and the
  // futures' volume carries no buy / sell split, so FX gets volume, its average and the volume profile, never order flow
  const FXFUT = { EURUSD: '6E', GBPUSD: '6B', USDJPY: '6J', AUDUSD: '6A', NZDUSD: '6N', USDCAD: '6C', USDCHF: '6S', USDMXN: '6M', XAUUSD: 'GC' };
  // spot gold on the FX feed (site/fx.js): the XAU/USD forex charts show, from Dukascopy (Yahoo has no spot gold)
  const GOLD = { XAUUSD: 1 };
  const GOLDTIP = 'Spot gold (XAU/USD): the price forex brokers and TradingView’s gold charts show — the middle of the buy and sell price, like TradingView’s “Gold Spot / U.S. Dollar” (Pyth), within a few cents. Dukascopy’s feed through our server: each finished candle within ~10 s, the minute in progress from Swissquote’s live quote. Shut at the weekend and in the daily 22:00–23:00 UTC break (21:00 in summer) like a broker. Daily candles end 00:00 UTC (brokers’ end 17:00 New York, so their daily high / low can differ). Volume: COMEX gold futures (GC). Chart and paper trades only; the gold perpetual XAUUSDT (Binance / Bybit) is a separate market that also trades at the weekend.';
  // index futures on the FX feed (site/fx.js): the chart IS the CME future (its own volume), from a free feed ~10 min behind
  const FXIDX = { NAS100: 'NQ', US30: 'YM' };
  // the index's name, its CME contract, the broker names it stands in for, and the live perpetual that moves with it (at 1/n of the price).
  // No exchange perpetual follows the Dow: DIAUSDT is a crypto coin (27 Dec 2026)
  const IDX = { NAS100: { name: 'Nasdaq 100', fut: 'E-mini Nasdaq-100', cfd: 'US100 / NAS100', perp: 'QQQUSDT', n: 41 },
    US30: { name: 'Dow Jones', fut: 'E-mini Dow Jones', cfd: 'US30 / DJ30', perp: null } };
  const idxTip = s => { const x = IDX[s]; return `CME ${x.fut} futures (${FXIDX[s]}, front month) — the free stand-in for a ${x.cfd} cash CFD. It sits a little above the cash index and jumps when it rolls to the next quarter’s contract. The free CME feed is about 10 minutes behind: use it for replay, backtests and levels; ${x.perp ? `for live prices or trading use ${x.perp} (Binance / Bybit), which moves with it` : `Binance and Bybit have no ${x.name} perpetual, so check live prices at your broker`}. Chart and paper trades only.`; };
  // US stocks on the FX feed (site/fx.js): the stock itself from Yahoo, regular hours, with its own share volume. Each one
  // → the exchanges' 24/7 perpetual of the same stock, for live trading, order flow and funding (listed only since 2026)
  const FXSTK = { NVDA: 'NVDAUSDT' };
  const stkTip = s => `${s} stock prices (Nasdaq, regular hours 09:30–16:00 New York = 14:30–21:00 UTC in winter, 13:30–20:00 in summer, like TradingView’s default chart), live through our server from Yahoo Finance: daily candles back to the listing, 1H for 2 years, 5m–30m for 60 days, 1m for 30 days. Shut at night, at the weekend and on US holidays. Volume = shares traded (a few older hour candles have 0 in Yahoo’s data). 1H candles older than 60 days are the exchange’s own 9:30-based hours, each drawn at the UTC hour it starts in (14:00 holds 14:30–15:30). Chart and paper trades only; ${FXSTK[s] || 'its USDT perpetual'} (Binance / Bybit) is the 24/7 perpetual of the same stock.`;
  const volOK = (ex = U.ex, sym = U.sym) => ex !== 'fx' || !!FXFUT[sym] || !!FXIDX[sym] || !!FXSTK[sym];
  const fxVolTip = sym => FXSTK[sym] ? `Shares of ${sym} traded in each candle's time (all US exchanges, regular hours). Volume only, no buy / sell split.` : GOLD[sym] ? 'Spot gold has no shared volume of its own: this is the volume of COMEX gold futures (GC, front month, in contracts) in each candle’s time — the last 30 days on 1m, 60 on 5m / 15m, 2 years from 1H up (older candles: none). Volume only, no buy / sell split.' : FXIDX[sym] ? `Volume of the ${FXIDX[sym]} CME future itself (contracts, front month) in each candle's time. Volume only, no buy / sell split.` : `Spot FX has no shared volume of its own: this is the volume of the ${FXFUT[sym]} CME future (the same currency pair, in contracts) in each candle's time. Volume only, no buy / sell split.`;
  const fxVolTag = sym => (FXSTK[sym] ? 'shares' : 'CME ' + (FXFUT[sym] || FXIDX[sym]));   // the legend's "Vol" tag on the FX feed
  const exLabel = (ex = U.ex, sym = U.sym) => (ex === 'fx' && FXIDX[sym] ? 'CME' : ex === 'fx' && FXSTK[sym] ? 'NASDAQ' : api(ex).name);
  const mktName = (s, ex) => ((ex || U.ex) === 'fx' ? (/^[A-Z]{6}$/.test(s) ? s.slice(0, 3) + '/' + s.slice(3) : s) : coin(s) + '/USDT');
  const tnice = t => new Date(t).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' UTC';
  const tshort = t => new Date(t).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const dur = ms => { const m = Math.round(ms / MIN); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60 ? (m % 60) + 'm' : '') : Math.floor(m / 1440) + 'd ' + (Math.floor(m / 60) % 24) + 'h'; };
  const decs = s => { s = String(s); if (/e-/.test(s)) return +s.split('e-')[1]; const i = s.indexOf('.'); return i < 0 ? 0 : s.replace(/0+$/, '').length - i - 1; };
  const num = v => { v = String(v == null ? '' : v).replace(/,/g, '').trim(); if (!v) return null; const n = +v; return isFinite(n) && n > 0 ? n : NaN; };
  const hexA = (hex, a) => { const h = hex.replace('#', ''); if (h.length !== 6) return hex; return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`; };

  const toastEl = $('[data-toast]');
  let toastT = null;
  function toast(text, tone) {
    toastEl.textContent = text; toastEl.className = 'dk-toast' + (tone ? ' ' + tone : ''); toastEl.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { toastEl.hidden = true; }, 4200);
  }
  function showMsg(html) { msgEl.innerHTML = html; msgEl.hidden = false; }
  const loading = text => showMsg(`<div><div class="spin"></div>${esc(text)}</div>`);
  const hideMsg = () => { msgEl.hidden = true; };

  // ------------------------------------------------------------------ exchanges (public market data, from this browser)
  async function getJSON(url, ms = 15000) {
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(url, { signal: ac.signal, cache: 'no-store' });
      if (!r.ok) { let m = 'HTTP ' + r.status; try { const j = await r.json(); if (j && (j.msg || j.message)) m = j.msg || j.message; } catch (e) { /* not json */ } const er = new Error(m); er.status = r.status; throw er; }
      return await r.json();
    } catch (e) { if (e.name === 'AbortError') throw new Error('the exchange did not answer in time'); throw e; } finally { clearTimeout(to); }
  }
  const EX = {
    binance: {
      name: 'Binance', cap: 1500,
      async klines(sym, iv, o) {
        const q = new URLSearchParams({ symbol: sym, interval: TF[iv].b, limit: String(Math.min(o.limit || 1000, 1500)) });
        if (o.start != null) q.set('startTime', String(o.start));
        if (o.end != null) q.set('endTime', String(o.end));
        const d = await getJSON('https://fapi.binance.com/fapi/v1/klines?' + q, 25000);
        return d.map(k => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5], TF[iv].ms, +k[9]]);   // [6] length, [7] taker buy volume (order flow)
      },
      async symbols() {
        const d = await getJSON('https://fapi.binance.com/fapi/v1/exchangeInfo', 25000);
        const CAT = { COMMODITY: 'Commodity', EQUITY: 'Stock', KR_EQUITY: 'Stock', HK_EQUITY: 'Stock', CN_EQUITY: 'Stock', FX: 'Forex', PREMARKET: 'Pre-IPO', INDEX: 'Index' };
        return d.symbols.filter(s => (s.contractType === 'PERPETUAL' || s.contractType === 'TRADIFI_PERPETUAL') && s.quoteAsset === 'USDT' && s.status === 'TRADING')
          .map(s => ({ s: s.symbol, b: s.baseAsset, k: (s.filters.find(f => f.filterType === 'PRICE_FILTER') || {}).tickSize || '0.01', t0: s.onboardDate || 0,
            cat: s.contractType === 'TRADIFI_PERPETUAL' ? CAT[s.underlyingType] || 'TradFi' : '' }));
      },
      async tickers() {
        const d = await getJSON('https://fapi.binance.com/fapi/v1/ticker/24hr');
        const m = {}; for (const t of d) m[t.symbol] = { px: +t.lastPrice, chg: +t.priceChangePercent, vol: +t.quoteVolume }; return m;
      },
      async ticker(sym) { const t = await getJSON('https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=' + sym); return { px: +t.lastPrice, chg: +t.priceChangePercent, vol: +t.quoteVolume }; },
      // Binance moved its futures market streams under /market: the old /ws/ address still connects but never sends
      socket(sym, iv, onK) {
        const ws = new WebSocket('wss://fstream.binance.com/market/ws/' + sym.toLowerCase() + '@kline_' + TF[iv].b);
        ws.onmessage = m => { try { const k = JSON.parse(m.data).k; if (k) onK([k.t, +k.o, +k.h, +k.l, +k.c, +k.v, TF[iv].ms, +k.V]); } catch (e) { /* skip */ } };
        return { ws, close() { ws.onclose = null; try { ws.close(); } catch (e) { /* closed */ } } };
      },
    },
    bybit: {
      name: 'Bybit', cap: 1000,
      async klines(sym, iv, o) {
        if (iv === '8H') return bybit8(sym, o);
        const lim = Math.min(o.limit || 1000, 1000);
        const q = new URLSearchParams({ category: 'linear', symbol: sym, interval: TF[iv].y, limit: String(lim) });
        if (o.start != null) { q.set('start', String(o.start)); q.set('end', String(o.end != null ? o.end : o.start + lim * TF[iv].ms - 1)); }
        else if (o.end != null) q.set('end', String(o.end));
        const d = await getJSON('https://api.bybit.com/v5/market/kline?' + q, 25000);   // pages of 1,000 can take 5–18 s on a slow line
        if (d.retCode !== 0) throw new Error(d.retMsg || 'Bybit error');
        return d.result.list.map(k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]).reverse();
      },
      async symbols() {
        let out = [], cursor = '';
        for (let i = 0; i < 6; i++) {
          const d = await getJSON('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), 25000);
          if (d.retCode !== 0) throw new Error(d.retMsg || 'Bybit error');
          out = out.concat(d.result.list.filter(s => s.quoteCoin === 'USDT' && s.status === 'Trading' && s.contractType === 'LinearPerpetual')
            .map(s => ({ s: s.symbol, b: s.baseCoin, k: s.priceFilter.tickSize, t0: +s.launchTime || 0, cat: { forex: 'Forex', stock: 'Stock', commodity: 'Commodity', ETF: 'ETF' }[s.symbolType] || '' })));
          cursor = d.result.nextPageCursor; if (!cursor) break;
        }
        return out;
      },
      async tickers() {
        const d = await getJSON('https://api.bybit.com/v5/market/tickers?category=linear');
        const m = {}; for (const t of d.result.list) m[t.symbol] = { px: +t.lastPrice, chg: +t.price24hPcnt * 100, vol: +t.turnover24h }; return m;
      },
      async ticker(sym) {
        const d = await getJSON('https://api.bybit.com/v5/market/tickers?category=linear&symbol=' + sym); const t = d.result.list[0];
        return { px: +t.lastPrice, chg: +t.price24hPcnt * 100, vol: +t.turnover24h };
      },
      socket(sym, iv, onK) {
        const ws = new WebSocket('wss://stream.bybit.com/v5/public/linear');
        let ping = null;
        if (iv === '8H') onK = join8(sym, onK);   // 4-hour stream, joined in pairs
        ws.onopen = () => { ws.send(JSON.stringify({ op: 'subscribe', args: ['kline.' + (iv === '8H' ? '240' : TF[iv].y) + '.' + sym] })); ping = setInterval(() => { try { ws.send('{"op":"ping"}'); } catch (e) { /* closed */ } }, 20000); };
        ws.onmessage = m => { try { const d = JSON.parse(m.data); if (d.topic && d.data) for (const k of d.data) onK([+k.start, +k.open, +k.high, +k.low, +k.close, +k.volume]); } catch (e) { /* skip */ } };
        ws.addEventListener('close', () => clearInterval(ping));
        return { ws, close() { clearInterval(ping); ws.onclose = null; try { ws.close(); } catch (e) { /* closed */ } } };
      },
    },
    // interbank FX (EURUSD, USDJPY… the prices TradingView's FX charts show) through our server, which reads Yahoo's FX
    // feed (site/fx.js; browsers can't call it). No socket: the live check below polls every ~10 s. Prices, and on the main
    // USD pairs their CME future's volume (FXFUT); no buy / sell split, funding or open interest, and no real orders (the
    // exchanges' FX perps are other, thinner markets).
    fx: {
      name: 'FX', cap: 1000, fx: true,
      async klines(sym, iv, o) {
        const q = new URLSearchParams({ s: sym, tf: iv, limit: String(Math.min(o.limit || 1000, 1000)) });
        if (o.start != null) q.set('start', String(o.start));
        if (o.end != null) q.set('end', String(o.end));
        return (await getJSON('/api/site/fx/klines?' + q, 25000)).k;
      },
      async symbols() { return (await getJSON('/api/site/fx/pairs')).pairs.map(p => ({ s: p.s, b: p.s, k: p.k, t0: 0, cat: p.cat || 'Forex', name: p.name })); },
      async tickers() { return (await getJSON('/api/site/fx/tickers', 25000)).t; },
      async ticker(sym) { const t = (await tickers24('fx'))[sym]; if (!t) throw new Error('no price for ' + sym); return t; },
      socket() { throw new Error('FX has no live socket'); },
    },
  };
  for (const ex in EX) EX[ex].stream = (sym, iv, onK, o) => liveFeed(ex, sym, iv, onK, o || {});
  const api = ex => EX[ex || U.ex] || EX.binance;

  // Live candles: the exchange's socket with a REST check behind it. When the socket has been quiet for 10 s the newest
  // candles are fetched over REST — that keeps the chart moving and fills the hole a sleeping laptop, a lost connection
  // or a background tab leaves — and if REST had news the socket never sent, the socket is reopened. So a socket that
  // connects but never sends (what Binance's old stream address does since the move to /market) can't freeze the chart.
  // o.last = the chart's newest candle · o.gap() = too far behind for one REST call (reload the chart)
  // Bybit has no 8-hour candle: two 4-hour candles on the UTC 8-hour grid (00 / 08 / 16, Binance's 8h) make one. Same
  // answer as a native interval: up to `limit` candles from `start` forward, or the last ones that open at or before `end`.
  const H8 = 8 * HOUR, H4 = 4 * HOUR;
  const pair8 = ks => { const out = []; for (const k of ks) { const b = floorTo(k[0], H8), c = out[out.length - 1];
    if (c && c[0] === b) { c[2] = Math.max(c[2], k[2]); c[3] = Math.min(c[3], k[3]); c[4] = k[4]; c[5] += k[5]; } else out.push([b, k[1], k[2], k[3], k[4], k[5]]); } return out; };
  async function bybit8(sym, o) {
    const lim = Math.min(o.limit || 1000, 1000), fwd = o.start != null;
    const a = fwd ? floorTo(o.start, H8) : floorTo(o.end != null ? o.end : Date.now(), H8) - (lim - 1) * H8;
    const b = fwd ? (o.end != null ? o.end : a + lim * H8 - 1) : floorTo(o.end != null ? o.end : Date.now(), H8) + H8 - 1;
    let ks = [];
    for (let t = a; t <= b;) {   // ≤ 2,000 four-hour candles: two pages
      const e = Math.min(b, t + 1000 * H4 - 1), got = await EX.bybit.klines(sym, '4H', { start: t, end: e, limit: 1000 });
      ks = ks.concat(got.filter(k => k[0] >= t && k[0] <= e)); t = e + 1;
    }
    const out = pair8(ks).filter(k => fwd ? k[0] >= o.start && (o.end == null || k[0] <= o.end) : o.end == null || k[0] <= o.end);
    return fwd ? out.slice(0, lim) : out.slice(-lim);
  }
  // the live 4-hour stream → the forming 8-hour candle (the first half from the stream, or fetched once when it has closed)
  function join8(sym, onK) {
    let first = null;
    const b0 = floorTo(Date.now(), H8);
    if (Date.now() >= b0 + H4) EX.bybit.klines(sym, '4H', { start: b0, end: b0 + H4 - 1, limit: 1 }).then(r => { if (r[0] && r[0][0] === b0 && !(first && first[0] === b0)) first = r[0]; }).catch(() => { /* the 5 s check fills it */ });
    return k => {
      const b = floorTo(k[0], H8);
      if (k[0] === b) { first = k; onK(k.slice()); }
      else if (first && first[0] === b) onK([b, first[1], Math.max(first[2], k[2]), Math.min(first[3], k[3]), k[4], first[5] + k[5]]);
    };
  }

  function liveFeed(ex, sym, iv, onK, o) {
    const E = EX[ex], ms = TF[iv].ms;
    let sock = null, dead = false, heard = Date.now(), got = 0, opened = 0, busy = false, top = o.last || null;   // heard: last message or (re)open · got: last message
    const take = k => { if (!top || k[0] >= top[0]) top = k; onK(k); };
    function open() {
      if (dead) return;
      if (sock) sock.close();
      opened = heard = Date.now();
      let me = null;
      try { me = E.socket(sym, iv, k => { if (sock === me) { heard = got = Date.now(); take(k); } }); } catch (e) { sock = null; return; }
      sock = me;
      me.ws.addEventListener('close', () => { if (sock === me) sock = null; });
    }
    async function check(now) {
      if (dead || busy || document.hidden) return;
      if (!now && Date.now() - heard < 10000) return;
      busy = true;
      try {
        const behind = top ? Math.ceil((Date.now() - top[0]) / ms) + 1 : 1;
        // FX shuts at the weekend and on holidays: a 1m chart is then >1,000 candles "behind" with nothing missing, so FX
        // reads only its newest candles and reloads only when they start after the chart's last one (a real hole)
        const shut = E.fx && behind > E.cap - 5;
        if (behind > E.cap - 5 && o.gap && !shut) { o.gap(); return; }
        // FX: the last half hour again, so a candle whose CME volume came in after the next candle opened gets it (o.fill)
        const ks = await E.klines(sym, iv, { limit: shut ? 64 : Math.max(2, Math.min(E.cap, Math.max(behind + 1, E.fx && o.fill ? Math.ceil(30 * MIN / ms) + 1 : 0))) });
        if (dead) return;
        if (shut && o.gap && top && ks.length && ks[0][0] > top[0]) { o.gap(); return; }
        const was = top ? top.join() : '';
        for (const k of ks) if (!top || k[0] >= top[0]) take(k); else if (E.fx && o.fill) o.fill(k);
        const news = (top ? top.join() : '') !== was;
        if (!sock || (news && Date.now() - heard > 10000 && Date.now() - opened > 20000)) open();
      } catch (e) { /* tried again in 5 s */ } finally { busy = false; }
    }
    const vis = () => { if (!document.hidden) check(true); }, onl = () => check(true);
    document.addEventListener('visibilitychange', vis); window.addEventListener('online', onl);
    const timer = setInterval(() => check(false), 5000);
    open();
    return {
      close() { dead = true; clearInterval(timer); document.removeEventListener('visibilitychange', vis); window.removeEventListener('online', onl); if (sock) sock.close(); sock = null; },
      check: () => check(true),
      get live() { return !!sock && Date.now() - got < 15000; },   // the socket itself is sending
    };
  }

  // candles with open time in [from, to), paged forward
  async function fetchRange(sym, iv, from, to, ex) {
    const ms = TF[iv].ms, A = api(ex), out = [];
    let t = from, guard = 0;
    while (t < to && guard++ < 80) {
      const lim = Math.max(1, Math.min(A.cap, Math.ceil((to - t) / ms)));
      const end = Math.min(to - 1, t + lim * ms - 1);
      const cs = await A.klines(sym, iv, { start: t, end, limit: lim });
      for (const c of cs) if (c[0] >= t && c[0] < to) out.push(c);
      t = end + 1;
    }
    return out;
  }
  // closed feed candles covering [from, to): res candles where aligned, 1m at the ragged ends. Each gets its length as [6].
  async function fetchSpan(sym, from, to, res, ex) {
    const rms = TF[res].ms, now = Date.now();
    to = Math.min(to, floorTo(now, MIN));
    if (to <= from) return [];
    const a = Math.min(to, ceilTo(from, rms)), b = Math.max(a, floorTo(to, rms)), out = [];
    if (from < a) for (const k of await fetchRange(sym, '1m', from, a, ex)) out.push(k.concat(MIN));
    if (a < b) for (const k of await fetchRange(sym, res, a, b, ex)) out.push(k.concat(rms));
    if (b < to) for (const k of await fetchRange(sym, '1m', b, to, ex)) out.push(k.concat(MIN));
    return out.filter(k => k[0] + k[6] <= now);
  }

  // coin lists, cached for the session
  const SYMS = {}, T24 = {};
  async function symList(ex) {
    if (SYMS[ex]) return SYMS[ex];
    const key = 'rd-syms6-' + ex;   // a tab keeps its market list 6 h: bump the key when a list gains or changes markets (2: NAS100, 30 Nov 2026; 3: XAUUSD, 11 Dec; 4: XAUUSD 3 decimals, 11 Dec; 5: NVDA stock, 18 Dec; 6: US30, 27 Dec)
    try { const c = JSON.parse(sessionStorage.getItem(key)); if (c && Date.now() - c.at < 6 * HOUR && c.list.length) return (SYMS[ex] = c.list); } catch (e) { /* none */ }
    const list = await EX[ex].symbols();
    try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), list })); } catch (e) { /* too big or private */ }
    return (SYMS[ex] = list);
  }
  async function tickers24(ex) {
    if (T24[ex] && Date.now() - T24[ex].at < 60e3) return T24[ex].m;
    const m = await EX[ex].tickers(); T24[ex] = { at: Date.now(), m }; return m;
  }
  function applyMeta() {
    const m = (SYMS[U.ex] || []).find(s => s.s === U.sym);
    if (m) { TICK = +m.k || TICK; PREC = Math.min(10, decs(m.k)); } else if (S.bars.length) guessPrec(S.bars[S.bars.length - 1][4]);
    cs.applyOptions({ priceFormat: { type: 'price', precision: PREC, minMove: TICK } });
  }
  function guessPrec(px) { const d = Math.max(0, Math.min(8, 5 - Math.floor(Math.log10(Math.max(px, 1e-9))))); PREC = d; TICK = +Math.pow(10, -d).toFixed(d); }

  // ------------------------------------------------------------------ chart
  // a colour the stylesheets have not given yet (desk.css still loading) falls back to the theme's own value: an empty
  // background paints the canvas black, which on the light theme stayed until the theme button was pressed
  const FALL = { '--dk-bg': ['#0b0e14', '#ffffff'], '--up': ['#16c784', '#0d9f6e'], '--down': ['#f0475b', '#dc2f45'], '--muted': ['#727b8f', '#6b7486'], '--primary': ['#4f7cff', '#3461f5'], '--warn': ['#f5a524', '#c27c0e'], '--panel-3': ['#1a2130', '#eceff5'], '--grid': ['rgba(255,255,255,.045)', 'rgba(15,23,42,.05)'], '--dk-line': ['rgba(255,255,255,.075)', 'rgba(15,23,42,.1)'] };
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || (FALL[n] ? FALL[n][document.documentElement.dataset.theme === 'light' ? 1 : 0] : '');
  const COL = {};
  const readCol = () => Object.assign(COL, { up: css('--up'), down: css('--down'), pri: css('--primary'), warn: css('--warn'), fvgDn: '#f97316', acc: css('--accent'), text: css('--text'), muted: css('--muted'), bg: css('--dk-bg'), panel: css('--panel') });
  readCol();
  // candle style (Indicators → Candles). Black / white: light bodies up, dark bodies down, with one ink for wicks and outlines
  const isLight = () => document.documentElement.dataset.theme === 'light';
  const candleOpts = () => {
    if (U.candles !== 'mono') return { upColor: COL.up, downColor: COL.down, wickUpColor: COL.up, wickDownColor: COL.down, borderVisible: false, priceLineColor: '' };
    const ink = isLight() ? '#131722' : '#d7dbe3';
    return { upColor: isLight() ? '#d9dce1' : '#eef0f4', downColor: isLight() ? '#131722' : '#2a2f3a', wickUpColor: ink, wickDownColor: ink, borderVisible: true, borderUpColor: ink, borderDownColor: ink, priceLineColor: ink };
  };
  // hi: a volume spike (Indicators → Volume → brighter bars), drawn strong
  const volColor = (up, hi) => hi ? (U.candles === 'mono' ? (isLight() ? 'rgba(19,23,34,.72)' : 'rgba(238,240,244,.62)') : hexA(up ? COL.up : COL.down, 0.8)) : (U.candles === 'mono' ? (isLight() ? (up ? 'rgba(19,23,34,.2)' : 'rgba(19,23,34,.42)') : (up ? 'rgba(238,240,244,.32)' : 'rgba(238,240,244,.14)')) : hexA(up ? COL.up : COL.down, 0.35));
  const box = $('[data-chart]');
  const chart = LC.createChart(box, {
    autoSize: true,
    layout: { background: { type: LC.ColorType.Solid, color: COL.bg }, textColor: COL.muted, fontFamily: "'Geist Mono', ui-monospace, Menlo, monospace", fontSize: 11, attributionLogo: false,   // credited by the corner link instead (data-credit), as the licence allows
      panes: { separatorColor: css('--dk-line'), separatorHoverColor: css('--dk-line') } },   // the order-flow panes' dividers
    grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
    crosshair: { mode: LC.CrosshairMode.Normal, vertLine: { style: LC.LineStyle.Dashed, labelBackgroundColor: css('--panel-3') }, horzLine: { style: LC.LineStyle.Dashed, labelBackgroundColor: css('--panel-3') } },
    rightPriceScale: { borderColor: css('--dk-line'), scaleMargins: { top: 0.08, bottom: 0.18 } },
    timeScale: { borderColor: css('--dk-line'), timeVisible: true, secondsVisible: false, rightOffset: 12, barSpacing: 8, minBarSpacing: 1 },
  });
  const cs = chart.addSeries(LC.CandlestickSeries, Object.assign(candleOpts(), { priceLineStyle: LC.LineStyle.Dashed }));
  const vs = chart.addSeries(LC.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
  // the average volume of the last VMA candles, as a line over the bars (Indicators → Volume → average line)
  const VMA = 20, vma = chart.addSeries(LC.LineSeries, { priceScaleId: 'vol', color: 'rgba(160,168,184,.85)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const EMAS = { ema20: [20, '#f5a524'], ema50: [50, '#4f7cff'], ema200: [200, '#c084fc'] };
  const es = {};
  for (const k in EMAS) es[k] = chart.addSeries(LC.LineSeries, { color: EMAS[k][1], lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, visible: !!U[k] });
  const markers = typeof LC.createSeriesMarkers === 'function' ? LC.createSeriesMarkers(cs, []) : null;

  function applyTheme() {
    colSeen = colKey();
    readCol();
    chart.applyOptions({
      layout: { background: { type: LC.ColorType.Solid, color: COL.bg }, textColor: COL.muted, panes: { separatorColor: css('--dk-line'), separatorHoverColor: css('--dk-line') } },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
      crosshair: { vertLine: { labelBackgroundColor: css('--panel-3') }, horzLine: { labelBackgroundColor: css('--panel-3') } },
      rightPriceScale: { borderColor: css('--dk-line') }, timeScale: { borderColor: css('--dk-line') },
    });
    cs.applyOptions(candleOpts());
    if (S.bars.length) volSet();
    setMarkers(); syncLines(); prim.req(); emit('theme');
  }
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  // the colours come from the stylesheets: one that lands after this script (a fresh deploy, a slow network) re-colours
  // the chart when it arrives, not only when the theme button is pressed
  function colKey() { return ['--dk-bg', '--up', '--down', '--muted', '--grid', '--dk-line', '--panel-3', '--primary', '--warn'].map(n => getComputedStyle(document.documentElement).getPropertyValue(n).trim()).join('|'); }
  let colSeen = colKey();
  function themeCheck() { if (colKey() !== colSeen) applyTheme(); }
  document.addEventListener('load', e => { if (e.target && e.target.tagName === 'LINK') themeCheck(); }, true);
  window.addEventListener('load', themeCheck); window.addEventListener('pageshow', themeCheck);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) themeCheck(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(themeCheck, () => {});
  for (const ms of [300, 1200, 3000, 8000]) setTimeout(themeCheck, ms);

  // ------------------------------------------------------------------ state
  const S = { bars: [], key: '', gen: 0,   // key: exchange | coin | timeframe of the candles in bars (U changes first, the candles after they load)
    lastPx: null, marks: {}, rpx: {}, loadingOld: false, noOld: false, ws: null, wsT: null, fellBack: false };
  const R = { on: false, ready: false, clock: 0, buf: [], bufEnd: 0, res: '1m', playing: false, timer: null, busy: false, end: false, step: 'bar', speed: 800, gen: 0, fetching: null, back: [], miss: 0 };   // ready: the rewind has loaded
  let RSI = null;   // the RSI pane (rsiMake, made after the order flow)
  const toC = b => ({ time: b[0] / 1000, open: b[1], high: b[2], low: b[3], close: b[4] });
  // average volume of the VMA candles ending at i (incl) or just before it (a spike is judged against the candles before it)
  const volAvg = (i, incl) => { const e = incl ? i : i - 1, s = e - VMA + 1; if (s < 0 || e >= S.bars.length) return null; let t = 0; for (let j = s; j <= e; j++) t += S.bars[j][5]; return t / VMA; };
  const toV = (b, i) => { const a = U.volHi && i != null ? volAvg(i, false) : null; return { time: b[0] / 1000, value: b[5], color: volColor(b[4] >= b[1], a != null && a > 0 && b[5] >= 2 * a) }; };
  function volSet() {
    vs.setData(U.vol ? S.bars.map(toV) : []);
    const on = U.vol && U.volMa && volOK(), L = [];
    if (on) for (let i = VMA - 1; i < S.bars.length; i++) L.push({ time: S.bars[i][0] / 1000, value: volAvg(i, true) });
    vma.setData(L);
    ofSet();
    if (RSI) RSI.set();
  }
  function volUpd(i) {
    ofUpd(i);
    if (RSI) RSI.upd(i);
    if (!U.vol) return;
    vs.update(toV(S.bars[i], i));
    if (U.volMa && volOK() && i >= VMA - 1) vma.update({ time: S.bars[i][0] / 1000, value: volAvg(i, true) });
  }
  const lastBar = () => S.bars[S.bars.length - 1];
  const nowT = () => R.on ? R.clock : Date.now();

  // ------------------------------------------------------------------ order flow (Indicators → Order flow)
  // Binance's candles split each candle's volume into market buys (orders that bought at the offer: the taker buy volume,
  // kept as bar[7]) and market sells (the rest). Delta = market buys − market sells, one bar per candle in a pane under the
  // chart (bright = at least twice the average size of the OFN candles before). CVD adds the deltas up from the first loaded
  // candle, in a pane of its own: its slope matters, not its level. Absorption: heavy one-sided market orders (delta at least
  // twice that average) on a closed candle that still closed the other way. Bybit and FX candles carry no buy / sell split,
  // so no panes there (the legend says so). Untested: practice, not a signal.
  // ofMake(H): one chart's order flow. H = the chart: { chart, box, bars(), tf(), ex(), sym(), ind() (its ticks: of, cvd, ofAbs),
  // replay(), clock(), now(), legend(), marks(), lift(h) (main chart only: room under the price pane) }
  function ofMake(H) {
    const OFN = 20, OFX = { ok: false, panes: 1, abs: [], get d() { return ofD ? ofD.data().length : 0; }, get c() { return ofC ? ofC.data().length : 0; } };   // read by tests
    let ofD = null, ofC = null, OFS = [];   // the delta and CVD series; OFS[i] = the deltas added up to bar i
    // Bybit charts: Bybit's candles carry no buy / sell split, so the same coin's Binance candles lend theirs (FLOW.m: open
    // time → [volume, market buys], for this coin + timeframe). Live: Binance's kline socket keeps the forming candle's flow;
    // replay: a candle's flow shows only once the replay clock has closed it (the Binance candle is the whole candle).
    const FLOW = { key: '', m: new Map(), from: Infinity, to: -Infinity, ws: null, busy: false, none: false, err: '', errAt: 0 };
    const ofKey = () => H.sym() + '|' + H.tf();
    const ofBorrow = () => H.ex() === 'bybit';
    function ofVB(b) {   // [volume, market buys] of a chart candle, or null
      if (!b) return null;
      if (b[7] != null && isFinite(b[7])) return b[5] > 0 ? [b[5], b[7]] : null;
      if (!ofBorrow() || FLOW.key !== ofKey()) return null;
      const f = FLOW.m.get(b[0]);
      if (!f || !(f[0] > 0) || (H.replay() && b[0] + TF[H.tf()].ms > H.clock())) return null;
      return f;
    }
    const ofDelta = b => { const f = ofVB(b); return f ? 2 * f[1] - f[0] : null; };
    const ofOK = () => H.bars().length > 0 && (H.ex() === 'binance' ? ofDelta(H.bars()[H.bars().length - 1]) != null : ofBorrow() && FLOW.key === ofKey() && FLOW.m.size > 0);
    function flowStop() { if (FLOW.ws) { FLOW.ws.close(); FLOW.ws = null; } }
    async function flowLoad() {   // Binance flow for the Bybit chart's candles (and, live, Binance's socket for the newest)
      if (!H.ind().of || !ofBorrow() || !H.bars().length) { flowStop(); return; }
      const key = ofKey(), ms = TF[H.tf()].ms;
      if (FLOW.key !== key) { flowStop(); Object.assign(FLOW, { key, m: new Map(), from: Infinity, to: -Infinity, none: false, err: '', errAt: 0 }); }
      if (H.replay()) flowStop();
      if (FLOW.none || Date.now() - FLOW.errAt < 30000) return;
      let L;
      try { L = await symList('binance'); } catch (e) { FLOW.err = e.message || 'no answer'; FLOW.errAt = Date.now(); H.legend(); return; }
      if (FLOW.key !== key || !ofBorrow() || !H.ind().of) return;
      if (!L.some(s => s.s === H.sym())) { FLOW.none = true; ofSet(); H.legend(); return; }
      if (FLOW.busy || !H.bars().length) return;
      const first = H.bars()[0][0], lastT = H.bars()[H.bars().length - 1][0];
      if (!H.replay() && !FLOW.ws) {   // live: Binance's socket for the forming candle; the newest few are fetched again
        if (FLOW.to > -Infinity) FLOW.to = Math.min(FLOW.to, lastT - 3 * ms);
        try {
          FLOW.ws = EX.binance.stream(H.sym(), H.tf(), k => {
            if (FLOW.key !== key || H.replay() || !ofBorrow() || k[7] == null) return;
            FLOW.m.set(k[0], [k[5], k[7]]);
            let i = H.bars().length - 1; while (i > 0 && H.bars()[i][0] > k[0]) i--;
            if (i >= 0 && H.bars()[i][0] === k[0]) for (let j = i; j < H.bars().length; j++) ofUpd(j);
          }, {});
        } catch (e) { FLOW.ws = null; }
      }
      const end = H.replay() ? Math.min(floorTo(Date.now(), MIN) + ms, H.clock() + 300 * ms) : lastT + ms;
      // empty or upside-down ranges are skipped: while a replay rewinds the chart still holds live candles (first > end), and
      // fetching nothing then redrawing (ofSet → flowLoad) looped forever on settled promises and froze the tab
      const need = (FLOW.to < FLOW.from ? [[first, end]] : [[first, FLOW.from], [FLOW.to, end]]).filter(r => r[0] < r[1]);
      if (!need.length) return;
      FLOW.busy = true;
      try {
        for (const [a, z] of need) {
          const ks = await fetchRange(H.sym(), H.tf(), a, z, 'binance');
          if (FLOW.key !== key) return;
          for (const k of ks) if (k[7] != null) FLOW.m.set(k[0], [k[5], k[7]]);
          FLOW.from = Math.min(FLOW.from, a); FLOW.to = Math.max(FLOW.to, z);
        }
        FLOW.err = '';
      } catch (e) { FLOW.err = e.message || 'no answer'; FLOW.errAt = Date.now(); H.legend(); return; } finally { FLOW.busy = false; }
      if (FLOW.key === key && H.ind().of && ofBorrow()) { ofSet(); H.legend(); }
    }
    const ofCvdCol = () => isLight() ? '#0284c7' : '#38bdf8';
    const fd = v => { const a = Math.abs(v); return (v < 0 ? '−' : '+') + (a >= 1e3 ? fv(a) : a >= 100 ? a.toFixed(0) : a >= 1 ? a.toFixed(1) : a.toFixed(3)); };
    function ofAvg(i) {   // the average size (|delta|) of the OFN candles before bar i
      let s = 0, n = 0;
      for (let j = Math.max(0, i - OFN); j < i; j++) { const d = ofDelta(H.bars()[j]); if (d != null) { s += Math.abs(d); n++; } }
      return n >= OFN ? s / n : null;
    }
    function ofPt(i) {
      const b = H.bars()[i], d = ofDelta(b), t = b[0] / 1000;
      if (d == null) return { time: t };
      const a = ofAvg(i), hi = a != null && a > 0 && Math.abs(d) >= 2 * a;
      return { time: t, value: d, color: hexA(d >= 0 ? COL.up : COL.down, hi ? 0.9 : 0.42) };
    }
    // Numbers (sub-option): each candle's volume, delta and delta % (delta as a share of its volume: how one-sided it was) as
    // a strip of cells at the bottom of the delta pane, like an order-flow platform's bid / ask strip; the cell's colour = its
    // size against the biggest in view. Text once a candle is wide enough for it (zoom in); 2 rows when the pane is short.
    const NUMX = { rows: 0, cells: 0, text: 0 };   // what the strip drew last (tests)
    const numFmt = v => { const a = Math.abs(v), k = (x, u) => (x >= 10 ? x.toFixed(0) : x.toFixed(1)) + u; return a >= 1e9 ? k(a / 1e9, 'B') : a >= 1e6 ? k(a / 1e6, 'M') : a >= 1e3 ? k(a / 1e3, 'K') : a >= 100 ? a.toFixed(0) : a >= 1 ? a.toFixed(1) : a.toFixed(2); };   // ≤ 5 characters: fits a zoomed-in candle
    function numDraw(g, W, PH) {
      NUMX.rows = 0; NUMX.cells = 0; NUMX.text = 0;
      if (!H.ind().ofNum || !ofD) return;
      const ts = H.chart.timeScale(), vr = ts.getVisibleLogicalRange(), B = H.bars(); if (!vr || !B.length) return;
      const i0 = Math.max(0, Math.floor(vr.from)), i1 = Math.min(B.length - 1, Math.ceil(vr.to));
      const xa = ts.logicalToCoordinate(i0), xb = ts.logicalToCoordinate(i0 + 1), sp = xa != null && xb != null ? Math.abs(xb - xa) : 6;
      let mv = 0, md = 0;
      for (let i = i0; i <= i1; i++) { const f = ofVB(B[i]); if (!f) continue; if (f[0] > mv) mv = f[0]; const d = Math.abs(2 * f[1] - f[0]); if (d > md) md = d; }
      if (!(mv > 0)) return;
      const n = PH >= 104 ? 3 : 2, rh = Math.max(11, Math.min(15, Math.floor(PH * 0.45 / n))), yB = PH - 2, cw = Math.max(1, sp - (sp > 6 ? 1 : 0));
      g.font = `600 ${rh >= 14 ? 9.5 : 8.5}px "Geist Mono", ui-monospace, monospace`; g.textAlign = 'center'; g.textBaseline = 'middle';
      NUMX.rows = n;
      for (let i = i0; i <= i1; i++) {
        const f = ofVB(B[i]), x = ts.logicalToCoordinate(i); if (!f || x == null) continue;
        const v = f[0], d = 2 * f[1] - f[0], dp = v > 0 ? d / v * 100 : 0, xl = x - cw / 2;
        const cells = [[hexA(COL.muted, 0.1 + 0.45 * v / mv), numFmt(v)], [hexA(d >= 0 ? COL.up : COL.down, 0.12 + 0.68 * Math.abs(d) / (md || 1)), (d >= 0 ? '+' : '−') + numFmt(d)], [hexA(dp >= 0 ? COL.up : COL.down, 0.1 + 0.6 * Math.min(1, Math.abs(dp) / 60)), (dp >= 0 ? '+' : '−') + Math.abs(dp).toFixed(0) + '%']].slice(0, n);
        cells.forEach(([bg, txt], r) => {
          const y = yB - (n - r) * rh; g.fillStyle = bg; g.fillRect(xl, y, cw, rh - 1); NUMX.cells++;
          if (sp >= 24) {
            let fit = g.measureText(txt).width <= cw - 3; const f0 = g.font;
            if (!fit) { g.font = '600 7.5px "Geist Mono", ui-monospace, monospace'; fit = g.measureText(txt).width <= cw - 2; }   // a 5-character number on a narrow candle
            if (fit) { g.fillStyle = COL.text; g.fillText(txt, x, y + (rh - 1) / 2 + 0.5); NUMX.text++; }
            g.font = f0;
          }
        });
      }
      g.textAlign = 'left'; g.font = '600 8.5px "Geist Mono", ui-monospace, monospace';   // what each row is, at the left
      ['Vol', 'Δ', 'Δ%'].slice(0, n).forEach((t, r) => { const y = yB - (n - r) * rh; g.fillStyle = hexA(COL.bg.length === 7 ? COL.bg : '#0b0e14', 0.85); g.fillRect(2, y + 1, 20, rh - 3); g.fillStyle = COL.muted; g.fillText(t, 4, y + (rh - 1) / 2 + 0.5); });
    }
    const NUMP = { _p: null, attached(p) { this._p = p; }, detached() { this._p = null; }, updateAllViews() { /* drawn from state */ },
      paneViews() { return NUMV; } };
    const NUMV = [{ zOrder: () => 'top', renderer: () => ({ draw: target => target.useMediaCoordinateSpace(sc => { sc.context.save(); try { numDraw(sc.context, sc.mediaSize.width, sc.mediaSize.height); } finally { sc.context.restore(); } }) }) }];
    function numMargins() { if (ofD) ofD.priceScale().applyOptions({ scaleMargins: H.ind().ofNum ? { top: 0.08, bottom: 0.48 } : { top: 0.2, bottom: 0.1 } }); }
    function ofPanes() {
      const on = !!H.ind().of && ofOK(), wantC = on && !!H.ind().cvd;
      if (!!ofD === on && !!ofC === wantC) return;
      if (ofC) { H.chart.removeSeries(ofC); ofC = null; }
      if (ofD) { H.chart.removeSeries(ofD); ofD = null; }
      for (let i = H.chart.panes().length - 1; i > 0; i--) if (!H.chart.panes()[i].getSeries().length) H.chart.removePane(i);
      if (on) { ofD = H.chart.addSeries(LC.HistogramSeries, { priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false, base: 0 }, 1); ofD.attachPrimitive(NUMP); }
      if (wantC) ofC = H.chart.addSeries(LC.LineSeries, { color: ofCvdCol(), lineWidth: 2, priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }, 2);
      if (H.layout) H.layout(); else { const P = H.chart.panes(); for (let i = 0; i < P.length; i++) P[i].setStretchFactor(i ? (phone() ? 0.22 : 0.2) : 1); }
      requestAnimationFrame(ofLift);
    }
    // the height of the order-flow panes under the price pane (--ofh): the phone's on-chart Buy / Sell bar and pencil button
    // sit above them, at the bottom of the price pane, as they do without them. The panes get their size on the next frame.
    function ofLift() {
      if (!H.lift) return;
      let h = 0;
      if (H.chart.panes().length > 1) { try { h = Math.max(0, H.box.clientHeight - H.chart.timeScale().height() - H.chart.panes()[0].getHeight()); } catch (e) { h = 0; } }
      if (H.lift) H.lift(Math.round(h));
    }
    if (H.lift) window.addEventListener('resize', () => requestAnimationFrame(ofLift));
    function ofSet() {
      if (H.ind().of && ofBorrow()) flowLoad(); else flowStop();
      ofPanes();
      numMargins();
      OFS = []; let c = 0;
      for (const b of H.bars()) { const d = ofDelta(b); if (d != null) c += d; OFS.push(c); }
      if (ofD) ofD.setData(H.bars().map((b, i) => ofPt(i)));
      if (ofC) { ofC.applyOptions({ color: ofCvdCol() }); ofC.setData(H.bars().map((b, i) => ofDelta(b) != null ? { time: b[0] / 1000, value: OFS[i] } : { time: b[0] / 1000 })); }
      OFX.ok = ofOK(); OFX.panes = H.chart.panes().length;
      if ((H.ind().of && H.ind().ofAbs) || OFX.abs.length) H.marks();
    }
    function ofUpd(i) {
      if (!ofD && !ofC && !(H.ind().of && H.ind().ofAbs)) return;
      if (ofBorrow() && H.replay() && FLOW.key === ofKey() && H.clock() + 50 * TF[H.tf()].ms > FLOW.to && FLOW.to < Date.now() - TF[H.tf()].ms) flowLoad();   // replay: Binance flow further ahead
      if (!ofOK()) { if (ofD || ofC) ofSet(); return; }   // no flow here (FX, a coin Binance doesn't list, still loading)
      if (i > OFS.length) { ofSet(); return; }
      const b = H.bars()[i], d = ofDelta(b), grew = i === OFS.length;
      OFS.length = i; OFS.push((i > 0 ? OFS[i - 1] : 0) + (d || 0));
      if (ofD) ofD.update(ofPt(i));
      if (ofC) ofC.update(d != null ? { time: b[0] / 1000, value: OFS[i] } : { time: b[0] / 1000 });
      if (H.ind().of && H.ind().ofAbs && (grew || H.replay())) H.marks();
    }
    function ofAbs() {   // [{ t, side }]: side 1 = market sells soaked up (▲), −1 = market buys soaked up (▼); closed candles only
      const out = []; if (!H.ind().of || !H.ind().ofAbs || !ofOK()) return out;
      const ms = TF[H.tf()].ms, now = H.now();
      for (let i = OFN; i < H.bars().length; i++) {
        const b = H.bars()[i]; if (b[0] + ms > now) break;
        const d = ofDelta(b), a = ofAvg(i);
        if (d == null || a == null || a <= 0 || Math.abs(d) < 2 * a) continue;
        if (d > 0 && b[4] < b[1]) out.push({ t: b[0], side: -1 }); else if (d < 0 && b[4] > b[1]) out.push({ t: b[0], side: 1 });
      }
      return out;
    }
    function ofLegend(b) {   // the candle's order flow for the legend (or why there is none)
      let l2 = '';
      if (H.ind().of) {   // order flow of this candle (Binance's own; on a Bybit chart the same coin's Binance candles)
        const f = ofVB(b), d = f ? 2 * f[1] - f[0] : null, bi = d != null ? H.bars().indexOf(b) : -1, lent = d != null && b[7] == null;
        if (d != null) l2 += `<span title="Order flow of this candle: market buys minus market sells (delta) and the share of its volume that was market buying${H.ind().cvd ? '; CVD = the deltas added up from the first loaded candle (read its slope, not its level)' : ''}">Δ <b class="${d >= 0 ? 'up' : 'down'}">${fd(d)}</b> · buy <b>${(f[1] / f[0] * 100).toFixed(0)}%</b>${H.ind().cvd && bi >= 0 && OFS[bi] != null ? ` · CVD <b>${fd(OFS[bi])}</b>` : ''}${lent ? ' <em title="This chart shows Bybit prices. Bybit’s candles don’t record which trades were market buys and which were market sells, so the order flow comes from the same coin on Binance futures, the biggest futures market. The volume bars are still Bybit’s.">Binance flow</em>' : ''}</span>`;
        else if (H.ex() === 'fx' && FXSTK[H.sym()]) l2 += `<span title="The stock candles have each candle's volume but not which trades were market buys and which were market sells. ${FXSTK[H.sym()]} on Binance (the 24/7 perpetual of the same stock) has order flow from its 2026 listing.">Order flow: <b class="warn">not for ${esc(H.sym())}</b> · try ${FXSTK[H.sym()]}</span>`;
        else if (H.ex() === 'fx' && FXIDX[H.sym()]) l2 += `<span title="The free CME data has each candle's volume but not which trades were market buys and which were market sells. ${IDX[H.sym()].perp ? `For order flow on the ${IDX[H.sym()].name}, open ${IDX[H.sym()].perp} on Binance (it moves with it).` : ''}">Order flow: <b class="warn">not for ${esc(H.sym())}</b>${IDX[H.sym()].perp ? ' · try ' + IDX[H.sym()].perp : ''}</span>`;
        else if (H.ex() === 'fx') l2 += '<span title="Spot FX has no shared record of trades, so nobody can count its market buys and sells. The main USD pairs show their CME future’s volume (volume bars and the volume profile), but that volume has no buy / sell split either.">Order flow: <b class="warn">not for FX</b></span>';
        else if (ofBorrow() && FLOW.none) l2 += `<span title="Bybit’s candles don’t record market buys and sells, and this coin has no Binance futures market to borrow them from.">Order flow: <b class="warn">${esc(mktName(H.sym()))} is not on Binance futures</b></span>`;
        else if (ofBorrow() && FLOW.err && !ofOK()) l2 += `<span title="${esc(FLOW.err)}">Order flow: <b class="warn">Binance did not answer</b> (tries again in 30 s)</span>`;
        else if (ofBorrow() && !ofOK()) l2 += '<span>Order flow: loading Binance…</span>';
        else if (ofOK()) l2 += `<span title="${H.replay() && b[0] + TF[H.tf()].ms > H.clock() ? 'In replay, a candle’s order flow shows once the candle has closed.' : 'No order flow for this candle.'}">Δ <b>—</b></span>`;
      }
      return l2;
    }
    return { series: () => [ofD, ofC], X: OFX, NUMX, FLOW, vb: ofVB, delta: ofDelta, ok: ofOK, borrow: ofBorrow, set: ofSet, upd: ofUpd, abs: ofAbs, flowLoad, flowStop, lift: ofLift, sums: () => OFS, legend: ofLegend };
  }

  // ------------------------------------------------------------------ RSI (Indicators → RSI)
  // Relative Strength Index, 14 candles, Wilder's smoothing, on the chart's closes, in a pane of its own (0–100, dashed lines
  // at 70 / 50 / 30). The forming candle's value moves with its close; in a replay only the candles shown so far count.
  // paneLayout(chart, series): the panes under the price pane in a fixed order (order flow delta, CVD, RSI), empty ones removed.
  function paneLayout(ch, list) {
    const L = list.filter(Boolean);
    L.forEach((s, k) => { try { if (s.getPane().paneIndex() !== k + 1) s.moveToPane(k + 1); } catch (e) { /* the pane comes back on the next layout */ } });
    for (let i = ch.panes().length - 1; i > 0; i--) if (!ch.panes()[i].getSeries().length) ch.removePane(i);
    const P = ch.panes(); for (let i = 0; i < P.length; i++) P[i].setStretchFactor(i ? (phone() ? 0.22 : 0.2) : 1);
  }
  // rsiMake(H): one chart's RSI. H = { chart, bars(), ind() (its tick: rsi), legend(), layout() }
  function rsiMake(H) {
    const N = 14, X = { N, get n() { return rs ? rs.data().filter(p => p.value != null).length : 0; }, get on() { return !!rs; }, vals: [] };
    let rs = null, AG = [], AL = [], V = [];   // Wilder's average gain / loss and the RSI of each candle (null for the first N)
    const col = () => isLight() ? '#7c3aed' : '#a78bfa';
    function pane() {
      const on = !!H.ind().rsi && H.bars().length > N;
      if (!!rs === on) return;
      if (rs) { H.chart.removeSeries(rs); rs = null; }
      if (on) {
        rs = H.chart.addSeries(LC.LineSeries, { color: col(), lineWidth: 2, priceFormat: { type: 'price', precision: 1, minMove: 0.1 }, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false,
          autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) }, H.chart.panes().length);
        for (const [p, c] of [[70, 'rgba(239,68,68,.55)'], [50, 'rgba(128,128,128,.35)'], [30, 'rgba(34,197,94,.55)']]) rs.createPriceLine({ price: p, color: c, lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
      }
      H.layout();
    }
    function calc(from) {   // recompute candles from..end (the ones before keep their values)
      const B = H.bars(), n = B.length;
      from = Math.max(0, Math.min(from, V.length));
      AG.length = from; AL.length = from; V.length = from;
      for (let i = from; i < n; i++) {
        let ag = null, al = null;
        if (i === N) { let g = 0, l = 0; for (let j = 1; j <= N; j++) { const d = B[j][4] - B[j - 1][4]; if (d > 0) g += d; else l -= d; } ag = g / N; al = l / N; }
        else if (i > N && AG[i - 1] != null) { const d = B[i][4] - B[i - 1][4]; ag = (AG[i - 1] * (N - 1) + (d > 0 ? d : 0)) / N; al = (AL[i - 1] * (N - 1) + (d < 0 ? -d : 0)) / N; }
        AG.push(ag); AL.push(al);
        V.push(ag == null ? null : al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al));
      }
      X.vals = V;
    }
    const pt = i => { const b = H.bars()[i]; return V[i] == null ? { time: b[0] / 1000 } : { time: b[0] / 1000, value: V[i] }; };
    function set() {
      pane(); calc(0);
      if (rs) { rs.applyOptions({ color: col() }); rs.setData(H.bars().map((b, i) => pt(i))); }
    }
    function upd(i) {
      if (!H.ind().rsi) { if (rs) set(); return; }
      if (!rs || i > V.length || i < V.length - 1) { set(); return; }   // a gap or an older candle changed: all again
      calc(i); rs.update(pt(i));
    }
    function legend(b) {
      if (!H.ind().rsi) return '';
      const i = H.bars().indexOf(b), v = i >= 0 ? V[i] : null;
      if (v == null) return '<span title="RSI needs ' + (N + 1) + ' candles.">RSI ' + N + ' <b>—</b></span>';
      const z = v >= 70 ? ' class="down"' : v <= 30 ? ' class="up"' : '';
      return `<span title="RSI (Relative Strength Index, 14 candles, Wilder's smoothing): the size of the recent up-closes against the down-closes, from 0 to 100, as a line in a pane under the chart. Above 70 = stretched up (“overbought”), below 30 = stretched down (“oversold”), 50 = balanced. A reading of the move, not a signal on its own: a stretched RSI can stay stretched in a strong move.">RSI ${N} <b${z}>${v.toFixed(1)}</b>${v >= 70 ? ' overbought' : v <= 30 ? ' oversold' : ''}</span>`;
    }
    return { X, set, upd, legend, series: () => [rs] };
  }
  function mainLayout() { paneLayout(chart, OF.series().concat(RSI ? RSI.series() : [])); requestAnimationFrame(OF.lift); }
  const OF = ofMake({ chart, box, bars: () => S.bars, tf: () => U.tf, ex: () => U.ex, sym: () => U.sym, ind: () => U, replay: () => R.on, clock: () => R.clock, now: () => nowT(),
    legend: () => legend(), marks: () => setMarkers(), lift: h => root.style.setProperty('--ofh', h + 'px'), layout: () => mainLayout() });
  RSI = rsiMake({ chart, bars: () => S.bars, ind: () => U, legend: () => legend(), layout: () => mainLayout() });
  const OFX = OF.X, FLOW = OF.FLOW, ofVB = OF.vb, ofDelta = OF.delta, ofOK = OF.ok, ofBorrow = OF.borrow, ofSet = OF.set, ofUpd = OF.upd, ofAbs = OF.abs, flowLoad = OF.flowLoad, ofLift = OF.lift;

  // ------------------------------------------------------------------ big trades (Indicators → Big trades)
  // The exchange's live trades drawn as circles where they traded: green = a market buy (lifted the offer), red = a market
  // sell (hit the bid), circle area ∝ the order's $ size. Fills with the same millisecond and side are one order (Binance's
  // aggTrade already joins one order's fills at one price; a sweep through several prices arrives as several), placed at
  // its average price. Size filter: Auto = about BT_RATE orders an hour, at most BT_CANDLE a candle (15m: 16 an hour, 1H: 4,
  // so a candle doesn't drown in circles) — the size the biggest orders reach — or a fixed $ amount. Today: the exchanges' live APIs hand out only a short trade history (Binance: the last few
  // thousand trades, Bybit: the last 1000), so today's circles start a little before the chart opened and fill in live.
  // Past days (and replay): the exchange's daily trade file, below. Binance / Bybit charts; not FX (no shared trades).
  // btMake(H): one chart's big trades. H = the chart: { chart, bars(), tf(), ex(), sym(), ind() (bt, btMin), replay(), clock(),
  // now(), req(), legend(), hover() (pointer {x, y} or null), t2l(t), p2y(p), exName(), fp(v) }. The fill-back budget BTB is per chart.
  const BTB = { pages: 100, ms: 1500 };   // the Binance fill-back: pages a chart, ms between pages (on the viewer's own connection)
  function btMake(H) {
    const BT_RATE = 40, BT_CANDLE = 4, BT_PAGES = 8, BT_KEEP = 20000;
    const btRate = () => Math.min(BT_RATE, BT_CANDLE * HOUR / TF[H.tf()].ms);   // Auto: orders an hour on this timeframe
    const BT = { key: '', on: false, list: [], st: [], su: [], since: null, ws: null, ping: null, timer: null, ft: null, rq: null, retry: null, pend: null, auto: 0, err: '', loading: false, gen: 0, buf: null, noFloor: false, heard: 0, first: null };
    let BTHIT = [];   // circles drawn last frame [x, y, r, order] (hover read-out)
    const btKey = () => H.ex() + '|' + H.sym();
    const btWant = () => !!H.ind().bt && !H.replay() && (H.ex() === 'binance' || H.ex() === 'bybit');
    const btFixed = () => H.ind().btMin && H.ind().btMin !== 'auto' ? +H.ind().btMin : 0;
    const btThr = () => btFixed() || (BT.autoTf !== H.tf() && BT.on && !BT.loading ? (btAuto(), BT.auto) : BT.auto);
    const btFloor = () => BT.noFloor ? 0 : 0.3 * Math.min(BT.auto || 5e4, btFixed() || Infinity, 5e4);   // orders kept for drawing
    const fusd = v => v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k' : '$' + v.toFixed(0);
    const tsec = t => new Date(t).toISOString().slice(11, 19);
    function btStop() {
      BT.gen++;
      if (BT.ws) { BT.ws.onclose = null; try { BT.ws.close(); } catch (e) { /* closed */ } BT.ws = null; }
      for (const k of ['ping', 'timer']) { clearInterval(BT[k]); BT[k] = null; }
      for (const k of ['ft', 'rq', 'retry']) { clearTimeout(BT[k]); BT[k] = null; }
      BT.on = false; BT.bf = '';
    }
    function btSet() {   // follows the toggle, the coin, the exchange and replay
      btHistSoon();
      if (!btWant()) { if (BT.on || BT.ws) btStop(); BTHIT = []; H.req(); return; }
      if (BT.on && BT.key === btKey()) return;
      btStart();
    }
    function btOrder(t, p, q, s) {   // one fill, in time order → orders
      const P = BT.pend;
      if (P && P.t === t && P.s === s) { P.q += q; P.v += p * q; return; }
      const L = BT.last;   // written out already (the 300 ms timer; Binance sends a millisecond's fills up to ~180 ms apart) but the same millisecond + side: still that order
      if (!P && L && L.t === t && L.s === s) {
        L.q += q; L.usd += p * q; L.p = L.usd / L.q;
        if (BT.st[BT.st.length - 1] === L.t) BT.su[BT.su.length - 1] = L.usd;
        if (!L.kept && L.usd >= btFloor()) { L.kept = true; BT.list.push(L); }
        if (!BT.buf && L.usd >= btThr()) btDraw();
        return;
      }
      btFlush(); BT.pend = { t, s, q, v: p * q };
    }
    function btFlush() {
      const P = BT.pend; if (!P) return; BT.pend = null;
      const o = { t: P.t, p: P.v / P.q, q: P.q, usd: P.v, s: P.s, kept: false };
      BT.st.push(o.t); BT.su.push(o.usd); BT.last = o;
      if (o.usd >= btFloor()) { o.kept = true; BT.list.push(o); if (BT.list.length > BT_KEEP) { BT.list.splice(0, BT.list.length - BT_KEEP); if (BT.since) BT.since = Math.max(BT.since, BT.list[0].t); } if (!BT.buf && o.usd >= btThr()) btDraw(); }
    }
    function btDraw() { if (BT.rq) return; BT.rq = setTimeout(() => { BT.rq = null; H.req(); if (H.hover()) H.legend(); }, 250); }
    function btAuto() {   // Auto size: the (K+1)th biggest order of the last hour, K = btRate() an hour of what we have
      const now = Date.now(), from = now - HOUR; BT.autoTf = H.tf();
      let k0 = 0; while (k0 < BT.st.length && BT.st[k0] < from) k0++;
      if (k0) { BT.st.splice(0, k0); BT.su.splice(0, k0); }
      const span = Math.max(MIN, now - Math.max(BT.since || now, from)), K = Math.max(3, Math.round(btRate() * span / HOUR));
      const top = [];   // the K + 1 biggest, ascending
      for (const v of BT.su) {
        if (top.length > K && v <= top[0]) continue;
        let lo = 0, hi = top.length; while (lo < hi) { const m = (lo + hi) >> 1; if (top[m] < v) lo = m + 1; else hi = m; }
        top.splice(lo, 0, v); if (top.length > K + 1) top.shift();
      }
      BT.auto = top.length ? top[0] : 0;
      const f = btFloor(); if (BT.list.length && BT.list[0].usd < f) BT.list = BT.list.filter(o => o.usd >= f);
    }
    async function btHistory(ex, sym) {   // the trades the exchange still hands out, oldest first: [t, price, qty, side, id]
      if (ex === 'bybit') {
        const d = await getJSON('https://api.bybit.com/v5/market/recent-trade?category=linear&symbol=' + sym + '&limit=1000');
        if (d.retCode !== 0) throw new Error(d.retMsg || 'Bybit error');
        return d.result.list.map(x => [+x.time, +x.price, +x.size, x.side === 'Buy' ? 1 : -1, x.execId]).sort((a, b) => a[0] - b[0]);
      }
      let out = [], from = null;
      for (let i = 0; i < BT_PAGES; i++) {   // pages of 1000, newest first (each costs Binance weight 20)
        const d = await getJSON('https://fapi.binance.com/fapi/v1/aggTrades?symbol=' + sym + '&limit=1000' + (from != null ? '&fromId=' + from : ''));
        if (!Array.isArray(d) || !d.length) break;
        out = d.map(x => [x.T, +x.p, +x.q, x.m ? -1 : 1, x.a]).concat(out);
        if (d[0].a <= 0 || Date.now() - d[0].T > 2 * HOUR) break;
        from = Math.max(0, d[0].a - 1000);
      }
      return out;
    }
    function btSock(g, ex, sym) {
      let ws;
      try { ws = new WebSocket(ex === 'bybit' ? 'wss://stream.bybit.com/v5/public/linear' : 'wss://fstream.binance.com/market/ws/' + sym.toLowerCase() + '@aggTrade'); } catch (e) { return; }
      BT.ws = ws;
      const take = f => { if (g !== BT.gen) return; BT.heard = Date.now(); if (BT.first) { const r = BT.first; BT.first = null; r(); } if (BT.buf) { BT.buf.push(f); return; } btOrder(f[0], f[1], f[2], f[3]); clearTimeout(BT.ft); BT.ft = setTimeout(btFlush, 300); };
      if (ex === 'bybit') {
        ws.onopen = () => { try { ws.send(JSON.stringify({ op: 'subscribe', args: ['publicTrade.' + sym] })); } catch (e) { /* closed */ } BT.ping = setInterval(() => { try { ws.send('{"op":"ping"}'); } catch (e) { /* closed */ } }, 20000); };
        ws.onmessage = m => { try { const d = JSON.parse(m.data); if (d.topic && d.data) for (const x of d.data) take([+x.T, +x.p, +x.v, x.S === 'Buy' ? 1 : -1, x.i]); } catch (e) { /* skip */ } };
      } else ws.onmessage = m => { try { const x = JSON.parse(m.data); if (x.e === 'aggTrade') take([x.T, +x.p, +x.q, x.m ? -1 : 1, x.a]); } catch (e) { /* skip */ } };
      ws.onclose = () => {   // lost: start again in a few seconds (fresh history covers the hole)
        if (g !== BT.gen) return;
        BT.ws = null; clearInterval(BT.ping); BT.ping = null; BT.on = false;
        BT.retry = setTimeout(() => { if (g === BT.gen) btSet(); }, 3000);
      };
    }
    async function btStart() {
      btStop();
      const g = ++BT.gen, ex = H.ex(), sym = H.sym();
      Object.assign(BT, { key: btKey(), on: true, list: [], st: [], su: [], since: null, pend: null, auto: 0, err: '', loading: true, buf: [], noFloor: true, heard: 0, carry: [], firstId: 0, bf: '', bfn: 0, last: null });
      BTHIT = []; H.legend();
      // the history is fetched once the socket has sent its first trade (or after 4 s), so the two overlap: no trades lost
      // between them; the overlap is dropped by trade id (Binance's aggregate ids run in order; Bybit's by time + id)
      const first = new Promise(r => { BT.first = r; setTimeout(r, 4000); });
      btSock(g, ex, sym);
      await first; BT.first = null;
      if (g !== BT.gen) return;
      let fills = [];
      try { fills = await btHistory(ex, sym); } catch (e) { if (g === BT.gen) BT.err = e.message || 'no answer'; }
      if (g !== BT.gen) return;
      // Binance: the oldest millisecond waits (BT.carry), so the fill-back can join it with the fills just before it
      let c0 = 0;
      if (ex === 'binance' && fills.length) { while (c0 < fills.length && fills[c0][0] === fills[0][0]) c0++; if (c0 === fills.length) c0 = 0; }
      BT.carry = fills.slice(0, c0); BT.firstId = ex === 'binance' && fills.length ? fills[0][4] : 0;
      for (const f of fills.slice(c0)) btOrder(f[0], f[1], f[2], f[3]);
      const lastT = fills.length ? fills[fills.length - 1][0] : -Infinity, lastId = fills.length ? fills[fills.length - 1][4] : -Infinity, ids = new Set(fills.filter(f => f[0] === lastT).map(f => String(f[4])));
      for (const f of BT.buf) if (ex === 'binance' ? f[4] > lastId : f[0] > lastT || (f[0] === lastT && !ids.has(String(f[4])))) btOrder(f[0], f[1], f[2], f[3]);   // the socket's, past the history
      BT.since = fills.length > c0 ? fills[c0][0] : Date.now();
      BT.buf = null; btFlush(); BT.noFloor = false; BT.loading = false; btAuto();
      BT.timer = setInterval(() => { if (g === BT.gen) { btAuto(); H.req(); H.legend(); } }, 20000);
      H.req(); H.legend();
      if (ex === 'binance' && BT.firstId > 0) btBackfill(g, sym);
    }
    // Binance fill-back: the hours before the chart opened, newest first, slowly (REST weight 20 a page, on the viewer's own
    // connection), until 00:00 UTC (00:00 the day before while yesterday's file isn't loaded); not when our server's recording
    // already reaches back past the desk's own trades (it covers that part); at most BTB.pages a chart
    const btSleep = ms => new Promise(r => setTimeout(r, ms));
    async function btBackfill(g, sym) {
      const day0 = Math.floor(Date.now() / DAY) * DAY;
      for (let i = 0; i < 40 && g === BT.gen; i++) { const e = BTD.key === BT.key && BTD.days.get(day0); if (!btHistOK() || (e && e.st !== 'load')) break; await btSleep(500); }   // where the recording starts, first
      let n = 0;
      while (g === BT.gen) {
        const e = BTD.key === BT.key ? BTD.days.get(day0) : null, y = BTD.key === BT.key ? BTD.days.get(day0 - DAY) : null;
        const floorT = y && y.st === 'ok' && !y.rec ? day0 : day0 - DAY, recFrom = e && e.st === 'ok' && e.rec && e.from != null ? e.from : Infinity;
        if (recFrom <= BT.since || !(BT.since > floorT) || n >= BTB.pages || BT.list.length >= BT_KEEP || !(BT.firstId > 0)) break;
        if (BT.bf !== 'run') { BT.bf = 'run'; H.legend(); }
        await btSleep(n ? BTB.ms : 200);
        if (g !== BT.gen) return;
        let d;
        try { d = await getJSON('https://fapi.binance.com/fapi/v1/aggTrades?symbol=' + sym + '&limit=1000&fromId=' + Math.max(0, BT.firstId - 1000)); } catch (err) { BT.bfErr = err.message; break; }
        if (g !== BT.gen) return;
        const fills = (Array.isArray(d) ? d : []).filter(x => x.a < BT.firstId).map(x => [x.T, +x.p, +x.q, x.m ? -1 : 1, x.a]);
        if (!fills.length) break;
        btPrepend(fills); n++;
        H.req(); H.legend();
      }
      if (g === BT.gen) { BT.bf = ''; BT.bfn = n; H.legend(); }
    }
    function btJoin(fills) {   // fills (time order) → orders, as btOrder / btFlush do
      const out = []; let P = null;
      for (const [t, p, q, s] of fills) { if (P && P.t === t && P.s === s) { P.q += q; P.v += p * q; continue; } if (P) out.push(P); P = { t, s, q, v: p * q }; }
      if (P) out.push(P);
      return out.map(o => ({ t: o.t, p: o.v / o.q, q: o.q, usd: o.v, s: o.s }));
    }
    function btPrepend(fills) {   // older fills (time order) in front of what we have; their oldest millisecond waits for the next page
      const all = fills.concat(BT.carry); BT.firstId = fills[0][4];
      let c = 0; while (c < all.length && all[c][0] === all[0][0]) c++;
      if (c === all.length) { BT.carry = all; return; }
      BT.carry = all.slice(0, c);
      const orders = btJoin(all.slice(c)), floor = btFloor(), hr = Date.now() - HOUR, recent = orders.filter(o => o.t >= hr);
      BT.list = orders.filter(o => o.usd >= floor).concat(BT.list);
      if (recent.length) { BT.st = recent.map(o => o.t).concat(BT.st); BT.su = recent.map(o => o.usd).concat(BT.su); }   // Auto counts the last hour
      BT.since = all[c][0];
    }
    // Past days: the exchange's daily trade file (published the next day), turned into big orders by our server
    // (/api/site/bigtrades, site/bigtrades.js): every order of at least min(the day's auto size, $50k); the day's auto size =
    // about BT_RATE orders an hour over that whole day. Loaded for the newest BTD_VIEW days in view (one at a time, 1H charts
    // and below), in replay too, where only orders before the replay clock show. Today (and yesterday until its file is out):
    // our server's recording of the coin (rec: it starts when someone opens the coin), drawn up to where the desk's own live
    // trades begin; Binance charts also fill back the hours before the chart opened, slowly (btBackfill).
    const BTD_VIEW = 6, BTD_KEEP = 10;   // days loaded for one view · days kept in memory (a BTC day can hold 50k orders)
    const BTD = { key: '', days: new Map(), chain: Promise.resolve(), view: [], more: false, t: null, vs: '', chk: 0 };   // day start → { st: load|ok|none|err, list, auto, at }
    const btHistOK = () => !!H.ind().bt && (H.ex() === 'binance' || H.ex() === 'bybit') && TF[H.tf()].ms <= HOUR;
    const dayName = d => new Date(d).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
    function dayThr(e) {   // a past day's Auto size on this timeframe: its (K+1)th biggest order, K = btRate() × hours covered
      if (e.kTf !== H.tf()) { const K = Math.round(btRate() * (e.hrs || 24)); e.kTf = H.tf(); e.k = e.sz.length ? Math.max(e.auto, e.sz[Math.min(K, e.sz.length - 1)]) : e.auto; }
      return e.k;
    }
    function btHistSoon() { clearTimeout(BTD.t); BTD.t = setTimeout(btHistNeed, 250); }
    function btHistNeed() {
      BTD.view = []; BTD.more = false;
      if (!btHistOK() || !H.bars().length) return;
      const k = H.ex() + '|' + H.sym(); if (BTD.key !== k) { BTD.key = k; BTD.days = new Map(); }
      const vr = H.chart.timeScale().getVisibleLogicalRange(); if (!vr) return;
      const B = H.bars(), n = B.length, a = B[Math.max(0, Math.min(n - 1, Math.floor(vr.from)))][0], z = vr.to >= n - 1 ? H.now() : B[Math.max(0, Math.min(n - 1, Math.ceil(vr.to)))][0];
      const today = Math.floor(Date.now() / DAY) * DAY;
      for (let d = Math.floor(z / DAY) * DAY; d >= Math.floor(a / DAY) * DAY; d -= DAY) { if (BTD.view.length >= BTD_VIEW) { BTD.more = true; break; } BTD.view.push(d); }   // newest first
      if (BTD.days.size > BTD_KEEP) {   // keep memory in check: drop the days furthest from view
        const mid = (a + z) / 2, far = [...BTD.days.keys()].filter(d => !BTD.view.includes(d) && BTD.days.get(d).st !== 'load').sort((x, y) => Math.abs(y - mid) - Math.abs(x - mid));
        for (const d of far.slice(0, BTD.days.size - BTD_KEEP)) BTD.days.delete(d);
      }
      for (const d of BTD.view) {
        const e = BTD.days.get(d), now = Date.now(), retry = e && ((e.st === 'err' && now - e.at > (e.wait || 60e3)) || (e.st === 'none' && now - e.at > 30 * 60e3));
        if (d >= today) { if (!e || retry || (H.replay() && e.st === 'ok' && now - e.at > 120e3)) btHistLoad(k, d); continue; }   // today: the server's recording (refreshed in replay)
        if (!e || retry || e.today || (e.rec && e.st === 'ok' && now - e.at > 10 * 60e3)) btHistLoad(k, d);   // a day that was today, or recorded: ask again for its file
      }
    }
    function btHistLoad(k, d) {
      const e = { st: 'load', list: [], auto: 0, at: Date.now() }; BTD.days.set(d, e);
      BTD.chain = BTD.chain.then(async () => {
        if (BTD.key !== k || BTD.days.get(d) !== e) return;
        const [ex, sym] = k.split('|');
        try {
          const ac = new AbortController(), to = setTimeout(() => ac.abort(), 180000);
          let r;
          try {
            const res = await fetch(`/api/site/bigtrades?ex=${ex}&sym=${sym}&day=${new Date(d).toISOString().slice(0, 10)}`, { signal: ac.signal, credentials: 'same-origin' });
            r = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(r.message || 'HTTP ' + res.status);
          } finally { clearTimeout(to); }
          if (r.missing) { e.st = 'none'; e.today = !!r.today; }
          else { e.list = r.list.map(x => ({ t: d + x[0], p: x[1], usd: x[2], s: x[3], q: x[2] / x[1] })); e.sz = r.list.map(x => x[2]).sort((x, y) => y - x); e.auto = r.auto || 0; e.rec = !!r.rec; e.today = !!r.today; e.from = r.from; e.segs = r.segs || []; e.hrs = r.rec ? r.hrs : 24; e.st = 'ok'; }
        } catch (err) { e.st = 'err'; e.err = err.name === 'AbortError' ? 'no answer in time' : err.message; e.wait = /new days loaded/.test(e.err) ? 11 * 60e3 : 60e3; }   // the hourly limit: wait longer before asking again
        e.at = Date.now();
        if (BTD.key === k) { H.req(); H.legend(); }
      });
    }
    function drawBT(g) {
      BTHIT = [];
      const B = H.bars(), n = B.length; if (!n) return;
      const ts = H.chart.timeScale(), vr = ts.getVisibleLogicalRange(); if (!vr) return;
      const ms = TF[H.tf()].ms, a = Math.max(0, Math.floor(vr.from)), tA = a < n ? B[a][0] : Infinity, tB = vr.to >= n - 1 ? Infinity : B[Math.ceil(vr.to)][0] + ms;
      // the days in view changed (scroll, new candles, replay step past midnight, timeframe), or 30 s passed (retries): check the past days
      const vs = `${H.ex()}|${H.sym()}|${H.tf()}|${H.replay()}|${Math.floor(tA / DAY)}|${Math.floor(Math.min(tB, H.now()) / DAY)}`;
      if (vs !== BTD.vs || Date.now() - BTD.chk > 30e3) { BTD.vs = vs; BTD.chk = Date.now(); btHistSoon(); }
      const fixed = btFixed(), sel = [];
      const from = (list, thr, upto, skip) => {   // orders in view of one list (time order), at least thr, before upto
        if (!thr || !list.length) return;
        let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].t < tA) lo = m + 1; else hi = m; }
        for (let i = lo; i < list.length; i++) { const o = list[i]; if (o.t >= tB || o.t >= upto) break; if (o.usd >= thr && !(skip && skip(o))) sel.push([o, thr]); }
      };
      const upto = H.replay() ? H.clock() : Infinity;
      const own = !H.replay() && BT.key === btKey() && BT.since ? BT.since : Infinity;   // where the desk's own live trades start
      if (btHistOK() && BTD.key === H.ex() + '|' + H.sym()) for (const [d, e] of BTD.days) if (e.st === 'ok' && d + DAY > tA && d < tB) {
        if (e.rec && !H.replay()) from(e.list, e.today ? btThr() : fixed || dayThr(e), own);   // the server's recording, up to the desk's own
        else from(e.list, fixed || dayThr(e), upto);
      }
      if (!H.replay() && BT.key === btKey()) {   // live: the desk's own trades (a day whose file is loaded keeps the file's)
        const had = t => { const e = BTD.key === BT.key && BTD.days.get(Math.floor(t / DAY) * DAY); return !!(e && e.st === 'ok' && !e.rec); };
        from(BT.list, btThr(), Infinity, o => had(o.t));
      }
      sel.sort((x, y) => y[0].usd - x[0].usd);   // biggest first: the small ones stay on top
      const sp = Math.abs((ts.logicalToCoordinate(1) ?? 0) - (ts.logicalToCoordinate(0) ?? 0)) || 8, rCap = Math.max(8, Math.min(26, 3 * sp)), rk = rCap / 26;   // circles shrink with thin candles
      for (const [o, thr] of sel.length > 1500 ? sel.slice(0, 1500) : sel) {
        const L = H.t2l(o.t); if (L == null) continue;
        const x = ts.logicalToCoordinate(Math.floor(L)), y = H.p2y(o.p); if (x == null || y == null) continue;   // on its candle, at its price
        const r = Math.min(rCap, (3 + 4.5 * Math.sqrt(o.usd / thr)) * rk), c = o.s === 1 ? COL.up : COL.down;
        g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI);
        g.fillStyle = hexA(c, 0.5); g.fill(); g.lineWidth = 1; g.strokeStyle = hexA(c, 0.95); g.stroke();
        BTHIT.push([x, y, r, o]);
      }
    }
    function btLegend() {
      if (H.ex() === 'fx' && FXSTK[H.sym()]) return `<span title="The stock candles have no single trades. ${FXSTK[H.sym()]} on Binance shows its big trades.">Big trades: <b class="warn">not for ${esc(H.sym())}</b></span>`;
      if (H.ex() === 'fx' && FXIDX[H.sym()]) return `<span title="The free CME data has candles only, no single trades.${IDX[H.sym()].perp ? ` ${IDX[H.sym()].perp} on Binance shows its big trades.` : ''}">Big trades: <b class="warn">not for ${esc(H.sym())}</b></span>`;
      if (H.ex() === 'fx') return '<span title="FX prices have no shared trades to show.">Big trades: <b class="warn">not for FX</b></span>';
      if (H.hover()) for (let i = BTHIT.length - 1; i >= 0; i--) {   // the circle under the pointer (smallest on top)
        const [x, y, r, o] = BTHIT[i];
        if (Math.hypot(H.hover().x - x, H.hover().y - y) <= r) return `<span title="One market order (fills in the same millisecond and direction joined), at its average price. Time in UTC.">Big ${o.s === 1 ? '<b class="up">buy</b>' : '<b class="down">sell</b>'} <b>${fusd(o.usd)}</b> · ${fv(o.q)} ${esc(coin(H.sym()))} at <b>${H.fp(o.p)}</b> · ${tsec(o.t)}</span>`;
      }
      const auto = !btFixed(), today = Math.floor(Date.now() / DAY) * DAY, ex = H.exName();
      const vd = BTD.key === H.ex() + '|' + H.sym() ? BTD.view : [], st = d => BTD.days.get(d);
      const past = vd.filter(d => d < today), loading = past.filter(d => st(d) && st(d).st === 'load'), none = past.filter(d => st(d) && st(d).st === 'none'), bad = past.filter(d => st(d) && st(d).st === 'err');
      const pastOnly = !H.replay() && vd.length > 0 && !vd.includes(today), cd = H.replay() ? Math.floor(H.clock() / DAY) * DAY : pastOnly ? vd[0] : today, ce = st(cd);
      const thr = btFixed() || (H.replay() || pastOnly ? (ce && ce.st === 'ok' ? dayThr(ce) : 0) : btThr());
      let s = `Big trades ≥ <b>${thr ? fusd(thr) : '…'}</b>${auto ? ` <em>auto${pastOnly || H.replay() ? ` ${dayName(cd)}` : ''}</em>` : ''}`;
      if (!H.replay() && !pastOnly) {
        if (BT.loading) s += ' · loading…';
        else if (BT.since) {   // today covered by: the server's recording spans + the desk's own trades
          const te = st(today), sp = (te && te.st === 'ok' && te.rec ? te.segs : []).concat([[BT.since, Date.now()]]).map(x => [Math.max(x[0], today), x[1]]).filter(x => x[1] > x[0]).sort((x, y) => x[0] - y[0]);
          let gap = false, end = sp.length ? sp[0][1] : 0; for (const x of sp.slice(1)) { if (x[0] > end + 60e3) gap = true; end = Math.max(end, x[1]); }
          s += ` · today since ${tsec(sp.length ? sp[0][0] : today).slice(0, 5)}${gap ? ' <em>(gaps)</em>' : ''}`;
        }
        if (BT.bf === 'run') s += ' · <em>filling back…</em>';
      } else if (cd >= today && !(ce && ce.st === 'ok')) s += ' · <b class="warn">today: not recorded yet</b>';
      const recd = past.filter(d => st(d) && st(d).st === 'ok' && st(d).rec);
      if (recd.length) s += ` · <em>${recd.map(dayName).join(', ')}: our recording until the file is out (~08:00 UTC)</em>`;
      if (loading.length) s += ` · loading ${loading.map(dayName).join(', ')}…`;
      if (none.length) s += ` · <span class="warn">no trade file for ${none.map(dayName).join(', ')}</span>`;
      if (bad.length) s += ` · <b class="warn" title="${esc(st(bad[0]).err || '')}">${dayName(bad[0])} did not load</b>`;
      if (BTD.more && vd.length) s += ` · <em>from ${dayName(vd[vd.length - 1])}: zoom in for earlier days</em>`;
      if (H.ind().bt && TF[H.tf()].ms > HOUR) s += ' · <em>earlier days: 1H charts and below</em>';
      return `<span title="Circles = single market orders of at least this size: green bought at the offer, red sold at the bid, bigger circle = bigger order. ${auto ? `Auto: about ${+btRate().toFixed(1)} orders an hour on this timeframe (at most ${BT_CANDLE} a candle; for past days, over that whole day). ` : ''}Past days come from ${ex}'s daily trade file, published the next day (until then, what our server recorded). Today: our server's recording of this coin (it starts the first time anyone opens the coin, and runs 24 h after the last look) plus the live trades since a little before you opened the chart${H.ex() === 'binance' ? '; the hours before that are filled in slowly from Binance' : ''}. In replay, only orders before the replay clock show. Hover a circle for its size.">${s}</span>`;
    }
    return { BT, BTD, get hits() { return BTHIT; }, clearHits() { BTHIT = []; }, set: btSet, stop: btStop, draw: drawBT, legend: btLegend, thr: btThr, auto: btAuto, order: btOrder, flush: btFlush };
  }
  let hoverPt = null;   // the pointer over the main chart
  const BTM = btMake({ chart, bars: () => S.bars, tf: () => U.tf, ex: () => U.ex, sym: () => U.sym, ind: () => U, replay: () => R.on, clock: () => R.clock, now: () => nowT(),
    req: () => prim.req(), legend: () => legend(), hover: () => hoverPt, t2l: t => t2l(t), p2y: p => p2y(p), exName: () => api().name, fp: v => fp(v) });
  const BT = BTM.BT, BTD = BTM.BTD, btSet = BTM.set, btStop = BTM.stop, btThr = BTM.thr, btAuto = BTM.auto, btOrder = BTM.order, btFlush = BTM.flush, drawBT = BTM.draw, btLegend = BTM.legend;

  // ------------------------------------------------------------------ volume profile (Indicators → Volume profile)
  // How much traded at each price: each candle's volume spread evenly over its high–low, split into market buys (green) and
  // market sells (red) where the candles carry the split (Binance; a Bybit chart borrows Binance's while Order flow is on),
  // one colour otherwise. POC = the fullest row (a line across), value area = the 70% of the volume around it (brighter rows,
  // VAH / VAL). Range: the candles in view (drawn at the chart's right edge) or each UTC day (drawn from the day's first
  // candle, like a session profile; 1H charts and below). Built from the chart's candles: a 1m chart's profile is finer.
  // vpMake(H): one chart's volume profile. H = the chart: { chart, bars(), tf(), ex(), ind() (vpMode), p2y(p), vb(bar) ([volume,
  // market buys] or null), fp(v), legend() }
  // Colours (vpLook): Buy / sell (the desk's) or Classic (TradingView's session profile look: grey rows, red POC, blue VAH / VAL).
  // Yesterday (vpPrev, 1H charts and below): the day before's POC / VAH / VAL carried across today as dashed lines, labelled
  // pPOC / pVAH / pVAL, from its volume profile (100 rows) or its TPO profile (time at each price: 30-minute periods, 100 rows,
  // 70% value area), the two levels traders quote as "prev POC" / "prev VA". Each day: today's own lines get dPOC / dVAH / dVAL
  // (developing: they move until the day ends).
  function vpMake(H) {
    let VPX = null, vpSig = '', vpRq = null;   // the profile the legend reads: { poc, vah, val, day } · its last numbers · legend refresh
    let PV = { key: '', v: null };   // yesterday's levels, kept until the candles they come from change
    const vpCol = () => isLight() ? '#c026d3' : '#e879f9';
    const classic = () => H.ind().vpLook === 'classic';
    const pocCol = () => classic() ? '#f23645' : vpCol();   // Classic: TradingView's red POC and blue value area
    const vaHex = () => classic() ? (isLight() ? '#2962ff' : '#5b8def') : COL.muted;
    function vaOf(tot, N, lo, bw, tpo) {   // the fullest row (TPO ties: the one nearest the middle) and the 70% around it
      const mid = (N - 1) / 2; let poc = 0, sum = 0;
      for (let j = 0; j < N; j++) { sum += tot[j]; if (tot[j] > tot[poc] || (tpo && tot[j] === tot[poc] && Math.abs(j - mid) < Math.abs(poc - mid))) poc = j; }
      if (!(sum > 0)) return null;
      let up = poc, dn = poc, va = tot[poc];
      while (va < 0.7 * sum && (up < N - 1 || dn > 0)) { const a = up < N - 1 ? tot[up + 1] : -1, c = dn > 0 ? tot[dn - 1] : -1; if (a >= c) va += tot[++up]; else va += tot[--dn]; }
      return { poc, up, dn, max: tot[poc], pocP: lo + (poc + 0.5) * bw, vah: lo + (up + 1) * bw, val: lo + dn * bw };
    }
    function vpBuild(i0, i1, lo, hi, N, arr) {   // arr: other candles than the chart's (yesterday's levels)
      const bw = (hi - lo) / N, tot = new Float64Array(N), buy = new Float64Array(N), sell = new Float64Array(N); let split = false;   // a candle without the split counts in tot only
      const B = arr || H.bars();
      for (let i = i0; i <= i1; i++) {
        const b = B[i], v = b[5]; if (!(v > 0)) continue;
        const f = H.vb(b), share = f ? f[1] / f[0] : null; if (f) split = true;
        const x = Math.max(0, Math.min(N - 1, Math.floor((b[3] - lo) / bw))), y = Math.max(0, Math.min(N - 1, Math.floor((b[2] - lo) / bw))), k = v / (y - x + 1);
        for (let j = x; j <= y; j++) { tot[j] += k; if (share != null) { buy[j] += k * share; sell[j] += k * (1 - share); } }
      }
      const V = vaOf(tot, N, lo, bw, false);
      return V && Object.assign({ lo, bw, N, tot, buy, sell, split }, V);
    }
    function tpoBuild(i0, i1, lo, hi, N, per, arr) {   // TPO: each period (30 min) marks every row its range touched
      const B = arr || H.bars(), bw = (hi - lo) / N, tot = new Float64Array(N);
      for (let i = i0; i <= i1;) {
        const p = Math.floor(B[i][0] / per); let ph = -Infinity, pl = Infinity;
        for (; i <= i1 && Math.floor(B[i][0] / per) === p; i++) { if (B[i][2] > ph) ph = B[i][2]; if (B[i][3] < pl) pl = B[i][3]; }
        const x = Math.max(0, Math.min(N - 1, Math.floor((pl - lo) / bw))), y = Math.max(0, Math.min(N - 1, Math.floor((ph - lo) / bw)));
        for (let j = x; j <= y; j++) tot[j]++;
      }
      return vaOf(tot, N, lo, bw, true);
    }
    // Yesterday = the UTC day before the newest candle's (in a replay: before the replay day), read from its own 5-minute
    // candles, fetched once: the same numbers on every timeframe, and a 1m chart needn't have yesterday loaded.
    let PVC = { dk: '', bars: null, day: null, busy: '', failAt: 0 };
    function prevLevels() {   // { mode, day, s (today's first candle on the chart), poc, vah, val }
      const mode = H.ind().vpPrev; if (mode !== 'vol' && mode !== 'tpo') return null;
      const B = H.bars(), n = B.length; if (!n || TF[H.tf()].ms > HOUR) return null;
      const dN = Math.floor(B[n - 1][0] / DAY); let s = n - 1; while (s > 0 && Math.floor(B[s - 1][0] / DAY) === dN) s--;
      const dk = [H.ex(), H.sym(), dN].join('|');
      if (PVC.dk !== dk || (!PVC.bars && PVC.failAt && Date.now() - PVC.failAt > 60e3)) { if (PVC.busy !== dk) pvLoad(dk, dN); return null; }
      if (PV.key !== dk + '|' + mode) {
        const D = PVC.bars; let P = null;
        if (D && D.length) {
          let lo = Infinity, hi = -Infinity; for (const b of D) { if (b[3] < lo) lo = b[3]; if (b[2] > hi) hi = b[2]; }
          if (hi > lo) P = mode === 'tpo' ? tpoBuild(0, D.length - 1, lo, hi, 100, 30 * MIN, D) : vpBuild(0, D.length - 1, lo, hi, 100, D);
        }
        PV = { key: dk + '|' + mode, v: P ? { mode, day: PVC.day, poc: P.pocP, vah: P.vah, val: P.val } : null };
      }
      return PV.v && Object.assign({ s }, PV.v);
    }
    async function pvLoad(dk, dN) {
      PVC.busy = dk; let bars = null, day = null, failed = false;
      try {
        for (let back = 1; back <= 4 && !bars; back++) {   // the last day with trading before it (FX / gold: Monday's is Friday)
          const d0 = (dN - back) * DAY, k = await fetchRange(H.sym(), '5m', d0, d0 + DAY, H.ex());
          if (k.length >= 12) { bars = k; day = d0; }
        }
      } catch (e) { failed = true; }
      if (PVC.busy !== dk) return;   // the chart moved to another coin or day meanwhile
      PVC = { dk, bars, day, busy: '', failAt: failed ? Date.now() : 0 }; PV = { key: '', v: null };
      if (H.req) H.req(); H.legend();
    }
    function vpPrevDraw(g, W) {
      const L = prevLevels(); if (!L) return;
      const ts = H.chart.timeScale(), half = (ts.options().barSpacing || 6) / 2, xa = ts.logicalToCoordinate(L.s);
      const x0 = xa == null ? 0 : Math.max(0, xa - half); if (x0 > W - 60) return;
      g.textAlign = 'left';   // label() lays its text out from the left
      const PH = H.ph ? H.ph() : Infinity;
      for (const [p, name, isPoc] of [[L.vah, 'pVAH', false], [L.poc, 'pPOC', true], [L.val, 'pVAL', false]]) {
        const y = H.p2y(p); if (y == null) continue;
        const c = isPoc ? pocCol() : vaHex();
        // yesterday's POC above / below the view: a tag on that edge, one row in from the PDH / PDL edge tag
        if (y < 0 || y > PH) { if (isPoc) { const top = y < 0; label(g, `${top ? '▲' : '▼'} pPOC ${H.fp(p)}`, W - 4, top ? 48 : PH - 46, c, 'right', COL.bg); } continue; }
        g.strokeStyle = hexA(c, isPoc ? 0.8 : 0.7); g.lineWidth = isPoc ? 1.25 : 1; g.setLineDash([6, 4]);
        g.beginPath(); g.moveTo(x0, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
        label(g, `${name} ${H.fp(p)}${L.mode === 'tpo' ? ' TPO' : ''}`, W - 4, y - 9, c, 'right');
      }
    }
    function vpRows(g, P, x0, wMax, toLeft) {   // the rows: buy part then sell part, from x0 (rightwards, or leftwards from x0)
      for (let j = 0; j < P.N; j++) {
        if (!P.tot[j]) continue;
        const ya = H.p2y(P.lo + j * P.bw), yb = H.p2y(P.lo + (j + 1) * P.bw); if (ya == null || yb == null) continue;
        const y = Math.min(ya, yb) + 0.5, h = Math.max(1, Math.abs(ya - yb) - 1), w = wMax * P.tot[j] / P.max, a = j >= P.dn && j <= P.up ? 0.5 : 0.22, xs = toLeft ? x0 - w : x0;
        if (P.split && !classic()) {   // buys, sells, then any volume without the split (grey)
          const wb = w * P.buy[j] / P.tot[j], wsl = w * P.sell[j] / P.tot[j], wn = w - wb - wsl;
          g.fillStyle = hexA(COL.up, a); g.fillRect(xs, y, wb, h); g.fillStyle = hexA(COL.down, a); g.fillRect(xs + wb, y, wsl, h);
          if (wn > 0.5) { g.fillStyle = hexA(COL.muted, a + 0.12); g.fillRect(xs + wb + wsl, y, wn, h); }
        }
        else { g.fillStyle = hexA(COL.muted, a + 0.12); g.fillRect(xs, y, w, h); }
      }
    }
    const vpDays = () => H.ind().vpMode === 'day' && TF[H.tf()].ms <= HOUR;
    function drawVP(g, W) {
      VPX = null;
      try { vpDraw(g, W); if (VPX) vpPrevDraw(g, W); } finally {   // the legend follows when the numbers change (scroll, zoom, new candles)
        const L = VPX && PV.v && PV.key ? PV.v : null;
        const sig = VPX ? [VPX.poc, VPX.vah, VPX.val, VPX.day, L ? L.poc : ''].join('|') : '';
        if (sig !== vpSig) { vpSig = sig; if (!vpRq) vpRq = setTimeout(() => { vpRq = null; H.legend(); }, 0); }
      }
    }
    function vpDraw(g, W) {
      const B = H.bars(), n = B.length, ts = H.chart.timeScale(), vr = ts.getVisibleLogicalRange(); if (!n || !vr) return;
      const i0 = Math.max(0, Math.ceil(vr.from)), i1 = Math.min(n - 1, Math.floor(vr.to)); if (i1 < i0) return;
      const rowsOf = (lo, hi, cap = 140) => { const a = H.p2y(lo), b = H.p2y(hi); return a == null || b == null ? 0 : Math.max(8, Math.min(cap, Math.round((a - b) / 4))); };   // rows ~4 px tall
      if (vpDays()) {   // one profile per UTC day, from the day's first candle
        const half = (ts.options().barSpacing || 6) / 2;
        let a = i0; while (a > 0 && Math.floor(B[a - 1][0] / DAY) === Math.floor(B[i0][0] / DAY)) a--;
        while (a <= i1) {
          const day = Math.floor(B[a][0] / DAY); let b = a, lo = Infinity, hi = -Infinity;
          while (b + 1 < n && Math.floor(B[b + 1][0] / DAY) === day) b++;
          for (let i = a; i <= b; i++) { if (B[i][3] < lo) lo = B[i][3]; if (B[i][2] > hi) hi = B[i][2]; }
          const xa = ts.logicalToCoordinate(a), xb = ts.logicalToCoordinate(b), N = rowsOf(lo, hi, 400);   // a day can be taller than the screen
          if (xa != null && xb != null && N && hi > lo) {
            const x0 = xa - half, x1 = xb + half, P = vpBuild(a, b, lo, hi, N);
            if (P) {
              const xs = Math.max(x0, 0);   // a day that began off the left edge: its profile starts at the edge
              vpRows(g, P, xs, Math.min(Math.max(0, x1 - xs) * 0.45, xs > x0 ? 170 : 220), false);
              const yp = H.p2y(P.pocP); if (yp != null) { g.strokeStyle = pocCol(); g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, yp); g.lineTo(x1, yp); g.stroke(); }
              g.strokeStyle = hexA(vaHex(), classic() ? 0.85 : 0.55); g.lineWidth = 1; if (!classic()) g.setLineDash([3, 3]);
              for (const p of [P.vah, P.val]) { const y = H.p2y(p); if (y != null) { g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); } }
              g.setLineDash([]);
              if (b === n - 1 && H.ind().vpPrev && H.ind().vpPrev !== 'off') {   // the newest day: developing levels, named like traders say them
                g.font = '600 9.5px "Geist Mono", ui-monospace, monospace'; g.textAlign = 'left'; g.textBaseline = 'middle';
                const xl = Math.min(x1 + 4, W - 34);
                for (const [p, txt, c] of [[P.vah, 'dVAH', vaHex()], [P.pocP, 'dPOC', pocCol()], [P.val, 'dVAL', vaHex()]]) { const y = H.p2y(p); if (y != null) { g.fillStyle = c; g.fillText(txt, xl, y); } }
              }
              VPX = { poc: P.pocP, vah: P.vah, val: P.val, day: day * DAY };
            }
          }
          a = b + 1;
        }
        return;
      }
      let lo = Infinity, hi = -Infinity; for (let i = i0; i <= i1; i++) { if (B[i][3] < lo) lo = B[i][3]; if (B[i][2] > hi) hi = B[i][2]; }
      const N = rowsOf(lo, hi); if (!N || !(hi > lo)) return;
      const P = vpBuild(i0, i1, lo, hi, N); if (!P) return;
      const wMax = Math.min(W * (phone() ? 0.3 : 0.22), 260), xR = W - 2;
      vpRows(g, P, xR, wMax, true);
      const yp = H.p2y(P.pocP);
      if (yp != null) { g.strokeStyle = hexA(pocCol(), 0.85); g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, yp); g.lineTo(W, yp); g.stroke(); }
      g.font = '600 9.5px "Geist Mono", ui-monospace, monospace'; g.textAlign = 'right'; g.textBaseline = 'middle';
      for (const [p, txt, c] of [[P.vah, 'VAH', vaHex()], [P.pocP, 'POC', pocCol()], [P.val, 'VAL', vaHex()]]) {
        const y = H.p2y(p); if (y == null) continue;
        if (txt !== 'POC') { g.strokeStyle = hexA(vaHex(), 0.6); g.lineWidth = 1; if (!classic()) g.setLineDash([3, 3]); g.beginPath(); g.moveTo(xR - wMax, y); g.lineTo(xR, y); g.stroke(); g.setLineDash([]); }
        g.fillStyle = c; g.fillText(txt, xR - wMax - 4, y);
      }
      VPX = { poc: P.pocP, vah: P.vah, val: P.val, day: null };
    }
    function vpLegend() {
      if (H.ex() === 'fx' && !volOK(H.ex(), H.sym())) return `<span title="Spot FX has no shared volume. The main USD pairs (EUR/USD, GBP/USD, USD/JPY, AUD/USD, NZD/USD, USD/CAD, USD/CHF, USD/MXN) use their CME future’s volume; this pair has no busy future.">Volume profile: <b class="warn">no volume for ${esc(mktName(H.sym(), 'fx'))}</b></span>`;
      if (!VPX) return '';
      const note = H.ind().vpMode === 'day' && !vpDays() ? ' <em title="Each day needs a 1H chart or lower; this is the candles in view.">in view</em>' : VPX.day != null ? ` <em>${new Date(VPX.day).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })}</em>` : '';
      const L = prevLevels(), cl = classic() ? ' cl' : '';
      const prev = L ? ` · <span title="Yesterday's (${new Date(L.day).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })}, from its 5-minute candles) ${L.mode === 'tpo' ? 'TPO (time at each price, 30-minute periods)' : 'volume'} profile, carried across today as dashed lines: pPOC, and pVAL–pVAH = its 70% value area.">yday POC <b class="vp-poc${cl}">${H.fp(L.poc)}</b> · VA <b>${H.fp(L.val)}–${H.fp(L.vah)}</b>${L.mode === 'tpo' ? ' <em>TPO</em>' : ''}</span>` : '';
      return `<span title="Volume profile${VPX.day != null ? ' of the newest day on screen' : ' of the candles in view'}: POC = the price with the most volume, VA = the range holding 70% of it.${H.ex() === 'fx' ? ' ' + esc(fxVolTip(H.sym())) : ''}">POC <b class="vp-poc${cl}">${H.fp(VPX.poc)}</b> · VA <b>${H.fp(VPX.val)}–${H.fp(VPX.vah)}</b>${note}</span>${prev}`;
    }
    return { draw: drawVP, legend: vpLegend, build: vpBuild, tpo: tpoBuild, va: vaOf, prev: prevLevels, clear() { VPX = null; vpSig = ''; }, get X() { return VPX; } };   // clear: not drawn (no volume)
  }
  const VPM = vpMake({ chart, bars: () => S.bars, tf: () => U.tf, ex: () => U.ex, sym: () => U.sym, ind: () => U, p2y: p => p2y(p), vb: b => ofVB(b), fp: v => fp(v), legend: () => legend(), req: () => prim.req(), ph: () => paneH() });
  const drawVP = VPM.draw, vpLegend = VPM.legend, vpBuild = VPM.build;

  function emaArr(n) { return emaOf(S.bars, n); }
  function emaOf(B, n) {   // also the Compare chart's
    const out = [], k = 2 / (n + 1); let e = null, sum = 0;
    for (let i = 0; i < B.length; i++) {
      const c = B[i][4];
      if (i < n - 1) { sum += c; continue; }
      if (e == null) { sum += c; e = sum / n; } else e = c * k + e * (1 - k);
      out.push({ time: B[i][0] / 1000, value: e });
    }
    return out;
  }
  function setEMAs() { for (const k in EMAS) { es[k].applyOptions({ visible: !!U[k] }); es[k].setData(U[k] ? emaArr(EMAS[k][0]) : []); } }
  function setAll() {
    cs.setData(S.bars.map(toC)); volSet(); setEMAs();
    smcSchedule(); syncLines(); legend(); prim.req();
  }
  // a fresh coin / timeframe always re-fits the price axis: dragging the chart up or down switches the axis's auto-fit off,
  // and a new coin at another price would then sit outside the old range (a blank chart until a reload)
  // the newest candles at TradingView's default size: 6 px a candle and 10 empty candles on the right whatever the screen
  // width (a fixed 160 candles made them ~10 px wide on a big screen); phones keep the last 90 candles
  function showRecent() {
    const n = S.bars.length, ts = chart.timeScale(); cs.priceScale().applyOptions({ autoScale: true }); S.anc = null;
    if (phone()) ts.setVisibleLogicalRange({ from: Math.max(0, n - 90), to: n + 10 });
    else { ts.applyOptions({ barSpacing: 6 }); ts.scrollToPosition(10, false); }
    fitUI();
  }
  // "Auto" on the price axis while the auto-fit is off (after a drag up / down or a squeeze of the axis): one click re-fits
  const fitBtn = document.createElement('button');
  fitBtn.type = 'button'; fitBtn.className = 'dk-autofit'; fitBtn.hidden = true; fitBtn.textContent = 'Auto';
  fitBtn.title = 'Fit the price axis to the candles again'; fitBtn.setAttribute('aria-label', 'Fit the price axis to the candles');
  box.appendChild(fitBtn);
  function fitUI() { let off = false; try { off = cs.priceScale().options().autoScale === false; } catch (e) { /* older chart */ } fitBtn.hidden = !off; }
  fitBtn.addEventListener('click', e => { e.stopPropagation(); cs.priceScale().applyOptions({ autoScale: true }); fitUI(); });
  for (const ev of ['pointerup', 'wheel', 'touchend', 'dblclick']) box.addEventListener(ev, () => setTimeout(fitUI, 30), { passive: true });
  // a scroll or zoom of the chart ends the remembered timeframe-switch moment (viewAnchor measures the view again)
  for (const ev of ['pointerdown', 'wheel', 'touchstart']) box.addEventListener(ev, () => { S.anc = null; }, { passive: true });

  // ------------------------------------------------------------------ live mode
  // at: a timeframe switch while scrolled back (viewAnchor) — open on that moment, not on the newest candles
  async function loadLive(at) {
    const g = ++S.gen; stopStream(); clearPick();
    loading(`Loading ${U.sym} ${U.tf}…`);
    try {
      const bars = await api().klines(U.sym, U.tf, { limit: 1000 });
      if (g !== S.gen) return;
      if (!bars.length) throw new Error(`No candles for ${U.sym} on ${api().name}.`);
      S.bars = bars; S.key = U.ex + '|' + U.sym + '|' + U.tf; S.noOld = false; S.lastPx = bars[bars.length - 1][4]; S.marks[U.sym] = S.lastPx;
      applyMeta(); setAll(); const far = at && !anchorView(at); if (!at || far) showRecent(); hideMsg(); headUI(); tickUI();
      startStream(g); btSet(); emit('load');
      if (far) anchorOlder(at, g);
    } catch (e) { if (g === S.gen) loadFailed(e, () => loadLive(at)); }
  }
  // the moment in the middle of the chart while it is scrolled back (null: the newest candle is in view), with the time
  // the view covers and its width in candles — taken before a timeframe switch, in the old timeframe's candles
  function viewAnchor() {
    if (S.anc) return S.anc;   // not scrolled or zoomed since the last switch: that moment and stretch again (1m → 1H → 15m never drifts)
    const n = S.bars.length, r = chart.timeScale().getVisibleLogicalRange(); if (!n || !r || r.to >= n - 1) return null;
    const c = (r.from + r.to) / 2, i = Math.max(0, Math.min(n - 1, Math.floor(c))), b = S.bars[i];
    return { t: b[0] + (c - i) * (b[6] || TF[U.tf].ms), span: (r.to - r.from) * TF[U.tf].ms, w: r.to - r.from };
  }
  // the same moment in the middle on the new timeframe, over the same stretch of time when that leaves a sensible
  // number of candles (1m → 5m shows the same move in 5× fewer candles; 1H → 1m keeps the old count, or 300 at most);
  // never more than 10 empty candles on the right. false: the moment is older than the candles loaded
  function anchorView(a) {
    const n = S.bars.length, c = t2l(a.t); if (!n || c == null || c < 0) return false;
    const w = Math.min(Math.max(a.span / TF[U.tf].ms, Math.min(40, a.w)), Math.max(a.w, phone() ? 120 : 300));
    let from = c - w / 2, to = c + w / 2;
    if (to > n + 10) { from -= to - (n + 10); to = n + 10; }
    cs.priceScale().applyOptions({ autoScale: true });
    chart.timeScale().setVisibleLogicalRange({ from, to }); fitUI(); S.anc = a;
    return true;
  }
  // the moment is further back than the first page: load older pages up to it (at most ~20), then go there
  async function anchorOlder(a, g) {
    const per = Math.min(1000, api().cap || 1000) * TF[U.tf].ms;
    const tooFar = () => toast(`That moment is too far back to load on ${U.tf} here, so the chart shows the newest candles. Replay can start there.`);
    if (!S.bars.length || (S.bars[0][0] - a.t) / per > 20) { tooFar(); return; }
    loading(`Loading older ${U.sym} ${U.tf} candles…`);
    try {
      for (let i = 0; i < 25 && S.bars.length && S.bars[0][0] > a.t && !S.noOld; i++) {
        if (S.loadingOld) { await new Promise(r => setTimeout(r, 150)); if (g !== S.gen) return; i--; continue; }
        const n0 = S.bars.length; await loadOlder(); if (g !== S.gen) return;
        if (S.bars.length === n0) break;
      }
    } finally { if (g === S.gen) hideMsg(); }
    if (!anchorView(a)) tooFar();
  }
  function loadFailed(e, retry) {
    if (!S.fellBack && U.ex === 'binance' && (!e.status || e.status === 451 || e.status === 403)) {
      S.fellBack = true; U.ex = 'bybit'; saveUI(); headUI(); toast('Binance did not answer from here, so the desk is using Bybit data.'); retry(); return;
    }
    showMsg(`<div><b>Could not load the chart</b><br><span>${esc(e.message)}</span><br><button type="button" class="btn btn-secondary btn-sm" data-act="retry">Try again</button> <button type="button" class="btn btn-ghost btn-sm" data-act="search">Pick another coin</button></div>`);
    S.retry = retry;
  }
  function startStream(g) {
    stopStream();
    let h;
    try { h = api().stream(U.sym, U.tf, onLiveK, { last: lastBar(), gap: () => { if (g === S.gen && !R.on) loadLive(); }, fill: k => { if (g === S.gen) volFill(k); } }); } catch (e) { return; }
    S.ws = h;
  }
  function stopStream() { if (S.ws) { S.ws.close(); S.ws = null; } }
  function onLiveK(k) {
    if (R.on) return;
    const last = lastBar(); if (!last) return;
    const prev = S.lastPx;
    if (k[0] === last[0]) S.bars[S.bars.length - 1] = k;
    else if (k[0] > last[0]) { S.bars.push(k); smcSchedule(); }
    else return;
    S.lastPx = k[4]; S.marks[U.sym] = k[4];
    emit('px', k);   // every live price, also in a background tab (the screen's repaint below waits for the tab to show): price alerts
    cs.update(toC(k)); volUpd(S.bars.length - 1); emaLast();
    if (prev != null && prev !== k[4]) P.seg(U.sym, prev, k[4], Date.now(), 'live', true);
    tickUI();
  }
  // FX live: a candle already passed whose CME volume changed (the minute's futures volume came in late)
  let volFillT = null;
  function volFill(k) {
    if (R.on || !volOK()) return;
    for (let i = S.bars.length - 2; i >= 0 && i >= S.bars.length - 64; i--) {
      const b = S.bars[i]; if (b[0] < k[0]) return; if (b[0] !== k[0]) continue;
      if (b[5] === k[5]) return;
      b[5] = k[5];
      if (!volFillT) volFillT = setTimeout(() => { volFillT = null; volSet(); prim.req(); legend(); }, 0);
      return;
    }
  }
  function emaLast() { for (const k in EMAS) if (U[k]) { const a = emaArr(EMAS[k][0]); if (a.length) es[k].update(a[a.length - 1]); } }

  // older candles when the chart is scrolled to the left edge
  chart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (r && r.from < 30) loadOlder(); });
  async function loadOlder() {
    if (S.loadingOld || S.noOld || !S.bars.length || (R.on && R.busy)) return;
    S.loadingOld = true; const g = S.gen;
    try {
      const first = S.bars[0][0];
      const older = await api().klines(U.sym, U.tf, { end: first - 1, limit: 1000 });
      if (g !== S.gen) return;
      const add = older.filter(k => k[0] < first);
      if (!add.length) { S.noOld = true; return; }
      const r = chart.timeScale().getVisibleLogicalRange();
      S.bars = add.concat(S.bars);
      setAll();
      if (r) chart.timeScale().setVisibleLogicalRange({ from: r.from + add.length, to: r.to + add.length });
    } catch (e) { /* tried again on the next scroll */ } finally { S.loadingOld = false; }
  }
  // show t0–t1 (ms) on the chart, loading older candles first when t0 is not in yet (at most 40 pages). false: not reached
  async function showSpan(t0, t1) {
    const g = S.gen;
    for (let i = 0; i < 40 && S.bars.length && S.bars[0][0] > t0 && !S.noOld; i++) {
      if (S.loadingOld) { await new Promise(r => setTimeout(r, 150)); i--; continue; }
      const n0 = S.bars.length; await loadOlder(); if (g !== S.gen) return false;
      if (S.bars.length === n0) break;
    }
    if (!S.bars.length || S.bars[0][0] > t1) return false;
    let a = S.bars.findIndex(b => b[0] >= t0), b = S.bars.findIndex(x => x[0] > t1); if (a < 0) return false; if (b < 0) b = S.bars.length;
    const pad = Math.max(3, Math.round((b - a) * 0.12));
    cs.priceScale().applyOptions({ autoScale: true });
    chart.timeScale().setVisibleLogicalRange({ from: a - pad, to: b + pad });
    return S.bars[0][0] <= t0 || a > 0;
  }

  // ------------------------------------------------------------------ replay
  function aggInto(k) {
    const b = bucket(k[0], U.tf), last = lastBar();
    // feed candles are [t, o, h, l, c, v, length, taker buy]; chart bars [t, o, h, l, c, v, length, taker buy]
    if (last && last[0] === b) { last[2] = Math.max(last[2], k[2]); last[3] = Math.min(last[3], k[3]); last[4] = k[4]; last[5] += k[5]; last[7] = last[7] != null && k[7] != null ? last[7] + k[7] : null; return S.bars.length - 1; }
    if (last && b < last[0]) return -1;   // older than the chart's last bar: never append out of order
    S.bars.push([b, k[1], k[2], k[3], k[4], k[5], TF[U.tf].ms, k[7] != null ? k[7] : null]); return S.bars.length - 1;
  }
  function saveR() { store.set('rd-replay-v1', R.on ? { sym: U.sym, ex: U.ex, clock: R.clock, step: R.step, speed: R.speed, sid: R.sid } : null); }
  // a replay session = one replay start (a new start is a new session); its trades carry its id (the journal groups them)
  function newSession() {
    R.sid = newId();
    A.sess.unshift({ id: R.sid, wt: Date.now(), at: R.clock, sym: U.sym, ex: U.ex, tf: U.tf });
    if (A.sess.length > 300) A.sess.length = 300;
    saveAcctNow(); emit('session', R.sid);
  }
  let saveRT = 0;
  const saveRSoon = () => { if (Date.now() - saveRT > 2000) { saveRT = Date.now(); saveR(); } };

  // the latest replay start: 2 candles of the replay feed ago (1D plays 15m candles into the forming day, so today works)
  const rpMin = () => 2 * TF[resOf(U.tf)].ms;
  // the replay feed: FX-feed 1D charts play 1H candles (the forming day grows hour by hour), but Yahoo keeps 1H for 2 years
  // only, so an older start plays daily candles (one step = one day) — it used to step through empty hours, nothing moving
  const replayRes = () => { const r = resOf(U.tf); return U.ex === 'fx' && r === '1H' && !['1H', '2H', '4H', '6H', '8H'].includes(U.tf) && R.clock < Date.now() - 700 * DAY ? '1D' : r; };
  async function enterReplay(t) {
    if (!isFinite(t) || t > Date.now() - rpMin()) { toast('Pick a moment in the past.'); return; }
    closeModals(); pausePlay(); clearPick();
    if (R.on) P.closeMode('replay', 'Replay restarted');
    R.on = true; R.clock = bucket(t, U.tf); TLF.replay = {}; newSession();
    stopStream(); btSet(); modeUI(); saveR();
    await rebuildReplay();
  }
  async function rebuildReplay(at) {   // at: as loadLive's (a timeframe switch while scrolled back)
    const g = ++S.gen; R.gen = g; pausePlay(); R.ready = false;
    R.res = replayRes(); R.buf = []; R.bufEnd = R.clock; R.end = false; R.fetching = null; R.back = [];
    stepLabel();
    loading(`Rewinding ${U.sym} to ${tnice(R.clock)}…`);
    try {
      const b0 = bucket(R.clock, U.tf);
      const hist = await api().klines(U.sym, U.tf, { end: b0 - 1, limit: 1000 });
      if (g !== S.gen) return;
      const span = R.clock > b0 ? await fetchSpan(U.sym, b0, R.clock, R.res) : [];
      if (g !== S.gen) return;
      S.bars = hist.filter(k => k[0] < b0); S.key = U.ex + '|' + U.sym + '|' + U.tf; S.noOld = false;
      for (const k of span) aggInto(k);
      if (!S.bars.length) throw new Error(`No candles for ${U.sym} before ${tnice(R.clock)} — it was probably not listed yet. Pick a later start.`);
      S.lastPx = lastBar()[4]; S.rpx[U.sym] = S.lastPx;
      R.ready = true;
      applyMeta(); setAll(); const far = at && !anchorView(at); if (!at || far) showRecent(); hideMsg(); clockUI(); headUI(); tickUI(); saveR(); emit('load');
      ensureBuf(R.clock + aheadMs()).catch(() => { /* step retries */ });
      if (far) anchorOlder(at, g);
    } catch (e) { if (g === S.gen) loadFailed(e, () => rebuildReplay(at)); }
  }
  // the feed candles up to `until`. Resolves at once when the buffer already reaches it — a step never waits on a
  // top-up fetch it doesn't need (it used to: every step behind a slow answer stalled, then failed with the buffer full).
  function ensureBuf(until) {
    if (!R.on || R.end || R.bufEnd >= until) return Promise.resolve();
    if (R.fetching) return R.fetching.then(() => ensureBuf(until));
    const g = R.gen;
    const p = (async () => {
      while (R.on && g === R.gen && R.bufEnd < until && !R.end) {
        // up to 3 pages at once: a slow exchange (seconds a page) still stays ahead of a fast replay
        const rms = TF[R.res].ms, lim = floorTo(Date.now(), MIN), page = Math.max(200, (api().cap || 1000) - 10) * rms, spans = [];
        for (let a = R.bufEnd; spans.length < 3 && a < until && a < lim;) { const b = Math.min(ceilTo(a + 1, rms) + page, lim); if (b <= a) break; spans.push([a, b]); a = b; }
        if (!spans.length) { R.end = true; break; }
        const parts = await Promise.all(spans.map(([a, b]) => fetchSpan(U.sym, a, b, R.res)));
        if (g !== R.gen) return;
        for (const ks of parts) for (const k of ks) if (k[0] >= R.bufEnd) R.buf.push(k);
        R.bufEnd = spans[spans.length - 1][1];
        if (R.bufEnd >= lim) R.end = true;
      }
    })().finally(() => { if (R.fetching === p) R.fetching = null; });   // a rebuilt replay's old fetch must not clear the new one
    R.fetching = p;
    return p;
  }
  // how far ahead the buffer is kept: 60 chart candles (≤ 3,000 feed candles), topped up below half of that
  const aheadMs = () => Math.min(60 * TF[U.tf].ms, 3000 * TF[R.res].ms);
  function topUp() { if (!R.end && R.bufEnd - R.clock < aheadMs() / 2) ensureBuf(R.clock + aheadMs()).catch(() => { /* the next step retries */ }); }
  // fetch errors are marked so a playing replay retries them; anything else stops it with the message
  const netWait = p => p.catch(e => { e.net = true; throw e; });
  async function step() {
    if (!R.on || R.busy || !R.ready) return;   // still rewinding: a playing replay starts once the candles are in
    R.busy = true;
    const g = R.gen;
    try {
      if (!R.buf.length && !R.end) await netWait(ensureBuf(R.clock + TF[R.res].ms));
      if (g !== R.gen) return;
      const target = R.step === 'small' ? (R.buf.length ? R.buf[0][0] + R.buf[0][6] : R.clock + TF[R.res].ms) : nextB(R.clock, U.tf);
      await netWait(ensureBuf(target));
      if (g !== R.gen) return;
      const n0 = S.bars.length; let changed = Infinity;
      const lb = lastBar(), snap = { clock: R.clock, last: lb ? lb.slice() : null, took: [], lastPx: S.lastPx, paper: paperSnap() };
      while (R.buf.length && R.buf[0][0] < target) {
        const k = R.buf.shift(); snap.took.push(k);
        if (k[0] < R.clock) continue;
        const i = aggInto(k); if (i < 0) continue;
        changed = Math.min(changed, i);
        S.lastPx = k[4]; S.rpx[U.sym] = k[4];
        R.clock = k[0] + k[6];
        P.candle(U.sym, k, 'replay');
      }
      if (R.bufEnd >= target) R.clock = Math.max(R.clock, target);
      if (R.clock !== snap.clock) { R.back.push(snap); if (R.back.length > 3000) R.back.shift(); }
      if (changed !== Infinity) {
        for (let i = changed; i < S.bars.length; i++) { cs.update(toC(S.bars[i])); volUpd(i); }
        if (S.bars.length !== n0 || R.step !== 'small') smcSchedule(); else smcSchedule();
        emaLast();
      } else if (R.end && !R.buf.length) { pausePlay(); toast("You've reached the present. Exit the replay to trade the live market."); }
      clockUI(); tickUI(); if (R.playing) saveRSoon(); else saveR();
      R.miss = 0; topUp();
    } catch (e) {
      // a slow or dropped answer: while playing, try again a few times before stopping (mobile data, a busy exchange)
      if (e.net && R.playing && g === R.gen && (R.miss = (R.miss || 0) + 1) <= 3) { toast(`${api().name} is slow to answer — trying again (${R.miss} of 3)…`); await new Promise(r => setTimeout(r, 1500 * R.miss)); }
      else { R.miss = 0; pausePlay(); toast('Could not load the next candles: ' + e.message + '. Press ▶ to try again.', 'down'); }
    } finally { R.busy = false; }
  }
  // ---- one step back. Each forward step remembered what it changed (the feed candles it took, the candle it grew,
  // the open replay trades), so the chart goes back exactly as it was. Replay trades: a CLOSED trade is final — it stays
  // in the journal with its result, a step back never opens it again or takes its result away (you rewind to look at
  // it). Open ones go back as they were: a trade opened after that moment is taken back (its fee too) and its order, if
  // it came from one, is working again; stops / targets moved since go back. With nothing remembered (the replay's
  // first candle, or after a reload) the chart goes back one candle by loading it again — only while no replay trade
  // is open, since there is nothing to put those back to.
  function paperSnap() {
    const cp = a => JSON.parse(JSON.stringify(a.filter(x => x.mode === 'replay')));
    return { pos: cp(A.pos), ord: cp(A.ord) };
  }
  function paperBack(s) {
    const key = () => JSON.stringify([A.pos.filter(x => x.mode === 'replay').map(p => [p.id, p.sl, p.tp]), A.ord.filter(x => x.mode === 'replay').map(o => [o.id, o.price, o.sl, o.tp])]);
    const was = key(), then = new Map(s.pos.map(p => [p.id, p]));
    const pos = [];
    for (const p of A.pos) {
      if (p.mode !== 'replay') { pos.push(p); continue; }
      const old = then.get(p.id);
      if (!old) { A.bal += p.fee || 0; continue; }   // opened after that moment: taken back, fee back
      pos.push(JSON.parse(JSON.stringify(old)));
    }
    // an order comes back unless it became a trade that is still here or already closed
    const used = new Set(pos.map(p => p.oid).concat(A.hist.map(h => h.oid)).filter(Boolean));
    A.ord = A.ord.filter(o => o.mode !== 'replay').concat(JSON.parse(JSON.stringify(s.ord.filter(o => !used.has(o.id)))));
    A.pos = pos;
    const moved = was !== key();
    changed();
    return moved;
  }
  async function stepBack() {
    if (!R.on || !R.ready) return;
    if (R.playing) pausePlay();
    if (R.busy) { if (!R.backWait) { R.backWait = true; setTimeout(() => { R.backWait = false; stepBack(); }, 60); } return; }
    const s = R.back.pop();
    if (s) {
      R.buf = s.took.concat(R.buf);
      if (s.last) {   // drop the candles the step added, put back the one it grew (found by time: older candles may have loaded in front)
        let j = S.bars.length - 1; while (j >= 0 && S.bars[j][0] > s.last[0]) j--;
        S.bars.length = j + 1; if (j >= 0 && S.bars[j][0] === s.last[0]) S.bars[j] = s.last;
      }
      R.clock = s.clock; S.lastPx = s.lastPx; S.rpx[U.sym] = s.lastPx;
      const undid = paperBack(s.paper);
      setAll(); clockUI(); tickUI(); saveR();
      if (undid) toast(`Back to ${tnice(R.clock)} · open replay trades are as they were then (closed ones stay in your journal)`);
      return;
    }
    if (A.pos.some(p => p.mode === 'replay') || A.ord.some(o => o.mode === 'replay')) { toast('Can\'t go further back with a replay trade open. Close it, or choose an earlier start.', 'down'); return; }
    const t = bucket(R.clock - 1, U.tf);
    if (!S.bars.length || t <= S.bars[0][0]) { toast('No older candles here. Choose an earlier start.', 'down'); return; }
    R.busy = true; const g = R.gen;
    try {
      const ks = await fetchSpan(U.sym, t, R.clock, R.res);
      if (g !== R.gen) return;
      R.buf = ks.filter(k => k[0] >= t && k[0] < R.clock).concat(R.buf);
      while (S.bars.length && S.bars[S.bars.length - 1][0] >= t) S.bars.pop();
      R.clock = t; S.lastPx = lastBar()[4]; S.rpx[U.sym] = S.lastPx; R.end = false;
      setAll(); clockUI(); tickUI(); saveR();
    } catch (e) { toast('Could not load the earlier candles: ' + e.message, 'down'); } finally { R.busy = false; }
  }
  function play() { if (!R.on) return; R.playing = true; playUI(); loop(); }
  async function loop() {
    if (!R.playing) return;
    const t0 = performance.now();
    await step();
    if (!R.playing) return;
    R.timer = setTimeout(loop, Math.max(0, R.speed - (performance.now() - t0)));
  }
  function pausePlay() { R.playing = false; clearTimeout(R.timer); playUI(); if (R.on) saveR(); }
  function exitReplay() {
    pausePlay(); P.closeMode('replay', 'Replay ended');
    R.on = false; R.ready = false; R.gen++; R.buf = []; saveR(); modeUI(); R.sid = null; loadLive();
  }

  // ------------------------------------------------------------------ paper account (this browser only)
  // hist: closed trades, newest first (the journal; the newest HIST_MAX are kept here — trim holds the P&L of older ones
  // so the balance stays right). sess: replay sessions, newest first. epoch: which journal on the server this is (null =
  // never synced; a reset starts a new one).
  const HIST_MAX = 2000;
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const freshAcct = () => ({ v: 1, start: START_BAL, bal: START_BAL, pos: [], ord: [], hist: [], seq: 1, seen: {}, sess: [], epoch: null, trim: 0, unsent: [] });
  // the balance from the journal: start + every closed trade's net P&L − the entry fees of the open ones
  const acctBal = (a, trim = a.trim || 0) => a.start + trim + a.hist.reduce((x, h) => x + (+h.pnl || 0), 0) - a.pos.reduce((x, p) => x + (p.fee || 0), 0);
  function acctFix(a) {   // accounts saved before the journal
    if (!Array.isArray(a.sess)) a.sess = [];
    if (!Array.isArray(a.unsent)) a.unsent = [];
    if (a.epoch === undefined) a.epoch = null;
    for (const h of a.hist) if (!h.uid) h.uid = 'h' + h.id + '-' + (h.t1 || 0);
    a.hist.forEach((h, i) => { if (!Number.isFinite(h.wt)) h.wt = a.hist.length - i; });   // no wall-clock time: kept in order, counted as old
    for (const p of a.pos) if (!p.uid) p.uid = newId();
    if (typeof a.trim !== 'number' || !isFinite(a.trim)) a.trim = a.bal - acctBal(a, 0);   // what the old 500-trade cap left out
    return a;
  }
  let A = store.get('rd-acct-v1', null);
  if (!A || A.v !== 1) A = freshAcct();
  acctFix(A);
  // saved at the end of the current task (not on a timer), so another desk tab always gets the latest copy at once
  let saveQ = false;
  const saveAcct = () => { if (saveQ) return; saveQ = true; queueMicrotask(() => { if (!saveQ) return; saveQ = false; store.set('rd-acct-v1', A); }); };
  const saveAcctNow = () => { saveQ = false; store.set('rd-acct-v1', A); };
  // another desk tab saved the account (a trade placed, closed, moved): take its copy. Before, each tab kept its own copy
  // in memory and the one that saved last wrote over the other — a trade placed in one tab vanished after any paper
  // action in another. The best / worst price seen by this tab is kept.
  window.addEventListener('storage', e => {
    if (e.key !== 'rd-acct-v1' || !e.newValue || saveQ) return;
    let a; try { a = JSON.parse(e.newValue); } catch (er) { return; }
    if (!a || a.v !== 1 || !Array.isArray(a.pos) || !Array.isArray(a.hist)) return;
    const mine = new Map(A.pos.map(p => [p.uid, p]));
    for (const p of a.pos) { const o = mine.get(p.uid); if (o) { if (o.hi > p.hi) p.hi = o.hi; if (o.lo < p.lo) p.lo = o.lo; } }
    A = acctFix(a);
    renderAll(); setMarkers(); prim.req(); emit('acct');
  });
  const mode = () => (R.on ? 'replay' : 'live');
  const markOf = it => (it.mode === 'replay' ? S.rpx[it.sym] : S.marks[it.sym]);
  const liqOf = (side, entry, lev) => (side === 1 ? entry * (1 - 1 / lev + MMR) : entry * (1 + 1 / lev - MMR));
  const upnl = p => { const m = markOf(p); return m == null ? 0 : p.side * (m - p.entry) * p.qty; };
  const used = () => A.pos.reduce((s, p) => s + p.margin, 0) + A.ord.reduce((s, o) => s + o.margin, 0);
  const equity = () => A.bal + A.pos.reduce((s, p) => s + upnl(p), 0);
  const avail = () => Math.max(0, A.bal - used());

  const P = {
    open(o, px, t, maker) {
      const notional = o.margin * o.lev, qty = notional / px, fee = notional * (maker ? FEE_M : FEE_T);
      A.bal -= fee; if (o.mode === 'replay') A.rbal = (A.rbal || 0) - fee;
      const p = { id: A.seq++, uid: newId(), sym: o.sym, ex: o.ex, side: o.side, qty, entry: px, lev: o.lev, margin: o.margin, sl: o.sl || null, tp: o.tp || null,
        t, mode: o.mode, fee, risk: o.sl ? Math.abs(px - o.sl) * qty + fee : null, liq: liqOf(o.side, px, o.lev),
        tf: o.tf || U.tf, sid: o.mode === 'replay' ? R.sid || null : null, wt0: Date.now(), sl0: o.sl || null, tp0: o.tp || null, hi: px, lo: px, oid: o.oid || null };
      A.pos.push(p);
      if (o.mode === 'live') { const key = p.sym + '|' + p.ex; if (!A.seen[key]) A.seen[key] = floorTo(Date.now(), MIN); }
      changed();
      return p;
    },
    close(p, px, t, why) {
      const i = A.pos.indexOf(p); if (i < 0) return;
      A.pos.splice(i, 1);
      let pnl = p.side * (px - p.entry) * p.qty, fee = 0;
      if (why === 'Liquidated') pnl = -p.margin; else fee = px * p.qty * (why === 'Target' ? FEE_M : FEE_T);
      A.bal += pnl - fee; if (p.mode === 'replay') A.rbal = (A.rbal || 0) + pnl - fee;
      const net = pnl - fee - p.fee;
      P.ext1(p, px, px);
      const h = { id: p.id, uid: p.uid || newId(), sym: p.sym, ex: p.ex, side: p.side, lev: p.lev, qty: p.qty, margin: p.margin, entry: p.entry, exit: px, pnl: net,
        r: p.risk ? net / p.risk : null, why, t0: p.t, t1: t, mode: p.mode, tf: p.tf || null, sid: p.sid || null, wt0: p.wt0 || null, wt: Date.now(),
        sl: p.sl, tp: p.tp, sl0: p.sl0 !== undefined ? p.sl0 : p.sl, tp0: p.tp0 !== undefined ? p.tp0 : p.tp, hi: p.hi, lo: p.lo, risk: p.risk || null, fee: p.fee + fee, oid: p.oid || null };
      A.hist.unshift(h); A.unsent.push(h.uid);
      if (A.hist.length > HIST_MAX) for (const x of A.hist.splice(HIST_MAX)) A.trim += +x.pnl || 0;
      if (A.unsent.length > HIST_MAX) A.unsent.splice(0, A.unsent.length - HIST_MAX);
      const label = `${coin(p.sym)} ${p.side === 1 ? 'long' : 'short'}`;
      if (!(X.ev.closed && X.ev.closed.length)) toast(`${why === 'Target' ? 'Target hit' : why === 'Stop' ? 'Stop hit' : why === 'Liquidated' ? 'Liquidated' : 'Closed'}: ${label} ${money(net, true)}${p.risk ? ' (' + fr(net / p.risk) + ')' : ''}`, net >= 0 ? 'up' : 'down');
      changed(); saveAcctNow(); emit('closed', h);
    },
    fill(o, px, t) {
      const i = A.ord.indexOf(o); if (i < 0) return;
      A.ord.splice(i, 1);
      P.open(Object.assign({}, o, { oid: o.id }), px, t, o.kind !== 'stop');   // a stop entry fills as a market order (taker fee)
      toast(`${o.kind === 'stop' ? 'Stop entry' : 'Limit'} filled: ${coin(o.sym)} ${o.side === 1 ? 'long' : 'short'} at ${fp(px)}`);
    },
    // a price path inside one candle: up candles dip first (o→l→h→c), down candles spike first (o→h→l→c)
    candle(sym, k, md) {
      const pts = k[4] >= k[1] ? [k[1], k[3], k[2], k[4]] : [k[1], k[2], k[3], k[4]];
      for (let i = 1; i < pts.length; i++) P.seg(sym, pts[i - 1], pts[i], k[0], md, false);
    },
    // walk price from a to b; fire whatever the path reaches first, then carry on from that price
    seg(sym, a, b, t, md, tick) {
      for (let guard = 0; guard < 40; guard++) {
        const ev = P.next(sym, a, b, t, md, tick);
        for (const p of A.pos) if (p.sym === sym && p.mode === md && (tick || p.t <= t)) P.ext1(p, a, ev ? ev.px : b);   // best / worst price while open
        if (!ev) return;
        ev.run(t); a = ev.px;
      }
    },
    ext1(p, a, b) { const h = Math.max(a, b), l = Math.min(a, b); if (!(p.hi >= h)) p.hi = h; if (!(p.lo <= l)) p.lo = l; },
    next(sym, a, b, t, md, tick) {
      const lo = Math.min(a, b), hi = Math.max(a, b), up = b >= a;
      let best = null;
      const take = (at, px, run) => { const d = Math.max(0, up ? at - a : a - at); if (!best || d < best.d) best = { d, px, run }; };
      for (const o of A.ord) {
        if (o.sym !== sym || o.mode !== md || (!tick && o.t > t)) continue;
        if (o.kind === 'stop') {   // buy stop: price rises to it · sell stop: price falls to it
          if (o.side === 1 ? hi >= o.price : lo <= o.price) { const px = o.side === 1 ? Math.max(a, o.price) : Math.min(a, o.price); take(o.price, px, tt => P.fill(o, px, tt)); }
        } else if (o.side === 1 ? lo <= o.price : hi >= o.price) { const px = o.side === 1 ? Math.min(a, o.price) : Math.max(a, o.price); take(o.price, px, tt => P.fill(o, px, tt)); }
      }
      for (const p of A.pos) {
        if (p.sym !== sym || p.mode !== md || (!tick && p.t > t)) continue;
        const L = p.side === 1;
        if (L ? lo <= p.liq : hi >= p.liq) take(p.liq, p.liq, tt => P.close(p, p.liq, tt, 'Liquidated'));
        if (p.sl != null && (L ? lo <= p.sl : hi >= p.sl)) { const px = L ? Math.min(a, p.sl) : Math.max(a, p.sl); take(p.sl, px, tt => P.close(p, px, tt, 'Stop')); }
        if (p.tp != null && (L ? hi >= p.tp : lo <= p.tp)) { const px = L ? Math.max(a, p.tp) : Math.min(a, p.tp); take(p.tp, px, tt => P.close(p, px, tt, 'Target')); }
      }
      return best;
    },
    closeMode(md, why) {
      for (const p of A.pos.filter(x => x.mode === md)) { const m = markOf(p); P.close(p, m != null ? m : p.entry, md === 'replay' ? R.clock : Date.now(), why); }
      const n = A.ord.length; A.ord = A.ord.filter(o => o.mode !== md); if (A.ord.length !== n) changed();
    },
  };
  let chQ = false;
  function changed() { saveAcct(); if (!chQ) { chQ = true; requestAnimationFrame(() => { chQ = false; renderAll(); }); } }

  // live paper trades: catch up on 1-minute candles for every coin with live positions / orders (also covers time away)
  let polling = false;
  async function pollLive() {
    if (polling || document.hidden) return;
    const keys = new Set();
    for (const p of A.pos) if (p.mode === 'live') keys.add(p.sym + '|' + (p.ex || 'binance'));
    for (const o of A.ord) if (o.mode === 'live') keys.add(o.sym + '|' + (o.ex || 'binance'));
    if (!keys.size) return;
    polling = true;
    try {
      for (const key of keys) {
        const [sym, ex] = key.split('|'), now = Date.now();
        const from = Math.max(A.seen[key] || floorTo(now, MIN), now - 3 * DAY);
        let ks;
        try { ks = await fetchRange(sym, '1m', floorTo(from, MIN), now + MIN, ex); } catch (e) { continue; }
        for (const k of ks) {
          P.candle(sym, k.concat(MIN), 'live');
          if (k[0] + MIN <= Date.now()) A.seen[key] = k[0] + MIN;
        }
        if (ks.length && (sym !== U.sym || R.on)) S.marks[sym] = ks[ks.length - 1][4];
      }
      saveAcct(); tickUI();
    } finally { polling = false; }
  }

  // "Market · stop at last low" (both tickets): the newest swing low on this chart (a short: swing high) that price hasn't
  // traded through since — a closed candle whose low is under the 2 candles before it and not above the 2 after it. A later
  // wick below it means it's broken, so the one before counts. The stop goes one tick past it, so a touch doesn't stop you.
  function lastSwing(side) {
    const B = S.bars, N = B.length, px = S.lastPx; if (N < 8 || !px) return null;
    const L = side === 1, k = 2, x = b => (L ? b[3] : b[2]);
    let n = N; if (nextB(B[N - 1][0], U.tf) > nowT()) n--;   // closed candles make the swing; the forming one can still break it
    let ext = L ? Infinity : -Infinity;   // the lowest low (highest high) after candle i, up to now
    for (let j = n - k; j < N; j++) ext = L ? Math.min(ext, x(B[j])) : Math.max(ext, x(B[j]));
    for (let i = n - 1 - k; i >= Math.max(k, n - 1500); i--) {
      const v = x(B[i]);
      let ok = L ? ext >= v && v < px : ext <= v && v > px;   // still holding (an equal later low = a double bottom, holds)
      for (let j = 1; j <= k && ok; j++) ok = L ? x(B[i - j]) > v && x(B[i + j]) >= v : x(B[i - j]) < v && x(B[i + j]) <= v;
      if (ok) return { p: rt(L ? v - TICK : v + TICK), v, t: B[i][0], tf: U.tf };
      ext = L ? Math.min(ext, v) : Math.max(ext, v);
    }
    return null;
  }

  // ------------------------------------------------------------------ order ticket
  const T = { side: 1, type: 'market', ll: false, llV: '', llS: null };
  // the option follows new swings while it's on; typing, picking or dragging the stop yourself (or choosing Limit) turns it off
  function llSync() {
    if (!T.ll) return;
    const f = fld('sl');
    if (f.value !== T.llV || T.type !== 'market') { T.ll = false; T.llS = null; return; }
    const s = lastSwing(T.side); T.llS = s;
    if (document.activeElement !== f) f.value = s ? String(s.p) : '';
    T.llV = f.value;
  }
  const tk = $('[data-ticket]');
  const fld = n => tk.querySelector(`[data-f="${n}"]`);
  fld('margin').value = U.margin; fld('lev').value = U.lev;
  const readT = () => ({ side: T.side, type: T.type, price: num(fld('price').value), margin: num(fld('margin').value), lev: Math.max(1, Math.min(50, +fld('lev').value || 1)), sl: num(fld('sl').value), tp: num(fld('tp').value) });
  function ticketCheck() {
    const o = readT(), px = S.lastPx;
    const entry = o.type === 'limit' ? o.price : px;
    const errs = {};
    if (o.type === 'limit' && (o.price == null || isNaN(o.price))) errs.price = 'Enter the limit price';
    if (o.margin == null || isNaN(o.margin)) errs.margin = 'Enter the margin';
    else if (o.margin > avail() + 1e-9) errs.margin = `Only ${money(avail())} is free`;
    if (entry && o.sl != null && !isNaN(o.sl) && (o.side === 1 ? o.sl >= entry : o.sl <= entry)) errs.sl = o.side === 1 ? 'A long needs its stop below the entry' : 'A short needs its stop above the entry';
    if (entry && o.tp != null && !isNaN(o.tp) && (o.side === 1 ? o.tp <= entry : o.tp >= entry)) errs.tp = o.side === 1 ? 'A long needs its target above the entry' : 'A short needs its target below the entry';
    if (isNaN(o.sl)) errs.sl = 'Not a price'; if (isNaN(o.tp)) errs.tp = 'Not a price';
    if (entry && o.lev && o.sl && !errs.sl) { const lq = liqOf(o.side, entry, o.lev); if (o.side === 1 ? o.sl <= lq : o.sl >= lq) errs.sl = `Liquidation (${fp(lq)}) comes before this stop — lower the leverage`; }
    return { o, entry, errs };
  }
  function renderTicket() {
    llSync();
    const { o, entry, errs } = ticketCheck();
    $('[data-lev-v]').textContent = o.lev + '×';
    const llb = $('[data-ll]', tk);
    llb.setAttribute('aria-pressed', String(T.ll)); llb.firstChild.textContent = `Market · stop at last ${T.side === 1 ? 'low' : 'high'}`;
    $$('[data-side]', tk).forEach(b => b.classList.toggle('on', +b.dataset.side === T.side));
    $$('[data-otype]', tk).forEach(b => b.classList.toggle('on', b.dataset.otype === T.type));
    $('[data-limit-row]', tk).hidden = T.type !== 'limit';
    for (const f of ['price', 'margin', 'sl', 'tp']) fld(f).classList.toggle('bad', !!errs[f] && fld(f).value !== '');
    const notional = (o.margin || 0) * o.lev, qty = entry ? notional / entry : 0, fee = notional * (T.type === 'limit' ? FEE_M : FEE_T);
    const riskD = entry && o.sl && !errs.sl ? Math.abs(entry - o.sl) * qty + fee * 2 : null;
    const rewD = entry && o.tp && !errs.tp ? Math.abs(o.tp - entry) * qty - fee * 2 : null;
    const nsl = $('[data-n="sl"]', tk), ntp = $('[data-n="tp"]', tk);
    const llN = !T.ll ? '' : T.llS ? `Last ${T.side === 1 ? 'low' : 'high'} ${fp(T.llS.v)} (${U.tf}), stop 1 tick past it · ` : `No ${T.side === 1 ? 'swing low below' : 'swing high above'} the price that still holds on this chart — try a higher timeframe.`;
    nsl.textContent = errs.sl || llN + (entry && o.sl ? `${pct((o.sl / entry - 1) * 100)} from entry · lose ${money(riskD)} (${(riskD / Math.max(1, A.bal) * 100).toFixed(2)}% of balance)` : '');
    nsl.style.color = errs.sl ? 'var(--down)' : '';
    ntp.textContent = errs.tp || (entry && o.tp ? `${pct((o.tp / entry - 1) * 100)} from entry · make ${money(rewD)}${riskD ? ` · ${(rewD / riskD).toFixed(2)}R` : ''}` : '');
    ntp.style.color = errs.tp ? 'var(--down)' : '';
    const sum = $('[data-sum]', tk);
    sum.innerHTML = `<dt>${T.type === 'limit' ? 'Limit price' : 'Price now'}</dt><dd>${fp(entry)}</dd>
      <dt>Position</dt><dd>${entry ? fq(qty) + ' ' + esc(coin(U.sym)) : '—'}</dd><dt>Value</dt><dd>${money(notional)}</dd>
      <dt>Liquidation</dt><dd class="warn">${entry ? fp(liqOf(o.side, entry, o.lev)) : '—'}</dd><dt>Fee <span style="font-size:10px">(${T.type === 'limit' ? '0.02' : '0.05'}%)</span></dt><dd>${money(fee)}</dd>`;
    const go = $('[data-place]', tk);
    go.className = 'tk2-go ' + (T.side === 1 ? 'up' : 'down');
    go.textContent = `${T.type === 'limit' ? (T.side === 1 ? 'Place buy limit' : 'Place sell limit') : (T.side === 1 ? 'Buy / Long' : 'Sell / Short')} ${coin(U.sym)}${R.on ? ' · replay' : ''}`;
  }
  function place() {
    const { o, errs } = ticketCheck(), px = S.lastPx, err = $('[data-tkerr]');
    const first = Object.values(errs)[0];
    if (!px) { err.textContent = 'Wait for the chart to load.'; err.hidden = false; return; }
    if (first) { err.textContent = first; err.hidden = false; return; }
    err.hidden = true;
    U.margin = o.margin; U.lev = o.lev; saveUI();
    const base = { sym: U.sym, ex: U.ex, side: o.side, margin: o.margin, lev: o.lev, sl: o.sl || null, tp: o.tp || null, mode: mode() };
    const t = nowT();
    const marketable = o.type === 'limit' && (o.side === 1 ? o.price >= px : o.price <= px);
    if (o.type === 'market' || marketable) {
      const p = P.open(base, px, t, false);
      toast(`Paper ${o.side === 1 ? 'long' : 'short'} opened: ${fq(p.qty)} ${coin(U.sym)} at ${fp(px)}${marketable ? ' (the limit was through the price, so it filled now)' : ''}`, 'up');
    } else {
      A.ord.push(Object.assign(base, { id: A.seq++, price: o.price, t }));
      if (base.mode === 'live') { const key = U.sym + '|' + U.ex; if (!A.seen[key]) A.seen[key] = floorTo(Date.now(), MIN); }
      changed(); toast(`Limit ${o.side === 1 ? 'buy' : 'sell'} placed at ${fp(o.price)}`);
    }
    if (!T.ll) fld('sl').value = '';   // with "stop at last low" on, the stop stays set for the next trade
    fld('tp').value = ''; if (o.type === 'limit') fld('price').value = '';
    renderTicket(); syncLines();
    if (phone()) closeSheets();
  }

  function renderAcct() {
    const eq = equity(), u = A.pos.reduce((s, p) => s + upnl(p), 0), chg = eq - A.start;
    $('[data-acct]').innerHTML = `<h3><span>Paper account</span><button type="button" data-act="reset">${A._armed ? 'Click again to reset' : 'Reset'}</button></h3>
      <div class="acct-eq">${money(eq)}</div>
      <dl><dt>Since start</dt><dd class="${chg >= 0 ? 'up' : 'down'}">${money(chg, true)} (${pct(chg / A.start * 100)})</dd>
      <dt>Open P&amp;L</dt><dd class="${u >= 0 ? 'up' : 'down'}">${money(u, true)}</dd><dt>Balance</dt><dd>${money(A.bal)}</dd>
      <dt>Margin in use</dt><dd>${money(used())}</dd><dt>Free</dt><dd>${money(avail())}</dd></dl>
      <p class="acct-note">${X.acctNote ? X.acctNote() : 'Practice money only, saved in this browser.'} Fees 0.05% market / 0.02% limit.</p>`;
  }

  // ------------------------------------------------------------------ positions / orders / history / stats
  let BTAB = 'pos', bottomAt = 0;
  const sd = s => `<span class="sd ${s === 1 ? 'up' : 'down'}">${s === 1 ? 'LONG' : 'SHORT'}</span>`;
  const rtag = it => (it.mode === 'replay' ? '<span class="tag-r">REPLAY</span>' : '');
  // the furthest a closed trade went its way while open: in R when it had a stop, else in %
  const bestMove = h => (h.hi == null || h.lo == null ? null : h.side === 1 ? h.hi - h.entry : h.entry - h.lo);
  const bestOf = h => { const m = bestMove(h); if (m == null) return '—'; return h.risk ? fr(m * h.qty / h.risk) : pct(m / h.entry * 100); };
  function renderBottom(soft) {
    if (soft && Date.now() - bottomAt < 300) return;
    bottomAt = Date.now();
    const body = $('[data-bbody]');
    if (body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;   // inline edit in progress
    $$('[data-cnt="pos"]').forEach(e => { e.textContent = A.pos.length; });
    $$('[data-cnt="ord"]').forEach(e => { e.textContent = A.ord.length; });
    const pm = $('[data-cnt="pos-m"]'); pm.hidden = !A.pos.length; pm.textContent = A.pos.length;
    $$('[data-btab]').forEach(b => b.classList.toggle('on', b.dataset.btab === BTAB));
    if (X.bottom[BTAB]) { const h = X.bottom[BTAB](soft); if (h != null) body.innerHTML = h; return; }
    let html = '';
    if (BTAB === 'pos') {
      if (!A.pos.length) html = `<div class="pt-empty">No open positions.${R.on ? ' Place a trade from the panel — it plays out as the replay moves.' : ' Place one from the Trade panel, or start a replay.'}</div>`;
      else {
        const rows = A.pos.map(p => {
          const m = markOf(p), u = upnl(p), roe = u / p.margin * 100, r = p.risk ? u / p.risk : null, d = Math.max(2, Math.min(10, decs(String(rt(p.entry))) || PREC));
          return { p, m, u, roe, r, d };
        });
        html = `<table class="pt"><thead><tr><th>Coin</th><th>Size</th><th>Entry</th><th>Mark</th><th>Liq.</th><th>Stop</th><th>Target</th><th>P&amp;L</th><th>R</th><th></th></tr></thead><tbody>${rows.map(({ p, m, u, roe, r }) => `
          <tr data-goto="${esc(p.sym)}"><td>${sd(p.side)}<b>${esc(coin(p.sym))}</b> <span class="muted">${p.lev}×</span>${rtag(p)}</td><td>${fq(p.qty)} <span class="muted">${money(p.qty * (m || p.entry))}</span></td>
          <td>${fp(p.entry)}</td><td>${fp(m)}</td><td class="muted">${fp(p.liq)}</td>
          <td class="down" data-edit="sl" data-id="${p.id}" title="Click to change">${p.sl ? fp(p.sl) : '<span class="muted">add</span>'}</td>
          <td class="up" data-edit="tp" data-id="${p.id}" title="Click to change">${p.tp ? fp(p.tp) : '<span class="muted">add</span>'}</td>
          <td class="${u >= 0 ? 'up' : 'down'}">${money(u, true)} <span class="muted">${pct(roe)}</span></td><td class="${(r || 0) >= 0 ? 'up' : 'down'}">${fr(r)}</td>
          <td><span class="acts"><button type="button" data-be="${p.id}" title="Move the stop to the entry price">Stop to BE</button><button type="button" class="x" data-close="${p.id}">Close</button></span></td></tr>`).join('')}</tbody></table>
          <div class="p-cards">${rows.map(({ p, m, u, roe, r }) => `<div class="pc"><div class="pc-h"><span>${sd(p.side)}<b>${esc(coin(p.sym))}</b> <span class="muted">${p.lev}×</span>${rtag(p)}</span><span class="pc-pnl ${u >= 0 ? 'up' : 'down'}">${money(u, true)}</span></div>
            <dl><div><dt>Entry</dt><dd>${fp(p.entry)}</dd></div><div><dt>Mark</dt><dd>${fp(m)}</dd></div><div><dt>ROE</dt><dd class="${roe >= 0 ? 'up' : 'down'}">${pct(roe)}</dd></div>
            <div><dt>Stop</dt><dd class="down" data-edit="sl" data-id="${p.id}">${p.sl ? fp(p.sl) : 'add'}</dd></div><div><dt>Target</dt><dd class="up" data-edit="tp" data-id="${p.id}">${p.tp ? fp(p.tp) : 'add'}</dd></div><div><dt>R</dt><dd>${fr(r)}</dd></div></dl>
            <div class="acts"><button type="button" data-be="${p.id}">Stop to BE</button><button type="button" data-close="${p.id}">Close</button></div></div>`).join('')}</div>`;
      }
    } else if (BTAB === 'ord') {
      if (!A.ord.length) html = '<div class="pt-empty">No working orders. Choose Limit in the Trade panel to place one.</div>';
      else html = `<table class="pt"><thead><tr><th>Coin</th><th>Type</th><th>Price</th><th>Margin</th><th>Stop</th><th>Target</th><th>Placed</th><th></th></tr></thead><tbody>${A.ord.map(o => `
        <tr data-goto="${esc(o.sym)}"><td>${sd(o.side)}<b>${esc(coin(o.sym))}</b> <span class="muted">${o.lev}×</span>${rtag(o)}</td><td>${o.kind === 'stop' ? 'Stop entry' : 'Limit'}</td><td>${fp(o.price)}</td><td>${money(o.margin)}</td>
        <td class="down">${o.sl ? fp(o.sl) : '—'}</td><td class="up">${o.tp ? fp(o.tp) : '—'}</td><td class="muted">${tshort(o.t)}</td>
        <td><span class="acts"><button type="button" class="x" data-cancel="${o.id}">Cancel</button></span></td></tr>`).join('')}</tbody></table>
        <div class="p-cards">${A.ord.map(o => `<div class="pc"><div class="pc-h"><span>${sd(o.side)}<b>${esc(coin(o.sym))}</b> ${o.kind === 'stop' ? 'stop entry' : 'limit'} ${rtag(o)}</span><b class="mono">${fp(o.price)}</b></div>
          <div class="acts"><button type="button" data-cancel="${o.id}">Cancel</button></div></div>`).join('')}</div>`;
    } else if (BTAB === 'hist') {
      if (!A.hist.length) html = '<div class="pt-empty">Closed trades land here with their result and R.</div>';
      else html = `<table class="pt"><thead><tr><th>Coin</th><th>Opened</th><th>Closed</th><th>Held</th><th>Entry</th><th>Exit</th><th>P&amp;L</th><th>R</th><th title="The furthest the trade went your way while it was open">Best</th><th>Why</th></tr></thead><tbody>${A.hist.slice(0, 200).map(h => `
        <tr data-goto="${esc(h.sym)}"><td>${sd(h.side)}<b>${esc(coin(h.sym))}</b> <span class="muted">${h.lev}× ${h.tf ? esc(h.tf) : ''}</span>${rtag(h)}</td><td class="muted">${tshort(h.t0)}</td><td class="muted">${tshort(h.t1)}</td><td class="muted">${h.t1 > h.t0 ? dur(h.t1 - h.t0) : '—'}</td>
        <td>${fp(h.entry, Math.max(2, PREC))}</td><td>${fp(h.exit, Math.max(2, PREC))}</td><td class="${h.pnl >= 0 ? 'up' : 'down'}">${money(h.pnl, true)}</td><td class="${(h.r || 0) >= 0 ? 'up' : 'down'}">${fr(h.r)}</td><td class="muted">${bestOf(h)}</td><td class="muted">${esc(h.why)}</td></tr>`).join('')}</tbody></table>
        <div class="p-cards">${A.hist.slice(0, 60).map(h => `<div class="pc"><div class="pc-h"><span>${sd(h.side)}<b>${esc(coin(h.sym))}</b> ${rtag(h)}</span><span class="pc-pnl ${h.pnl >= 0 ? 'up' : 'down'}">${money(h.pnl, true)}</span></div>
          <dl><div><dt>R</dt><dd>${fr(h.r)}</dd></div><div><dt>Why</dt><dd>${esc(h.why)}</dd></div><div><dt>Closed</dt><dd>${tshort(h.t1)}</dd></div></dl></div>`).join('')}</div>`;
    } else {
      const H = A.hist, n = H.length, w = H.filter(h => h.pnl > 0), l = H.filter(h => h.pnl <= 0), net = H.reduce((s, h) => s + h.pnl, 0);
      const rs = H.filter(h => h.r != null), avgR = rs.length ? rs.reduce((s, h) => s + h.r, 0) / rs.length : null;
      const gw = w.reduce((s, h) => s + h.pnl, 0), gl = -l.reduce((s, h) => s + h.pnl, 0);
      const hold = n ? H.reduce((s, h) => s + (h.t1 - h.t0), 0) / n : 0;
      const st = [['Trades', n, ''], ['Win rate', n ? (w.length / n * 100).toFixed(1) + '%' : '—', ''], ['Net P&L', money(net, true), net >= 0 ? 'up' : 'down'],
        ['Average R', fr(avgR), (avgR || 0) >= 0 ? 'up' : 'down'], ['Profit factor', gl > 0 ? (gw / gl).toFixed(2) : (gw > 0 ? '∞' : '—'), ''],
        ['Best', n ? money(Math.max(...H.map(h => h.pnl)), true) : '—', n && Math.max(...H.map(h => h.pnl)) < 0 ? 'down' : 'up'], ['Worst', n ? money(Math.min(...H.map(h => h.pnl)), true) : '—', n && Math.min(...H.map(h => h.pnl)) >= 0 ? 'up' : 'down'],
        ['Average hold', n ? dur(hold) : '—', ''], ['Replay / live', `${H.filter(h => h.mode === 'replay').length} / ${H.filter(h => h.mode === 'live').length}`, '']];
      html = `<div class="stats2">${st.map(([k, v, c]) => `<div><span>${k}</span><b class="${c}">${v}</b></div>`).join('')}</div>` +
        (n < 30 ? '<p class="pt-empty" style="min-height:0;padding-top:0">Fewer than 30 trades says little — keep practising before you trust these numbers.</p>' : '');
    }
    body.innerHTML = html;
  }

  // ------------------------------------------------------------------ chart price lines (positions, orders, ticket preview), draggable
  const PL = new Map();
  function wantLines() {
    const W = [], md = mode(), LS = LC.LineStyle;
    for (const p of A.pos) {
      if (p.sym !== U.sym || p.mode !== md) continue;
      const u = upnl(p), L = p.side === 1, at = v => p.side * (v - p.entry) * p.qty, rr = v => (p.risk ? ` (${fr(at(v) / p.risk)})` : '');
      const head = `<b>Paper ${L ? 'long' : 'short'} ${esc(coin(p.sym))}</b> · ${fq(p.qty)} at ${fp(p.entry)}`;
      W.push({ key: 'pe' + p.id, price: p.entry, color: COL.pri, style: LS.Solid, w: 1, title: `${L ? 'LONG' : 'SHORT'} ${money(u, true)}`,
        tip: () => `${head}<br>Open P&amp;L ${money(upnl(p), true)} · margin ${money(p.margin)} × ${p.lev}×` });
      W.push({ key: 'pq' + p.id, price: p.liq, color: COL.warn, style: LS.Dotted, w: 1, title: 'Liq.', tip: () => `${head}<br><b>Liquidation ${fp(p.liq)}</b> · the whole ${money(p.margin)} margin is lost here` });
      if (p.sl != null) W.push({ key: 'ps' + p.id, price: p.sl, color: COL.down, style: LS.Dashed, w: 1, title: `SL ${money(at(p.sl), true)}`,
        tip: () => `${head}<br><b>Stop ${fp(p.sl)}</b> · ${pct((p.sl / p.entry - 1) * 100)} from entry<br>If it fills: ${money(at(p.sl), true)}${rr(p.sl)} before the exit fee<br><small>Drag the line to move it.</small>`,
        drag: { set: v => { p.sl = v; }, ok: v => (L ? v < markOf(p) : v > markOf(p)) && (L ? v > p.liq : v < p.liq), bad: L ? "A long's stop has to sit between the liquidation price and the price now" : "A short's stop has to sit between the price now and the liquidation price", undo: p.sl } });
      if (p.tp != null) W.push({ key: 'pt' + p.id, price: p.tp, color: COL.up, style: LS.Dashed, w: 1, title: `TP ${money(at(p.tp), true)}`,
        tip: () => `${head}<br><b>Target ${fp(p.tp)}</b> · ${pct((p.tp / p.entry - 1) * 100)} from entry<br>If it fills: ${money(at(p.tp), true)}${rr(p.tp)} before the exit fee<br><small>Drag the line to move it.</small>`,
        drag: { set: v => { p.tp = v; }, ok: v => (L ? v > markOf(p) : v < markOf(p)), bad: L ? "A long's target has to be above the price now" : "A short's target has to be below the price now", undo: p.tp } });
    }
    for (const o of A.ord) {
      if (o.sym !== U.sym || o.mode !== md) continue;
      const L = o.side === 1, stp = o.kind === 'stop', what = `${L ? 'Buy' : 'Sell'} ${stp ? 'stop' : 'limit'}`;
      const oq = () => o.margin * o.lev / o.price, at = v => o.side * (v - o.price) * oq();
      const ohead = `<b>Paper ${what.toLowerCase()} ${esc(coin(o.sym))}</b> · ${money(o.margin)} × ${o.lev}× at ${fp(o.price)}`;
      W.push({ key: 'oo' + o.id, price: o.price, color: COL.pri, style: LS.Dashed, w: 1, title: `${L ? 'BUY' : 'SELL'} ${stp ? 'STOP' : 'LIMIT'}`,
        tip: () => `${ohead}<br>${stp ? (L ? 'Fills when the price rises to it' : 'Fills when the price falls to it') : (L ? 'Fills when the price dips to it' : 'Fills when the price rises to it')}<br><small>Drag the line to move it.</small>`,
        drag: { set: v => { o.price = v; }, ok: v => (stp ? (L ? v > S.lastPx : v < S.lastPx) : (L ? v < S.lastPx : v > S.lastPx)) && (o.sl == null || (L ? o.sl < v : o.sl > v)) && (o.tp == null || (L ? o.tp > v : o.tp < v)),
          bad: `A ${what.toLowerCase()} has to be ${(stp ? L : !L) ? 'above' : 'below'} the price now, between its stop and target`, undo: o.price } });
      if (o.sl) W.push({ key: 'os' + o.id, price: o.sl, color: hexA(COL.down, 0.7), style: LS.Dotted, w: 1, title: `SL ${money(at(o.sl), true)}`,
        tip: () => `${ohead}<br><b>Stop ${fp(o.sl)}</b> · ${pct((o.sl / o.price - 1) * 100)} from the entry · ${money(at(o.sl), true)} if it fills`,
        drag: { set: v => { o.sl = v; }, ok: v => (L ? v < o.price : v > o.price) && (L ? v > liqOf(1, o.price, o.lev) : v < liqOf(-1, o.price, o.lev)), bad: L ? "A long's stop goes below its entry (and above liquidation)" : "A short's stop goes above its entry (and below liquidation)", undo: o.sl } });
      if (o.tp) W.push({ key: 'ot' + o.id, price: o.tp, color: hexA(COL.up, 0.7), style: LS.Dotted, w: 1, title: `TP ${money(at(o.tp), true)}`,
        tip: () => `${ohead}<br><b>Target ${fp(o.tp)}</b> · ${pct((o.tp / o.price - 1) * 100)} from the entry · ${money(at(o.tp), true)} if it fills`,
        drag: { set: v => { o.tp = v; }, ok: v => (L ? v > o.price : v < o.price), bad: L ? "A long's target goes above its entry" : "A short's target goes below its entry", undo: o.tp } });
    }
    if (Q.on) {   // the ⚡ plan being set up on the chart: drag any of its lines to adjust
      const qd = (k, f, v, color, title) => W.push({ key: 'q' + k, price: v, color, style: LS.Solid, w: 2, title, drag: { set: x => { Q[f] = x; qRender(); }, ok: () => true, ticket: true } });
      if (!Q.mkt && Q.entry != null) qd('e', 'entry', Q.entry, COL.warn, Q.side ? `⚡ ${Q.side === 1 ? 'BUY' : 'SELL'} ${qKind().toUpperCase()}` : '⚡ ENTRY');
      if (Q.sl != null) qd('s', 'sl', Q.sl, COL.down, '⚡ STOP');
      if (Q.tp != null) qd('t', 'tp', Q.tp, COL.up, '⚡ TARGET');
    }
    const t = readT();
    const tf = (f, v, color, title) => { if (v && !isNaN(v)) W.push({ key: 'tk' + f, price: v, color, style: LS.LargeDashed, w: 1, title, drag: { set: x => { fld(f).value = x; }, ok: () => true, ticket: true } }); };
    if (T.type === 'limit') tf('price', t.price, COL.pri, 'Limit');
    tf('sl', t.sl, COL.down, 'Stop'); tf('tp', t.tp, COL.up, 'Target');
    for (const f of X.lines) { try { for (const w of f()) W.push(w); } catch (e) { console.error(e); } }
    return W;
  }
  function syncLines() {
    const W = new Map(); for (const w of wantLines()) W.set(w.key, w);
    for (const [k, v] of PL) if (!W.has(k)) { cs.removePriceLine(v.line); PL.delete(k); }
    for (const [k, w] of W) {
      if (DRAG && DRAG.key === k) continue;
      const opt = { price: w.price, color: w.color, lineWidth: w.w, lineStyle: w.style, axisLabelVisible: true, title: w.title, axisLabelTextColor: '#fff' };
      const e = PL.get(k);
      if (e) { e.line.applyOptions(opt); e.w = w; } else PL.set(k, { line: cs.createPriceLine(opt), w });
    }
  }

  // ------------------------------------------------------------------ drawings + SMC overlay (a series primitive)
  let DRAW = store.get('rd-draw-v1', {});
  // Drawings store real clock time the way a candle spans it: a candle's left edge = its open, its right edge = its close
  // (the next candle's open), its middle = halfway through. So a box around a daily candle covers 00:00–24:00 on the 1m
  // chart too (it used to start ~12 h early: the open was put at the candle's middle, so its left half meant the day
  // before). Drawings saved before 8 Dec 2026 keep the old reading (v: 1) so nothing jumps; moving one converts it.
  for (const k of Object.keys(DRAW)) for (const d of DRAW[k] || []) if (d && d.v == null) d.v = 1;
  const saveDraw = () => store.set('rd-draw-v1', DRAW);
  // drawn / moved / deleted in another desk tab: take that copy (the last tab to save used to wipe the other's drawings);
  // a drawing selected or being dragged here stays this tab's
  window.addEventListener('storage', e => {
    if (e.key !== 'rd-draw-v1' || !e.newValue) return;
    let d; try { d = JSON.parse(e.newValue); } catch (er) { return; }
    if (!d || typeof d !== 'object' || Array.isArray(d)) return;
    const keep = [SEL, PD && PD.kind === 'drawing' ? PD.d : null].filter(Boolean);
    for (const k of Object.keys(d)) {
      if (!Array.isArray(d[k])) { delete d[k]; continue; }
      d[k] = d[k].filter(x => x && Array.isArray(x.pts)).map(x => { if (x.v == null) x.v = 1; return keep.find(y => y.id === x.id) || x; });
    }
    DRAW = d;
    if (SEL && !(DRAW[U.sym] || []).includes(SEL)) { SEL = null; selUI(); }
    prim.req();
  });
  let TOOL = 'cursor', DRAFT = null, MEASURE = null, SEL = null, DRAG = null, PICK = null, SMCR = null, FVGS = null, TLS = null;
  const ONE = new Set(['hline', 'ray']), TWO = new Set(['trend', 'rect', 'fib', 'measure', 'vrp', 'vpc']), POS = new Set(['long', 'short']);
  const drawTool = t => ONE.has(t) || TWO.has(t) || POS.has(t) || t === 'pen' || t === 'zig' || t === 'wick';
  let PENS = [];   // strokes of this pencil session, newest last (Undo)
  let ZIGDRAWN = [];   // the labels of the last zig-zag drawn (tests)
  let WICKDRAWN = [];   // what the wick lines showed last (tests)
  let WKTXT = '';   // text typed in the tool bar: the lines placed until Done get it; picking the tool again starts plain
  const FIBS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

  // ---- long / short position (TradingView's tool). pts: [0] the entry at the left edge, [1] the stop and [2] the target (both on
  // the left edge), [3] the right edge at the entry price. Dollars use the paper ticket's size (margin × leverage), before fees.
  // From the box's left edge it shows what price did: filled when a candle reaches the entry, then the stop or the target, whichever a
  // candle reaches first (both in one candle = the stop; on the fill candle only the stop counts). Replays: only candles up to the clock.
  // The right edge is only the box's size: the entry waits like a resting order and the trade runs until its stop or target, the box
  // continuing fainter past the edge (a 24-candle box on 1m read "entry never reached" when price came to it an hour later).
  let POSDRAWN = [];   // what the position boxes showed last (tests)
  // like TradingView, a box's numbers show only while the mouse is over it, while it's selected, or when "Always show numbers" is on
  let HOVPOS = null;
  function posAt(x, y) {
    for (let i = POSDRAWN.length - 1; i >= 0; i--) {
      const q = POSDRAWN[i], ya = Math.min(q.yS, q.yT) - 4, yb = Math.max(q.yS, q.yT) + 4;
      if (x >= q.xl - 4 && x <= q.xr + 4 && y >= ya && y <= yb) return q.id;
      if (q.id === HOVPOS && x >= q.lx0 && x <= q.lx1 && y >= q.ly0 && y <= q.ly1) return q.id;   // on its numbers: keep them
    }
    return null;
  }
  function posNew(type, pt) {
    const L = type === 'long', E = pt.p, yE = p2y(E), ms = TF[U.tf].ms;
    let s = yE == null ? null : y2p(yE + (L ? 1 : -1) * Math.max(24, paneH() * 0.07));
    if (s == null || !isFinite(s) || s <= 0 || (L ? s >= E : s <= E)) s = E * (L ? 0.99 : 1.01);
    const rs = rt(s); if (rs > 0 && (L ? rs < E : rs > E)) s = rs;
    let tg = E + (E - s) * 2; const rtg = rt(tg); if (L ? rtg > E : rtg < E) tg = rtg;
    const l0 = t2l(pt.t), t1 = l0 == null ? pt.t + 24 * ms : Math.round(l2t(l0 + 24));
    return [{ t: pt.t, p: E }, { t: pt.t, p: s }, { t: pt.t, p: tg }, { t: t1, p: E }];
  }
  // after a handle moved: the stop stays on its side of the entry, the target on the other, the box at least one candle wide
  function posFix(d, h) {
    const L = d.type === 'long', P = d.pts, k = 1e-6;
    const above = (v, ref) => Math.max(v, ref * (1 + k)), below = (v, ref) => Math.min(v, ref * (1 - k));
    if (h === 0) {
      P[0].p = L ? below(above(P[0].p, P[1].p), P[2].p) : below(above(P[0].p, P[2].p), P[1].p);
      const l0 = t2l(P[0].t), l3 = t2l(P[3].t); if (l0 != null && l3 != null && l0 > l3 - 1) P[0].t = Math.round(l2t(l3 - 1));
    }
    if (h === 1) P[1].p = L ? below(P[1].p, P[0].p) : above(P[1].p, P[0].p);
    if (h === 2) P[2].p = L ? above(P[2].p, P[0].p) : below(P[2].p, P[0].p);
    if (h === 3) { const l0 = t2l(P[0].t), l3 = t2l(P[3].t); if (l0 != null && l3 != null && l3 < l0 + 1) P[3].t = Math.round(l2t(l0 + 1)); }
    P[1].t = P[2].t = P[0].t; P[3].p = P[0].p;
  }
  // st: wait (entry not reached yet) · stop · target · open (filled, neither hit yet). endT = the last candle the plan was followed to.
  function posResult(d) {
    const B = S.bars, n = B.length; if (!n) return null;
    const L = d.type === 'long', E = d.pts[0].p, SL = d.pts[1].p, TG = d.pts[2].p, l0 = t2l(d.pts[0].t);
    if (l0 == null) return null;
    let f = -1;
    for (let i = Math.max(0, Math.floor(l0 + 1e-9)); i < n; i++) if (B[i][3] <= E && B[i][2] >= E) { f = i; break; }
    if (f < 0) return { st: 'wait', endT: B[n - 1][0] };
    const out = (st, j, px) => ({ st, ft: B[f][0], xt: B[j][0], endT: B[j][0], px, R: (L ? px - E : E - px) / Math.abs(E - SL) });
    if (L ? B[f][3] <= SL : B[f][2] >= SL) return out('stop', f, SL);
    for (let j = f + 1; j < n; j++) {
      if (L ? B[j][3] <= SL : B[j][2] >= SL) return out('stop', j, SL);
      if (L ? B[j][2] >= TG : B[j][3] <= TG) return out('target', j, TG);
    }
    return out('open', n - 1, B[n - 1][4]);
  }
  function drawPos(g, d, P, W, sel) {
    const L = d.type === 'long', E = d.pts[0].p, SL = d.pts[1].p, TG = d.pts[2].p, dir = L ? 1 : -1;
    const xl = Math.min(P[0][0], P[3][0]), xr = Math.max(P[0][0], P[3][0]), w = Math.max(1, xr - xl), yE = P[0][1], yS = P[1][1], yT = P[2][1];
    const N = (+U.margin || 0) * (+U.lev || 1), risk = Math.abs(E - SL), rr = risk ? Math.abs(TG - E) / risk : 0, ch = v => Math.abs(v / E - 1);
    g.fillStyle = hexA(COL.up, 0.13); g.fillRect(xl, Math.min(yE, yT), w, Math.abs(yT - yE));
    g.fillStyle = hexA(COL.down, 0.13); g.fillRect(xl, Math.min(yE, yS), w, Math.abs(yS - yE));
    const r = posResult(d);
    // still waiting, or the trade runs past the right edge: the box carries on to the latest candle (or the exit), fainter and dashed
    const xe = r && r.endT != null ? t2x(r.endT) : null, xr2 = xe != null && xe > xr ? xe : xr;
    if (xr2 > xr) {
      g.fillStyle = hexA(COL.up, 0.06); g.fillRect(xr, Math.min(yE, yT), xr2 - xr, Math.abs(yT - yE));
      g.fillStyle = hexA(COL.down, 0.06); g.fillRect(xr, Math.min(yE, yS), xr2 - xr, Math.abs(yS - yE));
      g.lineWidth = 1; g.setLineDash([3, 3]);
      for (const [y, c] of [[yT, COL.up], [yS, COL.down], [yE, hexA(COL.text, 0.8)]]) { g.strokeStyle = c; g.beginPath(); g.moveTo(xr, y); g.lineTo(xr2, y); g.stroke(); }
      g.setLineDash([]);
    }
    if (r && r.ft != null) {   // from the fill to the exit (or the latest candle): a deeper shade on the side price went, a dashed path
      const xa = t2x(r.ft), xb = t2x(r.xt), yb = p2y(r.px);
      if (xa != null && xb != null && yb != null) {
        const a = Math.max(xl, xa), b = Math.min(xr2, Math.max(xb, xa + 1));
        g.fillStyle = hexA(r.R >= 0 ? COL.up : COL.down, 0.22); g.fillRect(a, Math.min(yE, yb), Math.max(1, b - a), Math.abs(yb - yE));
        g.strokeStyle = hexA(COL.text, 0.75); g.lineWidth = 1; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(xa, yE); g.lineTo(xb, yb); g.stroke(); g.setLineDash([]);
      }
    }
    g.lineWidth = sel ? 1.5 : 1;
    g.strokeStyle = COL.up; g.beginPath(); g.moveTo(xl, yT); g.lineTo(xr, yT); g.stroke();
    g.strokeStyle = COL.down; g.beginPath(); g.moveTo(xl, yS); g.lineTo(xr, yS); g.stroke();
    g.strokeStyle = hexA(COL.text, 0.8); g.beginPath(); g.moveTo(xl, yE); g.lineTo(xr, yE); g.stroke();
    const tTxt =`Target ${fp(TG)} · ${pct(dir * (TG / E - 1) * 100)}${N ? ' · ' + money(N * ch(TG), true) : ''} · ${rr.toFixed(2)}R`;
    const sTxt = `Stop ${fp(SL)} · ${pct(dir * (SL / E - 1) * 100)}${N ? ' · ' + money(-N * ch(SL)) : ''}`;
    let res = '', rc = COL.text;
    if (r) {
      const pnl = v => (N ? ' ' + money(N * dir * (v / E - 1), true) : '');
      if (r.st === 'target') { res = `✓ target in ${dur(r.xt - r.ft)}${pnl(TG)}`; rc = COL.up; }
      else if (r.st === 'stop') { res = `✗ stopped in ${dur(r.xt - r.ft)}${pnl(SL)}`; rc = COL.down; }
      else if (r.st === 'open') { res = `open ${r.R >= 0 ? '+' : '−'}${Math.abs(r.R).toFixed(2)}R${pnl(r.px)}`; rc = r.R >= 0 ? COL.up : COL.down; }
      else if (r.st === 'wait') res = 'waiting for the entry';
    }
    const e1 = `${L ? 'Long' : 'Short'} ${fp(E)} · R:R ${rr.toFixed(2)}${N ? ' · size ' + money(N) : ''}`;
    // centred on the box but kept on screen; the entry and the result sit just above / below the entry line, clear of its handles
    g.font = '600 10.5px "Geist Mono", ui-monospace, monospace';
    const half = Math.max(...[tTxt, sTxt, e1, res].map(s => g.measureText(s).width)) / 2 + 8;
    const cx = Math.min(Math.max((xl + xr) / 2, half), Math.max(half, W - half));
    const shown = !!(sel || d.stats || (d.id != null && d.id === HOVPOS));
    if (shown) {
      label(g, tTxt, cx, yT + (L ? -10 : 10), COL.up, 'center', COL.panel);
      label(g, sTxt, cx, yS + (L ? 10 : -10), COL.down, 'center', COL.panel);
      label(g, e1, cx, yE - 11, COL.text, 'center', COL.panel);
      if (res) label(g, res, cx, yE + 11, rc, 'center', COL.panel);
    }
    const eTxt = e1 + (res ? ' · ' + res : '');
    POSDRAWN.push({ id: d.id, type: d.type, rr, r, tTxt, sTxt, eTxt, res, xl, xr: xr2, yE, yS, yT, shown,
      lx0: Math.min(xl, cx - half), lx1: Math.max(xr, cx + half), ly0: Math.min(yS, yT) - 20, ly1: Math.max(yS, yT) + 20 });
  }

  function t2l(t) { return t2lOf(S.bars, TF[U.tf].ms, t); }
  function t2lOf(B, ms, t) {   // any chart's candles (the Compare chart too)
    const n = B.length; if (!n) return null;
    if (t <= B[0][0]) return (t - B[0][0]) / ms;
    if (t >= B[n - 1][0]) return n - 1 + (t - B[n - 1][0]) / ms;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (B[m][0] <= t) lo = m; else hi = m; }
    return lo + (t - B[lo][0]) / (B[hi][0] - B[lo][0]);
  }
  // the chart library answers 0 for a position between two candles (a 1m time on a 5m chart), so interpolate between them
  const t2x = t => l2xOf(chart.timeScale(), t2l(t));
  function l2xOf(ts, l) {
    if (l == null) return null;
    const i = Math.floor(l), x0 = ts.logicalToCoordinate(i);
    if (x0 == null || l === i) return x0;
    const x1 = ts.logicalToCoordinate(i + 1);
    return x1 == null ? x0 : x0 + (x1 - x0) * (l - i);
  }
  function x2t(x) {
    const B = S.bars, n = B.length, ms = TF[U.tf].ms;
    let l = chart.timeScale().coordinateToLogical(x); if (l == null || !n) return null;
    l = Math.round(l);
    if (l <= 0) return B[0][0] + l * ms;
    if (l >= n - 1) return B[n - 1][0] + (l - n + 1) * ms;
    return B[l][0];
  }
  // the exact candle position under x as a fraction (3.4 = 40 % of the way from candle 3 to candle 4), between candles too
  function x2l(x) {
    const ts = chart.timeScale(), near = ts.coordinateToLogical(x);
    if (near == null || !S.bars.length) return null;
    const i = Math.round(near), a = ts.logicalToCoordinate(i), b = ts.logicalToCoordinate(i + 1);
    if (a == null || b == null || a === b) return null;
    return i + (x - a) / (b - a);
  }
  const p2y = p => cs.priceToCoordinate(p), y2p = y => cs.coordinateToPrice(y);
  // a drawing point: exactly where the pointer is, time and price, like TradingView with the magnet off — so a box edge
  // can sit on a candle's edge or between two candles (it used to jump to the nearest candle's middle, a whole candle at a
  // time when zoomed in). Magnet: a candle's open / high / low / close close to the pointer (a few px, both ways) wins and
  // the point goes to that candle. (It used to take the nearest candle's nearest price within 36 px up or down — zoomed
  // out, that is a different candle every 2–3 px, so an end hopped from wick to wick.) o.flip (⌘ / Ctrl held) turns the
  // magnet the other way for a moment.
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const MODK = IS_MAC ? '⌘' : 'Ctrl';
  const ptOpts = (e, ty) => ({ flip: !!(IS_MAC ? e.metaKey : e.ctrlKey), touch: e.pointerType && e.pointerType !== 'mouse', edge: !!ty && EDGET(ty) });
  const EDGET = ty => ty === 'rect' || ty === 'vrp' || POS.has(ty);   // drawings whose time edges snap to candle edges (tp o.edge)

  // a box edge dropped near a candle's edge goes exactly onto it (that candle's open / close time), so a box drawn round a
  // daily candle covers 00:00–24:00 on 1m. A candle body is only ~80 % of its slot, so an edge drawn on the body's edge sat a
  // tenth of a candle inside — ~2 h on 1D, and the 1m box began at ~01:40 (user, 11 Dec). Snaps within the gap between two
  // candles plus 4 px inside the body (8 on touch); further in, the edge follows the mouse.
  function bodyW(sp) {   // the chart library's candle body width at bar spacing sp (its optimalCandlestickWidth)
    const pr = window.devicePixelRatio || 1;
    if (sp >= 2.5 && sp <= 4) return Math.floor(3 * pr) / pr;
    const k = 1 - 0.2 * Math.atan(Math.max(4, sp) - 4) / (Math.PI / 2);
    return Math.max(Math.floor(pr), Math.min(Math.floor(sp * k * pr), Math.floor(sp * pr))) / pr;
  }
  function edgeBand(touch) {
    const ts = chart.timeScale(), a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(1);
    const sp = a != null && b != null ? Math.abs(b - a) : (ts.options().barSpacing || 6), w = bodyW(sp);
    return { sp, band: Math.min(sp * 0.35, (sp - w) / 2 + Math.min(touch ? 8 : 4, 0.15 * w)) };
  }
  // l in drawing units (candle i spans i − 0.5 … i + 0.5): the candle edge it snaps to, or null
  function edgeL(l, touch) { if (l == null) return null; const { sp, band } = edgeBand(touch), e = Math.round(l - 0.5) + 0.5; return Math.abs(l - e) * sp <= band ? e : null; }
  function tp(x, y, o = {}) {
    const lx = x2l(x), te = dl2t(lx);
    let t = te == null ? x2t(x) : te, p = y2p(y), stuck = false;
    if (o.edge && !(U.magnet !== !!o.flip)) { const e = edgeL(lx, o.touch), tb = e == null ? null : dl2t(e); if (tb != null) t = tb; }
    if (U.magnet !== !!o.flip && t != null && p != null) {
      const ts = chart.timeScale(), l0 = Math.round(lx ?? t2l(t)), rad = o.touch ? 22 : 12;
      const a = ts.logicalToCoordinate(l0), b = ts.logicalToCoordinate(l0 + 1), gap = a != null && b != null ? Math.abs(b - a) : 0;
      const k = Math.min(40, Math.ceil(rad / Math.max(gap, 0.5)) + 1);
      let best = null, bd = rad;
      for (let i = l0 - k; i <= l0 + k; i++) {
        const c = S.bars[i]; if (!c) continue;
        const cx = ts.logicalToCoordinate(i); if (cx == null || Math.abs(cx - x) > rad) continue;
        for (const v of [c[1], c[2], c[3], c[4]]) { const cy = p2y(v); if (cy == null) continue; const d = Math.hypot(cx - x, cy - y); if (d < bd) { bd = d; best = [dl2t(i) ?? c[0], v]; } }
      }
      if (best) { t = best[0]; p = best[1]; stuck = true; }   // on that candle's wick: its middle
      if (!stuck && o.edge) { const e = edgeL(lx, o.touch), tb = e == null ? null : dl2t(e); if (tb != null) t = tb; }
    }
    return { t, p };
  }
  // ---- drawing time ↔ position. l = candle units with candle i's middle at i (what the chart library uses), so candle i
  // spans i − 0.5 … i + 0.5 = its open … its close. Old drawings (v: 1) put the open at the middle.
  function dl2t(l) { if (l == null) return null; const t = l2t(l + 0.5); return t == null ? null : Math.round(t); }
  function dt2l(d, t) { const l = t2l(t); return l == null ? null : d && d.v === 1 ? l : l - 0.5; }
  function dt2x(d, t) { return l2xOf(chart.timeScale(), dt2l(d, t)); }
  // an old drawing that gets moved switches to the new reading, staying exactly where it is on this chart
  function dUp(d) {
    if (!d || d.v !== 1) return;
    d.pts = d.pts.map(q => { const l = t2l(q.t), t = l == null ? null : dl2t(l); return { t: t == null ? q.t : t, p: q.p }; });
    d.v = 2;
  }
  // a zig-zag point: the high or the low (whichever is nearer the pointer) of the candle under it, since a turn is a wick's
  // tip. Past the last candle the point goes where the pointer is; ⌘ / Ctrl held places it freely anywhere.
  function zigPt(x, y, o = {}) {
    const lx = x2l(x), p = y2p(y); if (lx == null || p == null) return { t: null, p: null };
    if (o.flip) return { t: dl2t(lx), p };
    const i = Math.round(lx), c = S.bars[i];
    if (!c) return { t: dl2t(lx), p };
    const t = dl2t(i), yh = p2y(c[2]), yl = p2y(c[3]); if (yh == null || yl == null) return { t, p };
    return Math.abs(y - yh) <= Math.abs(y - yl) ? { t, p: c[2] } : { t, p: c[3] };
  }
  // ---- wick line (W), like marking a BOS by hand on TradingView: click a candle's wick and a line runs from that high (or
  // low, whichever tip is nearer the click) to the first later candle that CLOSES beyond it — a full body through is the
  // break (BOS); a wick through and back is only a sweep, so the line carries on. "Ends at: first wick through" stops it at
  // the first candle that trades past it instead. Not broken yet: dashed to the last candle. No text unless you type one
  // (the list offers BOS / CHoCH / Sweep...). Stored: pts[0] = the wick candle's middle + the level, side 'H' / 'L', text, end 'close' | 'touch'. Replays: only
  // the candles up to the clock; the forming candle never counts as a close.
  function wickPt(x, y) {
    const lx = x2l(x); if (lx == null) return null;
    const i = Math.round(lx), c = S.bars[i]; if (!c) return null;
    const t = dl2t(i), yh = p2y(c[2]), yl = p2y(c[3]); if (t == null || yh == null || yl == null) return null;
    return Math.abs(y - yh) <= Math.abs(y - yl) ? { t, p: c[2], side: 'H' } : { t, p: c[3], side: 'L' };
  }
  function barIdx(t) {   // the candle holding time t (the last one opening at or before it), -1 before the first
    const B = S.bars; let lo = 0, hi = B.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (B[m][0] <= t) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }
  function wickEnd(d) {
    const B = S.bars, n = B.length; if (!n) return null;
    const i0 = barIdx(d.pts[0].t); if (i0 < 0) return null;
    const up = d.side !== 'L', lv = d.pts[0].p, now = nowT(), touch = d.end === 'touch';
    for (let i = i0 + 1; i < n; i++) {
      if (touch ? (up ? B[i][2] > lv : B[i][3] < lv) : nextB(B[i][0], U.tf) <= now && (up ? B[i][4] > lv : B[i][4] < lv)) return { i, t: B[i][0], hit: true };
    }
    return { i: n - 1, t: B[n - 1][0], hit: false };
  }
  function drawWick(g, d, P, W, c) {
    const e = wickEnd(d), [x0, y0] = P[0]; if (!e) return;
    const xe = l2xOf(chart.timeScale(), e.i); if (xe == null) return;
    g.setLineDash(e.hit ? [] : [5, 4]); g.beginPath(); g.moveTo(x0, y0); g.lineTo(xe, y0); g.stroke(); g.setLineDash([]);
    const txt = d.text == null ? '' : String(d.text);
    if (txt) {
      g.font = '600 10.5px "Geist Mono", ui-monospace, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = c;
      g.fillText(txt, (x0 + xe) / 2, y0 + (d.side === 'L' ? 9 : -8)); g.textAlign = 'left';
    }
    WICKDRAWN.push({ id: d.id, side: d.side, p: d.pts[0].p, x0, xe, y: y0, hit: e.hit, endT: e.t, text: txt, end: d.end || 'close' });
  }
  // the label box + "Ends at" switch, in the tool's bar (next lines) and in a selected line's bar (that line)
  const WTXT = ['BOS', 'CHoCH', 'MSS', 'Sweep', 'IDM', 'EQH', 'EQL', 'BSL', 'SSL', 'Liq'];
  function wickBar(txt, end, lock) {
    return `<label class="dk-wk">Text <input data-wtxt list="dk-wtxt" maxlength="24" placeholder="add text" value="${esc(txt)}"${lock ? ' disabled' : ''}></label><datalist id="dk-wtxt">${WTXT.map(v => `<option value="${v}">`).join('')}</datalist>`
      + `<span class="dk-wk-end">${end === 'touch' ? 'Ends at the first wick through' : 'Ends at the first close through (BOS)'}</span>`;
  }
  // HH / HL / LH / LL for a zig-zag's prices: a point above the one before it is a high (the first one: above the next);
  // each high is compared with the last high, each low with the last low. Within 0.01% = EQH / EQL.
  function zigKinds(ps) {
    const out = []; let lh = null, ll = null;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i], ref = i ? ps[i - 1] : ps[1], hi = ref == null ? true : p > ref;
      let k;
      if (hi) { k = lh == null ? 'H' : Math.abs(p - lh) <= lh * 1e-4 ? 'EQH' : p > lh ? 'HH' : 'LH'; lh = p; }
      else { k = ll == null ? 'L' : Math.abs(p - ll) <= ll * 1e-4 ? 'EQL' : p < ll ? 'LL' : 'HL'; ll = p; }
      out.push({ hi, k });
    }
    return out;
  }
  // P: screen points, ps: their prices. o: { color, w, pct (each leg's % move), forming (the last leg is still forming: dashed, no label) }
  function paintZig(g, P, ps, o) {
    if (P.length < 2) return [];
    const K = zigKinds(ps), n = P.length;
    g.strokeStyle = o.color; g.lineWidth = o.w || 1.5; g.lineJoin = 'round'; g.setLineDash([]);
    g.beginPath(); g.moveTo(P[0][0], P[0][1]);
    for (let i = 1; i < (o.forming ? n - 1 : n); i++) g.lineTo(P[i][0], P[i][1]);
    g.stroke();
    if (o.forming) { g.setLineDash([4, 4]); g.beginPath(); g.moveTo(P[n - 2][0], P[n - 2][1]); g.lineTo(P[n - 1][0], P[n - 1][1]); g.stroke(); g.setLineDash([]); }
    g.lineJoin = 'miter';
    const out = [];
    for (let i = 0; i < n; i++) {
      if (o.forming && i === n - 1) continue;
      const k = K[i], col = k.k === 'HH' || k.k === 'HL' ? COL.up : k.k === 'LH' || k.k === 'LL' ? COL.down : o.color;
      label(g, k.k, P[i][0], P[i][1] + (k.hi ? -11 : 11), col, 'center', 'transparent'); out.push(k.k);
    }
    if (o.pct) for (let i = 1; i < n; i++) {
      if (Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]) < 60) continue;   // too short to label
      const ch = (ps[i] / ps[i - 1] - 1) * 100;
      label(g, pct(ch), (P[i][0] + P[i - 1][0]) / 2 + 8, (P[i][1] + P[i - 1][1]) / 2, ch >= 0 ? COL.up : COL.down, 'left', 'transparent');
    }
    return out;
  }
  // logical index → time, between candles too (the inverse of t2l)
  function l2t(l) {
    const B = S.bars, n = B.length, ms = TF[U.tf].ms; if (!n) return null;
    if (l <= 0) return B[0][0] + l * ms;
    if (l >= n - 1) return B[n - 1][0] + (l - n + 1) * ms;
    const i = Math.floor(l); return B[i][0] + (B[i + 1][0] - B[i][0]) * (l - i);
  }
  const paneW = () => chart.timeScale().width();
  // the price pane's height: the order-flow panes (Indicators → Order flow) sit under it, above the time axis
  const paneH = () => { if (chart.panes().length > 1) { try { return chart.paneSize(0).height; } catch (e) { /* older chart */ } } return box.clientHeight - chart.timeScale().height(); };

  function label(g, text, x, y, color, align, bg) {
    g.font = '600 10.5px "Geist Mono", ui-monospace, monospace';
    const w = g.measureText(text).width + 8, h = 16;
    let lx = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    g.fillStyle = bg || hexA(COL.bg.length === 7 ? COL.bg : '#0b0e14', 0.85); g.fillRect(lx, y - h / 2, w, h);
    g.fillStyle = color; g.textBaseline = 'middle'; g.fillText(text, lx + 4, y + 0.5);
  }
  // right-aligned price tags at the chart's right edge (PDH / PDL, the newest session's highs / lows): each one drawn this
  // frame is remembered per canvas, and a later one that would sit on it steps a row further out (up for a high, down for a
  // low). 19 Dec: yesterday's NY session made the day's high AND low, so "NY H 46,205.3" covered "PDH 46,205.3" exactly.
  // The list empties itself once the frame's synchronous paint is over.
  const EDGE = new WeakMap();
  function edgeList(g) { const k = g.canvas || g; let L = EDGE.get(k); if (!L) { EDGE.set(k, L = []); queueMicrotask(() => EDGE.delete(k)); } return L; }
  function edgeLabel(g, text, x, y, color, dir, bg) {
    const L = edgeList(g);
    g.font = '600 10.5px "Geist Mono", ui-monospace, monospace';
    const w = g.measureText(text).width + 8, hit = yy => L.some(r => Math.abs(r.y - yy) < 16 && r.x0 < x && x - w < r.x1);
    let yy = y; for (let n = 0; n < 6 && hit(yy); n++) yy += (dir < 0 ? -1 : 1) * 16;
    label(g, text, x, yy, color, 'right', bg); L.push({ y: yy, x0: x - w, x1: x, text });
    return yy;
  }
  function lockBadge(g, x, y) {   // a small padlock beside a locked drawing that's selected
    g.save(); g.fillStyle = COL.panel; g.strokeStyle = COL.pri; g.lineWidth = 1.2;
    g.beginPath(); if (g.roundRect) g.roundRect(x - 8, y - 8, 16, 16, 4); else g.rect(x - 8, y - 8, 16, 16); g.fill(); g.stroke();
    g.beginPath(); g.arc(x, y - 1.5, 2.6, Math.PI, 0); g.stroke(); g.fillStyle = COL.pri; g.fillRect(x - 4, y - 1, 8, 6); g.restore();
  }
  // ---- volume profile of a range (V): TradingView's fixed range volume profile with an order-flow platform's delta profile
  // beside it (deepcharts video, 16 Dec 2026: "draw a volume profile on the little range after a trend"). Drag across the
  // candles you want: rows = how much traded at each price (each candle's volume spread evenly over its high–low), the value
  // area (70% around the POC) brighter, POC / VAH / VAL lines across the box, and to its left the delta at each price (market
  // buys − market sells: green = more buying, purple = more selling, bright = at least twice the average row = a cluster).
  // VAH / VAL carry on to the right as zones (price coming back to test them is the setup the video trades) and the POC as a
  // dashed line. Shape: P (POC high, volume piled at the top), b (low) or D. The box's height follows its candles' high / low.
  // Data: the finest candles with at most VRP_MAX over the range, never coarser than the chart (1m for up to ~4 days), fetched
  // once after the box is drawn (the chart's own candles while it is drawn or dragged); live, the newest again every 30 s while
  // the range reaches them. Replay: only candles the clock has closed. Split: Binance candles; a Bybit chart borrows the same
  // coin's Binance split ("Binance flow"); FX: volume only (the CME future's), no delta. Untested: practice, not a signal.
  const VRP_IV = ['1m', '5m', '15m', '1H', '4H'], VRP_MAX = 6000, VRPC = new Map(), VRPM = new WeakMap();
  let VRPDRAWN = [], VRPBUSY = 0;   // what the range profiles showed last (tests) · loads running
  // look 'va' = the purple profile (tool 'vpc', 1 Jan 2027: "can we have another volume profile like this?"): the same drawing with other colours, fine rows, no delta
  const vrpRows = d => (d.look === 'va' ? (d.rows === 100 || d.rows === 300 ? d.rows : 1000) : d.rows === 40 || d.rows === 160 ? d.rows : 80);
  const vrpPurple = () => isLight() ? '#9333ea' : '#c084fc', vrpVA = () => isLight() ? '#ea580c' : '#f59e0b', vrpPoc = () => isLight() ? '#e11d48' : '#fb7185';
  function vrpIv(ta, tb) {   // the finest timeframe with at most VRP_MAX candles over the range, not coarser than the chart's
    const cm = TF[U.tf].ms;
    for (const iv of VRP_IV) { const ms = TF[iv].ms; if (ms > cm) break; if ((tb - ta) / ms <= VRP_MAX) return iv; }
    return U.tf;
  }
  async function vrpLoad(E, ex, sym, iv, ta, tb) {
    E.busy = true; VRPBUSY++; const ms = TF[iv].ms;
    try {
      if (ex === 'binance' && U.ex === 'bybit' && !(await symList('binance')).some(s => s.s === sym)) { E.bars = []; E.none = true; return; }
      const end = Math.min(tb, floorTo(Date.now(), ms) + ms);
      const from = E.bars && E.bars.length ? E.bars[E.bars.length - 1][0] : floorTo(ta, ms);   // live: from the newest candle again
      const ks = from < end ? await fetchRange(sym, iv, from, end, ex) : [];
      E.bars = (E.bars || []).filter(b => b[0] < from).concat(ks); E.err = '';
    } catch (e) { E.err = e.message || 'no answer'; }
    finally { E.busy = false; VRPBUSY--; E.at = Date.now(); prim.req(); if (SEL && SEL.type === 'vrp') requestAnimationFrame(() => requestAnimationFrame(() => { if (SEL && SEL.type === 'vrp' && !PD) selUI(); })); }
  }
  function vrpEntry(ex, iv, ta, tb, quick) {
    const key = [ex, U.sym, iv, ta, tb].join('|');
    let E = VRPC.get(key);
    if (!E) { if (quick) return null; E = { bars: null, at: 0, busy: false, err: '' }; VRPC.set(key, E); if (VRPC.size > 40) VRPC.delete(VRPC.keys().next().value); }
    const now = Date.now(), live = !R.on && tb > now - 2 * TF[iv].ms;   // the range reaches the newest candles
    if (!quick && !E.busy && VRPBUSY < 2 && (E.bars ? live && now - E.at > 30e3 : !E.err || now - E.at > 30e3)) vrpLoad(E, ex, U.sym, iv, ta, tb);
    return E;
  }
  // the candles for a range: { bars, ms, iv, chart (the chart's own), share(b) (market-buy share or null), wait, err, lent, none }
  function vrpSrc(ta, tb, quick) {
    let iv = vrpIv(ta, tb), bars = S.bars, wait = false, err = '';
    if (iv !== U.tf || !S.bars.length || S.bars[0][0] > ta) {   // finer candles, or the chart's own don't reach back to the range's start
      const E = vrpEntry(U.ex, iv, ta, tb, quick);
      if (E && E.bars && E.bars.length) bars = E.bars;
      else { wait = !!E && !E.err && E.bars == null; err = E ? E.err : ''; iv = U.tf; }   // the chart's candles meanwhile
    }
    const chartSrc = bars === S.bars;
    let share = b => (b[7] != null && b[5] > 0 ? b[7] / b[5] : null), lent = false, none = false;
    if (U.ex === 'bybit') {   // Bybit's candles carry no split: the same coin's Binance candles lend theirs
      const SH = vrpEntry('binance', iv, ta, tb, quick && !chartSrc);
      if (SH && SH.bars) {
        if (SH.mapAt !== SH.at) { SH.map = new Map(); for (const b of SH.bars) if (b[7] != null && b[5] > 0) SH.map.set(b[0], b[7] / b[5]); SH.mapAt = SH.at; }
        if (SH.map.size) { share = b => { const v = SH.map.get(b[0]); return v == null ? null : v; }; lent = true; }
        none = !!SH.none;
      }
      if (!lent && chartSrc) share = b => { const f = ofVB(b); return f ? f[1] / f[0] : null; };   // Order flow's borrowed flow
    } else if (U.ex === 'fx') share = () => null;
    return { bars, ms: TF[iv].ms, iv, chart: chartSrc, share, wait, err, lent, none };
  }
  function vrpBuild(src, ta, tb, N) {   // null = no candle with volume in the range
    const { bars, ms } = src, clock = R.on && !src.chart ? R.clock : null;
    let lo = Infinity, hi = -Infinity, a = -1, z = -1;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i], m = b[0] + ms / 2;
      if (m < ta) continue; if (m > tb) break;
      if (clock != null && b[0] + ms > clock) break;   // a replay shows only candles its clock has closed
      if (a < 0) a = i; z = i; if (b[3] < lo) lo = b[3]; if (b[2] > hi) hi = b[2];
    }
    if (a < 0 || !(hi > lo)) return null;
    const bw = (hi - lo) / N, tot = new Float64Array(N), buy = new Float64Array(N), sell = new Float64Array(N);
    let split = false, vol = 0, bv = 0, sv = 0;
    for (let i = a; i <= z; i++) {
      const b = bars[i], v = b[5]; if (!(v > 0)) continue;
      const s = src.share(b), x = Math.max(0, Math.min(N - 1, Math.floor((b[3] - lo) / bw))), y = Math.max(0, Math.min(N - 1, Math.floor((b[2] - lo) / bw))), k = v / (y - x + 1);
      vol += v; if (s != null) { split = true; bv += v * s; sv += v * (1 - s); }
      for (let j = x; j <= y; j++) { tot[j] += k; if (s != null) { buy[j] += k * s; sell[j] += k * (1 - s); } }
    }
    const V = VPM.va(tot, N, lo, bw, false); if (!V) return null;
    let up = 0; for (let j = 0; j < N; j++) if (lo + (j + 0.5) * bw >= (lo + hi) / 2) up += tot[j];
    const pp = (V.pocP - lo) / (hi - lo), f = vol > 0 ? up / vol : 0.5;
    const shape = pp >= 0.6 && f >= 0.55 ? 'P' : pp <= 0.4 && f <= 0.45 ? 'b' : 'D';
    return Object.assign({ lo, hi, bw, N, tot, buy, sell, split, vol, bv, sv, n: z - a + 1, t0: bars[a][0], t1: bars[z][0] + ms, shape }, V);
  }
  function vrpProfile(d, ta, tb, quick) {   // memoised: the crosshair redraws the chart on every move
    const src = vrpSrc(ta, tb, quick), N = vrpRows(d), B = src.bars, L = B[B.length - 1];
    const sig = [src.iv, src.chart, ta, tb, N, B.length, L ? L[0] + '|' + L[4] + '|' + L[5] : '', R.on ? R.clock : '', src.lent, U.ex, U.sym].join('|');
    const m = VRPM.get(d);
    if (m && m.sig === sig) return { src, P: m.P };
    const P = vrpBuild(src, ta, tb, N); VRPM.set(d, { sig, P });
    return { src, P };
  }
  const vrpQuick = d => d === DRAFT || (!!PD && PD.kind === 'drawing' && PD.d === d);
  function drawVrp(g, d, P, W, sel) {
    const xl = Math.min(P[0][0], P[1][0]), xr = Math.max(P[0][0], P[1][0]), ta = Math.min(d.pts[0].t, d.pts[1].t), tb = Math.max(d.pts[0].t, d.pts[1].t);
    const { src, P: F } = vrpProfile(d, ta, tb, vrpQuick(d)), fsz = '600 9.5px "Geist Mono", ui-monospace, monospace';
    g.font = fsz; g.textBaseline = 'middle'; g.textAlign = 'left';
    if (!F || !volOK()) {   // nothing to show yet: the box as drawn and why
      const ya = Math.min(P[0][1], P[1][1]), yb = Math.max(P[0][1], P[1][1]);
      g.strokeStyle = hexA(COL.muted, 0.8); g.lineWidth = 1; g.setLineDash([4, 3]); g.strokeRect(xl, ya, xr - xl, yb - ya); g.setLineDash([]);
      const why = !volOK() ? `no volume for ${mktName(U.sym, U.ex)}` : src.wait ? `loading ${vrpIv(ta, tb)} candles…` : 'no candles in this range yet';
      label(g, `Volume profile · ${why}`, xl, ya - 10, COL.muted, 'left');
      VRPDRAWN.push({ id: d.id, empty: true, why }); return;
    }
    const top = d.pts[0].p >= d.pts[1].p ? 0 : 1; d.pts[top].p = F.hi; d.pts[1 - top].p = F.lo;   // the box (and its handles) on its candles' high / low
    const yT = p2y(F.hi), yB = p2y(F.lo); if (yT == null || yB == null) return;
    const wBox = Math.max(0, xr - xl), wMax = Math.max(24, Math.min(wBox * 0.42, 260));
    g.fillStyle = hexA(COL.muted, 0.05); g.fillRect(xl, yT, wBox, yB - yT);
    g.strokeStyle = hexA(COL.muted, sel ? 0.95 : 0.6); g.lineWidth = 1; g.strokeRect(xl + 0.5, yT + 0.5, wBox, yB - yT);
    const rowY = j => { const ya = p2y(F.lo + j * F.bw), yb = p2y(F.lo + (j + 1) * F.bw); if (ya == null || yb == null) return null; const h = Math.abs(ya - yb); return [Math.min(ya, yb) + (h > 3 ? 0.5 : 0), Math.max(1, h > 3 ? h - 1 : h)]; };
    const pv = d.look === 'va', vaC = isLight() ? '#9333ea' : '#a855f7', lnC = pv ? vaC : COL.text, pocC = pv ? (isLight() ? '#ea580c' : '#f59e0b') : vrpPoc();
    if (pv && Math.abs(yB - yT) <= F.N) {   // rows thinner than a pixel: one bar per screen pixel, the largest row in it (rows drawn over each other would blotch)
      const px = new Map();
      for (let j = 0; j < F.N; j++) { if (!F.tot[j]) continue; const yy = p2y(F.lo + (j + 0.5) * F.bw); if (yy == null) continue; const y = Math.round(yy), q = px.get(y), va = j >= F.dn && j <= F.up; if (!q || F.tot[j] > q[0]) px.set(y, [F.tot[j], va]); }
      for (const [y, q] of px) { g.fillStyle = q[1] ? hexA(vaC, 0.5) : hexA(COL.muted, 0.36); g.fillRect(xl, y, wMax * q[0] / F.max, 1); }
    } else for (let j = 0; j < F.N; j++) {   // volume rows, from the left edge rightwards
      if (!F.tot[j]) continue; const r = rowY(j); if (!r) continue;
      const inVA = j >= F.dn && j <= F.up;
      g.fillStyle = inVA ? hexA(pv ? vaC : vrpVA(), pv ? 0.5 : 0.62) : hexA(COL.muted, 0.36); g.fillRect(xl, r[0], wMax * F.tot[j] / F.max, r[1]);
    }
    let clusters = 0;
    if (F.split && !d.nodp && !pv) {   // delta at each price, leftwards from the left edge
      let mx = 0, s = 0, c = 0; for (let j = 0; j < F.N; j++) { const v = Math.abs(F.buy[j] - F.sell[j]); if (v > mx) mx = v; if (F.tot[j]) { s += v; c++; } }
      const avg = c ? s / c : 0, dW = Math.max(18, Math.min(wMax * 0.7, 150));
      if (mx > 0) for (let j = 0; j < F.N; j++) {
        const v = F.buy[j] - F.sell[j]; if (!v) continue; const r = rowY(j); if (!r) continue;
        const strong = Math.abs(v) >= 2 * avg; if (strong) clusters++;
        const w = dW * Math.abs(v) / mx;
        g.fillStyle = hexA(v > 0 ? COL.up : vrpPurple(), strong ? 0.92 : 0.42); g.fillRect(xl - w, r[0], w, r[1]);
      }
    }
    const ext = d.ext !== false, xs = Math.max(xr, 0);
    const lines = [[F.vah, 'VAH', lnC, 1, []], [F.pocP, 'POC', pocC, 1.5, []], [F.val, 'VAL', lnC, 1, []]];
    for (const [p, nm, c, lw] of lines) {
      const y = p2y(p); if (y == null) continue;
      g.strokeStyle = hexA(c, nm === 'POC' ? 0.95 : 0.7); g.lineWidth = lw; g.beginPath(); g.moveTo(xl, y); g.lineTo(xr, y); g.stroke();
      if (ext && xr < W) {   // carried to the right: VAH / VAL as zones (one row each side), the POC dashed
        if (nm !== 'POC') { const ya = p2y(p + F.bw), yb = p2y(p - F.bw); if (ya != null && yb != null) { const h = Math.max(4, Math.abs(ya - yb)); g.fillStyle = hexA(COL.muted, 0.16); g.fillRect(xs, y - h / 2, W - xs, h); } }
        g.strokeStyle = hexA(c, nm === 'POC' ? 0.7 : 0.45); g.lineWidth = 1; g.setLineDash(nm === 'POC' ? [6, 4] : []);
        g.beginPath(); g.moveTo(xs, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
        label(g, `${nm} ${fp(p)}`, W - 4, y - 9, nm === 'POC' || pv ? c : COL.muted, 'right');
      } else if (xr + 4 < W) label(g, `${nm} ${fp(p)}`, xr + 4, y, nm === 'POC' || pv ? c : COL.muted, 'left', 'transparent');
    }
    const dl = F.bv - F.sv, fine = src.iv !== U.tf ? ` · ${src.iv}` : '';
    const head = pv ? `POC ${fp(F.pocP)} · VA ${fp(F.val)}–${fp(F.vah)}${fine}${src.wait ? ' · loading…' : ''}` : `${F.shape}-shape · POC ${fp(F.pocP)}${F.split ? ` · Δ ${dl >= 0 ? '+' : '−'}${fv(Math.abs(dl))} (${(F.bv / F.vol * 100).toFixed(0)}% buy)` : ' · volume only (no buy / sell split)'}${src.lent ? ' · Binance flow' : ''}${fine}${src.wait ? ' · loading…' : ''}`;
    if (yT - 10 > 8) { g.font = fsz; g.fillStyle = hexA(COL.muted, 0.95); g.textAlign = 'left'; g.fillText(head, Math.max(4, xl), yT - 8); }
    VRPDRAWN.push({ id: d.id, look: d.look, iv: src.iv, chart: src.chart, n: F.n, rows: F.N, poc: F.pocP, vah: F.vah, val: F.val, lo: F.lo, hi: F.hi, vol: F.vol, delta: F.split ? dl : null, buyPct: F.split ? F.bv / F.vol * 100 : null,
      shape: F.shape, split: F.split, lent: src.lent, ext, clusters, xl, xr, yT, yB, wait: src.wait, head });
  }
  function drawOne(g, d, W, sel) {
    const P = d.pts.map(q => [dt2x(d, q.t), p2y(q.p)]);
    if (P.some(q => q[0] == null || q[1] == null)) return;
    if (d.type === 'vrp') {
      drawVrp(g, d, P, W, sel);
      const Q = d.pts.map(q => [dt2x(d, q.t), p2y(q.p)]);   // the handles, after the box went onto its candles' high / low
      if (sel && d.lock) lockBadge(g, Math.min(Math.max(Q[0][0], Q[1][0]) + 14, W - 12), (Q[0][1] + Q[1][1]) / 2);
      else if (sel) for (const [x, y] of d.look === 'va' && Q.every(q => q[0] != null && q[1] != null) ? Q.concat(Q.map(q => [q[0], (Q[0][1] + Q[1][1]) / 2])) : Q) { if (x == null || y == null) continue; g.beginPath(); g.arc(x, y, 4.5, 0, Math.PI * 2); g.fillStyle = COL.bg; g.fill(); g.lineWidth = 1.5; g.strokeStyle = COL.pri; g.stroke(); }
      return;
    }
    const c = d.type === 'measure' ? (d.pts[1].p >= d.pts[0].p ? COL.up : COL.down) : COL.pri;
    g.strokeStyle = c; g.lineWidth = sel ? 2 : 1.5; g.setLineDash([]);
    const [x0, y0] = P[0];
    if (d.type === 'hline') { g.beginPath(); g.moveTo(0, y0); g.lineTo(W, y0); g.stroke(); label(g, fp(d.pts[0].p), W - 4, y0 - 10, c, 'right'); }
    else if (d.type === 'ray') { g.beginPath(); g.moveTo(x0, y0); g.lineTo(W, y0); g.stroke(); label(g, fp(d.pts[0].p), W - 4, y0 - 10, c, 'right'); }
    else if (POS.has(d.type)) drawPos(g, d, P, W, sel);
    else if (d.type === 'wick') drawWick(g, d, P, W, c);
    else if (d.type === 'zig') { ZIGDRAWN = paintZig(g, P, d.pts.map(q => q.p), { color: c, w: sel ? 2 : 1.5, pct: true }); }
    else if (d.type === 'pen') {   // smooth through the middle of each pair of points
      g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = sel ? 3 : 2; g.beginPath(); g.moveTo(x0, y0);
      for (let i = 1; i < P.length - 1; i++) g.quadraticCurveTo(P[i][0], P[i][1], (P[i][0] + P[i + 1][0]) / 2, (P[i][1] + P[i + 1][1]) / 2);
      g.lineTo(P[P.length - 1][0], P[P.length - 1][1]); g.stroke(); g.lineCap = 'butt'; g.lineJoin = 'miter';
    }
    else {
      const [x1, y1] = P[1];
      if (d.type === 'trend') { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); }
      else if (d.type === 'rect') { g.fillStyle = hexA(c, 0.12); g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)); g.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)); }
      else if (d.type === 'fib') {
        const a = d.pts[0].p, b = d.pts[1].p, xl = Math.min(x0, x1), xr = Math.max(x0, x1);
        for (let i = 0; i < FIBS.length; i++) {
          const k = FIBS[i], pr = b + (a - b) * k, y = p2y(pr); if (y == null) continue;
          if (i) { const pp = b + (a - b) * FIBS[i - 1], yp = p2y(pp); g.fillStyle = hexA(k === 0.618 || k === 0.5 ? COL.acc : COL.pri, k === 0.618 ? 0.14 : 0.06); g.fillRect(xl, Math.min(y, yp), xr - xl, Math.abs(y - yp)); }
          g.strokeStyle = hexA(k === 0.5 || k === 0.618 ? COL.acc : COL.pri, 0.9); g.lineWidth = 1; g.beginPath(); g.moveTo(xl, y); g.lineTo(xr, y); g.stroke();
          label(g, `${k} (${fp(pr)})`, xl + 2, y - 9, k === 0.5 || k === 0.618 ? COL.acc : COL.pri, 'left', 'transparent');
        }
        g.strokeStyle = hexA(COL.pri, 0.5); g.setLineDash([4, 4]); g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); g.setLineDash([]);
      } else if (d.type === 'measure') {
        g.fillStyle = hexA(c, 0.14); g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        const ch = (d.pts[1].p / d.pts[0].p - 1) * 100, bars = Math.round(t2l(d.pts[1].t) - t2l(d.pts[0].t));
        label(g, `${pct(ch)} · ${fp(d.pts[1].p - d.pts[0].p)} · ${Math.abs(bars)} bars · ${dur(Math.abs(d.pts[1].t - d.pts[0].t))}`, (x0 + x1) / 2, Math.min(y0, y1) - 12, c, 'center', COL.panel);
      }
    }
    if (sel && d.lock && P.length) {   // the padlock just right of the drawing, half way up (clear of its labels)
      const xs = P.map(q => q[0]), ys = P.map(q => q[1]), one = d.type === 'hline' || d.type === 'ray';
      const bx = one ? Math.min(Math.max(x0, 12), W - 120) : Math.min(Math.max(...xs) + 14, W - 12), by = one ? y0 - 14 : (Math.min(...ys) + Math.max(...ys)) / 2;
      lockBadge(g, bx, by);
    }
    if (sel && !d.lock) for (const [x, y] of (d.type === 'hline' ? [] : d.type === 'pen' ? [P[0], P[P.length - 1]] : P)) { g.beginPath(); g.arc(x, y, 4.5, 0, Math.PI * 2); g.fillStyle = COL.bg; g.fill(); g.lineWidth = 1.5; g.strokeStyle = COL.pri; g.stroke(); }
  }
  // fair value gaps: their own indicator, drawn with SMC on or off. Like TradingView's SMC script: a pale box over the gap from
  // its middle candle, FVG_LEN candles long (shorter when price fills the gap first), "FVG" at its right end.
  // Recent: the newest 8 not filled yet · Whole chart: every gap, filled ones fainter
  const FVG_LEN = 15;
  let FVGBOX = [];   // what was drawn last, for tests
  function drawFVG(g, W) { FVGBOX = paintFVG(g, W, { ms: TF[U.tf].ms, list: U.smcAll ? FVGS : FVGS.filter(f => !f.filled).slice(-8), t2x, p2y }); }
  // the painters below draw on any chart: o carries that chart's candles / time → x / price → y (main or Compare)
  function paintFVG(g, W, o) {
    const ms = o.ms, list = o.list, out = [], t2x = o.t2x, p2y = o.p2y;
    g.font = '600 9px "Geist Mono", ui-monospace, monospace'; g.textBaseline = 'middle';
    for (const f of list) {
      const x0 = t2x(f.t), xl = t2x(f.t + FVG_LEN * ms), xf = f.filled ? t2x(f.filled) : null;
      if (x0 == null || xl == null) continue;
      const xe = xf != null ? Math.min(xf, xl) : xl, y0 = p2y(f.top0), y1 = p2y(f.bot0);
      if (y0 == null || y1 == null || xe < 0 || x0 > W) continue;
      const c = f.dir === 1 ? COL.up : COL.fvgDn, faint = !!f.filled, y = Math.min(y0, y1), h = Math.max(1.5, Math.abs(y1 - y0)), w = Math.max(2, xe - x0);
      g.fillStyle = hexA(c, faint ? 0.08 : 0.22); g.fillRect(x0, y, w, h);
      out.push({ x0, xe: x0 + w, y, h, dir: f.dir, filled: faint });
      if (faint) continue;
      g.fillStyle = hexA(c, 0.85);
      const xr = Math.min(x0 + w, W);   // the box can run past the last candle: keep the label on screen
      if (h >= 9 && xr - x0 >= 28) { g.textAlign = 'right'; g.fillText('FVG', xr - 3, y + h / 2 + 0.5); }   // inside, right end
      else if (x0 + w + 24 < W) { g.textAlign = 'left'; g.fillText('FVG', x0 + w + 3, y + h / 2 + 0.5); }   // thin gap: just after the box
    }
    return out;
  }
  let TLBOX = [];   // what was drawn last, for tests
  function drawTL(g, W) { TLBOX = paintTL(g, W, { ts: chart.timeScale(), bars: S.bars, lines: TLS, t2l, p2y, fp }); }
  function paintTL(g, W, o) {
    const ts = o.ts, B = o.bars, t2l = o.t2l, p2y = o.p2y, fp = o.fp; if (!B.length) return [];
    const xr = ts.coordinateToLogical(W), Lr = xr == null ? B.length + 5 : Math.ceil(xr) + 1, Ln = B.length - 1, out = [];
    g.font = '600 10px "Geist Mono", ui-monospace, monospace';
    const seg = (La, Lb, at, dash) => { const xa = ts.logicalToCoordinate(La), xb = ts.logicalToCoordinate(Lb), ya = p2y(at(La)), yb = p2y(at(Lb));
      if (xa == null || xb == null || ya == null || yb == null) return null; g.setLineDash(dash); g.beginPath(); g.moveTo(xa, ya); g.lineTo(xb, yb); g.stroke(); g.setLineDash([]); return [xa, ya, xb, yb]; };
    for (const l of o.lines) {
      const L1 = t2l(l.t1), L2 = t2l(l.t2); if (L1 == null || L2 == null || L2 === L1) continue;
      const at = L => l.p1 + (l.p2 - l.p1) * (L - L1) / (L2 - L1), c = l.side === 'L' ? COL.up : COL.down, htf = !!l.htf;
      const pre = l.brkT != null, Lb = l.liveBrk != null ? t2l(l.liveBrk) : null, holding = !pre && Lb == null;
      const wid = htf ? 2 : 3;
      let box;
      if (pre) { g.strokeStyle = hexA(c, 0.5); g.lineWidth = 1.5; box = seg(L1, Lr, at, [6, 5]); }
      else if (Lb != null) {   // broken after it was drawn: solid up to the candle that closed through, then faint
        g.strokeStyle = hexA(c, htf ? 0.7 : 0.95); g.lineWidth = wid; box = seg(L1, Lb, at, []);
        g.strokeStyle = hexA(c, 0.45); g.lineWidth = 1.5; seg(Lb, Lr, at, [6, 5]);
        const xb = ts.logicalToCoordinate(Lb), yb = p2y(at(Lb));
        if (xb != null && yb != null) { g.strokeStyle = COL.warn; g.lineWidth = 2; g.beginPath(); g.moveTo(xb - 4, yb - 4); g.lineTo(xb + 4, yb + 4); g.moveTo(xb + 4, yb - 4); g.lineTo(xb - 4, yb + 4); g.stroke(); }
      } else { g.strokeStyle = hexA(c, htf ? 0.7 : 0.95); g.lineWidth = wid; box = seg(L1, Lr, at, []); }
      if (!box) continue;
      for (const [list, ring] of [[l.touches || [], false], [l.liveTouches || [], true]]) for (const t of list) {
        const L = t2l(t); if (L == null) continue;
        const x = ts.logicalToCoordinate(L), y = p2y(at(L)); if (x == null || y == null) continue;
        g.beginPath(); g.arc(x, y, pre || htf ? 2.5 : 3.5, 0, Math.PI * 2);
        if (ring) { g.fillStyle = COL.bg; g.fill(); g.lineWidth = 2; g.strokeStyle = c; g.stroke(); }   // touched after the line was drawn: hollow
        else { g.fillStyle = hexA(c, pre ? 0.55 : 1); g.fill(); g.lineWidth = 1.5; g.strokeStyle = COL.bg; g.stroke(); }
      }
      const vn = at(Ln), xn = ts.logicalToCoordinate(Ln), yn = p2y(vn);
      if (holding && xn != null && yn != null && xn > 0 && xn < W - 60) label(g, (htf ? l.htf + ' ' : '') + fp(vn), xn + 8, yn + (l.side === 'L' ? 11 : -11), c, 'left', COL.panel);
      out.push({ side: l.side, broken: !holding, pre, liveBrk: l.liveBrk, htf: l.htf || null, x0: box[0], y0: box[1], x1: box[2], y1: box[3], now: vn, nT: l.nT });
    }
    return out;
  }
  let SMCDRAWN = null;   // what drawSMC painted last, for tests
  let KPOI = null;       // POI: the untouched order blocks with their grades (smcRun)
  const POIC = '#eab308';
  const OB_UP = '#3b82f6', OB_DN = '#ec4899', OB_LEN = 15;   // order blocks: their own colours (FVGs are green / orange, supply / demand green / red)
  const POI_BOX = [['trend', 'trend'], ['pd', 'discount / premium'], ['fvg', 'FVG'], ['took', 'took liquidity'], ['ind', 'inducement']];
  const poiWhy = (q, htf) => POI_BOX.filter(([k]) => q.b[k] != null).map(([k, nm]) => `${k === 'trend' ? htf + ' ' + nm : k === 'pd' ? htf + ' ' + (q.d === 1 ? 'discount' : 'premium') : nm} ${q.b[k] ? '✓' : '✗'}`).join(' · ');
  function smcAny() { return !!(U.smc || U.choch || U.bos || U.eq || U.liq || U.zz || U.ob || U.kpoi); }   // anything that needs the SMC engine
  function drawSMC(g, W) { const d = paintSMC(g, W, { r: SMCR, all: U.smcAll, smc: U.smc, taken: U.smcTaken, choch: U.choch, bos: U.bos, eq: U.eq, liq: U.liq, zz: U.zz, ob: U.ob, poi: U.kpoi ? KPOI : null, bars: S.bars, t2x, p2y }); if (d) SMCDRAWN = d; }
  function paintSMC(g, W, o) {
    const r = o.r, t2x = o.t2x, p2y = o.p2y; if (!r) return null;
    const all = !!o.all, done = { zones: 0, eqs: 0, breaks: [], liq: 0, sweeps: 0, zz: [] };
    if (o.smc && !o.ob) {
    // Whole chart: past zones too, faint, from the order block to the candle that closed through them
    if (all) for (const z of r.zones) {
      if (!z.broken) continue;
      const x0 = t2x(z.t), x1 = t2x(z.broken), y0 = p2y(z.top), y1 = p2y(z.bot); if (x0 == null || y0 == null || y1 == null) continue;
      const xe = x1 == null ? W : x1; if (xe < 0 || x0 > W) continue;
      const c = z.type === 'demand' ? COL.up : COL.down;
      g.fillStyle = hexA(c, 0.05); g.fillRect(x0, Math.min(y0, y1), Math.max(1, xe - x0), Math.abs(y1 - y0));
      g.strokeStyle = hexA(c, 0.22); g.setLineDash([3, 3]); g.lineWidth = 1; g.strokeRect(x0, Math.min(y0, y1), Math.max(1, xe - x0), Math.abs(y1 - y0)); g.setLineDash([]);
    }
    for (const z of (all ? r.zones.filter(z => !z.broken) : r.zones.filter(z => !z.broken).slice(-6))) {
      const x0 = t2x(z.t), y0 = p2y(z.top), y1 = p2y(z.bot); if (x0 == null || y0 == null || y1 == null) continue;
      const c = z.type === 'demand' ? COL.up : COL.down;
      g.fillStyle = hexA(c, 0.11); g.fillRect(x0, Math.min(y0, y1), W - x0, Math.abs(y1 - y0));
      g.strokeStyle = hexA(c, 0.45); g.lineWidth = 1; g.strokeRect(x0, Math.min(y0, y1), W - x0, Math.abs(y1 - y0));
      label(g, z.type === 'demand' ? 'Demand' : 'Supply', x0 + 2, Math.min(y0, y1) + 9, c, 'left', 'transparent'); done.zones++;
    }
    }
    // order blocks (Indicators → Order blocks; with SMC on too it replaces SMC's supply / demand boxes): the last candle against
    // the move that broke structure, in their own colours (blue bull, pink bear) so they never blend with FVGs (green / orange)
    // or supply / demand (green / red). Contained like the FVG boxes: OB_LEN candles from the order block, shorter when price
    // comes back into it (tapped: paler, dashed) or closes through it (broken, Whole chart only: faint); "OB" at its right end.
    // Boxes of one kind that overlap become one box ("OB ×2"), and a label that would sit on another is left out.
    // Recent: the newest 3 of each kind still holding · Whole chart: all.
    if (o.ob) {
      done.obs = { fresh: 0, tapped: 0, broken: 0, rects: [], colors: [OB_UP, OB_DN] };
      const st = z => z.broken ? 'broken' : z.touched ? 'tapped' : 'fresh', RANK = { fresh: 2, tapped: 1, broken: 0 };
      const hold = r.zones.filter(z => !z.broken);
      const pick = (all ? r.zones : hold.filter(z => z.type === 'demand').slice(-3).concat(hold.filter(z => z.type === 'supply').slice(-3)))
        .map(z => ({ type: z.type, top: z.top, bot: z.bot, t: z.t, end: Math.min(z.broken || Infinity, z.touched || Infinity, z.t + OB_LEN * r.tf), state: st(z), n: 1 }))
        .sort((a, b) => a.t - b.t);
      // merge: same kind, prices overlap and times overlap → one box over both (broken ones only with broken ones)
      let G = [];
      for (const z of pick) {
        const m = G.find(q => q.type === z.type && (q.state === 'broken') === (z.state === 'broken') && z.bot < q.top && z.top > q.bot && z.t <= q.end && q.t <= z.end);
        if (!m) { G.push(Object.assign({}, z)); continue; }
        m.top = Math.max(m.top, z.top); m.bot = Math.min(m.bot, z.bot); m.t = Math.min(m.t, z.t); m.end = Math.max(m.end, z.end); m.n += z.n;
        if (RANK[z.state] > RANK[m.state]) m.state = z.state;
      }
      for (let again = true; again;) {   // a merged box can now reach another one
        again = false;
        for (let i = 0; i < G.length && !again; i++) for (let j = i + 1; j < G.length && !again; j++) {
          const a = G[i], b = G[j];
          if (a.type !== b.type || (a.state === 'broken') !== (b.state === 'broken') || !(b.bot < a.top && b.top > a.bot && b.t <= a.end && a.t <= b.end)) continue;
          a.top = Math.max(a.top, b.top); a.bot = Math.min(a.bot, b.bot); a.t = Math.min(a.t, b.t); a.end = Math.max(a.end, b.end); a.n += b.n;
          if (RANK[b.state] > RANK[a.state]) a.state = b.state;
          G.splice(j, 1); again = true;
        }
      }
      G.sort((a, b) => RANK[a.state] - RANK[b.state]);   // faint first, fresh on top
      const labs = [];
      for (const q of G) {
        const x0 = t2x(q.t), y0 = p2y(q.top), y1 = p2y(q.bot); if (x0 == null || y0 == null || y1 == null || x0 > W) continue;
        const xq = t2x(q.end), xe = xq == null ? W : Math.min(W, xq); if (xe < 0) continue;
        const dem = q.type === 'demand', c = dem ? OB_UP : OB_DN, y = Math.min(y0, y1), h = Math.max(2, Math.abs(y1 - y0)), xa = Math.max(0, x0), w = Math.max(2, xe - xa);
        const S = { fresh: [0.22, 0.95, 1.5, []], tapped: [0.1, 0.6, 1, [4, 3]], broken: [0.04, 0.3, 1, [3, 3]] }[q.state];
        g.fillStyle = hexA(c, S[0]); g.fillRect(xa, y, w, h);
        g.strokeStyle = hexA(c, S[1]); g.lineWidth = S[2]; g.setLineDash(S[3]); g.strokeRect(xa + S[2] / 2, y + S[2] / 2, Math.max(1, w - S[2]), Math.max(1, h - S[2])); g.setLineDash([]);
        done.obs[q.state]++; done.obs.rects.push({ type: q.type, state: q.state, x0: xa, x1: xa + w, y, h, n: q.n, t: q.t, end: q.end });
        if (q.state === 'broken') continue;
        // "OB" at the right end, like the FVG boxes: inside when it fits, else just after the box
        const text = 'OB' + (q.n > 1 ? ' ×' + q.n : ''), xr = Math.min(xa + w, W);
        g.font = '600 9px "Geist Mono", ui-monospace, monospace'; g.textBaseline = 'middle';
        const tw = g.measureText(text).width, inside = h >= 9 && w >= tw + 8, lx = inside ? xr - 3 - tw : xr + 3, ly = y + h / 2;
        if (!inside && lx + tw > W) continue;
        if (labs.some(l => Math.abs(l.y - ly) < 10 && lx < l.x + l.w + 2 && l.x < lx + tw + 2)) continue;
        labs.push({ x: lx, y: ly, w: tw });
        g.fillStyle = hexA(c, q.state === 'fresh' ? 0.95 : 0.7); g.textAlign = 'left'; g.fillText(text, lx, ly + 0.5);
      }
    }
    // POI (Indicators → POI): the order blocks price has not come back to yet, nearest two below (buy) and above (sell), each
    // graded by the five usual boxes (smcRun → SMC.poiBoxes): gold frame, bolder the higher the grade, "POI 4/5" on the side
    // price comes from; the nearest each side also filled. Whole chart: every untouched one.
    if (o.poi) {
      done.poi = [];
      const best = [o.poi.dn, o.poi.up].filter(Boolean), list = all ? o.poi.all : o.poi.near;
      for (const q of list) {
        const z = q.z, x0 = t2x(z.t), y0 = p2y(z.top), y1 = p2y(z.bot); if (x0 == null || y0 == null || y1 == null || x0 > W) continue;
        const top = best.includes(q), c = q.d === 1 ? COL.up : COL.down, y = Math.min(y0, y1), h = Math.max(2, Math.abs(y1 - y0)), xa = Math.max(0, x0);
        if (top) { g.fillStyle = hexA(c, 0.1); g.fillRect(xa, y, W - xa, h); }
        const k = q.grade / q.of, a = k >= 0.8 ? 1 : k >= 0.6 ? 0.75 : 0.45;
        g.strokeStyle = hexA(POIC, a); g.lineWidth = k >= 0.8 ? 2 : k >= 0.6 ? 1.5 : 1; g.strokeRect(xa, y, W - xa, h);
        label(g, `POI ${q.grade}/${q.of}`, xa + 2, q.d === 1 ? y - 9 : y + h + 9, hexA(POIC, Math.max(a, 0.7)), 'left', top ? COL.panel : 'transparent');
        done.poi.push({ d: q.d, grade: q.grade, top, y, h });
      }
    }
    // equal highs / lows (their own tick, Indicators → EQH / EQL; on with SMC): two swing highs (lows) at about the same
    // price = stops resting there (liquidity). Dotted line from the first one to the right edge while untaken.
    if (o.eq) {
    // equal lows / highs price has already taken (Indicators → keep them): faded, from the first low to the candle that took
    // it, "swept" = wick through and closed back, "broken" = closed through. Recent: the newest 6 · Whole chart: all
    // two pairs at one price (lows 1+2 and 1+3) are one level: drawn once, so they don't use up the newest-N slots
    const uniq = a => { const s = new Set(); return a.filter(e => { const k = e.kind + e.p + '|' + (e.taken || 0); if (s.has(k)) return false; s.add(k); return true; }); };
    if (o.taken) for (const e of (all ? uniq(r.eqs.filter(e => e.taken)) : uniq(r.eqs.filter(e => e.taken)).slice(-6))) {
      const x0 = t2x(e.t1), x1 = t2x(e.taken - r.tf), y = p2y(e.p); if (x0 == null || y == null) continue;
      const xe = x1 == null ? W : x1; if (xe < 0 || x0 > W) continue;
      g.strokeStyle = hexA(COL.warn, 0.38); g.setLineDash([2, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(x0, y); g.lineTo(xe, y); g.stroke(); g.setLineDash([]);
      label(g, e.kind + (e.swept ? ' swept' : ' broken'), xe + 3, y + (e.side === 'H' ? -9 : 9), hexA(COL.warn, 0.6), 'left', 'transparent');
    }
    for (const e of (all ? uniq(r.eqs.filter(e => !e.taken)) : uniq(r.eqs.filter(e => !e.taken)).slice(-4))) {
      const x0 = t2x(e.t1), y = p2y(e.p); if (x0 == null || y == null) continue;
      g.strokeStyle = hexA(COL.warn, 0.85); g.setLineDash([2, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(x0, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
      label(g, e.kind, W - 4, y + (e.side === 'H' ? -9 : 9), COL.warn, 'right', 'transparent'); done.eqs++;
    }
    }
    // liquidity (Indicators → Liquidity; on with SMC): stops rest above swing highs (buy-side, BSL) and below swing lows
    // (sell-side, SSL). Untaken ones: a dotted line from the swing to the right edge (Recent: the nearest 3 above and 3 below
    // the price · Whole chart: all). Taken by a wick that closed back = a sweep: a short line from the level to that candle.
    if (o.liq) {
      const LQ = '#8b5cf6', px = r.forming ? r.forming.c : null, lv = (r.liq || []).filter(l => l.kind === 'swing');
      const side = s => { const a = lv.filter(l => l.side === s); if (all || px == null) return all ? a : a.slice(-3); return a.sort((p, q) => Math.abs(p.p - px) - Math.abs(q.p - px)).slice(0, 3); };
      for (const l of side('H').concat(side('L'))) {
        const x0 = t2x(l.t), y = p2y(l.p); if (x0 == null || y == null || x0 > W) continue;
        g.strokeStyle = hexA(LQ, 0.8); g.setLineDash([1, 3]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(Math.max(0, x0), y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
        label(g, l.side === 'H' ? 'BSL' : 'SSL', W - 4, y + (l.side === 'H' ? -9 : 9), LQ, 'right', 'transparent'); done.liq++;
      }
      for (const w of (all ? r.sweeps : r.sweeps.slice(-6))) {
        const x0 = t2x(w.levelT), x1 = t2x(w.t), y = p2y(w.p); if (x1 == null || y == null || x1 < 0 || x1 > W) continue;
        const xa = x0 == null ? 0 : Math.max(0, x0), hi = w.dir === -1;
        g.strokeStyle = hexA(LQ, 0.5); g.setLineDash([3, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(xa, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]);
        g.strokeStyle = LQ; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x1 - 3, y - 3); g.lineTo(x1 + 3, y + 3); g.moveTo(x1 + 3, y - 3); g.lineTo(x1 - 3, y + 3); g.stroke();
        label(g, (w.kind === 'swing' ? (hi ? 'BSL' : 'SSL') : w.kind) + ' swept', x1 + 5, y + (hi ? -9 : 9), LQ, 'left', 'transparent'); done.sweeps++;
      }
    }
    // ZigZag (Indicators → ZigZag): the swing points joined — two highs in a row keep the higher, two lows the lower — each
    // labelled HH / HL / LH / LL, then a dashed leg to the furthest price since the last one (not confirmed yet).
    if (o.zz) {
      const Z = [];
      for (const s of r.swings) {
        const last = Z[Z.length - 1];
        if (last && last.side === s.side) { if (s.side === 'H' ? s.p >= last.p : s.p <= last.p) Z[Z.length - 1] = s; continue; }
        Z.push(s);
      }
      const use = all ? Z : Z.slice(-30), pts = use.map(s => ({ t: s.t, p: s.p }));
      const lz = use[use.length - 1], B = o.bars || [];
      let fm = null;
      if (lz) for (const b of B) if (b[0] > lz.t && (lz.side === 'H' ? !fm || b[3] < fm.p : !fm || b[2] > fm.p)) fm = { t: b[0], p: lz.side === 'H' ? b[3] : b[2] };
      if (fm && (lz.side === 'H' ? fm.p < lz.p : fm.p > lz.p)) pts.push(fm); else fm = null;
      const P = pts.map(q => [t2x(q.t), p2y(q.p)]), ok = P.every(q => q[0] != null && q[1] != null);
      if (ok && P.length >= 2) done.zz = paintZig(g, P, pts.map(q => q.p), { color: hexA(COL.text, 0.75), w: 1.5, forming: !!fm });
    }
    const BR = r.breaks.filter(b => b.kind === 'CHoCH' ? o.choch : o.bos);   // CHoCH and BOS each by their own tick
    for (const b of (all ? BR : BR.slice(-8))) {
      const x0 = t2x(b.fromT), x1 = t2x(b.t), y = p2y(b.p); if (x0 == null || x1 == null || y == null) continue;
      done.breaks.push(b.kind);
      const c = b.dir === 1 ? COL.up : COL.down;
      g.strokeStyle = c; g.setLineDash([5, 3]); g.lineWidth = 1; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]);
      label(g, b.kind, (x0 + x1) / 2, y + (b.dir === 1 ? -9 : 9), c, 'center', 'transparent');
    }
    return done;
  }
  // previous day high / low: yesterday's daily candle of this market (UTC days; FX skips the weekend), fetched once a day
  // per market. In a replay "yesterday" is the day before the replay clock, a day that has fully closed: no peeking.
  // Earlier days (pdhlAll): enough daily candles to reach back past the first loaded candle, so every day on the chart
  // carries its own PDH / PDL (the day before's high / low) across that day, like TradingView's previous-day lines.
  let PDAY = null, PDK = '', PDN = 0, PDBUSY = '', PDFAIL = { key: '', at: 0 };
  const pdWant = (all, bars, d0) => !all || !bars.length ? 3 : Math.max(3, Math.min(1000, Math.ceil((d0 - bucket(bars[0][0], '1D')) / DAY) + 3));
  // the daily candles before d0 → yesterday ({ t, h, l }) + each earlier day's own levels ({ t: that day, h / l: the day before's })
  function pdFrom(k, d0, key) {
    const ks = (k || []).filter(c => c[0] < d0), p = ks[ks.length - 1];
    return p ? { key, d0, t: p[0], h: p[2], l: p[3], past: ks.slice(1).map((c, i) => ({ t: c[0], h: ks[i][2], l: ks[i][3] })) } : null;
  }
  function pdCheck() {
    if (!U.pdhl || TF[U.tf].ms >= WEEK || U.tf === '1M') { if (PDAY || PDK) { PDAY = null; PDK = ''; PDN = 0; prim.req(); legend(); } return; }
    const d0 = bucket(nowT(), '1D'), key = U.ex + '|' + U.sym + '|' + d0, n = pdWant(U.pdhlAll, S.bars, d0), busy = key + '|' + n;
    if ((key === PDK && PDN >= n) || busy === PDBUSY || (PDFAIL.key === key && Date.now() - PDFAIL.at < 30e3)) return;
    if (PDAY && PDAY.key !== key) { PDAY = null; prim.req(); legend(); }
    PDBUSY = busy;
    api().klines(U.sym, '1D', { end: d0 - 1, limit: n }).then(k => {
      if (PDBUSY !== busy) return; PDBUSY = '';
      const now = U.ex + '|' + U.sym + '|' + bucket(nowT(), '1D');
      if (now !== key) return pdCheck();   // the market or the day changed while this was loading
      PDK = key; PDN = n; PDAY = pdFrom(k, d0, key); prim.req(); legend();
      pdCheck();   // more candles loaded (scrolled back) while this was on its way
    }).catch(() => { if (PDBUSY === busy) { PDBUSY = ''; PDFAIL = { key, at: Date.now() }; } });
  }
  // their own colour (21 Dec, user: "the previous day low and previous day high is hard to see"): they were drawn in the blue
  // that trend lines, structure lines and order-block boxes use too, 1.5 px, with plain text tags. Now cyan (no other mark uses it),
  // a 2 px line, tags filled in that colour and the price on the price axis (pdAxis); a level above / below the view gets a filled
  // ▲ / ▼ tag that steps under the legend's text instead of sitting on it.
  const pdCol = () => isLight() ? '#0e7490' : '#22d3ee', pdInk = () => isLight() ? '#ffffff' : '#0b0e14';
  const legendCovers = () => coversOf(box, [document.querySelector('.dk-qt'), document.querySelector('.tt')], [document.querySelector('[data-legend]')]);
  function drawPD(g, W) { paintPD(g, W, { pd: PDAY, all: U.pdhlAll, t2x, p2y, fp, ph: paneH(), covers: legendCovers }); }
  function paintPD(g, W, o) {
    const pd = o.pd, t2x = o.t2x, p2y = o.p2y, fp = o.fp, past = !!(o.all && pd.past && pd.past.length), C = pdCol(), INK = pdInk();
    g.font = '600 10px "Geist Mono", ui-monospace, monospace';
    const cv = o.covers ? o.covers() : [], onCover = (l, r, y) => cv.some(q => l < q.r && r > q.l && y + 8 > q.t && y - 8 < q.b);
    if (past) {   // earlier days: thinner and fainter, each across its own day, tagged at the day's end when there is room
      g.lineWidth = 1; g.textAlign = 'right'; g.textBaseline = 'middle';
      for (const q of pd.past) {
        const xa = t2x(q.t), xb = t2x(Math.min(q.t + DAY, pd.d0)); if (xa == null || xb == null || xb <= 0 || xa >= W) continue;
        const x0 = Math.max(0, xa), x1 = Math.min(W, xb), w = x1 - x0;
        for (const [p, name] of [[q.h, 'PDH'], [q.l, 'PDL']]) {
          const y = p2y(p); if (y == null) continue;
          g.strokeStyle = hexA(C, 0.55); g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
          const txt = w >= 130 ? name + ' ' + fp(p) : w >= 44 ? name : '';
          const ty = y + (name === 'PDH' ? -7 : 7);
          if (txt && !onCover(x1 - 4 - g.measureText(txt).width, x1 - 4, ty)) {   // remembered, so today's edge tags step around it just after midnight (the day ends near the edge); never on the legend's text
 g.fillStyle = hexA(C, 0.85); g.fillText(txt, x1 - 4, ty);
            edgeList(g).push({ y: ty, x0: x1 - 4 - g.measureText(txt).width, x1: x1 - 4, text: txt });
          }
        }
      }
      g.textAlign = 'left';
    }
    // today's: from yesterday's open to now — or, with the earlier days drawn, from today's open (each day its own pair)
    const xa = t2x(past ? pd.d0 : pd.t), x0 = xa == null ? 0 : Math.max(0, xa); if (x0 >= W) return;
    const PH = o.ph > 0 ? o.ph : Infinity;
    for (const [p, name] of [[pd.h, 'PDH'], [pd.l, 'PDL']]) {
      const y = p2y(p); if (y == null) continue;
      // above / below the view (a big day: 11 Dec BTC's PDH sat 3,000 over price): a tag on that edge so it's never out of
      // sight; one row in from the edge, clear of the structure lines' Strong / Weak tag there
      if (y < 0 || y > PH) {
        const top = y < 0, txt = (top ? '▲ ' : '▼ ') + name + ' ' + fp(p);
        g.font = '600 10.5px "Geist Mono", ui-monospace, monospace';
        const w = g.measureText(txt).width + 8, x1 = W - 4, L = edgeList(g);
        // under (over) whatever legend text sits at that edge, never on it, and a row past the other one when both are off the view
        let ly = top ? 30 : PH - 28;
        for (let k = 0, r, e; k < 8; k++) {
          if ((r = cv.find(q => x1 - w < q.r && x1 > q.l && ly + 8 > q.t && ly - 8 < q.b))) ly = top ? r.b + 9 : r.t - 9;
          else if ((e = L.find(q => Math.abs(q.y - ly) < 16 && q.x0 < x1 && x1 - w < q.x1))) ly = e.y + (top ? 17 : -17);
          else break;
        }
        label(g, txt, x1, ly, INK, 'right', C); L.push({ y: ly, x0: x1 - w, x1, text: txt }); continue;
      }
      g.strokeStyle = C; g.lineWidth = 2; g.beginPath(); g.moveTo(x0, y); g.lineTo(W, y); g.stroke();
      edgeLabel(g, name + ' ' + fp(p), W - 4, y + (name === 'PDH' ? -10 : 10), INK, name === 'PDH' ? -1 : 1, C);   // filled: readable over the newest candles
    }
  }
  // the highest high and lowest low of the candles on screen, like TradingView's high / low labels: a faint line from
  // that candle to the price axis and its price. Follows scrolling and zooming; in a replay only candles up to the clock exist.
  function drawHiLo(g, W) { paintHiLo(g, W, { bars: S.bars, ts: chart.timeScale(), p2y, fp, covers: () => coversOf(box, [document.querySelector('.dk-qt'), document.querySelector('.tt')], [document.querySelector('[data-legend]')]) }); }
  // what sits on a chart (Buy / Sell box, a table, the legend's text lines), in that chart's px, for labels to step around
  function coversOf(host, els, texts) {
    const cr = host.getBoundingClientRect(), covers = [];
    const add = r => { if (r.width > 0 && r.height > 0) covers.push({ l: r.left - cr.left - 2, r: r.right - cr.left + 2, t: r.top - cr.top - 1, b: r.bottom - cr.top + 1 }); };
    for (const el of els) if (el && !el.hidden && el.offsetParent) add(el.getBoundingClientRect());
    for (const lg of texts) if (lg && lg.offsetParent) { const rg = document.createRange(); rg.selectNodeContents(lg); for (const r of rg.getClientRects()) add(r); }
    return covers;
  }
  function paintHiLo(g, W, o) {
    const B = o.bars, ts = o.ts, p2y = o.p2y, fp = o.fp, n = B.length, r = ts.getVisibleLogicalRange(); if (!n || !r) return;
    const i0 = Math.max(0, Math.ceil(r.from)), i1 = Math.min(n - 1, Math.floor(r.to)); if (i1 - i0 < 2) return;
    const covers = o.covers();
    let hi = i0, lo = i0;
    for (let i = i0; i <= i1; i++) { if (B[i][2] > B[hi][2]) hi = i; if (B[i][3] < B[lo][3]) lo = i; }
    for (const [i, p, tag, dy] of [[hi, B[hi][2], 'High', -1], [lo, B[lo][3], 'Low', 1]]) {
      const x = ts.logicalToCoordinate(i), y = p2y(p); if (x == null || y == null) continue;
      const txt = `${tag} ${fp(p)}`;
      g.font = '600 10.5px "Geist Mono", ui-monospace, monospace';
      const w = g.measureText(txt).width + 10; let ly = y + dy * 11;
      let lx = x + 7; if (lx + w > W - 4) lx = x - 7 - w; lx = Math.max(2, lx);   // right of the candle, or left of it at the chart's edge
      // step around what sits on the chart (Buy / Sell box, Trend table, the legend's text): beside it, or under it
      const hit = (x, y) => covers.find(r => x < r.r && x + w > r.l && y + 8 > r.t && y - 8 < r.b);
      for (let k = 0, r; k < 6 && (r = hit(lx, ly)); k++) {
        if (r.r + 6 + w <= W - 4 && !hit(r.r + 6, ly)) lx = r.r + 6;
        else if (r.l - 6 - w >= 2 && !hit(r.l - 6 - w, ly)) lx = r.l - 6 - w;
        else ly = r.b + 9;   // no room beside it: just under it
      }
      g.strokeStyle = hexA(COL.muted, 0.45); g.lineWidth = 1; g.setLineDash([1, 3]); g.beginPath(); g.moveTo(Math.max(x + 4, lx + w), y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
      g.fillStyle = hexA(COL.panel, 0.9); g.fillRect(lx, ly - 8, w, 16);
      g.strokeStyle = hexA(COL.muted, 0.4); g.strokeRect(lx + 0.5, ly - 7.5, w - 1, 15);
      g.fillStyle = COL.text; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText(txt, lx + 5, ly + 0.5);
    }
  }
  // countdown to the candle's close just under the price label, like TradingView's: mm:ss, hh:mm:ss, then days. Live charts
  // only (hidden in a replay, and while a market is shut: its newest candle has already ended)
  const CD_GAP = 17;   // the price label's height with the 11 px axis font
  function cdText() {
    if (R.on || !S.bars.length) return '';
    const b = S.bars[S.bars.length - 1], left = nextB(b[0], U.tf) - Date.now();
    if (!(left > 0)) return '';
    const t = Math.floor(left / 1000), d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), p = v => String(v).padStart(2, '0');
    return d >= 1 ? `${d}d ${h}h` : h >= 1 ? `${p(h)}:${p(m)}:${p(t % 60)}` : `${p(m)}:${p(t % 60)}`;
  }
  const cdCol = () => { const b = S.bars[S.bars.length - 1], o = candleOpts(); return b && b[4] < b[1] ? o.downColor : o.upColor; };
  const lightCol = c => { const m = /^#([0-9a-f]{6})$/i.exec(c || ''); if (!m) return false; const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 170; };
  const CDV = {
    coordinate() { const b = S.bars[S.bars.length - 1], y = b ? cs.priceToCoordinate(b[4]) : null; return y == null ? -999 : y + CD_GAP; },
    text: () => cdText(), visible: () => !!cdText(), tickVisible: () => false,
    backColor: () => cdCol(), textColor: () => (lightCol(cdCol()) ? '#131722' : '#ffffff'),
  };
  // PDH / PDL's price on the price axis, filled in their colour like an order line's, while the level is in view
  const pdAxP = k => (U.pdhl && PDAY && TF[U.tf].ms < WEEK && U.tf !== '1M' ? PDAY[k] : null);
  const pdAxY = k => { const p = pdAxP(k), y = p == null ? null : cs.priceToCoordinate(p); return y == null || y < 0 || y > paneH() ? null : y; };
  const pdAxis = k => ({ coordinate: () => { const y = pdAxY(k); return y == null ? -999 : y; }, text: () => { const p = pdAxP(k); return p == null ? '' : cs.priceFormatter().format(p); },   // as the axis writes prices
    visible: () => pdAxY(k) != null, tickVisible: () => false, backColor: () => pdCol(), textColor: () => pdInk() });
  const PDAX = { h: pdAxis('h'), l: pdAxis('l') };
  let cdWas = '';
  setInterval(() => { if (document.hidden) return; const t = cdText(); if (t !== cdWas) { cdWas = t; prim.req(); } }, 1000);
  const prim = {
    _p: null,
    attached(p) { this._p = p; }, detached() { this._p = null; },
    req() { if (this._p) this._p.requestUpdate(); },
    updateAllViews() { /* drawn from state */ },
    paneViews() { return VIEWS; },
    priceAxisViews() { return [CDV, PDAX.h, PDAX.l]; },
  };
  const VIEWS = [
    { zOrder: () => 'bottom', renderer: () => ({ draw: target => target.useMediaCoordinateSpace(s => { if (U.vp && volOK()) { s.context.save(); drawVP(s.context, s.mediaSize.width); s.context.restore(); } else if (VPM.X) VPM.clear(); if (U.smcFvg && FVGS && !X.smcOff) { s.context.save(); drawFVG(s.context, s.mediaSize.width); s.context.restore(); } if (smcAny() && !X.smcOff) drawSMC(s.context, s.mediaSize.width); xDraw(s.context, s.mediaSize.width, 'bottom'); }) }) },
    { zOrder: () => 'top', renderer: () => ({ draw: target => target.useMediaCoordinateSpace(s => {
      const g = s.context, W = s.mediaSize.width;
      if (U.hilo) { g.save(); drawHiLo(g, W); g.restore(); }
      if (U.tline && TLS) { g.save(); drawTL(g, W); g.restore(); }
      if (U.pdhl && PDAY) { g.save(); drawPD(g, W); g.restore(); }
      if (U.bt && U.ex !== 'fx') { g.save(); drawBT(g); g.restore(); } else if (BTM.hits.length) BTM.clearHits();
      POSDRAWN = []; WICKDRAWN = []; VRPDRAWN = [];
      for (const d of DRAW[U.sym] || []) drawOne(g, d, W, d === SEL);
      if (DRAFT) drawOne(g, DRAFT, W, DRAFT.type !== 'pen');
      if (MEASURE) drawOne(g, MEASURE, W, false);
      xDraw(g, W, 'top');
    }) }) },
  ];
  function xDraw(g, W, z) { for (const f of X.draw) { g.save(); try { f(g, W, z); } catch (e) { console.error(e); } g.restore(); } }
  cs.attachPrimitive(prim);

  function distSeg(px, py, x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy;
    const k = L ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / L)) : 0;
    return Math.hypot(px - (x0 + k * dx), py - (y0 + k * dy));
  }
  // what the pointer is on. Lines, a box's edges and its corners grab a drawing; the INSIDE of a box (rectangle, long / short
  // position) is see-through like on TradingView: a click there opens the trade menu and a drag pans the chart, so a box never
  // stands between you and an order. fill: true = every box's inside counts (the trade menu's "Box here" chips), a drawing =
  // only that one's (a selected box moves by its inside)
  const BOXT = d => !!d && (d.type === 'rect' || d.type === 'vrp' || POS.has(d.type));
  const DNAME = { wick: 'Wick line', trend: 'Trend line', hline: 'Line', ray: 'Ray', rect: 'Box', vrp: 'Volume profile', fib: 'Fib', long: 'Long position', short: 'Short position', zig: 'Zig-zag', pen: 'Pencil line' };
  function hitDrawing(x, y, touch, fill) {
    const list = DRAW[U.sym] || [], hr = touch ? 18 : 10, lr = touch ? 12 : 6;
    const near = (v, a) => Math.abs(v - a) < lr, along = (v, a, b) => v >= Math.min(a, b) - lr && v <= Math.max(a, b) + lr;
    const inside = (d, xl, xr, ya, yb) => (fill === true || fill === d) && x >= xl && x <= xr && y >= ya && y <= yb;
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i], P = d.pts.map(q => [dt2x(d, q.t), p2y(q.p)]);
      if (P.some(q => q[0] == null || q[1] == null)) continue;
      if (d.type !== 'hline' && d.type !== 'pen') { let bh = -1, bd = hr; for (let h = 0; h < P.length; h++) { const dd = Math.hypot(P[h][0] - x, P[h][1] - y); if (dd < bd) { bd = dd; bh = h; } } if (bh >= 0) return { d, h: bh }; }
      const [x0, y0] = P[0], x1 = P[1] ? P[1][0] : 0, y1 = P[1] ? P[1][1] : 0;
      let hit = false;
      if (d.type === 'hline') hit = Math.abs(y - y0) < lr;
      else if (d.type === 'ray') hit = Math.abs(y - y0) < lr && x > x0 - lr;
      else if (d.type === 'trend') hit = distSeg(x, y, x0, y0, x1, y1) < lr;
      else if (d.type === 'wick') { const e = wickEnd(d), xe = e ? l2xOf(chart.timeScale(), e.i) : null; if (xe != null && along(x, x0, xe) && near(y, y0)) return { d, h: 0 }; }
      else if (d.type === 'pen') { for (let s = 1; s < P.length && !hit; s++) hit = distSeg(x, y, P[s - 1][0], P[s - 1][1], P[s][0], P[s][1]) < 7; }
      else if (d.type === 'zig') { for (let s = 1; s < P.length && !hit; s++) hit = distSeg(x, y, P[s - 1][0], P[s - 1][1], P[s][0], P[s][1]) < lr; }
      else if (d.type === 'rect' || d.type === 'vrp') {
        const xl = Math.min(x0, x1), xr = Math.max(x0, x1), ya = Math.min(y0, y1), yb = Math.max(y0, y1);
        if (d.look === 'va' && along(y, ya, yb) && (near(x, xl) || near(x, xr))) return { d, h: Math.abs(x - x0) <= Math.abs(x - x1) ? 0 : 1, side: true };   // purple profile: a side stretches it
        hit = (along(x, xl, xr) && (near(y, ya) || near(y, yb))) || (along(y, ya, yb) && (near(x, xl) || near(x, xr)));
        if (!hit && inside(d, xl, xr, ya, yb)) return { d, h: -1, fill: true };
      }
      else if (POS.has(d.type)) {   // the green line sets the target, the red one the stop, the right edge how long; the entry line and left edge move it
        const xl = Math.min(x0, P[3][0]), xr = Math.max(x0, P[3][0]), yS = P[1][1], yT = P[2][1], ya = Math.min(yS, yT), yb = Math.max(yS, yT);
        if (along(x, xl, xr) && near(y, yT)) return { d, h: 2 };
        if (along(x, xl, xr) && near(y, yS)) return { d, h: 1 };
        if (along(y, ya, yb) && near(x, xr)) return { d, h: 3 };
        hit = (along(x, xl, xr) && near(y, y0)) || (along(y, ya, yb) && near(x, xl));
        if (!hit && inside(d, xl, xr, ya, yb)) return { d, h: -1, fill: true };
      }
      else if (d.type === 'fib') hit = x >= Math.min(x0, x1) && x <= Math.max(x0, x1) && FIBS.some(k => { const yy = p2y(d.pts[1].p + (d.pts[0].p - d.pts[1].p) * k); return yy != null && Math.abs(y - yy) < 6; });
      if (hit) return { d, h: -1 };
    }
    return null;
  }
  function hitLine(y) {
    let best = null;
    for (const [k, e] of PL) {
      if (!e.w.drag) continue;
      const yy = p2y(e.w.price); if (yy == null) continue;
      const d = Math.abs(yy - y); if (d < 7 && (!best || d < best.d)) best = { d, key: k, e };
    }
    return best;
  }

  // ---- pointer handling: draw, drag lines / drawings, pick a price or a replay start
  const lock = on => chart.applyOptions({ handleScroll: !on, handleScale: !on });
  const loc = e => { const r = box.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const inPane = (x, y) => x >= 0 && y >= 0 && x < paneW() && y < paneH();
  let PD = null, PTOUCH = false;   // pointer down state · the last press was a finger / pen
  box.addEventListener('pointerdown', e => {
    PTOUCH = e.pointerType !== 'mouse';
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const { x, y } = loc(e);
    if (!inPane(x, y)) return;
    const hadMeasure = !!MEASURE && TOOL !== 'measure';
    if (hadMeasure) { MEASURE = null; prim.req(); }
    if (PICK) { PD = { kind: 'pick', x, y }; return; }
    if (TOOL === 'pen') {
      e.stopPropagation(); e.preventDefault();
      const q = penPt(x, y); if (q) { DRAFT = { type: 'pen', pts: [q] }; PD = { kind: 'pen' }; prim.req(); }
      return;
    }
    if (TOOL === 'zig') {
      e.stopPropagation(); e.preventDefault();
      const pt = zigPt(x, y, ptOpts(e)); if (pt.t == null || pt.p == null) return;
      if (!DRAFT || DRAFT.type !== 'zig') DRAFT = { type: 'zig', pts: [pt, Object.assign({}, pt)] };
      else {
        const fixed = DRAFT.pts.slice(0, -1), last = fixed[fixed.length - 1];
        if (last && last.t === pt.t && last.p === pt.p) { zigFinish(); return; }
        DRAFT.pts = fixed.concat([pt, Object.assign({}, pt)]);
      }
      zigHint(); prim.req(); return;
    }
    if (TOOL === 'wick') {
      e.stopPropagation(); e.preventDefault();
      const w = wickPt(x, y); if (!w) { toast('Click on a candle: the line starts from its high or low, whichever is nearer'); return; }
      const o = addDrawing({ type: 'wick', pts: [{ t: w.t, p: w.p }], side: w.side, text: WKTXT, end: U.wkEnd === 'touch' ? 'touch' : 'close' });
      PENS.push(o.id); wickHint(); return;
    }
    if (POS.has(TOOL)) {   // one click: the entry; the stop and target start ~7 % of the pane away (2R), the box 24 candles wide
      e.stopPropagation(); e.preventDefault();
      const pt = tp(x, y, ptOpts(e, TOOL)); if (pt.t == null || pt.p == null) return;
      const ty = TOOL, o = addDrawing({ type: ty, pts: posNew(ty, pt) }); setTool('cursor');
      SEL = o; selUI(); prim.req();
      toast(`${ty === 'long' ? 'Long' : 'Short'} position: drag the green line for the target, the red one for the stop, the right edge for how long · drag inside the box to move it while it's selected (otherwise a click inside opens the trade menu)`);
      return;
    }
    if (TWO.has(TOOL) || ONE.has(TOOL)) {
      e.stopPropagation(); e.preventDefault();
      const pt = tp(x, y, ptOpts(e, TOOL === 'vpc' ? 'vrp' : TOOL)); if (pt.t == null || pt.p == null) return;
      if (ONE.has(TOOL)) { addDrawing({ type: TOOL, pts: [pt] }); setTool('cursor'); return; }
      if (!DRAFT) { DRAFT = Object.assign({ type: TOOL }, TOOL === 'vpc' ? { type: 'vrp', look: 'va', ext: false } : null, { pts: [pt, Object.assign({}, pt)] }); PD = { kind: 'draft', x, y }; if (TOOL === 'measure') MEASURE = null; prim.req(); }
      else { DRAFT.pts[1] = pt; finishDraft(); }
      return;
    }
    const L = hitLine(y);
    if (L) { e.stopPropagation(); e.preventDefault(); lock(true); DRAG = { key: L.key, e: L.e, price: L.e.w.price }; PD = { kind: 'line' }; return; }
    const H = hitDrawing(x, y, PTOUCH, BOXT(SEL) && !SEL.lock ? SEL : null);
    if (H && H.d.lock) { SEL = H.d; selUI(); prim.req(); return; }   // locked: select only (to unlock it); the chart pans as usual
    if (H) {
      e.stopPropagation(); e.preventDefault(); lock(true);
      SEL = H.d; selUI(); prim.req();
      // grabbing an end: keep the gap between the pointer and the end, so the end doesn't jump to the pointer on the first move
      dUp(H.d);
      const g = H.h >= 0 ? [dt2x(H.d, H.d.pts[H.h].t), p2y(H.d.pts[H.h].p)] : null;
      PD = { kind: 'drawing', h: H.h, d: H.d, l0: x2l(x), p0: y2p(y), off: g && g[0] != null && g[1] != null ? [g[0] - x, g[1] - y] : [0, 0], orig: H.d.pts.map(q => Object.assign({}, q)), side: H.d.side, fill: !!H.fill, x, y, at: Date.now() };
      return;
    }
    const desel = !!SEL;
    if (SEL) { SEL = null; selUI(); prim.req(); }
    // a plain click / tap on the candles opens the trade menu at that price (on release, if the pointer stayed put) —
    // not when the click only closed a menu, dropped a selection or cleared a measurement
    if (TOOL === 'cursor' || TOOL === 'cross') PD = { kind: 'tap', x, y, at: Date.now(), skip: desel || hadMeasure || Date.now() - MN.closed < 400 };
  }, true);
  window.addEventListener('pointermove', e => {
    const { x, y } = loc(e);
    if (DRAFT && DRAFT.type === 'pen') {
      if (e.pointerType === 'mouse' && !e.buttons) { penEnd(); return; }   // released outside the window
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const c of evs.length ? evs : [e]) {
        const m = loc(c), L = DRAFT.pts[DRAFT.pts.length - 1];
        if (!inPane(m.x, m.y) || DRAFT.pts.length >= 4000 || Math.hypot(m.x - L.x, m.y - L.y) < 2) continue;
        const q = penPt(m.x, m.y); if (q) DRAFT.pts.push(q);
      }
      prim.req(); return;
    }
    if (DRAFT && DRAFT.type === 'zig') { if (inPane(x, y)) { const pt = zigPt(x, y, ptOpts(e)); if (pt.t != null && pt.p != null) { DRAFT.pts[DRAFT.pts.length - 1] = pt; prim.req(); } } return; }
    if (DRAFT) { const pt = tp(x, y, ptOpts(e, DRAFT.type)); if (pt.t != null && pt.p != null) { DRAFT.pts[1] = pt; prim.req(); } return; }
    if (!PD) { hover(x, y); return; }
    if (PD.kind === 'line' && DRAG) {
      const v = rt(y2p(y)); if (!isFinite(v)) return;
      DRAG.price = v; DRAG.e.line.applyOptions({ price: v, title: DRAG.e.w.dragTitle ? DRAG.e.w.dragTitle(v) : DRAG.e.w.title.split(' ')[0] + ' ' + fp(v) });
      ltip.hidden = true;
    } else if (PD.kind === 'drawing') {
      const d = PD.d;
      if (d.type === 'wick') { const w = wickPt(x + PD.off[0], y + PD.off[1]); if (w) { d.pts[0] = { t: w.t, p: w.p }; d.side = w.side; } }
      else if (PD.h >= 0) { const pt = (d.type === 'zig' ? zigPt : tp)(x + PD.off[0], y + PD.off[1], ptOpts(e, d.type)); if (pt.t != null && pt.p != null) { d.pts[PD.h] = pt; if (POS.has(d.type)) posFix(d, PD.h); } }
      else {
        // the whole drawing follows the hand smoothly (it used to move a whole candle at a time); moved in candles, not
        // in clock time, so it keeps its width across a weekend gap
        const l = x2l(x), p = y2p(y); if (l == null || p == null || PD.l0 == null) return;
        let dl = l - PD.l0; const dp = p - PD.p0;
        if (EDGET(d.type)) {   // a box moved near a candle edge lands on it with its left side, like a drawn edge
          const ls = PD.orig.map(q => t2l(q.t)).filter(v => v != null), l0 = ls.length ? Math.min(...ls) : null;
          if (l0 != null) { const to = l0 + dl, k = Math.round(to), { sp, band } = edgeBand(ptOpts(e).touch); if (Math.abs(to - k) * sp <= band) dl = k - l0; }
        }
        d.pts = PD.orig.map(q => { const lq = t2l(q.t), t = lq == null ? null : l2t(lq + dl); return { t: t == null ? q.t : Math.round(t), p: q.p + dp }; });
      }
      prim.req();
    }
  });
  window.addEventListener('pointercancel', () => { if (DRAFT && DRAFT.type === 'pen') penEnd(); });
  window.addEventListener('pointerup', e => {
    const { x, y } = loc(e);
    if (DRAFT && DRAFT.type === 'pen') { penEnd(); return; }
    // press-drag-release draws in one go; a plain click leaves the draft open for a second click
    if (DRAFT && PD && PD.kind === 'draft') { const d0 = PD; PD = null; if (Math.hypot(x - d0.x, y - d0.y) > 8) finishDraft(); return; }
    if (!PD) return;
    const pd = PD; PD = null;
    if (pd.kind === 'pick') { if (Math.hypot(x - pd.x, y - pd.y) < 6) doPick(x, y); return; }
    if (pd.kind === 'tap') {
      if (!pd.skip && Math.hypot(x - pd.x, y - pd.y) < 5 && Date.now() - pd.at < 600 && Date.now() - LP.at > 900 && !PICK && !DRAFT && !MN.el && inPane(x, y)) menuOpen(x, y, snapAt(x, y), { at: true });
      return;
    }
    if (pd.kind === 'line' && DRAG) {
      lock(drawTool(TOOL));
      const w = DRAG.e.w, v = DRAG.price; DRAG = null;
      if (w.drag.ticket) { w.drag.set(v); renderTicket(); }
      else if (w.drag.commit) w.drag.commit(v);   // the admin layer asks before it changes a real order
      else if (w.drag.ok(v)) { w.drag.set(v); changed(); }
      else { toast(w.drag.bad, 'down'); }
      syncLines();
      return;
    }
    if (pd.kind === 'drawing') {
      lock(false);
      // a click without a drag inside the selected box: see-through like the rest of it, so it only drops the selection
      if (pd.fill && Math.hypot(x - pd.x, y - pd.y) < 5 && Date.now() - pd.at < 600) { pd.d.pts = pd.orig; SEL = null; selUI(); prim.req(); return; }
      if (pd.orig && JSON.stringify(pd.orig) !== JSON.stringify(pd.d.pts)) { LASTMOVE = { d: pd.d, pts: pd.orig, side: pd.side }; selUI(); }
      saveDraw(); prim.req();
    }
  });
  // hovering a trade line (or its price label) shows what it means in dollars
  const ltip = document.createElement('div');
  ltip.className = 'dk-ltip'; ltip.hidden = true; ltip.setAttribute('role', 'tooltip');
  $('.dk-chart').appendChild(ltip);
  function lineTip(x, y) {
    let best = null, bd = 7;
    if (!PD && !PICK && !DRAFT && x >= 0 && y >= 0 && x < box.clientWidth && y < paneH()) {
      for (const [, e] of PL) { if (!e.w.tip) continue; const yy = p2y(e.w.price); if (yy == null) continue; const d = Math.abs(yy - y); if (d < bd) { bd = d; best = e; } }
    }
    if (!best) { ltip.hidden = true; return; }
    const html = typeof best.w.tip === 'function' ? best.w.tip() : best.w.tip;
    if (ltip._h !== html) { ltip.innerHTML = html; ltip._h = html; }
    ltip.hidden = false;
    const W = box.clientWidth, w = ltip.offsetWidth, h = ltip.offsetHeight, yy = p2y(best.w.price);
    ltip.style.left = Math.max(6, Math.min(W - w - 6, x + 18 + w > W - 70 ? x - w - 18 : x + 18)) + 'px';
    ltip.style.top = Math.max(6, yy - h - 10 < 6 ? yy + 12 : yy - h - 10) + 'px';
  }
  // while you pick a price on the chart: a line follows the pointer and says what it will be (BUY LIMIT 0.7254 −1.6%),
  // greyed out with the reason when that price can't be used
  const GH = document.createElement('div');
  GH.className = 'dk-ghost'; GH.hidden = true; GH.setAttribute('aria-hidden', 'true'); GH.innerHTML = '<span></span>';
  $('.dk-chart').appendChild(GH);
  function ghostAt(x, y) {
    if (!PICK || PICK.kind === 'replay' || x == null || !inPane(x, y) || !S.lastPx) { GH.hidden = true; return; }
    const sp = snapAt(x, y); if (!sp) { GH.hidden = true; return; }
    const v = sp.p, yy = p2y(v); if (yy == null) { GH.hidden = true; return; }
    const px = S.lastPx, f = PICK.field, from = (a, b) => pct((a / b - 1) * 100);
    let lab, tone = '', bad = '';
    if (f === 'q-entry') {
      const s = Q.side, k = s === 1 ? (v < px ? 'limit' : 'stop') : (v > px ? 'limit' : 'stop');
      lab = `${s === 1 ? 'BUY' : 'SELL'} ${k.toUpperCase()} ${fp(v)} · ${from(v, px)}`; tone = s === 1 ? 'up' : 'down';
      bad = qEntryBad(v) ? 'at the price' : '';
    } else if (f === 'q-sl') {
      const e = qEntry(), s = Q.side || (v < e ? 1 : -1);
      lab = `STOP ${fp(v)} · ${from(v, e)}${Q.side ? '' : s === 1 ? ' · long' : ' · short'}`; tone = 'down';
      if (Q.side && !okFor(Q.side, e, v, true)) bad = `${Q.side === 1 ? 'below' : 'above'} the entry`;
    } else if (f === 'q-tp') {
      const e = qEntry(), r = Q.sl != null ? Math.abs(v - e) / Math.abs(e - Q.sl) : null;
      lab = `TARGET ${fp(v)} · ${from(v, e)}${r ? ' · ' + r.toFixed(2) + 'R' : ''}`; tone = 'up';
      if (!okFor(qSide(), e, v, false)) bad = `${qSide() === 1 ? 'above' : 'below'} the entry`;
    } else lab = `${String(PICK.label || { price: 'limit price', sl: 'stop', tp: 'target' }[f] || 'price').toUpperCase()} ${fp(v)} · ${from(v, px)}`;
    GH.className = 'dk-ghost' + (tone ? ' ' + tone : '') + (bad ? ' bad' : '');
    GH.firstChild.textContent = bad ? `${lab} — ${bad}` : lab;
    GH.style.left = box.offsetLeft + 'px'; GH.style.width = paneW() + 'px'; GH.style.top = (box.offsetTop + yy) + 'px';
    GH.hidden = false;
  }
  // picking where a replay starts (TradingView's Select bar): the candle under the pointer and everything after it is greyed
  // out — what the replay will hide — behind a blue line, with the start time
  const CUT = document.createElement('div');
  CUT.className = 'dk-cut'; CUT.hidden = true; CUT.setAttribute('aria-hidden', 'true'); CUT.innerHTML = '<span></span>';
  $('.dk-chart').appendChild(CUT);
  function cutAt(x, y) {
    const last = lastBar();
    if (!PICK || PICK.kind !== 'replay' || x == null || !inPane(x, y) || !last) { CUT.hidden = true; return; }
    const t = x2t(x), b = t == null ? null : bucket(t, U.tf), xc = b == null || b > last[0] ? null : t2x(b);
    if (xc == null) { CUT.hidden = true; return; }
    const xl = Math.max(0, xc - (chart.timeScale().options().barSpacing || 6) / 2), w = paneW() - xl;
    if (w <= 1) { CUT.hidden = true; return; }
    CUT.style.left = (box.offsetLeft + xl) + 'px'; CUT.style.top = box.offsetTop + 'px'; CUT.style.width = w + 'px'; CUT.style.height = Math.max(paneH(), box.clientHeight - chart.timeScale().height()) + 'px';   // down to the time axis, order-flow panes too
    CUT.firstChild.textContent = `✂ Replay from ${tnice(b)}`;
    CUT.classList.toggle('lft', xl < 120); CUT.classList.toggle('flip', xl > paneW() - 120);   // at the edges the time label stays inside the chart
    CUT.hidden = false;
  }
  box.addEventListener('pointerleave', () => { ltip.hidden = true; GH.hidden = true; CUT.hidden = true; if (HOVPOS != null) { HOVPOS = null; prim.req(); } });
  function hover(x, y) {
    lineTip(x, y); plusAt(x, y); ghostAt(x, y); cutAt(x, y);
    const hp = !PICK && !drawTool(TOOL) && inPane(x, y) ? posAt(x, y) : null;
    if (hp !== HOVPOS) { HOVPOS = hp; prim.req(); }
    let c = '';
    if (PICK) c = 'c-pick';
    else if (drawTool(TOOL)) c = 'c-draw';
    else if (inPane(x, y) && hitLine(y)) c = 'c-ns';
    else if (inPane(x, y)) { const H = hitDrawing(x, y, false, BOXT(SEL) && !SEL.lock ? SEL : null); if (H && !H.d.lock) c = POS.has(H.d.type) && (H.h === 1 || H.h === 2) ? 'c-ns' : H.d.look === 'va' && H.h >= 0 ? 'c-ew' : 'c-move'; }   // locked: no move cursor
    if (!c && TOOL === 'cross') c = 'c-cross';
    box.className = 'dk-canvas' + (c ? ' ' + c : '');
  }
  function finishDraft() {
    const d = DRAFT; DRAFT = null;
    if (d.type === 'measure') { MEASURE = d; setTool('cursor'); prim.req(); return; }
    const o = addDrawing(d); setTool('cursor');
    if (d.type === 'vrp') { SEL = o; selUI(); prim.req(); requestAnimationFrame(() => requestAnimationFrame(() => { if (SEL === o) selUI(); })); }   // its options + numbers in the bar
  }
  // zig-zag: the last point follows the pointer until the next click; Finish keeps the clicked ones (2 or more)
  function zigFinish() {
    const d = DRAFT; if (!d || d.type !== 'zig') return;
    const pts = d.pts.slice(0, -1).filter((q, i, a) => !i || q.t !== a[i - 1].t || q.p !== a[i - 1].p);
    DRAFT = null;
    if (pts.length >= 2) { addDrawing({ type: 'zig', pts }); toast(`Zig-zag saved: ${pts.length} points. Click it to move it or drag a point.`); }
    setTool('cursor');
  }
  function zigUndo() {
    if (!DRAFT || DRAFT.type !== 'zig') return;
    const fixed = DRAFT.pts.slice(0, -1);
    if (fixed.length <= 1) DRAFT = null; else { fixed.pop(); DRAFT.pts = fixed.concat([Object.assign({}, DRAFT.pts[DRAFT.pts.length - 1])]); }
    zigHint(); prim.req();
  }
  function zigHint() {
    const n = DRAFT && DRAFT.type === 'zig' ? DRAFT.pts.length - 1 : 0;
    hint(n ? `Zig-zag: ${n} point${n > 1 ? 's' : ''} · click the next turn${phone() ? '' : ' · double-click or Enter to finish'}`
      : `Zig-zag: click each swing high and low in turn. Points snap to the candle's high or low${phone() ? '' : ` (hold ${MODK} for a free point)`} and are labelled HH / HL / LH / LL.`,
    n ? [['Undo point', zigUndo], ['Finish', zigFinish], ['Cancel', () => setTool('cursor')]] : [['Cancel', () => setTool('cursor')]]);
  }
  function addDrawing(d) {
    const o = { id: Date.now() + Math.random(), type: d.type, v: d.v === 1 ? 1 : 2, pts: d.pts.map(q => ({ t: q.t, p: q.p })) };
    for (const k of ['side', 'text', 'end', 'ext', 'nodp', 'rows', 'look']) if (d[k] != null) o[k] = d[k];
    (DRAW[U.sym] = DRAW[U.sym] || []).push(o);
    const L = DRAW[U.sym];
    if (L.length > 200) {   // too many: the oldest unlocked one goes (said, so it isn't a mystery)
      const i = L.findIndex(x => !x.lock); if (i >= 0) { const g = L.splice(i, 1)[0]; toast(`200 drawings on ${U.sym}: the oldest unlocked one (${DNAME[g.type] || g.type}) was removed.`); }
    }
    saveDraw(); prim.req();
    return o;
  }
  // ---- pencil: one stroke per press. Stored as time + price, so it stays on its candles when the chart moves
  function penPt(x, y) { const t = dl2t(x2l(x)), p = y2p(y); return t == null || p == null ? null : { t, p: +p.toPrecision(8), x, y }; }
  function penThin(P, eps) {   // keeps the points that shape the line (Ramer–Douglas–Peucker, in screen pixels)
    const keep = new Uint8Array(P.length), todo = [[0, P.length - 1]]; keep[0] = keep[P.length - 1] = 1;
    while (todo.length) {
      const [a, b] = todo.pop(); let m = -1, far = eps;
      for (let i = a + 1; i < b; i++) { const d = distSeg(P[i].x, P[i].y, P[a].x, P[a].y, P[b].x, P[b].y); if (d > far) { far = d; m = i; } }
      if (m >= 0) { keep[m] = 1; todo.push([a, m], [m, b]); }
    }
    return P.filter((q, i) => keep[i]);
  }
  function penEnd() {
    const d = DRAFT; DRAFT = null; PD = null;
    if (d && d.pts.length >= 2) { let eps = 0.6, pts = penThin(d.pts, eps); while (pts.length > 240) { eps *= 1.5; pts = penThin(d.pts, eps); } PENS.push(addDrawing({ type: 'pen', pts }).id); }
    prim.req();
  }
  function penUndo() { const id = PENS.pop(); if (id == null) return; DRAW[U.sym] = (DRAW[U.sym] || []).filter(d => d.id !== id); saveDraw(); prim.req(); }
  // arrow keys on a selected drawing: ← → one candle, ↑ ↓ one pixel of price (Shift: 10)
  function nudgeSel(k, big) {
    const d = SEL; if (!d) return; const n = big ? 10 : 1;
    if (d.lock) { lockedMsg(); return; }
    if (!LASTMOVE || LASTMOVE.d !== d || !LASTMOVE.nudge) LASTMOVE = { d, pts: d.pts.map(q => Object.assign({}, q)), side: d.side, nudge: true };
    if (d.type === 'wick') {
      let i = barIdx(d.pts[0].t), side = d.side === 'L' ? 'L' : 'H';
      if (k === 'ArrowLeft' || k === 'ArrowRight') i += (k === 'ArrowRight' ? 1 : -1) * n; else side = k === 'ArrowUp' ? 'H' : 'L';
      i = Math.max(0, Math.min(S.bars.length - 1, i)); const c = S.bars[i], t = c ? dl2t(i) : null;
      if (c && t != null) { d.pts = [{ t, p: side === 'H' ? c[2] : c[3] }]; d.side = side; }
    } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const s = (k === 'ArrowRight' ? 1 : -1) * n;
      d.pts = d.pts.map(q => { const l = t2l(q.t), t = l == null ? null : l2t(l + s); return { t: t == null ? q.t : Math.round(t), p: q.p }; });
    } else {
      const dy = (k === 'ArrowUp' ? -1 : 1) * n;
      d.pts = d.pts.map(q => { const y = p2y(q.p), p = y == null ? null : y2p(y + dy); return { t: q.t, p: p == null || !isFinite(p) ? q.p : +p.toPrecision(10) }; });
    }
    saveDraw(); selUI(); prim.req();
  }
  function removeSel() { if (!SEL) return; delDrawing(SEL); }   // the Delete key / button: with Undo
  // locked drawings: no dragging, nudging or deleting by mistake (click it, then Unlock). Undo puts back the last move.
  let LASTMOVE = null, FINDI = -1;   // { d, pts, nudge } the drawing before its last drag / nudges · Next's place in the list
  const lockedMsg = () => toast('This drawing is locked. Click it, then Unlock, to move or delete it.');
  function setDrawLock(d, on) {
    if (on) d.lock = true; else delete d.lock;
    saveDraw(); selUI(); prim.req(); toast(on ? 'Drawing locked: it can\'t be moved or deleted by mistake.' : 'Drawing unlocked.');
  }
  function offScreen(d) {   // by candle number, so it's right straight after a scroll
    const ls = d.pts.map(q => dt2l(d, q.t)), r = chart.timeScale().getVisibleLogicalRange();
    if (!r || ls.some(v => v == null)) return true;
    return Math.max(...ls) < r.from || Math.min(...ls) > r.to;
  }
  // scroll the chart to a drawing (same zoom), e.g. one nudged or dragged away on another timeframe
  function showDrawing(d) {
    const ls = d.pts.map(q => dt2l(d, q.t)).filter(v => v != null); if (!ls.length) return;
    const ts = chart.timeScale(), r = ts.getVisibleLogicalRange(), w = r ? r.to - r.from : 120, mid = (Math.min(...ls) + Math.max(...ls)) / 2;
    ts.setVisibleLogicalRange({ from: mid - w / 2, to: mid + w / 2 });
    requestAnimationFrame(() => requestAnimationFrame(() => { if (SEL === d) selUI(); }));   // the bar again once the chart has scrolled (Show it goes)
  }
  function findNext() {
    const L = DRAW[U.sym] || []; if (!L.length) { toast(`No drawings on ${U.sym}.`); return; }
    FINDI = (L.indexOf(SEL) + 1) % L.length; SEL = L[FINDI]; showDrawing(SEL); selUI(); prim.req();
  }
  // the trade menu's "Box here: Delete" (any drawing under the click), with Undo
  function delDrawing(d) {
    if (d.lock) { lockedMsg(); return; }
    const sym = U.sym, list = DRAW[sym] || [], i = list.indexOf(d); if (i < 0) return;
    list.splice(i, 1); if (SEL === d) SEL = null; saveDraw(); selUI(); prim.req();
    hint(`${DNAME[d.type] || 'Drawing'} deleted`, [['Undo', () => { const l = DRAW[sym] = DRAW[sym] || []; l.splice(Math.min(i, l.length), 0, d); saveDraw(); prim.req(); hint(); }], ['OK', () => hint()]]);
  }
  // 🗑 clear this coin's chart: your drawings only, or a clean chart = the drawings plus every overlay on the candles switched
  // off (volume, order flow and RSI panes stay). Both can be undone. Overlays go through their own tick boxes, so each
  // add-on (sessions, A+, RD, trade marks...) tidies up exactly as when you untick it by hand.
  const CLEAN = ['ema20', 'ema50', 'ema200', 'bt', 'vp', 'hilo', 'pdhl', 'smcFvg', 'ob', 'tline', 'smc', 'choch', 'bos', 'eq', 'liq', 'zz', 'kpoi', 'aplus', 'poi', 'wins'];
  const sessBox = () => $('[data-indpop] [data-sess-on]');
  function tick(i, on) { if (i && i.checked !== on) { i.checked = on; i.dispatchEvent(new Event('change', { bubbles: true })); } }
  function setInd(k, on) { const i = $(`[data-indpop] [data-ind="${k}"]`); if (i) tick(i, on); else U[k] = on; }
  function clearAsk() {
    const sym = U.sym, n = (DRAW[sym] || []).filter(d => !d.lock).length, nl = (DRAW[sym] || []).length - n, sb = sessBox(), ov = CLEAN.filter(k => U[k]).length + (sb && sb.checked ? 1 : 0), tm = tmCount(false);
    const w = [n ? `${n} drawing${n === 1 ? '' : 's'}` : '', ov ? `${ov} indicator${ov === 1 ? '' : 's'} on the candles` : '', tm ? `${tm} trade mark${tm === 1 ? '' : 's'}` : ''].filter(Boolean);
    const what = w.length > 1 ? w.slice(0, -1).join(', ') + ' and ' + w[w.length - 1] : w.join('');
    if (!what) { hint(`Nothing to clear on ${esc(sym)}: no ${nl ? 'unlocked ' : ''}drawings, no indicators on the candles and no trade marks${nl ? ` (${nl} locked drawing${nl === 1 ? ' stays' : 's stay'})` : ''}`, [['OK', () => hint()]]); return; }
    hint(`Clear ${esc(sym)}? ${what}${nl ? ` (${nl} locked drawing${nl === 1 ? ' stays' : 's stay'})` : ''}`, [n ? [`Drawings${ov ? ' only' : ''}`, () => clearRun(false)] : null, ov ? [n ? 'Drawings + indicators' : 'Indicators off', () => clearRun(true)] : null, tm ? ['Trade marks', clearTm] : null, ['Cancel', () => hint()]].filter(Boolean));
  }
  function clearRun(all) {
    const sym = U.sym, held = (DRAW[sym] || []).filter(d => d.lock), kept = (DRAW[sym] || []).filter(d => !d.lock), snap = {}, sb = sessBox(), sWas = !!(sb && sb.checked);
    DRAW[sym] = held; SEL = null; saveDraw(); touchUI();   // locked drawings stay
    if (all) { CLEAN.forEach(k => { snap[k] = !!U[k]; }); CLEAN.forEach(k => setInd(k, false)); tick(sb, false); saveUI(); headUI(); legend(); }   // snapshot first: SMC off also unticks CHoCH / BOS / EQ / liquidity
    prim.req();
    const undo = () => {
      DRAW[sym] = kept.concat(DRAW[sym] || []); saveDraw();
      if (all) { CLEAN.forEach(k => setInd(k, snap[k])); Object.assign(U, snap); saveUI(); headUI(); smcSchedule(); setMarkers(); legend(); if (sWas) tick(sessBox(), true); }
      prim.req(); hint(); toast(`${sym} is back as it was${all && snap.tline ? ' (auto trend lines are drawn fresh)' : ''}.`);
    };
    hint(`${esc(sym)} cleared${kept.length ? ` · ${kept.length} drawing${kept.length === 1 ? '' : 's'} removed` : ''}${all ? ' · indicators off (Indicators menu turns them back on)' : ''}`, [['Undo', undo], ['OK', () => hint()]]);
  }
  function wickHint() {
    const n = PENS.length;
    hint(`<span class="dk-wk-h">Wick line: click a wick${n ? ` · ${n} drawn` : ''}</span>${wickBar(WKTXT, U.wkEnd)}`,
      [[U.wkEnd === 'touch' ? 'End at the close' : 'End at the first wick', () => { U.wkEnd = U.wkEnd === 'touch' ? 'close' : 'touch'; saveUI(); wickHint(); }], ...(n ? [['Undo', () => { penUndo(); wickHint(); }]] : []), ['Done', () => setTool('cursor')]]);
  }
  function setTool(t) {
    if (t === 'magnet') { U.magnet = !U.magnet; saveUI(); toolUI(); toast(U.magnet ? `Magnet on: a point near a candle's open / high / low / close snaps to it${phone() ? '' : ` · hold ${MODK} to place it freely`}` : `Magnet off${phone() ? '' : ` · hold ${MODK} to snap for a moment`}`); return; }
    if (t === 'clear') { clearAsk(); return; }
    if (t === 'cut') { if (selecting()) clearPick(); else { if (TOOL !== 'cursor') setTool('cursor'); selectBar(); } return; }
    if (drawTool(t) && selecting()) clearPick();
    TOOL = t; DRAFT = null; PENS = []; lock(drawTool(t)); toolUI();
    if (t === 'pen') hint('Pencil: drag on the chart to draw', [['Undo', penUndo], ['Done', () => setTool('cursor')]]);
    else if (t === 'zig') zigHint();
    else if (t === 'wick') { WKTXT = ''; wickHint(); }
    else if (t === 'vpc') hint('Purple volume profile: drag across the candles you want. Purple = the value area (70% of the volume), orange = POC. Stretch or move it afterwards', [['Cancel', () => setTool('cursor')]]);
    else if (t === 'vrp') hint('Volume profile: drag across the candles you want (the range after a trend, a day, a swing). It shows the volume at each price, the value area, POC, VAH / VAL and the delta at each price', [['Lesson', () => window.open('/learn/volume-profile-colours', '_blank', 'noopener')], ['Cancel', () => setTool('cursor')]]);
    else if (t !== 'cursor' && t !== 'cross') { hint(`${{ trend: 'Trend line', hline: 'Horizontal line', ray: 'Horizontal ray', rect: 'Rectangle', fib: 'Fibonacci', measure: 'Measure', long: 'Long position', short: 'Short position' }[t]}: ${POS.has(t) ? 'tap the chart at the entry price' : ONE.has(t) ? 'tap the chart at the price' : 'drag across the chart, or tap two points'}`, [['Cancel', () => setTool('cursor')]]); }
    else hint();
    if (phone()) root.classList.toggle('tools-open', false);
    prim.req();
  }
  // phones: otherwise the browser takes a finger drag for scrolling and cancels the stroke after a few points
  const touchUI = () => { box.style.touchAction = drawTool(TOOL) || SEL ? 'none' : ''; };
  function toolUI() { $$('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === TOOL || (b.dataset.tool === 'magnet' && U.magnet) || (b.dataset.tool === 'cut' && selecting()))); touchUI(); }
  const hintEl = $('[data-hint]');
  function hint(text, btns) {
    if (!text) { hintEl.hidden = true; hintEl.innerHTML = ''; return; }
    hintEl.innerHTML = `<span>${text}</span>${(btns || []).map((b, i) => `<button type="button" data-h="${i}">${esc(b[0])}</button>`).join('')}`;
    hintEl.hidden = false; hintEl._b = btns || [];
  }
  hintEl.addEventListener('click', e => { const b = e.target.closest('[data-h]'); if (b && hintEl._b[+b.dataset.h]) hintEl._b[+b.dataset.h][1](); });
  // typing in the text box: the selected wick line's text, or (tool on) the text the next lines get
  hintEl.addEventListener('input', e => {
    const i = e.target.closest('[data-wtxt]'); if (!i) return;
    const v = i.value.slice(0, 24);
    if (SEL && SEL.type === 'wick' && !SEL.lock) { SEL.text = v; saveDraw(); prim.req(); }
    else if (TOOL === 'wick') WKTXT = v;
  });

  function selUI() {
    touchUI();
    if (SEL) {
      const d = SEL, st = POS.has(d.type) ? [[d.stats ? 'Numbers on hover only' : 'Always show numbers', () => { d.stats = !d.stats; if (!d.stats) delete d.stats; saveDraw(); selUI(); prim.req(); }]] : [];
      const lk = [[d.lock ? 'Unlock' : 'Lock', () => setDrawLock(d, !d.lock)]];
      const um = !d.lock && LASTMOVE && LASTMOVE.d === d ? [['Undo move', () => { d.pts = LASTMOVE.pts; if (LASTMOVE.side) d.side = LASTMOVE.side; LASTMOVE = null; saveDraw(); selUI(); prim.req(); }]] : [];
      const sh = offScreen(d) ? [['Show it', () => showDrawing(d)]] : [], nx = (DRAW[U.sym] || []).length > 1 ? [['Next', findNext]] : [];
      const wk = d.type === 'wick' && !d.lock ? [[d.end === 'touch' ? 'End at the close' : 'End at the first wick', () => { d.end = d.end === 'touch' ? 'close' : 'touch'; saveDraw(); selUI(); prim.req(); }]] : [];
      const vq = d.type === 'vrp' ? VRPDRAWN.find(q => q.id === d.id) : null, vset = (k, v) => { if (v == null) delete d[k]; else d[k] = v; saveDraw(); selUI(); prim.req(); };
      const vr = d.type === 'vrp' && !d.lock ? [[d.ext === false ? 'Carry VAH / VAL right' : 'Stop at the box', () => vset('ext', d.ext === false ? null : false)], ...(vq && vq.split && d.look !== 'va' ? [[d.nodp ? 'Show delta' : 'Hide delta', () => vset('nodp', d.nodp ? null : true)]] : []), [`Rows ${vrpRows(d)}`, () => vset('rows', { 40: null, 80: 160, 160: 40, 1000: 100, 100: 300, 300: null }[vrpRows(d)])]] : [];
      const vtx = vq && !vq.empty ? `Volume profile · ${vq.n} × ${vq.iv} · ${vq.shape}-shape` : '';
      const txt = d.type === 'wick' ? wickBar(d.text || '', d.end, d.lock) : d.lock ? 'Drawing locked' : vtx || (phone() ? 'Drawing selected' : 'Drawing selected · arrow keys nudge it');
      hint(txt, [...sh, ...um, ...wk, ...vr, ...st, ...lk, ...(d.lock ? [] : [['Delete', removeSel]]), ...nx, ['Done', () => { SEL = null; touchUI(); prim.req(); hint(); }]]);
    } else if (!PICK && TOOL === 'cursor') hint();
  }

  // pick a price for the ticket, or a candle to start the replay from
  // cb (admin layer): the picked price goes to cb instead of the paper ticket; field names the button that lights up
  function startPick(kind, field, cb, label, quiet) {
    PICK = { kind, field, cb, label }; rpUI();
    if (phone()) closeSheets();
    if (!quiet) hint(kind === 'replay' ? 'Scroll back and click the candle where the replay should start' : `Click the chart to set the ${label || { price: 'limit price', sl: 'stop', tp: 'target' }[field]}`, [['Cancel', clearPick]]);
    $$('.pick').forEach(b => b.classList.toggle('on', (b.dataset.pickF || b.dataset.pickX) === field));
  }
  function clearPick() { PICK = null; $$('.pick').forEach(b => b.classList.remove('on')); hint(); box.className = 'dk-canvas'; GH.hidden = true; CUT.hidden = true; rpUI(); }
  // TradingView's Replay: the button goes straight to Select bar — the line follows the mouse, the future is greyed out, a
  // click starts the replay there. The floating bar at the bottom of the chart says so (a phone keeps the hint at the top).
  function selecting() { return !!(PICK && PICK.kind === 'replay'); }
  function selectBar() { startPick('replay', null, null, null, !phone()); }
  function doPick(x, y) {
    const pk = PICK; clearPick();
    if (pk.kind === 'replay') { const t = x2t(x); if (t != null) enterReplay(t); return; }
    const sp = snapAt(x, y), v = sp ? sp.p : rt(y2p(y)); if (!isFinite(v)) return;
    if (pk.cb) { pk.cb(v); return; }
    fld(pk.field).value = v; renderTicket(); syncLines();
    if (phone()) openSheet('trade');
  }

  // ------------------------------------------------------------------ trading on the chart
  // + beside the price axis, right-click (long-press on a phone) anywhere on the candles: a menu for that price — paper buy /
  // sell limit or stop entry, move this coin's stop / target / order there, close, fill the ticket, a level. ⚡ Plan: entry →
  // stop → target picked on the chart, then one confirm. Buy / Sell buttons on the chart: a paper market order with the
  // ticket's size. The admin layer adds its real-money section to the menu (X.menu) and takes a real plan or a real Buy /
  // Sell to its review dialog (X.quickReal) — no real order is ever placed from here without that dialog.
  const chartEl = $('.dk-chart');
  const okFor = (side, entry, v, isSl) => v != null && !isNaN(v) && entry > 0 && (isSl ? (side === 1 ? v < entry : v > entry) : (side === 1 ? v > entry : v < entry));
  const realOn = () => !!(X.quickReal && X.realActive && X.realActive() && !R.on && U.ex !== 'fx');
  function paperCheck(o) {
    const px = S.lastPx;
    if (!px) return 'Wait for the chart to load.';
    const entry = o.kind === 'market' ? px : o.price;
    if (!(o.margin > 0)) return 'Set the margin in the Trade panel first.';
    if (o.margin > avail() + 1e-9) return `Only ${money(avail())} of the paper balance is free.`;
    if (o.kind === 'limit' && (o.side === 1 ? o.price >= px : o.price <= px)) return o.side === 1 ? 'A buy limit goes below the price now.' : 'A sell limit goes above the price now.';
    if (o.kind === 'stop' && (o.side === 1 ? o.price <= px : o.price >= px)) return o.side === 1 ? 'A buy stop goes above the price now.' : 'A sell stop goes below the price now.';
    if (o.sl != null && !okFor(o.side, entry, o.sl, true)) return o.side === 1 ? 'A long needs its stop below the entry.' : 'A short needs its stop above the entry.';
    if (o.tp != null && !okFor(o.side, entry, o.tp, false)) return o.side === 1 ? 'A long needs its target above the entry.' : 'A short needs its target below the entry.';
    if (o.sl != null) { const lq = liqOf(o.side, entry, o.lev); if (o.side === 1 ? o.sl <= lq : o.sl >= lq) return `Liquidation (${fp(lq)}) comes before this stop — lower the leverage.`; }
    return '';
  }
  function paperSubmit(o) {
    const err = paperCheck(o); if (err) { toast(err, 'down'); return false; }
    U.margin = o.margin; U.lev = o.lev; saveUI();
    const base = { sym: U.sym, ex: U.ex, side: o.side, margin: o.margin, lev: o.lev, sl: o.sl || null, tp: o.tp || null, mode: mode() };
    const nm = o.side === 1 ? 'long' : 'short', extra = `${o.sl ? ' · stop ' + fp(o.sl) : ''}${o.tp ? ' · target ' + fp(o.tp) : ''}`;
    if (o.kind === 'market') { const p = P.open(base, S.lastPx, nowT(), false); toast(`Paper ${nm} opened: ${fq(p.qty)} ${coin(U.sym)} at ${fp(S.lastPx)}${extra}`, 'up'); }
    else {
      A.ord.push(Object.assign(base, { id: A.seq++, price: o.price, kind: o.kind === 'stop' ? 'stop' : undefined, t: nowT() }));
      if (base.mode === 'live') { const key = U.sym + '|' + U.ex; if (!A.seen[key]) A.seen[key] = floorTo(Date.now(), MIN); }
      changed(); toast(`Paper ${o.side === 1 ? 'buy' : 'sell'} ${o.kind} placed at ${fp(o.price)}${extra}`);
    }
    syncLines(); return true;
  }
  // the price under the pointer, snapped to the candle's high / low / close / open within 9 px
  function snapAt(x, y) {
    let p = y2p(y); if (p == null || !isFinite(p)) return null;
    let what = 'chart price';
    const t = x2t(x), b = t != null ? S.bars[Math.round(t2l(t))] : null;
    if (b && b[0] === t) { let best = 9; for (const [i, lab] of [[2, 'candle high'], [3, 'candle low'], [4, 'candle close'], [1, 'candle open']]) { const yy = p2y(b[i]); if (yy == null) continue; const d = Math.abs(yy - y); if (d < best) { best = d; p = b[i]; what = lab; } } }
    return { p: rt(p), what, t };
  }
  async function copyPrice(v) {
    try { await navigator.clipboard.writeText(String(v)); toast(`Copied ${v}`); } catch (e) { toast(`Price ${v} — the browser blocked copying.`, 'down'); }
  }

  // ---- the menu
  const MN = { el: null, acts: [], at: 0, closed: 0 };
  function menuClose() { if (MN.el) { MN.el.remove(); MN.el = null; MN.acts = []; } }
  function menuOpen(x, y, sp, mo) {
    menuClose(); plus.hidden = true; ltip.hidden = true;
    if (!sp || !S.lastPx) return;
    const HD = mo && mo.at ? hitDrawing(x, y, PTOUCH, true) : null;   // opened on top of a drawing: offer to select / delete it
    const v = sp.p, px = S.lastPx, below = v < px, md = mode(), t = readT(), acts = [];
    const sz = t.margin > 0 ? `${money(t.margin)} × ${t.lev}×` : 'set a margin';
    const item = (label, sub, run, o = {}) => { acts.push(run); return `<button type="button" role="menuitem" class="mi${o.tone ? ' ' + o.tone : ''}${o.cls ? ' ' + o.cls : ''}" data-mi="${acts.length - 1}"${o.dis ? ' disabled' : ''}>${o.icon ? ic(o.icon) : '<i class="mi-i"></i>'}<span>${label}</span>${sub ? `<em>${sub}</em>` : ''}</button>`; };
    const chips = (label, list, o = {}) => `<div class="mi-chips${o.tone ? ' ' + o.tone : ''}">${o.icon ? ic(o.icon) : '<i class="mi-i"></i>'}<span>${label}</span><span class="mi-cr">${list.map(([t, run]) => { acts.push(run); return `<button type="button" class="mi-c" data-mi="${acts.length - 1}"${o.dis ? ' disabled' : ''}>${t}</button>`; }).join('')}</span></div>`;
    const sec = (head, items, cls) => (items.filter(Boolean).length ? `<div class="tm-sec${cls ? ' ' + cls : ''}">${head ? `<p class="tm-h2">${head}</p>` : ''}${items.filter(Boolean).join('')}</div>` : '');
    const withTk = side => ({ sl: okFor(side, v, t.sl, true) ? t.sl : null, tp: okFor(side, v, t.tp, false) ? t.tp : null });
    const tkNote = side => { const w = withTk(side); return [w.sl && 'stop ' + fp(w.sl), w.tp && 'target ' + fp(w.tp)].filter(Boolean).join(' · '); };
    const order = (side, kind) => () => paperSubmit(Object.assign({ side, kind, price: v, margin: t.margin, lev: t.lev }, withTk(side)));
    // what is open or waiting on this coin first
    const mine = [];
    for (const p of A.pos.filter(q => q.sym === U.sym && q.mode === md).slice(0, 2)) {
      const L = p.side === 1, m = markOf(p), at = w => p.side * (w - p.entry) * p.qty, nm = `${L ? 'long' : 'short'}`;
      mine.push(`<p class="tm-h2">Paper ${nm} · ${fq(p.qty)} at ${fp(p.entry)} · <span class="${upnl(p) >= 0 ? 'up' : 'down'}">${money(upnl(p), true)}</span></p>`);
      if ((L ? v < m : v > m) && (L ? v > p.liq : v < p.liq)) mine.push(item(`Move stop to ${fp(v)}`, `if hit ${money(at(v), true)}`, () => { p.sl = v; changed(); toast(`Stop moved to ${fp(v)}.`); }, { icon: 'shield', tone: 'warn' }));
      if (L ? v > m : v < m) mine.push(item(`Move target to ${fp(v)}`, `if hit ${money(at(v), true)}`, () => { p.tp = v; changed(); toast(`Target moved to ${fp(v)}.`); }, { icon: 'target', tone: 'up' }));
      mine.push(item(`Close the ${nm} at market`, money(upnl(p), true), () => { const mk = markOf(p); if (mk != null) P.close(p, mk, p.mode === 'replay' ? R.clock : Date.now(), 'Closed by you'); }, { icon: 'circle-x', tone: 'down' }));
    }
    for (const o of A.ord.filter(q => q.sym === U.sym && q.mode === md).slice(0, 2)) {
      const L = o.side === 1, stp = o.kind === 'stop', nm = `${L ? 'buy' : 'sell'} ${stp ? 'stop' : 'limit'}`;
      const ok = (stp ? (L ? v > px : v < px) : (L ? v < px : v > px)) && (o.sl == null || (L ? o.sl < v : o.sl > v)) && (o.tp == null || (L ? o.tp > v : o.tp < v));
      mine.push(`<p class="tm-h2">Paper ${nm} at ${fp(o.price)}</p>`);
      if (ok) mine.push(item(`Move the ${nm} to ${fp(v)}`, '', () => { o.price = v; changed(); toast(`Order moved to ${fp(v)}.`); }, { icon: 'crosshair' }));
      mine.push(item('Cancel the order', '', () => { A.ord = A.ord.filter(q => q !== o); changed(); toast('Order cancelled.'); }, { icon: 'circle-x', tone: 'down' }));
    }
    // ⚡ first, like the classic chart: entry here → click the stop → click the target. Real when the Real ticket is the
    // one in use (you review the bot's exact order before anything is placed), paper otherwise.
    // an open real position blocks a second one on the coin; a waiting order doesn't (when one fills, the bot cancels the other)
    const realFirst = realOn(), busy = realFirst && X.realBusy ? X.realBusy() : '', waiting = realFirst && !busy && X.realWaiting ? X.realWaiting() : '';
    const plan = sec(`New order at ${fp(v)}${realFirst ? ' · <span class="down">real money</span>' : R.on ? ' · replay' : ''}<span class="tm-sz">${realFirst ? 'size: Real ticket' : sz}</span>`, [
      item('⚡ Entry here → stop → target', busy ? `${busy} — one real trade per coin` : realFirst ? `then click your stop (${below ? 'below = long' : 'above = short'}) and target · you review the bot's order, then Place${waiting ? ` · your ${waiting} stays: when one fills, the bot cancels the other` : ''}`
        : 'then click your stop and target on the chart: below the entry = long, above = short', () => qStart(v, realFirst), { icon: 'zap', tone: 'warn', cls: 'mi-main', dis: !!busy }),
    ], 'tm-new');
    const paper = sec(`Paper${R.on ? ' · replay' : ''} · one click${realFirst ? ` <span class="tm-sz">${sz}</span>` : ''}`, [
      below ? item(`Buy limit ${fp(v)}`, tkNote(1) || 'long when price dips here', order(1, 'limit'), { icon: 'arrow-up-right', tone: 'up' })
        : item(`Sell limit ${fp(v)}`, tkNote(-1) || 'short when price rises here', order(-1, 'limit'), { icon: 'arrow-down-right', tone: 'down' }),
      below ? item(`Sell stop ${fp(v)}`, tkNote(-1) || 'short if price falls to here', order(-1, 'stop'), { icon: 'arrow-down-right', tone: 'down' })
        : item(`Buy stop ${fp(v)}`, tkNote(1) || 'long if price breaks up to here', order(1, 'stop'), { icon: 'arrow-up-right', tone: 'up' }),
    ]);
    const ctx = { price: v, px, below, sym: U.sym, ex: U.ex, replay: R.on, realFirst, item, chips, sec };
    const ext = [];
    for (const f of X.menu) { try { const s = f(ctx); if (s) ext.push(s); } catch (e) { console.error(e); } }
    const tools = sec('', [
      HD ? chips(`${DNAME[HD.d.type] || 'Drawing'} here:`, [['Select', () => { SEL = HD.d; selUI(); prim.req(); }], ['Delete', () => delDrawing(HD.d)]], { icon: 'layers' }) : null,
      chips('Paper ticket:', [['Limit', () => { T.type = 'limit'; fld('price').value = v; renderTicket(); syncLines(); showTicket(); }],
        ['Stop', () => { fld('sl').value = v; renderTicket(); syncLines(); showTicket(); }], ['Target', () => { fld('tp').value = v; renderTicket(); syncLines(); showTicket(); }]], { icon: 'crosshair' }),
      chips('Chart:', [['Line', () => addDrawing({ type: 'hline', pts: [{ t: sp.t != null ? sp.t : lastBar()[0], p: v }] })], ['Copy', () => copyPrice(v)], ...((DRAW[U.sym] || []).length ? [[`Find drawings (${DRAW[U.sym].length})`, findNext]] : []), ['Clear…', clearAsk]]
        .concat(X.chartChips.map(f => { try { return f(v); } catch (e) { console.error(e); return null; } }).filter(Boolean)), { icon: 'minus' }),
    ], 'tm-tools');
    const el = document.createElement('div');
    el.className = 'dk-tmenu'; el.setAttribute('role', 'menu'); el.setAttribute('aria-label', 'Trade at ' + fp(v));
    el.innerHTML = `<div class="tm-head"><b class="mono">${fp(v)}</b><span>${pct((v / px - 1) * 100)} from the price · ${esc(sp.what)}</span><button type="button" class="tm-x" data-mx aria-label="Close">${ic('x')}</button></div>` +
      (mine.length ? `<div class="tm-sec">${mine.join('')}</div>` : '') + plan + (realFirst ? ext.join('') + paper : paper + ext.join('')) + tools;
    MN.acts = acts; MN.el = el; MN.at = Date.now();
    chartEl.appendChild(el);
    const W = chartEl.clientWidth, H = chartEl.clientHeight, w = el.offsetWidth, h = el.offsetHeight, ox = box.offsetLeft, oy = box.offsetTop;
    let lx = ox + x + 10, ly = oy + y + 10;
    if (lx + w > W - 6) lx = Math.max(6, ox + x - w - 10);
    if (ly + h > H - 6) ly = Math.max(6, H - h - 6);
    el.style.left = lx + 'px'; el.style.top = ly + 'px';
    const first = el.querySelector('.mi:not([disabled]), .mi-c:not([disabled])'); if (first) first.focus({ preventScroll: true });
    el.addEventListener('click', e => { if (e.target.closest('[data-mx]')) { menuClose(); return; } const b = e.target.closest('[data-mi]'); if (!b || b.disabled) return; const f = MN.acts[+b.dataset.mi]; menuClose(); if (f) f(); });
    el.addEventListener('keydown', e => {
      const items = $$('.mi:not([disabled]), .mi-c:not([disabled])', el), i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]; if (n) n.focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menuClose(); }
    });
  }
  function showTicket() { if (phone()) openSheet('trade'); else sideTab('trade'); }
  document.addEventListener('pointerdown', e => { if (MN.el && !MN.el.contains(e.target)) { menuClose(); MN.closed = Date.now(); } }, true);
  box.addEventListener('contextmenu', e => {
    const { x, y } = loc(e); if (!inPane(x, y)) return;
    e.preventDefault();
    if (Date.now() - LP.at < 900 || (Q.on && Q.stage !== 'ask')) return;   // a long-press already opened it · a plan is waiting for a click
    if (DRAFT || (TOOL !== 'cursor' && TOOL !== 'cross')) setTool('cursor');
    if (PICK) clearPick();
    menuOpen(x, y, snapAt(x, y), { at: true });
  });
  // a long press on a touch screen (iOS has no contextmenu)
  const LP = { t: null, x: 0, y: 0, at: 0 };
  function lpStart(x, y) { lpStop(); Object.assign(LP, { x, y, t: setTimeout(() => { LP.t = null; if (PD && PD.kind && PD.kind !== 'tap') return; LP.at = Date.now(); menuOpen(LP.x, LP.y, snapAt(LP.x, LP.y), { at: true }); try { navigator.vibrate && navigator.vibrate(10); } catch (e) { /* none */ } }, 550) }); }
  function lpStop() { if (LP.t) { clearTimeout(LP.t); LP.t = null; } }
  box.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse' && !PICK && !DRAFT && (TOOL === 'cursor' || TOOL === 'cross')) { const { x, y } = loc(e); if (inPane(x, y)) lpStart(x, y); } });
  window.addEventListener('pointermove', e => { if (LP.t) { const { x, y } = loc(e); if (Math.hypot(x - LP.x, y - LP.y) > 8) lpStop(); } }, true);
  window.addEventListener('pointerup', lpStop, true); window.addEventListener('pointercancel', lpStop, true);

  // ---- + beside the price axis, at the pointer's price (like TradingView)
  const plus = document.createElement('button');
  plus.type = 'button'; plus.className = 'dk-plus'; plus.hidden = true; plus.textContent = '+';
  plus.setAttribute('aria-label', 'Trade at this price'); plus.title = 'Trade at this price (or right-click the chart)';
  chartEl.appendChild(plus);
  let plusY = null;
  function plusAt(x, y) {
    const ok = x != null && inPane(x, y) && !PICK && !DRAFT && !DRAG && (TOOL === 'cursor' || TOOL === 'cross') && !MN.el && !phone() && S.lastPx;
    if (!ok) { if (!plus.matches(':hover')) plus.hidden = true; return; }
    if (plus.matches(':hover')) return;   // stays put while you aim at it
    plusY = y; plus.hidden = false;
    plus.style.top = (box.offsetTop + y - 9) + 'px'; plus.style.left = (box.offsetLeft + paneW() - 22) + 'px';
  }
  plus.addEventListener('pointerdown', e => e.stopPropagation());
  plus.addEventListener('click', e => { e.stopPropagation(); if (plusY == null) return; const p = y2p(plusY); if (p == null) return; menuOpen(paneW() - 30, plusY, { p: rt(p), what: 'chart price', t: null }); });
  chartEl.addEventListener('pointerleave', () => { plus.hidden = true; });

  // ---- ⚡ plan: entry → stop → target, then confirm
  // Started from a price (the menu): the side follows the stop — below the entry = long. Started from the chart's Buy / Sell
  // in Limit mode (qStartSide): the side is fixed and the first click on the chart is the entry.
  const qEntry = () => (Q.mkt ? S.lastPx : Q.entry);
  const qSide = () => Q.side || (Q.sl != null && Q.sl < qEntry() ? 1 : -1);
  const qKind = () => { if (Q.mkt) return 'market'; const px = S.lastPx, s = qSide(); return s === 1 ? (Q.entry < px ? 'limit' : 'stop') : (Q.entry > px ? 'limit' : 'stop'); };
  function qStart(v, real) {
    qEnd(); menuClose();
    if (!S.lastPx) return;
    const t = readT();
    Object.assign(Q, { on: true, stage: 'sl', side: 0, entry: v, sl: null, tp: null, mkt: false, real: !!real && !!X.quickReal && !R.on, margin: t.margin > 0 ? t.margin : U.margin, lev: t.lev || U.lev });
    if (Q.real) qRealSize();
    qPick(); qRender(); syncLines();
    if (phone()) closeSheets();
  }
  function qPlan(o) {
    qEnd(); menuClose();
    if (!S.lastPx) return;
    const t = readT();
    Object.assign(Q, { on: true, stage: 'ask', side: o.side, entry: o.entry, sl: o.sl, tp: o.tp, mkt: !!o.mkt, real: false, margin: t.margin > 0 ? t.margin : U.margin, lev: t.lev || U.lev });
    qPick(); qRender(); syncLines(); qtUI();
    if (phone()) closeSheets();
  }
  // a real plan starts from the Real ticket's margin × leverage (blank = the saved /long · /short size)
  function qRealSize() { const rs = X.realSize ? X.realSize() : {}; Q.margin = rs.margin || null; Q.lev = rs.lev || null; }
  function qStartSide(side, real) {
    qEnd(); menuClose();
    if (!S.lastPx) return;
    const t = readT();
    Object.assign(Q, { on: true, stage: 'entry', side, entry: null, sl: null, tp: null, mkt: false, real: !!real && !!X.quickReal && !R.on, margin: t.margin > 0 ? t.margin : U.margin, lev: t.lev || U.lev });
    if (Q.real) qRealSize();
    qPick(); qRender(); syncLines(); qtUI();
    if (phone()) closeSheets();
  }
  // an entry has to be away from the price now: on the far side it is a limit, on the near side a stop entry (paper and real)
  const qEntryBad = v => { const px = S.lastPx; if (!px || !Q.side) return ''; if (Math.abs(v / px - 1) < 2e-4) return 'That is the price now — click away from it, or use Market now.'; return ''; };
  function qPick() {
    if (Q.stage === 'entry') startPick('field', 'q-entry', w => qSet('entry', w), 'entry', true);
    else if (Q.stage === 'sl') startPick('field', 'q-sl', w => qSet('sl', w), 'stop', true);
    else if (Q.stage === 'tp') startPick('field', 'q-tp', w => qSet('tp', w), 'target', true);
    else if (PICK && /^q-/.test(PICK.field || '')) clearPick();
  }
  function qSet(k, v) {
    if (!Q.on) return;
    if (k === 'entry') {
      const bad = qEntryBad(v); if (bad) { toast(bad, 'down'); return qPick(); }
      Q.entry = v; Q.stage = 'sl';
    } else if (k === 'sl') {
      if (Math.abs(v / qEntry() - 1) < 1e-4) { toast(Q.side ? `That is the entry itself: the stop goes ${Q.side === 1 ? 'below' : 'above'} it.` : 'That is the entry itself: click below it for a long, above it for a short.', 'down'); return qPick(); }
      if (Q.side && !okFor(Q.side, qEntry(), v, true)) { toast(`The stop of a ${Q.side === 1 ? 'long' : 'short'} goes ${Q.side === 1 ? 'below' : 'above'} the entry (${fp(qEntry())}).`, 'down'); return qPick(); }
      Q.sl = v;
      if (Q.tp != null && !okFor(qSide(), qEntry(), Q.tp, false)) Q.tp = null;
      Q.stage = Q.tp != null ? 'ask' : 'tp';
    } else {
      if (!okFor(qSide(), qEntry(), v, false)) { toast(`The target goes ${qSide() === 1 ? 'above' : 'below'} the entry for a ${qSide() === 1 ? 'long' : 'short'}.`, 'down'); return qPick(); }
      Q.tp = v; Q.stage = 'ask';
    }
    qPick(); qRender(); syncLines();
  }
  function qEnd() {
    if (!Q.on) return;
    Q.on = false; Q.stage = ''; Q.side = 0;
    if (Q.el) { Q.el.remove(); Q.el = null; }
    if (PICK && /^q-/.test(PICK.field || '')) clearPick();
    syncLines(); qtUI();
  }
  function qOrder() { return { side: qSide(), kind: qKind(), price: qEntry(), sl: Q.sl, tp: Q.tp, margin: Q.margin, lev: Q.lev }; }
  function qRender() {
    if (!Q.on) return;
    if (!Q.el) {
      Q.el = document.createElement('div'); Q.el.className = 'dk-qbar'; Q.el.setAttribute('role', 'dialog'); Q.el.setAttribute('aria-label', 'Plan a trade');
      chartEl.appendChild(Q.el);
      Q.el.addEventListener('click', qClick);
      Q.el.addEventListener('input', e => { const f = e.target.dataset.qf; if (!f) return; const n = num(e.target.value); Q[f] = n == null && Q.real ? null : f === 'lev' ? Math.max(1, Math.min(125, Math.round(n) || 1)) : n; qRead(); });
      Q.el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.qf) { e.preventDefault(); const b = Q.el.querySelector('[data-q="go"]'); if (b && !b.disabled) b.click(); } });
    }
    const s = Q.side || (Q.sl != null ? qSide() : 0), hasE = Q.mkt || Q.entry != null;
    const kind = Q.mkt ? 'market' : s && hasE ? qKind() : Q.side ? 'order' : '';
    const kName = s ? `${s === 1 ? 'Buy' : 'Sell'} ${kind === 'market' ? 'at market' : kind}` : (Q.mkt ? 'Market' : 'Entry');
    const step = (n, lab, val, now) => `<span class="${val != null ? 'done' : now ? 'cur' : ''}">${n} ${lab}${val != null ? ' <b class="mono">' + fp(val) + '</b>' : ''}</span>`;
    const canReal = !!X.quickReal && !R.on;
    const B = s === 1 ? 'buy' : 'sell', below = s === 1 ? 'below' : 'above', above = s === 1 ? 'above' : 'below';
    let h = `<div class="qb-top"><b class="${s === 1 ? 'up' : s === -1 ? 'down' : ''}">${ic('zap')} ${s ? (s === 1 ? 'LONG' : 'SHORT') + ' · ' : ''}${kName} ${hasE && !Q.mkt ? fp(Q.entry) : ''}</b>` +
      (canReal ? `<span class="qb-mode" role="radiogroup"><button type="button" data-q="paper" aria-checked="${!Q.real}"${!Q.real ? ' class="on"' : ''}>Paper</button><button type="button" data-q="real" class="${Q.real ? 'on real' : 'real'}" aria-checked="${Q.real}">Real</button></span>` : '<span class="qb-tag">Paper</span>') +
      `<button type="button" class="qb-x" data-q="x" aria-label="Cancel the plan">${ic('x')}</button></div>` +
      `<div class="qb-steps">${step('①', Q.mkt ? 'Market' : 'Entry', Q.mkt ? null : Q.entry, Q.stage === 'entry')}${step('②', 'Stop', Q.sl, Q.stage === 'sl')}${step('③', 'Target', Q.tp, Q.stage === 'tp')}</div>`;
    if (Q.stage === 'entry') h += `<p class="qb-say">${phone() ? 'Tap' : 'Click'} your <b>${B} price</b> on the chart — ${below} the price for a ${B} limit, ${above} it for a ${B} stop.</p><div class="qb-row"><button type="button" class="btn btn-ghost btn-sm" data-q="mktnow">Market now instead</button></div>`;
    else if (Q.stage === 'sl') h += `<p class="qb-say">${phone() ? 'Tap' : 'Click'} your <b>stop</b> on the chart — ${Q.side ? `${below} the entry` : 'below the entry for a long, above it for a short'}.</p>`;
    else if (Q.stage === 'tp') h += `<p class="qb-say">${phone() ? 'Tap' : 'Click'} your <b>target</b> on the chart (${s === 1 ? 'above' : 'below'} the entry).</p><div class="qb-row"><button type="button" class="btn btn-ghost btn-sm" data-q="skip">${Q.real ? "Use the bot's TP plan" : 'No target'}</button></div>`;
    else {
      h += Q.real ? `<div class="qb-size"><label>Margin <input inputmode="decimal" data-qf="margin" placeholder="saved" value="${Q.margin > 0 ? Q.margin : ''}"></label><label>× <input inputmode="numeric" data-qf="lev" placeholder="saved" value="${Q.lev > 0 ? Q.lev : ''}"></label><span class="qb-sn">blank = your saved size · you can change it again in the review</span></div>` : `<div class="qb-size"><label>Margin <input inputmode="decimal" data-qf="margin" value="${Q.margin || ''}"></label><label>× <input inputmode="numeric" data-qf="lev" value="${Q.lev}"></label>
        <span class="qb-risk">${[0.5, 1, 2].map(r => `<button type="button" data-qr="${r}" title="Margin so the stop costs ${r}% of the paper balance">${r}%</button>`).join('')}</span></div>`;
      h += `<div class="qb-read" data-qread></div><div class="qb-row"><button type="button" class="tk2-go ${s === 1 ? 'up' : 'down'}" data-q="go"></button>${Q.mkt ? (Q.entry != null ? `<button type="button" class="btn btn-ghost btn-sm" data-q="lim">Back to ${fp(Q.entry)}</button>` : '') : `<button type="button" class="btn btn-ghost btn-sm" data-q="mkt">Market now</button>`}</div>`;
    }
    const focused = Q.el.contains(document.activeElement) && document.activeElement.dataset.qf;
    if (!focused) Q.el.innerHTML = h;
    Q.el.classList.toggle('picking', Q.stage !== 'ask');   // while you click the stop / target, the bar never blocks the chart
    qRead();
  }
  function qErr() {
    if (Q.stage !== 'ask') return '';
    const o = qOrder();
    if (Q.real) return '';   // the bot checks the real order again in the review, against the price at that moment
    return paperCheck(o);
  }
  function qRead() {
    if (!Q.el || Q.stage !== 'ask') return;
    const r = Q.el.querySelector('[data-qread]'), go = Q.el.querySelector('[data-q="go"]'); if (!r || !go) return;
    const o = qOrder(), e = o.price, dist = Math.abs(e - o.sl), err = qErr();
    // $ at the stop / target as you type the margin and leverage (fees in). Paper: the paper engine's fees (the entry's rate
    // both ways). Real: an estimate before the review — the entry's fee + a market exit; the review shows the bot's exact order.
    // a real plan's blank margin / leverage = your saved size: the bot's last preview of it (Real tab), when there is one
    const sv = Q.real && !(o.margin > 0 && o.lev > 0) && X.realSaved ? X.realSaved(o.side) : null;
    if (sv) { if (!(o.margin > 0) && sv.margin) o.margin = sv.margin; if (!(o.lev > 0) && sv.lev) o.lev = sv.lev; }
    const sized = o.margin > 0 && o.lev > 0, notional = sized ? o.margin * o.lev : 0, qty = notional / e, fIn = o.kind === 'limit' ? FEE_M : FEE_T;
    const fees = Q.real ? notional * (fIn + FEE_T) : notional * fIn * 2;
    const loss = sized ? dist * qty + fees : null, gain = sized && o.tp != null ? Math.abs(o.tp - e) * qty - fees : null;
    const rr = o.tp != null ? Math.abs(o.tp - e) / dist : null, liq = sized ? liqOf(o.side, e, o.lev) : null;
    const liqFirst = liq != null && (o.side === 1 ? o.sl <= liq : o.sl >= liq);
    const pre = Q.real ? '≈ ' : '';
    r.innerHTML = `<span class="down">Stop ${pct((o.sl / e - 1) * 100)}${loss != null ? ` · ${pre}−${money(loss).replace('−', '')}` : ''}</span>` +
      (o.tp != null ? `<span class="up">Target ${pct((o.tp / e - 1) * 100)}${gain != null ? ` · ${pre}${money(gain, true)}` : ''}</span><span><b>${rr.toFixed(2)}R</b></span>` : `<span class="muted">${Q.real ? "TPs: the bot's plan" : 'no target'}</span>`) +
      (!Q.real && loss != null && A.bal > 0 ? `<span class="muted">${(loss / A.bal * 100).toFixed(2)}% of balance</span>` : '') +
      (sized ? `<span class="muted">${money(notional)} position${sv && (!(Q.margin > 0) || !(Q.lev > 0)) ? ` (saved size ${money(o.margin)} × ${o.lev}×)` : ''} · liq. ≈ ${fp(liq)}</span>` : '') +
      (liqFirst && Q.real ? `<p class="xbad">At ${o.lev}× the liquidation (≈ ${fp(liq)}) comes before your stop — lower the leverage.</p>` : '') +
      (Q.real ? `<span class="muted">${sized ? 'Fees in, estimated. Next: the bot\'s exact order to check, then Place.' : 'Type a margin and leverage to see the $ at the stop and target (blank = your saved size, shown in the review).'}</span>` : '') +
      (err ? `<p class="xbad">${esc(err)}</p>` : '');
    go.disabled = !!err;
    go.className = 'tk2-go ' + (o.side === 1 ? 'up' : 'down');
    go.textContent = Q.real ? `Review the real ${o.side === 1 ? 'long' : 'short'} →` : `Place paper ${o.side === 1 ? 'buy' : 'sell'} ${o.kind === 'market' ? 'at market' : o.kind} · ${coin(U.sym)}`;
  }
  function qClick(e) {
    const b = e.target.closest('[data-q],[data-qr]'); if (!b || b.disabled) return;
    if (b.dataset.qr) {   // margin from the risk: the stop costs r% of the paper balance (fees in)
      const o = qOrder(), dist = Math.abs(o.price - o.sl) / o.price; if (!(dist > 0)) return;
      Q.margin = Math.floor(A.bal * (+b.dataset.qr / 100) / ((dist + 2 * FEE_T) * o.lev) * 100) / 100; qRender(); return;
    }
    const k = b.dataset.q;
    if (k === 'x') return qEnd();
    if (k === 'paper' || k === 'real') { Q.real = k === 'real'; if (Q.real) qRealSize(); else { const t = readT(); Q.margin = t.margin > 0 ? t.margin : U.margin; Q.lev = t.lev || U.lev; } return qRender(); }
    if (k === 'skip') { Q.tp = null; Q.stage = 'ask'; qPick(); qRender(); syncLines(); return; }
    if (k === 'mktnow') { Q.mkt = true; Q.stage = 'sl'; qPick(); qRender(); syncLines(); return; }
    if (k === 'mkt' || k === 'lim') { Q.mkt = k === 'mkt'; if (Q.sl != null && !okFor(qSide(), qEntry(), Q.sl, true)) { Q.sl = null; Q.tp = null; Q.stage = 'sl'; qPick(); } qRender(); syncLines(); return; }
    if (k === 'go') {
      if (qErr()) return qRead();
      const o = qOrder();
      if (Q.real) { const r = { side: o.side === 1 ? 'long' : 'short', kind: o.kind, entry: o.kind === 'market' ? null : o.price, sl: o.sl, tp: o.tp, margin: Q.margin > 0 ? Q.margin : null, lev: Q.lev > 0 ? Math.round(Q.lev) : null }; qEnd(); X.quickReal(r); return; }
      if (paperSubmit(o)) qEnd();
    }
  }

  // ---- Buy / Sell on the chart, Market or Limit
  // Market: a paper market order with the Trade panel's size (the admin's Real ticket: straight to its review).
  // Limit: Buy / Sell arms the ⚡ plan with that side — click the entry price on the chart, then the stop, then the target,
  // then Place (paper) or the review of the bot's exact order (real).
  const QT = document.createElement('div');
  QT.className = 'dk-qt'; QT.hidden = true; QT.setAttribute('role', 'group'); QT.setAttribute('aria-label', 'Buy or sell');
  chartEl.appendChild(QT);
  // the box sits under the top-left text (54px in desk.css); when that text runs longer (news, sessions, the A+ idea) it moves down with it
  { const lg = $('[data-legend]'), below = () => { const need = lg.offsetTop + lg.offsetHeight + 6; QT.style.top = need > 54 ? need + 'px' : ''; if (U.hilo) prim.req(); };
    if (window.ResizeObserver) new ResizeObserver(below).observe(lg); }
  if (U.qtk !== 'lmt') U.qtk = 'mkt';
  function qtUI() {
    const hide = !U.qt || !S.lastPx; QT.hidden = hide; if (hide) return;
    const real = realOn(), t = readT(), busy = real && X.realBusy ? X.realBusy() : '', lim = U.qtk === 'lmt';
    const armed = Q.on && Q.side ? Q.side : 0;
    const side = s => {
      const nm = real ? `Real ${s === 1 ? 'buy' : 'sell'}${lim ? ' limit' : ''}` : `${s === 1 ? 'Buy' : 'Sell'}${lim ? ' limit' : ''}`;
      const tip = lim ? `Then click your ${s === 1 ? 'buy' : 'sell'} price on the chart, your stop and your target${real ? ' — you review the bot\'s exact order before it is placed' : ''}` : `${s === 1 ? 'Buy' : 'Sell'} at market now${real ? ' — you review the bot\'s exact order before it is placed' : ' (paper)'}`;
      return `<button type="button" class="${s === 1 ? 'qt-b' : 'qt-s'}${armed === s ? ' arm' : ''}" data-qt="${s}" title="${esc(tip)}"><span>${nm}</span><b>${lim ? (armed === s ? (phone() ? 'tap the chart' : 'click the chart') : 'pick a price') : fp(S.lastPx)}</b></button>`;
    };
    const sz = busy ? 'Real trade open' : real ? 'Real ticket' : t.margin > 0 ? `${money(t.margin)} × ${t.lev}×` : 'Set size';
    const h = side(-1) +
      `<div class="qt-m"><span class="qt-k" role="radiogroup" aria-label="Order type">${[['mkt', 'Market'], ['lmt', 'Limit']].map(([k, l]) => `<button type="button" role="radio" data-qk="${k}" aria-checked="${U.qtk === k}"${U.qtk === k ? ' class="on"' : ''}>${l}</button>`).join('')}</span>` +
      `<button type="button" class="qt-sz" data-qt="0" title="${busy ? esc(busy) + ' — one real trade per coin' : real ? 'The Real ticket sets the size' : 'Size from the Trade panel — click to change it'}">${sz}</button></div>` + side(1);
    if (QT._h !== h) { QT.innerHTML = h; QT._h = h; }
    QT.classList.toggle('real', real); QT.classList.toggle('busy', !!busy); QT.classList.toggle('lim', lim);
  }
  QT.addEventListener('click', e => {
    const k = e.target.closest('[data-qk]');
    if (k) { U.qtk = k.dataset.qk; saveUI(); if (Q.on && Q.side && Q.stage === 'entry' && U.qtk === 'mkt') qEnd(); qtUI(); return; }
    const b = e.target.closest('[data-qt]'); if (!b) return;
    const side = +b.dataset.qt, real = realOn(), busy = real && X.realBusy ? X.realBusy() : '';
    if (busy && side) { toast(`${busy} — one real trade per coin. Manage it in the Real tab.`, 'down'); return; }
    if (!side) { if (real) { if (phone()) openSheet('real'); else sideTab('real'); } else showTicket(); return; }
    if (U.qtk === 'lmt') { if (Q.on && Q.side === side && Q.stage === 'entry') { qEnd(); return; } qStartSide(side, real); return; }   // pressed again: cancel
    if (real) { X.quickReal({ side: side === 1 ? 'long' : 'short', kind: 'market', entry: null, sl: null, tp: null, keep: true }); return; }
    const t = readT();
    const ls = T.ll ? lastSwing(side) : null;   // 'stop at last low' on: the swing on this button's side
    paperSubmit({ side, kind: 'market', margin: t.margin, lev: t.lev, sl: ls ? ls.p : !T.ll && okFor(side, S.lastPx, t.sl, true) ? t.sl : null, tp: okFor(side, S.lastPx, t.tp, false) ? t.tp : null });
  });

  // ------------------------------------------------------------------ SMC overlay (closed candles only)
  let smcT = null;
  function smcSchedule() {
    emit('bars'); pdCheck();   // the candles changed (new candle, replay step, load): add-ons like the A+ layer read again
    if (!smcAny() && !U.smcFvg && !U.tline) { if (SMCR || FVGS || TLS) { SMCR = null; FVGS = null; TLS = null; setMarkers(); prim.req(); legend(); } return; }
    if (smcT) return;
    smcT = setTimeout(() => { smcT = null; smcRun(); }, R.playing ? 200 : 20);
  }
  function smcRun() {
    const B = S.bars;
    let n = B.length; if (n && nextB(B[n - 1][0], U.tf) > nowT()) n--;   // the forming candle is not closed yet
    const base = B.slice(Math.max(0, n - (U.smcAll ? 6000 : 500)), n).map(b => [b[0], b[1], b[2], b[3], b[4], b[5]]);   // Recent: last 500 · Whole chart: all loaded
    FVGS = U.smcFvg && base.length >= 3 ? fvgScan(base, U.tf) : null;   // closed candles only
    TLS = null;
    if (U.tline && base.length >= 12 && S.key === U.ex + '|' + U.sym + '|' + U.tf) {   // never freeze lines from the last chart's candles while the new ones load
      const mode = R.on ? 'replay' : 'live', key = S.key, tfMs = TF[U.tf].ms;
      let sn = TLF[mode][key];
      if (!sn || sn.at > nowT()) { sn = tlSnap(base, U.tf); TLF[mode][key] = sn; if (mode === 'live') tlSave(); }
      TLS = tlAfter(sn); TLS.at = sn.at;
      if (U.tlineHtf) TLS.push(...tlTop(mode, key, S.bars, tfMs, t2l));   // top-down: the lines drawn on this coin's higher timeframes
    }
    if (!smcAny() || !window.SMC) { SMCR = null; setMarkers(); prim.req(); legend(); return; }
    if (base.length < 12) { SMCR = null; setMarkers(); prim.req(); legend(); return; }
    const l = base[base.length - 1];
    base.push([nextB(l[0], U.tf), l[4], l[4], l[4], l[4], 0]);   // closes the last real candle; itself ignored
    try { SMCR = window.SMC.analyze(base, base.length - 1, smcOpt(U.tf)); } catch (e) { SMCR = null; }
    KPOI = null;
    if (U.kpoi && SMCR) { try { KPOI = poiList(base); } catch (e) { KPOI = null; } }
    setMarkers(); prim.req(); legend();
  }
  // POI (Indicators → POI): every order block price has not come back to yet, graded by the five usual "best POI" boxes
  // (SMC.poiBoxes, the code our test ran). The trend and the premium / discount half come from the next slower chart, built
  // here from this chart's closed candles. Shown: the nearest two each side (where price meets one next), each with its grade.
  const HTF_OF = { '1m': '5m', '5m': '15m', '15m': '1H', '30m': '4H', '1H': '4H', '2H': '1D', '4H': '1D', '6H': '1D', '8H': '1D', '1D': '1W' };
  function poiList(base, SR = SMCR, tf = U.tf) {   // also the Compare chart's (its own SMC result and timeframe)
    const E = window.SMC; if (!E.poiPrep) return null;
    const closed = base.slice(0, -1); if (!closed.length) return null;   // without the stand-in candle that closes the last one
    const at = nextB(closed[closed.length - 1][0], tf), htf = HTF_OF[tf];
    let HR = null;
    if (htf) {
      const hb = [];
      for (const b of closed) { const k = bucket(b[0], htf), l = hb[hb.length - 1]; if (l && l[0] === k) { l[2] = Math.max(l[2], b[2]); l[3] = Math.min(l[3], b[3]); l[4] = b[4]; l[5] += b[5]; } else hb.push([k, b[1], b[2], b[3], b[4], b[5]]); }
      if (hb.length >= 12) {
        const l = hb[hb.length - 1];
        if (nextB(l[0], htf) <= at) hb.push([nextB(l[0], htf), l[4], l[4], l[4], l[4], 0]);   // complete: close it (otherwise it stays forming)
        HR = E.analyze(hb, hb.length - 1, smcOpt(htf));
      }
    }
    const P = E.poiPrep(SR, HR, base), px = closed[closed.length - 1][4], all = [];
    for (const z of SR.zones) {
      if (z.broken || z.touched) continue;
      const d = z.type === 'demand' ? 1 : -1;
      if (d === 1 ? z.top >= px : z.bot <= px) continue;
      all.push(Object.assign({ z, d, dist: Math.abs((d === 1 ? z.top : z.bot) - px) / px }, E.poiBoxes(P, z, at)));
    }
    all.sort((a, b) => a.dist - b.dist);
    const side = d => all.filter(q => q.d === d);
    return { all, dn: side(1)[0] || null, up: side(-1)[0] || null, near: side(1).slice(0, 2).concat(side(-1).slice(0, 2)), htf: HR ? htf : null };
  }
  // fair value gaps: candle 1's high below candle 3's low (bullish) or its low above candle 3's high (bearish), at least a
  // quarter of the average candle range (ATR 14) so 1-minute noise stays off. Known when candle 3 closes. Later candles
  // fill it from the near side: the box shrinks to the part not traded yet and ends when a wick reaches the far side.
  // auto trend lines, the way Tori Trades draws them: a line joins swing lows (support) or swing highs (resistance) and no
  // candle may poke through it. From each swing point (fractal: 2 candles each side on 1D and up, 3 below) the line swings
  // to the first later candle that keeps every candle on one side. A wick through without a close redraws the line through
  // that wick ("incorporate that wick"); a close through breaks it — kept, to watch the retest — and the next line from the
  // same point starts at that candle (the fan of lines from one high or low). Touches = candles within 0.1 ATR of the line,
  // a run of touching candles counted once. Shown: per side the nearest line still holding and the one with the most
  // touches, plus the broken line with the most touches among those broken in the last 40 candles.
  function tlineScan(B, tf) {
    const n = B.length, k = TF[tf].ms >= 864e5 ? 2 : 3, out = [], atr = new Array(n).fill(0);
    { let s = 0; const tr = i => i ? Math.max(B[i][2] - B[i][3], Math.abs(B[i][2] - B[i - 1][4]), Math.abs(B[i][3] - B[i - 1][4])) : B[i][2] - B[i][3];
      for (let i = 0; i < n; i++) { s += tr(i); if (i >= 14) s -= tr(i - 14); atr[i] = s / Math.min(i + 1, 14); } }
    const mk = (side, p, q, s, brk) => {
      const v = side === 'L' ? i => B[i][3] : i => B[i][2], end = brk == null ? n : brk, touches = [];
      let last = -9;
      for (let i = p; i < end; i++) if (Math.abs(v(i) - (v(p) + s * (i - p))) <= 0.1 * atr[i]) { if (i - last > 1) touches.push(B[i][0]); last = i; }
      return { side, tp: B[p][0], tq: B[q][0], v0: v(p), s, brkT: brk == null ? null : B[brk][0], touches, nT: touches.length, i0: p, iq: q, ib: brk };
    };
    for (const side of ['L', 'H']) {
      const lo = side === 'L', v = lo ? i => B[i][3] : i => B[i][2], sg = lo ? 1 : -1;   // sg 1: candles stay above the line
      for (let p = k; p < n - k; p++) {
        let piv = true; for (let j = 1; j <= k && piv; j++) piv = lo ? v(p) < v(p - j) && v(p) <= v(p + j) : v(p) > v(p - j) && v(p) >= v(p + j);
        if (!piv) continue;
        let q = -1, s = 0;
        for (let t = p + 1; t < n; t++) {
          const st = (v(t) - v(p)) / (t - p);
          if (q < 0) { q = t; s = st; continue; }
          if (sg * (st - s) >= 0) continue;                                    // this candle stays on its side
          const closed = sg * (B[t][4] - (v(p) + s * (t - p))) < 0;            // past the line: closed through = broken
          if (closed && q - p >= 3) out.push(mk(side, p, q, s, t));
          q = t; s = st;                                                       // redraw through this candle
        }
        if (q > 0 && q - p >= 3) out.push(mk(side, p, q, s, null));
      }
    }
    const px = B[n - 1][4], keep = [], now = l => l.v0 + l.s * (n - 1 - l.i0), tol = 0.25 * atr[n - 1];
    for (const side of ['H', 'L']) {
      const act = out.filter(l => l.side === side && l.brkT == null && l.nT >= 2 && now(l) > 0);
      const near = act.slice().sort((a, b) => Math.abs(now(a) - px) - Math.abs(now(b) - px))[0];
      const most = act.slice().sort((a, b) => b.nT - a.nT || Math.abs(now(a) - px) - Math.abs(now(b) - px))[0];
      for (const l of [near, most]) if (l && !keep.some(m => m.brkT == null && m.side === side && Math.abs(now(m) - now(l)) < tol)) keep.push(l);
      const br = out.filter(l => l.side === side && l.brkT != null && l.nT >= 2 && n - l.ib <= 40).sort((a, b) => b.nT - a.nT || b.ib - a.ib)[0];
      if (br) keep.push(br);
    }
    keep.atr = atr[n - 1];
    return keep;
  }
  // freeze a scan: each line by its two anchors (time, price), drawn straight between them on any timeframe
  function tlSnap(base, tf) {
    const L = tlineScan(base, tf);
    return { at: nowT(), tf, last: base[base.length - 1][0], atr: L.atr, lines: L.map(l => ({ side: l.side, t1: l.tp, p1: l.v0, t2: l.tq, p2: l.v0 + l.s * (l.iq - l.i0), brkT: l.brkT, touches: l.touches, nT: l.nT })) };
  }
  // what price did at a frozen line after it was drawn (closed candles on this chart): the first close through it, new touches
  function tlAfter(sn) { return tlAfterOn(sn, S.bars, U.tf, t2l); }
  function tlAfterOn(sn, B, tf, t2l) {   // also the Compare chart's (its candles and timeframe)
    const now = nowT(), tol = 0.1 * (sn.atr || 0);
    return sn.lines.map(l => {
      const o = Object.assign({}, l, { liveBrk: null, liveTouches: [] }); if (l.brkT != null) return o;
      const L1 = t2l(l.t1), L2 = t2l(l.t2); if (L1 == null || L2 == null || L2 === L1) return o;
      let lo = 0, hi = B.length; while (lo < hi) { const m = (lo + hi) >> 1; if (B[m][0] <= sn.last) lo = m + 1; else hi = m; }
      let lastT = -9;
      for (let i = lo; i < B.length && nextB(B[i][0], tf) <= now; i++) {
        const v = l.p1 + (l.p2 - l.p1) * (i - L1) / (L2 - L1), b = B[i];
        if (l.side === 'L' ? b[4] < v : b[4] > v) { o.liveBrk = b[0]; break; }
        if (Math.abs((l.side === 'L' ? b[3] : b[2]) - v) <= tol) { if (i - lastT > 1) o.liveTouches.push(b[0]); lastT = i; }
      }
      return o;
    });
  }
  // top-down: lines drawn on the higher timeframes of the coin in key (ex|sym|tf), on the main chart or the Compare chart —
  // the holding line nearest to price on each side per timeframe, so a few timeframes stay readable
  function tlTop(mode, key, B, tfMs, t2l) {
    const out = [], pre = key.split('|').slice(0, 2).join('|') + '|'; if (!B.length) return out;
    const Ln = B.length - 1, px = B[Ln][4], val = l => { const L1 = t2l(l.t1), L2 = t2l(l.t2); return L1 == null || L2 == null || L2 === L1 ? null : l.p1 + (l.p2 - l.p1) * (Ln - L1) / (L2 - L1); };
    for (const k in TLF[mode]) {
      const h = TLF[mode][k]; if (k === key || !k.startsWith(pre) || !TF[h.tf] || TF[h.tf].ms <= tfMs || h.at > nowT()) continue;
      for (const side of ['L', 'H']) {
        const c = h.lines.filter(l => l.side === side && l.brkT == null).map(l => [l, val(l)]).filter(x => x[1] != null && x[1] > 0).sort((a, b) => Math.abs(a[1] - px) - Math.abs(b[1] - px))[0];
        if (c) out.push(Object.assign({}, c[0], { htf: h.tf, liveBrk: null, liveTouches: [] }));
      }
    }
    return out;
  }
  function fvgScan(B, tf) {
    const out = []; let atr = null, open = [];
    for (let i = 1; i < B.length; i++) {
      const c = B[i], p = B[i - 1];
      const tr = Math.max(c[2] - c[3], Math.abs(c[2] - p[4]), Math.abs(c[3] - p[4]));
      atr = atr == null ? tr : atr + (tr - atr) / 14;
      if (open.length) {
        for (const f of open) {
          if (f.dir === 1) { if (c[3] <= f.bot) f.filled = c[0]; else if (c[3] < f.top) f.top = c[3]; }
          else if (c[2] >= f.top) f.filled = c[0]; else if (c[2] > f.bot) f.bot = c[2];
        }
        open = open.filter(f => !f.filled);
      }
      if (i < 2) continue;
      const a = B[i - 2], min = 0.25 * atr;
      let f = null;
      if (c[3] > a[2] && c[3] - a[2] >= min) f = { dir: 1, top: c[3], bot: a[2], top0: c[3], bot0: a[2], t: B[i - 1][0], conf: nextB(c[0], tf), filled: null };
      else if (c[2] < a[3] && a[3] - c[2] >= min) f = { dir: -1, top: a[3], bot: c[2], top0: a[3], bot0: c[2], t: B[i - 1][0], conf: nextB(c[0], tf), filled: null };
      if (f) { out.push(f); open.push(f); }
    }
    return out;
  }
  function setMarkers() {
    if (!markers) return;
    const first = S.bars.length ? S.bars[0][0] : 0, M = [];
    if (SMCR && U.smc && !X.smcOff) {
      const keep = (a, k) => (U.smcAll ? a : a.slice(-k));   // Recent: the newest only · Whole chart: all
      if (!U.zz) for (const s of keep(SMCR.swings, 40)) if (s.t >= first) M.push({ time: s.t / 1000, position: s.side === 'H' ? 'aboveBar' : 'belowBar', color: s.side === 'H' ? COL.down : COL.up, shape: 'circle', size: 0.4, text: s.label });
      for (const w of keep(SMCR.sweeps, 6)) if (w.t >= first) M.push({ time: w.t / 1000, position: w.dir === -1 ? 'aboveBar' : 'belowBar', color: COL.warn, shape: w.dir === -1 ? 'arrowDown' : 'arrowUp', text: 'sweep' });
    }
    // order flow: absorption marks (Indicators → Order flow → Absorption marks)
    OFX.abs = ofAbs();
    for (const m of OFX.abs) if (m.t >= first) M.push({ time: m.t / 1000, position: m.side === 1 ? 'belowBar' : 'aboveBar', color: m.side === 1 ? COL.up : COL.down, shape: m.side === 1 ? 'arrowUp' : 'arrowDown', text: 'absorb' });
    // extension marks: { t (ms), position, color, shape, text } — snapped to the chart's candle, never past the replay clock
    const last = S.bars.length ? S.bars[S.bars.length - 1][0] : 0, now = nowT();
    for (const f of X.marks) { try { for (const m of f()) if (m.t >= first && m.t <= now && bucket(m.t, U.tf) <= last && !(m.tm && !tmShown(m.t))) M.push({ time: bucket(m.t, U.tf) / 1000, position: m.position, color: m.color, shape: m.shape, text: m.text, ...(m.size ? { size: m.size } : {}) }); } catch (e) { console.error(e); } }
    M.sort((a, b) => a.time - b.time);
    markers.setMarkers(M);
    emit('marks');   // the Compare chart redoes its trade history marks too (a paper trade closed on its coin)
  }

  // trade marks on the loaded candles up to the clock: the ones showing, or (ignoreClear) all of them while the switch is on
  function tmCount(ignoreClear) {
    if (!U.tmarks || !S.bars.length) return 0;
    const first = S.bars[0][0], last = S.bars[S.bars.length - 1][0], now = nowT(), c = tmClr()[U.sym] || 0; let n = 0;
    for (const f of X.marks) { try { for (const m of f()) if (m.tm && m.t >= first && m.t <= now && bucket(m.t, U.tf) <= last && (ignoreClear || !(c >= m.t))) n++; } catch (e) { /* reported where it paints */ } }
    return n;
  }
  function tmClear(sym, t) { const c = tmClr(); if (t) c[sym] = t; else delete c[sym]; if (!R.on) store.set('rd-tmclr', TMC); setMarkers(); prim.req(); legend(); }
  function clearTm() {
    const sym = U.sym, n = tmCount(false), was = tmClr()[sym] || 0; if (!n) return;
    tmClear(sym, nowT());
    hint(`${esc(sym)}: ${n} trade mark${n === 1 ? '' : 's'} hidden · new trades still show`, [['Undo', () => { tmClear(sym, was); hint(); }], ['OK', () => hint()]]);
  }
  X.legend.push(() => {   // "5 trade marks · Clear" while this coin shows some; after a clear, the way back
    const n = tmCount(false);
    if (n) return `<button type="button" class="lg-btn" data-act="tmclr" title="Hide the trade marks on this coin up to now (your paper trades; for admins the bot's signals, trades and exits). New trades still show. Also in the 🗑 menu; Indicators → Trade history turns them all off.">${n} trade mark${n === 1 ? '' : 's'} · Clear</button>`;
    const h = tmClr()[U.sym] ? tmCount(true) : 0;
    return h ? `<button type="button" class="lg-btn m" data-act="tmshow" title="Show the trade marks you cleared on this coin">Show ${h} cleared trade marks</button>` : '';
  });

  // ------------------------------------------------------------------ legend, header, replay controls
  const LG = $('[data-legend]');
  let hoverBar = null;
  // Details: how much of this text sits over the chart. All · Short (one line of numbers) · Off (the market and its prices). An open 🎯 call
  // (class lg-keep) stays in view in every mode: it has a deadline.
  const LGW = { all: 'All', short: 'Short', off: 'Off' }, LGN = { all: 'short', short: 'off', off: 'all' };
  const LGTIP = 'Details: what this text over the chart shows. All: everything. Short: one line of numbers (plan totals, trade stories and their buttons only in All). Off: just the market and its prices. Click to switch All → Short → Off, or press D. Also under Indicators → Details. An open 🎯 call always shows.';
  const lgMode = () => (U.lg === 'short' || U.lg === 'off' ? U.lg : 'all');
  function setLg(v) { U.lg = LGW[v] ? v : LGN[lgMode()]; saveUI(); headUI(); legend(); emit('lg'); }   // the Compare chart follows it until its own is picked
  LG.addEventListener('pointerdown', e => { if (e.button === 0 && e.target.closest('[data-act="lgm"]')) { e.preventDefault(); setLg(); } });   // on the press: the legend repaints on every tick
  function legend() {
    const b = hoverBar || lastBar(); if (!b) { LG.innerHTML = ''; return; }
    const ch = b[4] - b[1], up = ch >= 0, cl = up ? 'up' : 'down';
    let l2 = '';
    if (U.vol && volOK()) {   // FX: the main USD pairs, with their CME future's volume
      const bi = S.bars.indexOf(b), av = bi >= 0 ? volAvg(bi, false) : null, x = av > 0 ? b[5] / av : null;
      l2 = `<span title="Volume of this candle${x != null ? ` and how it compares with the average of the ${VMA} candles before it` : ''}${U.ex === 'fx' ? '. ' + esc(fxVolTip(U.sym)) : ''}">Vol${U.ex === 'fx' ? ` <em class="lg-fx">${fxVolTag(U.sym)}</em>` : ''} <b>${fv(b[5])}</b>${x != null ? ` · <b class="${x >= 2 ? 'warn' : ''}">${x.toFixed(1)}×</b> avg` : ''}</span>`;
    }
    if (U.of) l2 += OF.legend(b);
    if (U.rsi) l2 += RSI.legend(b);
    if (U.bt) l2 += btLegend();
    if (U.vp) l2 += vpLegend();
    for (const k in EMAS) if (U[k]) { const a = emaArr(EMAS[k][0]); const i = a.findIndex(p => p.time === b[0] / 1000); if (i >= 0) l2 += `<span style="color:${EMAS[k][1]}">EMA ${EMAS[k][0]} ${fp(a[i].value)}</span>`; }
    const pre = l2; let ext = ''; l2 = '';   // pre: the indicators above · ext: the add-ons (plans, sessions, news...) · l2 from here: the levels below
    for (const f of X.legend) { try { const h = f(); if (h) ext += h; } catch (e) { console.error(e); } }
    if (U.tline && TLS) { const Ln = S.bars.length - 1, hold = TLS.filter(l => !l.htf && l.brkT == null && l.liveBrk == null).map(l => { const L1 = t2l(l.t1), L2 = t2l(l.t2); if (L1 == null || L2 == null || L2 === L1) return '';
        const v = l.p1 + (l.p2 - l.p1) * (Ln - L1) / (L2 - L1); return `<b class="${l.side === 'L' ? 'up' : 'down'}" title="${l.htf ? l.htf + ' ' : ''}${l.side === 'L' ? 'support' : 'resistance'} line, ${l.nT} touches when drawn">${l.htf ? l.htf + ' ' : ''}${l.p2 < l.p1 ? '↘' : '↗'} ${fp(v)}</b>`; }).filter(Boolean);
      const nb = TLS.filter(l => l.liveBrk != null).length, ht = {}; for (const l of TLS) if (l.htf) ht[l.htf] = (ht[l.htf] || 0) + 1;
      const htx = Object.keys(ht).sort((a, b) => TF[b].ms - TF[a].ms).map(k => '+' + ht[k] + ' ' + k).join(' ');
      l2 += `<span>Trend lines <em title="Drawn from the candles closed by then and kept there as price moves">drawn ${tshort(TLS.at)}</em>${hold.length ? ' ' + hold.join(' · ') : ''}${htx ? ` · <em title="Lines from your higher-timeframe charts of this coin (top-down), the nearest one each side. Their prices are on the chart.">${htx}</em>` : ''}${nb ? ` · <b class="m">${nb} broken since</b>` : ''}</span><button type="button" class="lg-btn" data-act="tlredraw" title="Draw the trend lines again from the latest closed candles (this coin and timeframe)">Redraw now</button>`; }
    if (U.pdhl && PDAY) l2 += `<span>PDH <b>${fp(PDAY.h)}</b> · PDL <b>${fp(PDAY.l)}</b></span>`;
    if (U.liq && SMCR && SMCR.liq) {
      const px = S.lastPx, lv = SMCR.liq.filter(l => l.kind === 'swing');
      const up = lv.filter(l => l.side === 'H' && l.p >= px).sort((a, b) => a.p - b.p)[0], dn = lv.filter(l => l.side === 'L' && l.p <= px).sort((a, b) => b.p - a.p)[0];
      if (up || dn) l2 += `<span title="Liquidity: the nearest swing high above the price (buy-side, BSL) and swing low below it (sell-side, SSL) that price has not taken yet: stop orders rest just past them">${up ? `BSL <b class="down">${fp(up.p)}</b>` : ''}${up && dn ? ' · ' : ''}${dn ? `SSL <b class="up">${fp(dn.p)}</b>` : ''}</span>`;
    }
    if (U.eq && SMCR && SMCR.eqs) {
      const px = S.lastPx, open = SMCR.eqs.filter(e => !e.taken);
      const up = open.filter(e => e.side === 'H' && e.p >= px).sort((a, b) => a.p - b.p)[0], dn = open.filter(e => e.side === 'L' && e.p <= px).sort((a, b) => b.p - a.p)[0];
      if (up || dn) l2 += `<span title="The nearest equal highs above the price and equal lows below it that price has not taken yet: stops rest there">${up ? `EQH <b class="down">${fp(up.p)}</b>` : ''}${up && dn ? ' · ' : ''}${dn ? `EQL <b class="up">${fp(dn.p)}</b>` : ''}</span>`;
    }
    if (U.kpoi && KPOI) {
      const one = (q, arrow) => q ? `<span title="${esc(poiWhy(q, KPOI.htf))}">POI ${arrow} <b class="${q.d === 1 ? 'up' : 'down'}">${fp(q.z.bot)}–${fp(q.z.top)}</b> <b class="poi-g">${q.grade}/${q.of}</b></span>` : '';
      const s = one(KPOI.up, '▼') + one(KPOI.dn, '▲');
      l2 += s || '<span>POI: no untouched order block</span>';
    }
    if (smcAny() && SMCR) l2 += `<span>SMC trend <b class="${SMCR.trend === 1 ? 'up' : SMCR.trend === -1 ? 'down' : ''}">${SMCR.trend === 1 ? 'up' : SMCR.trend === -1 ? 'down' : '—'}</b></span>` +
      `<button type="button" class="lg-btn" data-act="smcall" data-v="${U.smcAll ? 0 : 1}" title="${U.smcAll ? 'SMC is labelling every loaded candle. Click to show only the newest structure.' : 'SMC is labelling the newest structure only. Click to label the whole chart.'}">${U.smcAll ? 'All · show recent' : 'Recent · show all'}</button>`;
    const m = lgMode(); let keep = '';
    if (m !== 'all' && ext.includes('lg-keep')) {   // an open 🎯 call: its own line, out of the clipped one
      const T = document.createElement('template'); T.innerHTML = ext;
      for (const el of [...T.content.querySelectorAll('.lg-keep')]) { keep += el.outerHTML; el.replaceWith(''); }
      ext = T.innerHTML;
    }
    const main = m === 'all' ? pre + ext + l2 : m === 'short' ? pre + l2 + ext : '';   // Short: the levels before the add-ons, so they make the one line
    LG.classList.toggle('lg-short', m === 'short');
    const det = `<button type="button" class="lg-btn lg-det${m === 'all' ? '' : ' on'}" data-act="lgm" title="${LGTIP}" aria-label="Details: ${LGW[m]}. Switch to ${LGW[LGN[m]]}">👁 ${LGW[m]}</button>`;
    LG.innerHTML = `<div class="l1"><b>${esc(mktName(U.sym))} · ${U.tf} · ${exLabel()}${U.ex === 'fx' && FXIDX[U.sym] ? ` <em class="lg-fx" title="${esc(idxTip(U.sym))}">futures · ~10 min delayed</em>` : U.ex === 'fx' && FXSTK[U.sym] ? ` <em class="lg-fx" title="${esc(stkTip(U.sym))}">stock · US hours</em>` : U.ex === 'fx' && GOLD[U.sym] ? ` <em class="lg-fx" title="${esc(GOLDTIP)}">spot gold · Dukascopy</em>` : U.ex === 'fx' ? ' <em class="lg-fx" title="Interbank prices (the market TradingView’s FX charts show), via our server, ~10 s refresh. Chart and paper trades only.' + (FXFUT[U.sym] ? ' Volume: the ' + FXFUT[U.sym] + ' CME future’s.' : ' No volume (no busy CME future for this pair).') + '">interbank</em>' : ''}</b><span class="ohlc"><span><em>O</em>${fp(b[1])}</span><span><em>H</em>${fp(b[2])}</span><span><em>L</em>${fp(b[3])}</span><span class="${cl}"><em>C</em>${fp(b[4])}</span><span class="${cl}">${up ? '+' : '−'}${fp(Math.abs(ch))} (${pct(ch / b[1] * 100)})</span></span>${det}</div>${main ? `<div class="l2">${main}</div>` : ''}${keep ? `<div class="l3">${keep}</div>` : ''}`;
    if (m === 'short') { const e2 = LG.querySelector('.l2'); if (e2) e2.classList.toggle('cut', e2.scrollWidth > e2.clientWidth + 1); }   // fade the cut end
  }
  chart.subscribeCrosshairMove(p => {
    hoverPt = p && p.point ? { x: p.point.x, y: p.point.y } : null;
    if (p && p.time != null) { const t = p.time * 1000, B = S.bars; let lo = 0, hi = B.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (B[m][0] <= t) lo = m; else hi = m - 1; } hoverBar = B[lo] && B[lo][0] === t ? B[lo] : null; }
    else hoverBar = null;
    legend();
  });
  function headUI() {
    $('[data-sym]').textContent = U.sym; $('[data-exname]').textContent = exLabel();
    $$('[data-tf]').forEach(b => b.classList.toggle('on', b.dataset.tf === U.tf)); $('[data-tfsel]').value = U.tf;
    $('[data-act="smc"]').setAttribute('aria-pressed', String(smcAny()));
    $$('[data-act="smcall"]').forEach(b => { if (!b.closest('[data-legend]')) b.classList.toggle('on', (b.dataset.v === '1') === !!U.smcAll); });
    $$('[data-ind]').forEach(i => { i.checked = !!U[i.dataset.ind]; });
    $$('[data-act="btsz"]').forEach(b => { const on = b.dataset.v === String(U.btMin || 'auto'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('[data-act="vpm"]').forEach(b => { const on = b.dataset.v === (U.vpMode === 'day' ? 'day' : 'vis'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('[data-act="vpl"]').forEach(b => { const on = b.dataset.v === (U.vpLook === 'classic' ? 'classic' : 'desk'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('[data-act="vpp"]').forEach(b => { const on = b.dataset.v === (U.vpPrev === 'vol' || U.vpPrev === 'tpo' ? U.vpPrev : 'off'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('[data-btopts]').forEach(e => { e.hidden = !U.bt; }); $$('[data-vpopts]').forEach(e => { e.hidden = !U.vp; });
    $$('[data-act="pdd"]').forEach(b => { const on = b.dataset.v === (U.pdhlAll ? 'all' : 'today'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('[data-pdopts]').forEach(e => { e.hidden = !U.pdhl; });
    $$('[data-act="candles"]').forEach(b => { const on = b.dataset.v === (U.candles === 'mono' ? 'mono' : 'color'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('[data-act="lgm"][data-v]').forEach(b => { const on = b.dataset.v === lgMode(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    document.title = (X.titlePre || '') + `${coin(U.sym)} ${S.lastPx ? fp(S.lastPx) : ''} · ${R.on ? 'Replay' : 'Desk'} · ReplayDesk`;
    $$('.wl-row').forEach(r => r.classList.toggle('on', r.dataset.s === U.sym));
  }
  function modeUI() {
    root.classList.toggle('replay', R.on);
    rpUI();
    $('[data-mode] span').textContent = R.on ? 'REPLAY' : 'LIVE';
    $('[data-speed]').value = String(R.speed); $('[data-stepsize]').value = R.step;
    clockUI(); headUI(); renderAll(); emit('mode'); ltip.hidden = true; qEnd(); menuClose();
  }
  // the floating replay bar: shown in a replay and while selecting its start; its labels fold away on a narrow chart
  function rpUI() {
    const sel = selecting(), bar = $('[data-rp]');
    root.classList.toggle('rsel', sel);
    bar.hidden = !(R.on || sel); $('[data-rpm]').hidden = !R.on;
    $$('[data-act="rselect"]').forEach(b => b.setAttribute('aria-pressed', String(sel)));
    $$('[data-tool="cut"]').forEach(b => b.classList.toggle('on', sel || b.dataset.tool === TOOL));
    const rb = $('.dk-rbtn');
    if (rb) { rb.setAttribute('aria-pressed', String(R.on || sel)); rb.title = R.on ? 'Close the replay: back to live' : sel ? 'Cancel: back to live' : 'Replay: pick a candle on the chart and trade from there, candle by candle'; }
    $('[data-rselt]').textContent = R.on ? 'Click the candle to restart from' : 'Click the candle the replay starts from';
    rpFit();
  }
  function rpFit() {
    const bar = $('[data-rp]'), ch = $('.dk-chart');
    if (!bar || bar.hidden || !ch) return;
    bar.classList.remove('rf1', 'rf2', 'rf3');   // not f1 / f2: site.css uses those
    const max = (ch.classList.contains('cmp-on') ? ch.clientWidth / 2 : ch.clientWidth) - 24;
    for (const c of ['rf1', 'rf2', 'rf3']) { if (bar.offsetWidth <= max) break; bar.classList.add(c); }
  }
  window.addEventListener('resize', () => rpFit());
  if (window.ResizeObserver) { let q = false; new ResizeObserver(() => { if (!q) { q = true; requestAnimationFrame(() => { q = false; rpFit(); }); } }).observe($('[data-rp]')); }   // the clock and the trade tally fill in after it shows
  function clockUI() { $$('[data-clock]').forEach(e => { e.textContent = R.on ? tnice(R.clock) : ''; }); }
  function playUI() { $$('[data-act="play"]').forEach(b => { b.innerHTML = ic(R.playing ? 'pause' : 'play'); b.setAttribute('aria-label', R.playing ? 'Pause' : 'Play'); }); }
  function stepLabel() { const o = $('[data-stepsize] option[value="small"]'); if (o) o.textContent = 'Step: ' + ({ '1H': '1 hour', '4H': '4 hours', '1D': '1 day' }[R.on && R.res ? R.res : resOf(U.tf)] || (R.on && R.res ? R.res : resOf(U.tf))); }
  $('[data-stepsize]').innerHTML = '<option value="bar">Step: 1 bar</option><option value="small">Step: 1m</option>';

  // The top bar never runs under the right-hand buttons: when it doesn't fit (a narrower screen, the replay controls, the
  // admin's web-trading chip) it folds step by step — t1 pill labels → icons, t2 the chips go compact, t3 the step-size
  // select hides, t4 the timeframe buttons become a dropdown, t5 the exchange tag and the fullscreen button hide.
  // Re-checked whenever the bar, the replay controls or the right-hand group resize.
  const topEl = $('.dk-top');
  let fitQ = false;
  // On a phone: p1 hides the logo, p2 the LIVE / REPLAY dot (a 390px screen with the admin's web-trading chip needs p1).
  function fitTop() {
    fitQ = false;
    if (!topEl) return;
    const ph = phone(), steps = ph ? ['p1', 'p2', 'p3', 'p4', 'p5'] : ['t1', 't2', 't3', 't4', 't5'];
    topEl.classList.remove('t1', 't2', 't3', 't4', 't5', 'p1', 'p2', 'p3', 'p4', 'p5');
    for (const c of steps) { if (topEl.scrollWidth <= topEl.clientWidth + 1) break; topEl.classList.add(c); }
  }
  const fitSoon = () => { if (!fitQ) { fitQ = true; requestAnimationFrame(fitTop); } };
  if (topEl && window.ResizeObserver) { const ro = new ResizeObserver(fitSoon); [topEl, $('.dk-right'), $('[data-rp]')].forEach(e => e && ro.observe(e)); }
  window.addEventListener('resize', fitSoon);

  let uiQ = false;
  function tickUI() {
    if (uiQ) return; uiQ = true;
    requestAnimationFrame(() => { uiQ = false; legend(); renderTicket(); renderAcct(); renderBottom(true); syncLines(); qtUI(); if (Q.on) qRead(); document.title = (X.titlePre || '') + `${coin(U.sym)} ${S.lastPx ? fp(S.lastPx) : ''} · ${R.on ? 'Replay' : 'Desk'} · ReplayDesk`; emit('tick'); });
  }
  function renderAll() { renderTicket(); renderAcct(); renderBottom(false); syncLines(); legend(); qtUI(); }

  // ------------------------------------------------------------------ watchlist & coin search
  let WL = store.get('rd-wl-v1', null) || ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'SUIUSDT', 'LINKUSDT', 'AVAXUSDT', '1000PEPEUSDT'];
  const WLD = {};
  const saveWL = () => { store.set('rd-wl-v1', WL); emit('watchlist', WL); };
  const exFor = s => { for (const ex of [U.ex, 'binance', 'bybit', 'fx']) if (SYMS[ex] && SYMS[ex].some(x => x.s === s)) return ex; return /USDT$/.test(s) ? (U.ex === 'fx' ? 'binance' : U.ex) : 'fx'; };
  const wlDec = (s, px) => (exFor(s) === 'fx' ? (FXIDX[s] || FXSTK[s] ? 2 : GOLD[s] || /JPY$|^DXY$/.test(s) ? 3 : 5) : px >= 100 ? 2 : px >= 1 ? 4 : 6);
  function renderWatch() {
    $('[data-watch]').innerHTML = WL.map(s => { const d = WLD[s]; return `<div class="wl-row${s === U.sym ? ' on' : ''}" data-s="${esc(s)}"><b>${esc(coin(s))}${X.wlMark ? X.wlMark(s) : ''}</b><span class="mono">${d ? fp(d.px, wlDec(s, d.px)) : '…'}</span><span class="chg ${d && d.chg < 0 ? 'down' : 'up'}">${d ? pct(d.chg) : ''}</span></div>`; }).join('') || '<p class="wl-note">Your watchlist is empty.</p>';
  }
  const watchVisible = () => !$('[data-pane="watch"]').hidden && (!phone() || $('.dk-side').classList.contains('open'));
  async function pollWatch(force) {
    if (document.hidden || (!force && !watchVisible())) return;
    if (WL.some(s => !/USDT$/.test(s))) await symList('fx').catch(() => null);
    await Promise.allSettled(WL.map(s => api(exFor(s)).ticker(s).then(d => { WLD[s] = d; })));
    renderWatch();
  }
  const sModal = $('[data-search]'), sList = $('[data-slist]'), sIn = $('[data-q]');
  let sEx = 'all', sSel = 0, sRows = [];
  const SEXS = ['binance', 'bybit', 'fx'];
  const ALIAS = { XAU: 'GOLD', XAUT: 'GOLD', PAXG: 'GOLD', XAG: 'SILVER', XPT: 'PLATINUM', XPD: 'PALLADIUM' };
  async function openSearch() {
    $$('[data-sex]').forEach(b => b.classList.toggle('on', b.dataset.sex === sEx));
    openModal(sModal); sIn.value = ''; sIn.focus(); await renderSearch();
  }
  async function renderSearch() {
    sList.innerHTML = '<div class="pt-empty"><div><div class="spin" style="width:18px;height:18px;margin:0 auto 8px;border:2px solid var(--dk-line);border-top-color:var(--primary);border-radius:99px;animation:spin .8s linear infinite"></div>Loading coins…</div></div>';
    const want = sEx === 'all' ? SEXS : [sEx], fail = [];
    const [ls, ts] = await Promise.all([Promise.allSettled(want.map(ex => symList(ex))), Promise.allSettled(want.map(ex => tickers24(ex)))]);
    let rows = [];
    want.forEach((ex, i) => {
      if (ls[i].status !== 'fulfilled') { fail.push(EX[ex].name); return; }
      const tk = ts[i].status === 'fulfilled' ? ts[i].value : {};
      for (const s of ls[i].value) rows.push({ s, ex, t: tk[s.s] || {} });
    });
    if (!rows.length) { sList.innerHTML = `<div class="pt-empty">Could not load the markets from ${esc(fail.join(' or ') || 'the exchanges')}. Check the connection and try again.</div>`; return; }
    const q = sIn.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (q) {
      const words = r => (r.s.name || '').toUpperCase().replace(/[^A-Z0-9]/g, '') + (ALIAS[r.s.b] || '');
      rows = rows.filter(r => r.s.s.includes(q) || words(r).includes(q));
      const rank = r => (r.s.b === q || r.s.b === '1000' + q ? 0 : r.s.b.startsWith(q) ? 1 : r.s.s.includes(q) ? 2 : 3);
      rows.sort((a, b) => rank(a) - rank(b) || (b.ex === 'fx') - (a.ex === 'fx') || (b.t.vol || 0) - (a.t.vol || 0));
    } else rows.sort((a, b) => (WL.includes(b.s.s) - WL.includes(a.s.s)) || (b.t.vol || 0) - (a.t.vol || 0));
    sRows = rows.slice(0, 80); sSel = 0;
    sList.innerHTML = sRows.map((r, i) => `<div class="s-row${i === 0 ? ' sel' : ''}" role="option" data-i="${i}"><button type="button" class="s-star${WL.includes(r.s.s) ? ' on' : ''}" data-star="${esc(r.s.s)}" aria-label="Watchlist">${ic('star')}</button>
      <b>${r.ex === 'fx' ? esc(mktName(r.s.s, 'fx')) : `${esc(r.s.b)}<span>/USDT</span>`}${r.s.cat ? `<em class="s-cat">${esc(r.s.cat)}</em>` : ''}</b><span class="s-ex ${r.ex}" title="${r.ex === 'fx' && FXSTK[r.s.s] ? esc(stkTip(r.s.s)) : r.ex === 'fx' && FXIDX[r.s.s] ? esc(idxTip(r.s.s)) : r.ex === 'fx' && GOLD[r.s.s] ? esc(GOLDTIP) : r.ex === 'fx' ? 'Interbank FX prices (TradingView’s FX charts): chart and paper only' : esc(EX[r.ex].name) + ' USDT perpetual'}">${r.ex === 'fx' && FXIDX[r.s.s] ? 'CME' : r.ex === 'fx' && FXSTK[r.s.s] ? 'NASDAQ' : r.ex === 'fx' ? 'FX' : esc(EX[r.ex].name)}</span><span class="mono">${r.t.px ? fp(r.t.px, Math.min(8, decs(r.s.k))) : ''}</span><span class="chg ${(r.t.chg || 0) < 0 ? 'down' : 'up'}">${r.t.chg != null ? pct(r.t.chg) : ''}</span></div>`).join('') ||
      `<div class="pt-empty">Nothing matches “${esc(sIn.value)}”${sEx === 'all' ? '' : ' on ' + EX[sEx].name}.</div>`;
    if (fail.length && sRows.length) sList.insertAdjacentHTML('beforeend', `<div class="pt-empty">${esc(fail.join(' and '))} did not answer, so ${fail.length > 1 ? 'they are' : 'it is'} missing here.</div>`);
  }
  function searchMove(d) { const rs = $$('.s-row', sList); if (!rs.length) return; sSel = (sSel + d + rs.length) % rs.length; rs.forEach((r, i) => r.classList.toggle('sel', i === sSel)); rs[sSel].scrollIntoView({ block: 'nearest' }); }
  function chooseRow(i) { const r = sRows[i]; if (!r) return; closeModals(); setSymbol(r.s.s, r.ex); }
  let sT = null;
  sIn.addEventListener('input', () => { clearTimeout(sT); sT = setTimeout(renderSearch, 120); });
  sIn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); searchMove(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); searchMove(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); chooseRow(sSel); } else if (e.key === 'Escape') closeModals();
  });
  sList.addEventListener('click', e => {
    const st = e.target.closest('[data-star]');
    if (st) { const s = st.dataset.star; WL = WL.includes(s) ? WL.filter(x => x !== s) : WL.concat(s); saveWL(); st.classList.toggle('on', WL.includes(s)); renderWatch(); pollWatch(true); return; }
    const r = e.target.closest('.s-row'); if (r) chooseRow(+r.dataset.i);
  });

  function setSymbol(sym, ex) {
    if (sym === U.sym && (!ex || ex === U.ex)) return;
    U.sym = sym; if (ex) U.ex = ex; saveUI();
    SEL = null; DRAFT = null; MEASURE = null; hoverBar = null; S.lastPx = null; hint();
    symList(U.ex).catch(() => null);
    headUI(); emit('sym'); ltip.hidden = true; qEnd(); menuClose();
    if (R.on) rebuildReplay(); else loadLive();
  }
  // open a coin at a past moment (admin signal list): straight into a replay there, or the live chart if it is too recent
  function openAt(sym, ex, t) {
    if (!isFinite(t) || t > Date.now() - rpMin()) { setSymbol(sym, ex); return; }
    if (sym !== U.sym || (ex && ex !== U.ex)) {
      U.sym = sym; if (ex) U.ex = ex; saveUI();
      SEL = null; DRAFT = null; MEASURE = null; hoverBar = null; S.lastPx = null; hint();
      symList(U.ex).catch(() => null); headUI(); emit('sym');
    }
    enterReplay(t);
  }
  function setTF(tf) {
    if (!TF[tf] || tf === U.tf) return;
    const at = viewAnchor();   // scrolled back: the new timeframe opens on the same moment (null: on the newest candles)
    U.tf = tf; saveUI(); hoverBar = null; headUI();
    // drop the selection: on 1D an arrow key or a drag moves a drawing whole days, so a box drawn on 1m went far off its chart
    if (SEL) { SEL = null; selUI(); }
    if (R.on) rebuildReplay(at); else loadLive(at);
  }

  // ------------------------------------------------------------------ sheets, modals, panels
  const side = $('.dk-side'), bottom = $('.dk-bottom'), scrim = $('[data-scrim]');
  function sideUI() {
    root.classList.toggle('s-min', !!U.smin);
    const b = $('.dk-right [data-act="side"]'), t = U.smin ? 'Show the side panel' : 'Hide the side panel';
    if (b) { b.setAttribute('aria-pressed', String(!!U.smin)); b.title = t; b.setAttribute('aria-label', t); }
  }
  function sideTab(t) { if (U.smin && !phone()) { U.smin = false; saveUI(); sideUI(); } $$('[data-ptab]').forEach(b => b.classList.toggle('on', b.dataset.ptab === t)); $$('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== t; }); if (t === 'watch') { renderWatch(); pollWatch(true); } emit('pane', t); qtUI(); }
  function openSheet(name) {
    closeSheets(true);
    if ($(`[data-pane="${name}"]`)) { sideTab(name); side.classList.add('open'); }
    else if (name === 'pos') { bottom.classList.add('open'); renderBottom(false); }
    scrim.hidden = false;
    $$('[data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === name));
  }
  function closeSheets(keepTab) {
    side.classList.remove('open'); bottom.classList.remove('open'); scrim.hidden = true;
    if (!keepTab) $$('[data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === 'chart'));
  }
  let lastFocus = null;
  function openModal(m) { lastFocus = document.activeElement; closeModals(); m.hidden = false; if (m === $('[data-rmodal]')) rModalInit(); }
  function closeModals() { $$('.dk-modal').forEach(m => { m.hidden = true; }); if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (e) { /* gone */ } lastFocus = null; }
  const anyModal = () => $$('.dk-modal').some(m => !m.hidden);
  $$('.dk-modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) closeModals(); }));

  const pad = n => String(n).padStart(2, '0');
  const toLocalInput = t => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const fromLocalInput = v => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NaN; };
  // a replay can start up to 2 feed candles ago (enterReplay); the box opens on today 00:00 UTC
  const rLatest = () => Math.floor((Date.now() - rpMin()) / MIN) * MIN;
  const rToday = () => Math.min(Math.floor(Date.now() / DAY) * DAY, rLatest());
  function rModalInit() { const inp = $('[data-rdate]'); inp.max = toLocalInput(rLatest()); inp.value = toLocalInput(rToday()); }
  async function randomStart() {
    let t0 = Date.now() - 730 * DAY;
    try { const m = (await symList(U.ex)).find(s => s.s === U.sym); if (m && m.t0) t0 = Math.max(t0, m.t0 + 14 * DAY); } catch (e) { /* default range */ }
    const t1 = Date.now() - 2 * DAY;
    enterReplay(t0 >= t1 ? t1 - DAY : t0 + Math.random() * (t1 - t0));
  }

  // ------------------------------------------------------------------ inline stop / target edit in the positions table
  function editCell(td) {
    const p = A.pos.find(x => x.id === +td.dataset.id); if (!p) return;
    const f = td.dataset.edit, L = p.side === 1;
    td.innerHTML = `<input class="mono" style="width:96px;height:24px;padding:0 6px;border:1px solid var(--primary);border-radius:6px;background:var(--dk-bg);color:var(--text);font-size:12px" value="${p[f] ? rt(p[f]) : ''}" placeholder="none">`;
    const inp = td.querySelector('input'); inp.focus(); inp.select();
    let done = false;
    const commit = save => {
      if (done) return; done = true;
      if (save) {
        const v = num(inp.value), m = markOf(p);
        if (v === null) p[f] = null;
        else if (isNaN(v)) toast('Not a price', 'down');
        else if (f === 'sl' && !((L ? v < m : v > m) && (L ? v > p.liq : v < p.liq))) toast(L ? "A long's stop has to sit between the liquidation price and the price now" : "A short's stop has to sit between the price now and the liquidation price", 'down');
        else if (f === 'tp' && !(L ? v > m : v < m)) toast(L ? "A long's target has to be above the price now" : "A short's target has to be below the price now", 'down');
        else p[f] = rt(v);
      }
      inp.blur(); changed();
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') commit(true); else if (e.key === 'Escape') commit(false); e.stopPropagation(); });
    inp.addEventListener('blur', () => commit(true));
  }

  // ------------------------------------------------------------------ phone Tools menu
  // A phone's top bar has room for the coin, timeframe and Indicators only; the rest of the desktop pills live here.
  // Each item clicks the real (hidden) pill, so SMC, the coach, Find setups and Compare keep one code path.
  const MORE_OF = { smc: '.dk-top .dk-smc', coach: '.dk-top .dk-coachb', find: '.dk-top .dk-findb', cmp: '.dk-top .dk-cmpb', theme: '.dk-right [data-theme-toggle]', full: '.dk-right [data-act="full"]' };
  function moreUI() {
    for (const b of $$('[data-mi]')) {
      const k = b.dataset.mi, o = $(MORE_OF[k]);
      b.hidden = !o || (k === 'full' && !document.fullscreenEnabled);   // iPhone Safari has no page full screen
      b.classList.toggle('on', !!o && k !== 'theme' && k !== 'full' && (o.getAttribute('aria-pressed') === 'true' || o.classList.contains('on')));
    }
  }
  function moreClose() { const p = $('[data-morepop]'); if (p && !p.hidden) { p.hidden = true; $('[data-act="more"]').setAttribute('aria-expanded', 'false'); } }

  // ------------------------------------------------------------------ events
  document.addEventListener('click', e => {
    const mi = e.target.closest('[data-mi]');
    if (mi) { moreClose(); const o = $(MORE_OF[mi.dataset.mi]); if (o) o.click(); return; }
    const a = e.target.closest('[data-act]');
    if (a) {
      const act = a.dataset.act;
      if (act === 'search') openSearch();
      else if (act === 'retry') { hideMsg(); if (S.retry) S.retry(); }
      else if (act === 'ind') { const p = $('[data-indpop]'); p.hidden = !p.hidden; a.setAttribute('aria-expanded', String(!p.hidden)); }
      else if (act === 'more') { const p = $('[data-morepop]'); p.hidden = !p.hidden; a.setAttribute('aria-expanded', String(!p.hidden)); if (!p.hidden) moreUI(); }
      else if (act === 'btsz') { U.btMin = a.dataset.v || 'auto'; saveUI(); headUI(); prim.req(); legend(); }
      else if (act === 'pdd') { U.pdhlAll = a.dataset.v === 'all'; saveUI(); headUI(); pdCheck(); prim.req(); legend(); }
      else if (act === 'lgm') { if (!a.closest('[data-legend]') || e.detail === 0) setLg(a.dataset.v); }   // the legend's button acts on the press (keyboard: here)
      else if (act === 'vpm') { U.vpMode = a.dataset.v === 'day' ? 'day' : 'vis'; saveUI(); headUI(); prim.req(); legend(); }
      else if (act === 'vpl') { U.vpLook = a.dataset.v === 'classic' ? 'classic' : 'desk'; saveUI(); headUI(); prim.req(); legend(); }
      else if (act === 'vpp') { U.vpPrev = a.dataset.v === 'vol' || a.dataset.v === 'tpo' ? a.dataset.v : 'off'; saveUI(); headUI(); prim.req(); legend(); }
      else if (act === 'candles') { U.candles = a.dataset.v === 'mono' ? 'mono' : 'color'; saveUI(); headUI(); applyTheme(); }
      else if (act === 'ofbin') { symList('binance').then(l => { if (l.some(s => s.s === U.sym)) setSymbol(U.sym, 'binance'); else toast(mktName(U.sym) + ' is not listed on Binance futures, so there is no order flow for it here.'); }, () => setSymbol(U.sym, 'binance')); }
      else if (act === 'tmclr') clearTm();
      else if (act === 'tmshow') tmClear(U.sym, 0);
      else if (act === 'tlredraw') { delete TLF[R.on ? 'replay' : 'live'][U.ex + '|' + U.sym + '|' + U.tf]; if (!R.on) tlSave(); smcSchedule(); }
      else if (act === 'smcall') { if (U.tline) { delete TLF[R.on ? 'replay' : 'live'][U.ex + '|' + U.sym + '|' + U.tf]; if (!R.on) tlSave(); } U.smcAll = a.dataset.v === '1'; if (!smcAny() && !U.smcFvg && !U.tline) { U.smc = true; U.choch = true; U.bos = true; U.eq = true; U.liq = true; }   // FVG / trend lines / CHoCH / BOS alone use it too: don't switch SMC on for them
      saveUI(); headUI(); smcSchedule(); legend(); if (!window.SMC) toast('The SMC overlay did not load. Reload the page.', 'down'); }
      else if (act === 'smc') { const on = !smcAny(); U.smc = on; U.choch = on; U.bos = on; U.eq = on; U.liq = on; if (!on) { U.zz = false; U.ob = false; U.kpoi = false; } saveUI(); headUI(); smcSchedule(); if (U.smc && !window.SMC) toast('The SMC overlay did not load. Reload the page.', 'down'); }
      else if (act === 'replay') { if (R.on) { if (selecting()) clearPick(); exitReplay(); } else if (selecting()) clearPick(); else selectBar(); }
      else if (act === 'rselect') { if (selecting()) clearPick(); else selectBar(); }
      else if (act === 'rclose') { if (selecting()) clearPick(); if (R.on) exitReplay(); }
      else if (act === 'rstart') { if (selecting()) clearPick(); openModal($('[data-rmodal]')); }
      else if (act === 'rpick-chart') { closeModals(); selectBar(); }
      else if (act === 'rrandom') randomStart();
      else if (act === 'rgo') { const t = fromLocalInput($('[data-rdate]').value); if (isNaN(t)) toast('Choose a date and time first.'); else enterReplay(t); }
      else if (act === 'rexit') exitReplay();
      else if (act === 'play') { if (R.playing) pausePlay(); else play(); }
      else if (act === 'step') { pausePlay(); step(); }
      else if (act === 'back') stepBack();
      else if (act === 'close-modal') closeModals();
      else if (act === 'close-sheet') closeSheets();
      else if (act === 'collapse') { U.bmin = !U.bmin; saveUI(); root.classList.toggle('b-min', U.bmin); }
      else if (act === 'side') { U.smin = !U.smin; saveUI(); sideUI(); }
      else if (act === 'full') { root.classList.toggle('full'); try { if (root.classList.contains('full') && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); else if (document.fullscreenElement) document.exitFullscreen(); } catch (er) { /* not allowed */ } }
      else if (act === 'tools-m') root.classList.toggle('tools-open');
      else if (act === 'reset') {
        if (!A._armed) { A._armed = true; renderAcct(); setTimeout(() => { A._armed = false; renderAcct(); }, 3500); }
        else { A = freshAcct(); A.epoch = newId(); A.resetPending = true; R.back = []; if (R.on) newSession(); saveAcctNow(); toast('Paper account reset to $10,000 — journal cleared.'); renderAll(); emit('reset'); }
      }
      return;
    }
    if (e.target.closest('[data-tf]')) return setTF(e.target.closest('[data-tf]').dataset.tf);
    const tool = e.target.closest('[data-tool]'); if (tool) return setTool(tool.dataset.tool);
    const sideB = e.target.closest('[data-side]'); if (sideB) { T.side = +sideB.dataset.side; renderTicket(); syncLines(); return; }
    const llb = e.target.closest('[data-ll]');
    if (llb) {
      T.ll = !T.ll;
      if (T.ll) { T.type = 'market'; T.llV = fld('sl').value; }   // llSync fills the stop
      else { if (fld('sl').value === T.llV) fld('sl').value = ''; T.llS = null; }
      renderTicket(); syncLines(); qtUI(); $('[data-tkerr]').hidden = true; return;
    }
    const ot = e.target.closest('[data-otype]'); if (ot) { T.type = ot.dataset.otype; if (T.type === 'limit' && !fld('price').value && S.lastPx) fld('price').value = rt(S.lastPx); renderTicket(); syncLines(); return; }
    const pc = e.target.closest('[data-pct]'); if (pc) { fld('margin').value = Math.floor(avail() * +pc.dataset.pct / 100 * 100) / 100; renderTicket(); return; }
    const pk = e.target.closest('[data-pick-f]'); if (pk) { e.preventDefault(); if (PICK && PICK.field === pk.dataset.pickF) clearPick(); else startPick('field', pk.dataset.pickF); return; }
    if (e.target.closest('[data-place]')) return place();
    const pt = e.target.closest('[data-ptab]'); if (pt) return sideTab(pt.dataset.ptab);
    const bt = e.target.closest('[data-btab]'); if (bt) { BTAB = bt.dataset.btab; if (U.bmin) { U.bmin = false; saveUI(); root.classList.remove('b-min'); } return renderBottom(false); }
    const m = e.target.closest('[data-m]');
    if (m) { const k = m.dataset.m; if (k === 'chart') closeSheets(); else if (k === 'replay') openModal($('[data-rmodal]')); else openSheet(k); return; }
    if (e.target === scrim) return closeSheets();
    const cl = e.target.closest('[data-close]'); if (cl) { const p = A.pos.find(x => x.id === +cl.dataset.close); if (p) { const mk = markOf(p); if (mk == null) toast('No price for this coin yet — try again in a moment.'); else P.close(p, mk, p.mode === 'replay' ? R.clock : Date.now(), 'Closed by you'); } return; }
    const be = e.target.closest('[data-be]'); if (be) { const p = A.pos.find(x => x.id === +be.dataset.be); if (p) { const mk = markOf(p); if (p.side === 1 ? mk > p.entry : mk < p.entry) { p.sl = p.entry; changed(); toast('Stop moved to the entry price.'); } else toast('The trade has to be in profit before the stop can go to the entry.', 'down'); } return; }
    const cn = e.target.closest('[data-cancel]'); if (cn) { A.ord = A.ord.filter(o => o.id !== +cn.dataset.cancel); changed(); toast('Order cancelled.'); return; }
    const ed = e.target.closest('[data-edit]'); if (ed && !ed.querySelector('input')) return editCell(ed);
    const go = e.target.closest('[data-goto]'); if (go && !e.target.closest('button')) { if (go.dataset.goto !== U.sym) setSymbol(go.dataset.goto); return; }
    const wl = e.target.closest('.wl-row'); if (wl) { setSymbol(wl.dataset.s, exFor(wl.dataset.s)); if (phone()) closeSheets(); return; }
    const rq = e.target.closest('[data-rq]'); if (rq) { $('[data-rdate]').value = toLocalInput(rq.dataset.rq === 'today' ? rToday() : Date.now() - parseInt(rq.dataset.rq, 10) * DAY); return; }
    const sx = e.target.closest('[data-sex]'); if (sx) { sEx = sx.dataset.sex; $$('[data-sex]').forEach(b => b.classList.toggle('on', b === sx)); renderSearch(); return; }
    if (!e.target.closest('.dk-ind')) { const p = $('[data-indpop]'); if (!p.hidden) { p.hidden = true; $('[data-act="ind"]').setAttribute('aria-expanded', 'false'); } }
    if (!e.target.closest('.dk-more')) moreClose();
  });
  $('[data-tfsel]').addEventListener('change', e => setTF(e.target.value));
  $$('[data-ind]').forEach(i => i.addEventListener('change', () => {
    U[i.dataset.ind] = i.checked; saveUI(); headUI();
    if (i.dataset.ind === 'tmarks') { setMarkers(); prim.req(); legend(); return; }
    if (i.dataset.ind === 'volMa' || i.dataset.ind === 'volHi') volSet();
    else if (i.dataset.ind === 'vol') { volSet(); cs.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: U.vol ? 0.18 : 0.06 } }); }
    else if (i.dataset.ind === 'smc') { U.choch = U.smc; U.bos = U.smc; U.eq = U.smc; U.liq = U.smc; saveUI(); headUI(); smcSchedule(); }
    else if (i.dataset.ind === 'choch' || i.dataset.ind === 'bos' || i.dataset.ind === 'eq' || i.dataset.ind === 'liq' || i.dataset.ind === 'ob' || i.dataset.ind === 'kpoi') smcSchedule();
    else if (i.dataset.ind === 'zz') { smcSchedule(); setMarkers(); }
    else if (i.dataset.ind === 'of' || i.dataset.ind === 'cvd' || i.dataset.ind === 'ofAbs' || i.dataset.ind === 'ofNum') { ofSet(); setMarkers(); } else if (i.dataset.ind === 'rsi') { RSI.set(); legend(); }
    else if (i.dataset.ind === 'bt') btSet();
    else if (i.dataset.ind === 'vp') prim.req();
    else if (i.dataset.ind === 'pdhl') { pdCheck(); prim.req(); } else if (i.dataset.ind === 'smcTaken' || i.dataset.ind === 'aplusDone' || i.dataset.ind === 'hilo') prim.req(); else if (i.dataset.ind === 'smcFvg' || i.dataset.ind === 'tline' || i.dataset.ind === 'tlineHtf') { if (i.dataset.ind === 'tline' && !U.tline) { TLF.live = {}; TLF.replay = {}; tlSave(); } smcSchedule(); } else if (i.dataset.ind === 'qt') qtUI(); else if (i.dataset.ind === 'aplus' || i.dataset.ind === 'aplusPause' || i.dataset.ind === 'aplusAlert' || i.dataset.ind === 'aplusRing' || i.dataset.ind === 'aplusRingTrig' || i.dataset.ind === 'aplusFull') emit('aplus'); else if (i.dataset.ind === 'poi' || i.dataset.ind === 'poiAll' || i.dataset.ind === 'poiPause') emit('poi'); else if (i.dataset.ind === 'wins' || i.dataset.ind === 'winsAp' || i.dataset.ind === 'winsRd' || i.dataset.ind === 'winsLoss') emit('wins'); else setEMAs();
    legend();
  }));
  // changed on another device or in another tab: take it and redraw, like ticking it here (not saved again)
  X.apply['rd-ui-v1'] = o => {
    if (o.tline === false && U.tline) TLF.replay = {};
    Object.assign(U, o); headUI();
    cs.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: U.vol ? 0.18 : 0.06 } });
    volSet(); setEMAs(); ofSet(); btSet(); RSI.set(); pdCheck(); smcSchedule(); applyTheme(); qtUI(); toolUI(); setMarkers(); prim.req(); legend();
    emit('aplus'); emit('poi'); emit('wins');
  };
  X.apply['rd-tl-v1'] = o => { TLF.live = o; smcSchedule(); };
  X.apply['rd-tmclr'] = o => { for (const k in TMC) delete TMC[k]; Object.assign(TMC, o); setMarkers(); prim.req(); legend(); };
  X.apply['rd-wl-v1'] = o => { if (!Array.isArray(o)) return; WL = o.filter(s => typeof s === 'string'); renderWatch(); pollWatch(true); emit('watchlist', WL); };
  $('[data-speed]').addEventListener('change', e => { R.speed = +e.target.value; saveR(); });
  $('[data-stepsize]').addEventListener('change', e => { R.step = e.target.value; saveR(); });
  tk.addEventListener('input', e => {
    if (e.target.dataset.f === 'lev') { U.lev = +e.target.value; saveUI(); }
    renderTicket(); syncLines(); qtUI(); $('[data-tkerr]').hidden = true;
  });
  document.addEventListener('keydown', e => {
    if (anyModal()) { if (e.key === 'Escape') closeModals(); return; }
    if (e.target.closest && e.target.closest('input, select, textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && TOOL === 'pen') { e.preventDefault(); penUndo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (DRAFT && DRAFT.type === 'zig' && (k === 'Enter' || (k === 'Escape' && DRAFT.pts.length > 2))) { e.preventDefault(); zigFinish(); return; }
    if (DRAFT && DRAFT.type === 'zig' && k === 'Backspace') { e.preventDefault(); zigUndo(); return; }
    if (k === 'Escape') { if (Q.on) qEnd(); menuClose(); if (DRAFT || TOOL !== 'cursor') setTool('cursor'); if (PICK) clearPick(); if (MEASURE) { MEASURE = null; prim.req(); } if (SEL) { SEL = null; selUI(); prim.req(); } closeSheets(); }
    else if (SEL && /^Arrow(Up|Down|Left|Right)$/.test(k)) { e.preventDefault(); nudgeSel(k, e.shiftKey); }
    else if (k === ' ' && R.on) { e.preventDefault(); if (R.playing) pausePlay(); else play(); }
    else if (k === 'ArrowRight' && R.on) { e.preventDefault(); pausePlay(); step(); }
    else if (k === 'ArrowLeft' && R.on) { e.preventDefault(); stepBack(); }
    else if ((k === 'Delete' || k === 'Backspace') && SEL) { e.preventDefault(); removeSel(); }
    else if (k === 'd' || k === 'D') setLg();   // Details: All → Short → Off
    else if (k === 'a' || k === 'A') { e.preventDefault(); emit('alertkey'); }   // Market → Alerts, the price box ready (deskmkt.js)
    else { const map = { w: 'wick', p: 'pen', t: 'trend', z: 'zig', h: 'hline', r: 'ray', b: 'rect', v: 'vrp', y: 'vpc', f: 'fib', m: 'measure', l: 'long', s: 'short' }; if (map[k.toLowerCase()]) setTool(map[k.toLowerCase()]); }
  });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) root.classList.remove('full'); });
  // drag the top edge of the positions panel to make it taller or shorter (remembered)
  const bres = $('[data-bres]');
  const setBH = h => { if (h) root.style.setProperty('--bhu', h + 'px'); else root.style.removeProperty('--bhu'); };
  setBH(U.bh);
  if (bres) {
    bres.addEventListener('pointerdown', e => {
      if (phone() || U.bmin || e.button !== 0) return;
      e.preventDefault();
      const y0 = e.clientY, h0 = bottom.getBoundingClientRect().height;
      try { bres.setPointerCapture(e.pointerId); } catch (er) { /* gone */ }
      root.classList.add('b-drag');
      const mv = ev => { U.bh = Math.round(Math.max(110, Math.min(window.innerHeight * 0.62, h0 + (y0 - ev.clientY)))); setBH(U.bh); };
      const up = () => { bres.removeEventListener('pointermove', mv); bres.removeEventListener('pointerup', up); bres.removeEventListener('pointercancel', up); root.classList.remove('b-drag'); saveUI(); };
      bres.addEventListener('pointermove', mv); bres.addEventListener('pointerup', up); bres.addEventListener('pointercancel', up);
    });
    bres.addEventListener('dblclick', () => { U.bh = 0; setBH(0); saveUI(); });
  }
  window.addEventListener('pagehide', () => { if (R.on) saveR(); saveAcctNow(); emit('hide'); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (R.on) saveR(); saveAcctNow(); emit('hide'); } if (!document.hidden) pollLive(); });   // the live feed checks itself on return

  // ------------------------------------------------------------------ start
  window.__rd = { get BT() { return BT; }, get BTD() { return BTD; }, get BTB() { return BTB; }, get BTHIT() { return BTM.hits; }, get VPX() { return VPM.X; }, get VPP() { return VPM.prev(); }, get RSIX() { return RSI.X; }, get hoverPt() { return hoverPt; }, get hoverBar() { return hoverBar; }, btThr, btAuto, btOrder, btFlush, vpBuild, get OFX() { return OFX; }, get NUMX() { return OF.NUMX; }, get FLOW() { return FLOW; }, ofSums: () => OF.sums(), ofDelta, S, R, U, EX, exFor, resOf, mktName, get A() { return A; }, P, acct: { fresh: freshAcct, fix: acctFix, bal: acctBal, saveNow: saveAcctNow, set: a => { A = acctFix(a); R.back = []; saveAcctNow(); renderAll(); setMarkers(); prim.req(); }, changed: () => changed(), newId, HIST_MAX }, chart, cs, step, stepBack, get SEL() { return SEL; }, drawings: () => DRAW[U.sym] || [], marks: () => (markers && markers.markers ? markers.markers() : []), tmCount, enterReplay, exitReplay, setSymbol, setTF, place, showSpan, showRecent,   // for tests and the curious
    // the admin layer's handles (deskadmin.js loads after this file)
    ext: X, watchlist: () => WL.slice(), renderWatch, on: (n, f) => { (X.ev[n] = X.ev[n] || []).push(f); }, openAt, syncLines, setMarkers, openSheet, closeSheets, sideTab, openModal, closeModals,
    startPick, clearPick, hint, toast, lastSwing, COL, candleOpts, volColor, LS: LC.LineStyle, get PREC() { return PREC; }, get SMCR() { return SMCR; }, get FVGS() { return FVGS; }, get FVGBOX() { return FVGBOX; }, get TLS() { return TLS; }, TLF, get PDAY() { return PDAY; }, get SMCDRAWN() { return SMCDRAWN; }, get KPOI() { return KPOI; }, get ZIGDRAWN() { return ZIGDRAWN; }, get WICKDRAWN() { return WICKDRAWN; }, wickEnd, get POSDRAWN() { return POSDRAWN; }, get VRPDRAWN() { return VRPDRAWN; }, VRPC, posResult, get DRAFT() { return DRAFT; }, get TOOL() { return TOOL; }, drawings: () => DRAW[U.sym] || [], get TLBOX() { return TLBOX; }, FVG_LEN, marksNow: () => (markers && markers.markers ? markers.markers() : []), get BTAB() { return BTAB; },
    setBTab: t => { BTAB = t; if (U.bmin) { U.bmin = false; saveUI(); root.classList.remove('b-min'); } renderBottom(false); }, renderBottom: () => renderBottom(false),
    menuOpen: (x, y, p) => menuOpen(x, y, p != null ? { p: rt(p), what: 'chart price', t: null } : snapAt(x, y)), menuClose, qStart, qPlan, qEnd, Q, paperSubmit, readT, store, chartEl, box,
    t2x, dt2x, p2y, label, edgeLabel, pdCol, pdInk, req: () => prim.req(), tlSave, paint: { fvg: paintFVG, tl: paintTL, smc: paintSMC, pd: paintPD, hilo: paintHiLo, covers: coversOf }, legend: () => legend(), refreshMarkers: () => setMarkers(), get PICK() { return PICK; }, FEE_T,
    pause: () => { if (R.playing) pausePlay(); },
    get lastPx() { return S.lastPx; },
    util: { volOK, fxVolTip, fxVolTag, exLabel, FXFUT, FXIDX, IDX, idxTip, GOLD, FXSTK, stkTip, fp, money, pct, fq, fr, fv, esc, rt, coin, tshort, tnice, dur, num, ic, phone, hexA, nowT, fetchRange, fetchSpan, api, TF, RES, resOf, mktName, bucket, nextB, smcOpt, MIN, HOUR, DAY, WEEK, WEEK_OFF, liqOf, fvgScan, tlSnap, tlAfterOn, tlTop, t2lOf, l2xOf, emaOf, EMAS, ofMake, btMake, vpMake, rsiMake, paneLayout, poiList, poiWhy, VMA } };
  root.classList.toggle('b-min', !!U.bmin); sideUI();
  playUI(); toolUI(); headUI(); renderWatch(); renderAll(); stepLabel();
  symList(U.ex).then(() => { if (S.bars.length) applyMeta(); }).catch(() => { /* precision guessed from prices */ });
  const rs = store.get('rd-replay-v1', null);
  if (rs && rs.sym && rs.clock && rs.clock < Date.now()) {
    U.sym = rs.sym; if (rs.ex) U.ex = rs.ex; R.on = true; R.clock = rs.clock; R.step = rs.step === 'small' ? 'small' : 'bar'; R.speed = +rs.speed || 800;
    if (rs.sid && A.sess.some(x => x.id === rs.sid)) R.sid = rs.sid; else newSession();
    modeUI(); rebuildReplay();
  } else { modeUI(); loadLive(); }
  pollLive(); setInterval(pollLive, 4000);
  setInterval(() => pollWatch(false), 12000);
})();
