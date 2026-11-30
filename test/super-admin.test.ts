import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../src/server.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig();

test('GET /admin serves Super Admin console with valid inline JS and no hardcoded passwords', async () => {
  const res = await app.inject({ method: 'GET', url: '/admin' });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'] ?? '', /text\/html/);
  assert.match(res.payload, /AuraBeat Super Admin/);
  assert.doesNotMatch(res.payload, new RegExp(config.adminPassword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const scripts = [...res.payload.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0);
  for (const match of scripts) {
    assert.doesNotThrow(() => new Function(match[1]));
  }
});

test('Admin routes reject unauthenticated requests with 401', async () => {
  for (const url of [
    '/api/admin/overview',
    '/api/admin/users',
    '/api/admin/analytics',
    '/api/admin/server',
    '/api/admin/music',
    '/api/admin/providers',
    '/api/admin/subscriptions',
    '/api/admin/feedback',
    '/api/admin/config',
    '/api/admin/backups',
    '/api/admin/admins',
    '/api/admin/audit-logs',
  ]) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 401, `Expected 401 for ${url}`);
  }
});

test('Super Admin login, RBAC, all 10 modules, and logout-all work end-to-end', async () => {
  // Invalid login rejected
  const badLogin = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { username: config.adminUsername, password: 'wrong-password' },
  });
  assert.equal(badLogin.statusCode, 401);

  // Valid SUPER_ADMIN login
  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { username: config.adminUsername, password: config.adminPassword },
  });
  assert.equal(loginRes.statusCode, 200);
  const loginData = JSON.parse(loginRes.payload);
  assert.equal(loginData.ok, true);
  assert.equal(loginData.admin.role, 'SUPER_ADMIN');
  const authHeader = { authorization: `Bearer ${loginData.token}` };

  // 1. Dashboard Overview
  const ovRes = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: authHeader });
  assert.equal(ovRes.statusCode, 200);
  const ov = JSON.parse(ovRes.payload);
  assert.equal(ov.ok, true);
  assert.ok(typeof ov.users.totalUsers === 'number');
  assert.ok(typeof ov.activeProviders === 'number');

  // 2. User Management (never exposes password hashes)
  const usersRes = await app.inject({ method: 'GET', url: '/api/admin/users?limit=10', headers: authHeader });
  assert.equal(usersRes.statusCode, 200);
  const usersData = JSON.parse(usersRes.payload);
  assert.ok(Array.isArray(usersData.users));
  for (const u of usersData.users) {
    assert.equal(u.password_hash, undefined);
    assert.equal(u.passwordHash, undefined);
  }

  // 3. Music Analytics & CSV Export
  const anRes = await app.inject({ method: 'GET', url: '/api/admin/analytics', headers: authHeader });
  assert.equal(anRes.statusCode, 200);
  const csvRes = await app.inject({ method: 'GET', url: '/api/admin/analytics/export.csv', headers: authHeader });
  assert.equal(csvRes.statusCode, 200);
  assert.match(csvRes.headers['content-type'] ?? '', /text\/csv/);

  // 4. Server Management
  const srvRes = await app.inject({ method: 'GET', url: '/api/admin/server', headers: authHeader });
  assert.equal(srvRes.statusCode, 200);
  assert.ok(JSON.parse(srvRes.payload).memory.rssMb > 0);
  const hcRes = await app.inject({ method: 'POST', url: '/api/admin/server/health-check', headers: authHeader, payload: {} });
  assert.equal(hcRes.statusCode, 200);

  // 5 & 6. Music Catalog & Providers
  const musicRes = await app.inject({ method: 'GET', url: '/api/admin/music', headers: authHeader });
  assert.equal(musicRes.statusCode, 200);
  const provRes = await app.inject({ method: 'GET', url: '/api/admin/providers', headers: authHeader });
  assert.equal(provRes.statusCode, 200);
  assert.ok(JSON.parse(provRes.payload).providers.length >= 2);

  // 7. Subscriptions (honest unconfigured state)
  const subRes = await app.inject({ method: 'GET', url: '/api/admin/subscriptions', headers: authHeader });
  assert.equal(subRes.statusCode, 200);
  assert.equal(JSON.parse(subRes.payload).totalSubscriptions, 0);

  // 8. Feedback Center
  const createFb = await app.inject({
    method: 'POST',
    url: '/api/feedback',
    payload: { email: 'listener@example.com', category: 'feature', subject: 'Lyrics', message: 'Please add synced lyrics' },
  });
  assert.equal(createFb.statusCode, 201);
  const fbId = JSON.parse(createFb.payload).ticket.id;
  const patchFb = await app.inject({
    method: 'PATCH',
    url: `/api/admin/feedback/${fbId}`,
    headers: authHeader,
    payload: { status: 'Resolved', responseText: 'Added to roadmap' },
  });
  assert.equal(patchFb.statusCode, 200);
  assert.equal(JSON.parse(patchFb.payload).ticket.status, 'Resolved');

  // 9. Remote App Configuration & Rollback
  const pubCfg = await app.inject({
    method: 'POST',
    url: '/api/admin/config',
    headers: authHeader,
    payload: { comment: 'Enable announcement', config: { announcementVisible: true, announcementText: 'Hi-Res live' } },
  });
  assert.equal(pubCfg.statusCode, 200);
  assert.equal(JSON.parse(pubCfg.payload).active.version, 2);
  const publicCfg = await app.inject({ method: 'GET', url: '/api/app-config' });
  assert.equal(JSON.parse(publicCfg.payload).config.announcementVisible, true);
  const rbRes = await app.inject({ method: 'POST', url: '/api/admin/config/rollback/1', headers: authHeader, payload: {} });
  assert.equal(rbRes.statusCode, 200);
  assert.equal(JSON.parse(rbRes.payload).active.config.announcementVisible, false);

  // 10. Backup Scheduler (Encrypted + Verify + Confirmed Restore)
  const bkpRes = await app.inject({
    method: 'POST',
    url: '/api/admin/backups',
    headers: authHeader,
    payload: { scheduleType: 'manual' },
  });
  assert.equal(bkpRes.statusCode, 201);
  const bkpId = JSON.parse(bkpRes.payload).backup.id;
  const verRes = await app.inject({ method: 'POST', url: `/api/admin/backups/${bkpId}/verify`, headers: authHeader, payload: {} });
  assert.equal(JSON.parse(verRes.payload).checksumMatch, true);
  const unconfirmedRestore = await app.inject({
    method: 'POST',
    url: `/api/admin/backups/${bkpId}/restore`,
    headers: authHeader,
    payload: { confirm: false },
  });
  assert.equal(unconfirmedRestore.statusCode, 400);
  const confirmedRestore = await app.inject({
    method: 'POST',
    url: `/api/admin/backups/${bkpId}/restore`,
    headers: authHeader,
    payload: { confirm: true },
  });
  assert.equal(confirmedRestore.statusCode, 200);

  // RBAC: Create SUPPORT admin and verify 403 on SUPER_ADMIN endpoint
  const createSupport = await app.inject({
    method: 'POST',
    url: '/api/admin/admins',
    headers: authHeader,
    payload: { username: 'support1', email: 'support1@aurabeat.app', password: 'SupportPassword!99', role: 'SUPPORT' },
  });
  assert.equal(createSupport.statusCode, 201);
  const supportLogin = await app.inject({
    method: 'POST',
    url: '/api/admin/login',
    payload: { username: 'support1', password: 'SupportPassword!99' },
  });
  assert.equal(supportLogin.statusCode, 200);
  const supportToken = JSON.parse(supportLogin.payload).token;
  const forbiddenRes = await app.inject({
    method: 'GET',
    url: '/api/admin/admins',
    headers: { authorization: `Bearer ${supportToken}` },
  });
  assert.equal(forbiddenRes.statusCode, 403);

  // Audit logs & Logout All
  const auditRes = await app.inject({ method: 'GET', url: '/api/admin/audit-logs', headers: authHeader });
  assert.equal(auditRes.statusCode, 200);
  assert.ok(JSON.parse(auditRes.payload).logs.length >= 4);

  const logoutAll = await app.inject({ method: 'POST', url: '/api/admin/logout-all', headers: authHeader, payload: {} });
  assert.equal(logoutAll.statusCode, 200);
  const afterRevoke = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: authHeader });
  assert.equal(afterRevoke.statusCode, 401);
});
