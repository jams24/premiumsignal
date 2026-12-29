// ReplayDesk pages, as HTML strings. Anything that came from a visitor goes through esc().
const { SITE, esc, logo, LOGO_SVG, btn, page, navbar, footer, themeBtn, asset, icon } = require('./html');
const { landing } = require('./home');

const UPDATED = '16 November 2026';
const contact = () => process.env.CONTACT_EMAIL
  ? `email us at <a href="mailto:${esc(process.env.CONTACT_EMAIL)}">${esc(process.env.CONTACT_EMAIL)}</a>`
  : 'reply to any email we have sent you';


// ---------------------------------------------------------------- long-form pages
function contentPage(who, nonce, { eyebrow, title, intro, updated, html, description }) {
  const body = `${navbar(who)}
<main class="content"><div class="bg-grid"></div>
<article class="wrap wrap-md">
  ${eyebrow ? `<p class="eyebrow" style="margin:0">${eyebrow}</p>` : ''}
  <h1>${title}</h1>
  ${intro ? `<p class="intro">${intro}</p>` : ''}
  ${updated ? `<p class="updated">Last updated ${updated}</p>` : ''}
  <div class="prose">${html}</div>
</article></main>
${footer()}`;
  return page({ title, description, body, nonce });
}

// Plain-English starting text. Have it reviewed before a wide public launch.
const LEGAL = {
  terms: () => ({ eyebrow: 'Legal', title: 'Terms of use', updated: UPDATED, intro: 'These terms cover your use of ReplayDesk. By creating an account you agree to them.', html: `
<h2>What ReplayDesk is</h2><p>ReplayDesk is an education and practice tool: chart replay, paper (simulated) trading and learning guides. It does not place real orders,
hold your money, or connect to your exchange account. See the <a href="/risk">risk disclosure</a>.</p>
<h2>Your account</h2><ul><li>Give a real email address and keep your password to yourself. You are responsible for what happens under your account.</li>
<li>One person per account. You must be old enough to agree to these terms where you live.</li><li>You can stop using ReplayDesk at any time and ask us to delete your account.</li></ul>
<h2>Fair use</h2><ul><li>Don't try to break, overload, scrape or reverse-engineer the service, or get around its limits.</li>
<li>Don't use it to mislead others, for example by showing paper results as real trading results.</li></ul><p>We can suspend accounts that break these rules.</p>
<h2>Free plan and changes</h2><p>ReplayDesk is free during the beta. We may add paid plans later and will say so before anything you use today changes. Features can change or be removed as the product grows.</p>
<h2>No warranty</h2><p>The service is provided as it is. We work to keep it running and the data correct, but we can't promise it will always be available or error-free.
To the extent the law allows, we are not liable for losses from using ReplayDesk, including trading decisions you make elsewhere.</p>
<h2>Changes to these terms</h2><p>If we change these terms we will update the date above, and tell you by email for important changes.</p>
<h2>Contact</h2><p>Questions? ${contact()}.</p>` }),
  privacy: () => ({ eyebrow: 'Legal', title: 'Privacy', updated: UPDATED, intro: 'We keep as little about you as we can, and we never sell it.', html: `
<h2>What we store</h2><ul>
<li><strong>Account:</strong> your name, email address, whether it is confirmed, and a hashed password (we never see the password itself).
If you sign in with Google: your Google account id, name, email and profile picture link.</li>
<li><strong>Sessions:</strong> a sign-in record with the time, your IP address and browser type, so you can stay signed in and we can spot abuse.</li>
<li><strong>Practice data:</strong> your paper trades, drawings and settings, once those features are live.</li></ul>
<h2>What we don't store</h2><p>No exchange API keys, no card details, no wallet addresses. Chart candles load in your browser straight from the exchanges' public market data.</p>
<h2>Cookies</h2><p>One sign-in cookie, needed for your account to work. Your desk settings (watchlist, drawings, indicators, price alerts, light/dark) are saved in your browser and on your account, so they follow you to your other devices. No advertising or tracking cookies.</p>
<h2>Services we use</h2><ul><li>Hosting and database providers, to run the site and store the data above.</li><li>An email provider, to send confirmation and password-reset emails.</li>
<li>Google, only if you choose “Continue with Google”.</li></ul>
<h2>Keeping and deleting</h2><p>We keep your data while your account is open. To delete your account and its data, ${contact()}.</p>` }),
  risk: () => ({ eyebrow: 'Legal', title: 'Risk disclosure', updated: UPDATED, intro: 'ReplayDesk is a place to practise. Please read this before you treat anything you see here as a reason to trade real money.', html: `
<h2>Not financial advice</h2><p>Nothing on ReplayDesk is financial, investment, tax or legal advice, and nothing here is a recommendation to buy or sell anything.
The guides explain how traders describe price action; they do not say any method makes money. We are not licensed advisers.</p>
<h2>Paper results are not real results</h2><ul>
<li>Paper trades have no real slippage, partial fills, outages, exchange fees beyond what we model, or emotions. Real results are usually worse.</li>
<li>Replaying the past is not the same as trading the future. A setup that worked on old charts can stop working.</li>
<li>Practising many trades quickly can make a method look better than it is. Small samples are noisy.</li></ul>
<h2>Crypto and leverage</h2><p>Crypto prices can move very fast, and perpetual futures with leverage can lose your whole margin in minutes. Liquidation, funding
payments and exchange failures are real risks. Only trade money you can afford to lose.</p>
<h2>Market data</h2><p>Candles come from the exchanges' public market data. They can contain gaps or errors, and we cannot promise they are complete or exact.</p>` }),
};

// ---------------------------------------------------------------- auth pages
const POINTS = ['Replay any Binance or Bybit perpetual from any date', 'Paper trades with stops, take-profits and leverage', 'Smart money concepts drawn as the candles print', 'Free guides, from market structure to risk'];
function miniCandles() {
  const c = [[40, 62, 46, 58], [58, 70, 52, 66], [66, 74, 60, 62], [62, 66, 48, 50], [50, 58, 40, 55], [55, 78, 54, 76], [76, 90, 72, 86], [86, 92, 74, 78], [78, 96, 77, 94], [94, 108, 90, 104], [104, 110, 92, 96], [96, 118, 95, 116]];
  return `<svg viewBox="0 0 300 130" class="mini-candles" aria-hidden="true">${c.map(([o, h, l, cl], i) => {
    const x = 12 + i * 24, y = v => 125 - v, col = cl >= o ? 'var(--up)' : 'var(--down)';
    return `<line x1="${x}" x2="${x}" y1="${y(h)}" y2="${y(l)}" stroke="${col}" stroke-width="1.5"/><rect x="${x - 6}" width="12" y="${y(Math.max(o, cl))}" height="${Math.max(2, Math.abs(cl - o))}" rx="2" fill="${col}"/>`;
  }).join('')}</svg>`;
}
// the aside's replay card: site.js plays a scripted replay in it (candles print, liquidity swept, CHoCH, paper long to target);
// without JavaScript, or with reduced motion, the static candles stay
function replayCard() {
  return `<div class="ra" data-ra aria-hidden="true">
  <div class="ra-head"><span class="ra-sym"><b>BTCUSDT</b><em>Perp · 5m</em></span><span class="ra-live"><i></i>Replay</span></div>
  <div class="ra-stage"><svg class="ra-chart" viewBox="0 0 440 200" data-ra-svg><g transform="translate(34 18) scale(1.25)">${miniCandles().replace(/^<svg[^>]*>|<\/svg>$/g, '')}</g></svg>
  <div class="ra-toast" data-ra-toast></div></div>
  <div class="ra-foot"><span data-ra-clock>21 Nov · 02:40</span><div class="ra-bar"><i data-ra-bar></i></div><span class="ra-speed">4×</span></div>
</div>`;
}
function authShell(nonce, { title, sub, inner, foot, pageTitle }) {
  const body = `<div class="auth">
<div class="auth-col"><div class="aurora auth-col-glow" aria-hidden="true"><i class="a1"></i><i class="a2"></i></div>
  <div class="auth-top"><a href="/" aria-label="${SITE.name} home">${logo()}</a>${themeBtn()}</div>
  <main class="auth-main"><h1>${title}</h1>${sub ? `<p class="auth-sub">${sub}</p>` : ''}<div class="auth-body">${inner}</div>${foot ? `<div class="auth-foot">${foot}</div>` : ''}</main>
  <p class="auth-note">Paper trading and education only. Not financial advice.</p>
</div>
<aside class="auth-aside"><div class="aurora" aria-hidden="true"><i class="a1"></i><i class="a2"></i></div><div class="bg-grid"></div><div class="auth-aside-in">
  <p class="eyebrow" style="margin:0">ReplayDesk</p>
  <h2><span class="text-gradient">Practice on the past.</span><br><span class="text-brand">Trade the future better.</span></h2>
  <ul class="auth-points">${POINTS.map(p => `<li>${icon('circle-check', 'i-5')}${p}</li>`).join('')}</ul>
  ${replayCard()}
</div></aside></div>`;
  // moving between sign-in / sign-up / forgot: the right-hand panel stays put (no second entrance animation)
  const head = `<script nonce="${nonce}">try{var n=+sessionStorage.getItem('rd-auth-nav');sessionStorage.removeItem('rd-auth-nav');if(n&&Date.now()-n<4000)document.documentElement.classList.add('auth-nav');}catch(e){}
addEventListener('pageswap',function(e){var v=e.viewTransition,f=function(){},u='';if(!v)return;v.ready.catch(f);v.finished.catch(f);v.updateCallbackDone.catch(f);try{u=new URL(e.activation.entry.url).pathname;}catch(x){}if(['/signin','/signup','/forgot','/reset','/check-email'].indexOf(u)<0)v.skipTransition();});</script><style>@view-transition{navigation:auto}@media (prefers-reduced-motion:reduce){@view-transition{navigation:none}}</style>`;
  return page({ title: pageTitle || title, body, nonce, noindex: false, head, bodyClass: 'auth-page' });
}
const field = ({ label, name, type = 'text', auto, placeholder = '', aside = '', hint = '', minlen, value = '', max }) => `<div class="field">
<div class="field-top"><label for="f-${name}">${label}</label>${aside}</div>
<div class="input-wrap"><input class="input${type === 'password' ? ' has-eye' : ''}" id="f-${name}" name="${name}" type="${type}"${auto ? ` autocomplete="${auto}"` : ''}
 placeholder="${esc(placeholder)}" value="${esc(value)}"${minlen ? ` data-minlen="${minlen}"` : ''}${max ? ` maxlength="${max}"` : ''}${type === 'email' || type === 'password' ? ' required' : ''} autocapitalize="off" spellcheck="false">
${type === 'password' ? `<button type="button" class="eye" data-eye aria-label="Show password">${icon('eye')}</button>` : ''}</div>
${auto === 'new-password' && minlen ? '<div class="pw-meter" data-pw-meter aria-hidden="true"><i></i><i></i><i></i><i></i></div>' : ''}
${hint ? `<p class="hint" data-text="${esc(hint)}" aria-live="polite">${esc(hint)}</p>` : ''}</div>`;
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
const google = (next, label) => `<a class="btn btn-secondary btn-lg btn-block" href="/auth/google?next=${encodeURIComponent(next)}">
<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.65l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.84 14.11A6.6 6.6 0 0 1 5.5 12c0-.73.13-1.44.34-2.11V7.05H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.95l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.05l3.66 2.84c.87-2.6 3.3-4.51 6.16-4.51z"/></svg>
${label}</a><div class="divider">or</div>`;
const alertSlot = (tone, html) => `<div data-alert${html ? ` class="alert alert-${tone}"` : ' hidden'}>${html || ''}</div>`;

const ERRORS = {
  google: 'Google sign-in didn’t finish. Try again, or use your email.',
  verify: 'That confirmation link has expired or was already used. Sign in to get a new one.',
  banned: 'This account is suspended.',
  closed: 'New accounts are paused right now, so Google can’t create one. Try again later.',
};
function signin(nonce, { next, googleOn, error, reset, verified }) {
  const msg = reset ? alertSlot('up', 'Password changed. Sign in with the new one.') : verified ? alertSlot('up', 'Email confirmed. Sign in to continue.')
    : error && ERRORS[error] ? alertSlot('down', ERRORS[error]) : alertSlot();
  return authShell(nonce, {
    title: 'Welcome back', sub: 'Sign in to your desk.',
    inner: `${msg}${googleOn ? google(next, 'Continue with Google') : ''}
<form data-form="signin" novalidate>${hidden('next', next)}
${field({ label: 'Email', name: 'email', type: 'email', auto: 'email', placeholder: 'you@example.com' })}
${field({ label: 'Password', name: 'password', type: 'password', auto: 'current-password', aside: '<a href="/forgot">Forgot?</a>' })}
<div class="form-actions"><button type="submit" class="btn btn-primary btn-lg btn-block">Sign in ${icon('arrow-right')}</button></div></form>
<div class="divider">or</div>
<a class="btn btn-secondary btn-lg btn-block" href="/admin">${icon('shield')} Admin sign-in</a>`,
    foot: `New here? <a class="link" href="/signup${next !== '/app' ? `?next=${encodeURIComponent(next)}` : ''}">Create a free account</a>`,
    pageTitle: 'Sign in',
  });
}
function signup(nonce, { next, googleOn, open, confirm }) {
  if (!open) return authShell(nonce, { title: 'Sign-ups open soon', sub: 'ReplayDesk is getting ready for its first traders.',
    inner: `<div class="center-card"><span class="badge-ico">${icon('sparkles', 'i-6')}</span><p class="t2" style="margin-top:16px">New accounts aren't open yet. Meanwhile, the free guides are being written.</p>
<div style="margin-top:16px">${btn('/learn', 'See the guides', 'btn-secondary')}</div></div>`, foot: `Already have an account? <a class="link" href="/signin">Sign in</a>`, pageTitle: 'Sign up' });
  return authShell(nonce, {
    title: 'Create your free account', sub: confirm ? 'Replay, paper trade and learn. No card needed.' : 'Replay, paper trade and learn. No card, and you’re in the desk in seconds.',
    inner: `${alertSlot()}${googleOn ? google(next, 'Sign up with Google') : ''}
<form data-form="signup" novalidate>${hidden('next', next)}
${field({ label: 'Name', name: 'name', auto: 'name', placeholder: 'What should we call you?', max: 60 })}
${field({ label: 'Email', name: 'email', type: 'email', auto: 'email', placeholder: 'you@example.com' })}
${field({ label: 'Password', name: 'password', type: 'password', auto: 'new-password', hint: 'At least 8 characters. A short sentence works well.', minlen: 8 })}
<div class="form-actions"><button type="submit" class="btn btn-primary btn-lg btn-block">Create free account ${icon('arrow-right')}</button></div>
<p class="fine">By creating an account you agree to the <a href="/terms">Terms</a> and the <a href="/risk">Risk disclosure</a>. Paper trading only.</p></form>`,
    foot: `Already have an account? <a class="link" href="/signin${next !== '/app' ? `?next=${encodeURIComponent(next)}` : ''}">Sign in</a>`,
    pageTitle: 'Sign up',
  });
}
function checkEmail(nonce, { email, next }) {
  return authShell(nonce, {
    title: 'Check your inbox', sub: 'One click and you’re in.',
    inner: `<div class="center-card"><span class="badge-ico badge-float">${icon('mail-check', 'i-6')}</span>
<p class="t2" style="margin-top:16px;font-size:15px">We sent a confirmation link to</p><p style="margin-top:4px;font-weight:500;overflow-wrap:anywhere">${esc(email || 'your email')}</p>
<p class="muted" style="margin-top:16px;font-size:13.5px">Open it on this device to land straight in the desk. Nothing in the inbox? Check spam, or:</p>
<button type="button" class="btn btn-secondary" style="margin-top:16px" data-resend data-email="${esc(email)}" data-next="${esc(next)}"${email ? '' : ' disabled'}>Send it again</button></div>`,
    foot: `Wrong address? <a class="link" href="/signup">Start again</a>`, pageTitle: 'Check your email',
  });
}
function forgot(nonce, { open }) {
  return authShell(nonce, {
    title: 'Reset your password', sub: 'We’ll email you a link to choose a new one.',
    inner: open ? `${alertSlot()}<form data-form="forgot" novalidate>${field({ label: 'Email', name: 'email', type: 'email', auto: 'email', placeholder: 'you@example.com' })}
<div class="form-actions"><button type="submit" class="btn btn-primary btn-lg btn-block">Send reset link</button></div></form>`
      : alertSlot('pri', 'Password reset by email isn’t switched on yet.'),
    foot: `Remembered it? <a class="link" href="/signin">Sign in</a>`, pageTitle: 'Forgot password',
  });
}
function reset(nonce, { token }) {
  return authShell(nonce, {
    title: 'Choose a new password', sub: 'You’ll sign in with it next.',
    inner: token ? `${alertSlot()}<form data-form="reset" novalidate>${hidden('token', token)}
${field({ label: 'New password', name: 'password', type: 'password', auto: 'new-password', hint: 'At least 8 characters.', minlen: 8 })}
${field({ label: 'Repeat it', name: 'password2', type: 'password', auto: 'new-password' })}
<div class="form-actions"><button type="submit" class="btn btn-primary btn-lg btn-block">Set new password</button></div></form>`
      : `${alertSlot('down', 'This reset link is missing its token.')}<a class="link" href="/forgot">Ask for a new link</a>`,
    pageTitle: 'Reset password',
  });
}

// ---------------------------------------------------------------- signed-in pages
function initials(s) { return String(s || '').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(x => x[0].toUpperCase()).join('') || '?'; }
function appbar(who, section) {
  const u = who.user;
  const name = u ? (u.name || 'Trader') : 'Admin';
  const sub = u ? u.email : 'Signed in with the dashboard key';
  const av = u && u.image ? `<img src="${esc(u.image)}" alt="" referrerpolicy="no-referrer">` : esc(initials(u ? u.name || u.email : 'A D'));
  return `<header class="appbar">
<a href="/" aria-label="${SITE.name} home">${LOGO_SVG(28, 'ab')}</a>
<nav class="crumbs">${section === 'Desk' ? '<b>Desk</b>' : `<a href="/app">Desk</a><i>/</i><b>${esc(section)}</b>`}</nav>
<div class="appbar-right">${themeBtn()}
<div class="umenu" data-umenu><button type="button" class="avatar" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu">${av}</button>
<div class="menu" role="menu" hidden><div class="menu-who"><b>${esc(name)}</b><span>${esc(sub)}</span></div>
<div class="menu-items">${u ? `<a role="menuitem" href="/account">${icon('settings')} Account</a>` : ''}
${who.admin ? `<a role="menuitem" href="/admin">${icon('shield')} Admin</a><a role="menuitem" href="/app#real">${icon('zap')} Live trading</a><a role="menuitem" href="/dashboard/classic">${icon('history')} Classic dashboard</a>` : ''}
<button type="button" role="menuitem" data-signout>${icon('log-out')} Sign out</button></div></div></div>
</div></header>`;
}
const appPage = (who, nonce, section, main, title) => page({ title: title || section, nonce, noindex: true, body: `<div class="app">${appbar(who, section)}${main}</div>` });

const { desk } = require('./desk');   // the trading terminal at /app

const fmtDate = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtTime = d => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
function account(who, nonce) {
  const u = who.user;
  const methods = [u.hasPassword && 'Email and password', u.google && 'Google'].filter(Boolean).join(' · ') || '—';
  const rows = [
    ['Name', esc(u.name || '—')],
    ['Email', `${esc(u.email)} ${u.emailVerified ? '<span class="chip chip-up" style="margin-left:6px;font-size:11px">Confirmed</span>' : '<span class="chip chip-warn" style="margin-left:6px;font-size:11px">Not confirmed</span>'}`],
    ['Sign-in', methods],
    ['Plan', `<span style="text-transform:capitalize">${esc(u.plan)}</span>${u.plan === 'free' ? ' (beta)' : ''}`],
    ['Member since', fmtDate(u.createdAt)],
  ];
  return appPage(who, nonce, 'Account', `<main class="app-main narrow"><h1>Account</h1>
<dl class="dl">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
${u.hasPassword ? '<p class="t2" style="margin-top:20px;font-size:14px">Want a new password? <a class="link" href="/forgot">Send a reset link</a>.</p>' : ''}
<p class="muted" style="margin-top:8px;font-size:13px">More settings (name, password, delete account) are on the way.</p></main>`);
}

/** /admin, /dashboard or /dashboard/classic without an admin session: the dashboard key first (a saved key signs in by itself), or the admin account. */
function dashboardGate(nonce, { who, googleOn, next = '/dashboard' }) {
  const signedInNotAdmin = who && !who.admin;
  // the hidden "admin" user name lets the browser's password manager save the key for this page and fill it in next time
  return authShell(nonce, {
    title: next === '/admin' ? 'Admin sign-in' : next === '/dashboard/classic' ? 'Classic dashboard' : 'Live trading', sub: 'Admin only. Enter your dashboard key.',
    inner: `${signedInNotAdmin ? alertSlot('pri', `You’re signed in as <b>${esc(who.user ? who.user.email : '')}</b>, which isn’t an admin account. Enter the dashboard key, or <a class="link" href="/app">go to your desk</a>.`) : alertSlot()}
<p data-autokey hidden class="alert alert-pri">Signing you in with the dashboard key saved on this device…</p>
<form data-form="key" novalidate><input type="text" name="username" value="admin" autocomplete="username" hidden>
${field({ label: 'Dashboard key', name: 'key', type: 'password', auto: 'current-password', placeholder: 'Your dashboard key', hint: 'Let your browser save it: next time it fills it in for you.' })}
<div class="form-actions"><button type="submit" class="btn btn-primary btn-lg btn-block">${icon('key-round')} Open admin</button></div></form>
${signedInNotAdmin ? '' : `<div class="divider">or use the admin account</div>
${googleOn ? google(next, 'Continue with Google') : ''}
<form data-form="signin" novalidate>${hidden('next', next)}
${field({ label: 'Admin email', name: 'email', type: 'email', auto: 'email', placeholder: 'you@example.com' })}
${field({ label: 'Password', name: 'password', type: 'password', auto: 'current-password' })}
<div class="form-actions"><button type="submit" class="btn btn-secondary btn-lg btn-block">Sign in ${icon('arrow-right')}</button></div></form>`}`,
    foot: `Not the admin? <a class="link" href="${signedInNotAdmin ? '/app' : '/signin'}">${signedInNotAdmin ? 'Your desk' : 'Normal sign-in'}</a>`,
    pageTitle: next === '/admin' ? 'Admin sign-in' : 'Dashboard sign-in',
  });
}

const notFound = (who, nonce) => contentPage(who, nonce, { title: 'Page not found', intro: 'That page doesn’t exist (yet).', html: `<p><a href="/">Back to the home page</a></p>` });

module.exports = { landing, contentPage, LEGAL, signin, signup, checkEmail, forgot, reset, desk, account, dashboardGate, notFound };
