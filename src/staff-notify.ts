/**
 * Staff-side alerts for new orders, on top of the repeating sound in the staff page:
 *  - a system notification per new waiting order while the page is hidden or not focused,
 *    one tag ("new-orders") so a burst replaces itself instead of stacking;
 *  - the tab title "(2) Νέες παραγγελίες", flashing while the page is hidden;
 *  - the app badge count (Badging API, where supported);
 *  - a short vibration where supported.
 * Notifications go through a service worker registration when there is one, because Android
 * Chrome only allows ServiceWorkerRegistration.showNotification (new Notification() throws).
 * No Web Push: alerts need the staff page to be open (in any tab or behind other apps).
 */

export interface NotifyLine {
  qty: number;
  unit_cents: number;
}
export interface NotifyOrder {
  id: string;
  number: number;
  table: number;
  status: string;
  total_cents?: number;
  lines?: NotifyLine[];
}
export interface NotifyPlan {
  /** Orders waiting for staff (sent or unanswered). */
  waiting: number;
  /** Waiting orders not notified before, oldest first. */
  fresh: NotifyOrder[];
  /** IDs to remember as notified: only orders still waiting, so the set stays small. */
  notified: string[];
  /** Tab title: base title, or "(n) Νέες παραγγελίες" when something waits. */
  title: string;
  /** System notification to show, or null when nothing new. */
  notification: { title: string; body: string; tag: string; orderId: string } | null;
}

/**
 * Pure decision step, run after every staff poll. Self-contained (no imports, no closures)
 * because its source is also sent to the browser as-is; tests check the same code.
 */
export function planNotifications(orders: NotifyOrder[], notifiedBefore: string[], baseTitle: string): NotifyPlan {
  const eur = (c: number) => (c / 100).toFixed(2).replace('.', ',') + ' €';
  const total = (o: NotifyOrder) =>
    typeof o.total_cents === 'number' ? o.total_cents : (o.lines || []).reduce((s, l) => s + l.unit_cents * l.qty, 0);
  const waitingOrders = orders
    .filter((o) => o.status === 'sent' || o.status === 'unanswered')
    .sort((a, b) => a.number - b.number);
  const seen = new Set(notifiedBefore);
  const fresh = waitingOrders.filter((o) => !seen.has(o.id));
  const n = waitingOrders.length;
  const title = n === 0 ? baseTitle : '(' + n + ') ' + (n === 1 ? 'Νέα παραγγελία' : 'Νέες παραγγελίες');
  let notification: NotifyPlan['notification'] = null;
  if (fresh.length === 1) {
    const o = fresh[0];
    notification = { title: 'Νέα παραγγελία · Τραπέζι ' + o.table + ' · ' + eur(total(o)), body: 'Παραγγελία #' + o.number + '. Πατήστε για να την ανοίξετε.', tag: 'new-orders', orderId: o.id };
  } else if (fresh.length > 1) {
    const shown = fresh.slice(0, 4).map((o) => 'Τραπέζι ' + o.table + ' · ' + eur(total(o)));
    if (fresh.length > 4) shown.push('και ' + (fresh.length - 4) + ' ακόμη');
    notification = { title: fresh.length + ' νέες παραγγελίες', body: shown.join('\n'), tag: 'new-orders', orderId: fresh[0].id };
  }
  return { waiting: n, fresh, notified: waitingOrders.map((o) => o.id), title, notification };
}

/** Service worker: only shows notifications and handles taps on them. No fetch handler, no caching. */
export const STAFF_SW_JS = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const orderId = (e.notification.data && e.notification.data.orderId) || null;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of wins) {
      if (new URL(c.url).pathname === '/staff') {
        c.postMessage({ type: 'focus-order', orderId });
        return c.focus();
      }
    }
    return self.clients.openWindow('/staff');
  })());
});
`;

/**
 * Browser side. Defines window.staffNotify with start() (call first thing in the
 * "Έναρξη βάρδιας" tap, so the permission prompt counts as user-initiated) and
 * update(orders) (call after every poll). Served before the staff page script.
 */
export const STAFF_NOTIFY_JS = `
(() => {
// The bundler may wrap inner functions in __name(); define it so the shared source runs in the browser.
const __name = (f) => f;
const planNotifications = ${planNotifications.toString()};
const BASE_TITLE = document.title;
let notified = null; // null until the first poll: orders already waiting at start are not re-announced
let waiting = 0, flashTimer = null, flashOn = false, reg = null;
const supported = 'Notification' in window && window.isSecureContext;
const standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function statusEl() {
  let e = document.getElementById('notify-status');
  if (!e) {
    e = document.createElement('p'); e.id = 'notify-status'; e.className = 'small muted'; e.setAttribute('role', 'status');
    const anchor = document.getElementById('msg'); anchor.parentNode.insertBefore(e, anchor);
  }
  return e;
}
function showStatus() {
  const e = statusEl();
  if (!supported) {
    e.className = 'banner info small';
    e.textContent = isIOS && !standalone
      ? 'Οι ειδοποιήσεις δεν λειτουργούν σε Safari. Σε iPad/iPhone προσθέστε τη σελίδα στην Οθόνη Αφετηρίας (Κοινοποίηση → Προσθήκη στην οθόνη Αφετηρίας) και ανοίξτε την από εκεί. Μέχρι τότε κρατήστε τη σελίδα ανοιχτή μπροστά.'
      : 'Αυτός ο browser δεν εμφανίζει ειδοποιήσεις συστήματος. Κρατήστε τη σελίδα ανοιχτή μπροστά· ο ήχος συνεχίζει να παίζει.';
  } else if (Notification.permission === 'granted') {
    e.className = 'small muted';
    e.textContent = '🔔 Ειδοποιήσεις ενεργές: θα βλέπετε τις νέες παραγγελίες ακόμη κι αν η σελίδα είναι στο παρασκήνιο.';
  } else if (Notification.permission === 'denied') {
    e.className = 'banner info small';
    e.textContent = 'Οι ειδοποιήσεις είναι απενεργοποιημένες. Ενεργοποιήστε τις στις ρυθμίσεις του browser για αυτή τη σελίδα. Μέχρι τότε ακούγεται μόνο ο ήχος.';
  } else {
    e.className = 'small muted';
    e.textContent = 'Οι ειδοποιήσεις δεν έχουν ενεργοποιηθεί ακόμη.';
  }
}
// Explain the permission prompt before the tap.
(() => {
  const box = document.getElementById('startbox'); if (!box || !supported || Notification.permission !== 'default') return;
  const p = document.createElement('p'); p.className = 'muted small';
  p.textContent = 'Θα σας ζητηθεί άδεια για ειδοποιήσεις, ώστε να βλέπετε τις νέες παραγγελίες ακόμη κι αν η καρτέλα είναι στο παρασκήνιο.';
  box.append(p);
})();

async function register() {
  if (!('serviceWorker' in navigator)) return null;
  try { reg = await navigator.serviceWorker.register('/staff-sw.js', { scope: '/staff' }); return reg; } catch { return null; }
}
function focusOrder(id) {
  try { window.focus(); } catch {}
  if (!id) return;
  const card = document.querySelector('[data-order="' + CSS.escape(id) + '"]');
  if (card) {
    card.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    card.style.outline = '3px solid var(--accent)'; card.style.outlineOffset = '2px'; setTimeout(() => { card.style.outline = ''; }, 2500);
    card.tabIndex = -1; card.focus({ preventScroll: true });
  }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'focus-order') focusOrder(e.data.orderId); });

async function show(n) {
  if (!supported || Notification.permission !== 'granted') return;
  const opts = { body: n.body, tag: n.tag, renotify: true, requireInteraction: true, data: { orderId: n.orderId }, lang: 'el' };
  try {
    const r = reg || (navigator.serviceWorker && await navigator.serviceWorker.getRegistration('/staff'));
    if (r) { await r.showNotification(n.title, opts); return; }
  } catch {}
  try { const x = new Notification(n.title, opts); x.onclick = () => { x.close(); focusOrder(n.orderId); }; } catch {}
}
async function clearShown() {
  try { const r = reg || (navigator.serviceWorker && await navigator.serviceWorker.getRegistration('/staff')); if (r) for (const x of await r.getNotifications({ tag: 'new-orders' })) x.close(); } catch {}
}
function setBadge(n) {
  try { if (n > 0 && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {}); else if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {}); } catch {}
}
function applyTitle(title) {
  const hidden = document.visibilityState !== 'visible';
  if (waiting > 0 && hidden) {
    if (!flashTimer) flashTimer = setInterval(() => { flashOn = !flashOn; document.title = flashOn ? lastTitle : '🔔 ' + BASE_TITLE; }, 1000);
    flashOn = true; document.title = title; // show the new count at once, not on the next tick
  } else {
    if (flashTimer) { clearInterval(flashTimer); flashTimer = null; }
    document.title = title;
  }
}
let lastTitle = BASE_TITLE;
document.addEventListener('visibilitychange', () => { applyTitle(lastTitle); });

window.staffNotify = {
  start() {
    // Must run inside the tap: requestPermission is synchronous to the gesture here.
    const asked = supported && Notification.permission === 'default' ? Notification.requestPermission() : Promise.resolve();
    return Promise.resolve(asked).catch(() => {}).then(register).then(showStatus);
  },
  update(orders) {
    const plan = planNotifications(orders, notified || [], BASE_TITLE);
    const first = notified === null; notified = plan.notified; waiting = plan.waiting;
    lastTitle = plan.title; applyTitle(plan.title); setBadge(plan.waiting);
    if (plan.waiting === 0) clearShown();
    if (first || !plan.notification) return;
    const away = document.visibilityState !== 'visible' || !document.hasFocus();
    if (away) show(plan.notification);
    else if (navigator.vibrate) { try { navigator.vibrate([200, 100, 200]); } catch {} }
  },
};
})();
`;
