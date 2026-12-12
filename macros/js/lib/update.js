// App updates. The service worker keeps a copy of the app for offline use; when a newer copy has been
// downloaded and taken over, the page reloads itself once so the new version shows straight away
// instead of on the next launch.

let reg = null;
let pending = false;
let timer = null;
let lastCheck = 0;

const enabled = () => 'serviceWorker' in navigator && (location.protocol === 'https:' || new URLSearchParams(location.search).has('sw'));
/** Do not pull the page out from under someone who is typing or has a dialog open. */
function busy() {
  const a = document.activeElement;
  return !!document.querySelector('.sheet-layer') || (a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName));
}
function tryReload() {
  if (!pending || busy()) return;
  pending = false; clearInterval(timer);
  location.reload();
}

export function startUpdates() {
  if (!enabled()) return;
  // No controller yet means this is the first install: the worker taking over then is not an update.
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; }
    pending = true; clearInterval(timer); timer = setInterval(tryReload, 2000); tryReload();
  });
  navigator.serviceWorker.register('sw.js').then((r) => { reg = r; lastCheck = Date.now(); }).catch(() => {});
  // A home-screen app can stay in memory for days: look for a newer version when it comes back into view.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    tryReload();
    if (reg && Date.now() - lastCheck > 60 * 60 * 1000) { lastCheck = Date.now(); reg.update().catch(() => {}); }
  });
}

/** Ask the server for a newer version now. Resolves to 'updating' (the page reloads when it is ready), 'current', 'offline' or 'unsupported'. */
export async function checkForUpdate() {
  if (!enabled()) return 'unsupported';
  try {
    if (!reg) reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return 'unsupported';
    lastCheck = Date.now();
    await reg.update();
  } catch { return 'offline'; }
  return reg.installing || reg.waiting || pending ? 'updating' : 'current';
}
