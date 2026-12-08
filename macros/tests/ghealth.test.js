// Google Health sync: sign-in helpers, reading weights and the merge rules.
// All data here is made up; responses are shaped after the API's published description (v4).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCOPE, TOKEN_URL, WEIGHT_URL, HealthError, newPkce, authUrl, parseReturn, cleanSearch, codeFromPaste,
  exchangeCode, refreshToken, sampleDay, weightsByDay, listWeights, planMerge, gramsToLb,
} from '../js/lib/ghealth.js';

const point = (grams, y, m, d, hh = 7, mm = 0, extra = {}) => ({
  name: `users/1/dataTypes/weight/dataPoints/${y}${m}${d}${hh}${mm}`,
  dataSource: { platform: 'FITBIT', recordingMethod: 'MANUAL' },
  weight: {
    weightGrams: grams,
    sampleTime: { physicalTime: '2026-01-01T00:00:00Z', utcOffset: '-28800s', civilTime: { date: { year: y, month: m, day: d }, time: { hours: hh, minutes: mm } } },
    ...extra,
  },
});
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('PKCE pair: URL-safe verifier, S256 challenge, fresh each time', async () => {
  const a = await newPkce(), b = await newPkce();
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.match(a.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a.verifier, b.verifier);
  assert.notEqual(a.state, b.state);
  // RFC 7636 appendix B test vector, through the same code path
  const fixed = { getRandomValues: (u) => u, subtle: { digest: (alg, data) => crypto.subtle.digest(alg, new TextEncoder().encode('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')) } };
  assert.equal((await newPkce(fixed)).challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('sign-in address asks for offline, read-only health measurements with PKCE', () => {
  const u = new URL(authUrl({ clientId: 'abc.apps.googleusercontent.com', redirectUri: 'https://example.test/macros/', challenge: 'CH', state: 'ST' }));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const q = u.searchParams;
  assert.equal(q.get('client_id'), 'abc.apps.googleusercontent.com');
  assert.equal(q.get('redirect_uri'), 'https://example.test/macros/');
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('scope'), SCOPE);
  assert.ok(SCOPE.endsWith('.readonly'));
  assert.equal(q.get('access_type'), 'offline');
  assert.equal(q.get('prompt'), 'consent');
  assert.equal(q.get('code_challenge'), 'CH');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('state'), 'ST');
});

test('reading Google\'s answer from the address', () => {
  assert.deepEqual(parseReturn('?state=ST&code=4%2F0Abc-d_e&scope=x'), { code: '4/0Abc-d_e', state: 'ST' });
  assert.deepEqual(parseReturn('?error=access_denied&state=ST'), { error: 'access_denied', state: 'ST' });
  assert.equal(parseReturn(''), null);
  assert.equal(parseReturn('?now=2026-12-05T13:41:00'), null);
  assert.equal(parseReturn('?code=abc'), null, 'a code without state is not ours');
  assert.equal(cleanSearch('?now=2026-12-05&state=ST&code=abc&scope=a%20b&authuser=0&prompt=consent'), '?now=2026-12-05');
  assert.equal(cleanSearch('?state=ST&code=abc'), '');
});

test('pasted codes: bare, with spaces, or inside a whole address', () => {
  assert.equal(codeFromPaste('  4/0Abc-d_e \n'), '4/0Abc-d_e');
  assert.equal(codeFromPaste('https://example.test/macros/?state=S&code=4%2F0Abc&scope=x'), '4/0Abc');
  assert.equal(codeFromPaste(''), '');
});

test('code exchange sends the verifier and secret, and returns tokens', async () => {
  let seen;
  const f = async (url, init) => { seen = { url, init }; return reply(200, { access_token: 'AT', expires_in: 3599, refresh_token: 'RT', scope: `openid ${SCOPE}`, token_type: 'Bearer' }); };
  const t = await exchangeCode({ code: 'C', verifier: 'V', clientId: 'ID', clientSecret: 'SEC', redirectUri: 'https://example.test/macros/' }, f, 1000);
  assert.equal(seen.url, TOKEN_URL);
  assert.equal(seen.init.method, 'POST');
  const body = new URLSearchParams(seen.init.body);
  assert.deepEqual(Object.fromEntries(body), { grant_type: 'authorization_code', code: 'C', client_id: 'ID', redirect_uri: 'https://example.test/macros/', code_verifier: 'V', client_secret: 'SEC' });
  assert.deepEqual(t, { accessToken: 'AT', expiresAt: 1000 + 3599000, refreshToken: 'RT', scope: `openid ${SCOPE}` });
});

test('code exchange failures are explained', async () => {
  const args = { code: 'C', verifier: 'V', clientId: 'ID', clientSecret: 'SEC', redirectUri: 'https://example.test/' };
  const fail = (status, body) => assert.rejects(exchangeCode(args, async () => reply(status, body)), HealthError);
  await fail(401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' });
  await fail(400, { error: 'redirect_uri_mismatch' });
  await fail(400, { error: 'invalid_grant', error_description: 'Bad Request' });
  await assert.rejects(exchangeCode(args, async () => reply(200, { access_token: 'AT', expires_in: 3600, refresh_token: 'RT', scope: 'openid' })), /permission was not ticked/);
  await assert.rejects(exchangeCode(args, async () => reply(200, { access_token: 'AT', expires_in: 3600, scope: SCOPE })), /long-lived sign-in/);
  await assert.rejects(exchangeCode(args, async () => { throw new TypeError('Failed to fetch'); }), (e) => e.kind === 'network');
  await assert.rejects(exchangeCode(args, async () => reply(401, { error: 'invalid_client' })), (e) => e.kind === 'config');
});

test('refresh keeps the old refresh token unless Google rotates it; a revoked one asks for a new sign-in', async () => {
  let body;
  const t = await refreshToken({ refreshToken: 'RT', clientId: 'ID', clientSecret: 'SEC' }, async (u, init) => { body = Object.fromEntries(new URLSearchParams(init.body)); return reply(200, { access_token: 'AT2', expires_in: 3600 }); }, 5000);
  assert.deepEqual(body, { grant_type: 'refresh_token', refresh_token: 'RT', client_id: 'ID', client_secret: 'SEC' });
  assert.deepEqual(t, { accessToken: 'AT2', expiresAt: 5000 + 3600000, refreshToken: 'RT' });
  const r = await refreshToken({ refreshToken: 'RT', clientId: 'ID' }, async () => reply(200, { access_token: 'AT3', expires_in: 10, refresh_token: 'RT2' }), 0);
  assert.equal(r.refreshToken, 'RT2');
  await assert.rejects(refreshToken({ refreshToken: 'RT', clientId: 'ID' }, async () => reply(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })), (e) => e.kind === 'auth');
  await assert.rejects(refreshToken({ refreshToken: 'RT', clientId: 'ID' }, async () => reply(503, null)), (e) => e.kind !== 'auth', 'a Google outage must not look like a lost sign-in');
});

test('sample day comes from the civil time, else from the instant and its UTC offset', () => {
  assert.deepEqual(sampleDay({ civilTime: { date: { year: 2026, month: 3, day: 9 }, time: { hours: 6, minutes: 5, seconds: 4 } } }), { date: '2026-03-09', at: '06:05:04' });
  assert.deepEqual(sampleDay({ civilTime: { date: { year: 2026, month: 3, day: 9 } } }), { date: '2026-03-09', at: '00:00:00' });
  // 06:30 UTC on the 10th is 22:30 on the 9th at UTC-8
  assert.deepEqual(sampleDay({ physicalTime: '2026-03-10T06:30:00Z', utcOffset: '-28800s' }), { date: '2026-03-09', at: '22:30:00' });
  assert.deepEqual(sampleDay({ physicalTime: '2026-03-09T20:30:00Z', utcOffset: '19800s' }), { date: '2026-03-10', at: '02:00:00' });
  assert.equal(sampleDay({ physicalTime: 'nonsense' }), null);
  assert.equal(sampleDay(null), null);
});

test('one weight per day: the first weigh-in, converted to pounds', () => {
  const days = weightsByDay([
    point(81500, 2026, 3, 10, 19, 30),      // evening
    point(81000, 2026, 3, 10, 6, 45),       // morning of the same day -> wins
    point(81000, 2026, 3, 10, 6, 45),       // same reading reported by a second source
    point(80800, 2026, 3, 9, 7, 0),
    point(0, 2026, 3, 8),                   // empty reading
    point(5000000, 2026, 3, 7),             // absurd
    { steps: { count: 10 } },               // some other data type
    { weight: { weightGrams: 80000 } },     // no time
  ]);
  assert.deepEqual(days.map((d) => d.date), ['2026-03-09', '2026-03-10']);
  assert.equal(days[1].lb, 178.57);
  assert.equal(days[0].lb, Math.round(gramsToLb(80800) * 100) / 100);
  assert.deepEqual(weightsByDay(undefined), []);
});

test('weights are listed with a civil-date filter and every page is followed', async () => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: new URL(url), init });
    return calls.length === 1 ? reply(200, { dataPoints: [point(81000, 2026, 3, 10)], nextPageToken: 'NEXT' }) : reply(200, { dataPoints: [point(80800, 2026, 3, 9)] });
  };
  const pts = await listWeights({ accessToken: 'AT', since: '2026-02-08' }, f);
  assert.equal(pts.length, 2);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, WEIGHT_URL);
  assert.equal(calls[0].url.searchParams.get('filter'), 'weight.sample_time.civil_time >= "2026-02-08"');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer AT');
  assert.equal(calls[0].url.searchParams.get('pageToken'), null);
  assert.equal(calls[1].url.searchParams.get('pageToken'), 'NEXT');
  assert.deepEqual(await listWeights({ accessToken: 'AT', since: '2026-02-08' }, async () => reply(200, {})), [], 'no weigh-ins is an empty object');
});

test('API errors carry what to do next', async () => {
  const run = (status, body) => listWeights({ accessToken: 'AT', since: '2026-02-08' }, async () => reply(status, body));
  await assert.rejects(run(401, { error: { code: 401, status: 'UNAUTHENTICATED' } }), (e) => e.kind === 'auth' && e.status === 401);
  await assert.rejects(run(403, { error: { message: 'Google Health API has not been used in project 1 before or it is disabled.' } }), (e) => e.kind === 'config' && /has not been used/.test(e.message));
  await assert.rejects(run(400, { error: { message: 'Invalid filter' } }), /Invalid filter/);
  await assert.rejects(run(500, null), /HTTP 500/);
  await assert.rejects(listWeights({ accessToken: 'AT', since: '2026-02-08' }, async () => { throw new TypeError('offline'); }), (e) => e.kind === 'network');
});

test('merge: fills empty days, follows Google on synced days, never touches typed or imported weights', () => {
  const existing = new Map([
    ['2026-03-06', { date: '2026-03-06', lb: 180 }],                    // imported
    ['2026-03-07', { date: '2026-03-07', lb: 179.5, src: 'app' }],      // typed in the app
    ['2026-03-08', { date: '2026-03-08', lb: 179, src: 'ghealth' }],    // synced earlier, unchanged
    ['2026-03-09', { date: '2026-03-09', lb: 178, src: 'ghealth' }],    // synced earlier, corrected in Google since
  ]);
  const incoming = [
    { date: '2026-03-06', lb: 181 }, { date: '2026-03-07', lb: 181 }, { date: '2026-03-08', lb: 179 },
    { date: '2026-03-09', lb: 178.4 }, { date: '2026-03-10', lb: 177.9 },
  ];
  const plan = planMerge(existing, incoming);
  assert.deepEqual(plan.set, [{ date: '2026-03-09', lb: 178.4, src: 'ghealth' }, { date: '2026-03-10', lb: 177.9, src: 'ghealth' }]);
  assert.deepEqual(plan.unskip, []);
  assert.deepEqual(planMerge(existing, []).set, []);
});

test('merge: a weigh-in deleted in the app stays deleted until Google reports a different value', () => {
  const incoming = [{ date: '2026-03-10', lb: 177.9 }];
  assert.deepEqual(planMerge(new Map(), incoming, { '2026-03-10': 177.9 }), { set: [], unskip: [] });
  assert.deepEqual(planMerge(new Map(), incoming, { '2026-03-10': 185 }), { set: [{ date: '2026-03-10', lb: 177.9, src: 'ghealth' }], unskip: ['2026-03-10'] });
});
