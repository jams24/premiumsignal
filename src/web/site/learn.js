// ReplayDesk Academy (/learn and /learn/<slug>): the old dashboard's "Learn Onchain" tab and the SMC Playbook, rebuilt as one
// lesson series. Server-rendered text; the replays, drills, widgets and quizzes come from /assets/learn.js (data-lesson,
// data-widget, data-quiz, data-drills). The "Desk notes" track is the bot's own trades and tests: admins only.
const { esc, page, navbar, footer, btn, asset, icon } = require('./html');

// replays of the bot's own trades (BARD, MUBARAK): sent only inside the admin lessons, never in the public learn.js
const ADMIN_REPLAYS = {"bard":{"aria":"BARD 5 minute candles: 24h top at 0.13231, bot short at 0.12554 stopped at 18:30, sweep at 18:15 and a sweep short at 0.13087 that survives with an 8 percent stop","candles":[[0.11299,0.12184,0.11036,0.12135],[0.12135,0.12971,0.11987,0.12514],[0.12514,0.12891,0.12232,0.12503],[0.12503,0.12837,0.1223,0.12591],[0.12591,0.13062,0.11959,0.1201],[0.1201,0.12347,0.11836,0.12221],[0.12221,0.12496,0.11721,0.12365],[0.12365,0.12721,0.12227,0.1238],[0.1238,0.12804,0.12345,0.12593],[0.12593,0.13231,0.11336,0.12232],[0.12232,0.12413,0.12011,0.1219],[0.1219,0.126,0.12096,0.12395],[0.12395,0.12694,0.12196,0.12616],[0.12616,0.12624,0.12299,0.12379],[0.12379,0.12925,0.12342,0.12908],[0.12908,0.13424,0.12828,0.13087],[0.13087,0.13281,0.13024,0.13187],[0.13187,0.13431,0.1298,0.13101],[0.13101,0.13958,0.13101,0.13955],[0.13955,0.13955,0.13555,0.13652],[0.13652,0.13771,0.13309,0.13523],[0.13523,0.13789,0.13259,0.13448],[0.13448,0.1347,0.13077,0.13281],[0.13281,0.1344,0.13172,0.1323],[0.1323,0.13504,0.13019,0.1343],[0.1343,0.13661,0.13258,0.13517],[0.13517,0.13521,0.13134,0.13297],[0.13297,0.135,0.13177,0.13324],[0.13324,0.13339,0.12547,0.12639],[0.12639,0.12823,0.12628,0.12721],[0.12721,0.12874,0.12558,0.12806]],"digits":5,"xEvery":6,"speed":520,"times":["17:00","17:05","17:10","17:15","17:20","17:25","17:30","17:35","17:40","17:45","17:50","17:55","18:00","18:05","18:10","18:15","18:20","18:25","18:30","18:35","18:40","18:45","18:50","18:55","19:00","19:05","19:10","19:15","19:20","19:25","19:30"],"ann":[{"type":"line","y":0.13231,"i0":9,"i1":30,"cls":"top","label":"24h top 0.13231","lp":"before","at":9},{"type":"mark","i":13,"y":0.12554,"label":"Bot short 0.12554","cls":"bot","pos":"below","at":13},{"type":"line","y":0.13558,"i0":13,"i1":18,"cls":"stop","label":"its 8% stop 0.13558","lp":"before","minW":560,"at":13},{"type":"mark","i":15,"y":0.13424,"label":"Sweep","cls":"sweep","anchor":"start","at":15},{"type":"box","i0":16,"i1":30,"entry":0.13087,"stop":0.14134,"tp":0.12433,"entryLabel":"Sweep short","stopLabel":"8% stop","tpLabel":"TP1 −5%","noR":true,"at":16},{"type":"line","y":0.13464,"i0":16,"i1":18,"cls":"tight","label":"tight stop","lp":"after","minW":560,"at":17},{"type":"mark","i":18,"y":0.13958,"label":"Bot short stopped (−$62)","cls":"stop","anchor":"end","at":18}],"notes":[{"at":0,"t":"BARD has already pumped from 0.0864 to 0.12 in half an hour. The pump signal is WEAK (under 40%)."},{"at":9,"t":"A wick to 0.13231 sets the 24h high. That is the top the 🎯 sweep rule watches, with buy-side liquidity above it."},{"at":13,"t":"The bot shorts at ENTER, 0.12554, below a fresh high with no sweep yet. Late longs still have fuel, and our stop sits above their target."},{"at":15,"t":"Sweep: the candle's high 0.13424 takes the 0.13231 top, and it closes back under at 0.13087."},{"at":16,"t":"The 🎯 rule would short here, around 0.13087. Stop 8% higher at 0.14134. TP1 at −5%, 0.12433."},{"at":18,"t":"Spike to 0.13958. The bot's ENTER short hits its 8% stop: −$62. A tight SMC stop just above the sweep wick (about 0.1346) is gone too. The sweep short's 8% stop survives."},{"at":28,"t":"Dump to 0.12547, just above TP1."},{"at":30,"t":"19:30 close 0.12806: the sweep short would be about +2% and still open. The toggle was off, so this trade was not taken."}]},"mubarak":{"digits":4,"aria":"Pump from 0.044 to 0.057, a winning short at the top, a dump to 0.050, three higher lows, a bullish CHoCH above 0.057, a BOS and a losing short at 0.060 before a peak at 0.0635","ann":[{"type":"line","y":0.057,"i0":12,"i1":27,"cls":"top","label":"Pump high 0.0570","lp":"before","at":12},{"type":"mark","i":12,"y":0.0566,"label":"Short #767","cls":"bot","pos":"below","at":12},{"type":"mark","i":16,"y":0.05,"label":"SL1","cls":"struct","pos":"below","at":17},{"type":"mark","i":20,"y":0.053,"label":"SL2","cls":"struct","pos":"below","at":21},{"type":"mark","i":24,"y":0.054,"label":"SL3","cls":"struct","pos":"below","at":25},{"type":"line","y":0.057,"i0":22,"i1":27,"cls":"choch","label":"CHoCH up","at":27},{"type":"line","y":0.0589,"i0":28,"i1":30,"cls":"bos","label":"BOS","at":30},{"type":"mark","i":31,"y":0.0601,"label":"Short #771","cls":"stop","anchor":"end","at":31},{"type":"mark","i":34,"y":0.0635,"label":"Peak 0.0635","cls":"struct","anchor":"end","at":34}],"notes":[{"at":7,"t":"Consolidation around 0.044. OI flat, funding neutral."},{"at":12,"t":"Pump to 0.057. OI +30%, funding +0.18%, price +63%. Exhaustion scored 7 and the bot shorted the real top: trade #767."},{"at":16,"t":"Dump to 0.050: the first lower low after the high. #767 closed +$5.39."},{"at":24,"t":"Higher lows: 0.050 → 0.053 → 0.054. Buyers are stepping in each time."},{"at":27,"t":"Close above the 0.057 high: a bullish CHoCH. The pump-and-dump picture is over; structure now points up."},{"at":31,"t":"BOS above 0.0589. Exhaustion re-detected the same pump (score 6), but OI had unwound to 15% and funding to 0.05%. The bot shorted against the BOS: #771."},{"at":34,"t":"Peak 0.0635. #771 lost −$16.68. The crowd had already left; priceChange alone carried the score. Fix: OI > 25% hard floor for exhaustion (commit ae9401e)."}],"gen":[[0.0442,0.0439,0.0441,0.0443,0.044,0.0442,0.0444,0.0446,0.0465,0.0498,0.0532,0.0556,0.0566,0.0562,0.0535,0.0512,0.0503,0.0521,0.0544,0.0536,0.0533,0.0546,0.0556,0.0548,0.0543,0.0554,0.0564,0.0576,0.0586,0.058,0.0596,0.0601,0.0613,0.0622,0.0629,0.0625],{"wick":0.004,"H":{"12":0.057,"18":0.0548,"22":0.0559,"28":0.0589,"34":0.0635},"L":{"16":0.05,"20":0.053,"24":0.054,"29":0.0577}}]}};
const adminData = id => ADMIN_REPLAYS[id] ? `<script type="application/json" data-replay="${id}">${JSON.stringify(ADMIN_REPLAYS[id]).replace(/</g, '\\u003c')}</script>` : '';
const replay = (id, cap) => `<figure class="lx-fig">${adminData(id)}<div class="sub" data-lesson="${id}"></div>${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`;
const widget = (id, cap) => `<figure class="lx-fig"><div class="wx" data-widget="${id}"></div>${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`;
const callout = (tone, title, html) => `<div class="callout ${tone}"><b>${title}</b><div>${html}</div></div>`;
const table = (head, rows, cls = '') => `<div class="tbl"><table class="${cls}"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const cards = list => `<div class="cards2">${list.map(([tag, t, b, tone]) => `<div class="card2"><span class="tag2 ${tone || ''}">${tag}</span><h3>${t}</h3>${b}</div>`).join('')}</div>`;
const R = (v, cls) => `<span class="r ${cls}">${v}</span>`;
// candlestick patterns: names and our real-chart test numbers come from the same file the browser runs
const CPat = require('./assets/cpat.js');
const CP_ROWS = Object.entries(CPat.TEST).sort((a, b) => b[1][0] - a[1][0]).map(([k, v]) => [CPat.BY[k].name, v[0].toLocaleString('en-US'), `${v[1]}% (${v[2]}%)`, `${v[3]}% (${v[4]}%)`, R((v[6] > 0 ? '+' : v[6] < 0 ? '−' : '') + Math.abs(v[6]).toFixed(2) + 'R', v[6] > 0 ? 'pos' : 'neg')]);

const TRACKS = [
  { key: 'basics', title: 'Chart basics', icon: 'chart-candlestick', blurb: 'Candles, trends and the one rule that keeps you in the game: size every trade from its stop.' },
  { key: 'candles', title: 'Candlestick patterns', icon: 'layers', blurb: 'Hammers, engulfings, stars and soldiers: what each one says, how to enter, a trainer on real charts — and how 63,000 real trades from them did against random entries.' },
  { key: 'smc', title: 'Smart money concepts', icon: 'crosshair', blurb: 'Liquidity, sweeps, order blocks, premium and discount — watched candle by candle, then drilled. Ends with what our backtests found.' },
  { key: 'flow', title: 'Volume profile & order flow', icon: 'vp-range', blurb: 'Every colour of the desk’s range profile, the daily profile with yesterday’s value carried across today, order flow, reading the trend from where volume moves, and the VAH retest entry — watched candle by candle, then practised on real charts.' },
  { key: 'nyo', title: 'Our strategy: the New York open', icon: 'clock', blurb: 'Our own BTC plan: read yesterday’s high and the morning’s volume profile, then sell the 08:00 open or buy the POC. Every rule, the timeframes, and the test with its wins and losses.' },
  { key: 'derivs', title: 'Derivatives & on-chain', icon: 'activity', blurb: 'Open interest, funding, squeezes, long/short ratios and whale wallet flows: the data behind a move.' },
  { key: 'desk', title: 'Desk notes', icon: 'shield', admin: true, blurb: 'Our bot’s own trades and test results. Visible to admins only.' },
];

/* lesson: slug, track, title, mins, tags, sum, body, keys (key points), quiz [{q, o, a, why}], practice */
const LESSONS = [
  // ---------------------------------------------------------------------------------------------------- chart basics
  { slug: 'candles', track: 'basics', title: 'Reading a candle', mins: 5, tags: ['Interactive', 'Quiz'],
    sum: 'Open, high, low, close: the four prices every candle shows, and what a long wick is telling you.',
    body: `<p>Every candle tells a small story: where price started, where it finished and how far it travelled in between.
A <b class="up">green</b> candle closed higher than it opened; a <b class="down">red</b> one closed lower.</p>
<ul><li><b>Body</b> — the thick part, from open to close. A tall body is a strong move; a tiny one is indecision.</li>
<li><b>Wicks</b> — the thin lines. They mark the highest and lowest price of the period.</li>
<li><b>Long upper wick</b> — price tried to go higher and was pushed back down. Sellers showed up.</li>
<li><b>Long lower wick</b> — price tried to go lower and was pushed back up. Buyers showed up.</li></ul>
${widget('candle', 'Drag the four prices, or try a preset. The read-out names the candle and says what it means.')}
<p>A single candle is a clue, not a signal. A hammer in the middle of nowhere means little; a hammer exactly at a level where price has
turned before means much more. The rest of this course is about finding those levels.</p>`,
    keys: ['Body = open to close; wicks = the high and the low.', 'Long wicks show rejection: one side pushed, the other pushed back harder.', 'Read candles at levels, not in isolation.'],
    quiz: [
      { q: 'A candle opens at 100, trades down to 94, and closes at 99.5. What is it called?', o: ['Shooting star', 'Hammer', 'Marubozu'], a: 1, why: 'A small body near the top and a long lower wick: sellers pushed down, buyers pushed it all the way back.' },
      { q: 'What does a candle with almost no wicks and a tall green body show?', o: ['Indecision', 'Buyers in full control for the whole period', 'A coming reversal'], a: 1, why: 'No wicks means no pushback: price went one way from open to close.' },
    ],
    practice: 'Open the desk on any coin, switch to 1H, and find three hammers. How many happened at a level price had turned at before?' },

  { slug: 'market-structure', track: 'basics', title: 'Market structure', mins: 6, tags: ['Replay', 'Quiz'],
    sum: 'Higher highs and higher lows, lower highs and lower lows: how to tell who is in control.',
    body: `<p>Price moves in waves. Each wave leaves a <b>swing high</b> and a <b>swing low</b>. Join them and the trend appears:</p>
<ul><li><b>Uptrend</b> — higher highs (HH) and higher lows (HL). Every push goes further, every dip stops above the last one.</li>
<li><b>Downtrend</b> — lower highs (LH) and lower lows (LL). Every drop goes further, every bounce fails below the last high.</li>
<li><b>Range</b> — neither: highs and lows at roughly the same prices.</li></ul>
<p>Think of stairs: an uptrend climbs them, a downtrend walks down. As long as the staircase holds, the trend is intact.
Press <b>Replay</b> and watch the structure flip from up to down.</p>
${replay('structure')}
${callout('info', 'Why it matters', '<p>Structure decides which side you look for. In an uptrend you look for longs on dips; in a downtrend, shorts on bounces. Trading against structure is swimming upstream.</p>')}`,
    keys: ['Uptrend = HH + HL; downtrend = LH + LL.', 'A trend holds until it fails to make its next swing.', 'Structure picks the side; everything else picks the price.'],
    quiz: [
      { q: 'Price makes a new high, dips, and the dip stops above the previous dip. What is that dip?', o: ['A lower low', 'A higher low', 'A lower high'], a: 1, why: 'A dip that holds above the previous dip is a higher low — the uptrend is intact.' },
      { q: 'In a clear downtrend, where do you look for trades?', o: ['Longs on every dip', 'Shorts when price bounces into a lower high', 'Anywhere, structure doesn’t matter'], a: 1, why: 'Trade with structure: in a downtrend, sell the bounces.' },
    ],
    practice: 'Start a replay on BTC 4H a few months back. Before pressing play, label the last three swings HH/HL or LH/LL.' },

  { slug: 'bos-choch', track: 'basics', title: 'BOS and CHoCH', mins: 6, tags: ['Replay', 'Quiz'],
    sum: 'A break with the trend continues it; the first break against it is the warning. And only a body close counts.',
    body: `<p><b>BOS — break of structure:</b> price closes past the last swing <i>in the trend’s direction</i>. In an uptrend that is a close above the last high.
It says “the trend continues”.</p>
<p><b>CHoCH — change of character:</b> the first close past a swing <i>against</i> the trend. In an uptrend, a close below the last higher low.
It is the first warning that control is changing hands.</p>
${table(['', 'BOS', 'CHoCH'], [['Direction', 'With the trend', 'Against the trend'], ['Message', 'Trend continues', 'Trend may be turning'], ['What to do', 'Look for an entry on the next pullback', 'Stop looking for the old side; wait for the new structure']])}
<h2>Only a body close breaks a level</h2>
<p>A wick that pokes through a low and comes back is <b>not</b> a break. Like dipping a toe in a puddle and pulling it back.
A real break is the body closing on the other side — jumping over the puddle. Replay it:</p>
${replay('ind1')}
${callout('warn', 'Not every CHoCH is a reversal', '<p>Sometimes it is just a deeper pullback. Treat it as “stop buying”, not “sell everything”, and wait for the new structure to confirm.</p>')}`,
    keys: ['BOS = close past a swing with the trend; CHoCH = first close past a swing against it.', 'A wick through a level is not a break. Wait for the body close.', 'After a CHoCH, stop trading the old direction.'],
    quiz: [
      { q: 'Uptrend. A candle wicks below the last higher low but closes back above it. What happened?', o: ['A CHoCH: the trend turned', 'Nothing broke: only the wick went through', 'A BOS down'], a: 1, why: 'Only a body close breaks a level. The wick dipped a toe in and pulled back.' },
      { q: 'Downtrend. Price closes below the last lower low. That is…', o: ['A BOS — the downtrend continues', 'A CHoCH — the trend turned up', 'A fake break'], a: 0, why: 'A close past a swing in the trend’s direction is a break of structure.' },
    ],
    practice: 'On the desk, turn on the SMC overlay. Every BOS and CHoCH it draws is a body close past a swing — check a few by hand.' },

  { slug: 'position-size', track: 'basics', title: 'Position size and R', mins: 5, tags: ['Interactive', 'Quiz'],
    sum: 'Pick the stop first, then the size. Risk the same amount every trade, measured in R.',
    body: `<p>The most important number in a trade is not the entry or the target — it is <b>how much you lose if you are wrong</b>.
Good traders fix that amount first (say 1% of the account) and work the position size backwards from the stop:</p>
<p class="formula">size = money at risk ÷ stop distance</p>
<p>That loss is called <b>1R</b>. A trade that makes twice what it risked is +2R; a stopped trade is −1R. Measuring in R lets you compare
trades of any size and any coin.</p>
${widget('risk', 'Change the stop: the position size changes, the risk does not. Leverage only changes the margin.')}
${callout('warn', 'Leverage is not risk — but liquidation is', '<p>Higher leverage needs less margin for the same position, but brings liquidation closer. If liquidation sits before your stop, you are not trading the stop you planned. Lower the leverage until it doesn’t.</p>')}`,
    keys: ['Choose the stop, then size the trade so the stop costs a fixed amount.', 'Results in R make trades comparable.', 'Liquidation must sit beyond the stop.'],
    quiz: [
      { q: 'You risk $50 with a 2% stop. How big is the position?', o: ['$100', '$2,500', '$1,000'], a: 1, why: '$50 ÷ 2% = $2,500. If price moves 2% against you, you lose $50.' },
      { q: 'You raise the leverage from 5× to 20× and keep the same size and stop. What changes?', o: ['The money at risk', 'Only the margin, and liquidation moves closer', 'Nothing'], a: 1, why: 'Same size and stop = same risk. Leverage only shrinks the margin — and moves liquidation nearer.' },
    ],
    practice: 'On the desk ticket, enter your stop first. The ticket shows the loss in dollars and as a % of your balance before you place it.' },

  // ---------------------------------------------------------------------------------------------------- candlestick patterns
  { slug: 'candle-patterns', track: 'candles', title: 'How candle patterns work', mins: 5, tags: ['Interactive', 'Quiz'],
    sum: 'A pattern is one to three candles that show who won a fight. Where it appears matters as much as its shape.',
    body: `<p>A candlestick pattern is a short story told in one to three candles: one side was winning, then the other side hit back.
Traders gave the common stories names — hammer, engulfing, morning star — so they can spot them fast.</p>
<p>Three things decide whether a pattern means anything:</p>
<ul><li><b>The move before it.</b> A reversal pattern needs something to reverse. A hammer is only a hammer after a drop; the same candle after a rise is a hanging man.</li>
<li><b>Where it forms.</b> At a level where price turned before — a swing low, a zone, the edge of a range — it says “this level held again”. In the middle of nowhere it says little.</li>
<li><b>What comes next.</b> The candle after the pattern either keeps going its way or cancels it.</li></ul>
${widget('cpctx', 'Pick a shape and the move before it. The same candle gets a different name, or none, depending on what came first.')}
<h2>Bullish, bearish, or no side</h2>
<p><b class="up">Bullish</b> patterns come after a drop and hint at a turn up. <b class="down">Bearish</b> ones come after a rise and hint at a turn down.
A few — the doji, the spinning top, the inside bar — have no side: they only say the market paused.</p>
${callout('warn', 'Before you learn 25 patterns', '<p>We coded every pattern in this track and traded 63,000 of them on 40 real coins. None beat a random entry by enough to pay the fees. Learn them as a way to read who is winning, and test any rule on replay before you put money on it. <a href="/learn/patterns-tested">The last lesson</a> has the numbers.</p>')}`,
    keys: ['A pattern is a short story of who won: one side pushed, the other pushed back harder.', 'The move before decides the name: the same shape is a hammer after a drop and a hanging man after a rise.', 'A pattern at a level means more than one in the middle of nowhere.'],
    quiz: [
      { q: 'A small-bodied candle with a long lower wick appears after a strong rise. What is it called?', o: ['A hammer — bullish', 'A hanging man — a bearish warning', 'A doji'], a: 1, why: 'Same shape as a hammer, but after a rise it is a hanging man: sellers managed a deep dip near the top.' },
      { q: 'Which of these has no side of its own?', o: ['Bullish engulfing', 'Inside bar', 'Shooting star'], a: 1, why: 'An inside bar is a pause inside the candle before it. Traders wait for it to break up or down.' },
      { q: 'Where does a bullish pattern mean the most?', o: ['In the middle of a range', 'After a drop, at a level where price turned up before', 'After a long rise'], a: 1, why: 'A bullish pattern says buyers came back. At a level that held before, it says the level held again.' },
    ],
    practice: 'On the desk, open any coin on 1H and find five hammers. For each one: was there a drop before it, and was it at a level?' },

  { slug: 'single-candle-patterns', track: 'candles', title: 'Hammers, stars and dojis', mins: 6, tags: ['Interactive', 'Quiz'],
    sum: 'The one-candle patterns and the inside bar: what each one says, how to spot it and how it is traded.',
    body: `<p>Single-candle patterns are all about the wicks. A long wick is a push that failed: price went there and was thrown back.</p>
${table(['Pattern', 'Comes after', 'Shape', 'Says'], [
  ['Hammer', 'a drop', 'small body on top, long lower wick', R('bullish', 'pos')],
  ['Inverted hammer', 'a drop', 'small body at the bottom, long upper wick', R('bullish', 'pos')],
  ['Dragonfly doji', 'a drop', 'open = close at the top, long lower wick', R('bullish', 'pos')],
  ['Hanging man', 'a rise', 'the hammer’s shape', R('bearish', 'neg')],
  ['Shooting star', 'a rise', 'small body at the bottom, long upper wick', R('bearish', 'neg')],
  ['Gravestone doji', 'a rise', 'open = close at the bottom, long upper wick', R('bearish', 'neg')],
  ['Marubozu', 'anywhere', 'tall body, almost no wicks', 'its colour is in control'],
  ['Doji, spinning top, inside bar', 'anywhere', 'tiny body, or a candle inside the last one', R('no side', 'mix')]])}
${widget('cpsingle', 'Pick a pattern. The chart is a textbook example with invented candles; the panel gives the rule, the standard trade and what that trade did on real charts.')}
${callout('info', 'Watch the stop size', '<p>A hanging man’s stop goes just above its high, often only a few tenths of a percent away. On real charts its typical stop was 0.24%, so fees alone cost about 0.4R a trade. A tight stop looks cheap and is not.</p>')}`,
    keys: ['A long wick is a push that failed.', 'Hammer, inverted hammer, dragonfly: after a drop. Hanging man, shooting star, gravestone: after a rise.', 'Dojis, spinning tops and inside bars have no side: wait for the break.'],
    quiz: [
      { q: 'After a rise, a candle shoots up and then closes near its low, leaving a long upper wick. What is it?', o: ['Shooting star', 'Hammer', 'Marubozu'], a: 0, why: 'Buyers pushed far up and sellers slammed it back. After a rise that is a shooting star.' },
      { q: 'A doji forms after a drop. What do you do?', o: ['Go long: a doji is bullish', 'Wait: a doji has no side, the next candles decide', 'Go short'], a: 1, why: 'A doji is indecision. A close above its high or below its low tells you which side won.' },
      { q: 'Why did hanging-man trades lose about 0.6R each on real charts?', o: ['The pattern always fails', 'Its stop is tiny, so fees take a big part of every R', 'It was only tested on BTC'], a: 1, why: 'The stop sits just above a candle with almost no upper wick. 0.1% of fees on a 0.24% stop is 0.4R before anything else happens.' },
    ],
    practice: 'On a 15m chart, find three shooting stars after a rise. Mark where the stop would go and how far away it is in %.' },

  { slug: 'bullish-patterns', track: 'candles', title: 'Bullish reversal patterns', mins: 7, tags: ['Replay', 'Interactive', 'Quiz'],
    sum: 'Engulfing, piercing line, harami, tweezer bottom, morning star, three white soldiers: buyers taking over after a drop.',
    body: `<p>The two- and three-candle bullish patterns all tell one story: sellers were in charge, then buyers took over.
The more of the sellers’ candle the buyers take back, the stronger the message.</p>
<ul><li><b>Bullish engulfing</b> — the green body swallows the whole red body. Buyers took back everything and more.</li>
<li><b>Piercing line</b> — the green candle closes past the middle of the red one. More than half taken back.</li>
<li><b>Bullish harami</b> — a small green body sits inside the big red one. The selling stopped; nothing more yet.</li>
<li><b>Tweezer bottom</b> — a red and a green candle with the same low. The level held twice.</li>
<li><b>Morning star</b> — big red, a small pause candle, then big green. The turn, spread over three candles.</li>
<li><b>Three white soldiers</b> — three strong green candles in a row: buyers in control.</li>
<li><b>Three inside up</b> — a bullish harami, then a green candle that closes above the big red candle’s open.</li></ul>
<p>Press <b>Replay</b> to watch a bullish engulfing form and the standard trade play out.</p>
${replay('cp-bullengulf')}
${widget('cpbull', 'Every bullish pattern with its rule, its trade and its real-chart result.')}`,
    keys: ['Bullish patterns need a drop before them.', 'The more of the red candle the green one takes back, the stronger the message: harami, then piercing line, then engulfing.', 'The standard trade: long at the next open, stop just under the pattern’s low.'],
    quiz: [
      { q: 'After a drop, a small green body forms inside a big red body. Which pattern is it?', o: ['Bullish engulfing', 'Bullish harami', 'Piercing line'], a: 1, why: 'Inside = harami. An engulfing body is bigger than the red one, not inside it.' },
      { q: 'Where does the stop go on a bullish engulfing long?', o: ['Just under the lowest low of the two candles', 'Under the green candle’s open', '1% under the entry'], a: 0, why: 'The pattern is wrong if price goes below its low, so the stop goes just under it.' },
      { q: 'A green candle closes above the middle of a big red one, but not above its open. What is it?', o: ['Piercing line', 'Bullish engulfing', 'Morning star'], a: 0, why: 'Past the middle but not the whole body: a piercing line.' },
    ],
    practice: 'Start a replay on any coin on 1H. Each time a bullish engulfing appears after a drop, note whether the next five candles went your way.' },

  { slug: 'bearish-patterns', track: 'candles', title: 'Bearish reversal patterns', mins: 7, tags: ['Replay', 'Interactive', 'Quiz'],
    sum: 'Engulfing, dark cloud cover, harami, tweezer top, evening star, three black crows: sellers taking over after a rise.',
    body: `<p>The bearish patterns are the bullish ones turned upside down: buyers were in charge, then sellers took over.</p>
<ul><li><b>Bearish engulfing</b> — the red body swallows the whole green body.</li>
<li><b>Dark cloud cover</b> — the red candle closes below the middle of the green one.</li>
<li><b>Bearish harami</b> — a small red body inside the big green one. The buying stopped.</li>
<li><b>Tweezer top</b> — a green and a red candle with the same high. The level held twice.</li>
<li><b>Evening star</b> — big green, a small pause candle, then big red.</li>
<li><b>Three black crows</b> — three strong red candles in a row: sellers in control.</li>
<li><b>Three inside down</b> — a bearish harami, then a red candle that closes below the big green candle’s open.</li></ul>
${replay('cp-evening')}
${callout('info', 'Crypto has no gaps', '<p>Stock-market books say a star’s middle candle must gap away, and that a dark cloud opens above the previous high. Crypto trades all day, every day, so each candle opens where the last one closed. Here, as on most crypto charts, the patterns are read without gaps.</p>')}
${widget('cpbear', 'Every bearish pattern with its rule, its trade and its real-chart result.')}`,
    keys: ['Bearish patterns need a rise before them.', 'Evening star: big green, small, then big red closing deep into the green.', 'The standard trade: short at the next open, stop just above the pattern’s high.'],
    quiz: [
      { q: 'After a rise: a big green candle, a tiny candle, then a red candle closing below the middle of the green one. Which pattern?', o: ['Evening star', 'Three black crows', 'Bearish harami'], a: 0, why: 'Big green, a pause, then big red: the evening star.' },
      { q: 'After a rise, a green candle and then a red one have exactly the same high. What is it?', o: ['Tweezer top', 'Dark cloud cover', 'Inside bar'], a: 0, why: 'Two candles, same high, green then red: buyers failed at that price twice.' },
      { q: 'Why are stars and dark clouds read without gaps on crypto charts?', o: ['Crypto trades non-stop, so each candle opens where the last one closed', 'Exchanges forbid gaps', 'They are different patterns on crypto'], a: 0, why: 'Gaps come from markets that close overnight. A 24/7 market rarely has them.' },
    ],
    practice: 'On the desk, find three evening stars on 4H charts. How many formed at a level where price had turned down before?' },

  { slug: 'pattern-entries', track: 'candles', title: 'Entry, stop and target', mins: 6, tags: ['Interactive', 'Quiz'],
    sum: 'Three ways into the same pattern — at the next open, on the break, on a pullback — and where the stop and the target go.',
    body: `<p>Spotting the pattern is half the job. The other half is the trade: where you get in, where you are wrong and where you take profit.</p>
<h2>Three entries</h2>
${table(['Entry', 'How', 'Good', 'Bad'], [
  ['Next open', 'Market order as soon as the pattern closes', 'Always fills', 'No proof the pattern worked'],
  ['Break of the pattern', 'Stop order just past its high (long) or low (short)', 'Price has to move your way first', 'Worse price, bigger stop, smaller position'],
  ['Pullback', 'Limit order at the middle of the pattern', 'Best price, smallest stop', 'Strong moves never come back: you miss them']])}
<h2>The stop</h2>
<p>The pattern is wrong if price goes past its far end, so the stop goes just past it: under the lowest low for a long, above the highest high for a short.
Never move it closer to make the trade “fit”. Size the position from the stop instead (see <a href="/learn/position-size">Position size and R</a>).</p>
<h2>The target</h2>
<p>Measure it in R, the distance from entry to stop. 1R is hit more often; 2R pays twice as much when it is. The next level in the way — a swing high, a zone — is a natural target. If it is closer than 1R, the trade isn’t worth taking.</p>
${widget('cpentry', 'Pick a pattern, an entry and a target. The chart shows the orders; the panel shows the position for your risk and what fees cost in R.')}
${callout('warn', 'Fees are measured against the stop', '<p>Opening and closing a futures position costs about 0.1% of its size in taker fees. With a 1% stop that is 0.1R a trade; with a 0.25% stop it is 0.4R. The tighter the stop, the more of every win the fees take.</p>')}`,
    keys: ['Next open always fills; a break entry waits for proof; a pullback gets the best price but misses strong moves.', 'The stop goes just past the pattern’s far end. Size the position from it.', 'Fees in R = 0.1% ÷ the stop in %. Tight stops pay more fees per R.'],
    quiz: [
      { q: 'You trade a bullish engulfing with a buy-stop above its high. Price never breaks the high. What happens?', o: ['You are filled at the close anyway', 'No trade: the order never fills', 'Your stop is hit'], a: 1, why: 'A stop order only fills when price reaches it. No break, no trade — that is the point of waiting for one.' },
      { q: 'Your stop is 0.5% away and fees are 0.1% in and out. What do fees cost a trade, in R?', o: ['0.05R', '0.2R', '0.5R'], a: 1, why: '0.1% ÷ 0.5% = 0.2R. A 2R winner nets 1.8R and a loser costs 1.2R.' },
      { q: 'The next resistance is only 0.6R above your long entry. What do you do?', o: ['Take it with a 2R target', 'Skip it: there is less than 1R of room', 'Move the stop closer'], a: 1, why: 'The level in the way will likely stop price before your target. Moving the stop closer just makes it easier to hit.' },
    ],
    practice: 'On the desk, place a practice trade on a pattern: stop just past it, target 2R. Note the position size the ticket gives for your risk.' },

  { slug: 'pattern-trainer', track: 'candles', title: 'Pattern trainer', mins: 10, tags: ['Simulator'],
    sum: 'Real Binance charts stop on a pattern. Name it, trade it or skip it, and watch what really happened, scored against random entries.',
    body: `<p>Every round loads a real chart of a random coin and stops on the candle that completed a pattern. Two steps:</p>
<ol class="steps"><li><b>Name it.</b> Pick the pattern in the box.</li>
<li><b>Trade it, or don’t.</b> Choose long or short, the entry and the target; the stop goes just past the pattern. Or skip it — skipping a bad spot is a skill too.</li></ol>
<p>Then the chart plays on, candle by candle, until the target, the stop or 30 candles. Your result is in R after fees, next to the same trade placed at random candles of the same chart.
If you beat random over many trades, your reading adds something. If you don’t, the pattern alone isn’t doing the work.</p>
${widget('cptrain', '')}
<p class="muted">Candles load straight from Binance into your browser. Play 10 rounds and this lesson completes. Your score stays in this browser.</p>`,
    keys: ['Name it, then decide: long, short or skip.', 'Judge yourself against random entries with the same stop and target, not against zero.', 'Under about 100 trades, any gap from random is mostly luck.'],
    quiz: [], practice: 'Pick one pattern in the trainer and play 20 rounds of only that one. Did reading the context — the move before, the level — beat random?' },

  { slug: 'patterns-tested', track: 'candles', title: 'Do candle patterns work?', mins: 6, tags: ['Evidence', 'Interactive'],
    sum: 'We coded 22 directional patterns and traded 63,000 of them on 40 coins. How they did against random entries — and a tool to check any coin yourself.',
    body: `<p>Every lesson in this track shows a textbook picture where the pattern works. The fair question is whether, on real charts, trading a pattern beats entering at a random moment with the same stop and target.</p>
<h2>How we tested</h2>
<ul><li><b>Data:</b> 40 Binance perpetual futures in two separate sets of 20 (BTC, ETH, SOL… and LTC, DOT, AAVE…). 15m candles for 60 days, 1H for 180 days, 4H for two years, up to 18 Nov 2026.</li>
<li><b>Trade:</b> the standard one. Entry at the next open, stop just past the pattern, target 1R or 2R, at most 48 candles.</li>
<li><b>Random:</b> the same side, stop size and target, from 20 random candles of the same chart for every pattern trade.</li>
<li><b>Pass rule, written before the run:</b> a pattern beats random only if its 2R win rate is higher than random’s by more than luck allows, in the full test <i>and</i> in both halves of the data.</li></ul>
${table(['Pattern', 'Trades', '1R first (random)', '2R first (random)', 'After fees, 2R'], CP_ROWS)}
<h2>What it says</h2>
<ul><li><b>No pattern passed.</b> Bearish engulfing passed on the first 20 coins (37.4% against 34.4%) and then failed on the 20 unseen ones (34.7% against 34.5%).</li>
<li><b>A small tilt at 1R, found afterwards.</b> Tweezer bottom, piercing line and bearish harami reached 1R first 3–4 points more often than random on both sets of coins. We noticed it after the run, so it is a lead, not a rule — and it is smaller than the fees: they still lost 0.07–0.18R a trade.</li>
<li><b>Fees decide a lot.</b> With a 1% stop, fees cost 0.1R a trade. The hanging man and the inverted hammer, with stops around 0.2%, lost over 0.6R a trade, mostly to fees.</li></ul>
${callout('info', 'So why learn them?', '<p>Because they describe who is winning, candle by candle, and they turn up inside every other method — a sweep that closes back as a hammer, an engulfing at a zone. What the test says is that the shape alone is not an edge. Context might be, and that is what the trainer lets you test.</p>')}
<h2>Check any coin yourself</h2>
${widget('cpcheck', 'The same test on one coin and timeframe, run in your browser against random entries, with a 1R target.')}
<p class="muted">R is the amount risked. Results include 0.05% taker fees in and out; no slippage or funding.</p>`,
    keys: ['No candle pattern beat random entries after fees across 63,000 real trades.', 'A few tilt slightly at 1R — by less than the fees.', 'Tight stops make fees the biggest cost. Compare with random, not with zero.'],
    quiz: [], practice: 'Run the check on the coin you trade most, on two timeframes. Does any pattern look better than random on both?' },

  // ---------------------------------------------------------------------------------------------------- smart money
  { slug: 'liquidity-sweeps', track: 'smc', title: 'Liquidity and the sweep', mins: 6, tags: ['Replay', 'Quiz'],
    sum: 'Stops pile up above obvious highs and below obvious lows. Price often spikes through them, then turns.',
    body: `<p>Above every obvious high sit the stop-losses of shorts and the buy orders of breakout traders. Below every obvious low sit longs’ stops.
SMC calls these pools <b>liquidity</b>. Large players need them to fill size, so price often spikes through a pool and reverses.
That spike-and-fail is a <b>sweep</b> (a stop hunt, or swing failure).</p>
${replay('liquidity')}
<h2>Sweep and reclaim</h2>
<p>The long version is the mirror image: price flushes below support, triggers the early longs’ stops, and snaps straight back above.
The V-shaped recovery and the higher low after it are the entry; the stop goes under the sweep low.</p>
<ol class="steps"><li>Wait for the sweep: a quick wick through the level.</li><li>Watch for the close back on the other side.</li><li>Enter on the base that forms after the reclaim.</li>
<li>Stop just past the sweep extreme — tight and structural.</li><li>Never chase the first vertical candle.</li></ol>`,
    keys: ['Equal highs and lows are liquidity pools: stops and breakout orders.', 'A sweep = wick through the pool + close back inside.', 'The stop goes past the sweep extreme.'],
    quiz: [
      { q: 'Where does buy-side liquidity sit?', o: ['Below obvious lows', 'Above obvious highs', 'At the 50% level'], a: 1, why: 'Shorts’ stops and breakout buy orders sit above highs — that is buy-side liquidity.' },
      { q: 'Price wicks above equal highs and the candle closes back below them. This is…', o: ['A breakout', 'A sweep', 'A BOS'], a: 1, why: 'Through the level and back inside on the close: the liquidity was taken and price failed.' },
    ],
    practice: 'Replay any meme coin around its daily high. Mark the equal highs before you play, then count how many get swept vs broken.' },

  { slug: 'sweep-or-breakout', track: 'smc', title: 'Sweep or breakout?', mins: 4, tags: ['Replay', 'Quiz'],
    sum: 'The same spike can start a real breakout. The close decides — shorting before it is guessing.',
    body: `<p>A sweep closes back below the level within a candle or two. A breakout closes above it and stays there — and the old highs often turn into support on the retest.</p>
${replay('breakout')}
${callout('info', 'Rule of thumb', '<p>A sweep is a wick through the level and a close back inside within 1–2 candles. Anything else: stand aside.</p>')}`,
    keys: ['Close back inside = sweep. Close and hold outside = breakout.', 'A retest that holds confirms the breakout.', 'No close, no trade.'],
    quiz: [
      { q: 'Price closes above equal highs, then the next candle also closes above. Short it?', o: ['Yes, it is a sweep', 'No — that is a breakout until a close back below', 'Yes, with a tight stop'], a: 1, why: 'Without a close back below there is no sweep. Shorting a holding breakout makes you the liquidity.' },
    ],
    practice: 'In a replay, step candle by candle when price reaches a high. Decide “sweep” or “breakout” only after the close.' },

  { slug: 'order-blocks-fvg', track: 'smc', title: 'Order blocks and fair value gaps', mins: 7, tags: ['Replay', 'Quiz'],
    sum: 'The last candle before a big move, and the gaps a fast move leaves behind. Price often comes back to both.',
    body: `<p><b>Order block (OB):</b> the last opposite-colour candle before a strong move. A bullish OB is the last red candle before a strong rally;
a bearish OB (a supply zone) is the last green candle before a strong drop. The idea: big players could not fill everything at once and
defend that price when it returns.</p>
<ol class="steps"><li>Find a strong move: three or more candles the same way.</li><li>Take the last opposite candle before it.</li><li>Mark its body: that is the zone.</li><li>When price returns there, look for an entry in the move’s direction.</li></ol>
<p><b>Fair value gap (FVG):</b> three candles where the first candle’s high and the third candle’s low don’t overlap. Price moved so fast
nobody traded in between. Price often comes back to fill the gap before carrying on.</p>
${replay('supply')}
${callout('info', 'With the trend', '<p>Zones and gaps in the direction of the higher-timeframe trend hold more often. Against the trend they tend to get filled and broken.</p>')}`,
    keys: ['OB = last opposite candle before a strong move.', 'FVG = gap between candle 1’s wick and candle 3’s wick.', 'Use zones in the trend’s direction.'],
    quiz: [
      { q: 'Which candle is a bearish order block?', o: ['The last green candle before a strong drop', 'The first red candle of the drop', 'The lowest candle of the drop'], a: 0, why: 'The last up candle before the drop is where sellers started — the supply zone.' },
      { q: 'An FVG in a fast move up is…', o: ['A gap between candle 1’s high and candle 3’s low', 'Any big green candle', 'The space between two swing highs'], a: 0, why: 'The gap left between the first and third candles’ wicks is the fair value gap.' },
    ],
    practice: 'Turn on the SMC overlay on the desk: it marks supply and demand zones. Replay forward and note which ones held.' },

  { slug: 'premium-discount', track: 'smc', title: 'Premium and discount', mins: 5, tags: ['Interactive', 'Replay', 'Quiz'],
    sum: 'Split the last leg at 50%. Sell in the top half, buy in the bottom half — don’t chase.',
    body: `<p>Take the last swing from low to high and split it at 50% (the equilibrium). Above the middle is <b>premium</b>, where shorts are taken.
Below is <b>discount</b>, where SMC traders look for longs. ICT’s favourite short entry is the 62–79% retracement, the “optimal trade entry” (OTE).</p>
${widget('zones', 'Move the price inside the leg and read where it sits.')}
${replay('premium')}`,
    keys: ['50% of the leg splits premium from discount.', 'Shorts in premium, longs in discount.', 'The 62–79% zone is the classic OTE.'],
    quiz: [
      { q: 'A leg runs from 90 to 120. Price is at 113. Where is it?', o: ['Discount', 'Premium', 'Exactly at equilibrium'], a: 1, why: '113 is above the 105 midpoint, so it is in premium — 77% of the range.' },
    ],
    practice: 'Use the 📐 fib tool on the desk from a swing low to a swing high. The 0.5 line is the equilibrium.' },

  { slug: 'points-of-interest', track: 'smc', title: 'Points of interest (POI)', mins: 7, tags: ['Replay', 'Evidence', 'Quiz'],
    sum: 'The zone you mark before price gets there, and the five boxes traders use to grade it. Then what 71,000 real touches say about the grade.',
    body: `<p>A <b>point of interest (POI)</b> is a price area you mark <i>before</i> price gets there, where you plan to look for a trade.
It is the reason SMC traders wait instead of buying in the middle of a move. On YouTube it is nearly always an order block, sometimes the fair value gap next to it.</p>
${cards([['POI', 'Order block', '<p>The last candle against the move that broke structure (<a href="/learn/order-blocks-fvg">lesson</a>). The usual POI.</p>', 'go'],
  ['POI', 'Fair value gap', '<p>The gap that move left. Often inside or right next to the order block, so many traders mark both as one area.</p>', 'go'],
  ['Not a POI', 'Liquidity', '<p>Equal highs / lows, yesterday’s high / low, old swing points. Stops rest there, so price is drawn to them: they are targets, or the bait taken before the POI.</p>'],
  ['Not a POI', 'The middle of a range', '<p>No zone, no liquidity, no reason. The stop has nowhere logical to go.</p>', 'no']])}
<h2>Grading a POI: the five boxes</h2>
<p>Every chart has many order blocks. Traders pick the one worth waiting for with a checklist like this one. The desk grades each order block the same way (Indicators → POI).</p>
${table(['Box', 'The zone ticks it when…', 'Why traders like it'], [
  ['1 · Trend', 'The next slower chart’s last BOS / CHoCH points the zone’s way', 'Trade with the bigger move'],
  ['2 · Discount / premium', 'A buy zone sits in the bottom half of the slower chart’s range; a sell zone in the top half', 'Buy cheap, sell expensive (<a href="/learn/premium-discount">lesson</a>)'],
  ['3 · FVG', 'The move away from it left a fair value gap', 'The move was strong: real buying or selling'],
  ['4 · Took liquidity', 'It swept the low (high) before it', 'Big players filled their orders on others’ stops'],
  ['5 · Inducement', 'A small swing formed between it and price after the break', 'Bait: early traders’ stops get taken on the way in (<a href="/learn/inducement">lesson</a>)']])}
${replay('poi', 'A buy POI that ticks all five boxes, and price coming back to it')}
<h2>Does a better POI hold more often?</h2>
<p>We wrote the rules down first, then ran them on every order block the desk’s SMC engine found: 10 big coins, 15m and 1H charts, Dec 2024 – Nov 2026,
<b>71,263 first touches</b>. A buy limit (sell limit) waits at the near edge of the box, the stop goes 0.1% past the far edge, the target is 1R. Each trade was
compared with 20 random entries on the same coin, same month, same side and same stop size. The 7 coins in the second column were only added after the rules were written.</p>
${table(['Boxes ticked', 'BTC, ETH, SOL', '7 other coins (unseen)'], [
  ['0–2', '49.9% held · ' + R('−0.14R', 'neg'), '50.7% held · ' + R('−0.10R', 'neg')],
  ['3', '52.1% held · ' + R('−0.09R', 'neg'), '52.3% held · ' + R('−0.06R', 'neg')],
  ['<b>4–5</b>', '<b>52.9%</b> held · ' + R('−0.07R', 'neg'), '<b>52.9%</b> held · ' + R('−0.04R', 'neg')],
  ['Random entry', 'about 50% held', 'about 50% held']])}
<p class="muted">“Held” = reached 1R before the stop. R after fees (0.02% limit in and out, 0.05% for a stop). Stops were 0.5–0.8% of price, so fees alone cost about 0.1R a trade.</p>
${callout('muted', 'What our test says', `<p><b>The grade is real but small.</b> A 4–5 box zone held about 3 points more often than a random entry and 2–3 points more than a 0–2 box zone, in both coin groups and both years. That is the first SMC idea in this course that beat random on unseen coins.</p>
<p><b>It still does not pay on its own.</b> 53% at 1R is only a few cents per dollar risked before fees, and fees take more than that. 2R targets lost too.</p>
${table(['Box', 'Held more often with it (BTC/ETH/SOL · other 7)'], [['Inducement', R('+5.2 · +3.3 pts', 'pos')], ['FVG', R('+1.6 · +2.0 pts', 'pos')], ['Discount / premium', '+0.5 · +0.7 pts'], ['Trend', '+0.3 · +0.4 pts'], ['Took liquidity', R('−0.6 · −1.7 pts', 'neg')]])}
<p>Inducement and the FVG did the work. The zone that swept the low before it — the one in most textbook pictures — held a little <i>less</i> often in both groups.</p>`)}
<h2>How to use it</h2>
<ol class="steps"><li>Mark the next POI below and above price, and its grade, before price gets there.</li><li>Skip 0–2 box zones; spend your attention on 4–5.</li>
<li>When price arrives, either wait at the box with a limit (<a href="/learn/zone-retest">zone retest</a>) or wait for the sweep and a fast-chart CHoCH (<a href="/learn/full-setup">full setup</a>).</li>
<li>Stop past the far edge of the box. Size from the stop (<a href="/learn/position-size">lesson</a>). Target the liquidity on the other side.</li></ol>`,
    keys: ['A POI is the zone you mark before price gets there — usually an order block.', 'Grade it: trend, discount / premium, FVG, took liquidity, inducement.', 'Tested: 4–5 boxes held a bit more often than random, but still lost after fees.'],
    quiz: [
      { q: 'Which of these is a POI rather than a target?', o: ['An untouched order block below price in an uptrend', 'Equal highs above price', 'Yesterday’s high'], a: 0, why: 'Equal highs and yesterday’s high are liquidity: where stops rest and price is drawn to. The order block is where you plan to enter.' },
      { q: 'Price pulls back toward a buy POI and first takes a small low just above it. That small low was…', o: ['Inducement', 'A BOS', 'The order block'], a: 0, why: 'A small swing between the zone and price is the bait: its stops get taken on the way into the POI.' },
      { q: 'In our test, 4–5 box POIs…', o: ['Held a bit more often than random but still lost after fees', 'Held 80% of the time', 'Did no better than random'], a: 0, why: 'About 53% reached 1R against about 50% for random entries — real, but smaller than the fees.' },
    ],
    practice: 'On the desk, tick Indicators → POI and replay a coin on 15m. Before each touch write the grade down; after it, write held or broke. After 20, compare your 4–5s with your 0–2s.' },

  { slug: 'full-setup', track: 'smc', title: 'The full short setup', mins: 6, tags: ['Replay', 'Quiz'],
    sum: 'Bearish structure, a bounce into premium, a sweep, a lower-timeframe CHoCH, then the entry — in that order.',
    body: `<p>Now the pieces go together in the order a trader checks them:</p>
<ol class="steps"><li><b>Structure</b> is bearish (lower highs, lower lows).</li><li>Price bounces into <b>premium</b> or a <b>supply zone</b>.</li>
<li>It <b>sweeps</b> the liquidity above (equal highs or the last high).</li><li>A lower-timeframe <b>CHoCH</b> confirms sellers are back.</li>
<li><b>Entry</b> on the close; stop above the sweep; target the liquidity below (the leg low), or 2R.</li></ol>
${replay('setup')}
<p>The long setup is the mirror: bullish structure, a dip into discount or a demand zone, a sweep of the lows, a lower-timeframe CHoCH up.</p>`,
    keys: ['Structure → zone → sweep → CHoCH → entry.', 'Stop past the sweep; target the opposite liquidity.', 'Missing a step = no trade.'],
    quiz: [
      { q: 'What comes right before the entry in this setup?', o: ['A lower-timeframe CHoCH', 'A higher high', 'A funding spike'], a: 0, why: 'The lower-timeframe CHoCH after the sweep is the trigger.' },
      { q: 'Where does the stop go?', o: ['Just above the sweep wick', 'At the entry candle’s low', 'At the 50% level'], a: 0, why: 'Past the sweep extreme: if price goes there, the idea was wrong.' },
    ],
    practice: 'Replay a downtrending coin on 15m. Write the five steps down and tick them off as candles print. Only trade when all five tick.' },

  { slug: 'timeframes', track: 'smc', title: 'Timeframes: direction, zone, entry', mins: 7, tags: ['Replay'],
    sum: 'One move on three charts: the slow one picks the side, the middle one the zone, the fast one the moment.',
    body: `<p>SMC traders read one move on three charts, each about four times faster than the one above. This is top-down analysis.</p>
${table(['How long you hold', 'Direction (slow)', 'Zone and sweep (middle)', 'Entry trigger (fast)'], [['Scalp: minutes to an hour', '1H', '15m or 5m', '1m'], ['Day trade: a few hours', '4H', '1H or 15m', '5m or 1m'], ['Swing: days', 'Daily', '4H', '1H or 15m']])}
${cards([['1 · Slow chart', 'Direction: which way', '<p>Read the last BOS or CHoCH and where price sits in the leg. It changes a few times a week, not every hour.</p>'],
  ['2 · Middle chart', 'Zone: where', '<p>Find the supply zone and the liquidity inside the slow chart’s premium. Wait for a sweep that closes back.</p>'],
  ['3 · Fast chart', 'Entry: when', '<p>After the sweep candle closes, enter on the first close past the last swing (the CHoCH). Never take direction from this chart.</p>']])}
<p>The three charts below are the same move: the 4H, then one 4H candle on the 15m, then one 15m candle on the 1m.</p>
${replay('tf4h', '<b>4H</b> · Step 1 — direction')}${replay('tf15', '<b>15m</b> · Step 2 — zone and sweep')}${replay('tf1', '<b>1m</b> · Step 3 — entry')}
${callout('muted', 'What our test says', '<p>On 204 small-cap perps (14 Sep – 13 Nov 2026), the 15m A+ shorts made −0.09R a trade with the 4H trend and −0.03R against it; longs −0.21R with it and −0.33R against it. Agreeing with the slow chart kept you out of the worst longs. It didn’t make the setup profitable.</p>')}`,
    keys: ['Slow chart = direction, middle = zone, fast = entry.', 'Each chart is about 4× faster than the one above.', 'Never take direction from the fastest chart.'],
    quiz: [
      { q: 'You day-trade. Which chart sets the direction?', o: ['1m', '4H', '15m'], a: 1, why: 'For a day trade the 4H decides the side; 15m/1H find the zone; 5m/1m time the entry.' },
    ],
    practice: 'Split the desk into a habit: check 4H first, then switch the replay to 15m for the zone, then 1m for the trigger.' },

  { slug: 'zone-retest', track: 'smc', title: 'Zone retest', mins: 6, tags: ['Replay'],
    sum: 'The simpler version you see in Telegram groups: a limit order waiting at the order block. Cheaper entry, no confirmation.',
    body: `<p>Mark the order block at the top of a move, wait for a break of structure, then put a sell limit at the box’s edge for the first return.
The stop goes above the box and the target is the recent low. There is no sweep and no lower-timeframe CHoCH.</p>
${replay('retest')}
${table(['Step', 'Zone retest', 'Full setup (sweep + CHoCH)'], [['Direction', 'BOS on the same chart', 'The same, plus the slow chart'], ['Where', 'First return to the order block', 'Premium of the leg, or the supply zone'], ['Liquidity sweep', 'Not needed', 'Needed'], ['Entry', 'Sell limit already waiting at the zone', 'Close of the fast-chart CHoCH'], ['Stop', 'Just above the zone', 'Just above the sweep wick'], ['Target', 'The recent low, about 3R', 'The leg’s low, or 2R']])}
<p>Skipping the confirmation gets a better price and a bigger R when the zone holds. When price runs straight through the box, the stop is hit with no warning.</p>
${callout('muted', 'What our test says', '<p>On 18 forex, metal, oil and index markets (Nov 2023 – Oct 2026, spreads in), the 4H zone retest made −0.04R a trade over 5,017 trades — about the same as random entries (−0.05R). Gold was the one exception: +0.26R on the 4H and +0.14R on unseen 2022–24 data, but only with forex-tight spreads; with crypto perp fees it lost (−0.13R). Screenshots in groups show the trades that worked. Nobody posts the stops.</p>')}`,
    keys: ['Limit at the zone edge, stop above, target the recent low.', 'Better price, no confirmation.', 'Tested: about the same as random entries outside gold.'],
    quiz: [], practice: 'Place a paper sell limit at a supply zone in a replay and let it run. Log whether price respected the zone or ran through.' },

  { slug: 'inducement', track: 'smc', title: 'Inducement', mins: 8, tags: ['Replay'],
    sum: 'A wick-only break leaves bait above a small high. Price grabs it, taps the order block, then falls — sometimes.',
    body: `<p>This builds on one rule from <a href="/learn/bos-choch">BOS and CHoCH</a>: a low breaks only when a body closes past it. A fake break — only a wick — is said to tell you where price goes next.</p>
${cards([['Real break', 'Jump over the puddle', '<p>The body closes below the low.</p>', 'go'], ['Fake break', 'Dip a toe in', '<p>Only the wick goes below; the body closes back above.</p>', 'no'],
  ['Inducement', 'The bait', '<p>The small high just before a fake break. Stops sit above it — big players like to grab them first.</p>'], ['Order block', 'The box', '<p>The last up candle before the last real break. Price is said to climb back to it before falling.</p>']])}
<p><b>The story:</b> real break → fake break → price grabs the bait → touches the box → falls through the wick low.</p>
${replay('ind2', '<b>Example</b> · The short, when it works')}${replay('ind3', '<b>Example</b> · The long: the same idea upside down')}${replay('ind4', '<b>Example</b> · When it goes wrong (the usual ending)')}${replay('ind5', '<b>Example</b> · No trade: the wick becomes a real break')}
${callout('muted', 'What our test says', `<p>We coded the rules and replayed them with fees on forex, metals, indices, 10 big coins and 207 small-cap perps across four timeframes, compared with random entries on the same market and side.</p>
${table(['Timeframe', 'Trades', 'Inducement', 'Random entry'], [['15m (crypto)', '3,691', R('−0.12R', 'neg'), R('−0.23R', 'neg')], ['1H', '1,446', R('−0.24R', 'neg'), R('−0.07R', 'neg')], ['4H', '375', R('−0.02R', 'mix'), R('−0.03R', 'mix')], ['Daily', '32', R('−0.57R', 'neg'), R('+0.05R', 'pos')], ['<b>All</b>', '5,544', R('−0.14R', 'neg'), R('−0.17R', 'neg')]])}
<p>About 3 trades in 4 hit the stop before the wick low. The picture does happen — just not more often than chance.</p>`)}`,
    keys: ['Wick-only break = fake; the small high before it = inducement.', 'Sell limit at the order block, stop above it, target the wick low.', 'Tested: no better than random after fees.'],
    quiz: [
      { q: 'Price wicks below a low but closes above. The small high just before is…', o: ['The order block', 'The inducement', 'A BOS'], a: 1, why: 'The high before a fake break is the bait — the inducement.' },
    ],
    practice: 'Find a wick-only break in a replay. Mark the inducement high and the order block before you press play.' },

  { slug: 'practice-drills', track: 'smc', title: 'Practice drills', mins: 10, tags: ['Drills'],
    sum: 'Eight charts that stop at a decision. Pick your answer, then watch what happened.',
    body: `<p>Each chart stops at the moment you would have to decide. Pick an answer and the chart plays on. Drills 1–7 have a right answer;
drill 8 doesn’t — it shows the price of waiting for confirmation. Get all seven right and this lesson completes.</p>
<div class="drill-score" id="smc-score" aria-live="polite">Score: 0 of 7 right</div><div class="drills" id="smc-drill-list" data-drills></div>`,
    keys: ['Decide before you see the next candle.', 'Context first: structure and premium/discount.', 'No close back inside, no sweep.'],
    quiz: [], practice: 'Do the same on real charts: start a random replay and write your decision before each step.' },

  { slug: 'what-tests-say', track: 'smc', title: 'What our tests say', mins: 5, tags: ['Evidence'],
    sum: 'SMC is easy to draw after the fact. We coded its rules and replayed them with fees. Here is what held up.',
    body: `<p>Every lesson above can be drawn perfectly on a chart that already happened. The question is whether the rules make money when you
follow them blind, with fees, against a fair comparison. We turned them into exact code and replayed them.</p>
${table(['Setup', 'Market and period', 'Result'], [
  ['ICT 4H FVG return', 'Gold, BTC, ETH, small-cap perps', R('gold ≈ 0 to +0.3R, big coins lose', 'neg')],
  ['New York first hour / Asia range sweep', 'BTC, ETH, gold, QQQ (1m)', R('≈ 0R before fees, loses after', 'neg')],
  ['Asia range and previous-day high/low sweeps', 'Forex majors', R('loses in both halves', 'neg')],
  ['1H swing-high sweep, 15m close back, tight stop', 'BTC, ETH, BNB, DOGE, ADA, AVAX, 12 months', R('−0.19R a trade (+0.10R before fees)', 'neg')],
  ['The full setup (lesson rules), 15m', '207 small-cap perps, 14 Oct – 13 Nov 2026', R('−0.18R a trade, same as random', 'neg')],
  ['Same, only with the 4H trend', '204 small-cap perps, 14 Sep – 13 Nov 2026', R('shorts −0.09R, longs −0.21R', 'neg')],
  ['Zone retest, limit at the zone edge', '18 forex/metal/oil/index markets, 4H, 3 years', R('−0.04R (random −0.05R)', 'neg')],
  ['Same, gold only', 'Gold 4H 2023–26, PAXG 2022–24 unseen', R('+0.26R, +0.14R with tight spreads; −0.13R with perp fees', 'mix')],
  ['Inducement', 'Forex, metals, indices, 10 big coins, 207 perps; 15m–daily', R('−0.14R over 5,544 trades (random −0.17R)', 'neg')],
  ['POI grade: order blocks with 4–5 of the five boxes', '10 big coins, 15m and 1H, Dec 2024 – Nov 2026, 71,263 touches', R('held 1R 53% vs 50% random (both coin groups), still −0.04 to −0.07R after fees', 'mix')],
  ['<a href="/learn/ny-open-plan">Our New York open plan</a> (PDH + morning POC)', 'BTC 1m, every weekday, Jan 2023 – Oct 2026', R('sell +0.07R × 288, buy +0.31R × 43; small coins lose', 'mix')]])}
${callout('info', 'So why learn it?', '<p>Because the language is useful — structure, liquidity and zones describe where traders are trapped and where stops sit. What the tests say is that drawing the shapes is not an edge on its own. Use the replay desk to find out, with your own rules, whether <i>your</i> version beats a coin flip before you risk money on it.</p>')}
<p class="muted">R is the amount risked: −0.14R means losing 14 cents per dollar risked, on average. Tests include exchange fees and spreads.</p>`,
    keys: ['Most coded SMC rules lost after fees.', 'Gold on 4H with tight spreads was the one consistent exception.', 'Test your own rules on replay before trading them.'],
    quiz: [], practice: 'Pick one rule from this course, run it on 30 random replays and compare your average R with a coin flip.' },

  // ---------------------------------------------------------------------------------------------------- volume profile & order flow
  { slug: 'volume-profile-colours', track: 'flow', title: 'The range volume profile: every colour', mins: 7, tags: ['Interactive', 'Quiz'],
    sum: 'Orange, grey, rose, white, green, purple, bright: what each colour of the desk’s range profile means, and the P, b and D shapes.',
    body: `<p>A normal volume bar says <i>when</i> trading happened. A <b>volume profile</b> turns volume sideways and says <i>at what price</i>. The desk’s range tool draws one over any stretch of candles you pick, with the buying and selling at every price beside it, the way order-flow platforms do.</p>
<p>Two words first. A <b>market buy</b> takes the seller’s price at once (it “lifts the offer”); a <b>market sell</b> takes the buyer’s price (it “hits the bid”). <b>Delta</b> = market buys − market sells: who was in a hurry.</p>
<h2>Drawing one on the desk</h2>
<ol class="steps"><li>Press <b>V</b>, or pick the volume-profile icon in the drawing tools.</li>
<li>Drag from the first candle of the range to the last. The box snaps to the range’s high and low.</li>
<li>Read the header, the rows and the delta beside them. Click the box for its options: stop carrying VAH / VAL to the right, hide the delta, more or fewer rows.</li></ol>
<p>It is built from 1-minute candles where the range allows, so the rows stay sharp on any timeframe. In Replay it counts only the candles before the replay clock. On a Bybit chart the buying and selling come from Binance’s flow for the same coin; FX shows volume only, with no buy / sell split.</p>
<h2>Every colour</h2>
${table(['On the chart', 'Means', 'Use it for'], [
  ['<i class="sw sw-va"></i> Orange rows', 'The <b>value area</b>: the prices holding 70% of the range’s volume, grown outwards from the POC', 'Where the market agreed on price. Inside it, expect back-and-forth.'],
  ['<i class="sw sw-out"></i> Grey rows', 'Outside the value area: prices that traded only briefly', 'Thin rows are fast areas: price tends to pass through them quickly.'],
  ['<i class="sw sw-poc"></i> Rose line', 'The <b>POC</b> (point of control): the single fullest row', 'The range’s fairest price, and a magnet once price is back inside value.'],
  ['<i class="sw sw-edge"></i> White lines (black in light mode)', '<b>VAH</b> and <b>VAL</b>: the value area’s high and low', 'The edges. Breaks, retests and failed breaks are read here.'],
  ['<i class="sw sw-zone"></i> Grey bands to the right', 'VAH and VAL carried forward, one row thick each side, with the POC dashed', 'Where to expect the retest, often many candles later.'],
  ['<i class="sw sw-buy"></i> Green bars left of the box', 'More market buys than market sells at that price', 'Buyers were the aggressors there.'],
  ['<i class="sw sw-sell"></i> Purple bars', 'More market sells than market buys at that price', 'Sellers were the aggressors there.'],
  ['<i class="sw sw-clu"></i> Bright green or purple', 'A <b>cluster</b>: a delta at least twice the average row', 'A heavy fight at one price. If price holds there afterwards, that side was absorbed.'],
  ['<i class="sw sw-head"></i> The header', '<span class="mono">P-shape · POC 104.48 · Δ +2.0k · 55% buy</span>: the shape, the POC, the range’s total delta and its share of market buys', 'The whole profile in one line.']])}
${widget('vrpread', 'Switch the shape, light up one colour at a time, and point at a row for its numbers (made-up prices and volumes).')}
<h2>The three shapes</h2>
${table(['Shape', 'The desk’s rule', 'What it says'], [
  ['<b>P</b>', 'POC in the top 40% of the range and at least 55% of the volume in its upper half', 'Buyers accepted higher prices. After a rise that is strength: the market is holding its gains.'],
  ['<b>b</b>', 'POC in the bottom 40% and at most 45% of the volume in the upper half', 'Sellers accepted lower prices. After a fall it is weakness; after a rise, a warning.'],
  ['<b>D</b>', 'Anything else', 'Balance: two-sided trade around the middle. Expect rotation between VAH and VAL.']])}
${callout('muted', 'The other profile on the desk', '<p>Indicators → Volume profile is a separate, automatic profile (the candles in view, or one per day) with its own colours: each row split into green buys and red sells, and a pink POC. Its Classic colours (grey rows, red POC, blue VAH / VAL) match the value-area traders’ charts. The V tool on this page is the one from the order-flow video. The daily one has its own lesson: <a href="/learn/daily-profile">The daily profile</a>.</p>')}`,
    keys: ['Orange = the 70% value area, grey = outside it, rose = POC, white lines = VAH and VAL.', 'Green / purple bars left of the box = market buys / sells at each price; bright = a cluster (2× the average row).', 'P = volume high in the range (buyers holding), b = volume low (sellers holding), D = balance.', 'The grey bands carried to the right are where to watch for the retest.'],
    quiz: [
      { q: 'What do the orange rows show?', o: ['The prices where most market buys happened', 'The value area: the prices holding 70% of the range’s volume', 'The prices the range touched only once'], a: 1, why: 'Orange = the value area, grown from the POC until it holds 70% of the volume.' },
      { q: 'A bright purple bar beside a row means…', o: ['Price closed at that row', 'Market sells beat market buys there by at least twice the average row: a cluster', 'That row has the most volume'], a: 1, why: 'Purple = more market selling at that price; bright = at least twice the average row’s delta.' },
      { q: 'The POC sits near the top of the range and 70% of the volume is in its upper half. The shape is…', o: ['P', 'b', 'D'], a: 0, why: 'POC in the top 40% and at least 55% of the volume in the upper half = P.' },
      { q: 'After a break out of the range, where do you watch for the retest?', o: ['Only at the POC', 'In the grey bands: VAH / VAL carried to the right', 'At the range’s first candle'], a: 1, why: 'The bands are the value area’s edges, carried forward so you can see them when price comes back.' },
    ],
    practice: 'On the desk, open BTC 15m, find a pause after a move, press V and drag across it. Say the shape and the delta out loud before you read the header.' },

  { slug: 'daily-profile', track: 'flow', title: 'The daily profile: yesterday’s value and today’s', mins: 8, tags: ['Replay', 'Quiz'],
    sum: 'Indicators → Volume profile, Each day: one profile per UTC day, yesterday’s POC and value area carried across today (pPOC, pVAH, pVAL), today’s developing levels (dPOC, dVAH, dVAL), volume or time (TPO), and how to read today against yesterday.',
    body: `<p>The range tool in the last lesson profiles a stretch <i>you</i> pick. The desk also has an automatic one: <b>Indicators → Volume profile</b>. Set to <b>Each day</b>, it draws a profile for every UTC day — the session profile value-area traders work from — and it can carry <b>yesterday’s</b> levels across today.</p>
<h2>Turning it on</h2>
<ol class="steps"><li>Open <b>Indicators</b> and tick <b>Volume profile</b>.</li>
<li><b>Range: Each day</b> draws one profile per UTC day, from its 00:00 UTC candle. It needs a 1H chart or lower; 15m and 30m are the usual choice. (<b>Candles in view</b> instead profiles whatever is on screen, against the right edge.)</li>
<li><b>Colours: Buy / sell</b> splits every row into market buys and market sells. <b>Classic</b> is the TradingView look: grey rows, a red POC, blue VAH and VAL.</li>
<li><b>Yesterday: Volume</b> or <b>Time (TPO)</b> carries yesterday’s POC and value area across today. <b>Off</b> hides them.</li></ol>
<h2>Every mark</h2>
${table(['On the chart', 'Means'], [
  ['<i class="sw sw-dbuy"></i><i class="sw sw-dsell"></i> Green and red rows from the day’s first candle', 'The volume at each price that day, split into market buys (green) and market sells (red). Brighter rows are inside the value area, faint ones outside it.'],
  ['<i class="sw sw-dpoc"></i> Pink line across the day', 'The day’s <b>POC</b>: the price with the most volume. Red in Classic.'],
  ['<i class="sw sw-dva"></i> Dashed lines across the day', 'The day’s <b>VAH</b> and <b>VAL</b>: the edges of the value area, the 70% of its volume around the POC. Solid blue in Classic.'],
  ['<b>pPOC · pVAH · pVAL</b>, dashed across today', 'Yesterday’s POC and value area, labelled at the right edge. <i>p</i> = previous. “TPO” after the number = the time version.'],
  ['<b>dPOC · dVAH · dVAL</b>, beside today’s profile', 'Today’s levels so far. <i>d</i> = developing: they move with every candle until 00:00 UTC.'],
  ['The legend, top left', '<span class="mono">POC · VA · 18 Dec · yday POC · VA … TPO</span>: today’s numbers, then yesterday’s.'],
  ['▲ pPOC or ▼ pPOC at an edge', 'Yesterday’s POC is above or below the part of the chart on screen.']])}
${replay('dayprof', '<b>Example</b> · Yesterday’s value carried across today: a look above that fails and rotates to the other side (made-up hourly candles)')}
<h2>Volume or time (TPO)?</h2>
${table(['', 'Volume', 'Time (TPO)'], [
  ['Counts', 'How much traded at each price', 'How long price spent at each price: every 30-minute period marks each price it touched'],
  ['Built from', 'Yesterday’s 5-minute candles', 'The same candles, grouped into 30-minute periods'],
  ['Differs when', 'A fast, heavy move: a lot of volume in little time', 'A slow drift on thin volume: a lot of time, little trading'],
  ['BTC, 17 Dec 2026', 'POC 45,075.3 · VA 44,772.7–45,930.6', 'POC 45,128.0 · VA 44,772.7–45,904.3']])}
<p>On most days the two land within a few ticks of each other, as on 17 Dec. Pick one and stay with it. The value-area trader whose chart this copies uses time (TPO) for yesterday and volume for each day.</p>
<h2>Reading today against yesterday</h2>
${table(['Where today trades', 'The textbook read', 'What to watch'], [
  ['Opens <b>inside</b> yesterday’s value', R('Balance', 'mix'), 'Rotation between pVAL and pVAH, with pPOC in the middle. A trade in the middle of value is a coin flip.'],
  ['Opens <b>above pVAH</b> and stays above', R('Buyers in control', 'pos'), 'pVAH is the floor to hold. Today’s value should build higher: dPOC above pVAH by the afternoon.'],
  ['Opens above, then comes back <b>inside</b> for two 30-minute periods', R('Failed auction', 'neg'), 'The textbook “80% rule”: price crosses yesterday’s value to pVAL. We have not tested it.'],
  ['Opens <b>below pVAL</b> and stays below', R('Sellers in control', 'neg'), 'pVAL is the ceiling. Today’s value should build lower.'],
  ['Opens below, then comes back inside for two periods', R('Failed auction', 'pos'), 'The mirror: a crossing up to pVAH.']])}
<p>Then compare the two days’ value: <b>dPOC above pVAH</b> = value moved up, <b>overlapping</b> = balance, <b>dPOC below pVAL</b> = value moved down. It is the idea of <a href="/learn/value-trend">Trend from value</a>, one day at a time.</p>
<h2>A real day: BTC, 18 Dec 2026</h2>
<p>Yesterday’s levels (TPO): pVAH 45,904.3 · pPOC 45,128.0 · pVAL 44,772.7. Binance BTCUSDT, 30-minute closes, UTC.</p>
${table(['Time', 'What price did', 'The read'], [
  ['00:00', 'Opens at 44,820.2, just inside yesterday’s value', 'Balance'],
  ['02:00', 'Closes below pVAL; 44,316 by 02:30', 'Sellers in control while it stays below'],
  ['05:30–07:30', 'Five 30-minute closes back inside', 'Back inside: the read says rotate up to pVAH…'],
  ['08:00–13:36', '…instead it drops back below and on to 43,780', R('The read failed', 'neg')],
  ['15:00, 15:30', 'Two closes back inside, after a burst of buying at 14:44', 'Back inside again'],
  ['16:30', 'Reaches pVAH: high 45,947.2', R('The read worked', 'pos')]])}
<p>The same read twice in one day: once it failed, once it worked. And today’s own value sat below yesterday’s all day (dPOC about 44,530 in the afternoon), so value moved <i>down</i> even though price finished the afternoon near pVAH. One day proves nothing either way; that is why we test.</p>
<h2>What our tests say</h2>
${table(['Idea', 'Data', 'Result after fees'], [
  ['Fade the edge of today’s developing value area (dVAH / dVAL), far target', '8 coins, 1m, Jan 2023 – Nov 2026', R('−0.19R a trade; beats random by 0.06R, ≈ −0.01R before fees', 'neg')],
  ['“Lose the dVA and price tests today’s low”', '8 coins, 1m, Jan 2023 – Nov 2026', R('the low was reached 35% of the time vs 38% from random moments', 'neg')],
  ['Rejected at yesterday’s POC (pPOC)', '8 coins, 1m, Jan 2023 – Nov 2026', R('≈ random (−0.02R)', 'neg')],
  ['Failed breakdown below a day’s value, long at its POC', '8 coins, Jan 2023 – Aug 2026, 1,354 trades', R('−$1,147 (random −$1,094)', 'neg')],
  ['Break out of a tight day, buy the retest of its edge', '8 coins, Jan 2023 – Aug 2026, 209 trades', R('−$395', 'neg')]])}
${callout('info', 'So why use it?', '<p>As a map. Yesterday’s value shows where the market agreed; today’s shows whether it still agrees. Use it to tell balance days from trend days and to stay out of the middle of value. Don’t treat a touch of pPOC, pVAH or pVAL as an entry on its own: none of the rules built on them beat random entries after fees.</p>')}
<p class="muted">R is the amount risked: −0.19R means losing 19 cents per dollar risked, on average. All tests include exchange fees.</p>`,
    keys: ['Each day = one profile per UTC day (1H charts and below). Yesterday carries its POC and value area across today as pPOC / pVAH / pVAL.', 'd = developing: dPOC, dVAH and dVAL move until 00:00 UTC and say little early in the day.', 'Inside yesterday’s value = balance; accepted outside it = that side in control; outside then back inside = a failed auction.', 'Volume counts trading at each price, TPO counts time. They usually agree.', 'No rule built on these levels beat random entries after fees in our tests.'],
    quiz: [
      { q: 'What is pVAH?', o: ['Today’s highest price', 'Yesterday’s value area high, carried across today', 'Today’s developing value area high'], a: 1, why: 'p = previous: yesterday’s VAH, drawn across today as a dashed line.' },
      { q: 'At 03:00 UTC the dPOC sits near the day’s high. How much does that tell you?', o: ['A lot: a POC is fixed once it forms', 'Little: it is still developing, with only three hours of trading in it', 'That the day will close at its high'], a: 1, why: 'd = developing. In the example the dPOC sat near 104 for 16 hours, then dropped 2.5 points in one candle.' },
      { q: 'Today opened above pVAH, then closed two 30-minute periods back inside yesterday’s value. The textbook read is…', o: ['Buyers in control: buy at pVAH', 'A failed auction: a rotation through pPOC towards pVAL', 'Nothing: only the POC matters'], a: 1, why: 'Back inside value after a look above = the move up was rejected. Books say price tends to cross to the other side (the “80% rule”, which we have not tested).' },
      { q: 'A day’s volume profile and TPO profile differ most when…', o: ['Price drifted slowly on thin volume, or a fast heavy burst went through', 'Never: they are the same thing', 'Only at weekends'], a: 0, why: 'Volume counts trading, TPO counts time. A slow, thin drift adds time but little volume; a fast, heavy burst adds volume but little time.' },
    ],
    practice: 'On the desk open BTC 30m, tick Volume profile, set Range to Each day and Yesterday to Time (TPO). For the last five days, note where each day opened against yesterday’s value (inside, above or below) and whether it crossed it. Then do 20 more in Replay before you trust the read.' },

  { slug: 'order-flow-colours', track: 'flow', title: 'Order flow: delta, CVD, numbers, bubbles, absorption', mins: 7, tags: ['Replay', 'Quiz'],
    sum: 'Who is pushing and is it working? Every order-flow colour on the desk, watched through a sell-off that gets absorbed and a top where buyers do.',
    body: `<p>Every trade has a buyer and a seller, but only one of them is in a hurry. The <b>market</b> order takes the price on offer now; the other side was a resting <b>limit</b> order. Order flow counts the hurried side. <b>Delta</b> = market buys − market sells.</p>
<h2>Every colour on the desk</h2>
${table(['Indicator', 'What you see', 'Means'], [
  ['Order flow (delta)', 'A <span class="up">green</span> or <span class="down">red</span> bar per candle in a pane under the chart; some brighter', 'More market buys, or more market sells, in that candle. Bright = at least twice the average delta of the 20 candles before.'],
  ['CVD line', 'A line in the delta pane', 'Every candle’s delta added up. Read the slope, not the level: price up with the CVD flat or falling = the rise isn’t coming from market buying.'],
  ['Numbers', 'Three rows of cells: Vol, Δ, Δ%', 'The candle’s volume, its delta, and the delta as a share of the volume (how one-sided it was). A darker cell = bigger against the biggest in view. Zoom in and the numbers show.'],
  ['Big trades (bubbles)', '<span class="up">Green</span> or <span class="down">red</span> circles where they traded', 'Single big market orders: green bought at the offer, red sold at the bid. A bigger circle = a bigger order. Hover one for its size.'],
  ['Absorption marks', '<span class="up">▲</span> under a candle, <span class="down">▼</span> over it', '▲: heavy market selling (a big red delta) but the candle closed green: resting buyers absorbed it. ▼: heavy buying that closed red: resting sellers absorbed it.']])}
${replay('ofread', '<b>Example</b> · Selling absorbed at the low, buyers take over, buying absorbed at the top (made-up prices and volumes)')}
<h2>Reading it in four questions</h2>
<ol class="steps"><li><b>Who is pushing?</b> The colour of the delta bars and the bubbles.</li>
<li><b>Is it working?</b> A big delta with price moving the same way = aggression that works. A big delta with price stuck = absorption: the resting side is winning.</li>
<li><b>Growing or fading?</b> The CVD’s slope against price.</li>
<li><b>Where?</b> Bubbles and absorption matter at a level: a VAH, VAL, POC or range edge. In the middle of nowhere they are noise.</li></ol>
${callout('warn', 'What it cannot show', '<p>All of this is per candle, from the exchange’s own candles and trades. There is no footprint (the buying and selling at each price inside one candle) and no order book. On a Bybit chart the flow is Binance’s for the same coin. FX has no shared record of trades, so it has no delta and no bubbles.</p>')}`,
    keys: ['Delta = market buys − market sells: who was in a hurry.', 'A big delta with no price progress = absorption: the resting side won.', 'Read the CVD’s slope against price, not its level.', 'Order flow means something at a level, not in the middle of a range.'],
    quiz: [
      { q: 'A candle has a big red delta bar but closes green. The desk marks…', o: ['▲ absorption: resting buyers soaked up the selling', '▼ absorption', 'A breakout'], a: 0, why: 'Heavy market selling that still closed green = the sellers were absorbed.' },
      { q: 'Price makes a higher high while the CVD line falls. That says…', o: ['Market buying is driving the rise', 'The rise isn’t coming from market buying', 'Nothing: CVD only matters on 1m charts'], a: 1, why: 'CVD adds up the deltas. Falling while price rises = more market selling than buying on the way up.' },
      { q: 'A big green bubble is…', o: ['A big resting buy order', 'A single big market buy that lifted the offer', 'A candle with a lot of volume'], a: 1, why: 'Bubbles are single market orders: green bought at the offer, red sold at the bid.' },
      { q: 'A candle shows Δ% +44%. That means…', o: ['44% of its volume was market buys', '72% was market buys: the delta was 44% of the volume', 'Price rose 44%'], a: 1, why: '72% buys − 28% sells = a delta of 44% of the volume.' },
    ],
    practice: 'On the desk tick Indicators → Order flow, Numbers, Absorption marks and Big trades. Replay a BTC 5m sell-off and find the candle where the selling stopped working.' },

  { slug: 'value-trend', track: 'flow', title: 'Trend from value: where the volume moves', mins: 6, tags: ['Replay', 'Quiz'],
    sum: 'Draw a profile over each pause and compare them. Value stepping up is an up-trend, stepping down a down-trend, overlapping a range.',
    body: `<p>Price can wiggle in any direction; <b>value</b> is where the market actually agreed to trade. Draw a profile over each pause and compare them: the way value moves is the trend.</p>
<h2>Value migration</h2>
${table(['What the profiles do', 'Trend', 'What to look for'], [
  ['Each new value area sits above the last (POCs rising)', R('Up', 'pos'), 'Longs at the edge of the newest value: a VAH retest after a break up'],
  ['The value areas overlap, the POCs are flat', R('Balance', 'mix'), 'Rotation between VAH and VAL; wait for one side to leave'],
  ['Each new value area sits below the last (POCs falling)', R('Down', 'neg'), 'Shorts at the edge of the newest value: a VAL retest after a break down']])}
${replay('vpmig', '<b>Example</b> · Value steps up three times, then down (made-up prices)')}
<h2>Price against value</h2>
<ul><li><b>Above the VAH</b> of the latest profile: buyers are in control while it holds. A pullback into the VAH zone that holds is the long.</li>
<li><b>Inside the value area</b>: balance. Price tends to travel to the POC and on to the other edge.</li>
<li><b>Below the VAL</b>: sellers are in control. A rally into the VAL zone that fails is the short.</li></ul>
<h2>The shape in context</h2>
${table(['Shape', 'After a rise', 'After a fall'], [
  ['<b>P</b>', 'Strength: buyers holding the highs. Look for the break up.', 'Often shorts covering: a bounce that may fade.'],
  ['<b>b</b>', 'Weakness: the gains are being sold. Careful with longs.', 'Sellers in control: look for the break down.'],
  ['<b>D</b>', 'A pause. Wait for the side that leaves.', 'A pause. Wait for the side that leaves.']])}
${callout('info', 'The trend checklist', '<p>1. Are the last two or three POCs stepping one way? 2. Is price outside the latest value area on that side? 3. Does the latest shape agree (a P in an up-trend, a b in a down-trend)? Three yeses = a trend. Anything else: treat it as a range.</p>')}`,
    keys: ['Value moving up (rising POCs) = up-trend; moving down = down-trend; overlapping = balance.', 'Above VAH = buyers in control, inside = balance, below VAL = sellers in control.', 'A P after a rise = strength; a b after a rise = a warning.'],
    quiz: [
      { q: 'Three profiles, each POC higher than the last. The trend in value is…', o: ['Up', 'Down', 'Balance'], a: 0, why: 'Value stepping up = buyers accepting higher prices.' },
      { q: 'Price is back inside the latest value area. What tends to happen?', o: ['A fast trend', 'Rotation: towards the POC and on to the other edge', 'Nothing can be said'], a: 1, why: 'Inside value is balance: price travels between the edges, often through the POC.' },
      { q: 'A b-shape forms right after a rise. It is…', o: ['Strength: buy it', 'A warning: the gains are being sold', 'The same as a D'], a: 1, why: 'Most of the volume traded low in the range: sellers took over the pause.' },
    ],
    practice: 'On a BTC 1H replay, draw a profile over each of the last four pauses with V. Are the POCs stepping up, down or sideways?' },

  { slug: 'vah-retest', track: 'flow', title: 'Entry, stop, target: the VAH retest', mins: 8, tags: ['Replay', 'Quiz'],
    sum: 'The order-flow video’s setup step by step: trend, a P-shaped range, the break, and a retest of VAH where sellers are absorbed. Plus a failure and the mirror short.',
    body: `<p>This is the setup from the order-flow video, step by step. It joins everything so far: a trend, a range, its profile, a break, and the order flow at the retest.</p>
<h2>The long, in eight steps</h2>
<ol class="steps"><li><b>Trend up.</b> Higher highs and higher lows, value stepping up.</li>
<li><b>A small range forms.</b> Draw its profile with V.</li>
<li><b>P-shape.</b> The volume built in the top part of the range: buyers paying up.</li>
<li><b>The break.</b> A candle closes above the range, then a higher high. Don’t chase it.</li>
<li><b>The retest.</b> Price comes back to the VAH zone (the grey band).</li>
<li><b>The order flow.</b> Sellers hit the zone (red delta, red bubbles) but price holds: absorbed (▲). Then buyers step in (green bubbles, green delta).</li>
<li><b>Entry and stop.</b> Long there, stop just under the VAH zone. A close back inside value, under the zone, means the break failed.</li>
<li><b>Target.</b> 3R, or the VAH of the profile the new move builds. Size the trade from the stop (<a href="/learn/position-size">Position size and R</a>).</li></ol>
${replay('vrplong', '<b>Example</b> · The VAH retest long: absorbed sellers, aggressive buyers, +3R (made-up prices and volumes)')}
<h2>When it fails</h2>
<p>The same chart with a different retest. This is why the order flow matters: the zone alone doesn’t make the trade.</p>
${replay('vrpfail', '<b>Example</b> · Buyers absorbed at the zone, a close back inside value, and price falls through the range (made-up)')}
<h2>The short: everything upside down</h2>
${replay('vrpshort', '<b>Example</b> · The VAL retest short after a b-shaped range (made-up: the long chart turned upside down)')}
${table(['', 'Long', 'Short'], [
  ['Trend', 'Up: higher highs, value stepping up', 'Down: lower lows, value stepping down'],
  ['Range profile', 'P-shape', 'b-shape'],
  ['Break', 'A close above the range, then a higher high', 'A close below the range, then a lower low'],
  ['Retest', 'Back to the VAH zone', 'Back to the VAL zone'],
  ['Order flow', 'Selling absorbed (▲), then market buying', 'Buying absorbed (▼), then market selling'],
  ['Entry', 'Long at the zone', 'Short at the zone'],
  ['Stop', 'Just under the VAH zone', 'Just over the VAL zone'],
  ['Cancel', 'A close back inside value, under the zone', 'A close back inside value, over the zone'],
  ['Target', '3R, or the new move’s VAH', '3R, or the new move’s VAL']])}
${callout('warn', 'Two ways in', '<p>A <b>limit at VAH</b> fills on any touch: you never miss the trade, but you take the failed ones too (−1R in the second replay). <b>Waiting for the order flow</b> (absorbed sellers, then buyers) misses some fast moves but skips most failures. The trainer in the next lesson uses the limit, so the result can be scored fairly; on the desk, practise both.</p>')}`,
    keys: ['Trend + P-shape + break + a VAH retest with absorbed sellers and then buyers = the long.', 'Stop just past the zone; a close back inside value cancels the idea.', 'Target 3R or the new move’s VAH. The short is the exact mirror.', 'The zone alone is not the trade: the order flow at the retest is.'],
    quiz: [
      { q: 'Price broke above a P-shaped range and comes back to the VAH zone. Sellers hit it hard but the candle closes green. What next?', o: ['Short: the sellers are strong', 'Wait for buyers to step in, then long with the stop under the zone', 'Buy at the POC'], a: 1, why: 'Selling absorbed at the zone is half the signal; the buyers stepping in is the other half.' },
      { q: 'Where does the stop go on the long?', o: ['Under the range low', 'Just under the VAH zone', 'Under the POC, always'], a: 1, why: 'Just past the zone: if price closes back inside value under it, the idea is wrong.' },
      { q: 'After the break, a candle closes back inside the value area under the VAH zone. The long is…', o: ['Still on: buy more', 'Off: the break failed', 'Moved to the POC'], a: 1, why: 'Back inside value = the break failed. Price often rotates to the POC and VAL next.' },
      { q: 'The mirror short needs…', o: ['A down-trend, a b-shape, a break down and a VAL retest where buying is absorbed', 'A P-shape and a break up', 'Any red candle at VAL'], a: 0, why: 'Every step of the long, upside down.' },
    ],
    practice: 'In desk Replay, find three breaks out of a range on BTC 15m. Before stepping forward, write down the VAH and the stop, then see whether the order flow at the retest told you which one to take.' },

  { slug: 'profile-trainer', track: 'flow', title: 'Profile trainer', mins: 10, tags: ['Simulator'],
    sum: 'Real Binance charts stop on a break out of a range. Read the trend, shape and delta, take the retest or skip it, and watch what happened, scored against random entries.',
    body: `<p>Every round loads a real Binance chart of a random coin and stops on the candle that broke out of a range. The range has its profile drawn, with the delta beside it and the order flow underneath. Two steps:</p>
<ol class="steps"><li><b>Read it.</b> The trend into the range, the profile’s shape, and whether the range had more market buying or selling.</li>
<li><b>Trade it, or don’t.</b> A limit waits for 12 candles at the edge price broke: VAH for a break up, VAL for a break down. Choose the stop and the target (2R or 3R), or skip. <i>Past the zone</i> puts the stop one row beyond the edge; <i>past the POC</i> puts it beyond the POC row. Either way it is at least 0.6 or 1.2 times the average candle’s range (ATR) away, so a normal wiggle doesn’t stop you and fees stay a small part of the risk.</li></ol>
<p>The chart then plays on to the target, the stop or 30 candles. Your result is in R after fees, next to the same trade from random candles of the same chart. The <b>Textbook rule</b> box shows how the strict version did on the charts you saw: trend, shape and break all agree, stop past the zone, 3R.</p>
${widget('vptrain', '')}
<p class="muted">Candles load straight from Binance into your browser. The profile here is built from the chart’s own candles, so it is coarser than the desk’s 1-minute one. Play 10 rounds and this lesson completes. Your score stays in this browser.</p>`,
    keys: ['Read first (trend, shape, delta), then decide.', 'Judge yourself against random entries with the same stop and target, not against zero.', 'Under about 100 trades, any gap from random is mostly luck.'],
    quiz: [], practice: 'Play 20 rounds taking only the textbook setups, then 20 taking everything. Which beat random?' },

  { slug: 'profile-tested', track: 'flow', title: 'What our tests say, and practising it', mins: 6, tags: ['Evidence'],
    sum: 'We tested the pieces and close relatives of this setup on years of data. None beat random entries after fees. How to practise it on the desk anyway.',
    body: `<p>Honest numbers. We have not yet tested this exact setup (trend, P-shape, break, VAH retest with order-flow confirmation). We have tested its pieces and close relatives, and none beat random entries after fees:</p>
${table(['Idea', 'Data', 'Result after fees'], [
  ['Break out of a tight one-day balance, buy the retest of its edge, stop at the other edge (the closest relative)', '8 coins, Jan 2023 – Aug 2026, 209 trades', R('−$395', 'neg')],
  ['A range profile’s VAH, VAL and POC: does price turn back on the first return?', 'BTC (and 7 coins), 1m, hourly and 4-hour ranges, Jan 2023 – Nov 2026', R('turned back 48.7% vs 49.3% at random prices in the range; fading it −0.25 to −0.32R', 'neg')],
  ['Fade the edge of the developing value area', '8 coins, 1m, Jan 2023 – Nov 2026', R('−0.19R a trade (≈ −0.01R before fees)', 'neg')],
  ['Failed breakdown, then long at the profile’s POC', '8 coins, Jan 2023 – Aug 2026, 1,354 trades', R('−$1,147 (random −$1,094)', 'neg')],
  ['The desk’s absorption mark as an entry', '8 coins, 5m, Jan 2023 – Aug 2026', R('−0.39R (random −0.40R)', 'neg')],
  ['CVD divergence at 15m swings', '8 coins, Jan 2023 – Aug 2026', R('−0.18R', 'neg')],
  ['Big orders at low-volume nodes, target the POC (a scalper’s model)', '10 coins, 1m, Dec 2024 – Nov 2026', R('−0.68R to −0.75R; ≈ random before fees', 'neg')],
  ['Value area + delta, New York morning (another scalper’s model)', '8 coins, 1m, Jan 2023 – Oct 2026', R('−0.44R (random −0.45R)', 'neg')],
  ['<a href="/learn/ny-open-plan">Our New York open plan</a>: buy the morning POC after a break above yesterday’s high', 'BTC 1m, Jan 2023 – Oct 2026', R('+0.31R × 43', 'pos')]])}
<p>The pattern across all of them: volume levels do attract price, and order flow does show who is pushing, but by the time a rule can see it, most of the move is priced in, and on crypto perps the fees take the rest. The one volume rule in our plan, buying the morning POC on BTC, is small and narrow.</p>
${callout('info', 'So why learn it?', '<p>Because it is a clear language for where trades are crowded: value, its edges, who is pushing and who is absorbing. Use it to <b>skip</b> bad trades (a break with no volume behind it, a retest where your side is being absorbed) as much as to take good ones. And test any rule before you risk money on it.</p>')}
<h2>Practising on the desk</h2>
<ol class="steps"><li>Open the desk, pick BTC 15m and start <b>Replay</b> a few days back.</li>
<li>Tick Indicators → <b>Order flow</b> (with <b>Numbers</b> and <b>Absorption marks</b>) and <b>Big trades</b>.</li>
<li>Find a trend and a pause. Press <b>V</b> and drag across the pause. Note the shape and the delta.</li>
<li>Step forward to a break. Mark the trade on the VAH (or VAL) zone with the position tool: entry, stop just past the zone, 3R.</li>
<li>Step through the retest and read the order flow before each candle closes. Log the call with <b>🎯 My calls</b> so your own record builds up.</li>
<li>After 30 or more calls, compare your average with the trainer’s random column. If you beat it over 100 calls, write the rules down exactly and backtest them before trading them.</li></ol>
<p class="muted">R is the amount risked: −0.19R means losing 19 cents per dollar risked, on average. All tests include exchange fees.</p>`,
    keys: ['Volume levels attract price, but no volume or order-flow entry we tested beat random after fees.', 'Use the profile and order flow to skip bad trades as much as to find good ones.', 'Practise in Replay, log your calls, and compare with random before risking money.'],
    quiz: [], practice: 'Do 30 replay calls of the VAH / VAL retest on BTC 15m, logged with 🎯 My calls. Then compare your average R with the trainer’s random column.' },

  // ---------------------------------------------------------------------------------------------------- our strategy: the New York open
  { slug: 'ny-open-plan', track: 'nyo', title: 'The plan on one page', mins: 6, tags: ['Replay', 'Quiz'],
    sum: 'Watch the morning, read it at 08:00 New York, then sell the open, buy the POC, or do nothing. Flat by 14:30.',
    body: `<p>This is our own strategy, built and tested on this desk. It trades <b>Bitcoin</b>, once a day at most, around the <b>New York open</b>.
The idea is simple: by the time New York arrives, the night has already shown its hand. Where the morning traded against <b>yesterday’s high</b>,
and where its <b>volume</b> built up, tell us which way New York is more likely to push.</p>
<h2>The clock</h2>
${table(['Time (New York)', 'UTC in winter', 'UTC in summer', 'What happens'], [
  ['Previous UTC day', '00:00 – 24:00', '00:00 – 24:00', 'Yesterday: its high (<b>PDH</b>), its low (PDL), green or red'],
  ['Morning', '00:00 → 13:00', '00:00 → 12:00', 'We only watch: where price sits against PDH, where the volume builds'],
  ['<b>08:00</b>', '<b>13:00</b>', '<b>12:00</b>', 'The read. SELL at the open, or put the BUY limit in'],
  ['10:30', '15:30', '14:30', 'A BUY limit that has not filled is cancelled'],
  ['14:30', '19:30', '18:30', 'Whatever is left is closed. We never hold overnight']])}
<p class="muted">Summer = US daylight time, the 2nd Sunday of March to the 1st Sunday of November. 08:00 New York is the “New York open” line on the desk’s Sessions indicator.</p>
<h2>The possible reads</h2>
${cards([['▼ SELL day', 'Ranged under yesterday’s high', '<p>Yesterday closed <b>green</b>. The morning pushed up <b>close to PDH</b> (within a quarter of yesterday’s range) but did not hold above it: at 08:00 it is under PDH. Buyers tried and stopped short.</p><p><b>Sell at the 08:00 open.</b></p>', 'no'],
  ['🗂 Accumulation day (recorded)', 'A SELL day after a quiet New York session', '<p>It is a SELL day, but yesterday’s New York session (08:00–17:00 NY) moved <b>under 0.75×</b> its usual high-to-low (the median of the 20 sessions before it), and the morning’s volume profile has a <b>thin top</b>: under 10% of its volume in its top fifth. Price built volume in a tight range: accumulation.</p><p><b>Still sell.</b> The desk records the BUY at the open it points to (faint ACC BUY marks) so we can see if it earns a place.</p>'],
  ['▲ BUY day', 'Broke yesterday’s high and held it', '<p>The morning broke <b>above PDH</b>, is still above it at 08:00, and the morning’s <b>POC</b> (the price with the most volume) sits at or above PDH. The break had real volume behind it.</p><p><b>Buy limit at the POC.</b></p>', 'go'],
  ['No trade', 'Anything else', '<p>Most days. Yesterday red, the morning nowhere near PDH, or a break above PDH with the volume still underneath it. We wait for tomorrow.</p>']])}
${replay('nyosell', '<b>Example</b> · A SELL day, hour by hour (made-up prices)')}
<h2>What a day looks like</h2>
<ol class="steps"><li>After 00:00 UTC, mark yesterday’s high (PDH) and low, and note whether yesterday was green.</li>
<li>Through the morning, watch where price trades against PDH and let the volume profile build (next lesson).</li>
<li>At 07:59 New York, read it: SELL day, BUY day or nothing.</li>
<li>SELL: sell at 08:00, stop 1% above. BUY: limit at the POC until 10:30, stop under PDH (<a href="/learn/ny-open-entries">entries lesson</a>).</li>
<li>Take profit in four steps, move the stop to entry, and be flat by 14:30 New York.</li></ol>
${callout('info', 'Why the New York open?', '<p>08:00 New York is when US traders, news and big orders arrive. The night before is usually quieter. On BTC, a morning that ran into yesterday’s high and failed leaned down into New York (57% of days reached −0.5% before +0.5%, against 51% on a normal day). A morning that broke the high on volume leaned up (63% against 48%). That lean is the whole edge: small, but there.</p>')}`,
    keys: ['Watch 00:00 UTC → 08:00 New York; trade only after the read.', 'SELL: green yesterday, morning ranged under PDH. BUY: broke PDH, POC held above it.', 'One trade a day at most, flat by 14:30 New York.'],
    quiz: [
      { q: 'Yesterday closed green with a high of 60,000. The morning reached 59,900 and is at 59,500 at 07:59 New York. What does the plan do?', o: ['Sell at the 08:00 open', 'Buy limit at the POC', 'No trade'], a: 0, why: 'Green yesterday, the morning got close to PDH and is under it at 08:00: a SELL day.' },
      { q: 'It is December. What time is 08:00 New York in UTC?', o: ['12:00', '13:00', '14:30'], a: 1, why: 'New York is UTC−5 in winter, so 08:00 there is 13:00 UTC. In summer (UTC−4) it is 12:00.' },
      { q: 'A trade from this plan is still open at 14:30 New York. What happens?', o: ['Hold it overnight', 'Close what is left', 'Move the stop to entry and hold'], a: 1, why: 'The plan is a New York session trade. Everything is flat by 14:30 New York.' },
    ],
    practice: 'On the desk, turn on Indicators → 🗽 NY open plan on BTC, replay a morning from 00:00 UTC and write your read at 07:59 New York before the replay pauses at 08:00.' },

  { slug: 'ny-open-volume', track: 'nyo', title: 'Volume: the profile, the POC and busy mornings', mins: 7, tags: ['Replay', 'Quiz'],
    sum: 'Where the morning’s volume sits tells us if a break is real. How much volume it had tells us if the morning means anything.',
    body: `<p>We read volume two ways: <b>where</b> it traded (the volume profile) and <b>how much</b> of it there was (busy or thin morning).</p>
<h2>1 · Where: the morning volume profile</h2>
<p>A normal volume bar tells you <i>when</i> trading happened. A <b>volume profile</b> turns it sideways and tells you <i>at what price</i>. It is drawn as bars on the left of the chart, one per price row.</p>
<ol class="steps"><li>Take the morning only: 00:00 UTC to 08:00 New York.</li>
<li>Split its high-to-low range into <b>50 rows</b>.</li>
<li>For every 1-minute candle, spread its volume evenly over the rows between its low and its high.</li>
<li>The fullest row is the <b>POC</b> (point of control): the price the morning traded most at, the price it agreed on.</li></ol>
<p>On a BUY day the POC is the whole test. Price breaking above yesterday’s high on a few big candles leaves the POC <i>underneath</i>: most traders still bought lower, and the break can fall back. When the POC itself sits <b>at or above PDH</b> (we allow 0.2% under it), the morning traded most of its volume above the old high. That is acceptance, and it is also our entry price.</p>
${replay('nyobuy', '<b>Example</b> · A BUY day: the break above PDH with the volume behind it (made-up prices)')}
${table(['The morning at 07:59 New York', 'POC', 'Read'], [
  ['Broke PDH, still above it', 'At or above PDH', '<b>▲ BUY</b> at the POC'],
  ['Broke PDH, still above it', 'Well under PDH', 'No trade: the break has no volume behind it'],
  ['Pushed close to PDH, back under it, yesterday green', 'Anywhere', '<b>▼ SELL</b> at the open'],
  ['Broke PDH, back under it by 08:00, yesterday green', 'Anywhere', '▼ SELL (a failed break counts as ranging under PDH)']])}
<h2>2 · How much: busy or thin morning</h2>
<p>Add up all the volume traded in the morning and compare it with the average of the <b>20 weekday mornings before it</b>.
Under <b>80%</b> of that average is a <b>thin</b> morning; anything else is normal or busy. A thin morning means few traders took part, so its levels and its POC carry less weight.</p>
${table(['BTC, Jan 2023 – Oct 2026', 'Trades', 'Average a trade', 'At $50 risk'], [
  ['▼ SELL, normal / busy morning', '135', R('+0.15R', 'pos'), '+$7.7 a trade'],
  ['▼ SELL, thin morning', '146', R('0.00R', 'mix'), '$0 a trade']])}
<p>On other coins, BUY trades on thin mornings lost more too. So thin mornings are not a disaster, they are just a coin flip that still costs fees and attention. The desk indicator shows thin-morning trades by default; untick <i>Thin-morning trades too</i> to see the plan without them.
Four to five mornings in ten count as thin: a few huge days pull the average up.</p>
${callout('muted', 'What volume did not do', '<p>We also tested “a thin, quiet morning means New York will range” and “green buying volume into the high means a pump”. Thin mornings did give quieter New York sessions (about 82% of the normal range) but broke the morning box <i>more</i> often, not less. Green volume added nothing. Neither is in the plan.</p>')}`,
    keys: ['The profile shows at what price the morning traded; the fullest row is the POC.', 'A break above PDH counts only if the POC is at or above PDH.', 'Thin morning = under 80% of the last 20 weekday mornings’ average: SELL trades made about nothing on those.'],
    quiz: [
      { q: 'What is the POC?', o: ['The highest price of the morning', 'The price row where the morning traded the most volume', 'The 08:00 New York open price'], a: 1, why: 'Point of control: the fullest row of the volume profile.' },
      { q: 'The morning broke PDH and is above it at 07:59, but the POC is well under PDH. What does the plan do?', o: ['Buy at the open', 'Buy limit at the POC', 'No trade'], a: 2, why: 'The break has no volume behind it: most of the morning still traded under the old high.' },
      { q: 'The morning traded 70% of the average of the last 20 weekday mornings. It is…', o: ['A thin morning', 'A busy morning', 'Normal'], a: 0, why: 'Under 80% of the 20-day average counts as thin.' },
    ],
    practice: 'On the desk, tick Indicators → Volume profile next to the NY open plan, replay five BTC mornings and say where the POC sits against PDH before 08:00.' },

  { slug: 'ny-open-entries', track: 'nyo', title: 'Entries, stops, targets and timeframes', mins: 7, tags: ['Quiz'],
    sum: 'SELL at the open with a 1% stop, BUY a limit at the POC with the stop under PDH. Four take-profits, then flat at 14:30.',
    body: `<h2>The two trades</h2>
${table(['', '▼ SELL', '▲ BUY'], [
  ['Entry', 'Market sell at the 08:00 New York open', 'Buy limit at the morning POC, waiting until 10:30 New York'],
  ['No trade when…', '—', 'the POC is already above price at 08:00, or the limit never fills'],
  ['Stop', '1% above the entry', '0.2% under PDH or the POC, whichever is lower; at least 0.3% under the entry'],
  ['Take profit', 'TP1–TP4 at 1%, 2%, 3%, 4% below', 'TP1–TP4 at 1R, 2R, 3R, 4R above (R = entry − stop)'],
  ['How much closes', 'A third at TP1, half of the rest at TP2, half again at TP3, the rest at TP4', 'The same'],
  ['Stop to entry', 'At TP1', 'As soon as price is +0.5R'],
  ['Time stop', 'Flat at 14:30 New York', 'Flat at 14:30 New York']])}
<h2>Why these entries</h2>
<p><b>SELL at the open, not later.</b> The lean on a SELL day is small and starts right at 08:00. Waiting for a 5-minute CHoCH, a fair value gap or a sweep gave a later, worse price and a tighter stop that fees eat: those versions lost or at best broke even.</p>
<p><b>BUY at the POC, not at the open.</b> Buying the 08:00 open on a BUY day lost money: price is often stretched above the break. The POC is where the morning agreed to trade. When it fills, it is usually in the first half hour (median about 21 minutes), and the stop sits just under the old high, so a fill is cheap and the risk is small.</p>
<p><b>Why stop to entry at TP1 on the SELL, but at +0.5R on the BUY?</b> We tested both. On the SELL, an early move to entry got 72 of 174 trades stopped at entry before they paid, turning +0.08R into −0.05R. On the BUY, the early move protected more than it cost (+0.31R a trade against +0.16R without it).</p>
<h2>The timeframes we use</h2>
${table(['Chart', 'What for'], [
  ['<b>Daily</b> (UTC day)', 'Yesterday’s high (PDH) and low, and whether yesterday closed green'],
  ['<b>1-minute</b>', 'Builds the morning volume profile and POC; the test checks the stop and every target minute by minute'],
  ['<b>5m or 15m</b>', 'The chart to watch the morning on. The desk draws the plan’s trades on 4H or faster'],
  ['<b>1H</b>', 'See the whole morning and the day before on one screen']])}
<h2>Size from the stop</h2>
<p>Pick what you lose if the stop is hit, for example <b>$50</b>. Then size = risk ÷ stop distance (<a href="/learn/position-size">lesson</a>).</p>
${table(['Trade', 'Stop distance', 'Position at $50 risk', 'Margin at 20×'], [
  ['▼ SELL', '1%', '$5,000', '$250'],
  ['▲ BUY, tight', '0.3%', '$16,700', '$833'],
  ['▲ BUY', '0.6%', '$8,300', '$417']])}
<p class="muted">At 20× a liquidation sits roughly 4–5% away, well past these stops. Fees in the test: 0.05% for a market order or stop, 0.02% for a limit or take-profit. On a 0.3% stop the fees of a stopped trade are about a quarter of the risk, which is why we never use a stop tighter than that.</p>`,
    keys: ['SELL: market at 08:00, stop 1%, TP 1/2/3/4%, stop to entry at TP1.', 'BUY: limit at the POC until 10:30, stop under PDH, TP 1–4R, stop to entry at +0.5R.', 'Read on the daily and 1-minute; watch on 5m/15m; size from the stop.'],
    quiz: [
      { q: 'You risk $50 on a SELL with the 1% stop. How big is the position?', o: ['$500', '$5,000', '$50,000'], a: 1, why: '$50 ÷ 1% = $5,000. At 20× that is $250 of margin.' },
      { q: 'A SELL reaches TP1. What do you do?', o: ['Close everything', 'Close a third and move the stop to entry', 'Add to the position'], a: 1, why: 'A third closes at TP1 and the stop moves to entry, so the rest can no longer lose.' },
      { q: 'It is 10:30 New York and the BUY limit at the POC has not filled. What now?', o: ['Buy at market', 'Cancel it: no trade today', 'Move the limit up to price'], a: 1, why: 'No fill by 10:30 means no trade. Chasing the price was the version that lost.' },
    ],
    practice: 'On the desk, use the long / short position tool to draw one SELL and one BUY from the rules above on past BTC days, then turn on the 🗽 NY open plan and compare.' },

  { slug: 'ny-open-tested', track: 'nyo', title: 'What the test says, and practising it', mins: 6, tags: ['Evidence'],
    sum: 'Every BTC weekday from Jan 2023 to Oct 2026 on 1-minute candles, fees in: a small edge, losing stretches, and BTC only.',
    body: `<p>We wrote the rules down before running them, then played every weekday from <b>January 2023 to October 2026</b> (46 months) on Binance BTC 1-minute candles, with fees.
Numbers are in R (the amount risked) and in dollars at <b>$50 risk</b> a trade.</p>
${table(['BTC', 'Trades', 'Won', 'Average', 'Total at $50 risk'], [
  ['▼ SELL', '288', '56%', R('+0.07R', 'pos'), '+$952'],
  ['▲ BUY', '43 (of 121 BUY days; the rest never filled)', '44%', R('+0.31R', 'pos'), '+$657'],
  ['<b>Both</b>', '<b>331</b>', '', R('+0.10R', 'pos'), '<b>+$1,609 ≈ $35 a month</b>']])}
${table(['Year (BTC, both trades)', '2023', '2024', '2025', '2026 (Jan–Oct)'], [['At $50 risk', R('+$931', 'pos'), R('+$17', 'mix'), R('−$223', 'neg'), R('+$884', 'pos')]])}
<p>The worst run from a high to a low was <b>−$695</b> (about 14 times the risk), and <b>17 of the 46 months lost money</b>. Small, real, and bumpy: one bad month says nothing, and one good week says nothing either.</p>
<h2>28 Nov 2026: accumulation days, recorded not traded</h2>
<p>A SELL day after a tight New York session with a thin top on the morning profile (the read came from an ETH day, 23 Nov, that the SELL lost and a buy would have won). Same BTC test, Jan 2023 – 25 Nov 2026, fees in, if those days had bought:</p>
${table(['BTC, $50 risk', 'Old plan', 'With accumulation days'], [['Trades', '337', '337 (34 SELL days buy instead)'], ['Total', R('+34.8R = +$1,740', 'pos'), R('+48.1R = +$2,407', 'pos')], ['2025', R('−$223', 'neg'), R('+$518', 'pos')], ['Worst drop', '−$695', '−$530']])}
<p>On those 34 days the old SELL lost −9.3R and the BUY made +4.0R (53% won); ETH went from +7.7R to +24.5R. But by year on BTC it went +$40, +$353, +$741 and then <b>−$469 in 2026</b>: all 5 accumulation days of 2026 lost the BUY and won the SELL. Backing it with a trend (15m / 1h EMA 50, daily 20-day average) did not fix that and picked no better than chance. So the plan keeps selling those days, and the desk and the auto-trader record the BUY each one points to, to see if it comes back.</p>
<h2>Other coins: this is a BTC plan</h2>
${table(['Coin', 'SELL a trade', 'BUY a trade', 'Both, 46 months'], [
  ['BTC', '+$3.3', '+$15.3', R('+$1,609', 'pos')], ['XRP', '+$1.8', '−$1.4', R('+$389', 'mix')], ['ETH', '−$0.2', '+$6.5', R('+$304', 'mix')], ['SOL', '+$0.2', '+$4.0', R('+$271', 'mix')],
  ['LINK', '+$2.2', '−$8.0', R('+$200', 'mix')], ['BNB', '+$0.2', '−$15.6', R('−$778', 'neg')], ['DOGE', '−$4.0', '−$10.5', R('−$1,473', 'neg')], ['ADA', '−$5.0', '−$10.9', R('−$1,681', 'neg')]])}
<p class="muted">$50 risk a trade, after fees. ETH, SOL and XRP made a little with years that swing hard; the smaller coins lost. Trade it on BTC.</p>
${callout('warn', 'Be honest with yourself about this result', `<p>We tried many versions of these ideas before this one: other times, entries, exits and the mirror reads (broke yesterday’s low → sell, held it → buy). Most lost. When you try enough versions, one or two look good by luck. On coins that were <i>not</i> used to build the rules, the simplest SELL version did not hold up.
That is why we call it a plan to paper-trade first, not a proven edge. Not financial advice.</p>`)}
<h2>Practise it on the desk</h2>
<ol class="steps"><li>Open the desk on <b>BTCUSDT</b>, 5m or 15m. Indicators → <b>🗽 NY open plan</b>.</li>
<li>Every past setup is drawn and played out: <b>NY SELL ✓ / ✗ / BE</b> and <b>NY BUY ✓ / ✗ / BE</b>, with the entry, the stop, the targets and where it closed. Faint circles mark BUY days with no fill.</li>
<li>Hover a mark to read its story: the read, the POC, busy or thin, each take-profit and the result in R and dollars.</li>
<li>The top line adds it all up for the last 30, 90, 180 days or a year at your own risk size, and shows today’s read live.</li>
<li>In replay, the chart pauses at 08:00 New York on a setup day. Decide first, then press play.</li></ol>
${callout('info', 'When we built the indicator', '<p>The last 90 days on Binance BTC (to 28 Nov 2026): 17 SELL trades, 13 won, +10.9R; 3 BUY trades, +4.0R; +$746 at $50 risk. September and October were part of the test above; November was not. The indicator uses the same code the test used, and both give the same 331 trades.</p>')}`,
    keys: ['BTC 2023–2026, fees in: SELL +0.07R × 288, BUY +0.31R × 43, ≈ $35 a month at $50 risk.', 'Losing years and months happen: 2025 lost, worst drop −$695.', 'BTC only; paper-trade it with the desk indicator first.'],
    quiz: [
      { q: 'On which coin did the plan hold up?', o: ['BTC', 'DOGE and ADA', 'Every coin'], a: 0, why: 'BTC made money in 3 of 4 years. ETH, SOL and XRP made a little; BNB, DOGE and ADA lost.' },
    ],
    practice: 'Paper-trade the plan for a month: each weekday at 07:59 New York write your read, then compare with the indicator’s mark and its result.' },

  // ---------------------------------------------------------------------------------------------------- derivatives
  { slug: 'open-interest', track: 'derivs', title: 'Open interest', mins: 5, tags: ['Interactive', 'Quiz'],
    sum: 'How many futures contracts are open — and what it means when it rises or falls with price.',
    body: `<p><b>Open interest (OI)</b> is the number of futures contracts that are open right now. Think of it as how many people are sitting at the
poker table with money on it. OI rises when new positions open and falls when positions close. On its own it has no direction —
read it together with price:</p>
${widget('oi', 'Pick a price direction and an OI direction.')}
<p>A big OI spike during a fast move means a lot of fresh leverage — fuel for the move, and fuel for a squeeze if it turns.</p>`,
    keys: ['OI counts open positions, not direction.', 'Price and OI up together = new money behind the move.', 'Price up with OI down = short covering, often short-lived.'],
    quiz: [
      { q: 'Price falls and OI rises sharply. What is most likely?', o: ['Longs are closing', 'New shorts are opening', 'Shorts are covering'], a: 1, why: 'Falling price with rising OI means fresh positions are opening on the sell side.' },
      { q: 'Price rises while OI falls. What is driving it?', o: ['New buyers with leverage', 'Shorts buying back to close', 'Funding payments'], a: 1, why: 'Positions are closing while price rises: shorts are covering.' },
    ],
    practice: 'Watch the 24h volume read-out on the desk during a fast pump, then compare with OI on your exchange.' },

  { slug: 'funding-rate', track: 'derivs', title: 'Funding rate', mins: 5, tags: ['Interactive', 'Quiz'],
    sum: 'The fee one side of a perpetual pays the other every 8 hours — and a live gauge of which side is crowded.',
    body: `<p>Perpetual futures never expire, so exchanges keep their price near spot with a <b>funding fee</b>, usually every 8 hours.
When funding is <b>positive</b>, longs pay shorts — more people are long. When it is <b>negative</b>, shorts pay longs.</p>
${widget('funding', 'Slide the funding rate and your position size.')}
${table(['Funding', 'Reading'], [['−0.01% to +0.01%', 'Normal: tells you little'], ['±0.05%', 'Elevated: one side is getting expensive to hold'], ['Beyond ±0.1%', 'Extreme: crowded. A sharp move against them can force a cascade']])}`,
    keys: ['Positive = longs pay shorts; negative = shorts pay longs.', 'Extreme funding = a crowded side.', 'Crowded sides are squeeze fuel.'],
    quiz: [
      { q: 'Funding is −0.12%. Who is crowded?', o: ['Longs', 'Shorts', 'Nobody'], a: 1, why: 'Negative funding means shorts pay longs: the short side is crowded.' },
      { q: 'You hold a $2,000 long with funding +0.05% per 8h. What do you pay a day?', o: ['$1', '$3', '$0.30'], a: 1, why: '0.05% × $2,000 = $1 per 8 hours, three times a day = $3.' },
    ],
    practice: 'Next time a coin pumps hard, check its funding. Note whether the crowded side got squeezed in the following hours.' },

  { slug: 'squeezes', track: 'derivs', title: 'Short and long squeezes', mins: 5, tags: ['Interactive', 'Quiz'],
    sum: 'Forced exits feed the move that forced them. Push the price and watch the chain reaction.',
    body: `<p>In a <b>short squeeze</b>, price rises into a crowd of shorts. Their stops and liquidations are market <i>buy</i> orders, which push price
higher, which liquidates the next group — a chain reaction. A <b>long squeeze</b> is the mirror: forced selling that feeds a crash.</p>
${widget('squeeze', 'Press “Push price” — a small push reaches the first cluster, and the forced orders do the rest.')}
<h2>How one forms</h2>
${cards([['Short squeeze', 'Signs to watch', '<ol><li>Funding deeply negative (crowded shorts).</li><li>OI high and rising.</li><li>Price starts rising despite the shorts.</li><li>Retail L/S below ~0.85 while top traders are long.</li></ol>', 'go'],
  ['Long squeeze', 'Signs to watch', '<ol><li>Funding strongly positive (crowded longs).</li><li>OI elevated with leverage.</li><li>A whale deposits tokens to an exchange.</li><li>One big sell starts the long liquidations.</li></ol>', 'no']])}`,
    keys: ['Liquidations are market orders in the move’s direction.', 'Crowded side + rising OI + a push = a squeeze.', 'Squeezes overshoot, then often reverse hard.'],
    quiz: [
      { q: 'In a short squeeze, shorts’ liquidations are…', o: ['Sell orders', 'Buy orders', 'Limit orders resting below price'], a: 1, why: 'Closing a short means buying — forced buying pushes price up further.' },
    ],
    practice: 'Find a coin that gained 50%+ in a day. Replay the hour before the top and look at how fast the last legs moved.' },

  { slug: 'long-short-ratio', track: 'derivs', title: 'Long/short ratios', mins: 5, tags: ['Interactive', 'Quiz'],
    sum: 'Retail vs top traders: when the crowd leans one way and the big money the other, someone is trapped.',
    body: `<p>Exchanges publish how many accounts are long versus short. The useful part is the <b>difference</b> between groups:</p>
<ul><li><b>Retail L/S (accounts)</b> — how many small accounts lean each way. Below 1.0 = more shorts than longs.</li>
<li><b>Top trader L/S (accounts)</b> — the biggest accounts, counted as people.</li>
<li><b>Top trader L/S (positions)</b> — the biggest accounts weighted by money. A $1M long counts more than ten small shorts.</li></ul>
${widget('ls', 'Set the two ratios and read the verdict.')}
${callout('muted', 'Honest note', '<p>We tested L/S ratios as entry filters on pump coins (full Bybit history). None gave a robust edge on its own. Use them to understand who is trapped, not as a trigger.</p>')}`,
    keys: ['Compare retail with top traders; the gap is the signal.', 'Retail short + whales long = squeeze-up risk.', 'Not a trigger on its own.'],
    quiz: [
      { q: 'Retail L/S 0.72, top trader positions 1.7. What setup is that?', o: ['Dump setup', 'Squeeze-up setup', 'No divergence'], a: 1, why: 'Retail crowded short while big money is long — the classic squeeze-up divergence.' },
    ],
    practice: 'Check a coin’s L/S ratios on your exchange before and after a big move. Who was on the wrong side?' },

  { slug: 'oi-vs-spot', track: 'derivs', title: 'Real breakout or leverage trap?', mins: 5, tags: ['Interactive'],
    sum: 'A move with real spot buying has legs. A move made only of futures leverage collapses the moment it turns.',
    body: `<p>A sustainable breakout needs real spot buying. If futures volume and OI explode while spot volume stays flat, the move is pure
leverage — one big candle the other way wipes everyone out.</p>
${widget('oispot', 'Adjust the readings, or load one of the two presets.')}
${table(['Reading', 'Real breakout', 'Leverage trap'], [['Futures vs spot volume', 'Both expanding', 'Futures 10× spot or more'], ['Open interest', 'Rising steadily', 'Exploding (+300%)'], ['Funding', 'Mild', 'Extreme (above 0.1%)'], ['Liquidations', 'Both sides', 'One-sided (shorts only)']])}`,
    keys: ['Compare futures volume with spot volume.', 'Exploding OI + flat spot = leverage trap.', 'Never chase a pump that only shows in futures.'],
    quiz: [], practice: 'For the next pump you see, compare its futures and spot volume before deciding it is “real”.' },

  { slug: 'exchange-flow', track: 'derivs', title: 'Exchange flows and whale wallets', mins: 7, tags: ['Interactive', 'Quiz'],
    sum: 'Tokens leaving exchanges, tokens arriving, and the moment they hit the hot wallet. Follow the money step by step.',
    body: `<p><b>Outflow</b> — tokens withdrawn from exchanges to personal wallets — takes supply off the market. <b>Inflow</b> — tokens deposited — usually
means someone is getting ready to sell. The detail that matters is <i>where</i> on the exchange they land:</p>
<ul><li><b>Deposit address</b> — supply is queued, not yet on sale.</li><li><b>Hot wallet</b> — the exchange swept it in: now it can be sold.</li>
<li><b>Cold wallet</b> — long-term storage, not liquid.</li></ul>
${widget('flow', 'Pick a scenario and step through it.')}
<h2>Router wallets</h2>
<p>A big withdrawal that lands in a wallet and leaves again within hours, back to a near-zero balance, is a <b>pass-through</b>. That wallet
isn’t the holder. Follow the trail to the wallet that keeps the balance — and map all the routes to estimate the whale’s real cost basis.</p>
${callout('info', 'Real example', '<p>On one coin, 15.6M tokens sat in exchange deposit addresses during a squeeze. When they were swept into the hot wallet in nine batches, price fell from $0.80 to $0.54 almost at once.</p>')}`,
    keys: ['Outflow = supply leaving (bullish); inflow = supply arriving (bearish).', 'Deposit address = queued; hot wallet = for sale now.', 'Follow router wallets to the real holder.'],
    quiz: [
      { q: 'A whale’s deposit arrives at an exchange deposit address. Is it for sale yet?', o: ['Yes, immediately', 'Not until it is swept into the hot wallet', 'Never'], a: 1, why: 'Deposits wait in deposit addresses; once swept to the hot wallet they can hit the order book.' },
      { q: 'Wallet A receives a big withdrawal and sends it all onward within hours. Wallet A is…', o: ['The accumulating whale', 'A router — follow the next wallet', 'An exchange hot wallet'], a: 1, why: 'A wallet that empties right away is a pass-through. The holder is further down the trail.' },
    ],
    practice: 'Pick a token, open its explorer’s top-holders list, and find one exchange hot wallet and one cold wallet.' },

  { slug: 'confirmation-chain', track: 'derivs', title: 'The 5-step confirmation chain', mins: 5, tags: ['Interactive'],
    sum: 'One big wallet or one signal is not a thesis. Build the whole chain before you trade.',
    body: `<p>This framework (popular with on-chain traders) refuses to trade on a single clue. Every link must agree:</p>
${widget('chain', 'Tick the links your setup has.')}
<p>The order matters: flows and supply first (is there real buying or selling?), then derivatives (is a crowd trapped?), then the chart
(is there a clean entry with a structural stop?). The chart comes last because it only answers <i>when</i>, not <i>whether</i>.</p>`,
    keys: ['Flow → exchange activity → cost basis → derivatives → structure.', 'The chart answers “when”, the data answers “whether”.', 'Partial chain = smaller size or no trade.'],
    quiz: [], practice: 'Before your next paper trade, write the five links down and mark which ones you actually checked.' },

  { slug: 'reading-coinglass', track: 'derivs', title: 'Reading a derivatives dashboard', mins: 6, tags: ['Reference'],
    sum: 'Futures volume, OI, funding, liquidations, taker volume: what each number means at a glance.',
    body: `${cards([['Futures volume', '24h futures volume', '<p>Huge spikes (+1000%) mean the coin is in play. Compare with spot volume: if futures dwarf spot, the move is leveraged.</p>'],
  ['Open interest', 'Positions open now', '<p>Rising = new money in; falling = positions closing. OI up with flat price = pressure building.</p>'],
  ['Funding', 'Who pays whom', '<p>Normal: −0.01% to +0.01%. Extreme: beyond ±0.05–0.1% — a crowd that can be squeezed.</p>'],
  ['Liquidations', 'Who got wrecked', '<p>Heavy short liquidations = price pumping; heavy long liquidations = price dumping. One-sided means a squeeze.</p>'],
  ['Taker buy/sell', 'Aggressive orders', '<p>Market orders: 52/48 is mild pressure; above 55% one way is strong; near 50/50, no edge.</p>'],
  ['Volume / OI', 'Scalping or conviction?', '<p>High volume on low OI = fast in-and-out trading. Low volume on high OI = positions being held.</p>']])}
<h2>What to check by hand</h2><ul><li>The liquidation heatmap: where are the stop clusters?</li><li>Futures vs spot volume: is the move real or leveraged?</li><li>Taker balance: who is executing aggressively right now?</li></ul>`,
    keys: ['Every number answers one question: who is positioned, and how.', 'Futures/spot ratio separates real moves from leverage.', 'Liquidation maps show where price is drawn.'],
    quiz: [], practice: 'Open a derivatives dashboard for BTC and describe the market in three sentences using these numbers.' },

  { slug: 'when-to-exit', track: 'derivs', title: 'When the reason is gone', mins: 4, tags: ['Quiz'],
    sum: 'Exit when the thing that made you enter stops being true — before the stop does it for you.',
    body: `${cards([['Exit', 'The reason is gone', '<ul><li>OI drops more than ~20% after entry: positions are unwinding, the move is done.</li><li>Funding flips against you mid-trade.</li><li>Exchange flow reverses (big inflow while you are long).</li><li>Structure breaks against you on your entry timeframe.</li></ul>', 'no'],
  ['Hold', 'The reason is intact', '<ul><li>Funding stays on your side.</li><li>OI keeps rising with price: more fuel.</li><li>Flows confirm (outflow for longs, inflow for shorts).</li><li>Price keeps making higher lows (long) or lower highs (short).</li></ul>', 'go']])}
${callout('warn', 'The stop still stays', '<p>These are reasons to leave early, not reasons to move the stop further away. The stop is the plan for when you are wrong and the data didn’t warn you.</p>')}`,
    keys: ['Exit when the entry reason stops being true.', 'Early exits complement the stop; they never replace it.'],
    quiz: [
      { q: 'You are long. OI has fallen 25% since entry while price stalls. What does it suggest?', o: ['More fuel is coming', 'Positions are unwinding — the move may be done', 'Nothing'], a: 1, why: 'Falling OI after entry means positions are closing. The fuel that drove the move is leaving.' },
    ],
    practice: 'On your next three paper trades, write the entry reason in the trade notes and check it again halfway.' },

  // ---------------------------------------------------------------------------------------------------- desk notes (admin)
  { slug: 'pump-short-checklist', track: 'desk', title: 'Manual pump-short checklist', mins: 5, tags: ['Bot'],
    sum: 'The WEAK pump short with the 🎯 sweep, step by step — and why big coins with tight stops are off.',
    body: `${cards([['Tested · pump coins', 'WEAK pump short with the 🎯 sweep', `<ol><li>The bot posts ENTER on a WEAK pump (pump under 40%).</li><li>Mark the 24h high: the top, with liquidity above it.</li>
<li>Wait for a 5m candle to wick above the top and close back below. Allow 2 hours.</li><li>If price closes above and holds for 6 candles, the new high becomes the top. Keep waiting.</li>
<li>Short at the close. If that candle closed more than 10 minutes ago, skip it.</li><li>Stop 8% above entry, never just above the wick. TPs at −5%, −12%, −20%, −30%.</li><li>No sweep in 2 hours: no trade. You will miss some winners.</li></ol>`, 'go'],
  ['Tested · loses after fees', 'Big coins with a tight stop', `<p>BTC, ETH, BNB, DOGE, ADA, AVAX, 15m, Nov 2025 – Nov 2026: short a 15m sweep of a 1H swing high, stop above the sweep, 1–3R target, Bybit fees.</p>
<ol><li>Tight stop (median 0.44%) with 4H + premium filters: <b class="down">−0.19R a trade</b> over 1,045 trades; loses in both halves and on all 6 coins.</li>
<li>Before fees +0.10R. The 0.11% round trip is a quarter of a 0.44% stop: fees cost 0.29R a trade.</li><li>Wider stops (0.6–3%) only reach break-even; the 4H/1H version loses (−0.26R).</li></ol>`, 'no']])}
<p class="muted">Pump coins wick through tight stops: in our tests every stop tighter than 8% lost money on them. No big-coin signals until a version passes this test.</p>`,
    keys: ['Sweep of the 24h top + close back below, within 2 hours.', '8% stop, TPs −5/−12/−20/−30%.', 'Big coins + tight stop: fees eat the edge.'],
    quiz: [], practice: 'Use the 🎯 toggle in /autopump; replay recent WEAK signals on the desk and mark where the sweep came.' },

  { slug: 'bard-12-nov', track: 'desk', title: 'BARD, 12 Nov 2026', mins: 4, tags: ['Replay', 'Bot'],
    sum: 'The WEAK pump short that stopped us for −$62 — and where the sweep rule would have entered instead.',
    body: `<p>Bybit perp, 5-minute candles, 17:00–19:30 UTC. The bot shorted this WEAK pump at ENTER and got stopped for −$62.
Replay it to see where the sweep rule would have shorted instead, and why a tight SMC stop would also have been hit.</p>
${replay('bard')}
<p class="muted">Candles: Bybit BARDUSDT perpetual, 5m, 12 Nov 2026 17:00–19:30 UTC.</p>`,
    keys: ['ENTER below a fresh high with no sweep = late longs still have fuel.', 'The sweep short’s 8% stop survived; a tight stop didn’t.'], quiz: [], practice: '' },

  { slug: 'mubarak-sep-21', track: 'desk', title: 'MUBARAK, 21–22 Sep 2026', mins: 5, tags: ['Replay', 'Bot'],
    sum: 'One exhaustion short caught the real top (+$5.39); the re-detected one shorted into a BOS (−$16.68).',
    body: `<p>A real exhaustion short showing how CHoCH and BOS played out after a pump-and-dump. Trade #767 caught the top. Trade #771 shorted the same
pump two hours later, after the crowd had left, into a confirmed BOS. This case led to the OI &gt; 25% hard floor for exhaustion.</p>
${replay('mubarak', 'Invented candles drawn to the levels in the trade notes — the shape, not the exchange data.')}
${cards([['#767 · won', 'Why it worked', '<ul><li>Real pump top: OI +30.3%, funding 0.179%, price +63.7%.</li><li>All five exhaustion axes confirmed: crowd positioned, pump extreme.</li><li>Shorted at the peak, before any higher lows.</li></ul>', 'go'],
  ['#771 · lost', 'Why it failed', '<ul><li>Stale: the same pump re-detected 2h later with positioning unwound.</li><li>OI only 15.4%, funding only 0.051%.</li><li>Structure bullish: higher lows + CHoCH above 0.057. Shorting a confirmed BOS is countertrend.</li></ul>', 'no']])}
${callout('info', 'Rule', '<p>If price makes higher lows and has broken the last swing high, the structure is bullish. Don’t short it unless the crowd is still positioned (OI &gt; 25%).</p>')}`,
    keys: ['Same pump, different crowd: re-detections need fresh positioning.', 'OI > 25% hard floor (ae9401e).'], quiz: [], practice: '' },

  { slug: 'bot-test-results', track: 'desk', title: 'Sweep rule: live and replay results', mins: 3, tags: ['Evidence', 'Bot'],
    sum: 'The 🎯 sweep entry on WEAK pumps: live, November real trades and both replay periods.',
    body: `${table(['Setup', 'Market and period', 'Result'], [
  ['🎯 Sweep-and-reclaim short, 8% stop, WEAK pumps', 'Live auto shorts since 10 Oct', R('−$78 → +$90', 'pos')],
  ['Same', 'November real trades (BARD, INIT, EDGE, CAP, FLUID …)', R('−$173.51 → +$116.70', 'pos')],
  ['Same', 'Replay Jun–Oct / Dec–May (fewer trades, better entries)', R('+$596 → +$453 / +$353 → +$218', 'mix')],
  ['Same, stop just above the sweep wick', 'Pump coin replay', R('+$93 / −$36', 'mix')],
  ['Sweep entry on STRONG / PERFECT or switch shorts', 'Pump coin replay', R('worse in both periods', 'neg')]])}
<p class="muted">The gain comes from a better entry price, not more trades. About 2 of every 3 WEAK winners never sweep the top (148 of 224 in Jun–Oct, 222 of 309 in Dec–May), so the rule skips them; it also skips about 4 in 10 losers. On the trades it takes: −$91 → +$453 (Jun–Oct), −$584 → +$218 (Dec–May).</p>`,
    keys: ['Better entries, fewer trades.', 'Live and November results improved; replay total is lower.'], quiz: [], practice: '' },

  { slug: 'early-signal-notes', track: 'desk', title: 'Early signal notes (Sep 2026)', mins: 3, tags: ['Bot'],
    sum: 'What the first months of on-chain signals seemed to show. Small samples — kept for the record, not as rules.',
    body: `${callout('warn', 'Read with care', '<p>These came from the first few hundred signals in Sep 2026. Several were not confirmed by later out-of-sample tests (see the research notes). They are here as history.</p>')}
<ul><li>Best setup then: score 80+ short alerts during 12–18 UTC with funding aligned (87.5% on a small sample).</li>
<li>Score 70+ shorts: +$23,408 simulated in 1–4h exits (6 trades, $2K × 20×); score 70+ longs: −$4,604 in 1–4h but +$15,890 in 4–12h.</li>
<li>Hold time: 0–15 min holds 29% win rate; 45–90 min 83%; manual closes after ~20 min averaged +$14.</li>
<li>What hurt: 20× leverage (max-loss hits, −$27 average), funding against the direction (~30%), longs at 00–06 UTC (40%).</li></ul>`,
    keys: ['Small samples; superseded by later research.'], quiz: [], practice: '' },
];

const BY = Object.fromEntries(LESSONS.map(l => [l.slug, l]));
const visible = who => LESSONS.filter(l => !TRACKS.find(t => t.key === l.track).admin || (who && who.admin));
const trackOf = k => TRACKS.find(t => t.key === k);
const tagIcon = { Replay: 'rotate-ccw', Interactive: 'mouse-pointer-click', Quiz: 'circle-check', Drills: 'crosshair', Evidence: 'chart-column', Reference: 'book-open', Bot: 'shield', Simulator: 'target' };
const tagHtml = tags => tags.map(t => `<span class="ltag">${icon(tagIcon[t] || 'circle', 'i-3')}${t}</span>`).join('');
const head = `<link rel="stylesheet" href="${asset('learn.css')}">`;
const script = `<script src="${asset('learn.js')}" defer></script>`;
const cpScript = `<script src="${asset('cpat.js')}" defer></script>`;   // the pattern engine, before learn.js, on candle-pattern lessons

function learnIndex(who, nonce) {
  const list = visible(who), tracks = TRACKS.filter(t => !t.admin || (who && who.admin));
  const nInteractive = list.filter(l => l.tags.some(t => t === 'Interactive' || t === 'Replay' || t === 'Drills' || t === 'Simulator')).length;
  const order = list.map(l => l.slug).join(',');
  let n = 0;
  const body = `${navbar(who)}
<main class="lx-main"><div class="aurora" aria-hidden="true"><i class="a1"></i><i class="a2"></i></div><div class="dots-bg" aria-hidden="true"></div>
<section class="lx-hero wrap">
  <p class="announce">${icon('graduation-cap', 'i-35')} ReplayDesk Academy · free</p>
  <h1 class="display">Learn to read the chart.<br><span class="text-brand">Then prove it on replay.</span></h1>
  <p class="lx-intro">${list.length} short lessons on candles, candlestick patterns, structure, smart money concepts, volume profile and order flow, and the derivatives data behind every move. Watch each setup form candle by candle, play with the numbers, answer a quick check — then practise it on real charts.</p>
  <div class="lx-cta">${btn('/learn/' + list[0].slug, `${icon('play')} <span>Start the course</span>`, 'btn-primary btn-lg btn-pill glow-btn').replace('<a ', `<a data-continue="${order}" `)}${btn(who ? '/app' : '/signup', `${icon('chart-candlestick')} ${who ? 'Open the desk' : 'Practise free'}`, 'btn-glass btn-lg btn-pill')}</div>
  <dl class="lx-stats"><div><dt>Lessons</dt><dd data-all-prog="${order}">${list.length} lessons</dd></div><div><dt>Interactive</dt><dd>${nInteractive} with replays or tools</dd></div><div><dt>Practice</dt><dd>8 drills · 2 chart trainers</dd></div><div><dt>Price</dt><dd>Free</dd></div></dl>
</section>
${tracks.map((t, ti) => { const ls = list.filter(l => l.track === t.key); return `
<section class="lx-track wrap" id="${t.key}">
  <header class="lx-thead"><span class="lx-ti">${icon(t.icon, 'i-5')}</span><div><p class="eyebrow">Track ${ti + 1}${t.admin ? ' · admin only' : ''}</p><h2>${t.title}</h2><p class="t2">${t.blurb}</p></div>
    <div class="lx-tprog"><div class="lx-bar" data-track-prog="${ls.map(l => l.slug).join(',')}"><i></i></div><span class="muted mono" data-n>${ls.length} lessons</span></div></header>
  <div class="lx-cards">${ls.map(l => `<a class="lcard spot" href="/learn/${l.slug}" data-slug="${l.slug}"><span class="lnum mono">${String(++n).padStart(2, '0')}</span>
    <span class="lcheck" aria-hidden="true">${icon('check', 'i-35')}</span><b>${esc(l.title)}</b><p>${esc(l.sum)}</p><span class="lmeta">${l.mins} min${tagHtml(l.tags)}</span></a>`).join('')}</div>
</section>`; }).join('')}
<section class="wrap lx-foot"><p class="muted">Education only — not financial advice. Lesson charts use invented candles unless they say otherwise. Progress is saved in this browser.</p></section>
</main>${footer()}`;
  return page({ title: 'Academy', description: 'Free interactive lessons: candles, market structure, smart money concepts, open interest, funding and on-chain flows — practised on replay.', body, nonce, head, scripts: [script], bodyClass: 'lx-body' });
}

function learnLesson(who, nonce, slug) {
  const l = BY[slug];
  if (!l) return null;
  const t = trackOf(l.track);
  if (t.admin && !(who && who.admin)) return null;
  const list = visible(who), i = list.indexOf(l), prev = list[i - 1], next = list[i + 1];
  const inTrack = list.filter(x => x.track === l.track), num = i + 1;
  const quiz = l.quiz && l.quiz.length ? `<section class="lx-quiz"><h2>${icon('circle-check', 'i-5')} Quick check</h2><div data-quiz><script type="application/json">${JSON.stringify(l.quiz).replace(/</g, '\\u003c')}</script></div></section>` : '';
  const practice = l.practice ? `<section class="lx-practice spot"><div><p class="eyebrow">Practise it</p><p>${esc(l.practice)}</p></div>${btn(who ? '/app' : '/signup', `${icon('play')} ${who ? 'Open the desk' : 'Try it free'}`, 'btn-primary btn-pill')}</section>` : '';
  const side = `<nav class="lx-side" aria-label="${esc(t.title)} lessons"><a class="lx-back" href="/learn#${t.key}">${icon('arrow-left', 'i-35')} Academy</a>
<p class="eyebrow">${esc(t.title)}</p><ol>${inTrack.map(x => `<li><a href="/learn/${x.slug}" data-slug="${x.slug}"${x === l ? ' aria-current="page"' : ''}><span class="dot">${icon('check', 'i-3')}</span>${esc(x.title)}</a></li>`).join('')}</ol></nav>`;
  const body = `${navbar(who)}
<main class="lx-main lx-page"><div class="bg-grid" aria-hidden="true"></div>
<div class="wrap lx-layout">
  <details class="lx-mnav"><summary>${icon('book-open', 'i-4')} ${esc(t.title)} · lesson ${inTrack.indexOf(l) + 1} of ${inTrack.length}</summary>${side}</details>
  <aside class="lx-aside">${side}</aside>
  <article class="lx-article">
    <p class="eyebrow">${esc(t.title)} · Lesson ${num}${t.admin ? ' · admin only' : ''}</p>
    <h1>${esc(l.title)}</h1>
    <p class="lx-sum">${esc(l.sum)}</p>
    <div class="lx-meta"><span>${icon('clock', 'i-35')} ${l.mins} min</span>${tagHtml(l.tags)}</div>
    <div class="lx-prose">${l.body}</div>
    ${l.keys && l.keys.length ? `<section class="lx-keys"><h2>${icon('sparkles', 'i-5')} Key points</h2><ul>${l.keys.map(k => `<li>${esc(k)}</li>`).join('')}</ul></section>` : ''}
    ${quiz}
    <div class="lx-done"><button type="button" class="btn btn-secondary" data-mark>${icon('check', 'i-4')} <span>Mark as complete</span></button></div>
    ${practice}
    <nav class="lx-pn" aria-label="Lessons">${prev ? `<a href="/learn/${prev.slug}" class="lx-pn-p"><span>${icon('arrow-left', 'i-35')} Previous</span><b>${esc(prev.title)}</b></a>` : '<span></span>'}
      ${next ? `<a href="/learn/${next.slug}" class="lx-pn-n"><span>Next ${icon('arrow-right', 'i-35')}</span><b>${esc(next.title)}</b></a>` : `<a href="/learn" class="lx-pn-n"><span>Done ${icon('arrow-right', 'i-35')}</span><b>Back to the Academy</b></a>`}</nav>
    <p class="lx-legal muted">Education only — not financial advice.</p>
  </article>
</div></main>${footer()}`;
  return page({ title: l.title, description: l.sum, body, nonce, head, scripts: l.track === 'candles' ? [cpScript, script] : [script], bodyClass: 'lx-body', bodyData: { 'lx-slug': l.slug }, noindex: !!t.admin });
}

const canSee = (who, slug) => { const l = BY[slug]; return !!l && (!trackOf(l.track).admin || !!(who && who.admin)); };

module.exports = { learnIndex, learnLesson, canSee, LESSONS, TRACKS };
