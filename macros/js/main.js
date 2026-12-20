import { html, render } from './ui/h.js';
import { App } from './ui/app.js';
import { load, refreshIfDayChanged } from './lib/store.js';
import { requestPersistence } from './lib/db.js';
import { setNow } from './lib/dates.js';
import { parseReturn, cleanSearch } from './lib/ghealth.js';
import { startAutoSync } from './lib/healthsync.js';
import { handleAuthReturn, syncMessage } from './ui/health.js';
import { toast } from './ui/h.js';
import { startUpdates } from './lib/update.js';

// Test hook: ?now=2026-12-05T13:41 pins the clock (used for reproducible screenshots).
const qNow = new URLSearchParams(location.search).get('now');
if (qNow) { const t = Date.parse(qNow); if (Number.isFinite(t)) setNow(t); }

// Coming back from Google sign-in: take the answer out of the address bar straight away, so a reload cannot replay it.
const authReturn = parseReturn(location.search);
if (authReturn) history.replaceState(null, '', location.pathname + cleanSearch(location.search) + location.hash);

async function boot() {
  const root = document.getElementById('app');
  try {
    await load();
  } catch (e) {
    root.innerHTML = '';
    const d = document.createElement('div');
    d.className = 'boot';
    d.textContent = 'Could not open local storage: ' + (e && e.message ? e.message : e) + '. Private browsing mode blocks it.';
    root.appendChild(d);
    return;
  }
  root.innerHTML = '';
  // iOS only shows :active (pressed) styles when a touch listener exists somewhere on the page.
  document.addEventListener('touchstart', () => {}, { passive: true });
  render(html`<${App} />`, root);
  requestPersistence();
  // Weight sync: finish a sign-in if one just came back, then check Google Health now and whenever the app returns to view.
  if (authReturn) await handleAuthReturn(authReturn);
  startAutoSync((r) => {
    if (r.error) { if (r.error.kind === 'auth') toast('Google Health needs reconnecting — see Settings', 4500); return; }
    if (r.added.length) toast(syncMessage(r), 3200);
  });
  // Offline cache: on by default when served over HTTPS; add ?sw to the URL to try it on localhost.
  startUpdates();
  // An installed app can stay open for days: move every screen on to the new day when it comes.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshIfDayChanged(); });
  window.addEventListener('pageshow', refreshIfDayChanged);
  window.addEventListener('focus', refreshIfDayChanged);
  setInterval(() => { if (document.visibilityState === 'visible') refreshIfDayChanged(); }, 60000);
}
boot();
