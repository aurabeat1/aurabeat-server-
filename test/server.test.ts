import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { app } from '../src/server.js';
import { publicId } from '../src/normalize.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig();

test('GET /health returns ok', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.payload), { ok: true });
});

test('GET / returns modern web portal', async () => {
  const res = await app.inject({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] ?? '', /text\/html/);
  assert.match(res.payload, /AuraBeat Addon/);
  assert.match(res.payload, /addon-url/);
  assert.match(res.payload, /generateNewLink/);
});

test('GET /tv returns lightweight legacy TV page', async () => {
  const res = await app.inject({ method: 'GET', url: '/tv' });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] ?? '', /text\/html/);
  assert.match(res.payload, /AuraBeat Addon TV/);
  assert.match(res.payload, /doSearch/);
});

test('GET /api/telemetry returns telemetry data', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/telemetry' });
  assert.equal(res.statusCode, 200);
  const data = JSON.parse(res.payload);
  assert.equal(data.status, 'operational');
  assert.ok(Array.isArray(data.sources));
});

test('GET /manifest.json returns valid BitChord contract', async () => {
  const res = await app.inject({ method: 'GET', url: '/manifest.json' });
  assert.equal(res.statusCode, 200);
  const data = JSON.parse(res.payload);
  assert.equal(data.id, 'com.bitchord.qobuz');
  assert.deepEqual(data.resources, ['search', 'stream']);
  assert.equal(data.allowDownloads, 0);
  assert.ok(Array.isArray(data.settings));
});

test('GET /u/:userSlug/manifest.json returns valid personal gateway manifest', async () => {
  const res = await app.inject({ method: 'GET', url: '/u/user-abc-123/manifest.json' });
  assert.equal(res.statusCode, 200);
  const data = JSON.parse(res.payload);
  assert.equal(data.id, 'com.bitchord.qobuz');
  assert.deepEqual(data.resources, ['search', 'stream']);
  assert.equal(data.allowDownloads, 0);
});

test('Isolated manifests (/a through /f) return valid playback-only manifests', async () => {
  const prefixes = ['/a', '/b', '/c', '/d', '/e', '/f'];
  for (const prefix of prefixes) {
    const res = await app.inject({ method: 'GET', url: `${prefix}/manifest.json` });
    assert.equal(res.statusCode, 200);
    const data = JSON.parse(res.payload);
    assert.match(data.id, /^com\.bitchord\.qobuz\./);
    assert.deepEqual(data.resources, ['search', 'stream']);
    assert.equal(data.allowDownloads, 0);
  }
});

test('GET /search requires q parameter', async () => {
  const res = await app.inject({ method: 'GET', url: '/search' });
  assert.equal(res.statusCode, 400);
});

test('GET /search rejects invalid quality', async () => {
  const res = await app.inject({ method: 'GET', url: '/search?q=test&quality=INVALID' });
  assert.equal(res.statusCode, 400);
});

test('GET /search accepts max and hi-res quality aliases as LOSSLESS', async () => {
  const { parseQuality } = await import('../src/server.js');
  for (const q of ['max', 'MAX', 'hi_res', 'HI_RES_LOSSLESS', '192khz', '27', 'flac', 'cd', 'atmos']) {
    assert.equal(parseQuality(q), 'LOSSLESS');
  }
  for (const q of ['high', '320', 'mp3', 'aac']) {
    assert.equal(parseQuality(q), 'HIGH');
  }
  for (const q of ['low', '128', '96', 'saver']) {
    assert.equal(parseQuality(q), 'LOW');
  }
  const bad = await app.inject({ method: 'GET', url: '/search?q=test&quality=INVALID' });
  assert.equal(bad.statusCode, 400);
});

test('GET /stream rejects malformed id', async () => {
  const res = await app.inject({ method: 'GET', url: '/stream/not_a_valid_id' });
  assert.equal(res.statusCode, 404);
});

test('GET /stream rejects tampered signed id', async () => {
  const validId = publicId({ upstreamId: '12345', title: 'Test Track' }, config.idSecret);
  const tampered = `${validId.slice(0, -1)}x`;
  const res = await app.inject({ method: 'GET', url: `/stream/${tampered}` });
  assert.equal(res.statusCode, 404);
});

test('GET /api/auth/config returns Supabase config', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/auth/config' });
  assert.equal(res.statusCode, 200);
  const data = JSON.parse(res.payload);
  assert.ok(data.supabaseUrl);
  assert.ok(data.supabaseKey);
});

import { createAuthToken } from '../src/auth.js';

function makeAuthHeader(email: string, id = `usr_${email}`): string {
  const token = createAuthToken(
    { id, email, name: 'Test User', provider: 'google', createdAt: Date.now() },
    config.idSecret,
  );
  return `Bearer ${token}`;
}

test('POST /api/user/claim-addon requires auth, enforces anti-sybil, and sets __rz_tracker cookie', async () => {
  const randomEmail1 = `user_${Date.now()}_1@example.com`;
  const randomEmail2 = `user_${Date.now()}_2@example.com`;

  // 0. Unauthenticated claim-addon must be rejected with 401
  const unauthClaim = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    payload: { customSlug: `rz-unauth-${Date.now().toString(36)}` },
  });
  assert.equal(unauthClaim.statusCode, 401);

  // 1. First claim with authenticated email 1
  const res1 = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { authorization: makeAuthHeader(randomEmail1) },
    payload: { customSlug: `rz-test-${Date.now().toString(36)}` },
  });
  assert.equal(res1.statusCode, 200);
  const data1 = JSON.parse(res1.payload);
  assert.equal(data1.ok, true);
  assert.ok(data1.slug);
  assert.equal(data1.email, randomEmail1);

  // Extract set-cookie
  const setCookie = res1.headers['set-cookie'];
  assert.ok(setCookie, 'Must set __rz_tracker cookie');
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const trackerMatch = cookieHeader.match(/__rz_tracker=([^;]+)/);
  assert.ok(trackerMatch, 'Tracker cookie present');
  const trackerCookie = trackerMatch[0];

  // 2. Repeat claim with SAME email and SAME cookie -> succeeds and returns existing slug
  const res2 = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { cookie: trackerCookie, authorization: makeAuthHeader(randomEmail1) },
    payload: {},
  });
  assert.equal(res2.statusCode, 200);
  const data2 = JSON.parse(res2.payload);
  assert.equal(data2.ok, true);
  assert.equal(data2.slug, data1.slug);

  // 3. Sybil attempt: SAME cookie, DIFFERENT authenticated email -> must reject with 403 SYBIL_DETECTED
  const res3 = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { cookie: trackerCookie, authorization: makeAuthHeader(randomEmail2) },
    payload: {},
  });
  assert.equal(res3.statusCode, 403);
  const data3 = JSON.parse(res3.payload);
  assert.equal(data3.ok, false);
  assert.equal(data3.code, 'SYBIL_DETECTED');
  assert.match(data3.error, /Device already registered to another account/);

  // 4. Zombie Tracker Resurrection: NO cookie sent, but zombieTracker provided -> resurrects cookie & blocks sybil
  const rawTrackerToken = trackerMatch[1];
  const resZombie = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { authorization: makeAuthHeader(`user_${Date.now()}_3@example.com`) },
    payload: { zombieTracker: rawTrackerToken },
  });
  assert.equal(resZombie.statusCode, 403);
  const dataZombie = JSON.parse(resZombie.payload);
  assert.equal(dataZombie.code, 'SYBIL_DETECTED');
  assert.ok(resZombie.headers['set-cookie'], 'Must resurrect __rz_tracker cookie');

  // 5. Hardware Fingerprint Anti-Sybil: Brand new cookie and no zombieTracker, but matching hardware signature
  const testHwFingerprint = randomBytes(32).toString('hex');
  const hwEmail1 = `user_${Date.now()}_hw1@example.com`;
  const hwEmail2 = `user_${Date.now()}_hw2@example.com`;

  const resHw1 = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { authorization: makeAuthHeader(hwEmail1) },
    payload: { hardwareFingerprint: testHwFingerprint },
  });
  assert.equal(resHw1.statusCode, 200);

  // Sybil with cleared cookies & fresh IP, but same hardware fingerprint
  const resHw2 = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { authorization: makeAuthHeader(hwEmail2) },
    payload: { hardwareFingerprint: testHwFingerprint },
  });
  assert.equal(resHw2.statusCode, 403);
  const dataHw2 = JSON.parse(resHw2.payload);
  assert.equal(dataHw2.code, 'SYBIL_DETECTED');
  assert.match(dataHw2.error, /Hardware signature already registered/);

  // 6. Disposable Email Rejection
  const resDisposable = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { authorization: makeAuthHeader('baduser@tempmail.com') },
    payload: {},
  });
  assert.equal(resDisposable.statusCode, 400);
  const dataDisposable = JSON.parse(resDisposable.payload);
  assert.match(dataDisposable.error, /Disposable or temporary email/);

  // 7. Check quota endpoint (requires auth + owner isolation)
  const unauthQuota = await app.inject({ method: 'GET', url: `/api/user/quota/${data1.slug}` });
  assert.equal(unauthQuota.statusCode, 401);

  const otherQuota = await app.inject({
    method: 'GET',
    url: `/api/user/quota/${data1.slug}`,
    headers: { authorization: makeAuthHeader(randomEmail2) },
  });
  assert.equal(otherQuota.statusCode, 403);

  const quotaRes = await app.inject({
    method: 'GET',
    url: `/api/user/quota/${data1.slug}`,
    headers: { authorization: makeAuthHeader(randomEmail1) },
  });
  assert.equal(quotaRes.statusCode, 200);
  const quotaData = JSON.parse(quotaRes.payload);
  assert.equal(quotaData.ok, true);
  assert.equal(quotaData.quota.maxStreams, 500);
  assert.equal(quotaData.quota.maxDevices, 2);
  assert.equal(quotaData.quota.maxIps, 15);
});

test('Admin Console endpoints: auth, overview, provider toggling, and link revocation', async () => {
  // 1. GET /admin returns HTML portal
  const adminHtmlRes = await app.inject({ method: 'GET', url: '/admin' });
  assert.equal(adminHtmlRes.statusCode, 200);
  assert.match(adminHtmlRes.payload, /AuraBeat Addon/);
  assert.match(adminHtmlRes.payload, /Master Admin Access/);

  // 2. Overview requires auth
  const unauthRes = await app.inject({ method: 'GET', url: '/api/admin/overview' });
  assert.equal(unauthRes.statusCode, 401);

  // 3. Login with wrong password
  const badLoginRes = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { password: 'wrong-password-123' },
  });
  assert.equal(badLoginRes.statusCode, 401);

  // 4. Login with correct password
  const goodLoginRes = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { password: config.adminPassword },
  });
  assert.equal(goodLoginRes.statusCode, 200);
  const loginData = JSON.parse(goodLoginRes.payload);
  assert.equal(loginData.ok, true);
  assert.ok(loginData.token);

  const adminCookie = goodLoginRes.headers['set-cookie'];
  const cookies = (Array.isArray(adminCookie) ? adminCookie : [adminCookie].filter(Boolean)) as string[];
  const sessionCookieHeader = cookies.find((c) => c?.includes('__rz_admin_session'));
  assert.ok(sessionCookieHeader, 'Must set __rz_admin_session');
  const sessionMatch = sessionCookieHeader.match(/__rz_admin_session=([^;]+)/);
  assert.ok(sessionMatch);
  const sessionCookie = sessionMatch[0];

  // 5. Authorized overview (via cookie)
  const authOverviewRes = await app.inject({
    method: 'GET',
    url: '/api/admin/overview',
    headers: { cookie: sessionCookie },
  });
  assert.equal(authOverviewRes.statusCode, 200);
  const overviewData = JSON.parse(authOverviewRes.payload);
  assert.equal(overviewData.ok, true);
  assert.ok(typeof overviewData.totalAddons === 'number');

  // 6. List providers (via Bearer token)
  const provRes = await app.inject({
    method: 'GET',
    url: '/api/admin/providers',
    headers: { authorization: `Bearer ${loginData.token}` },
  });
  assert.equal(provRes.statusCode, 200);
  const provData = JSON.parse(provRes.payload);
  assert.ok(Array.isArray(provData.providers));

  // 7. Toggle provider enabled state
  const toggleRes = await app.inject({
    method: 'POST',
    url: '/api/admin/providers/toggle',
    headers: { cookie: sessionCookie },
    payload: { id: 'monochrome', enabled: false },
  });
  assert.equal(toggleRes.statusCode, 200);

  // Restore provider to enabled
  await app.inject({
    method: 'POST',
    url: '/api/admin/providers/toggle',
    headers: { cookie: sessionCookie },
    payload: { id: 'monochrome', enabled: true },
  });
});

test('Direct Auth endpoints: providers, guest session, and me', async () => {
  // 1. Providers list
  const provRes = await app.inject({ method: 'GET', url: '/api/auth/providers' });
  assert.equal(provRes.statusCode, 200);
  const provData = JSON.parse(provRes.payload);
  assert.equal(provData.guest, true);

  // 2. Unauthenticated /api/auth/me
  const unauthMe = await app.inject({ method: 'GET', url: '/api/auth/me' });
  assert.equal(unauthMe.statusCode, 200);
  const unauthData = JSON.parse(unauthMe.payload);
  assert.equal(unauthData.authenticated, false);

  // 3. Create guest session
  const guestRes = await app.inject({ method: 'POST', url: '/api/auth/guest' });
  assert.equal(guestRes.statusCode, 200);
  const guestData = JSON.parse(guestRes.payload);
  assert.equal(guestData.ok, true);
  assert.equal(guestData.user.provider, 'guest');
  assert.ok(guestData.token);

  const guestCookies = (Array.isArray(guestRes.headers['set-cookie'])
    ? guestRes.headers['set-cookie']
    : [guestRes.headers['set-cookie']].filter(Boolean)) as string[];
  const authCookieHeader = guestCookies.find(c => c?.includes('__rz_auth_session'));
  assert.ok(authCookieHeader, 'Must set __rz_auth_session');
  const authCookie = authCookieHeader.match(/__rz_auth_session=([^;]+)/)![0];

  // 4. Authenticated /api/auth/me using session cookie
  const authMe = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { cookie: authCookie },
  });
  assert.equal(authMe.statusCode, 200);
  const meData = JSON.parse(authMe.payload);
  assert.equal(meData.authenticated, true);
  assert.equal(meData.user.id, guestData.user.id);

  // 5. Claim addon using guest session
  const claimRes = await app.inject({
    method: 'POST',
    url: '/api/user/claim-addon',
    headers: { cookie: authCookie },
    payload: {},
  });
  assert.equal(claimRes.statusCode, 200);
  const claimData = JSON.parse(claimRes.payload);
  assert.equal(claimData.ok, true);
  assert.equal(claimData.email, guestData.user.email);
});

test('GET /api/audio/capabilities and /api/telemetry expose non-certified spatial metadata', async () => {
  const capRes = await app.inject({ method: 'GET', url: '/api/audio/capabilities' });
  assert.equal(capRes.statusCode, 200);
  const caps = JSON.parse(capRes.payload);
  assert.equal(caps.dolbyCertified, false);
  assert.equal(typeof caps.autoInspectEnabled, 'boolean');
  assert.equal(typeof caps.upstreamClaimsAtmos, 'boolean');
  assert.equal(typeof caps.upstreamSuppliedAtmosStream, 'boolean');
  assert.equal(typeof caps.atmosIndependentlyVerified, 'boolean');
  assert.ok(Array.isArray(caps.unsupportedReasons));
  assert.ok(caps.verificationModel);
  assert.equal(caps.verificationModel.upstreamHintsAreUnverified, true);
  assert.ok(Array.isArray(caps.providers));
  assert.ok(caps.providers.some((p: any) => p.id === 'instable' && p.atmosSelectionSupported === false && p.forwardsAtmosQuery === false));
  assert.ok(caps.providers.some((p: any) => p.id === 'deezer' && p.forwardsAtmosQuery === true && p.atmosSelectionSupported === false && p.canSupplyAtmos === 'unverified'));
  assert.equal(caps.capabilities.detection.distinguishesEac3FromJoc, true);
  assert.equal(caps.capabilities.passthrough.preservesOriginalBytes, true);
  assert.equal(caps.capabilities.passthrough.rangeRequests, true);

  const telRes = await app.inject({ method: 'GET', url: '/api/telemetry' });
  assert.equal(telRes.statusCode, 200);
  const tel = JSON.parse(telRes.payload);
  assert.equal(tel.status, 'operational');
  assert.ok(tel.audioCapabilities);
  assert.equal(tel.audioCapabilities.dolbyCertified, false);
});

test('atmos query validation and clear unavailable handling on non-Atmos endpoints', async () => {
  const badAtmos = await app.inject({ method: 'GET', url: '/search?q=test&atmos=invalid_mode' });
  assert.equal(badAtmos.statusCode, 400);

  const nonAtmosSearch = await app.inject({ method: 'GET', url: '/f/search?q=test&atmos=true' });
  assert.equal(nonAtmosSearch.statusCode, 200);
  const searchData = JSON.parse(nonAtmosSearch.payload);
  assert.deepEqual(searchData.tracks, []);
  assert.equal(searchData.atmosAvailable, false);

  const validId = publicId({ upstreamId: 'instable:44900294', title: 'Hotel California' }, config.idSecret);
  const nonAtmosStream = await app.inject({ method: 'GET', url: `/stream/${validId}?atmos=true` });
  assert.equal(nonAtmosStream.statusCode, 404);
  const errData = JSON.parse(nonAtmosStream.payload);
  assert.match(errData.error, /Atmos rendition is unavailable/i);
});

test('Public addon endpoints emit CORS headers and handle OPTIONS preflight without exposing admin routes', async () => {
  const manifestRes = await app.inject({ method: 'GET', url: '/manifest.json' });
  assert.equal(manifestRes.statusCode, 200);
  assert.equal(manifestRes.headers['access-control-allow-origin'], '*');

  const userManifestRes = await app.inject({ method: 'GET', url: '/u/rz-test-slug/manifest.json' });
  assert.equal(userManifestRes.statusCode, 200);
  assert.equal(userManifestRes.headers['access-control-allow-origin'], '*');

  const preflightRes = await app.inject({ method: 'OPTIONS', url: '/manifest.json' });
  assert.equal(preflightRes.statusCode, 204);
  assert.equal(preflightRes.headers['access-control-allow-origin'], '*');
  assert.match(String(preflightRes.headers['access-control-allow-methods'] ?? ''), /GET/);

  const adminRes = await app.inject({ method: 'GET', url: '/api/admin/overview' });
  assert.equal(adminRes.headers['access-control-allow-origin'], undefined);
});

test('Vercel serverless handler (api/index.ts) serves /health and /manifest.json', async () => {
  const http = await import('node:http');
  const { default: vercelHandler } = await import('../api/index.js');
  const server = http.createServer((req, res) => {
    void vercelHandler(req, res);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address() as { port: number };
    const healthRes = await fetch(`http://127.0.0.1:${addr.port}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    const manifestRes = await fetch(`http://127.0.0.1:${addr.port}/manifest.json`);
    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.headers.get('access-control-allow-origin'), '*');
    const manifest = await manifestRes.json() as { id?: string; resources?: string[] };
    assert.equal(manifest.id, 'com.bitchord.qobuz');
    assert.deepEqual(manifest.resources, ['search', 'stream']);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test.after(async () => {
  await app.close();
});
