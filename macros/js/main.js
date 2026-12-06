import { html, render } from './ui/h.js';
import { App } from './ui/app.js';
import { load } from './lib/store.js';
import { requestPersistence } from './lib/db.js';
import { setNow } from './lib/dates.js';

// Test hook: ?now=2026-12-05T13:41 pins the clock (used for reproducible screenshots).
const qNow = new URLSearchParams(location.search).get('now');
if (qNow) { const t = Date.parse(qNow); if (Number.isFinite(t)) setNow(t); }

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
  // Offline cache: on by default when served over HTTPS; add ?sw to the URL to try it on localhost.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || new URLSearchParams(location.search).has('sw'))) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
boot();
