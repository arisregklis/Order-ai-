/**
 * Customer-side order notifications: tell the customer clearly when their order changes status,
 * without asking for any permission.
 *
 * orderNotice() decides WHAT to tell (pure, tested in test/notify.test.ts). NOTIFY_CLIENT_JS is the
 * browser glue that shows it: an in-page banner, a short chime (an <audio> player and Web Audio,
 * both unlocked by the Confirm tap), a vibration where supported (Android; iPhone Safari has no Vibration API), the tab
 * title, and a screen-reader announcement. It also re-checks the order as soon as the page becomes
 * visible again, so a customer who switched apps sees what changed at once.
 *
 * orderNotice is sent to the browser as source text via toString(), so it must stay
 * self-contained: no imports, no references outside its body.
 */
export type NoticeTone = 'good' | 'bad' | 'info';

export interface OrderNotice {
  status: string;
  tone: NoticeTone;
  /** Short headline, also used in the tab title. */
  title: string;
  /** What happened and what to do next. */
  text: string;
  /** Chime to play, or null for none. */
  sound: NoticeTone | null;
  /** Vibration pattern in ms (Android only), or null. */
  vibrate: number[] | null;
}

/**
 * The notice for a status change, or null when nothing should be announced.
 * prev: the status last shown (null right after confirming). message: the server's text for this
 * status (includes the reject reason). selfCancelled: the customer cancelled it on this page.
 */
export function orderNotice(prev: string | null, status: string, message: string, selfCancelled: boolean): OrderNotice | null {
  if (status === prev) return null;
  // The customer has just confirmed and already sees "sent"; nothing new to announce.
  if (status === 'sent') return null;
  const n = (tone: NoticeTone, title: string, text: string, sound: NoticeTone | null, vibrate: number[] | null): OrderNotice => ({
    status,
    tone,
    title,
    text,
    sound,
    vibrate,
  });
  switch (status) {
    case 'accepted':
      return n('good', '✓ Έγινε δεκτή', message || 'Η παραγγελία σας έγινε δεκτή και έρχεται στο τραπέζι σας.', 'good', [120, 80, 120]);
    case 'done':
      return n('good', 'Καλή απόλαυση!', 'Η παραγγελία σας σερβιρίστηκε.', 'info', null);
    case 'rejected':
      return n('bad', 'Δεν έγινε δεκτή', `${message || 'Το κατάστημα δεν μπόρεσε να δεχτεί την παραγγελία.'}. Μπορείτε να διαλέξετε κάτι άλλο ή να ρωτήσετε στον πάγκο.`, 'bad', [300, 120, 300]);
    case 'cancelled':
      return selfCancelled
        ? n('info', 'Ακυρώθηκε', 'Η παραγγελία σας ακυρώθηκε.', null, null)
        : n('bad', 'Ακυρώθηκε από το κατάστημα', 'Η παραγγελία σας ακυρώθηκε από το κατάστημα. Ρωτήστε στον πάγκο για λεπτομέρειες.', 'bad', [300, 120, 300]);
    case 'unanswered':
      return n('info', 'Ρωτήστε στον πάγκο', 'Το κατάστημα δεν απάντησε ακόμα. Παρακαλούμε ρωτήστε στον πάγκο. Αν τη δεχτούν, θα το δείτε εδώ.', 'info', [200]);
    case 'missed':
      return n('bad', 'Ρωτήστε στον πάγκο', 'Το κατάστημα δεν απάντησε στην παραγγελία. Παρακαλούμε παραγγείλετε στον πάγκο.', 'bad', [300, 120, 300]);
    default:
      return message ? n('info', 'Ενημέρωση παραγγελίας', message, null, null) : null;
  }
}

/**
 * Browser glue, appended to /static/customer.js by src/app.ts. It is wrapped in its own scope and
 * hooks in from outside the page script: it watches the page's own order requests (confirm, status
 * polls, customer cancel) through a thin fetch wrapper, so the page code needs no changes.
 */
export const NOTIFY_CLIENT_JS = `
(() => {
// The bundler may wrap inner functions in __name(); define it here so this block stands alone.
const __name = (f) => f;
const orderNotice = ${orderNotice.toString()};
let audio = null, prev = null, selfCancelled = false, box = null, orderId = null, done = false;
const baseTitle = document.title;
const parts = location.pathname.split('/');
const TOKEN = parts[2] + '.' + new URLSearchParams(location.search).get('k');
const css = '.ntf{position:fixed;left:max(12px,env(safe-area-inset-left));right:max(12px,env(safe-area-inset-right));top:max(12px,env(safe-area-inset-top));z-index:1000;margin:0 auto;max-width:34rem;padding:1rem 1rem .75rem;border-radius:16px;background:var(--card,#fff);color:var(--text,#1c1a18);border:2px solid var(--accent,#6b3f22);box-shadow:0 8px 32px rgba(0,0,0,.25)}'
  + '.ntf.good{border-color:var(--ok,#1d6b37)}.ntf.bad{border-color:var(--danger,#a8261d)}'
  + '.ntf h2{margin:0 0 .25rem;font-size:1.25rem}.ntf p{margin:0 0 .75rem;font-size:1rem;line-height:1.4}'
  + '.ntf button{min-height:44px;min-width:44px;width:100%;font:inherit;font-weight:700;border-radius:12px;border:0;padding:.6rem 1rem;background:var(--accent,#6b3f22);color:var(--on-accent,#fff)}'
  + '@media (prefers-reduced-motion:no-preference){.ntf{animation:ntf-in .25s ease-out}@keyframes ntf-in{from{transform:translateY(-120%)}to{transform:none}}}';
function ensureBox() {
  if (box) return box;
  const st = document.createElement('style'); st.textContent = css; document.head.append(st);
  box = document.createElement('div'); box.className = 'ntf'; box.hidden = true; document.body.append(box);
  return box;
}
// Browsers only let sound start from a tap, so every tap (e.g. Confirm) unlocks two players:
// an <audio> element (primed with a silent clip; the most reliable on iPhone and Android) and a
// Web Audio context as a fallback. The chime clips are WAV files made here, played from blob: URLs.
function wavUrl(notes) {
  const sr = 22050, per = Math.floor(sr * 0.2), n = Math.max(1, notes.length * per);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  notes.forEach((f, k) => {
    for (let i = 0; i < per; i++) {
      const t = i / sr, env = Math.min(1, i / (sr * 0.01)) * Math.exp(-t * 14);
      v.setInt16(44 + (k * per + i) * 2, Math.round(Math.sin(2 * Math.PI * f * t) * env * 0.6 * 32767), true);
    }
  });
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
const NOTES = { good: [660, 880], bad: [520, 390], info: [620] };
const urls = {};
let el = null, primed = false, priming = false;
function unlock() {
  try {
    if (!el && typeof Audio === 'function') { el = new Audio(); el.preload = 'auto'; }
    if (el && !primed && !priming) {
      priming = true; urls.silent = urls.silent || wavUrl([0]); el.src = urls.silent;
      const p = el.play();
      if (p && p.then) p.then(() => { primed = true; priming = false; }).catch(() => { priming = false; });
      else { primed = true; priming = false; }
    }
  } catch (e) { priming = false; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    if (!audio || audio.state === 'closed') audio = new AC();
    if (audio.state !== 'running') audio.resume().catch(() => {});
    const o = audio.createOscillator(), g = audio.createGain(); g.gain.value = 0; o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.01);
  } catch (e) { audio = null; }
}
function webChime(kind) {
  if (!audio) return;
  const go = () => {
    const t0 = audio.currentTime + 0.02;
    NOTES[kind].forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain(); const s = t0 + i * 0.2;
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.3, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.18);
      o.connect(g); g.connect(audio.destination); o.start(s); o.stop(s + 0.2);
    });
  };
  // resume() is asynchronous: wait for it, otherwise a paused context never plays (the old bug).
  if (audio.state === 'running') go();
  else audio.resume().then(() => { if (audio.state === 'running') go(); }).catch(() => {});
}
function chime(kind) {
  if (!NOTES[kind]) return;
  // After the microphone was used, iPhone can keep sound on the earpiece; hand the choice back
  // to the system (this does not bypass the silent switch).
  try { if (navigator.audioSession && navigator.audioSession.type !== 'auto') navigator.audioSession.type = 'auto'; } catch (e) {}
  if (el && primed) {
    try {
      urls[kind] = urls[kind] || wavUrl(NOTES[kind]); el.src = urls[kind]; el.currentTime = 0;
      const p = el.play(); if (p && p.catch) p.catch(() => webChime(kind));
      return;
    } catch (e) {}
  }
  webChime(kind);
}
function buzz(pattern) {
  if (pattern && navigator.vibrate) { try { navigator.vibrate(pattern); } catch (e) {} }
}
function dismiss() { if (box) box.hidden = true; document.title = baseTitle; }
function show(n) {
  const b = ensureBox();
  b.className = 'ntf ' + n.tone;
  // Problems interrupt the screen reader; good news is announced politely. Focus is not moved.
  b.setAttribute('role', n.tone === 'bad' ? 'alert' : 'status'); b.setAttribute('aria-live', n.tone === 'bad' ? 'assertive' : 'polite');
  const h = document.createElement('h2'); h.textContent = n.title;
  const p = document.createElement('p'); p.textContent = n.text;
  const ok = document.createElement('button'); ok.type = 'button'; ok.textContent = 'Εντάξει'; ok.onclick = dismiss;
  b.replaceChildren(h, p, ok);
  // The open status sheet already shows the new status (and announces it), so don't stack a
  // second message on top of it; sound, vibration and the tab title still signal the change.
  const st = document.getElementById('sheet');
  b.hidden = !!(st && !st.hidden && st.dataset.kind === 'status');
  document.title = n.title + ' · ' + baseTitle;
  if (n.sound) chime(n.sound);
  buzz(n.vibrate);
}
function update(s) {
  if (!s || !s.status) return;
  const n = orderNotice(prev, s.status, s.message || '', selfCancelled); prev = s.status; done = !!s.final;
  if (n) show(n);
}
// "/api/orders/o_x" → [_, "o_x", ""]; "/api/orders/o_x/cancel" → [_, "o_x", "cancel"]; else null.
const ORDER = { exec(path) {
  const p = path.split('/');
  if (p.length < 4 || p.length > 5 || p[1] !== 'api' || p[2] !== 'orders' || p[3].indexOf('o_') !== 0) return null;
  if (p.length === 5 && p[4] !== 'cancel') return null;
  return [path, p[3], p[4] || ''];
} };
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const method = ((init && init.method) || 'GET').toUpperCase();
  const m = url.origin === location.origin ? ORDER.exec(url.pathname) : null;
  if (m && m[2] && method === 'POST') selfCancelled = true;
  const res = await realFetch(input, init);
  try {
    if (url.origin === location.origin && res.ok) {
      if (method === 'POST' && url.pathname === '/api/orders') {
        res.clone().json().then((j) => { if (j && j.order_id && j.order_id !== orderId) { orderId = j.order_id; prev = j.status || 'sent'; selfCancelled = false; done = false; dismiss(); } }).catch(() => {});
      } else if (m && !m[2] && method === 'GET' && m[1] === orderId) {
        res.clone().json().then(update).catch(() => {});
      }
    }
  } catch (e) {}
  return res;
};
document.addEventListener('touchend', unlock, { capture: true, passive: true });
document.addEventListener('click', unlock, { capture: true, passive: true });
// Test page for phones: add &debug=1 to the table link. The button waits 3 s before playing, like
// a real status change that arrives without a tap, and shows what the phone supports.
if (new URLSearchParams(location.search).get('debug') === '1') {
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:1001;max-width:16rem;padding:.5rem;border-radius:12px;background:#fff;color:#000;border:1px solid #999;font:14px/1.3 system-ui';
  const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Δοκιμή ήχου'; b.style.cssText = 'min-height:44px;width:100%;font:inherit;font-weight:700';
  const out = document.createElement('div');
  const info = (msg) => { out.textContent = msg + ' | player: ' + (primed ? 'ready' : 'not ready') + ' | WebAudio: ' + (audio ? audio.state : 'none') + ' | vibration: ' + (navigator.vibrate ? 'yes' : 'no (iPhone has none)') + (navigator.audioSession ? ' | session: ' + navigator.audioSession.type : ''); };
  b.onclick = () => { info('Σε 3 δευτερόλεπτα…'); setTimeout(() => { chime('good'); buzz([120, 80, 120]); info('Παίχτηκε'); }, 3000); };
  d.append(b, out); document.body.append(d); info('');
}
// Back from another app or the lock screen: check the order at once instead of waiting for the
// next (possibly throttled) poll, and show what changed.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !orderId || done) return;
  realFetch('/api/orders/' + orderId, { headers: { 'X-Table-Token': TOKEN } }).then((r) => r.ok ? r.json() : null).then(update).catch(() => {});
});
})();
`;
