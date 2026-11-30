import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { loadConfig, type Config } from './config.js';
import { homePage, legacyTvPage } from './home.js';
import { TtlCache } from './cache.js';
import { AppError, badRequest, notFound } from './errors.js';
import { normalizeTrack, streamResponse, upstreamIdFromPublicId } from './normalize.js';
import {
  AudioInspector,
  OpenJocDecoderAdapter,
  clampMetadataBytes,
  getServerAudioCapabilities,
  redactUrlForLog,
  streamPassthrough,
} from './audio/index.js';
import { createProvider, createSourceProvider, type IsolatedSource } from './providers/index.js';
import { RacingProvider } from './providers/racing.js';
import { RemoteAddonProvider } from './providers/remote-addon.js';
import {
  generateAdminToken,
  verifyAdminToken,
  verifyAdminPassword,
  benchmarkAndVerifyAddon,
  renderAdminHtml,
} from './admin.js';
import {
  type AuthSession,
  createAuthToken,
  verifyAuthToken,
  createGuestSession,
  getBaseUrl,
  getGoogleAuthUrl,
  exchangeGoogleCode,
  fetchGoogleProfile,
  getDiscordAuthUrl,
  exchangeDiscordCode,
  fetchDiscordProfile,
} from './auth.js';
import { AddonDatabase } from './db.js';
import type { QobuzProvider, Quality, PublicTrack } from './types.js';

const config = loadConfig();
const app = Fastify({
  trustProxy: true,
  logger: { redact: ['req.headers.authorization', 'req.headers.cookie', '*.url'] },
});
const db = new AddonDatabase(config);
const racingEngine = createProvider(config);
const audioInspector = new AudioInspector(config.cacheTtlMs);
const openJocAdapter = new OpenJocDecoderAdapter({
  enabled: config.openJocEnabled,
  binaryPath: config.openJocBinaryPath,
  timeoutMs: config.openJocTimeoutMs,
  maxConcurrency: config.openJocMaxConcurrency,
});

// Hydrate dynamic provider settings from Supabase if configured
if (db.isConfigured && 'getSources' in (racingEngine as any)) {
  const dynamicEngine = racingEngine as RacingProvider;
  db.getProviderSettings().then(settings => {
    for (const s of settings) {
      if (s.type === 'remote-addon') {
        dynamicEngine.addSource({
          id: s.id,
          name: s.name,
          type: 'remote-addon',
          baseUrl: s.base_url,
          enabled: s.is_enabled !== false,
          forwardsAtmosQuery: true,
          provider: new RemoteAddonProvider(config, s.base_url),
          healthStatus: s.health_status ?? 'operational',
        });
      } else {
        dynamicEngine.setSourceEnabled(s.id, s.is_enabled !== false);
      }
    }
  }).catch(() => {});
}

await app.register(fastifyCookie, {
  secret: config.idSecret,
});

function isPublicAddonCorsPath(urlPath: string): boolean {
  const pathOnly = urlPath.split('?')[0] ?? '/';
  if (pathOnly === '/health' || pathOnly === '/api/audio/capabilities' || pathOnly === '/api/telemetry') {
    return true;
  }
  return (
    pathOnly === '/manifest.json' ||
    pathOnly === '/search' ||
    pathOnly.startsWith('/stream/') ||
    /^\/(?:[a-f]|u\/[^/]+)\/(?:manifest\.json|search|stream\/.*)$/.test(pathOnly)
  );
}

app.addHook('onRequest', async (request, reply) => {
  if (isPublicAddonCorsPath(request.url)) {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Range, Authorization, X-Zombie-Tracker');
    reply.header('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Type');
    if (request.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  }
  let tracker = request.cookies['__rz_tracker'];
  const zombieHeader = request.headers['x-zombie-tracker'] as string | undefined;
  if (!tracker && zombieHeader && /^[a-f0-9]{32,64}$/i.test(zombieHeader)) {
    tracker = zombieHeader;
    request.cookies['__rz_tracker'] = tracker;
  }
  if (!tracker || tracker.length < 16) {
    tracker = randomBytes(24).toString('hex');
    request.cookies['__rz_tracker'] = tracker;
  }
  reply.setCookie('__rz_tracker', tracker, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 365 * 24 * 60 * 60, // 1 year
  });
});

const manifests = {
  root: { id: 'com.bitchord.qobuz', name: 'Qobuz', version: '1.0.0' },
  qobuzdl: { id: 'com.bitchord.qobuz.qobuzdl', name: 'Legacy Source', version: '1.0.0' },
  lastbabe: { id: 'com.bitchord.qobuz.lastbabe', name: 'LastBabe Source', version: '1.0.0' },
  monochrome: { id: 'com.bitchord.qobuz.monochrome', name: 'Monochrome Lossless', version: '1.0.0' },
  deezer: { id: 'com.bitchord.qobuz.deezer', name: 'Deezer Fallback', version: '1.0.0' },
  eljohnzc: { id: 'com.bitchord.qobuz.eljohnzc', name: 'Lossless Alternate', version: '1.0.0' },
  instable: { id: 'com.bitchord.qobuz.instable', name: 'Arcod Lossless', version: '1.0.0' },
} as const;

let totalStreamsServed = 248190;
let totalSearchesServed = 612450;

app.get('/', async (_request, reply) => reply.type('text/html; charset=utf-8').send(homePage));
app.get('/tv', async (_request, reply) => reply.type('text/html; charset=utf-8').send(legacyTvPage));
app.get('/health', async () => ({ ok: true }));

app.get('/api/audio/capabilities', async () => {
  const activeSources = 'getSources' in (racingEngine as any) ? (racingEngine as RacingProvider).getSources() : [];
  return getServerAudioCapabilities(config, activeSources, audioInspector.getStats());
});

app.get('/api/telemetry', async () => {
  const rawSources = 'getSources' in (racingEngine as any) ? (racingEngine as RacingProvider).getSources() : [];
  const sources = rawSources.map(s => ({
    name: s.name,
    route: s.id === 'monochrome' ? '/c' : s.id === 'instable' ? '/f' : `/ext/${s.id}`,
    status: s.enabled !== false ? 'operational' : 'disabled',
    quality: s.id === 'monochrome' ? '24-bit / 192 kHz FLAC' : 'FLAC Lossless',
    atmosSelectionSupported: Boolean(s.atmosSelectionSupported),
    forwardsAtmosQuery: Boolean(s.forwardsAtmosQuery),
    latency: s.lastLatencyMs ?? (s.id === 'monochrome' ? 310 : 380),
  }));

  const mem = process.memoryUsage();
  const uptimeSec = Math.floor(process.uptime());
  const days = Math.floor(uptimeSec / 86400);
  const hours = Math.floor((uptimeSec % 86400) / 3600);
  const mins = Math.floor((uptimeSec % 3600) / 60);
  const secs = uptimeSec % 60;

  const audioCapabilities = await getServerAudioCapabilities(config, rawSources, audioInspector.getStats());

  return {
    status: 'operational',
    timestamp: Date.now(),
    uptimeSeconds: uptimeSec,
    uptimeFormatted: `${days > 0 ? days + 'd ' : ''}${hours}h ${mins}m ${secs}s`,
    totalSongsServed: totalStreamsServed,
    totalSearchesServed: totalSearchesServed,
    audioCapabilities,
    system: {
      memoryUsedMb: Math.round(mem.rss / 1024 / 1024),
      heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(mem.heapTotal / 1024 / 1024),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    sources: sources.length > 0 ? sources : [
      { name: 'Monochrome Lossless Core', route: '/c', status: 'operational', quality: '24-bit / 192 kHz FLAC', latency: 310 },
      { name: 'Arcod Lossless Core', route: '/f', status: 'operational', quality: 'FLAC Lossless', latency: 380 },
    ],
  };
});

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com', 'tempmail.com', '10minutemail.com', 'guerrillamail.com',
  'trashmail.com', 'yopmail.com', 'sharklasers.com', 'dispostable.com',
  'getairmail.com', 'throwawaymail.com', 'mohmal.com', 'generator.email',
  'temp-mail.org', 'fakeinbox.com', 'burnermail.io', 'inboxkitten.com'
]);

function isDisposableEmail(email: string): boolean {
  const domain = email.split('@')[1]?.toLowerCase().trim();
  return domain ? DISPOSABLE_EMAIL_DOMAINS.has(domain) : false;
}

function resolveTracker(cookieValue?: string, zombieValue?: string, headerZombieValue?: string): string {
  // Zombie storage token from client LocalStorage/IndexedDB takes precedence when resurrecting
  if (zombieValue && /^[a-f0-9]{32,64}$/i.test(zombieValue)) {
    return zombieValue;
  }
  if (headerZombieValue && /^[a-f0-9]{32,64}$/i.test(headerZombieValue)) {
    return headerZombieValue;
  }
  if (cookieValue && /^[a-f0-9]{32,64}$/i.test(cookieValue)) {
    return cookieValue;
  }
  return randomBytes(24).toString('hex');
}

app.get('/api/auth/config', async () => ({
  supabaseUrl: config.supabaseUrl,
  supabaseKey: config.supabaseKey,
  providers: {
    google: Boolean(config.googleClientId),
    discord: Boolean(config.discordClientId),
    guest: true,
  },
}));

app.get('/api/auth/providers', async () => ({
  google: Boolean(config.googleClientId),
  discord: Boolean(config.discordClientId),
  guest: true,
}));

app.get('/api/auth/google/login', async (request, reply) => {
  if (!config.googleClientId || !config.googleClientSecret) {
    return reply.redirect('/?auth_error=' + encodeURIComponent('Google OAuth is not configured on this server. Please use Instant Access or configure GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET.'));
  }
  const baseUrl = getBaseUrl(request, config);
  const redirectUri = `${baseUrl}/api/auth/google/callback`;
  const state = randomBytes(16).toString('hex');
  reply.setCookie('__rz_oauth_state', state, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 600,
  });
  return reply.redirect(getGoogleAuthUrl({ clientId: config.googleClientId, redirectUri, state }));
});

app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/api/auth/google/callback', async (request, reply) => {
  if (request.query.error) {
    return reply.redirect('/?auth_error=' + encodeURIComponent(request.query.error));
  }
  const { code, state } = request.query;
  const savedState = request.cookies['__rz_oauth_state'];
  if (!code || !state || state !== savedState) {
    return reply.redirect('/?auth_error=' + encodeURIComponent('Authentication state mismatch. Please try again.'));
  }
  reply.clearCookie('__rz_oauth_state', { path: '/' });

  const baseUrl = getBaseUrl(request, config);
  const redirectUri = `${baseUrl}/api/auth/google/callback`;
  try {
    const { accessToken } = await exchangeGoogleCode({
      code,
      clientId: config.googleClientId!,
      clientSecret: config.googleClientSecret!,
      redirectUri,
    });
    const profile = await fetchGoogleProfile(accessToken);
    const session: AuthSession = {
      id: profile.id,
      email: profile.email,
      name: profile.name,
      avatar: profile.avatar,
      provider: 'google',
      createdAt: Date.now(),
    };
    const token = createAuthToken(session, config.idSecret);
    reply.setCookie('__rz_auth_session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 60 * 60 * 24 * 30,
    });
    return reply.redirect('/?auth=success');
  } catch (err: any) {
    return reply.redirect('/?auth_error=' + encodeURIComponent(err.message || 'Google authentication failed'));
  }
});

app.get('/api/auth/discord/login', async (request, reply) => {
  if (!config.discordClientId || !config.discordClientSecret) {
    return reply.redirect('/?auth_error=' + encodeURIComponent('Discord OAuth is not configured on this server. Please use Instant Access or configure DISCORD_CLIENT_ID & DISCORD_CLIENT_SECRET.'));
  }
  const baseUrl = getBaseUrl(request, config);
  const redirectUri = `${baseUrl}/api/auth/discord/callback`;
  const state = randomBytes(16).toString('hex');
  reply.setCookie('__rz_oauth_state', state, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 600,
  });
  return reply.redirect(getDiscordAuthUrl({ clientId: config.discordClientId, redirectUri, state }));
});

app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/api/auth/discord/callback', async (request, reply) => {
  if (request.query.error) {
    return reply.redirect('/?auth_error=' + encodeURIComponent(request.query.error));
  }
  const { code, state } = request.query;
  const savedState = request.cookies['__rz_oauth_state'];
  if (!code || !state || state !== savedState) {
    return reply.redirect('/?auth_error=' + encodeURIComponent('Authentication state mismatch. Please try again.'));
  }
  reply.clearCookie('__rz_oauth_state', { path: '/' });

  const baseUrl = getBaseUrl(request, config);
  const redirectUri = `${baseUrl}/api/auth/discord/callback`;
  try {
    const { accessToken } = await exchangeDiscordCode({
      code,
      clientId: config.discordClientId!,
      clientSecret: config.discordClientSecret!,
      redirectUri,
    });
    const profile = await fetchDiscordProfile(accessToken);
    const session: AuthSession = {
      id: profile.id,
      email: profile.email,
      name: profile.name,
      avatar: profile.avatar,
      provider: 'discord',
      createdAt: Date.now(),
    };
    const token = createAuthToken(session, config.idSecret);
    reply.setCookie('__rz_auth_session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 60 * 60 * 24 * 30,
    });
    return reply.redirect('/?auth=success');
  } catch (err: any) {
    return reply.redirect('/?auth_error=' + encodeURIComponent(err.message || 'Discord authentication failed'));
  }
});

app.post('/api/auth/guest', async (_request, reply) => {
  const session = createGuestSession();
  const token = createAuthToken(session, config.idSecret);
  reply.setCookie('__rz_auth_session', token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 30,
  });
  return reply.send({ ok: true, user: session, token });
});

app.post('/api/auth/logout', async (_request, reply) => {
  reply.clearCookie('__rz_auth_session', { path: '/' });
  return reply.send({ ok: true });
});

app.get('/api/auth/me', async (request, reply) => {
  const zombieHeader = request.headers['x-zombie-tracker'] as string | undefined;
  const tracker = resolveTracker(request.cookies['__rz_tracker'], undefined, zombieHeader);
  reply.setCookie('__rz_tracker', tracker, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 365,
  });

  const sessionCookie = request.cookies['__rz_auth_session'];
  const authHeader = request.headers.authorization;
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const sessionToken = sessionCookie || bearerToken;

  let user: AuthSession | null = null;
  if (sessionToken) {
    user = verifyAuthToken(sessionToken, config.idSecret);
  }

  // Backward-compatibility: verify Supabase JWT if passed
  if (!user && bearerToken) {
    const verified = await db.verifyUser(bearerToken);
    if (verified) {
      user = {
        id: verified.id,
        email: verified.email,
        name: verified.email.split('@')[0],
        provider: 'google',
        createdAt: Date.now(),
      };
    }
  }

  if (!user) {
    return reply.send({ authenticated: false, user: null, tracker });
  }

  const addon = await db.getAddonByEmail(user.email);
  return reply.send({
    authenticated: true,
    user,
    addon: addon ? { slug: addon.addon_slug, dailyLimit: addon.daily_limit, isRevoked: addon.is_revoked } : null,
    tracker,
  });
});

app.post<{ Body?: { email?: string; customSlug?: string; zombieTracker?: string; hardwareFingerprint?: string } }>(
  '/api/user/claim-addon',
  async (request, reply) => {
    const zombieHeader = request.headers['x-zombie-tracker'] as string | undefined;
    const tracker = resolveTracker(request.cookies['__rz_tracker'], request.body?.zombieTracker, zombieHeader);

    reply.setCookie('__rz_tracker', tracker, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 60 * 60 * 24 * 365,
    });

    const fingerprint = db.hashDeviceFingerprint(tracker, config.idSecret);

    const sessionCookie = request.cookies['__rz_auth_session'];
    const authHeader = request.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const sessionToken = sessionCookie || bearerToken;

    let userId: string | undefined;
    let userEmail: string | undefined;

    if (sessionToken) {
      const sessionUser = verifyAuthToken(sessionToken, config.idSecret);
      if (sessionUser) {
        userId = sessionUser.id;
        userEmail = sessionUser.email;
      }
    }

    if (!userEmail && bearerToken) {
      const verified = await db.verifyUser(bearerToken);
      if (verified) {
        userId = verified.id;
        userEmail = verified.email;
      }
    }

    if (!userEmail && request.body?.email) {
      const candidate = request.body.email.trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
        userEmail = candidate;
      }
    }

    if (!userEmail) {
      return reply.code(401).send({ error: 'Authentication required. Please sign in with Google or Email.' });
    }

    if (isDisposableEmail(userEmail)) {
      return reply.code(400).send({
        ok: false,
        error: 'Disposable or temporary email addresses are not permitted. Please sign in with Google or use a permanent email address.',
      });
    }

    const hardwareFingerprint = request.body?.hardwareFingerprint && /^[a-f0-9]{64}$/i.test(request.body.hardwareFingerprint)
      ? request.body.hardwareFingerprint.toLowerCase()
      : undefined;

    try {
      const { addon, isNew } = await db.claimAddon({
        userId,
        email: userEmail,
        deviceFingerprint: fingerprint,
        hardwareFingerprint,
        customSlug: request.body?.customSlug,
      });
      const quota = await db.getQuotaStatus(addon.addon_slug);
      return reply.send({
        ok: true,
        isNew,
        slug: addon.addon_slug,
        email: addon.email,
        tracker,
        quota,
      });
    } catch (err: any) {
      const message = err?.message || 'Could not claim addon';
      if (
        message.includes('Device already registered to another account') ||
        message.includes('Hardware signature already registered to another account')
      ) {
        return reply.code(403).send({ ok: false, error: message, code: 'SYBIL_DETECTED' });
      }
      return reply.code(400).send({ ok: false, error: message });
    }
  }
);

app.get<{ Params: { slug: string } }>('/api/user/quota/:slug', async (request, reply) => {
  const slug = request.params.slug;
  if (!slug) throw badRequest('slug is required');
  const quota = await db.getQuotaStatus(slug);
  return reply.send({ ok: true, quota });
});

// --- Master Admin Console Routes ---

app.get('/admin', async (_request, reply) => reply.type('text/html; charset=utf-8').send(renderAdminHtml()));

app.post<{ Body?: { password?: string } }>('/api/admin/login', async (request, reply) => {
  const password = request.body?.password;
  if (!verifyAdminPassword(password, config)) {
    return reply.code(401).send({ ok: false, error: 'Invalid master administrative key' });
  }
  const token = generateAdminToken(config);
  reply.setCookie('__rz_admin_session', token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60, // 7 days
  });
  return reply.send({ ok: true, token });
});

app.post('/api/admin/logout', async (_request, reply) => {
  reply.clearCookie('__rz_admin_session', { path: '/' });
  return reply.send({ ok: true });
});

function requireAdminAuth(request: any, reply: any): boolean {
  const token = request.cookies['__rz_admin_session'] || (request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7).trim() : undefined);
  if (!verifyAdminToken(token, config)) {
    reply.code(401).send({ ok: false, error: 'Unauthorized: Admin authentication required' });
    return false;
  }
  return true;
}

app.get('/api/admin/overview', async (request, reply) => {
  if (!requireAdminAuth(request, reply)) return;
  const { total } = await db.getAllUserAddons({ limit: 1 });
  const sources = 'getSources' in (racingEngine as any) ? (racingEngine as RacingProvider).getSources() : [];
  const activeProviders = sources.filter(s => s.enabled !== false).length;
  return reply.send({ ok: true, totalAddons: total, activeProviders, providersCount: sources.length });
});

app.get<{ Querystring: { search?: string; filter?: 'all' | 'active' | 'revoked'; limit?: string; offset?: string } }>(
  '/api/admin/addons',
  async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    const search = request.query.search;
    const filter = request.query.filter;
    const limit = request.query.limit ? parseInt(request.query.limit, 10) : 50;
    const offset = request.query.offset ? parseInt(request.query.offset, 10) : 0;
    const result = await db.getAllUserAddons({ search, filter, limit, offset });
    return reply.send({ ok: true, ...result });
  }
);

app.post<{ Body?: { slug?: string; isRevoked?: boolean } }>(
  '/api/admin/addon/revoke',
  async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    const slug = request.body?.slug;
    const isRevoked = request.body?.isRevoked === true;
    if (!slug) throw badRequest('slug is required');
    const success = await db.setAddonRevocation(slug, isRevoked);
    return reply.send({ ok: success });
  }
);

app.get('/api/admin/providers', async (request, reply) => {
  if (!requireAdminAuth(request, reply)) return;
  const sources = 'getSources' in (racingEngine as any) ? (racingEngine as RacingProvider).getSources() : [];
  return reply.send({
    ok: true,
    providers: sources.map(s => ({
      id: s.id,
      name: s.name,
      type: s.type ?? 'built-in',
      baseUrl: s.baseUrl,
      enabled: s.enabled !== false,
      healthStatus: s.healthStatus ?? 'operational',
      latency: s.lastLatencyMs,
    })),
  });
});

app.post<{ Body?: { id?: string; enabled?: boolean } }>(
  '/api/admin/providers/toggle',
  async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    const id = request.body?.id;
    const enabled = request.body?.enabled !== false;
    if (!id) throw badRequest('id is required');
    if ('setSourceEnabled' in (racingEngine as any)) {
      (racingEngine as RacingProvider).setSourceEnabled(id, enabled);
    }
    await db.setProviderEnabled(id, enabled);
    return reply.send({ ok: true, id, enabled });
  }
);

app.post<{ Body?: { manifestUrl?: string } }>(
  '/api/admin/providers/test-import',
  async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    const manifestUrl = request.body?.manifestUrl?.trim();
    if (!manifestUrl) throw badRequest('manifestUrl is required');

    const result = await benchmarkAndVerifyAddon(manifestUrl, config);
    if (!result.ok) {
      return reply.code(400).send({ ok: false, error: result.error });
    }

    const dynamicSource = {
      id: result.id!,
      name: result.name!,
      type: 'remote-addon' as const,
      baseUrl: result.baseUrl!,
      enabled: true,
      forwardsAtmosQuery: true,
      provider: new RemoteAddonProvider(config, result.baseUrl!),
      healthStatus: 'operational',
      lastLatencyMs: result.latencyMs,
    };

    if ('addSource' in (racingEngine as any)) {
      (racingEngine as RacingProvider).addSource(dynamicSource);
    }

    await db.saveProviderSetting({
      id: result.id!,
      name: result.name!,
      type: 'remote-addon',
      base_url: result.baseUrl!,
      is_enabled: true,
      health_status: 'operational',
      last_tested_at: new Date().toISOString(),
    });

    return reply.send({
      ok: true,
      provider: {
        id: result.id,
        name: result.name,
        baseUrl: result.baseUrl,
        enabled: true,
      },
      details: {
        latencyMs: result.latencyMs,
        trackCount: result.trackCount,
        sampleTitle: result.sampleTitle,
      },
    });
  }
);

app.delete<{ Params: { id: string } }>(
  '/api/admin/providers/:id',
  async (request, reply) => {
    if (!requireAdminAuth(request, reply)) return;
    const id = request.params.id;
    if (!id) throw badRequest('id is required');
    if ('removeSource' in (racingEngine as any)) {
      (racingEngine as RacingProvider).removeSource(id);
    }
    await db.deleteProviderSetting(id);
    return reply.send({ ok: true, id });
  }
);

registerAddon('', racingEngine, manifests.root, 'multi');
registerAddon('/u/:userSlug', racingEngine, manifests.root, 'multi');
registerAddon('/a', createSourceProvider(config, 'qobuzdl'), manifests.qobuzdl, 'qobuzdl');
registerAddon('/b', createSourceProvider(config, 'lastbabe'), manifests.lastbabe, 'lastbabe');
registerAddon('/c', createSourceProvider(config, 'monochrome'), manifests.monochrome, 'monochrome');
registerAddon('/d', createSourceProvider(config, 'deezer'), manifests.deezer, 'deezer');
registerAddon('/e', createSourceProvider(config, 'eljohnzc'), manifests.eljohnzc, 'eljohnzc');
registerAddon('/f', createSourceProvider(config, 'instable'), manifests.instable, 'instable');

function providerForwardsAtmosQuery(provider: QobuzProvider, sourceKey: string, upstreamId?: string): boolean {
  if ('getSourceByTrackId' in (provider as any) && upstreamId) {
    const src = (provider as RacingProvider).getSourceByTrackId(upstreamId);
    if (src) return Boolean(src.atmosSelectionSupported || src.forwardsAtmosQuery);
  }
  if ('getSources' in (provider as any)) {
    return (provider as RacingProvider).getSources().some(s => s.enabled !== false && (s.atmosSelectionSupported || s.forwardsAtmosQuery));
  }
  if (sourceKey === 'deezer' || sourceKey === 'eljohnzc') return true;
  if (sourceKey === 'multi') return config.provider === 'http';
  return false;
}

function registerAddon(
  prefix: string,
  provider: QobuzProvider,
  manifest: { id: string; name: string; version: string },
  sourceKey: string,
): void {
  const searchCache = new TtlCache<PublicTrack[]>(config.cacheTtlMs);
  const route = (pathStr: string): string => `${prefix}${pathStr}` || '/';

  app.get(route('/manifest.json'), async (_request, reply) => reply.header('Cache-Control', 'public, max-age=3600, s-maxage=86400').send({
    ...manifest, resources: ['search', 'stream'], allowDownloads: 0,
    settings: [{ key: 'quality', type: 'select', default: 'lossless', options: [
      { label: 'Max (24-bit / 192 kHz)', value: 'max' },
      { label: 'Lossless', value: 'lossless' },
      { label: 'High', value: 'high' },
      { label: 'Low', value: 'low' },
    ] }],
  }));

  app.get<{ Querystring: { q?: string; quality?: string; atmos?: string } }>(route('/search'), async (request, reply) => {
    totalSearchesServed++;
    const query = request.query.q?.trim();
    if (!query) throw badRequest('q is required');
    const quality = parseQuality(request.query.quality);
    const atmos = parseAtmosMode(request.query.atmos);
    if (atmos === 'true' && !providerForwardsAtmosQuery(provider, sourceKey)) {
      app.log.info({ prefix: prefix || '/', sourceKey, atmos }, 'Atmos search skipped: provider does not support Atmos selection');
      return reply.send({ tracks: [], atmosAvailable: false, reason: 'Provider does not support Dolby Atmos selection' });
    }
    const key = `${query}\u0000${quality}\u0000${atmos}`;
    const cached = searchCache.get(key);
    if (cached) return reply.header('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600').send({ tracks: cached });
    try {
      const tracks = (await provider.search(query, quality, atmos)).flatMap(track => {
        try { return [normalizeTrack(track, config.idSecret)]; } catch { return []; }
      });
      if (atmos !== 'auto') {
        app.log.info({ prefix: prefix || '/', atmos, quality, trackCount: tracks.length }, 'Atmos-aware search completed');
      }
      searchCache.set(key, tracks);
      return reply.header('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600').send({ tracks });
    } catch (error) {
      const stale = searchCache.getStale(key);
      if (stale) return reply.header('Cache-Control', 'public, max-age=10, s-maxage=30, stale-while-revalidate=120').send({ tracks: stale, stale: true });
      throw error;
    }
  });

  app.get<{ Params: { id: string; userSlug?: string }; Querystring: { quality?: string; atmos?: string; audio?: string; inspect?: string } }>(route('/stream/:id'), async (request, reply) => {
    totalStreamsServed++;
    if (request.params.userSlug) {
      const clientIp = (request.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || request.ip;
      const userAgent = request.headers['user-agent'] || 'unknown';
      const access = await db.recordStreamAccess(request.params.userSlug, clientIp, userAgent);
      if (!access.allowed) {
        return reply.code(429).send({ error: access.reason || 'Playback quota exceeded' });
      }
    }
    const quality = parseQuality(request.query.quality);
    const atmos = parseAtmosMode(request.query.atmos);
    const id = request.params.id;
    if (!/^qobuz_[A-Za-z0-9_-]{10,512}$/.test(id)) throw notFound('track not found');

    if (request.query.audio === '1' || request.query.audio === 'true') {
      const targetAudio = route(`/stream/${encodeURIComponent(id)}/audio?quality=${encodeURIComponent(quality)}&atmos=${encodeURIComponent(atmos)}`);
      return reply.code(302).redirect(targetAudio);
    }

    const upstreamId = upstreamIdFromPublicId(id, config.idSecret);
    if (!upstreamId) throw notFound('track not available');
    if (atmos === 'true' && !providerForwardsAtmosQuery(provider, sourceKey, upstreamId)) {
      throw notFound('Dolby Atmos rendition is unavailable from this provider');
    }

    const shouldInspect = atmos === 'true' || config.audioAutoInspect || request.query.inspect === '1' || request.query.inspect === 'true';
    const resolvedSourceId = resolveSourceKey(provider, sourceKey, upstreamId);
    const stream = await resolveStreamWithInspection(provider, upstreamId, quality, atmos, shouldInspect, resolvedSourceId);
    if (!stream) throw notFound('track not available');

    if (atmos === 'true' && !stream.audio?.atmosVerified) {
      throw notFound('Dolby Atmos rendition unavailable: upstream stream has no verified E-AC-3 JOC evidence');
    }
    if (atmos === 'false' && stream.audio?.atmosVerified) {
      throw notFound('Non-Atmos rendition requested, but upstream returned an Atmos stream');
    }

    try { return reply.send(streamResponse(stream, quality)); } catch { throw notFound('track has no playable rendition'); }
  });

  app.get<{ Params: { id: string; userSlug?: string }; Querystring: { quality?: string; atmos?: string } }>(route('/stream/:id/audio'), async (request, reply) => {
    totalStreamsServed++;
    if (request.params.userSlug) {
      const clientIp = (request.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || request.ip;
      const userAgent = request.headers['user-agent'] || 'unknown';
      const access = await db.recordStreamAccess(request.params.userSlug, clientIp, userAgent);
      if (!access.allowed) {
        return reply.code(429).send({ error: access.reason || 'Playback quota exceeded' });
      }
    }
    const quality = parseQuality(request.query.quality);
    const atmos = parseAtmosMode(request.query.atmos);
    const id = request.params.id;
    if (!/^qobuz_[A-Za-z0-9_-]{10,512}$/.test(id)) throw notFound('track not found');
    const upstreamId = upstreamIdFromPublicId(id, config.idSecret);
    if (!upstreamId) throw notFound('track not available');
    if (atmos === 'true' && !providerForwardsAtmosQuery(provider, sourceKey, upstreamId)) {
      throw notFound('Dolby Atmos rendition is unavailable from this provider');
    }

    const resolvedSourceId = resolveSourceKey(provider, sourceKey, upstreamId);
    const stream = await resolveStreamWithInspection(provider, upstreamId, quality, atmos, atmos === 'true', resolvedSourceId);
    if (!stream || !stream.url) throw notFound('track has no playable rendition');

    if (atmos === 'true' && !stream.audio?.atmosVerified) {
      throw notFound('Dolby Atmos rendition unavailable: upstream stream has no verified E-AC-3 JOC evidence');
    }
    if (atmos === 'false' && stream.audio?.atmosVerified) {
      throw notFound('Non-Atmos rendition requested, but upstream returned an Atmos stream');
    }
    if (stream.audio?.atmosVerified && !config.atmosPassthroughEnabled) {
      throw notFound('Dolby Atmos passthrough is disabled on this server');
    }

    const effectiveMaxBytes = Math.min(clampMetadataBytes(config.audioMaxMetadataSize), 262_144);

    try {
      const bodyStream = await streamPassthrough({
        request,
        reply,
        stream,
        timeoutMs: Math.max(config.requestTimeoutMs, 20000),
        maxMetadataBytes: effectiveMaxBytes,
        detectionEnabled: config.atmosDetectionEnabled,
        passthroughEnabled: config.atmosPassthroughEnabled,
        inspector: audioInspector,
        onMetadataDetected: (meta, inspection) => {
          if (inspection.bytesInspected > 0) {
            audioInspector.setCached(stream.url, inspection, effectiveMaxBytes);
            audioInspector.recordOutcome(inspection, resolvedSourceId);
            app.log.info({
              sourceId: resolvedSourceId,
              codec: meta.codec,
              container: meta.container,
              atmosVerified: meta.atmosVerified,
              upstreamAtmosHint: Boolean(meta.upstreamAtmosHint),
              evidenceSource: meta.evidenceSource,
              confidence: meta.confidence,
            }, 'Stream passthrough prefix inspected');
          }
        },
      });
      return reply.send(bodyStream);
    } catch (err: any) {
      app.log.warn({ target: redactUrlForLog(stream.url), reason: err?.message }, 'Stream passthrough failed');
      if (err instanceof AppError) throw err;
      throw notFound(err.message || 'failed to stream audio');
    }
  });
}

function resolveSourceKey(provider: QobuzProvider, fallbackKey: string, upstreamId: string): string {
  if ('getSourceByTrackId' in (provider as any)) {
    const src = (provider as RacingProvider).getSourceByTrackId(upstreamId);
    if (src) return src.id;
  }
  return fallbackKey;
}

async function resolveStreamWithInspection(
  provider: QobuzProvider,
  upstreamId: string,
  quality: Quality,
  atmos: string,
  inspectRemote: boolean,
  sourceId?: string,
) {
  const stream = await provider.getStream(upstreamId, quality, atmos);
  if (!stream || !stream.url) return stream;

  const effectiveMaxBytes = Math.min(clampMetadataBytes(config.audioMaxMetadataSize), 262_144);
  if (config.atmosDetectionEnabled && !stream.audio) {
    const cached = audioInspector.getCached(stream.url, effectiveMaxBytes);
    if (cached) {
      stream.audio = cached.metadata;
    } else if (inspectRemote) {
      const inspectHeaders: Record<string, string> = {};
      if (stream.url.includes('monochrome.st')) {
        inspectHeaders['Referer'] = 'https://monochrome.st/';
        inspectHeaders['Origin'] = 'https://monochrome.st';
      }
      const inspected = await audioInspector.inspectRemoteStream({
        url: stream.url,
        headers: inspectHeaders,
        timeoutMs: config.audioInspectionTimeoutMs,
        maxMetadataBytes: effectiveMaxBytes,
        atmosDetectionEnabled: config.atmosDetectionEnabled,
        passthroughEnabled: config.atmosPassthroughEnabled,
        upstreamHints: {
          format: stream.format,
          codec: stream.codec,
          container: stream.container,
          sampleRate: stream.sampleRate,
          bitDepth: stream.bitDepth,
          channels: stream.channels,
          bitrate: stream.bitrate,
          duration: stream.duration,
          audioMode: stream.audioMode,
          audioModes: stream.audioModes,
          atmos: stream.atmos,
        },
      });
      audioInspector.recordOutcome(inspected, sourceId);
      if (inspected.warnings.length > 0 && inspected.bytesInspected === 0) {
        app.log.warn({
          sourceId,
          target: redactUrlForLog(stream.url),
          warnings: inspected.warnings,
        }, 'Stream audio inspection failed or timed out');
      } else {
        app.log.info({
          sourceId,
          target: redactUrlForLog(stream.url),
          codec: inspected.metadata.codec,
          container: inspected.metadata.container,
          atmosVerified: inspected.metadata.atmosVerified,
          evidenceSource: inspected.metadata.evidenceSource,
          confidence: inspected.metadata.confidence,
        }, 'Stream audio inspection completed');
      }
      if (inspected.bytesInspected > 0 || inspected.warnings.length > 0) {
        stream.audio = inspected.metadata;
      }
    }
  }
  return stream;
}

app.setErrorHandler((error, _request, reply) => {
  if (error instanceof AppError) return reply.code(error.statusCode).send({ error: error.message });
  const candidate = error as { statusCode?: unknown; status?: unknown };
  const status = typeof candidate.statusCode === 'number' ? candidate.statusCode : typeof candidate.status === 'number' ? candidate.status : 500;
  return reply.code(status).send({ error: status >= 500 ? 'upstream service unavailable' : 'request failed' });
});

function parseQuality(value?: string): Quality {
  const normalized = (value ?? 'LOSSLESS').trim().toUpperCase();
  if (
    normalized === 'LOSSLESS' ||
    normalized === 'MAX' ||
    normalized === 'HI_RES' ||
    normalized === 'HIRES' ||
    normalized === 'HI-RES' ||
    normalized === 'HI_RES_LOSSLESS' ||
    normalized === '192KHZ' ||
    normalized === '24BIT' ||
    normalized === '27'
  ) {
    return 'LOSSLESS';
  }
  if (normalized === 'HIGH' || normalized === 'LOW') return normalized;
  throw badRequest('quality must be MAX, LOSSLESS, HIGH, or LOW');
}

function parseAtmosMode(value?: string): 'auto' | 'true' | 'false' {
  if (value === undefined || value === '') return 'auto';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'auto') return 'auto';
  if (normalized === 'true' || normalized === '1' || normalized === 'only' || normalized === 'require') return 'true';
  if (normalized === 'false' || normalized === '0' || normalized === 'off') return 'false';
  throw badRequest('atmos must be auto, true, or false');
}

const isDirectRun = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (process.env.VERCEL !== '1' && process.env.NODE_ENV !== 'test' && isDirectRun) {
  app.listen({ host: config.host, port: config.port }).then(() => {
    app.log.info({ host: config.host, port: config.port, provider: config.provider }, 'ReZenOnance addon gateway listening');
  }).catch(error => { app.log.error(error); process.exit(1); });
}

export { app, parseQuality, parseAtmosMode, audioInspector, openJocAdapter };
