import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import type { Config } from './config.js';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  normalizeEmail,
  parseDeviceName,
  signAccessToken,
  validateEmail,
  validatePasswordPolicy,
  verifyAccessToken,
  verifyPassword,
} from './auth-security.js';
import type { VerifiedOAuthProfile } from './auth.js';

export type AccountStatus = 'active' | 'pending_verification' | 'suspended' | 'deleted';
export type AuthProviderName = 'email' | 'google' | 'github' | 'discord';

export interface AuraBeatUserRecord {
  id: string;
  full_name: string;
  email: string;
  email_verified: boolean;
  password_hash: string | null;
  account_status: AccountStatus;
  failed_login_attempts: number;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface PublicUserProfile {
  id: string;
  fullName: string;
  email: string;
  emailVerified: boolean;
  accountStatus: AccountStatus;
  hasPassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuthIdentityRecord {
  id: string;
  user_id: string;
  provider: AuthProviderName;
  provider_user_id: string;
  provider_email: string | null;
  created_at: string;
}

export interface SessionRecord {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  device_name: string;
  user_agent: string;
  ip_address: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string;
  created_at: string;
}

export interface VerificationTokenRecord {
  id: string;
  user_id: string;
  token_hash: string;
  purpose: 'email_verify' | 'password_reset';
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface SecurityEventRecord {
  id: string;
  user_id: string;
  event_type: string;
  ip_address: string;
  user_agent: string;
  detail: string | null;
  created_at: string;
}

export interface IssuedSessionTokens {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  expiresInSec: number;
}

export class AuthStoreError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'AuthStoreError';
  }
}

const ACCESS_TTL_SEC = 7 * 24 * 60 * 60; // 7 days (auto-refreshed up to 30 days)
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

export function toPublicUser(user: AuraBeatUserRecord): PublicUserProfile {
  return {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    emailVerified: user.email_verified,
    accountStatus: user.account_status,
    hasPassword: Boolean(user.password_hash),
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
  };
}

export class AuraBeatAuthStore {
  private client: SupabaseClient | null = null;
  private supabaseHealthy = true;
  private lastCircuitTrip = 0;
  private usersById = new Map<string, AuraBeatUserRecord>();
  private userIdByEmail = new Map<string, string>();
  private identitiesById = new Map<string, AuthIdentityRecord>();
  private identityIdByProviderKey = new Map<string, string>();
  private sessionsById = new Map<string, SessionRecord>();
  private sessionIdByRefreshHash = new Map<string, string>();
  private usedRefreshHashes = new Map<string, { sessionId: string; userId: string }>();
  private tokensByHash = new Map<string, VerificationTokenRecord>();
  private eventsByUser = new Map<string, SecurityEventRecord[]>();

  constructor(private readonly config: Config) {
    const url = process.env.SUPABASE_URL ?? config.supabaseUrl;
    const key = process.env.SUPABASE_KEY ?? config.supabaseKey;
    const isTestRun = process.env.NODE_ENV === 'test' || process.argv.some(arg => /test[\\/]runner\.js$/i.test(arg));
    if (url && key && process.env.DISABLE_SUPABASE !== 'true' && !isTestRun) {
      try {
        this.client = createClient(url, key, {
          auth: { persistSession: false },
          global: {
            fetch: (input: any, init?: any) => {
              const signal = init?.signal && typeof (AbortSignal as any).any === 'function'
                ? (AbortSignal as any).any([init.signal, AbortSignal.timeout(1500)])
                : AbortSignal.timeout(1500);
              return fetch(input, { ...init, signal });
            },
          },
        });
      } catch {
        this.client = null;
      }
    }
  }

  private async trySupabase<T>(fn: (client: SupabaseClient) => PromiseLike<{ data: T | null; error: any }>): Promise<T | null> {
    if (!this.client) return null;
    if (!this.supabaseHealthy && Date.now() - this.lastCircuitTrip < 60_000) return null;
    try {
      const { data, error } = await fn(this.client);
      if (error) {
        this.supabaseHealthy = false;
        this.lastCircuitTrip = Date.now();
        return null;
      }
      this.supabaseHealthy = true;
      return data;
    } catch {
      this.supabaseHealthy = false;
      this.lastCircuitTrip = Date.now();
      return null;
    }
  }

  private saveUserLocal(user: AuraBeatUserRecord): AuraBeatUserRecord {
    this.usersById.set(user.id, user);
    this.userIdByEmail.set(normalizeEmail(user.email), user.id);
    return user;
  }

  private async findUserByEmail(email: string): Promise<AuraBeatUserRecord | null> {
    const norm = normalizeEmail(email);
    const localId = this.userIdByEmail.get(norm);
    if (localId) {
      const local = this.usersById.get(localId);
      if (local && local.account_status !== 'deleted') return local;
    }
    const remote = await this.trySupabase<AuraBeatUserRecord>(c =>
      c.from('aurabeat_users').select('*').eq('email', norm).neq('account_status', 'deleted').maybeSingle()
    );
    if (remote) return this.saveUserLocal(remote);
    return null;
  }

  async findUserById(userId: string): Promise<AuraBeatUserRecord | null> {
    const local = this.usersById.get(userId);
    if (local && local.account_status !== 'deleted') return local;
    const remote = await this.trySupabase<AuraBeatUserRecord>(c =>
      c.from('aurabeat_users').select('*').eq('id', userId).neq('account_status', 'deleted').maybeSingle()
    );
    if (remote) return this.saveUserLocal(remote);
    return null;
  }

  private async persistUser(user: AuraBeatUserRecord): Promise<void> {
    this.saveUserLocal(user);
    await this.trySupabase(c => c.from('aurabeat_users').upsert(user));
  }

  private async saveIdentity(identity: AuthIdentityRecord): Promise<void> {
    this.identitiesById.set(identity.id, identity);
    this.identityIdByProviderKey.set(`${identity.provider}:${identity.provider_user_id}`, identity.id);
    await this.trySupabase(c => c.from('aurabeat_auth_identities').upsert(identity));
  }

  private async findIdentity(provider: AuthProviderName, providerUserId: string): Promise<AuthIdentityRecord | null> {
    const key = `${provider}:${providerUserId}`;
    const localId = this.identityIdByProviderKey.get(key);
    if (localId) {
      const local = this.identitiesById.get(localId);
      if (local) return local;
    }
    const remote = await this.trySupabase<AuthIdentityRecord>(c =>
      c.from('aurabeat_auth_identities').select('*').eq('provider', provider).eq('provider_user_id', providerUserId).maybeSingle()
    );
    if (remote) {
      this.identitiesById.set(remote.id, remote);
      this.identityIdByProviderKey.set(key, remote.id);
      return remote;
    }
    return null;
  }

  async listUserIdentities(userId: string): Promise<AuthIdentityRecord[]> {
    const remote = await this.trySupabase<AuthIdentityRecord[]>(c =>
      c.from('aurabeat_auth_identities').select('*').eq('user_id', userId)
    );
    if (remote) {
      for (const id of remote) {
        this.identitiesById.set(id.id, id);
        this.identityIdByProviderKey.set(`${id.provider}:${id.provider_user_id}`, id.id);
      }
      return remote;
    }
    return Array.from(this.identitiesById.values()).filter(i => i.user_id === userId);
  }

  async recordSecurityEvent(
    userId: string,
    eventType: string,
    meta: { ipAddress?: string; userAgent?: string; detail?: string },
  ): Promise<void> {
    const ev: SecurityEventRecord = {
      id: `evt_${randomUUID()}`,
      user_id: userId,
      event_type: eventType,
      ip_address: meta.ipAddress ?? 'unknown',
      user_agent: (meta.userAgent ?? 'unknown').slice(0, 200),
      detail: meta.detail ?? null,
      created_at: new Date().toISOString(),
    };
    const list = this.eventsByUser.get(userId) ?? [];
    list.unshift(ev);
    if (list.length > 50) list.length = 50;
    this.eventsByUser.set(userId, list);
    await this.trySupabase(c => c.from('aurabeat_security_events').insert(ev));
  }

  async listSecurityEvents(userId: string): Promise<SecurityEventRecord[]> {
    const remote = await this.trySupabase<SecurityEventRecord[]>(c =>
      c.from('aurabeat_security_events').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(25)
    );
    if (remote) return remote;
    return this.eventsByUser.get(userId) ?? [];
  }

  private async issueVerificationToken(userId: string, purpose: 'email_verify' | 'password_reset', ttlMs: number): Promise<string> {
    const rawToken = generateOpaqueToken(24);
    const tokenHash = hashToken(rawToken);
    const rec: VerificationTokenRecord = {
      id: `vtok_${randomUUID()}`,
      user_id: userId,
      token_hash: tokenHash,
      purpose,
      expires_at: new Date(Date.now() + ttlMs).toISOString(),
      used_at: null,
      created_at: new Date().toISOString(),
    };
    this.tokensByHash.set(tokenHash, rec);
    await this.trySupabase(c => c.from('aurabeat_verification_tokens').insert(rec));
    return rawToken;
  }

  private async createSession(
    user: AuraBeatUserRecord,
    meta: { ipAddress?: string; userAgent?: string },
  ): Promise<IssuedSessionTokens> {
    const sessionId = `sess_${randomUUID()}`;
    const refreshToken = generateOpaqueToken(36);
    const refreshHash = hashToken(refreshToken);
    const nowIso = new Date().toISOString();
    const session: SessionRecord = {
      id: sessionId,
      user_id: user.id,
      refresh_token_hash: refreshHash,
      device_name: parseDeviceName(meta.userAgent),
      user_agent: (meta.userAgent ?? 'unknown').slice(0, 200),
      ip_address: meta.ipAddress ?? 'unknown',
      expires_at: new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
      revoked_at: null,
      last_used_at: nowIso,
      created_at: nowIso,
    };
    this.sessionsById.set(session.id, session);
    this.sessionIdByRefreshHash.set(refreshHash, session.id);
    await this.trySupabase(c => c.from('aurabeat_sessions').insert(session));

    const accessToken = signAccessToken(
      { sub: user.id, sid: session.id, email: user.email, name: user.full_name },
      this.config.idSecret,
      ACCESS_TTL_SEC,
    );
    return { accessToken, refreshToken, sessionId: session.id, expiresInSec: ACCESS_TTL_SEC };
  }

  async registerEmailUser(input: {
    fullName: unknown;
    email: unknown;
    password: unknown;
    confirmPassword: unknown;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<{ user: PublicUserProfile; verificationToken: string }> {
    const name = typeof input.fullName === 'string' ? input.fullName.trim() : '';
    if (name.length < 2 || name.length > 80) {
      throw new AuthStoreError(400, 'Full name must be between 2 and 80 characters.');
    }
    const emailRes = validateEmail(input.email);
    if (!emailRes.ok) throw new AuthStoreError(400, emailRes.error);
    const passRes = validatePasswordPolicy(input.password);
    if (!passRes.ok) throw new AuthStoreError(400, passRes.error);
    if (input.password !== input.confirmPassword) {
      throw new AuthStoreError(400, 'Password and confirmation password do not match.');
    }

    const existing = await this.findUserByEmail(emailRes.email);
    if (existing) {
      throw new AuthStoreError(409, 'An account with this email address already exists.');
    }

    const now = new Date().toISOString();
    const user: AuraBeatUserRecord = {
      id: `usr_${randomUUID()}`,
      full_name: name,
      email: emailRes.email,
      email_verified: false,
      password_hash: await hashPassword(passRes.password),
      account_status: 'pending_verification',
      failed_login_attempts: 0,
      locked_until: null,
      created_at: now,
      updated_at: now,
      last_login_at: null,
    };
    await this.persistUser(user);
    await this.saveIdentity({
      id: `ident_${randomUUID()}`,
      user_id: user.id,
      provider: 'email',
      provider_user_id: user.email,
      provider_email: user.email,
      created_at: now,
    });

    const verificationToken = await this.issueVerificationToken(user.id, 'email_verify', VERIFY_TTL_MS);
    await this.recordSecurityEvent(user.id, 'account_registered', {
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      detail: 'Email/password registration pending verification',
    });

    return { user: toPublicUser(user), verificationToken };
  }

  async verifyEmailToken(rawToken: unknown, meta?: { ipAddress?: string; userAgent?: string }): Promise<{
    user: PublicUserProfile;
    tokens: IssuedSessionTokens;
  }> {
    if (typeof rawToken !== 'string' || rawToken.trim().length < 16) {
      throw new AuthStoreError(400, 'Invalid or missing verification token.');
    }
    const tokenHash = hashToken(rawToken.trim());
    let rec = this.tokensByHash.get(tokenHash) ?? null;
    if (!rec) {
      rec = await this.trySupabase<VerificationTokenRecord>(c =>
        c.from('aurabeat_verification_tokens').select('*').eq('token_hash', tokenHash).maybeSingle()
      );
    }
    if (!rec || rec.purpose !== 'email_verify' || rec.used_at || Date.parse(rec.expires_at) <= Date.now()) {
      throw new AuthStoreError(400, 'Verification link is invalid or has expired.');
    }

    const user = await this.findUserById(rec.user_id);
    if (!user) throw new AuthStoreError(404, 'Account not found.');

    const now = new Date().toISOString();
    rec.used_at = now;
    this.tokensByHash.set(tokenHash, rec);
    await this.trySupabase(c => c.from('aurabeat_verification_tokens').update({ used_at: now }).eq('id', rec!.id));

    user.email_verified = true;
    if (user.account_status === 'pending_verification') {
      user.account_status = 'active';
    }
    user.updated_at = now;
    user.last_login_at = now;
    await this.persistUser(user);

    await this.recordSecurityEvent(user.id, 'email_verified', {
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    const tokens = await this.createSession(user, meta ?? {});
    return { user: toPublicUser(user), tokens };
  }

  async resendVerificationToken(emailRaw: unknown): Promise<{ verificationToken?: string }> {
    const emailRes = validateEmail(emailRaw);
    if (!emailRes.ok) throw new AuthStoreError(400, emailRes.error);
    const user = await this.findUserByEmail(emailRes.email);
    if (!user || user.email_verified) return {};
    const verificationToken = await this.issueVerificationToken(user.id, 'email_verify', VERIFY_TTL_MS);
    return { verificationToken };
  }

  async loginEmailUser(input: {
    email: unknown;
    password: unknown;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<{ user: PublicUserProfile; tokens: IssuedSessionTokens }> {
    const emailRes = validateEmail(input.email);
    if (!emailRes.ok) throw new AuthStoreError(400, emailRes.error);
    if (typeof input.password !== 'string' || !input.password) {
      throw new AuthStoreError(400, 'Password is required.');
    }

    const user = await this.findUserByEmail(emailRes.email);
    if (!user) {
      throw new AuthStoreError(401, 'Invalid email or password.');
    }
    if (user.account_status === 'suspended') {
      throw new AuthStoreError(403, 'This account has been suspended.');
    }
    if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
      throw new AuthStoreError(429, 'Account temporarily locked due to repeated failed attempts. Try again later.');
    }

    const validPass = await verifyPassword(input.password, user.password_hash);
    if (!validPass) {
      user.failed_login_attempts += 1;
      if (user.failed_login_attempts >= MAX_FAILED_ATTEMPTS) {
        user.locked_until = new Date(Date.now() + LOCKOUT_MS).toISOString();
      }
      user.updated_at = new Date().toISOString();
      await this.persistUser(user);
      await this.recordSecurityEvent(user.id, 'login_failed', {
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        detail: `Failed attempt ${user.failed_login_attempts}`,
      });
      if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
        throw new AuthStoreError(429, 'Too many failed login attempts. Account locked for 15 minutes.');
      }
      throw new AuthStoreError(401, 'Invalid email or password.');
    }

    if (!user.email_verified || user.account_status === 'pending_verification') {
      throw new AuthStoreError(403, 'Please verify your email address before signing in.', 'EMAIL_NOT_VERIFIED');
    }

    const prevIp = (await this.listSecurityEvents(user.id)).find(e => e.event_type === 'login_success')?.ip_address;
    const now = new Date().toISOString();
    user.failed_login_attempts = 0;
    user.locked_until = null;
    user.last_login_at = now;
    user.updated_at = now;
    await this.persistUser(user);

    const isNewIp = Boolean(prevIp && input.ipAddress && prevIp !== input.ipAddress);
    await this.recordSecurityEvent(user.id, isNewIp ? 'suspicious_login_new_ip' : 'login_success', {
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      detail: isNewIp ? `Login from new IP (${input.ipAddress})` : 'Email/password sign-in',
    });

    const tokens = await this.createSession(user, { ipAddress: input.ipAddress, userAgent: input.userAgent });
    return { user: toPublicUser(user), tokens };
  }

  async requestPasswordReset(emailRaw: unknown, meta?: { ipAddress?: string; userAgent?: string }): Promise<{
    resetToken?: string;
  }> {
    const emailRes = validateEmail(emailRaw);
    if (!emailRes.ok) throw new AuthStoreError(400, emailRes.error);
    const user = await this.findUserByEmail(emailRes.email);
    if (!user || user.account_status === 'suspended') {
      return {};
    }
    const resetToken = await this.issueVerificationToken(user.id, 'password_reset', RESET_TTL_MS);
    await this.recordSecurityEvent(user.id, 'password_reset_requested', {
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return { resetToken };
  }

  async resetPasswordWithToken(input: {
    token: unknown;
    newPassword: unknown;
    confirmPassword: unknown;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void> {
    if (typeof input.token !== 'string' || input.token.trim().length < 16) {
      throw new AuthStoreError(400, 'Invalid or missing password reset token.');
    }
    const passRes = validatePasswordPolicy(input.newPassword);
    if (!passRes.ok) throw new AuthStoreError(400, passRes.error);
    if (input.newPassword !== input.confirmPassword) {
      throw new AuthStoreError(400, 'Password and confirmation password do not match.');
    }

    const tokenHash = hashToken(input.token.trim());
    let rec = this.tokensByHash.get(tokenHash) ?? null;
    if (!rec) {
      rec = await this.trySupabase<VerificationTokenRecord>(c =>
        c.from('aurabeat_verification_tokens').select('*').eq('token_hash', tokenHash).maybeSingle()
      );
    }
    if (!rec || rec.purpose !== 'password_reset' || rec.used_at || Date.parse(rec.expires_at) <= Date.now()) {
      throw new AuthStoreError(400, 'Password reset link is invalid or has expired.');
    }

    const user = await this.findUserById(rec.user_id);
    if (!user) throw new AuthStoreError(404, 'Account not found.');

    const now = new Date().toISOString();
    rec.used_at = now;
    this.tokensByHash.set(tokenHash, rec);
    await this.trySupabase(c => c.from('aurabeat_verification_tokens').update({ used_at: now }).eq('id', rec!.id));

    user.password_hash = await hashPassword(passRes.password);
    user.failed_login_attempts = 0;
    user.locked_until = null;
    user.updated_at = now;
    await this.persistUser(user);

    await this.revokeAllUserSessions(user.id);
    await this.recordSecurityEvent(user.id, 'password_reset_completed', {
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
  }

  async resolveOrCreateOAuthUser(
    profile: VerifiedOAuthProfile,
    meta: { ipAddress?: string; userAgent?: string },
  ): Promise<{ user: PublicUserProfile; tokens: IssuedSessionTokens; isNewUser: boolean }> {
    const existingIdentity = await this.findIdentity(profile.provider, profile.providerUserId);
    const now = new Date().toISOString();

    if (existingIdentity) {
      const user = await this.findUserById(existingIdentity.user_id);
      if (!user) throw new AuthStoreError(404, 'Linked account no longer exists.');
      if (user.account_status === 'suspended') throw new AuthStoreError(403, 'Account is suspended.');
      user.last_login_at = now;
      user.updated_at = now;
      await this.persistUser(user);
      await this.recordSecurityEvent(user.id, 'oauth_login', {
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        detail: `${profile.provider} sign-in`,
      });
      const tokens = await this.createSession(user, meta);
      return { user: toPublicUser(user), tokens, isNewUser: false };
    }

    // Check email match: ONLY auto-merge when BOTH existing account and OAuth email are verified!
    const existingByEmail = await this.findUserByEmail(profile.email);
    if (existingByEmail) {
      if (!existingByEmail.email_verified || !profile.emailVerified) {
        throw new AuthStoreError(
          409,
          'An unverified account with this email already exists. Verify ownership or sign in first to link this provider.',
          'ACCOUNT_LINK_REQUIRED',
        );
      }
      await this.saveIdentity({
        id: `ident_${randomUUID()}`,
        user_id: existingByEmail.id,
        provider: profile.provider,
        provider_user_id: profile.providerUserId,
        provider_email: profile.email,
        created_at: now,
      });
      existingByEmail.last_login_at = now;
      existingByEmail.updated_at = now;
      await this.persistUser(existingByEmail);
      await this.recordSecurityEvent(existingByEmail.id, 'oauth_auto_linked_login', {
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        detail: `Verified ${profile.provider} identity linked on sign-in`,
      });
      const tokens = await this.createSession(existingByEmail, meta);
      return { user: toPublicUser(existingByEmail), tokens, isNewUser: false };
    }

    // Create brand-new unified AuraBeat user
    const user: AuraBeatUserRecord = {
      id: `usr_${randomUUID()}`,
      full_name: profile.name,
      email: normalizeEmail(profile.email),
      email_verified: profile.emailVerified,
      password_hash: null,
      account_status: profile.emailVerified ? 'active' : 'pending_verification',
      failed_login_attempts: 0,
      locked_until: null,
      created_at: now,
      updated_at: now,
      last_login_at: now,
    };
    await this.persistUser(user);
    await this.saveIdentity({
      id: `ident_${randomUUID()}`,
      user_id: user.id,
      provider: profile.provider,
      provider_user_id: profile.providerUserId,
      provider_email: user.email,
      created_at: now,
    });
    await this.recordSecurityEvent(user.id, 'oauth_registered', {
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      detail: `Created via ${profile.provider}`,
    });

    const tokens = await this.createSession(user, meta);
    return { user: toPublicUser(user), tokens, isNewUser: true };
  }

  async linkOAuthIdentity(
    userId: string,
    profile: VerifiedOAuthProfile,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthIdentityRecord[]> {
    const existingIdentity = await this.findIdentity(profile.provider, profile.providerUserId);
    if (existingIdentity && existingIdentity.user_id !== userId) {
      throw new AuthStoreError(409, `This ${profile.provider} account is already linked to another AuraBeat user.`);
    }
    if (!existingIdentity) {
      await this.saveIdentity({
        id: `ident_${randomUUID()}`,
        user_id: userId,
        provider: profile.provider,
        provider_user_id: profile.providerUserId,
        provider_email: profile.email,
        created_at: new Date().toISOString(),
      });
      await this.recordSecurityEvent(userId, 'identity_linked', {
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        detail: `Linked ${profile.provider} (${profile.email})`,
      });
    }
    return this.listUserIdentities(userId);
  }

  async unlinkIdentity(
    userId: string,
    provider: AuthProviderName,
    passwordForReauth?: string,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthIdentityRecord[]> {
    const user = await this.findUserById(userId);
    if (!user) throw new AuthStoreError(404, 'Account not found.');
    if (user.password_hash) {
      const ok = await verifyPassword(passwordForReauth ?? '', user.password_hash);
      if (!ok) throw new AuthStoreError(401, 'Current password confirmation is required to unlink a login method.');
    }

    const identities = await this.listUserIdentities(userId);
    const target = identities.find(i => i.provider === provider);
    if (!target) throw new AuthStoreError(404, `${provider} is not linked to this account.`);
    if (identities.length <= 1) {
      throw new AuthStoreError(400, 'Cannot unlink your only remaining sign-in method.');
    }

    this.identitiesById.delete(target.id);
    this.identityIdByProviderKey.delete(`${target.provider}:${target.provider_user_id}`);
    await this.trySupabase(c => c.from('aurabeat_auth_identities').delete().eq('id', target.id));

    await this.recordSecurityEvent(userId, 'identity_unlinked', {
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      detail: `Unlinked ${provider}`,
    });
    return this.listUserIdentities(userId);
  }

  async validateActiveSession(accessToken: string | undefined): Promise<{
    user: AuraBeatUserRecord;
    session: SessionRecord;
  } | null> {
    const payload = verifyAccessToken(accessToken, this.config.idSecret);
    if (!payload) return null;
    const session = await this.findSessionById(payload.sid);
    if (session) {
      if (session.user_id !== payload.sub || session.revoked_at || Date.parse(session.expires_at) <= Date.now()) {
        return null;
      }
      const user = await this.findUserById(payload.sub);
      if (!user || user.account_status !== 'active') return null;
      return { user, session };
    }

    // Serverless cold-start fallback: if Supabase is unavailable or not configured,
    // trust the valid HMAC-signed token payload when no local session record exists.
    if (!this.client || !this.supabaseHealthy) {
      const nowIso = new Date(payload.iat * 1000).toISOString();
      const syntheticUser: AuraBeatUserRecord = this.usersById.get(payload.sub) ?? {
        id: payload.sub,
        full_name: payload.name || payload.email.split('@')[0],
        email: payload.email,
        email_verified: true,
        password_hash: null,
        account_status: 'active',
        failed_login_attempts: 0,
        locked_until: null,
        created_at: nowIso,
        updated_at: nowIso,
        last_login_at: nowIso,
      };
      if (syntheticUser.account_status !== 'active') return null;
      const syntheticSession: SessionRecord = {
        id: payload.sid,
        user_id: payload.sub,
        refresh_token_hash: '',
        device_name: 'Browser Session',
        user_agent: 'unknown',
        ip_address: 'unknown',
        expires_at: new Date(payload.exp * 1000).toISOString(),
        revoked_at: null,
        last_used_at: nowIso,
        created_at: nowIso,
      };
      return { user: syntheticUser, session: syntheticSession };
    }

    return null;
  }

  private async findSessionById(sessionId: string): Promise<SessionRecord | null> {
    const local = this.sessionsById.get(sessionId);
    if (local) return local;
    const remote = await this.trySupabase<SessionRecord>(c =>
      c.from('aurabeat_sessions').select('*').eq('id', sessionId).maybeSingle()
    );
    if (remote) {
      this.sessionsById.set(remote.id, remote);
      this.sessionIdByRefreshHash.set(remote.refresh_token_hash, remote.id);
      return remote;
    }
    return null;
  }

  async refreshSessionWithRotation(
    rawRefreshToken: unknown,
    meta: { ipAddress?: string; userAgent?: string },
  ): Promise<{ user: PublicUserProfile; tokens: IssuedSessionTokens }> {
    if (typeof rawRefreshToken !== 'string' || rawRefreshToken.trim().length < 20) {
      throw new AuthStoreError(401, 'Invalid refresh token.');
    }
    const oldHash = hashToken(rawRefreshToken.trim());

    // Replay detection: if an already-rotated refresh token is presented again, revoke ALL sessions for that user!
    const replayed = this.usedRefreshHashes.get(oldHash);
    if (replayed) {
      await this.revokeAllUserSessions(replayed.userId);
      await this.recordSecurityEvent(replayed.userId, 'refresh_token_replay_detected', {
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        detail: 'Revoked all active sessions due to refresh token reuse',
      });
      throw new AuthStoreError(401, 'Session invalidated due to token reuse. Please sign in again.');
    }

    let sessionId = this.sessionIdByRefreshHash.get(oldHash);
    let session = sessionId ? this.sessionsById.get(sessionId) ?? null : null;
    if (!session) {
      session = await this.trySupabase<SessionRecord>(c =>
        c.from('aurabeat_sessions').select('*').eq('refresh_token_hash', oldHash).maybeSingle()
      );
      if (session) {
        this.sessionsById.set(session.id, session);
        this.sessionIdByRefreshHash.set(oldHash, session.id);
      }
    }

    if (!session || session.revoked_at || Date.parse(session.expires_at) <= Date.now()) {
      throw new AuthStoreError(401, 'Session has expired or been revoked.');
    }

    const user = await this.findUserById(session.user_id);
    if (!user || user.account_status !== 'active') {
      throw new AuthStoreError(401, 'Account is not active.');
    }

    // Rotate refresh token
    const newRefreshToken = generateOpaqueToken(36);
    const newRefreshHash = hashToken(newRefreshToken);
    const nowIso = new Date().toISOString();

    this.usedRefreshHashes.set(oldHash, { sessionId: session.id, userId: user.id });
    this.sessionIdByRefreshHash.delete(oldHash);
    this.sessionIdByRefreshHash.set(newRefreshHash, session.id);
    session.refresh_token_hash = newRefreshHash;
    session.last_used_at = nowIso;
    session.expires_at = new Date(Date.now() + REFRESH_TTL_MS).toISOString();
    this.sessionsById.set(session.id, session);
    await this.trySupabase(c =>
      c.from('aurabeat_sessions')
        .update({ refresh_token_hash: newRefreshHash, last_used_at: nowIso, expires_at: session!.expires_at })
        .eq('id', session!.id)
    );

    const accessToken = signAccessToken(
      { sub: user.id, sid: session.id, email: user.email, name: user.full_name },
      this.config.idSecret,
      ACCESS_TTL_SEC,
    );

    return {
      user: toPublicUser(user),
      tokens: { accessToken, refreshToken: newRefreshToken, sessionId: session.id, expiresInSec: ACCESS_TTL_SEC },
    };
  }

  async listUserSessions(userId: string): Promise<Array<{
    id: string;
    deviceName: string;
    ipAddress: string;
    lastUsedAt: string;
    createdAt: string;
    expiresAt: string;
  }>> {
    const remote = await this.trySupabase<SessionRecord[]>(c =>
      c.from('aurabeat_sessions').select('*').eq('user_id', userId).is('revoked_at', null)
    );
    const list = remote ?? Array.from(this.sessionsById.values()).filter(
      s => s.user_id === userId && !s.revoked_at && Date.parse(s.expires_at) > Date.now()
    );
    return list.map(s => ({
      id: s.id,
      deviceName: s.device_name,
      ipAddress: s.ip_address,
      lastUsedAt: s.last_used_at,
      createdAt: s.created_at,
      expiresAt: s.expires_at,
    }));
  }

  async revokeSession(userId: string, sessionId: string): Promise<boolean> {
    const session = await this.findSessionById(sessionId);
    if (!session || session.user_id !== userId) return false;
    const nowIso = new Date().toISOString();
    session.revoked_at = nowIso;
    this.sessionsById.set(session.id, session);
    await this.trySupabase(c => c.from('aurabeat_sessions').update({ revoked_at: nowIso }).eq('id', session.id));
    return true;
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    for (const session of this.sessionsById.values()) {
      if (session.user_id === userId && !session.revoked_at) {
        session.revoked_at = nowIso;
      }
    }
    await this.trySupabase(c => c.from('aurabeat_sessions').update({ revoked_at: nowIso }).eq('user_id', userId).is('revoked_at', null));
  }

  async updateUserProfile(userId: string, fullNameRaw: unknown): Promise<PublicUserProfile> {
    const name = typeof fullNameRaw === 'string' ? fullNameRaw.trim() : '';
    if (name.length < 2 || name.length > 80) {
      throw new AuthStoreError(400, 'Full name must be between 2 and 80 characters.');
    }
    const user = await this.findUserById(userId);
    if (!user) throw new AuthStoreError(404, 'Account not found.');
    user.full_name = name;
    user.updated_at = new Date().toISOString();
    await this.persistUser(user);
    return toPublicUser(user);
  }

  async deleteUserAccount(
    userId: string,
    passwordForReauth: unknown,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const user = await this.findUserById(userId);
    if (!user) throw new AuthStoreError(404, 'Account not found.');
    if (user.password_hash) {
      const ok = await verifyPassword(typeof passwordForReauth === 'string' ? passwordForReauth : '', user.password_hash);
      if (!ok) throw new AuthStoreError(401, 'Current password confirmation is required to delete your account.');
    }

    await this.revokeAllUserSessions(userId);
    await this.recordSecurityEvent(userId, 'account_deleted', {
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    this.userIdByEmail.delete(normalizeEmail(user.email));
    this.usersById.delete(userId);
    for (const ident of Array.from(this.identitiesById.values())) {
      if (ident.user_id === userId) {
        this.identitiesById.delete(ident.id);
        this.identityIdByProviderKey.delete(`${ident.provider}:${ident.provider_user_id}`);
      }
    }
    await this.trySupabase(c => c.from('aurabeat_users').delete().eq('id', userId));
  }

  async adminGetUserStats(): Promise<{
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    newUsersToday: number;
    recentRegistrations: PublicUserProfile[];
    dailyGrowth: Array<{ date: string; count: number }>;
  }> {
    const remote = await this.trySupabase<Omit<AuraBeatUserRecord, 'password_hash'>[]>(c =>
      c.from('aurabeat_users').select('id, full_name, email, email_verified, account_status, failed_login_attempts, locked_until, created_at, updated_at, last_login_at').neq('account_status', 'deleted').order('created_at', { ascending: false }).limit(500)
    );
    const merged = new Map<string, AuraBeatUserRecord>(this.usersById);
    if (Array.isArray(remote)) {
      for (const row of remote) {
        if (row.account_status !== 'deleted') merged.set(row.id, { ...row, password_hash: null });
      }
    }
    const all = [...merged.values()].filter(u => u.account_status !== 'deleted');
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const growthMap = new Map<string, number>();
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      growthMap.set(d, 0);
    }
    let activeUsers = 0;
    let suspendedUsers = 0;
    let newUsersToday = 0;
    for (const u of all) {
      if (u.account_status === 'active') activeUsers += 1;
      if (u.account_status === 'suspended') suspendedUsers += 1;
      const day = (u.created_at ?? '').slice(0, 10);
      if (day === todayPrefix) newUsersToday += 1;
      if (growthMap.has(day)) growthMap.set(day, (growthMap.get(day) ?? 0) + 1);
    }
    const sorted = [...all].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    return {
      totalUsers: all.length,
      activeUsers,
      suspendedUsers,
      newUsersToday,
      recentRegistrations: sorted.slice(0, 8).map(toPublicUser),
      dailyGrowth: [...growthMap.entries()].map(([date, count]) => ({ date, count })),
    };
  }

  async adminListUsers(opts: {
    search?: string;
    status?: string;
    dateFrom?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ users: PublicUserProfile[]; total: number }> {
    const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);
    const search = (opts.search ?? '').trim().toLowerCase();
    const status = (opts.status ?? 'all').trim().toLowerCase();
    const dateFrom = (opts.dateFrom ?? '').trim();

    const remote = await this.trySupabase<Omit<AuraBeatUserRecord, 'password_hash'>[]>(c =>
      c.from('aurabeat_users').select('id, full_name, email, email_verified, account_status, failed_login_attempts, locked_until, created_at, updated_at, last_login_at').neq('account_status', 'deleted').order('created_at', { ascending: false }).limit(500)
    );
    const merged = new Map<string, AuraBeatUserRecord>(this.usersById);
    if (Array.isArray(remote)) {
      for (const row of remote) {
        if (row.account_status !== 'deleted') merged.set(row.id, { ...row, password_hash: null });
      }
    }

    let list = [...merged.values()].filter(u => u.account_status !== 'deleted');
    if (search) {
      list = list.filter(u => u.email.toLowerCase().includes(search) || u.full_name.toLowerCase().includes(search));
    }
    if (status && status !== 'all') {
      list = list.filter(u => u.account_status === status);
    }
    if (dateFrom) {
      list = list.filter(u => (u.created_at ?? '').slice(0, 10) >= dateFrom);
    }
    list.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    return {
      users: list.slice(offset, offset + limit).map(toPublicUser),
      total: list.length,
    };
  }

  async adminSetUserStatus(userId: string, status: 'active' | 'suspended'): Promise<PublicUserProfile | null> {
    const user = await this.findUserById(userId);
    if (!user) return null;
    user.account_status = status;
    user.updated_at = new Date().toISOString();
    if (status === 'suspended') {
      await this.revokeAllUserSessions(userId);
    }
    await this.persistUser(user);
    return toPublicUser(user);
  }
}
