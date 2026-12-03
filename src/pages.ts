import { html } from './http';
import { createVad } from './vad';

/**
 * Customer and staff pages. Plain HTML + one external script each (the CSP blocks inline
 * scripts). All server text is inserted with textContent, never innerHTML.
 *
 * Design language taken from soltee.gr: warm cream surfaces, black type, one orange accent,
 * square corners, 1px hairlines instead of shadows, uppercase headings, generous 20/30/50 spacing.
 * Contrast against cream #FFFCF2 (WCAG):
 *   light: text #000 20.5:1 · secondary #66645c 5.8:1 · cream on black (primary buttons) 20.5:1 ·
 *          black on orange #FF6B30 7.4:1 (orange is only ever a fill behind black text, never text
 *          on cream: 2.8:1) · hairlines #E8E5DB are decorative; controls use black borders ·
 *          ok #1d6b37 6.4:1 · danger #a8261d 6.9:1 · warn #8a4f00 6.4:1
 *   dark:  the site's black sections: cream text on #000, secondary #b5b2a8 8.9:1, orange 7.4:1.
 * Fonts: Inter (headings) and Nunito Sans (body) when installed, else the system font. They are
 * not loaded from Google: the CSP allows only 'self', and it would send guests' IPs to Google.
 * Sizes are in rem so they follow the browser text size (and iOS Dynamic Type in Safari).
 */
const STYLE = `
:root{color-scheme:light dark;--bg:#FFFCF2;--card:#FFFCF2;--alt:#FAF6E9;--text:#000;--text2:#66645c;--line:#E8E5DB;--border:#000;
--accent:#000;--on-accent:#FFFCF2;--orange:#FF6B30;--soft:#FAF6E9;--track:#E8E5DB;--ok:#1d6b37;--danger:#a8261d;--danger-soft:#fbe7e5;
--warn:#8a4f00;--warn-soft:#fff0e6;--deco:#97958D;
--head:"Inter","Helvetica Neue",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
--body:"Nunito Sans",system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#000;--alt:#111;--text:#FFFCF2;--text2:#b5b2a8;--line:#2a2925;--border:#FFFCF2;
--accent:#FFFCF2;--on-accent:#000;--soft:#1a1916;--track:#2a2925;--ok:#6fd08c;--danger:#ff8f85;--danger-soft:#3d1d1a;
--warn:#FF6B30;--warn-soft:#2a1a12;--deco:#97958D}}
@media (prefers-contrast:more){:root{--text2:var(--text);--line:var(--border)}}
html{font-size:100%;-webkit-text-size-adjust:100%}
*{box-sizing:border-box}
body{margin:0;font-family:var(--body);font-size:1rem;line-height:1.5;color:var(--text);background:var(--bg);
padding:0 max(20px,env(safe-area-inset-right)) 0 max(20px,env(safe-area-inset-left))}
.wrap{max-width:760px;margin:0 auto}
h1,h2,h3{font-family:var(--head);text-transform:uppercase;letter-spacing:0;font-weight:500}
h1{font-size:2.375rem;line-height:1.15;margin:0;font-weight:400}h2{font-size:1.375rem;line-height:1.45;margin:0 0 .75rem}
h3{font-size:1.375rem;line-height:1.45;margin:3.125rem 0 1.25rem;scroll-margin-top:5rem}
p{margin:.625rem 0}
.muted{color:var(--text2)}.small{font-size:.875rem;line-height:1.43}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
button,.chip{font:inherit;font-size:1rem;line-height:1.5;min-height:48px;min-width:48px;padding:.75rem 1.25rem;border-radius:0;border:1px solid var(--border);
background:var(--card);color:var(--text);cursor:pointer;touch-action:manipulation;transition:background .15s,color .15s,border-color .15s}
button:active{transform:translateY(1px)}
button:disabled{opacity:.4;cursor:not-allowed}
button.primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent);padding:.9375rem 1.5625rem}
button.danger{color:var(--danger);border-color:var(--danger);background:transparent}
button.danger.solid{background:var(--danger);color:var(--bg)}
button.quiet{border-color:transparent;background:transparent;color:var(--text);text-decoration:underline;text-underline-offset:4px;padding-inline:.5rem}
button[aria-pressed="true"]{background:var(--orange);border-color:var(--orange);color:#000}
button.wide{width:100%}
:focus-visible{outline:3px solid var(--text);outline-offset:3px}
.row{display:flex;flex-wrap:wrap;gap:.625rem;align-items:center}
.card{background:var(--card);border:1px solid var(--line);border-radius:0;padding:1.5rem;margin:1.25rem 0}
.banner{background:var(--danger-soft);color:var(--danger);border:1px solid var(--danger);border-left-width:4px;padding:.9375rem 1.25rem;border-radius:0;font-weight:600}
.banner.info{background:var(--warn-soft);color:var(--warn);border-color:var(--orange)}
.msg:empty,.live:empty{display:none}
.msg{color:var(--danger);font-weight:600;margin:.25rem 0 .625rem}
.live{color:var(--text2);margin:.25rem 0 .625rem}
.note{font-style:italic;color:var(--text2)}
.tag{display:inline-block;font-family:var(--head);font-size:.75rem;font-weight:500;text-transform:uppercase;padding:.25rem .625rem;border-radius:0;background:var(--track);color:var(--text)}
.tag.warn{background:var(--orange);color:#000}.tag.ok{background:var(--track);color:var(--ok)}
/* customer */
[hidden]{display:none!important}
body.locked{overflow:hidden}
.top{display:flex;justify-content:space-between;align-items:flex-end;gap:1.25rem;padding:max(30px,env(safe-area-inset-top)) 0 1.25rem;border-bottom:1px solid var(--line)}
.table-chip{font-family:var(--head);font-size:.875rem;font-weight:500;text-transform:uppercase;background:var(--orange);color:#000;padding:.5rem .9375rem;border-radius:0;white-space:nowrap}
details.privacy{margin:.9375rem 0}
.cats{position:sticky;top:0;z-index:2;display:flex;gap:0;overflow-x:auto;padding:0 20px;margin:0 -20px;background:var(--bg);
border-bottom:1px solid var(--line);scrollbar-width:none}
.cats::-webkit-scrollbar{display:none}
.cats a{flex:none;display:inline-flex;align-items:center;min-height:52px;padding:0 1.25rem;border-bottom:2px solid transparent;
color:var(--text);text-decoration:none;font-family:var(--head);font-size:.875rem;font-weight:500;text-transform:uppercase;white-space:nowrap}
.cats a:first-child{padding-left:0}
.cats a:hover,.cats a:focus-visible{border-bottom-color:var(--orange)}
.menu-group{background:transparent;border-top:1px solid var(--text);padding:0}
button.item{display:flex;width:100%;justify-content:space-between;align-items:flex-start;gap:1.25rem;text-align:left;min-height:64px;padding:1.25rem 0;
border:0;border-bottom:1px solid var(--line);border-radius:0;background:transparent}
button.item:hover{background:var(--alt)}
button.item:last-child{border-bottom:0}
button.item:disabled{opacity:1;cursor:default}button.item:disabled .item-name{color:var(--text2)}
.item-text{flex:1;min-width:0}.item-name{font-weight:700;font-size:1.125rem;line-height:1.45}
.item-text .muted.small{display:inline-block;margin-top:.25rem}
.item-price{white-space:nowrap;color:var(--text);font-family:var(--head);font-weight:500;font-size:1.0625rem}
.lines{list-style:none;margin:0;padding:0;border-top:1px solid var(--text)}
.line{padding:1.25rem 0;border-bottom:1px solid var(--line)}.line:last-child{border-bottom:0}
.line-main{display:flex;justify-content:space-between;gap:1.25rem;font-weight:700}
.line-price{white-space:nowrap;font-family:var(--head);font-weight:500}
details.privacy summary{min-height:32px;font-weight:400;color:var(--text2);text-decoration:underline;text-underline-offset:4px;text-decoration-color:var(--deco)}details.privacy p{margin:.5rem 0 0}
button.line-edit{display:flex;width:100%;justify-content:space-between;gap:1.25rem;border:0;background:transparent;padding:0;min-height:32px;text-align:left;font-weight:700;color:inherit}
button.line-edit .chev{color:var(--text2);font-weight:400;margin-left:.375rem}
.cancel-row{margin-top:.625rem}.cancel-row p{margin:0 0 .625rem}.cancel-row .foot-row>button{flex:1;min-height:52px}
.line-acts{display:flex;flex-wrap:wrap;gap:.625rem;align-items:center;margin-top:.75rem}
.stepper{display:inline-flex;align-items:center;border:1px solid var(--border);border-radius:0;overflow:hidden;flex:none}
.stepper button{border:0;border-radius:0;font-size:1.25rem;font-weight:400;min-width:48px;padding:0;background:transparent}
.stepper output{min-width:2.5rem;text-align:center;font-family:var(--head);font-weight:500}
.opt-group{margin:0 0 1.875rem}.opt-group>p{margin:0 0 .75rem;font-family:var(--head);font-size:.875rem;font-weight:500;text-transform:uppercase}
.choices{display:flex;flex-wrap:wrap;gap:.625rem}
button.choice{display:inline-flex;align-items:center;gap:.5rem;text-align:left}
.tick{display:inline-block;min-width:1ch;font-weight:700}
.cprice{color:inherit;opacity:.75;font-weight:400}
details.more{border-top:1px solid var(--line);margin-top:.625rem;padding-top:.625rem}
details.more summary{color:var(--text);font-family:var(--head);font-size:.875rem;font-weight:500;text-transform:uppercase}
details.more[open] summary{margin-bottom:1.25rem}
.total{display:flex;justify-content:space-between;align-items:baseline;font-family:var(--head);text-transform:uppercase;font-size:1.375rem;font-weight:500;margin:0 0 .9375rem}
.foot-row{display:flex;gap:.625rem;align-items:center}
.foot-row>button.primary{flex:1;min-height:56px}
button.need{background:var(--warn-soft);color:var(--text);border:1px dashed var(--orange);font-weight:700}
.status-msg{font-family:var(--head);font-size:1.375rem;line-height:1.45;font-weight:500;margin:.25rem 0 1.25rem}
.dock{position:sticky;bottom:0;z-index:3;margin:1.875rem -20px 0;padding:.9375rem 20px max(15px,env(safe-area-inset-bottom));
background:var(--alt);border-top:1px solid var(--line)}
.dock-row{display:flex;gap:.625rem}
.dock-row>button{flex:1;min-height:56px}
#rec{font-family:var(--head);font-size:.9375rem;font-weight:500;text-transform:uppercase}
#rec.recording{background:var(--danger);border-color:var(--danger);color:var(--bg)}
#cart{background:var(--card)}
#cart.attention{background:var(--orange);border-color:var(--orange);color:#000;font-weight:700}
.level{height:4px;background:var(--track);border-radius:0;overflow:hidden;margin:.625rem 0}
.level>div{height:100%;width:0;background:var(--deco);transition:width 60ms linear}.level>div.on{background:var(--orange)}
/* bottom sheet: one at a time */
.scrim{position:fixed;inset:0;z-index:10;background:rgba(0,0,0,.4)}
.sheet{position:fixed;left:0;right:0;bottom:0;z-index:11;max-width:640px;margin:0 auto;max-height:88vh;max-height:88dvh;display:flex;flex-direction:column;
background:var(--card);color:var(--text);border-radius:0;border-top:4px solid var(--orange);transform:translateY(100%);transition:transform .22s ease-out}
.sheet.open{transform:none}.sheet.dragging{transition:none}
.sheet-head{position:relative;display:flex;align-items:center;gap:.625rem;padding:1.5rem max(20px,env(safe-area-inset-right)) .9375rem max(20px,env(safe-area-inset-left));touch-action:none}
.grab{position:absolute;top:8px;left:50%;width:40px;height:3px;margin-left:-20px;border-radius:0;background:var(--deco)}
.sheet-head h2{flex:1;margin:0;font-size:1.375rem;line-height:1.3}
button.close{border-color:var(--line);background:transparent;border-radius:100px;font-weight:400}
.sheet-body{flex:1;overflow:auto;overscroll-behavior:contain;padding:.25rem max(20px,env(safe-area-inset-right)) 1.25rem max(20px,env(safe-area-inset-left))}
.sheet-msg{padding:0 20px}
.sheet-foot{padding:.9375rem max(20px,env(safe-area-inset-right)) max(15px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left));background:var(--alt);border-top:1px solid var(--line)}
/* staff */
.staff-top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:1.25rem;padding:max(30px,env(safe-area-inset-top)) 0 1.25rem;border-bottom:1px solid var(--line);margin-bottom:1.25rem}
.switch{display:inline-flex;align-items:center;gap:.625rem;min-height:48px;font-weight:600;cursor:pointer}
.switch input{appearance:none;-webkit-appearance:none;width:52px;height:30px;border-radius:100px;background:var(--track);border:1px solid var(--border);
position:relative;margin:0;cursor:pointer;flex:none}
.switch input::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:var(--text);transition:left .15s}
.switch input:checked{background:var(--orange);border-color:var(--orange)}.switch input:checked::after{left:25px;background:#000}
.pill{display:inline-flex;align-items:center;gap:.4rem;font-weight:600}
.pill.on{color:var(--ok)}.pill.off{color:var(--danger)}
.section-title{display:flex;align-items:baseline;gap:.625rem;margin:3.125rem 0 1.25rem}
.section-title h2{margin:0}
.grid{display:grid;gap:1.875rem;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr))}
.grid .card{margin:0}
.order.new{border:1px solid var(--line);border-top:4px solid var(--orange);background:var(--alt)}
.order-head{display:flex;justify-content:space-between;align-items:baseline;gap:.625rem}
.order .table{font-family:var(--head);font-size:1.75rem;line-height:1.3;font-weight:500;text-transform:uppercase}
.order .lines{border-top:1px solid var(--line)}
.order .lines li{padding:.625rem 0;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;gap:1.25rem}
.order .lines li:last-child{border-bottom:0}
.order .actions{display:flex;flex-wrap:wrap;gap:.625rem;margin-top:1.25rem}
.order .actions .primary{flex:1 1 10rem;min-height:56px;font-size:1.0625rem}
details summary{min-height:48px;display:flex;align-items:center;cursor:pointer;font-weight:600}
@media (min-width:768px){h1{font-size:3rem}h3,h2,.sheet-head h2,.status-msg,.total{font-size:1.75rem}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}button:active{transform:none}}
`;

const HEAD = (title: string) =>
  `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
  `<meta name="theme-color" content="#FFFCF2" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">` +
  `<title>${title}</title><style>${STYLE}</style>`;

export function customerPage(transcriptDays = 30): Response {
  return html(`<!doctype html><html lang="el"><head>${HEAD('Παραγγελία')}</head><body>
<div id="page"><div class="wrap">
<header class="top"><h1>Παραγγελία</h1><span id="table" class="table-chip"></span></header>
<details class="privacy muted small"><summary>Η φωνή σας στέλνεται σε υπηρεσία τεχνητής νοημοσύνης · Περισσότερα</summary><p>Με τη φωνητική παραγγελία, η ηχογράφηση στέλνεται σε υπηρεσία τεχνητής νοημοσύνης για να γραφτεί η παραγγελία και δεν αποθηκεύεται. Το κείμενο το βλέπει το προσωπικό και διαγράφεται σε ${transcriptDays} ημέρες. Μην αναφέρετε προσωπικά στοιχεία.</p></details>
<p id="closed" class="banner" hidden>Το κατάστημα δεν δέχεται παραγγελίες αυτή τη στιγμή.</p>
<nav id="cats" class="cats" aria-label="Κατηγορίες μενού"></nav>
<main><h2 class="vh">Μενού</h2><div id="menu"></div></main>
<div class="dock">
<div id="listen" hidden><span class="muted">Σας ακούμε… σταματά μόνο του όταν τελειώσετε.</span><div class="level" aria-hidden="true"><div id="levelbar"></div></div></div>
<p id="msg" class="msg" role="alert"></p><p id="live" class="live" aria-hidden="true"></p>
<div class="dock-row"><button id="cart" hidden></button><button id="rec" class="primary"><span aria-hidden="true">🎤</span> Παραγγελία με φωνή</button></div>
</div>
</div></div>
<div id="sr" class="vh" role="status" aria-live="polite"></div>
<div id="scrim" class="scrim" hidden></div>
<section id="sheet" class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" hidden>
<div id="sheet-head" class="sheet-head"><span class="grab" aria-hidden="true"></span><h2 id="sheet-title" tabindex="-1"></h2>
<button id="sheet-close" class="close" aria-label="Κλείσιμο">✕</button></div>
<div id="sheet-body" class="sheet-body"></div>
<p id="sheet-msg" class="msg sheet-msg" role="alert"></p>
<div id="sheet-foot" class="sheet-foot"></div>
</section>
<script src="/static/customer.js"></script></body></html>`);
}

export function errorPage(): Response {
  return html(`<!doctype html><html lang="el"><head>${HEAD('Σφάλμα')}</head>
<body><div class="wrap"><header class="top"><h1>Ο κωδικός δεν ισχύει</h1></header><p>Ζητήστε βοήθεια από το προσωπικό.</p></div></body></html>`, 401);
}

export function staffPage(): Response {
  return html(`<!doctype html><html lang="el"><head>${HEAD('Παραγγελίες καταστήματος')}</head><body><div class="wrap" style="max-width:1200px">
<header class="staff-top"><h1>Παραγγελίες</h1>
<div class="row"><span id="online" class="pill" role="status"></span>
<label class="switch"><input type="checkbox" id="accepting" role="switch"> Δεχόμαστε παραγγελίες</label></div></header>
<p class="banner info small">Μόνο για τοπική δοκιμή: δεν υπάρχει ακόμη έλεγχος πρόσβασης προσωπικού.</p>
<div id="startbox" class="card"><button id="start" class="primary wide" style="min-height:56px;font-size:1.15rem">Έναρξη βάρδιας</button>
<p class="muted small">Ενεργοποιεί τον ήχο ειδοποίησης και ανοίγει τις παραγγελίες. Αφήστε αυτή τη σελίδα ανοιχτή.</p></div>
<p id="offline" class="banner" role="alert" hidden>Χωρίς σύνδεση – οι παραγγελίες δεν φτάνουν</p>
<p id="msg" class="msg" role="alert"></p>
<div class="section-title"><h2>Νέες</h2><span id="new-count" class="tag warn">0</span></div><div id="new" class="grid"></div>
<div class="section-title"><h2>Σε εξέλιξη</h2><span id="accepted-count" class="tag">0</span></div><div id="accepted" class="grid"></div>
<details><summary>Νωρίτερα (<span id="earlier-count">0</span>)</summary><div id="earlier" class="grid"></div></details>
</div><script src="/static/staff.js"></script></body></html>`);
}

export const CUSTOMER_JS = `
// End-of-speech detector, the same code as src/vad.ts (tested in test/vad.test.ts).
var __name = (f) => f;
const createVad = ${createVad.toString()};
const VAD_FRAME_MS = 50;
// Screens: the menu, plus one bottom sheet at a time: item, order, question (a choice for one
// detail), status. Nothing else.
const parts = location.pathname.split('/');
const TOKEN = parts[2] + '.' + new URLSearchParams(location.search).get('k');
const H = { 'X-Table-Token': TOKEN };
let draft = null, recorder = null, busy = false, voiceFailures = 0, menuById = {}, ordering = false;
let menuSig = null, lastSpoken = null, liveTimer = null, idemKey = null, order = null, uid = 0;
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const eur = (c) => (c / 100).toFixed(2).replace('.', ',') + ' €';
const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const openDraft = () => draft && draft.status === 'open' && draft.lines.length > 0;
const chosen = (l, name) => { const v = l.options[name]; return v == null ? [] : Array.isArray(v) ? v : [v]; };
$('table').textContent = 'Τραπέζι ' + parts[2];
async function api(method, path, body, extra) {
  const opts = { method, headers: Object.assign({}, H, extra || {}) };
  if (body instanceof FormData) opts.body = body; else if (body) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(path, opts); const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((j.error && j.error.message) || 'Σφάλμα'); e.data = j.error || {}; e.status = r.status; throw e; }
  return j;
}
// Errors: the alert region of whatever is on top (sheet or page). Progress and confirmations:
// a short visible line in the bottom bar plus a polite announcement outside both.
function say(text) { $('sheet-msg').textContent = sheetKind ? text || '' : ''; $('msg').textContent = sheetKind ? '' : text || ''; }
function note(text) {
  $('live').textContent = text || ''; $('sr').textContent = text || ''; clearTimeout(liveTimer);
  if (text) liveTimer = setTimeout(() => { $('live').textContent = ''; $('sr').textContent = ''; }, 4000);
}
// Voice: something was heard but not matched to the menu. Show what we heard and ask again.
function notFoundText(nf) { return nf.map((x) => '«' + x + '»').join(', ') + ' δεν είναι στο μενού ή δεν σας καταλάβαμε σωστά. Δοκιμάστε ξανά.'; }
function heardText(d) {
  const nf = d.not_found || [];
  return 'Ακούσαμε: «' + d.heard + '». ' + (nf.length ? notFoundText(nf) : 'Δεν σας καταλάβαμε σωστά ή δεν είναι στο μενού. Δοκιμάστε ξανά.');
}
function showError(e) { note(''); say(e.message); if (e.data && e.data.draft) { draft = e.data.draft; refresh(); } }
function setRec(state) {
  busy = state === 'busy';
  const b = $('rec'); const label = { idle: ['🎤', 'Παραγγελία με φωνή'], recording: ['⏹', 'Τέλος'], busy: ['⏳', 'Μια στιγμή…'] }[state];
  const ico = el('span', label[0]); ico.setAttribute('aria-hidden', 'true');
  b.replaceChildren(ico, ' ' + label[1]); b.classList.toggle('recording', state === 'recording');
  b.disabled = busy || (state === 'idle' && (!ordering || voiceFailures >= 2));
}

// ---------- Bottom sheet ----------
let sheetKind = null, sheetFill = null, opener = null, dragY = null;
const sheet = $('sheet'), page = $('page');
function openSheet(kind, title, build) {
  if (!sheetKind) opener = document.activeElement;
  sheetKind = kind; sheetFill = () => fill(title, build); sheet.dataset.kind = kind;
  $('sheet-msg').textContent = ''; fill(title, build); $('sheet-body').scrollTop = 0;
  sheet.hidden = false; $('scrim').hidden = false; page.inert = true; page.setAttribute('aria-hidden', 'true'); document.body.classList.add('locked');
  requestAnimationFrame(() => sheet.classList.add('open'));
  $('sheet-title').focus();
}
// Rebuilds the open sheet in place, keeping scroll position and the focused control.
function fill(title, build) {
  const a = document.activeElement; const k = a && sheet.contains(a) && a.dataset ? a.dataset.k : null;
  const body = $('sheet-body'), foot = $('sheet-foot'); const top = body.scrollTop;
  $('sheet-title').textContent = title; body.replaceChildren(); foot.replaceChildren();
  build(body, foot); foot.hidden = !foot.childNodes.length; body.scrollTop = top;
  if (k) { const n = sheet.querySelector('[data-k="' + CSS.escape(k) + '"]'); if (n) n.focus(); }
}
function closeSheet() {
  if (!sheetKind) return; sheetKind = null; sheetFill = null; delete sheet.dataset.kind;
  sheet.classList.remove('open'); sheet.style.transform = ''; sheet.hidden = true; $('scrim').hidden = true;
  page.inert = false; page.removeAttribute('aria-hidden'); document.body.classList.remove('locked');
  if (opener && document.contains(opener)) opener.focus(); opener = null;
  updateBar();
}
$('sheet-close').onclick = closeSheet; $('scrim').onclick = closeSheet;
document.addEventListener('keydown', (e) => {
  if (!sheetKind) return;
  if (e.key === 'Escape') { e.preventDefault(); closeSheet(); return; }
  if (e.key !== 'Tab') return;
  const f = [...sheet.querySelectorAll('button:not([disabled]),summary,[href]')].filter((x) => x.offsetParent !== null);
  if (!f.length) return; const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === $('sheet-title'))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
// Swipe down on the sheet's header to close it.
const head = $('sheet-head');
head.addEventListener('touchstart', (e) => { dragY = e.touches[0].clientY; sheet.classList.add('dragging'); }, { passive: true });
head.addEventListener('touchmove', (e) => { if (dragY == null || reduced()) return; sheet.style.transform = 'translateY(' + Math.max(0, e.touches[0].clientY - dragY) + 'px)'; }, { passive: true });
head.addEventListener('touchend', (e) => {
  if (dragY == null) return; const dy = e.changedTouches[0].clientY - dragY; dragY = null;
  sheet.classList.remove('dragging'); sheet.style.transform = ''; if (dy > 70) closeSheet();
});

// ---------- Shared pieces ----------
// A group of choice buttons. selected: list of keys. Single choice replaces; a single optional
// choice can be tapped again to clear it.
function choiceGroup(title, choices, opt) {
  const g = el('div', null, 'opt-group'); g.setAttribute('role', 'group');
  const t = el('p', title + (opt.multi ? ' · πολλές επιλογές' : '')); t.id = 'g' + (++uid); g.setAttribute('aria-labelledby', t.id); g.append(t);
  const row = el('div', null, 'choices');
  for (const c of choices) {
    const on = opt.selected.includes(c.key);
    const b = el('button', null, 'choice'); b.dataset.k = opt.k + '|' + c.key; b.setAttribute('aria-pressed', on ? 'true' : 'false');
    const tick = el('span', on ? '✓' : '', 'tick'); tick.setAttribute('aria-hidden', 'true');
    b.append(tick, el('span', c.label)); if (c.price) b.append(el('span', (c.plus ? '+' : '') + eur(c.price), 'cprice'));
    b.onclick = () => {
      const next = opt.multi ? (on ? opt.selected.filter((x) => x !== c.key) : opt.selected.concat([c.key])) : (on && !opt.required ? [] : [c.key]);
      opt.onChange(next);
    };
    row.append(b);
  }
  g.append(row); return g;
}
function stepper(name, qty, set) {
  const st = el('div', null, 'stepper'); st.setAttribute('role', 'group'); st.setAttribute('aria-label', 'Ποσότητα: ' + name);
  const minus = el('button', '−'); minus.dataset.k = 'qty-' + name + '-'; minus.setAttribute('aria-label', 'Ένα λιγότερο'); minus.disabled = qty <= 1; minus.onclick = () => set(qty - 1);
  const q = el('output', String(qty)); q.setAttribute('aria-live', 'polite');
  const plus = el('button', '+'); plus.dataset.k = 'qty-' + name + '+'; plus.setAttribute('aria-label', 'Ένα ακόμη'); plus.disabled = qty >= 20; plus.onclick = () => set(qty + 1);
  st.append(minus, q, plus); return st;
}
// Cancel: one clear button, then one in-place question, so it's easy but never accidental.
function confirmRow(asking, k, label, question, setAsking, doIt) {
  const row = el('div', null, 'cancel-row');
  if (!asking) { const c = el('button', label, 'danger wide'); c.dataset.k = k; c.onclick = () => setAsking(true); row.append(c); return row; }
  row.append(el('p', question, 'small'));
  const btns = el('div', null, 'foot-row');
  const no = el('button', 'Όχι'); no.dataset.k = k + '-no'; no.onclick = () => setAsking(false);
  const yes = el('button', 'Ναι, ακύρωση', 'danger solid'); yes.dataset.k = k + '-yes'; yes.onclick = doIt;
  btns.append(no, yes); row.append(btns); return row;
}
const optChoices = (o) => o.values.map((v) => ({ key: v, label: v, price: o.prices[v] || 0, plus: true }));
const varChoices = (it) => it.variants.map((v) => ({ key: v.id, label: v.name, price: v.price_cents }));

// ---------- Menu ----------
function fromPrice(it) {
  const ps = it.variants.map((v) => v.price_cents); const min = Math.min.apply(null, ps);
  return (new Set(ps).size > 1 ? 'από ' : '') + eur(min);
}
async function loadMenu() {
  const m = await api('GET', '/api/menu'); ordering = m.ordering_open;
  $('closed').hidden = m.ordering_open; if (!recorder && !busy) setRec('idle');
  // Rebuild only when something changed, so a refresh never moves buttons under a finger.
  const sig = JSON.stringify(m); if (sig === menuSig) return; menuSig = sig;
  menuById = {}; for (const it of m.items) menuById[it.id] = it;
  const box = $('menu'), nav = $('cats'); box.replaceChildren(); nav.replaceChildren();
  const cats = m.categories.concat(m.items.some((it) => !it.category) ? [null] : []);
  cats.forEach((cat, i) => {
    const items = m.items.filter((it) => it.category === cat); if (!items.length) return;
    const id = 'cat-' + i; const h = el('h3', cat || 'Άλλα'); h.id = id; box.append(h);
    const a = el('a', cat || 'Άλλα'); a.href = '#' + id; nav.append(a);
    const group = el('div', null, 'menu-group');
    for (const it of items) {
      const b = el('button', null, 'item'); const t = el('span', null, 'item-text'); t.append(el('span', it.name, 'item-name'));
      if (it.description) { t.append(el('br')); t.append(el('span', it.description, 'muted small')); }
      b.append(t);
      if (!it.available) { b.disabled = true; b.append(el('span', 'Εξαντλήθηκε', 'tag')); }
      else { b.append(el('span', fromPrice(it), 'item-price')); b.onclick = () => tapItem(it.id); }
      group.append(b);
    }
    box.append(group);
  });
  if (sheetFill && (sheetKind === 'item' || sheetKind === 'order')) sheetFill();
  updateBar();
}

// ---------- Item sheet (add, or change the extras of a line) ----------
function tapItem(id) {
  const it = menuById[id];
  // Nothing required to choose: add in one tap (optional extras stay reachable from the order, "Αλλαγή").
  if (ordering && it.variants.length === 1 && !it.options.some((o) => o.required)) { addItem(it, it.variants[0].id, 1, {}); return; }
  itemSheet(id, null);
}
function itemSheet(id, line) {
  const base = menuById[id];
  const st = { variant: line ? line.variant_id : base.variants.length === 1 ? base.variants[0].id : null, qty: line ? line.qty : 1, opts: {} };
  for (const o of base.options) st.opts[o.name] = line ? chosen(line, o.name).slice() : [];
  let more = line ? base.options.some((o) => !o.required && st.opts[o.name].length) : false;
  const redraw = () => sheetFill && sheetFill();
  openSheet('item', base.name, (body, foot) => {
    const it = menuById[id] || base;
    if (!line && it.description) body.append(el('p', it.description, 'muted'));
    if (line && line.note) {
      const r = el('div', null, 'row'); r.append(el('span', 'Σημείωση: ' + line.note, 'note'));
      const rn = el('button', 'Αφαίρεση', 'quiet'); rn.dataset.k = 'n-' + line.line_id;
      rn.onclick = async () => { if (await patch([{ op: 'remove_note', line_id: line.line_id }])) orderSheet(); };
      r.append(rn); body.append(r);
    }
    const missing = [];
    if (!line && it.variants.length > 1) {
      if (!st.variant) missing.push('Μέγεθος');
      body.append(choiceGroup('Μέγεθος', varChoices(it), { k: 'v', selected: st.variant ? [st.variant] : [], required: true, onChange: (s) => { st.variant = s[0] || null; redraw(); } }));
    }
    for (const o of it.options.filter((x) => x.required)) {
      if (!st.opts[o.name].length) missing.push(o.label);
      body.append(choiceGroup(o.label, optChoices(o), { k: 'o' + o.name, multi: o.multi, required: true, selected: st.opts[o.name], onChange: (s) => { st.opts[o.name] = s; redraw(); } }));
    }
    const optional = it.options.filter((x) => !x.required);
    if (optional.length) {
      const d = el('details', null, 'more'); d.open = more; d.ontoggle = () => { more = d.open; };
      const n = optional.reduce((s, o) => s + st.opts[o.name].length, 0);
      const sum = el('summary', 'Προσθέτες επιλογές' + (n ? ' · ' + n : '')); sum.dataset.k = 'more'; d.append(sum);
      for (const o of optional) d.append(choiceGroup(o.label, optChoices(o), { k: 'o' + o.name, multi: o.multi, required: false, selected: st.opts[o.name], onChange: (s) => { st.opts[o.name] = s; redraw(); } }));
      body.append(d);
    }
    const v = st.variant ? it.variants.find((x) => x.id === st.variant) : null;
    const extra = it.options.reduce((s, o) => s + st.opts[o.name].reduce((t, val) => t + (o.prices[val] || 0), 0), 0);
    const btn = el('button', null, 'primary'); btn.dataset.k = 'go';
    if (line) btn.textContent = 'Αποθήκευση';
    else btn.textContent = 'Προσθήκη' + (v ? ' · ' + eur((v.price_cents + extra) * st.qty) : '');
    const hint = el('p', null, 'muted small');
    if (!it.available) hint.textContent = 'Εξαντλήθηκε.';
    else if (!ordering) hint.textContent = 'Το κατάστημα δεν δέχεται παραγγελίες αυτή τη στιγμή.';
    else if (missing.length) hint.textContent = 'Διαλέξτε: ' + missing.join(', ');
    btn.disabled = !it.available || !ordering || missing.length > 0;
    if (hint.textContent) { hint.id = 'hint' + (++uid); btn.setAttribute('aria-describedby', hint.id); foot.append(hint); }
    btn.onclick = () => line ? saveLine(it, line, st.opts) : addItem(it, st.variant, st.qty, st.opts);
    const row = el('div', null, 'foot-row');
    if (!line) row.append(stepper(it.name, st.qty, (q) => { st.qty = Math.max(1, Math.min(20, q)); redraw(); }));
    row.append(btn); foot.append(row);
  });
}
function optionsBody(it, opts) {
  const out = {};
  for (const o of it.options) { const s = opts[o.name] || []; if (s.length) out[o.name] = o.multi ? s : s[0]; }
  return out;
}
async function addItem(it, variant_id, qty, opts) {
  say('');
  try {
    const op = { op: 'add', variant_id, qty, options: optionsBody(it, opts) };
    draft = draft && draft.status === 'open' ? await api('PATCH', '/api/drafts/' + draft.draft_id, { ops: [op] }) : await api('POST', '/api/drafts', { ops: [op] });
    if (sheetKind === 'item') closeSheet();
    note('Προστέθηκε: ' + (qty > 1 ? qty + ' × ' : '') + it.name); updateBar();
  } catch (e) { showError(e); }
}
async function saveLine(it, line, opts) {
  const ops = [];
  for (const o of it.options) {
    const before = chosen(line, o.name), after = opts[o.name] || [];
    if (before.join('|') === after.join('|')) continue;
    ops.push({ op: 'set_option', line_id: line.line_id, option: o.name, value: o.multi ? after : after.length ? after[0] : null });
  }
  if (ops.length && !(await patch(ops))) return;
  orderSheet();
}

// ---------- Order sheet ----------
function lineRow(l) {
  const li = el('li', null, 'line'); const it = menuById[l.item_id];
  const variant = l.variant_name && l.variant_name !== 'Κανονικό' ? ' (' + l.variant_name + ')' : '';
  const editable = !!(it && (it.options.length || l.note));
  const main = el(editable ? 'button' : 'div', null, editable ? 'line-edit' : 'line-main');
  const price = el('span', l.unit_cents != null ? eur(l.unit_cents * l.qty) : '', 'line-price');
  if (editable) {
    const chev = el('span', '›', 'chev'); chev.setAttribute('aria-hidden', 'true'); price.append(chev);
    main.dataset.k = 'c-' + l.line_id; main.setAttribute('aria-label', 'Αλλαγή: ' + l.qty + ' × ' + l.name);
    main.onclick = () => itemSheet(l.item_id, l);
  }
  main.append(el('span', l.qty + ' × ' + l.name + variant), price);
  li.append(main);
  const extras = (l.option_details || []).map((o) => o.value + (o.price_cents ? ' +' + eur(o.price_cents) : '')).join(', ');
  if (extras) li.append(el('div', extras, 'muted small'));
  if (l.note) li.append(el('div', 'Σημείωση: ' + l.note, 'note'));
  const acts = el('div', null, 'line-acts');
  for (const m of l.missing || []) {
    const b = el('button', null, 'need'); b.dataset.k = 'need-' + l.line_id + (m.option || 'v');
    const ico = el('span', '＋'); ico.setAttribute('aria-hidden', 'true'); b.append(ico, ' Προσθέστε ' + m.label);
    b.setAttribute('aria-label', 'Λείπει επιλογή: προσθέστε ' + m.label + ' για ' + l.name);
    b.onclick = () => detailSheet(l, m.field, m.option, l.name + ': ' + m.label, null); acts.append(b);
  }
  const st = el('div', null, 'stepper'); st.setAttribute('role', 'group'); st.setAttribute('aria-label', 'Ποσότητα: ' + l.name);
  const minus = el('button', l.qty > 1 ? '−' : '🗑'); minus.dataset.k = 'm-' + l.line_id; minus.setAttribute('aria-label', l.qty > 1 ? 'Ένα λιγότερο: ' + l.name : 'Αφαίρεση: ' + l.name);
  minus.onclick = () => patch([l.qty > 1 ? { op: 'set_qty', line_id: l.line_id, qty: l.qty - 1 } : { op: 'remove', line_id: l.line_id }]);
  const q = el('output', String(l.qty)); q.setAttribute('aria-live', 'polite');
  const plus = el('button', '+'); plus.dataset.k = 'p-' + l.line_id; plus.setAttribute('aria-label', 'Ένα ακόμη: ' + l.name); plus.disabled = l.qty >= 20;
  plus.onclick = () => patch([{ op: 'set_qty', line_id: l.line_id, qty: Math.min(20, l.qty + 1) }]);
  st.append(minus, q, plus); acts.append(st);
  li.append(acts); return li;
}
let confirmDelete = false;
function orderSheet() {
  confirmDelete = false;
  openSheet('order', 'Η παραγγελία σας', (body, foot) => {
    if (!openDraft()) { body.append(el('p', 'Η παραγγελία σας είναι άδεια. Διαλέξτε από το μενού ή πείτε την με τη φωνή.', 'muted')); return; }
    if (draft.transcript) body.append(el('p', 'Ακούσαμε: «' + draft.transcript + '»', 'muted small'));
    const ul = el('ul', null, 'lines'); for (const l of draft.lines) ul.append(lineRow(l)); body.append(ul);
    if (draft.not_found.length) body.append(el('p', notFoundText(draft.not_found), 'muted'));
    if (draft.unavailable.length) body.append(el('p', 'Εξαντλήθηκε: ' + draft.unavailable.join(', '), 'muted'));
    const incomplete = draft.lines.some((l) => l.missing && l.missing.length);
    const ready = draft.ready_to_confirm && !incomplete;
    if (ready) foot.append(el('p', draft.confirm_text));
    if (draft.total_cents != null) { const t = el('div', null, 'total'); t.append(el('span', 'Σύνολο'), el('span', eur(draft.total_cents))); foot.append(t); }
    const ok = el('button', 'Επιβεβαίωση παραγγελίας', 'primary wide'); ok.dataset.k = 'confirm'; ok.style.minHeight = '52px'; ok.onclick = confirmOrder;
    ok.disabled = !ready || !ordering;
    if (!ready || !ordering) {
      const hint = el('p', !ordering ? 'Το κατάστημα δεν δέχεται παραγγελίες αυτή τη στιγμή.' : 'Συμπληρώστε ό,τι λείπει (＋) για να επιβεβαιώσετε.', 'muted small');
      hint.id = 'hint' + (++uid); ok.setAttribute('aria-describedby', hint.id); foot.append(hint);
    }
    foot.append(ok);
    foot.append(confirmRow(confirmDelete, 'del', 'Ακύρωση παραγγελίας', 'Να ακυρωθεί όλη η παραγγελία;',
      (v) => { confirmDelete = v; sheetFill(); },
      async () => { try { await api('DELETE', '/api/drafts/' + draft.draft_id); draft = null; lastSpoken = null; closeSheet(); note('Η παραγγελία ακυρώθηκε.'); } catch (e) { showError(e); } }));
    // Read the order aloud once per new confirm text.
    if (ready && 'speechSynthesis' in window && draft.confirm_text !== lastSpoken) { lastSpoken = draft.confirm_text; const u = new SpeechSynthesisUtterance(draft.confirm_text); u.lang = 'el-GR'; speechSynthesis.cancel(); speechSynthesis.speak(u); }
  });
}

// ---------- Question sheet: one missing detail of one line ----------
// choices: the server's (for draft.question) or built from the menu (for a ＋ chip).
function detailSheet(l, field, optName, title, serverChoices) {
  const it = menuById[l.item_id]; const o = field === 'option' && it ? it.options.find((x) => x.name === optName) : null;
  const multi = !!(o && o.multi); let picked = [];
  const choices = serverChoices
    ? serverChoices.map((c) => ({ key: field === 'variant' ? c.variant_id : c.value, label: c.label }))
    : field === 'variant' ? (it ? varChoices(it) : []) : o ? optChoices(o) : [];
  const send = (val) => answer(field === 'variant' ? { line_id: l.line_id, variant_id: val } : { line_id: l.line_id, option: optName, value: val });
  openSheet('question', title, (body, foot) => {
    body.append(choiceGroup(multi ? 'Διαλέξτε όσα θέλετε' : 'Διαλέξτε ένα', choices, { k: 'q', multi, required: true, selected: picked,
      onChange: (s) => { if (multi) { picked = s; sheetFill(); } else send(s[0]); } }));
    if (multi) { const go = el('button', 'Συνέχεια', 'primary wide'); go.dataset.k = 'go'; go.disabled = !picked.length; go.onclick = () => send(picked); foot.append(go); }
  });
}
function questionSheet() {
  const q = draft.question; const l = draft.lines.find((x) => x.line_id === q.line_id);
  if (l) detailSheet(l, q.field, q.option, q.text, q.choices); else orderSheet();
}
async function answer(body) {
  try { draft = await api('POST', '/api/drafts/' + draft.draft_id + '/answer', body); say(''); }
  catch (e) { showError(e); return; }
  if (draft.question) questionSheet(); else orderSheet();
}
async function patch(ops) {
  try { draft = await api('PATCH', '/api/drafts/' + draft.draft_id, { ops }); say(''); refresh(); return true; } catch (e) { showError(e); return false; }
}
function refresh() {
  updateBar();
  if (sheetKind === 'order') { if (openDraft()) sheetFill(); else closeSheet(); }
}

// ---------- Confirm and status ----------
async function confirmOrder() {
  idemKey = idemKey || crypto.randomUUID().replace(/-/g, '');
  try {
    const o = await api('POST', '/api/orders', { draft_id: draft.draft_id }, { 'Idempotency-Key': idemKey });
    idemKey = null; draft = null; lastSpoken = null; say(''); closeSheet(); pollOrder(o.order_id, true);
  } catch (e) { if (e.status && e.status < 500) idemKey = null; showError(e); }
}
const SHORT = { sent: 'Αναμονή', unanswered: 'Ρωτήστε στο ταμείο', accepted: 'Έγινε δεκτή', rejected: 'Δεν έγινε δεκτή', cancelled: 'Ακυρώθηκε', missed: 'Ρωτήστε στο ταμείο', done: 'Σερβιρίστηκε' };
let confirmCancel = false;
function statusSheet() {
  confirmCancel = false;
  openSheet('status', 'Παραγγελία #' + order.s.number, (body, foot) => {
    const s = order.s; body.append(el('p', s.message, 'status-msg'));
    const back = el('button', 'Πίσω στο μενού', 'primary wide'); back.dataset.k = 'back'; back.onclick = closeSheet; foot.append(back);
    if (s.status === 'sent' || s.status === 'unanswered') {
      foot.append(confirmRow(confirmCancel, 'cx', 'Ακύρωση παραγγελίας', 'Να ακυρωθεί η παραγγελία;',
        (v) => { confirmCancel = v; sheetFill(); },
        async () => { confirmCancel = false; try { await api('POST', '/api/orders/' + order.id + '/cancel'); } catch (e) { showError(e); } pollOrder(order.id, false); }));
    }
  });
}
let pollTimer = null;
async function pollOrder(id, open) {
  clearTimeout(pollTimer);
  try {
    const s = await api('GET', '/api/orders/' + id);
    const changed = !order || order.id !== id || order.s.status !== s.status; order = { id, s };
    if (open) statusSheet(); else if (changed) { note(s.message); if (sheetKind === 'status') sheetFill(); }
    updateBar();
    if (s.poll_after_ms) pollTimer = setTimeout(() => pollOrder(id, false), s.poll_after_ms);
  } catch (e) { pollTimer = setTimeout(() => pollOrder(id, open), 10000); }
}

// ---------- Bottom bar ----------
function updateBar() {
  const b = $('cart'); b.classList.remove('attention');
  if (openDraft()) {
    const n = draft.lines.reduce((s, l) => s + l.qty, 0);
    b.textContent = draft.question ? 'Απαντήστε στην ερώτηση' : 'Η παραγγελία σας · ' + n + (draft.total_cents != null ? ' · ' + eur(draft.total_cents) : '');
    b.classList.toggle('attention', !!draft.question || !!draft.ready_to_confirm); b.hidden = false;
    b.onclick = () => draft.question ? questionSheet() : orderSheet();
  } else if (order) {
    b.textContent = 'Παραγγελία #' + order.s.number + ' · ' + (SHORT[order.s.status] || order.s.status); b.hidden = false;
    b.classList.toggle('attention', order.s.status === 'accepted' || order.s.status === 'rejected' || order.s.status === 'unanswered');
    b.onclick = statusSheet;
  } else b.hidden = true;
}

// ---------- Voice ----------
// Listens to the microphone level and calls onStop(reason) when the customer has finished
// speaking (see src/vad.ts). Returns a function that stops listening. If level detection is not
// possible (no Web Audio, or the audio context never starts), it gives up quietly and the manual
// stop button plus the 20 s limit still work.
function listenForEnd(ctx, stream, onStop) {
  let poll = null;
  const end = () => { if (poll) clearInterval(poll); poll = null; $('listen').hidden = true; if (ctx) ctx.close().catch(() => {}); };
  if (!ctx) return end;
  try {
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize); const vad = createVad(); const t0 = performance.now();
    let sawAudio = false;
    $('listen').hidden = false;
    poll = setInterval(() => {
      const t = performance.now() - t0;
      if (ctx.state !== 'running') { if (t > 1000) end(); return; }
      an.getFloatTimeDomainData(buf);
      let sum = 0, peak = 0; for (let i = 0; i < buf.length; i++) { sum += buf[i] * buf[i]; peak = Math.max(peak, Math.abs(buf[i])); }
      if (peak > 0) sawAudio = true; else if (!sawAudio && t > 1000) { end(); return; } // no samples reach us: don't guess
      const st = vad.push(Math.sqrt(sum / buf.length), t);
      const bar = $('levelbar'); bar.style.width = Math.round(st.meter * 100) + '%'; bar.className = st.speaking ? 'on' : '';
      if (st.stop) { end(); onStop(st.reason); }
    }, VAD_FRAME_MS);
  } catch { end(); }
  return end;
}
$('rec').onclick = async () => {
  if (recorder) { recorder.stop(); return; }
  say('');
  // Create the audio context inside the tap: iPhone Safari only lets audio start from a user gesture.
  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx = null; try { if (AC) { ctx = new AC(); if (ctx.state === 'suspended') ctx.resume().catch(() => {}); } } catch { ctx = null; }
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { if (ctx) ctx.close().catch(() => {}); say('Το μικρόφωνο δεν είναι διαθέσιμο. Επιλέξτε από το μενού.'); return; }
  const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/mp4';
  // Fixed low bitrate so 20 s stays far below the 512 KB server cap (review finding 6).
  recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32000 });
  const chunks = []; recorder.ondataavailable = (e) => chunks.push(e.data);
  let discard = false;
  const stopListening = listenForEnd(ctx, stream, (reason) => {
    if (reason === 'no_speech') discard = true; // nothing said: don't spend an AI call
    if (recorder && recorder.state === 'recording') recorder.stop();
  });
  const timer = setTimeout(() => recorder && recorder.state === 'recording' && recorder.stop(), 20000);
  recorder.onstop = async () => {
    clearTimeout(timer); stopListening(); stream.getTracks().forEach((t) => t.stop()); recorder = null;
    if (discard) { setRec('idle'); say('Δεν ακούστηκε τίποτα, δοκιμάστε ξανά.'); return; }
    const fd = new FormData(); fd.append('audio', new Blob(chunks, { type }), 'order'); if (draft && draft.status === 'open') fd.append('draft_id', draft.draft_id);
    setRec('busy'); note('Μια στιγμή…');
    try {
      draft = await api('POST', '/api/voice', fd); voiceFailures = 0; setRec('idle'); note('Η παραγγελία ενημερώθηκε.'); updateBar();
      if (draft.question) questionSheet(); else orderSheet();
    } catch (e) {
      setRec('idle');
      // Heard but not matched: the customer should simply try again, so it doesn't count toward
      // switching voice off.
      if (e.data && e.data.code === 'not_understood' && e.data.heard) { note(''); say(heardText(e.data)); return; }
      voiceFailures++; showError(e);
    }
  };
  recorder.start(); setRec('recording');
};
setRec('idle');
loadMenu().catch(showError);
setInterval(() => loadMenu().catch(() => {}), 30000);
`;

export const STAFF_JS = `
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const eur = (c) => (c / 100).toFixed(2).replace('.', ',') + ' €';
const STATUS = { sent: 'Νέα', unanswered: 'Χωρίς απάντηση', accepted: 'Αποδεκτή', rejected: 'Απορρίφθηκε', cancelled: 'Ακυρώθηκε', missed: 'Χάθηκε', done: 'Σερβιρίστηκε' };
const SOURCE = { voice: 'Φωνή', tap: 'Μενού' };
const REASONS = [['sold_out', 'Εξαντλήθηκε'], ['closing', 'Κλείνουμε'], ['no_customer', 'Δεν υπάρχει πελάτης'], ['other', 'Άλλος λόγος']];
let shiftActive = false, since = null, lastOk = Date.now(), audio = null, msgTimer = null;
let rejecting = null, cancelling = null;
const orders = new Map(); const acknowledged = new Set();
function beep() { if (!audio) return; const o = audio.createOscillator(); o.connect(audio.destination); o.frequency.value = 880; o.start(); o.stop(audio.currentTime + 0.4); }
function say(text) { $('msg').textContent = text || ''; clearTimeout(msgTimer); if (text) msgTimer = setTimeout(() => { $('msg').textContent = ''; }, 8000); }
async function api(method, path, body) {
  const opts = { method, headers: { 'X-Staff-Shift': shiftActive ? 'active' : 'inactive' } };
  if (body) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(path, opts); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error((j.error && j.error.message) || 'Σφάλμα'); return j;
}
$('start').onclick = async () => {
  if (window.staffNotify) staffNotify.start(); // first, while the tap still counts for the permission prompt
  audio = new (window.AudioContext || window.webkitAudioContext)(); await audio.resume(); beep();
  shiftActive = true; $('startbox').hidden = true;
  try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch {}
  await api('PUT', '/staff/api/shop', { accepting: true }); poll();
};
$('accepting').onchange = (e) => { const want = e.target.checked; api('PUT', '/staff/api/shop', { accepting: want }).catch((err) => { e.target.checked = !want; say(err.message); }); };
async function act(id, action, body) { acknowledged.add(id); rejecting = cancelling = null; try { await api('POST', '/staff/api/orders/' + id + '/' + action, body); } catch (e) { say(e.message); } poll(); }
function card(o) {
  const waiting = o.status === 'sent' || o.status === 'unanswered';
  const c = el('article', null, 'card order' + (waiting ? ' new' : '')); c.dataset.order = o.id;
  const head = el('div', null, 'order-head');
  const left = el('div'); left.append(el('div', 'Τραπέζι ' + o.table, 'table'), el('div', '#' + o.number + ' · ' + (SOURCE[o.source] || o.source), 'muted small'));
  const right = el('div'); right.style.textAlign = 'right';
  right.append(el('span', STATUS[o.status] || o.status, 'tag' + (waiting ? ' warn' : o.status === 'accepted' ? ' ok' : '')));
  if (waiting) { const secs = Math.max(0, Math.round((Date.now() - Date.parse(o.sent_at)) / 1000)); right.append(el('div', 'αναμονή ' + Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0'), 'small' + (secs >= 180 ? '' : ' muted'))); }
  head.append(left, right); c.append(head);
  const ul = el('ul', null, 'lines'); ul.style.cssText = 'list-style:none;margin:.5rem 0 0;padding:0';
  let total = 0;
  for (const l of o.lines) {
    total += l.unit_cents * l.qty;
    const li = el('li'); const d = el('div');
    d.append(el('strong', l.qty + ' × ' + l.name + (l.variant && l.variant !== 'Κανονικό' ? ' (' + l.variant + ')' : '')));
    const extras = l.options.map((x) => x.value + (x.price_cents ? ' +' + eur(x.price_cents) : '')).join(', ');
    if (extras) d.append(el('div', extras, 'muted small'));
    if (l.note) d.append(el('div', 'Σημείωση πελάτη: ' + l.note, 'note'));
    li.append(d, el('span', eur(l.unit_cents * l.qty))); ul.append(li);
  }
  c.append(ul);
  const tot = el('div', null, 'order-head'); tot.style.marginTop = '.5rem'; tot.append(el('strong', 'Σύνολο'), el('strong', eur(total))); c.append(tot);
  if (o.transcript) c.append(el('p', 'Ακούστηκε: «' + o.transcript + '»', 'muted small'));
  const acts = el('div', null, 'actions');
  if (waiting) {
    if (rejecting === o.id) {
      acts.append(el('p', 'Λόγος απόρριψης:', 'small'));
      const row = el('div', null, 'row'); for (const [r, label] of REASONS) { const b = el('button', label, 'danger'); b.onclick = () => act(o.id, 'reject', { reason: r }); row.append(b); }
      const back = el('button', 'Πίσω'); back.onclick = () => { rejecting = null; render(); }; row.append(back); acts.append(row);
    } else {
      const a = el('button', 'Αποδοχή', 'primary'); a.onclick = () => act(o.id, 'accept');
      const r = el('button', 'Απόρριψη…', 'danger'); r.onclick = () => { acknowledged.add(o.id); rejecting = o.id; render(); };
      acts.append(a, r);
    }
  } else if (o.status === 'accepted') {
    if (cancelling === o.id) {
      acts.append(el('span', 'Να ακυρωθεί η παραγγελία;'));
      const no = el('button', 'Όχι'); no.onclick = () => { cancelling = null; render(); };
      const yes = el('button', 'Ακύρωση', 'danger solid'); yes.onclick = () => act(o.id, 'cancel'); acts.append(no, yes);
    } else {
      const d = el('button', 'Σερβιρίστηκε', 'primary'); d.onclick = () => act(o.id, 'done');
      const x = el('button', 'Ακύρωση…', 'danger'); x.onclick = () => { cancelling = o.id; render(); }; acts.append(d, x);
    }
  }
  if (acts.childNodes.length) c.append(acts);
  return c;
}
function render() {
  const groups = { new: [], accepted: [], earlier: [] };
  const list = [...orders.values()].sort((a, b) => b.number - a.number);
  for (const o of list) (o.status === 'sent' || o.status === 'unanswered' ? groups.new : o.status === 'accepted' ? groups.accepted : groups.earlier).push(o);
  groups.new.reverse(); // oldest waiting order first: it has waited longest
  for (const k of ['new', 'accepted', 'earlier']) { $(k).replaceChildren(...groups[k].map(card)); $(k + '-count').textContent = String(groups[k].length); }
  if (!groups.new.length) $('new').append(el('p', 'Καμία νέα παραγγελία.', 'muted'));
}
async function poll() {
  try {
    const r = await api('GET', '/staff/api/orders' + (since ? '?since=' + encodeURIComponent(since) : ''));
    since = r.now; lastOk = Date.now(); $('offline').hidden = true; $('accepting').checked = r.accepting;
    const pill = $('online'); pill.textContent = r.ordering_open ? '● Ανοιχτό για παραγγελίες' : '○ Δεν δεχόμαστε παραγγελίες'; pill.className = 'pill ' + (r.ordering_open ? 'on' : 'off');
    for (const o of r.orders) orders.set(o.id, o);
    render();
    if (window.staffNotify) staffNotify.update([...orders.values()]);
  } catch { if (Date.now() - lastOk > 15000) $('offline').hidden = false; }
  if (shiftActive) setTimeout(poll, 3000);
}
setInterval(() => { if ([...orders.values()].some((o) => (o.status === 'sent' || o.status === 'unanswered') && !acknowledged.has(o.id))) beep(); }, 30000);
poll();
`;
