// Keeps scale weights flowing in from Google Health: remembers the connection on this device,
// refreshes the sign-in when needed and merges new weigh-ins into the store.
//
// The connection (client ID, client secret, tokens) lives in localStorage, apart from the app's database,
// so it is never part of a backup file and survives a restore.

import * as gh from './ghealth.js';
import { state, setWeights } from './store.js';
import { today, addDays } from './dates.js';

const KEY = 'macros.ghealth';
const PENDING = 'macros.ghealth.pending';
const PENDING_MAX_AGE = 30 * 60 * 1000;

function read(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
function write(key, v) { try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage unavailable */ } }

let cfg = read(KEY) || {};
const subs = new Set();
/** Re-render hook for the settings screen. */
export function onHealth(fn) { subs.add(fn); return () => subs.delete(fn); }
function save(patch) { cfg = { ...cfg, ...patch }; write(KEY, cfg); for (const f of subs) f(cfg); }

export function health() { return cfg; }
export function isConnected() { return !!cfg.refreshToken; }
/** The address Google sends the user back to. It has to be registered for the client ID, character for character. */
export function redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); }

export function setClient({ clientId, clientSecret }) {
  const next = { clientId: (clientId || '').trim(), clientSecret: (clientSecret || '').trim() };
  if (next.clientId === (cfg.clientId || '') && next.clientSecret === (cfg.clientSecret || '')) return;
  write(PENDING, null);
  save(next);
}

// ---------- connecting ----------
/** The Google sign-in address for the saved client ID. The matching secret half stays on this device until Google sends the user back. */
export async function prepareAuth() {
  if (!cfg.clientId) return '';
  let p = read(PENDING);
  if (!p || p.clientId !== cfg.clientId || p.redirectUri !== redirectUri() || Date.now() - p.t > PENDING_MAX_AGE) {
    p = { ...(await gh.newPkce()), clientId: cfg.clientId, redirectUri: redirectUri(), t: Date.now() };
    write(PENDING, p);
  }
  return gh.authUrl({ clientId: p.clientId, redirectUri: p.redirectUri, challenge: p.challenge, state: p.state });
}
export function hasPending() { const p = read(PENDING); return !!p && Date.now() - p.t <= PENDING_MAX_AGE; }

/**
 * Finish connecting with the code Google handed back. `state` is checked when the code arrived by redirect;
 * a code pasted by hand has none (the verifier kept on this device still ties it to this sign-in attempt).
 * Returns false when this device has no sign-in in progress — the code belongs to another browser.
 */
export async function completeAuth({ code, state: st }) {
  const p = read(PENDING);
  if (!p || Date.now() - p.t > PENDING_MAX_AGE || (st && st !== p.state)) return false;
  try {
    const t = await gh.exchangeCode({ code, verifier: p.verifier, clientId: p.clientId, clientSecret: cfg.clientSecret, redirectUri: p.redirectUri });
    save({ ...t, connectedAt: Date.now(), lastError: null, lastErrorKind: null, lastSync: null, lastSyncDay: null, lastAttempt: 0, latest: null });
  } catch (e) {
    save({ lastError: e && e.message ? e.message : String(e), lastErrorKind: e.kind || 'api' });
    throw e;
  } finally { write(PENDING, null); }
  return true;
}

export function disconnect() {
  const token = cfg.refreshToken;
  if (token) { // best effort: tell Google to forget this sign-in
    try { fetch(gh.REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `token=${encodeURIComponent(token)}` }).catch(() => {}); } catch { /* ignore */ }
  }
  save({ refreshToken: null, accessToken: null, expiresAt: 0, lastError: null, lastSync: null, lastSyncDay: null, scope: null });
}
/** Remove every trace of the connection from this device (used by "Erase all data"). */
export function forgetHealth() { if (isConnected()) disconnect(); write(PENDING, null); cfg = {}; write(KEY, null); for (const f of subs) f(cfg); }

/** The user deleted a synced weigh-in in the app: do not bring that reading back. */
export function noteDeleted(date, lb) { save({ skip: { ...(cfg.skip || {}), [date]: lb } }); }

// ---------- syncing ----------
async function accessToken(force = false) {
  if (!force && cfg.accessToken && cfg.expiresAt - Date.now() > 60 * 1000) return cfg.accessToken;
  const t = await gh.refreshToken({ refreshToken: cfg.refreshToken, clientId: cfg.clientId, clientSecret: cfg.clientSecret });
  save(t);
  return t.accessToken;
}

function sinceDay() {
  const t = today();
  let since = addDays(t, -30);
  if (cfg.lastSyncDay) { const d = addDays(cfg.lastSyncDay, -7); if (d < since) since = d; }
  const floor = addDays(t, -365);
  return since < floor ? floor : since;
}

async function run() {
  if (!isConnected()) throw new gh.HealthError('Google Health is not connected.', 'auth');
  save({ lastAttempt: Date.now() });
  try {
    const since = sinceDay();
    let points;
    try { points = await gh.listWeights({ accessToken: await accessToken(), since }); } catch (e) {
      if (e.status !== 401) throw e;
      points = await gh.listWeights({ accessToken: await accessToken(true), since });
    }
    const t = today();
    const incoming = gh.weightsByDay(points).filter((w) => w.date <= t);
    const plan = gh.planMerge(state.weights, incoming, cfg.skip || {});
    setWeights(plan.set);
    const skip = { ...(cfg.skip || {}) };
    for (const d of plan.unskip) delete skip[d];
    for (const d of Object.keys(skip)) if (d < since) delete skip[d];
    const latest = incoming.length ? incoming[incoming.length - 1] : null;
    const sources = {};
    for (const p of points) { const k = (p && p.dataSource && p.dataSource.platform) || 'unknown'; sources[k] = (sources[k] || 0) + 1; }
    const diag = {
      since, readings: points.length, days: incoming.length, firstDay: incoming.length ? incoming[0].date : null, lastDay: latest ? latest.date : null,
      added: plan.set.length, kept: incoming.filter((w) => { const cur = state.weights.get(w.date); return cur && cur.src !== 'ghealth'; }).length, sources,
    };
    save({ diag, lastSync: Date.now(), lastSyncDay: t, lastError: null, lastErrorKind: null, lastAdded: plan.set.length, lastSeen: incoming.length, latest: latest && { date: latest.date, lb: latest.lb }, skip });
    return { added: plan.set, seen: incoming.length, latest };
  } catch (e) {
    const kind = e.kind || 'api';
    const msg = e && e.message ? e.message : String(e);
    // A sign-in Google no longer honours cannot be repaired silently: drop it so Settings offers Connect again.
    const diag = { error: msg, kind, status: e.status || 0 };
    if (kind === 'auth') save({ refreshToken: null, accessToken: null, expiresAt: 0, lastError: msg, lastErrorKind: kind, diag });
    else save({ lastError: msg, lastErrorKind: kind, diag });
    throw e;
  }
}

/**
 * A plain-text account of the connection and the last sync, for working out why weights are not arriving.
 * It holds no client ID, secret, token or weight values, so it is safe to paste into a message.
 */
export function syncDetails(appVersion) {
  const c = cfg, d = c.diag;
  const at = (ms) => (ms ? new Date(ms).toLocaleString() : 'never');
  const yes = (v) => (v ? 'yes' : 'no');
  const standalone = (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  const all = [...state.weights.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  const last = all[all.length - 1];
  const srcName = (w) => (w.src === 'ghealth' ? 'Google Health' : w.src === 'app' ? 'typed in Macros' : 'imported');
  const lines = [
    `Macros ${appVersion} — Google Health sync details`,
    `Now: ${new Date().toLocaleString()}`,
    `Running as: ${standalone ? 'home-screen app' : 'browser tab'}; online: ${yes(navigator.onLine !== false)}`,
    `Client ID entered: ${yes(c.clientId)}${c.clientId ? ` (${/\.apps\.googleusercontent\.com$/.test(c.clientId) ? 'looks right' : 'does NOT end in .apps.googleusercontent.com'})` : ''}`,
    `Client secret entered: ${yes(c.clientSecret)}`,
    `Redirect address: ${redirectUri()}`,
    `Connected to Google: ${yes(isConnected())}${c.connectedAt ? ` (since ${at(c.connectedAt)})` : ''}`,
    `Sign-in in progress: ${yes(hasPending())}`,
    `Last attempt: ${at(c.lastAttempt)}`,
    `Last successful check: ${at(c.lastSync)}`,
  ];
  if (d && d.error) lines.push(`Last result: FAILED — ${d.error} [${d.kind}${d.status ? `, HTTP ${d.status}` : ''}]`);
  else if (d) {
    lines.push(`Last result: asked for weigh-ins since ${d.since}; Google returned ${d.readings} reading${d.readings === 1 ? '' : 's'} on ${d.days} day${d.days === 1 ? '' : 's'}${d.days ? ` (${d.firstDay} to ${d.lastDay})` : ''}`);
    lines.push(`  added or updated: ${d.added}; days left alone because Macros already had a weight: ${d.kept}`);
    const src = Object.entries(d.sources || {}).map(([k, n]) => `${k} ${n}`).join(', ');
    if (src) lines.push(`  recorded by: ${src}`);
  } else lines.push('Last result: no sync has run yet');
  if (c.lastError && !(d && d.error)) lines.push(`Last error: ${c.lastError}`);
  lines.push(`Weigh-ins in Macros: ${all.length}${last ? `; latest ${last.date} (${srcName(last)})` : ''}; from Google Health: ${all.filter((w) => w.src === 'ghealth').length}`);
  lines.push(`Days Google may not re-add (deleted here): ${Object.keys(c.skip || {}).length}`);
  lines.push(`Offline copy active: ${yes(navigator.serviceWorker && navigator.serviceWorker.controller)}`);
  lines.push(`Browser: ${navigator.userAgent}`);
  return lines.join('\n');
}

let inflight = null;
export function isSyncing() { return !!inflight; }
/** Fetch now. Concurrent calls share one request. */
export function syncNow() {
  if (!inflight) { inflight = run().finally(() => { inflight = null; for (const f of subs) f(cfg); }); for (const f of subs) f(cfg); }
  return inflight;
}

/**
 * Sync if it is due: at most once a minute while today has no weigh-in yet (so a reading logged a moment ago
 * shows up when the app is reopened), and every half hour otherwise. Resolves to the sync result, {error}, or null
 * when nothing was due.
 */
export function autoSync() {
  if (!isConnected() || inflight) return Promise.resolve(null);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve(null);
  const wait = state.weights.has(today()) ? 30 * 60 * 1000 : 60 * 1000;
  if (Date.now() - (cfg.lastAttempt || 0) < wait) return Promise.resolve(null);
  return syncNow().catch((error) => ({ error }));
}

/** Sync when the app opens, comes back to the foreground or regains its connection. */
export function startAutoSync(onResult) {
  const go = () => { autoSync().then((r) => { if (r && onResult) onResult(r); }); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') go(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) go(); });
  window.addEventListener('online', go);
  go();
}
