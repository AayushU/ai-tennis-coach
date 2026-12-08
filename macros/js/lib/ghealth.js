// Google Health API: sign-in (OAuth 2.0 authorization code + PKCE) and reading scale weights.
// Protocol only — no storage and no DOM here, so everything can be unit-tested with a fake fetch.
// The app talks to Google directly from the device; there is no server in between.

export const SCOPE = 'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly';
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const WEIGHT_URL = 'https://health.googleapis.com/v4/users/me/dataTypes/weight/dataPoints';

const G_PER_LB = 453.59237;
const pad = (n) => String(n).padStart(2, '0');

export class HealthError extends Error {
  /** kind: 'auth' (sign in again), 'config' (Google Cloud setup), 'network', 'api' */
  constructor(message, kind = 'api', status = 0) { super(message); this.kind = kind; this.status = status; }
}

// ---------- sign-in ----------
function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A fresh PKCE verifier / challenge pair and an anti-forgery state value. */
export async function newPkce(c = globalThis.crypto) {
  const verifier = b64url(c.getRandomValues(new Uint8Array(48)));
  const digest = await c.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)), state: b64url(c.getRandomValues(new Uint8Array(16))) };
}

export function authUrl({ clientId, redirectUri, challenge, state }) {
  const q = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', // both are needed for Google to hand out a refresh token
    code_challenge: challenge, code_challenge_method: 'S256', state,
  });
  return `${AUTH_URL}?${q}`;
}

/** What Google appended to our address when it sent the user back: {code, state}, {error, state} or null. */
export function parseReturn(search) {
  const q = new URLSearchParams(search || '');
  const state = q.get('state');
  if (q.get('error') && state) return { error: q.get('error'), state };
  if (q.get('code') && state) return { code: q.get('code'), state };
  return null;
}

/** The same address without Google's parameters (anything else, like ?now=, is kept). */
export function cleanSearch(search) {
  const q = new URLSearchParams(search || '');
  for (const k of ['code', 'state', 'scope', 'authuser', 'prompt', 'hd', 'error', 'error_subtype', 'iss']) q.delete(k);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Accepts a bare code or a whole pasted address that contains one. */
export function codeFromPaste(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const m = t.match(/[?&]code=([^&#\s]+)/);
  if (m) { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }
  return t.replace(/\s+/g, '');
}

async function tokenCall(body, fetchFn) {
  let res;
  try {
    res = await fetchFn(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  } catch { throw new HealthError('Could not reach Google. Check your connection.', 'network'); }
  let j = null;
  try { j = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !j || !j.access_token) {
    const code = j && j.error, desc = j && j.error_description;
    if (code === 'invalid_grant') throw new HealthError('Google sign-in has expired or was revoked. Connect again.', 'auth', res.status);
    if (code === 'invalid_client' || code === 'unauthorized_client') throw new HealthError(`Google did not accept the client ID or secret${desc ? ` (${desc})` : ''}.`, 'config', res.status);
    if (code === 'redirect_uri_mismatch') throw new HealthError('The redirect address is not registered for this client ID in Google Cloud.', 'config', res.status);
    throw new HealthError(`Google sign-in failed${desc || code ? `: ${desc || code}` : ` (HTTP ${res.status})`}.`, code === 'invalid_request' ? 'config' : 'api', res.status);
  }
  return j;
}

/** Trade the one-time code for tokens. Returns {accessToken, expiresAt, refreshToken, scope}. */
export async function exchangeCode({ code, verifier, clientId, clientSecret, redirectUri }, fetchFn = fetch, nowMs = Date.now()) {
  const body = { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier };
  if (clientSecret) body.client_secret = clientSecret;
  const j = await tokenCall(body, fetchFn);
  if (j.scope && !String(j.scope).split(/\s+/).includes(SCOPE)) throw new HealthError('The health-measurements permission was not ticked on Google\'s consent screen. Connect again and allow it.', 'auth');
  if (!j.refresh_token) throw new HealthError('Google did not return a long-lived sign-in. Remove the app\'s access at myaccount.google.com/permissions and connect again.', 'auth');
  return { accessToken: j.access_token, expiresAt: nowMs + (Number(j.expires_in) || 3600) * 1000, refreshToken: j.refresh_token, scope: j.scope || '' };
}

/** A new short-lived access token from the stored refresh token. */
export async function refreshToken({ refreshToken: rt, clientId, clientSecret }, fetchFn = fetch, nowMs = Date.now()) {
  const body = { grant_type: 'refresh_token', refresh_token: rt, client_id: clientId };
  if (clientSecret) body.client_secret = clientSecret;
  const j = await tokenCall(body, fetchFn);
  return { accessToken: j.access_token, expiresAt: nowMs + (Number(j.expires_in) || 3600) * 1000, refreshToken: j.refresh_token || rt };
}

// ---------- weights ----------
export const gramsToLb = (g) => g / G_PER_LB;

/** Calendar day and wall-clock time of a sample, in the time zone the user was in when it was taken. */
export function sampleDay(st) {
  if (!st) return null;
  const c = st.civilTime;
  if (c && typeof c === 'object' && c.date && c.date.year && c.date.month && c.date.day) {
    const t = c.time || {};
    return { date: `${c.date.year}-${pad(c.date.month)}-${pad(c.date.day)}`, at: `${pad(t.hours || 0)}:${pad(t.minutes || 0)}:${pad(t.seconds || 0)}` };
  }
  if (typeof c === 'string' && /^\d{4}-\d{2}-\d{2}/.test(c)) return { date: c.slice(0, 10), at: c.slice(11, 19) || '00:00:00' };
  const ms = Date.parse(st.physicalTime);
  if (!Number.isFinite(ms)) return null;
  const off = /^-?\d+(\.\d+)?s$/.test(st.utcOffset || '') ? parseFloat(st.utcOffset) : null;
  if (off != null) {
    const d = new Date(ms + off * 1000);
    return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, at: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` };
  }
  const d = new Date(ms); // no offset given: fall back to this device's time zone
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, at: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` };
}

/**
 * One weight per calendar day from a list of API data points: the first weigh-in of each day
 * (the morning reading when there are several, and a stable pick when two sources report the same one).
 * Returns [{date, lb, at}] sorted by date.
 */
export function weightsByDay(points) {
  const days = new Map();
  for (const p of points || []) {
    const w = p && p.weight;
    const g = w && Number(w.weightGrams);
    if (!Number.isFinite(g) || g < 9000 || g > 450000) continue; // 20 lb … 990 lb: the range the app accepts
    const when = sampleDay(w.sampleTime);
    if (!when) continue;
    const cur = days.get(when.date);
    if (!cur || when.at < cur.at) days.set(when.date, { date: when.date, lb: Math.round(gramsToLb(g) * 100) / 100, at: when.at });
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

function apiMessage(j, status) {
  const m = j && j.error && (j.error.message || j.error.status);
  return m ? String(m) : `HTTP ${status}`;
}

/** Every weight data point since a calendar day (YYYY-MM-DD), following pagination. */
export async function listWeights({ accessToken, since }, fetchFn = fetch) {
  const out = [];
  let pageToken = '';
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ filter: `weight.sample_time.civil_time >= "${since}"`, pageSize: '1000' });
    if (pageToken) q.set('pageToken', pageToken);
    let res;
    try { res = await fetchFn(`${WEIGHT_URL}?${q}`, { headers: { Authorization: `Bearer ${accessToken}` } }); } catch { throw new HealthError('Could not reach Google Health. Check your connection.', 'network'); }
    let j = null;
    try { j = await res.json(); } catch { /* not JSON */ }
    if (res.status === 401) throw new HealthError('Google sign-in has expired.', 'auth', 401);
    if (res.status === 403) throw new HealthError(`Google Health refused the request: ${apiMessage(j, 403)}`, 'config', 403);
    if (!res.ok || !j) throw new HealthError(`Google Health error: ${apiMessage(j, res.status)}`, 'api', res.status);
    for (const p of j.dataPoints || []) out.push(p);
    pageToken = j.nextPageToken || '';
    if (!pageToken) break;
  }
  return out;
}

/**
 * Decide what a sync writes. `existing` is the app's Map(date -> {lb, src}); `incoming` comes from weightsByDay;
 * `skip` holds days the user deleted in the app ({date: lb}).
 * Rules: a weight typed into the app or brought in by an import is never replaced; a day already synced from
 * Google follows Google when the value changes; a deleted day stays deleted unless Google's value changes.
 */
export function planMerge(existing, incoming, skip = {}) {
  const set = [], unskip = [];
  for (const w of incoming) {
    const cur = existing.get(w.date);
    if (cur && cur.src !== 'ghealth') continue;
    if (cur && Math.abs(cur.lb - w.lb) < 0.005) continue;
    if (skip[w.date] != null) {
      if (Math.abs(skip[w.date] - w.lb) < 0.005) continue;
      unskip.push(w.date);
    }
    set.push({ date: w.date, lb: w.lb, src: 'ghealth' });
  }
  return { set, unskip };
}
