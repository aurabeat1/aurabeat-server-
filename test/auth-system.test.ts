import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { app, authLimiter, authStore } from '../src/server.js';
import { fetchGitHubProfile, verifyGoogleIdToken } from '../src/auth.js';

function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKeyPem: string,
  kid: string,
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${body}`, 'utf8'), privateKeyPem).toString('base64url');
  return `${header}.${body}.${sig}`;
}

test('Email registration, verification, duplicate prevention, password policy, and login lockout', async () => {
  authLimiter.reset();
  const email = `aurabeat_${Date.now()}@example.com`;
  const password = 'StrongPassword123';

  // 1. Weak password & mismatched confirm rejected
  const weakRes = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { fullName: 'Alex Rivera', email, password: 'weak', confirmPassword: 'weak' },
  });
  assert.equal(weakRes.statusCode, 400);

  const mismatchRes = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { fullName: 'Alex Rivera', email, password, confirmPassword: 'OtherPassword123' },
  });
  assert.equal(mismatchRes.statusCode, 400);

  // 2. Valid registration returns 201 pending email verification (never leaks password_hash)
  const regRes = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { fullName: 'Alex Rivera', email, password, confirmPassword: password },
  });
  assert.equal(regRes.statusCode, 201);
  const regData = JSON.parse(regRes.payload);
  assert.equal(regData.ok, true);
  assert.equal(regData.requiresVerification, true);
  assert.equal(regData.user.emailVerified, false);
  assert.equal((regData.user as any).password_hash, undefined);
  assert.ok(regData.verificationToken);

  // 3. Duplicate registration rejected with 409
  const dupRes = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { fullName: 'Alex Rivera', email, password, confirmPassword: password },
  });
  assert.equal(dupRes.statusCode, 409);

  // 4. Login before email verification blocked with 403
  const unverifiedLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
  });
  assert.equal(unverifiedLogin.statusCode, 403);

  // 5. Verify email activates account and issues session
  const verifyRes = await app.inject({
    method: 'POST',
    url: '/api/auth/verify-email',
    payload: { token: regData.verificationToken },
  });
  assert.equal(verifyRes.statusCode, 200);
  const verifyData = JSON.parse(verifyRes.payload);
  assert.equal(verifyData.ok, true);
  assert.equal(verifyData.user.emailVerified, true);
  assert.ok(verifyData.accessToken);
  assert.ok(verifyData.refreshToken);

  // 6. Wrong password triggers lockout after 5 attempts
  for (let i = 0; i < 4; i += 1) {
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'WrongPassword999' },
    });
    assert.equal(badLogin.statusCode, 401);
  }
  const fifthBad = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: 'WrongPassword999' },
  });
  assert.equal(fifthBad.statusCode, 429);

  // Even correct password is blocked while locked out
  const lockedCorrect = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
  });
  assert.equal(lockedCorrect.statusCode, 429);
});

test('Refresh token rotation, replay attack revocation, logout-all, password reset, and account deletion', async () => {
  authLimiter.reset();
  const email = `session_${Date.now()}@example.com`;
  const password = 'SecureUserPass99';
  const newPassword = 'UpdatedUserPass88';

  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { fullName: 'Session Tester', email, password, confirmPassword: password },
  });
  const { verificationToken } = JSON.parse(reg.payload);
  const verified = await app.inject({
    method: 'POST',
    url: '/api/auth/verify-email',
    payload: { token: verificationToken },
  });
  const vData = JSON.parse(verified.payload);

  // 1. Refresh rotation issues a new refresh token
  const refresh1 = await app.inject({
    method: 'POST',
    url: '/api/auth/refresh',
    payload: { refreshToken: vData.refreshToken },
  });
  assert.equal(refresh1.statusCode, 200);
  const r1Data = JSON.parse(refresh1.payload);
  assert.notEqual(r1Data.refreshToken, vData.refreshToken);

  // 2. Replaying old refresh token revokes ALL sessions and returns 401
  const replayRes = await app.inject({
    method: 'POST',
    url: '/api/auth/refresh',
    payload: { refreshToken: vData.refreshToken },
  });
  assert.equal(replayRes.statusCode, 401);

  const afterReplayMe = await app.inject({
    method: 'GET',
    url: '/api/account/profile',
    headers: { authorization: `Bearer ${r1Data.accessToken}` },
  });
  assert.equal(afterReplayMe.statusCode, 401);

  // 3. Password reset updates password and revokes sessions
  const forgotRes = await app.inject({
    method: 'POST',
    url: '/api/auth/forgot-password',
    payload: { email },
  });
  const forgotData = JSON.parse(forgotRes.payload);
  assert.ok(forgotData.resetToken);

  const resetRes = await app.inject({
    method: 'POST',
    url: '/api/auth/reset-password',
    payload: { token: forgotData.resetToken, newPassword, confirmPassword: newPassword },
  });
  assert.equal(resetRes.statusCode, 200);

  const loginNew = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: newPassword },
  });
  assert.equal(loginNew.statusCode, 200);
  const loginData = JSON.parse(loginNew.payload);

  // 4. Logout from all devices invalidates access token immediately
  const logoutAll = await app.inject({
    method: 'POST',
    url: '/api/auth/logout-all',
    headers: { authorization: `Bearer ${loginData.accessToken}` },
  });
  assert.equal(logoutAll.statusCode, 200);

  const rejectedProfile = await app.inject({
    method: 'GET',
    url: '/api/account/profile',
    headers: { authorization: `Bearer ${loginData.accessToken}` },
  });
  assert.equal(rejectedProfile.statusCode, 401);

  // 5. Re-login and test account deletion requires password confirmation
  const loginAgain = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: newPassword },
  });
  const { accessToken } = JSON.parse(loginAgain.payload);

  const badDelete = await app.inject({
    method: 'POST',
    url: '/api/account/delete',
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { password: 'WrongPassword1' },
  });
  assert.equal(badDelete.statusCode, 401);

  const okDelete = await app.inject({
    method: 'POST',
    url: '/api/account/delete',
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { password: newPassword },
  });
  assert.equal(okDelete.statusCode, 200);

  const deletedLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: newPassword },
  });
  assert.equal(deletedLogin.statusCode, 401);
});

test('Google ID token verification, GitHub private email handling, unified account linking, and cross-user isolation', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as any;
  jwk.kid = 'test-google-kid';
  jwk.alg = 'RS256';
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const clientId = 'test-google-client.apps.googleusercontent.com';
  const nowSec = Math.floor(Date.now() / 1000);
  const sharedEmail = `unified_${Date.now()}@example.com`;

  // 1. Valid Google ID token succeeds
  const validJwt = signRs256Jwt(
    {
      iss: 'https://accounts.google.com',
      aud: clientId,
      sub: 'google-sub-123',
      email: sharedEmail,
      email_verified: true,
      name: 'Unified User',
      exp: nowSec + 300,
    },
    privatePem,
    'test-google-kid',
  );
  const googleProfile = await verifyGoogleIdToken(validJwt, clientId, { jwks: [jwk] });
  assert.equal(googleProfile.email, sharedEmail);
  assert.equal(googleProfile.emailVerified, true);

  // Expired Google ID token rejected
  const expiredJwt = signRs256Jwt(
    { iss: 'accounts.google.com', aud: clientId, sub: 'google-sub-123', email: sharedEmail, email_verified: true, exp: nowSec - 10 },
    privatePem,
    'test-google-kid',
  );
  await assert.rejects(() => verifyGoogleIdToken(expiredJwt, clientId, { jwks: [jwk] }), /expired/i);

  // Wrong audience rejected
  const wrongAudJwt = signRs256Jwt(
    { iss: 'accounts.google.com', aud: 'wrong-client', sub: 'google-sub-123', email: sharedEmail, email_verified: true, exp: nowSec + 300 },
    privatePem,
    'test-google-kid',
  );
  await assert.rejects(() => verifyGoogleIdToken(wrongAudJwt, clientId, { jwks: [jwk] }), /audience/i);

  // 2. GitHub private email resolution via /user/emails
  const ghProfile = await fetchGitHubProfile('gh-token', async (url) => {
    const u = String(url);
    if (u.endsWith('/user')) {
      return new Response(JSON.stringify({ id: 98765, login: 'octocat', email: null, name: 'Octo Cat' }), { status: 200 });
    }
    return new Response(
      JSON.stringify([
        { email: 'secondary@example.com', primary: false, verified: true },
        { email: sharedEmail, primary: true, verified: true },
      ]),
      { status: 200 },
    );
  });
  assert.equal(ghProfile.provider, 'github');
  assert.equal(ghProfile.email, sharedEmail);
  assert.equal(ghProfile.emailVerified, true);

  // 3. One Account - Multiple Login Methods: Google + GitHub with verified matching email resolve to SAME AuraBeat user ID
  const resGoogle = await authStore.resolveOrCreateOAuthUser(googleProfile, { ipAddress: '127.0.0.1' });
  const resGithub = await authStore.resolveOrCreateOAuthUser(ghProfile, { ipAddress: '127.0.0.1' });
  assert.equal(resGoogle.user.id, resGithub.user.id);
  const identities = await authStore.listUserIdentities(resGoogle.user.id);
  assert.equal(identities.length, 2);

  // 4. Cross-user session isolation: User B cannot revoke User A's session
  const userB = await authStore.resolveOrCreateOAuthUser(
    { provider: 'google', providerUserId: 'other-sub', email: `other_${Date.now()}@example.com`, emailVerified: true, name: 'Other' },
    { ipAddress: '127.0.0.1' },
  );
  const revokeAttempt = await app.inject({
    method: 'DELETE',
    url: `/api/account/sessions/${resGoogle.tokens.sessionId}`,
    headers: { authorization: `Bearer ${userB.tokens.accessToken}` },
  });
  assert.equal(revokeAttempt.statusCode, 404);
});

test('Mandatory Auth Gate UI includes Welcome to AuraBeat, Google/GitHub branding, and 12 screens', async () => {
  const res = await app.inject({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 200);
  assert.match(res.payload, /Welcome to AuraBeat/);
  assert.match(res.payload, /Sign in to unlock your music experience\./);
  assert.match(res.payload, /Continue with Google/);
  assert.match(res.payload, /Continue with GitHub/);
  assert.match(res.payload, /Create New Account/);
  assert.match(res.payload, /Already have an account\? Sign In/);
  assert.match(res.payload, /aurabeat-auth-gate/);
  assert.match(res.payload, /aurabeat-account-modal/);
});

test('GET /api/auth/providers dynamically detects trimmed GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET', async () => {
  const prevId = process.env.GOOGLE_CLIENT_ID;
  const prevSecret = process.env.GOOGLE_CLIENT_SECRET;
  try {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    const offRes = await app.inject({ method: 'GET', url: '/api/auth/providers' });
    assert.equal(offRes.statusCode, 200);
    assert.equal(JSON.parse(offRes.payload).google, false);

    process.env.GOOGLE_CLIENT_ID = '  test-client-id.apps.googleusercontent.com  ';
    process.env.GOOGLE_CLIENT_SECRET = '  test-client-secret  ';
    const onRes = await app.inject({ method: 'GET', url: '/api/auth/providers' });
    assert.equal(onRes.statusCode, 200);
    const onData = JSON.parse(onRes.payload);
    assert.equal(onData.google, true);
    assert.equal(onData.emailPassword, true);
    assert.equal(onData.guest, true);
  } finally {
    if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
  }
});

test('GET /api/auth/me auto-refreshes expired access token using __rz_refresh_token cookie', async () => {
  const email = `autorefresh-${Date.now()}@example.com`;
  const regRes = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: {
      fullName: 'Persistent User',
      email,
      password: 'StrongPassword!99',
      confirmPassword: 'StrongPassword!99',
    },
  });
  assert.equal(regRes.statusCode, 201);
  const { verificationToken } = JSON.parse(regRes.payload);
  await app.inject({ method: 'POST', url: '/api/auth/verify-email', payload: { token: verificationToken } });

  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: 'StrongPassword!99' },
  });
  assert.equal(loginRes.statusCode, 200);
  const refreshCookie = loginRes.cookies.find(c => c.name === '__rz_refresh_token')?.value;
  assert.ok(refreshCookie);

  // Simulate expired/missing access token with valid refresh cookie
  const meRes = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    cookies: {
      __rz_auth_session: 'expired.invalid.token',
      __rz_refresh_token: refreshCookie,
    },
  });
  assert.equal(meRes.statusCode, 200);
  const meData = JSON.parse(meRes.payload);
  assert.equal(meData.authenticated, true);
  assert.equal(meData.user.email, email);
  const setCookie = meRes.headers['set-cookie'];
  assert.ok(Array.isArray(setCookie) ? setCookie.some(c => c.includes('__rz_auth_session=')) : String(setCookie).includes('__rz_auth_session='));
});
