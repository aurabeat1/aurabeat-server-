import { createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import type { Config } from './config.js';

export interface AuthSession {
  id: string;
  email: string;
  name: string;
  avatar?: string;
  provider: 'google' | 'discord' | 'guest';
  createdAt: number;
}

export function createAuthToken(session: AuthSession, secret: string): string {
  const payload = Buffer.from(JSON.stringify(session)).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyAuthToken(token: string | undefined, secret: string): AuthSession | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadBase64, providedSig] = parts;

  const expectedSig = createHmac('sha256', secret).update(payloadBase64).digest('base64url');
  try {
    const provBuf = Buffer.from(providedSig);
    const expBuf = Buffer.from(expectedSig);
    if (provBuf.length !== expBuf.length || !timingSafeEqual(provBuf, expBuf)) {
      return null;
    }
    const jsonStr = Buffer.from(payloadBase64, 'base64url').toString('utf8');
    const session = JSON.parse(jsonStr) as AuthSession;
    if (!session || !session.id || !session.email) return null;
    return session;
  } catch {
    return null;
  }
}

export function createGuestSession(): AuthSession {
  const rand = randomBytes(6).toString('hex');
  return {
    id: `guest_${rand}`,
    email: `guest_${rand}@guest.aurabeat.local`,
    name: `Guest_${rand.slice(0, 4).toUpperCase()}`,
    provider: 'guest',
    createdAt: Date.now(),
  };
}

export function getBaseUrl(request: { headers: Record<string, any>; protocol?: string; hostname?: string }, config: Config): string {
  if (config.appBaseUrl && /^https?:\/\//i.test(config.appBaseUrl)) {
    return config.appBaseUrl.replace(/\/+$/, '');
  }
  const rawProto = (request.headers['x-forwarded-proto'] as string) || request.protocol || 'http';
  const proto = rawProto.split(',')[0].trim() || 'http';
  const rawHost = (request.headers['x-forwarded-host'] as string) || request.headers.host || request.hostname || 'localhost:3000';
  const host = rawHost.split(',')[0].trim() || 'localhost:3000';
  return `${proto}://${host}`;
}

// Google OAuth Helpers
export function getGoogleAuthUrl(params: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', params.clientId);
  u.searchParams.set('redirect_uri', params.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', params.state);
  u.searchParams.set('access_type', 'online');
  u.searchParams.set('prompt', 'select_account');
  return u.toString();
}

export async function exchangeGoogleCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ accessToken: string; idToken?: string }> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Google token exchange failed (${res.status}): ${text}`);
  }
  const data = await res.json() as any;
  if (!data.access_token) throw new Error('Missing access_token from Google response');
  return { accessToken: data.access_token, idToken: data.id_token };
}

export interface VerifiedOAuthProfile {
  provider: 'google' | 'github' | 'discord';
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatar?: string;
}

interface GoogleJwk {
  kid: string;
  kty: string;
  alg?: string;
  n: string;
  e: string;
}

let cachedGoogleJwks: { keys: GoogleJwk[]; expiresAt: number } | undefined;

async function getGoogleJwks(fetchImpl: typeof fetch = fetch): Promise<GoogleJwk[]> {
  if (cachedGoogleJwks && cachedGoogleJwks.expiresAt > Date.now()) {
    return cachedGoogleJwks.keys;
  }
  const res = await fetchImpl('https://www.googleapis.com/oauth2/v3/certs');
  if (!res.ok) throw new Error(`Failed to fetch Google JWKS (${res.status})`);
  const data = (await res.json()) as { keys?: GoogleJwk[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  cachedGoogleJwks = { keys, expiresAt: Date.now() + 3600_000 };
  return keys;
}

/**
 * Verify a Google ID token signature (RS256 via Google JWKS), issuer, audience, and expiration.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string,
  options?: { fetchImpl?: typeof fetch; jwks?: GoogleJwk[] },
): Promise<VerifiedOAuthProfile> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Google ID token is required.');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('Invalid Google ID token format.');
  const [headerB64, payloadB64, sigB64] = parts;

  let header: { alg?: string; kid?: string };
  let payload: Record<string, any>;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Malformed Google ID token.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Google ID token signature algorithm.');
  }

  const keys = options?.jwks ?? (await getGoogleJwks(options?.fetchImpl));
  const jwk = keys.find(k => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) {
    throw new Error('Unable to find matching Google signing key.');
  }

  const publicKey = createPublicKey({ key: jwk as any, format: 'jwk' });
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = Buffer.from(sigB64, 'base64url');
  const validSig = cryptoVerify('RSA-SHA256', signingInput, publicKey, signature);
  if (!validSig) {
    throw new Error('Invalid Google ID token signature.');
  }

  const iss = String(payload.iss ?? '');
  if (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') {
    throw new Error('Invalid Google ID token issuer.');
  }
  if (payload.aud !== expectedClientId) {
    throw new Error('Invalid Google ID token audience.');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Google ID token has expired.');
  }
  if (!payload.sub || !payload.email || payload.email_verified !== true) {
    throw new Error('Google account email is missing or not verified.');
  }

  return {
    provider: 'google',
    providerUserId: String(payload.sub),
    email: String(payload.email).toLowerCase().trim(),
    emailVerified: true,
    name: String(payload.name || String(payload.email).split('@')[0]),
    avatar: typeof payload.picture === 'string' ? payload.picture : undefined,
  };
}

export async function fetchGoogleProfile(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string; providerUserId: string; email: string; emailVerified: boolean; name: string; avatar?: string }> {
  const res = await fetchImpl('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Google userinfo fetch failed (${res.status})`);
  const data = await res.json() as any;
  if (!data.email) throw new Error('Google userinfo has no email');
  if (data.verified_email !== true) {
    throw new Error('Google account email is not verified.');
  }
  const providerUserId = String(data.id || data.sub || data.email);
  return {
    id: `google_${providerUserId}`,
    providerUserId,
    email: data.email.toLowerCase().trim(),
    emailVerified: true,
    name: data.name || data.email.split('@')[0],
    avatar: data.picture,
  };
}

// GitHub OAuth Helpers
export function getGitHubAuthUrl(params: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL('https://github.com/login/oauth/authorize');
  u.searchParams.set('client_id', params.clientId);
  u.searchParams.set('redirect_uri', params.redirectUri);
  u.searchParams.set('scope', 'read:user user:email');
  u.searchParams.set('state', params.state);
  return u.toString();
}

export async function exchangeGitHubCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accessToken: string }> {
  const fetcher = params.fetchImpl ?? fetch;
  const res = await fetcher('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'AuraBeat-Addon-Auth/1.0',
    },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
    }),
  });
  if (!res.ok) {
    throw new Error(`GitHub token exchange failed (${res.status})`);
  }
  const data = (await res.json()) as any;
  if (data.error || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Missing access_token from GitHub response');
  }
  return { accessToken: String(data.access_token) };
}

export async function fetchGitHubProfile(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VerifiedOAuthProfile> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'AuraBeat-Addon-Auth/1.0',
  };
  const userRes = await fetchImpl('https://api.github.com/user', { headers });
  if (!userRes.ok) throw new Error(`GitHub user fetch failed (${userRes.status})`);
  const userData = (await userRes.json()) as any;
  if (!userData?.id) throw new Error('Invalid GitHub user payload.');

  let selectedEmail: string | undefined;
  let emailVerified = false;

  const emailsRes = await fetchImpl('https://api.github.com/user/emails', { headers });
  if (emailsRes.ok) {
    const emails = (await emailsRes.json()) as Array<{ email?: string; primary?: boolean; verified?: boolean }>;
    if (Array.isArray(emails)) {
      const primaryVerified = emails.find(e => e.primary && e.verified && e.email);
      const anyVerified = emails.find(e => e.verified && e.email);
      const chosen = primaryVerified ?? anyVerified;
      if (chosen?.email) {
        selectedEmail = chosen.email.toLowerCase().trim();
        emailVerified = true;
      }
    }
  }

  if (!selectedEmail && typeof userData.email === 'string' && userData.email.includes('@')) {
    selectedEmail = userData.email.toLowerCase().trim();
    emailVerified = false;
  }

  if (!selectedEmail) {
    throw new Error('No verified email address found on GitHub account. Please verify an email in GitHub settings.');
  }

  return {
    provider: 'github',
    providerUserId: String(userData.id),
    email: selectedEmail,
    emailVerified,
    name: String(userData.name || userData.login || selectedEmail.split('@')[0]),
    avatar: typeof userData.avatar_url === 'string' ? userData.avatar_url : undefined,
  };
}

// Discord OAuth Helpers
export function getDiscordAuthUrl(params: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL('https://discord.com/api/oauth2/authorize');
  u.searchParams.set('client_id', params.clientId);
  u.searchParams.set('redirect_uri', params.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'identify email');
  u.searchParams.set('state', params.state);
  u.searchParams.set('prompt', 'consent');
  return u.toString();
}

export async function exchangeDiscordCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ accessToken: string }> {
  const res = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Discord token exchange failed (${res.status}): ${text}`);
  }
  const data = await res.json() as any;
  if (!data.access_token) throw new Error('Missing access_token from Discord response');
  return { accessToken: data.access_token };
}

export async function fetchDiscordProfile(accessToken: string): Promise<{ id: string; email: string; name: string; avatar?: string }> {
  const res = await fetch('https://discord.com/api/users/@me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Discord user fetch failed (${res.status})`);
  const data = await res.json() as any;
  const email = data.email ? data.email.toLowerCase().trim() : `${data.id}@discord.aurabeat.local`;
  let avatarUrl: string | undefined;
  if (data.avatar && data.id) {
    avatarUrl = `https://cdn.discordapp.com/avatars/${data.id}/${data.avatar}.png`;
  }
  return {
    id: `discord_${data.id}`,
    email,
    name: data.global_name || data.username || 'Discord User',
    avatar: avatarUrl,
  };
}
