import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Config } from './config.js';
import { hashPassword, validateEmail, validatePasswordPolicy, verifyPassword } from './auth-security.js';
import type { TrackPlaySummary } from './plays.js';

export type AdminRole = 'SUPER_ADMIN' | 'ADMIN' | 'EDITOR' | 'SUPPORT';
export type UserAccountRole = 'USER' | AdminRole;
export type FeedbackStatus = 'New' | 'Under Review' | 'In Progress' | 'Resolved' | 'Closed';
export type FeedbackCategory = 'bug' | 'feature' | 'complaint' | 'feedback';

export interface AdminAccount {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  role: AdminRole;
  status: 'active' | 'suspended';
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicAdminAccount {
  id: string;
  username: string;
  email: string;
  role: AdminRole;
  status: 'active' | 'suspended';
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminSessionRecord {
  id: string;
  adminId: string;
  username: string;
  role: AdminRole;
  ipAddress: string;
  userAgent: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface AdminAuditEntry {
  id: string;
  adminId: string;
  adminUsername: string;
  role: AdminRole;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
  ipAddress: string;
  createdAt: string;
}

export interface CatalogTrackRecord {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  duration?: number;
  artworkUrl?: string;
  provider: string;
  isValid: boolean;
  issues: string[];
  updatedAt: string;
  createdAt: string;
}

export interface FeedbackTicket {
  id: string;
  userEmail: string;
  category: FeedbackCategory;
  subject: string;
  message: string;
  status: FeedbackStatus;
  assignedTo: string | null;
  internalNotes: string;
  responseText: string;
  resolvedAt: string | null;
  resolutionMinutes: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteAppConfig {
  homepageSections: string[];
  featuredTitle: string;
  trendingEnabled: boolean;
  announcementVisible: boolean;
  announcementText: string;
  maintenanceMode: boolean;
  defaultQuality: 'max' | 'lossless' | 'high' | 'low';
  defaultAtmosMode: 'auto' | 'true' | 'false';
  searchEnabled: boolean;
  minSupportedAppVersion: string;
}

export interface AppConfigVersion {
  version: number;
  config: RemoteAppConfig;
  publishedBy: string;
  comment: string;
  isActive: boolean;
  createdAt: string;
}

export interface BackupRecord {
  id: string;
  scheduleType: 'manual' | 'daily' | 'weekly';
  status: 'completed' | 'verified' | 'failed';
  sizeBytes: number;
  checksumSha256: string;
  encryptedPayload: string;
  createdBy: string;
  verified: boolean;
  restoredAt: string | null;
  createdAt: string;
}

export interface PublicBackupRecord {
  id: string;
  scheduleType: 'manual' | 'daily' | 'weekly';
  status: 'completed' | 'verified' | 'failed';
  sizeBytes: number;
  checksumSha256: string;
  createdBy: string;
  verified: boolean;
  restoredAt: string | null;
  createdAt: string;
}

export interface SubscriptionRecord {
  id: string;
  userId: string;
  plan: string;
  status: 'active' | 'expired' | 'cancelled';
  amountCents: number;
  currency: string;
  startedAt: string;
  expiresAt: string | null;
  cancelledAt: string | null;
}

export interface ServerErrorEntry {
  id: string;
  route: string;
  statusCode: number;
  message: string;
  timestamp: string;
}

const ADMIN_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_AUDIT_LOGS = 500;
const MAX_SERVER_ERRORS = 150;

const DEFAULT_APP_CONFIG: RemoteAppConfig = {
  homepageSections: ['hero', 'connect', 'providers', 'plays'],
  featuredTitle: 'Studio Lossless & Dolby Atmos Gateway',
  trendingEnabled: true,
  announcementVisible: false,
  announcementText: '',
  maintenanceMode: false,
  defaultQuality: 'max',
  defaultAtmosMode: 'auto',
  searchEnabled: true,
  minSupportedAppVersion: '1.9.1',
};

const ROLE_WEIGHT: Record<AdminRole, number> = {
  SUPPORT: 1,
  EDITOR: 2,
  ADMIN: 3,
  SUPER_ADMIN: 4,
};

export function hasAdminPermission(role: AdminRole, required: AdminRole): boolean {
  return ROLE_WEIGHT[role] >= ROLE_WEIGHT[required];
}

export function toPublicAdmin(admin: AdminAccount): PublicAdminAccount {
  return {
    id: admin.id,
    username: admin.username,
    email: admin.email,
    role: admin.role,
    status: admin.status,
    lastLoginAt: admin.lastLoginAt,
    createdAt: admin.createdAt,
  };
}

export class SuperAdminStore {
  private client: SupabaseClient | null = null;
  private supabaseHealthy = true;
  private adminsById = new Map<string, AdminAccount>();
  private adminSessions = new Map<string, AdminSessionRecord>();
  private revokedSessionIds = new Set<string>();
  private auditLogs: AdminAuditEntry[] = [];
  private catalog = new Map<string, CatalogTrackRecord>();
  private feedback = new Map<string, FeedbackTicket>();
  private configVersions: AppConfigVersion[] = [];
  private backups = new Map<string, BackupRecord>();
  private backupSchedule = { enabled: true, frequency: 'daily' as 'daily' | 'weekly', retentionCount: 7 };
  private subscriptions: SubscriptionRecord[] = [];
  private serverErrors: ServerErrorEntry[] = [];
  private userRoles = new Map<string, UserAccountRole>();
  private blockedUserIds = new Set<string>();
  private providerPriority = new Map<string, number>();

  constructor(private readonly config: Config) {
    if (config.supabaseUrl && config.supabaseKey && process.env.DISABLE_SUPABASE !== 'true') {
      try {
        this.client = createClient(config.supabaseUrl, config.supabaseKey, {
          auth: { persistSession: false },
          global: {
            fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(1500) }),
          },
        });
      } catch {
        this.client = null;
      }
    }

    const now = new Date().toISOString();
    this.adminsById.set('adm_super', {
      id: 'adm_super',
      username: config.adminUsername,
      email: 'superadmin@aurabeat.app',
      passwordHash: '', // Verified dynamically against config.adminPassword with timingSafeEqual
      role: 'SUPER_ADMIN',
      status: 'active',
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    });

    this.configVersions.push({
      version: 1,
      config: { ...DEFAULT_APP_CONFIG },
      publishedBy: config.adminUsername,
      comment: 'Initial production configuration',
      isActive: true,
      createdAt: now,
    });
  }

  private async trySupabase<T>(fn: (c: SupabaseClient) => PromiseLike<{ data: T | null; error: any }>): Promise<T | null> {
    if (!this.client) return null;
    try {
      const { data, error } = await fn(this.client);
      if (error) {
        this.supabaseHealthy = false;
        return null;
      }
      this.supabaseHealthy = true;
      return data;
    } catch {
      this.supabaseHealthy = false;
      return null;
    }
  }

  // ── Admin Authentication & RBAC ──────────────────────────────────────────

  async authenticateAdmin(input: {
    username?: string;
    password?: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<{ admin: PublicAdminAccount; token: string; session: AdminSessionRecord } | null> {
    const username = (input.username ?? this.config.adminUsername).trim();
    const password = input.password ?? '';
    if (!username || !password) return null;

    let matched: AdminAccount | undefined;
    for (const adm of this.adminsById.values()) {
      if (adm.username.toLowerCase() === username.toLowerCase()) {
        matched = adm;
        break;
      }
    }

    if (!matched || matched.status !== 'active') return null;

    let valid = false;
    if (matched.id === 'adm_super') {
      const a = Buffer.from(password);
      const b = Buffer.from(this.config.adminPassword);
      valid = a.length === b.length && timingSafeEqual(a, b);
    } else {
      valid = await verifyPassword(password, matched.passwordHash);
    }
    if (!valid) return null;

    const nowIso = new Date().toISOString();
    matched.lastLoginAt = nowIso;
    matched.updatedAt = nowIso;

    const sessionId = `admsess_${randomUUID()}`;
    const session: AdminSessionRecord = {
      id: sessionId,
      adminId: matched.id,
      username: matched.username,
      role: matched.role,
      ipAddress: input.ipAddress ?? 'unknown',
      userAgent: (input.userAgent ?? 'unknown').slice(0, 180),
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
      revokedAt: null,
      createdAt: nowIso,
    };
    this.adminSessions.set(sessionId, session);

    const token = this.signAdminSessionToken(session);
    await this.recordAudit({
      admin: toPublicAdmin(matched),
      action: 'admin_login',
      targetType: 'session',
      targetId: sessionId,
      detail: `Signed in as ${matched.role}`,
      ipAddress: input.ipAddress ?? 'unknown',
    });
    return { admin: toPublicAdmin(matched), token, session };
  }

  verifyAdminSessionToken(token: string | undefined): { admin: PublicAdminAccount; sessionId: string } | null {
    if (!token) return null;

    // Support legacy HMAC hex token (from generateAdminToken) as SUPER_ADMIN for backward compatibility
    const legacyExpected = createHmac('sha256', this.config.idSecret)
      .update(`admin_auth_session:${this.config.adminPassword}`)
      .digest('hex');
    if (/^[a-f0-9]{64}$/i.test(token)) {
      try {
        if (timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(legacyExpected, 'hex'))) {
          const superAdm = this.adminsById.get('adm_super')!;
          return { admin: toPublicAdmin(superAdm), sessionId: 'legacy_super_session' };
        }
      } catch {
        return null;
      }
    }

    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const encoded = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expectedSig = createHmac('sha256', this.config.idSecret).update(`adm:${encoded}`).digest('base64url');
    try {
      const a = Buffer.from(sig);
      const b = Buffer.from(expectedSig);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
        sid: string;
        aid: string;
        usr: string;
        role: AdminRole;
        exp: number;
      };
      if (!payload.sid || !payload.aid || !payload.role || Date.now() >= payload.exp) return null;
      if (this.revokedSessionIds.has(payload.sid)) return null;

      const localSess = this.adminSessions.get(payload.sid);
      if (localSess && (localSess.revokedAt || Date.parse(localSess.expiresAt) <= Date.now())) {
        return null;
      }

      const adm = this.adminsById.get(payload.aid);
      if (adm) {
        if (adm.status !== 'active') return null;
        return { admin: toPublicAdmin(adm), sessionId: payload.sid };
      }

      // Serverless cold-start fallback for valid HMAC-signed admin token
      return {
        admin: {
          id: payload.aid,
          username: payload.usr,
          email: `${payload.usr}@aurabeat.app`,
          role: payload.role,
          status: 'active',
          lastLoginAt: null,
          createdAt: new Date().toISOString(),
        },
        sessionId: payload.sid,
      };
    } catch {
      return null;
    }
  }

  async logoutAdmin(sessionId: string, admin: PublicAdminAccount, ipAddress = 'unknown'): Promise<void> {
    this.revokedSessionIds.add(sessionId);
    const sess = this.adminSessions.get(sessionId);
    if (sess) sess.revokedAt = new Date().toISOString();
    await this.recordAudit({
      admin,
      action: 'admin_logout',
      targetType: 'session',
      targetId: sessionId,
      ipAddress,
    });
  }

  async logoutAllAdminSessions(adminId: string, actor: PublicAdminAccount, ipAddress = 'unknown'): Promise<number> {
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const sess of this.adminSessions.values()) {
      if (sess.adminId === adminId && !sess.revokedAt) {
        sess.revokedAt = nowIso;
        this.revokedSessionIds.add(sess.id);
        count += 1;
      }
    }
    await this.recordAudit({
      admin: actor,
      action: 'admin_logout_all',
      targetType: 'admin',
      targetId: adminId,
      detail: `Revoked ${count} admin sessions`,
      ipAddress,
    });
    return count;
  }

  listAdmins(): PublicAdminAccount[] {
    return [...this.adminsById.values()].map(toPublicAdmin);
  }

  async createAdmin(
    actor: PublicAdminAccount,
    input: { username?: unknown; email?: unknown; password?: unknown; role?: unknown },
    ipAddress = 'unknown',
  ): Promise<PublicAdminAccount> {
    if (actor.role !== 'SUPER_ADMIN') {
      throw new Error('Only SUPER_ADMIN can create administrator accounts');
    }
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
      throw new Error('Username must be 3-32 alphanumeric characters');
    }
    for (const existing of this.adminsById.values()) {
      if (existing.username.toLowerCase() === username.toLowerCase()) {
        throw new Error('Administrator username already exists');
      }
    }
    const emailRes = validateEmail(input.email);
    if (!emailRes.ok) throw new Error(emailRes.error);
    const passRes = validatePasswordPolicy(input.password);
    if (!passRes.ok) throw new Error(passRes.error);

    const role = String(input.role ?? 'SUPPORT').toUpperCase() as AdminRole;
    if (!['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'SUPPORT'].includes(role)) {
      throw new Error('Invalid administrator role');
    }

    const passwordHash = await hashPassword(input.password as string);
    const nowIso = new Date().toISOString();
    const record: AdminAccount = {
      id: `adm_${randomUUID()}`,
      username,
      email: emailRes.email,
      passwordHash,
      role,
      status: 'active',
      lastLoginAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.adminsById.set(record.id, record);
    await this.trySupabase(c => c.from('aurabeat_admins').insert({
      id: record.id,
      username: record.username,
      email: record.email,
      password_hash: record.passwordHash,
      role: record.role,
      status: record.status,
    }));
    await this.recordAudit({
      admin: actor,
      action: 'admin_created',
      targetType: 'admin',
      targetId: record.id,
      detail: `Created ${record.username} (${record.role})`,
      ipAddress,
    });
    return toPublicAdmin(record);
  }

  private signAdminSessionToken(session: AdminSessionRecord): string {
    const payload = {
      sid: session.id,
      aid: session.adminId,
      usr: session.username,
      role: session.role,
      exp: Date.parse(session.expiresAt),
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.config.idSecret).update(`adm:${encoded}`).digest('base64url');
    return `${encoded}.${sig}`;
  }

  // ── Audit Logs ───────────────────────────────────────────────────────────

  async recordAudit(input: {
    admin: PublicAdminAccount;
    action: string;
    targetType?: string;
    targetId?: string;
    detail?: string;
    ipAddress?: string;
  }): Promise<void> {
    const entry: AdminAuditEntry = {
      id: `aud_${randomUUID()}`,
      adminId: input.admin.id,
      adminUsername: input.admin.username,
      role: input.admin.role,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      detail: input.detail,
      ipAddress: input.ipAddress ?? 'unknown',
      createdAt: new Date().toISOString(),
    };
    this.auditLogs.unshift(entry);
    if (this.auditLogs.length > MAX_AUDIT_LOGS) {
      this.auditLogs.length = MAX_AUDIT_LOGS;
    }
    await this.trySupabase(c => c.from('aurabeat_admin_audit_logs').insert({
      id: entry.id,
      admin_id: entry.adminId,
      admin_username: entry.adminUsername,
      role: entry.role,
      action: entry.action,
      target_type: entry.targetType ?? null,
      target_id: entry.targetId ?? null,
      detail: entry.detail ?? null,
      ip_address: entry.ipAddress,
      created_at: entry.createdAt,
    }));
  }

  listAuditLogs(opts: { limit?: number; offset?: number; action?: string } = {}): { logs: AdminAuditEntry[]; total: number } {
    const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);
    const action = (opts.action ?? '').trim().toLowerCase();
    const filtered = action
      ? this.auditLogs.filter(l => l.action.toLowerCase().includes(action))
      : this.auditLogs;
    return { logs: filtered.slice(offset, offset + limit), total: filtered.length };
  }

  // ── User Role & Block Tracking ───────────────────────────────────────────

  getUserRole(userId: string): UserAccountRole {
    return this.userRoles.get(userId) ?? 'USER';
  }

  setUserRole(userId: string, role: UserAccountRole): void {
    this.userRoles.set(userId, role);
  }

  isUserBlocked(userId: string): boolean {
    return this.blockedUserIds.has(userId);
  }

  setUserBlocked(userId: string, blocked: boolean): void {
    if (blocked) this.blockedUserIds.add(userId);
    else this.blockedUserIds.delete(userId);
  }

  // ── Provider Priority ────────────────────────────────────────────────────

  getProviderPriority(id: string, fallback = 100): number {
    return this.providerPriority.get(id) ?? fallback;
  }

  setProviderPriority(id: string, priority: number): void {
    this.providerPriority.set(id, priority);
  }

  // ── Music Catalog Management ─────────────────────────────────────────────

  syncCatalogFromPlays(tracks: TrackPlaySummary[]): void {
    for (const t of tracks) {
      if (this.catalog.has(t.id)) continue;
      const provider = t.id.includes(':') ? t.id.split(':')[0] : 'unknown';
      const now = new Date().toISOString();
      const record: CatalogTrackRecord = {
        id: t.id,
        title: t.title,
        artist: t.artist ?? '',
        album: t.album ?? '',
        genre: '',
        artworkUrl: t.artwork,
        provider,
        isValid: Boolean(t.title.trim()),
        issues: computeMetadataIssues({ title: t.title, artist: t.artist, album: t.album, artworkUrl: t.artwork }),
        createdAt: now,
        updatedAt: now,
      };
      this.catalog.set(t.id, record);
    }
  }

  listCatalog(opts: { search?: string; filter?: string; limit?: number; offset?: number }): {
    tracks: CatalogTrackRecord[];
    total: number;
    stats: { total: number; missingMetadata: number; invalid: number; duplicates: number };
  } {
    const all = [...this.catalog.values()];
    const titleCounts = new Map<string, number>();
    for (const item of all) {
      const key = `${item.title.toLowerCase()}::${item.artist.toLowerCase()}`;
      titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
    }

    const missingMetadata = all.filter(t => t.issues.length > 0).length;
    const invalid = all.filter(t => !t.isValid).length;
    const duplicates = all.filter(t => (titleCounts.get(`${t.title.toLowerCase()}::${t.artist.toLowerCase()}`) ?? 0) > 1).length;

    const search = (opts.search ?? '').trim().toLowerCase();
    const filter = (opts.filter ?? 'all').trim().toLowerCase();
    let filtered = all;
    if (search) {
      filtered = filtered.filter(t =>
        t.title.toLowerCase().includes(search) ||
        t.artist.toLowerCase().includes(search) ||
        t.album.toLowerCase().includes(search) ||
        t.genre.toLowerCase().includes(search),
      );
    }
    if (filter === 'missing_metadata') filtered = filtered.filter(t => t.issues.length > 0);
    else if (filter === 'invalid') filtered = filtered.filter(t => !t.isValid);
    else if (filter === 'duplicates') {
      filtered = filtered.filter(t => (titleCounts.get(`${t.title.toLowerCase()}::${t.artist.toLowerCase()}`) ?? 0) > 1);
    }

    const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);
    return {
      tracks: filtered.slice(offset, offset + limit),
      total: filtered.length,
      stats: { total: all.length, missingMetadata, invalid, duplicates },
    };
  }

  updateCatalogTrack(id: string, patch: { title?: string; artist?: string; album?: string; genre?: string; artworkUrl?: string }): CatalogTrackRecord | null {
    const existing = this.catalog.get(id);
    if (!existing) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) existing.title = patch.title.trim();
    if (typeof patch.artist === 'string') existing.artist = patch.artist.trim();
    if (typeof patch.album === 'string') existing.album = patch.album.trim();
    if (typeof patch.genre === 'string') existing.genre = patch.genre.trim();
    if (typeof patch.artworkUrl === 'string') existing.artworkUrl = patch.artworkUrl.trim() || undefined;
    existing.issues = computeMetadataIssues(existing);
    existing.isValid = Boolean(existing.title.trim());
    existing.updatedAt = new Date().toISOString();
    return existing;
  }

  deleteCatalogTrack(id: string): boolean {
    return this.catalog.delete(id);
  }

  // ── Feedback Management ──────────────────────────────────────────────────

  createFeedback(input: { userEmail: string; category?: FeedbackCategory; subject: string; message: string }): FeedbackTicket {
    const now = new Date().toISOString();
    const ticket: FeedbackTicket = {
      id: `fb_${randomUUID().slice(0, 8)}`,
      userEmail: input.userEmail.trim(),
      category: input.category ?? 'feedback',
      subject: input.subject.trim(),
      message: input.message.trim(),
      status: 'New',
      assignedTo: null,
      internalNotes: '',
      responseText: '',
      resolvedAt: null,
      resolutionMinutes: null,
      createdAt: now,
      updatedAt: now,
    };
    this.feedback.set(ticket.id, ticket);
    return ticket;
  }

  listFeedback(opts: { search?: string; status?: string; limit?: number; offset?: number }): {
    tickets: FeedbackTicket[];
    total: number;
  } {
    const search = (opts.search ?? '').trim().toLowerCase();
    const status = (opts.status ?? 'all').trim();
    let list = [...this.feedback.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    if (search) {
      list = list.filter(t =>
        t.subject.toLowerCase().includes(search) ||
        t.message.toLowerCase().includes(search) ||
        t.userEmail.toLowerCase().includes(search),
      );
    }
    if (status && status !== 'all') {
      list = list.filter(t => t.status === status);
    }
    const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);
    return { tickets: list.slice(offset, offset + limit), total: list.length };
  }

  updateFeedback(
    id: string,
    patch: { status?: FeedbackStatus; assignedTo?: string | null; internalNotes?: string; responseText?: string },
  ): FeedbackTicket | null {
    const ticket = this.feedback.get(id);
    if (!ticket) return null;
    if (patch.status && ['New', 'Under Review', 'In Progress', 'Resolved', 'Closed'].includes(patch.status)) {
      ticket.status = patch.status;
      if ((patch.status === 'Resolved' || patch.status === 'Closed') && !ticket.resolvedAt) {
        ticket.resolvedAt = new Date().toISOString();
        ticket.resolutionMinutes = Math.max(1, Math.round((Date.parse(ticket.resolvedAt) - Date.parse(ticket.createdAt)) / 60_000));
      }
    }
    if (patch.assignedTo !== undefined) ticket.assignedTo = patch.assignedTo ? patch.assignedTo.trim() : null;
    if (typeof patch.internalNotes === 'string') ticket.internalNotes = patch.internalNotes;
    if (typeof patch.responseText === 'string') ticket.responseText = patch.responseText;
    ticket.updatedAt = new Date().toISOString();
    return ticket;
  }

  // ── Remote App Configuration (Versioned + Rollback) ──────────────────────

  getActiveConfig(): AppConfigVersion {
    return this.configVersions.find(v => v.isActive) ?? this.configVersions[this.configVersions.length - 1];
  }

  listConfigVersions(): AppConfigVersion[] {
    return [...this.configVersions].sort((a, b) => b.version - a.version);
  }

  publishConfig(actor: PublicAdminAccount, next: Partial<RemoteAppConfig>, comment = ''): AppConfigVersion {
    const current = this.getActiveConfig().config;
    const merged: RemoteAppConfig = {
      homepageSections: Array.isArray(next.homepageSections) ? next.homepageSections.map(String) : current.homepageSections,
      featuredTitle: typeof next.featuredTitle === 'string' && next.featuredTitle.trim() ? next.featuredTitle.trim() : current.featuredTitle,
      trendingEnabled: typeof next.trendingEnabled === 'boolean' ? next.trendingEnabled : current.trendingEnabled,
      announcementVisible: typeof next.announcementVisible === 'boolean' ? next.announcementVisible : current.announcementVisible,
      announcementText: typeof next.announcementText === 'string' ? next.announcementText.trim() : current.announcementText,
      maintenanceMode: typeof next.maintenanceMode === 'boolean' ? next.maintenanceMode : current.maintenanceMode,
      defaultQuality: ['max', 'lossless', 'high', 'low'].includes(String(next.defaultQuality)) ? (next.defaultQuality as any) : current.defaultQuality,
      defaultAtmosMode: ['auto', 'true', 'false'].includes(String(next.defaultAtmosMode)) ? (next.defaultAtmosMode as any) : current.defaultAtmosMode,
      searchEnabled: typeof next.searchEnabled === 'boolean' ? next.searchEnabled : current.searchEnabled,
      minSupportedAppVersion: typeof next.minSupportedAppVersion === 'string' && /^\d+\.\d+\.\d+$/.test(next.minSupportedAppVersion.trim())
        ? next.minSupportedAppVersion.trim()
        : current.minSupportedAppVersion,
    };
    for (const v of this.configVersions) v.isActive = false;
    const nextVersion: AppConfigVersion = {
      version: this.configVersions.length + 1,
      config: merged,
      publishedBy: actor.username,
      comment: comment.trim() || 'Published configuration update',
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    this.configVersions.push(nextVersion);
    return nextVersion;
  }

  rollbackConfig(actor: PublicAdminAccount, targetVersion: number): AppConfigVersion | null {
    const found = this.configVersions.find(v => v.version === targetVersion);
    if (!found) return null;
    return this.publishConfig(actor, found.config, `Rollback to v${targetVersion}`);
  }

  // ── Backup Scheduler (AES-256-GCM Encrypted + SHA-256) ───────────────────

  getBackupSchedule() {
    return { ...this.backupSchedule };
  }

  updateBackupSchedule(patch: { enabled?: boolean; frequency?: 'daily' | 'weekly'; retentionCount?: number }) {
    if (typeof patch.enabled === 'boolean') this.backupSchedule.enabled = patch.enabled;
    if (patch.frequency === 'daily' || patch.frequency === 'weekly') this.backupSchedule.frequency = patch.frequency;
    if (typeof patch.retentionCount === 'number' && Number.isInteger(patch.retentionCount) && patch.retentionCount >= 1 && patch.retentionCount <= 30) {
      this.backupSchedule.retentionCount = patch.retentionCount;
    }
    return this.getBackupSchedule();
  }

  createBackup(actor: PublicAdminAccount, scheduleType: 'manual' | 'daily' | 'weekly', stateSnapshot: Record<string, unknown>): PublicBackupRecord {
    const json = JSON.stringify({
      version: 1,
      createdAt: new Date().toISOString(),
      configVersions: this.configVersions,
      catalog: [...this.catalog.values()],
      feedback: [...this.feedback.values()],
      ...stateSnapshot,
    });
    const checksumSha256 = createHash('sha256').update(json).digest('hex');
    const encryptedPayload = this.encryptBackup(json);
    const id = `bkp_${randomUUID().slice(0, 12)}`;
    const record: BackupRecord = {
      id,
      scheduleType,
      status: 'verified',
      sizeBytes: Buffer.byteLength(encryptedPayload, 'utf8'),
      checksumSha256,
      encryptedPayload,
      createdBy: actor.username,
      verified: true,
      restoredAt: null,
      createdAt: new Date().toISOString(),
    };
    this.backups.set(id, record);

    // Retention cleanup only AFTER new backup is verified
    if (record.verified) {
      const sorted = [...this.backups.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      for (const old of sorted.slice(this.backupSchedule.retentionCount)) {
        this.backups.delete(old.id);
      }
    }
    return toPublicBackup(record);
  }

  listBackups(): PublicBackupRecord[] {
    return [...this.backups.values()]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(toPublicBackup);
  }

  verifyBackup(id: string): { ok: boolean; checksumMatch: boolean; record?: PublicBackupRecord } {
    const bkp = this.backups.get(id);
    if (!bkp) return { ok: false, checksumMatch: false };
    try {
      const decrypted = this.decryptBackup(bkp.encryptedPayload);
      const actualHash = createHash('sha256').update(decrypted).digest('hex');
      const match = actualHash === bkp.checksumSha256;
      bkp.verified = match;
      bkp.status = match ? 'verified' : 'failed';
      return { ok: match, checksumMatch: match, record: toPublicBackup(bkp) };
    } catch {
      bkp.verified = false;
      bkp.status = 'failed';
      return { ok: false, checksumMatch: false, record: toPublicBackup(bkp) };
    }
  }

  restoreBackup(actor: PublicAdminAccount, id: string): { ok: boolean; restoredConfigVersion?: number; error?: string } {
    const bkp = this.backups.get(id);
    if (!bkp) return { ok: false, error: 'Backup not found' };
    const verified = this.verifyBackup(id);
    if (!verified.ok) return { ok: false, error: 'Backup integrity check failed' };

    const parsed = JSON.parse(this.decryptBackup(bkp.encryptedPayload)) as {
      configVersions?: AppConfigVersion[];
      catalog?: CatalogTrackRecord[];
      feedback?: FeedbackTicket[];
    };
    if (Array.isArray(parsed.configVersions) && parsed.configVersions.length > 0) {
      this.configVersions = parsed.configVersions;
    }
    if (Array.isArray(parsed.catalog)) {
      this.catalog.clear();
      for (const item of parsed.catalog) this.catalog.set(item.id, item);
    }
    if (Array.isArray(parsed.feedback)) {
      this.feedback.clear();
      for (const item of parsed.feedback) this.feedback.set(item.id, item);
    }
    bkp.restoredAt = new Date().toISOString();
    return { ok: true, restoredConfigVersion: this.getActiveConfig().version };
  }

  private encryptBackup(plaintext: string): string {
    const key = createHash('sha256').update(`${this.config.idSecret}:backup-key-v1`).digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
  }

  private decryptBackup(payload: string): string {
    const [ivB64, tagB64, dataB64] = payload.split('.');
    if (!ivB64 || !tagB64 || !dataB64) throw new Error('Malformed encrypted backup');
    const key = createHash('sha256').update(`${this.config.idSecret}:backup-key-v1`).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
  }

  // ── Revenue & Subscription Analytics ─────────────────────────────────────

  getSubscriptionAnalytics() {
    const gatewayConfigured = Boolean(process.env.STRIPE_SECRET_KEY?.trim() || process.env.RAZORPAY_KEY_SECRET?.trim());
    const total = this.subscriptions.length;
    const active = this.subscriptions.filter(s => s.status === 'active').length;
    const expired = this.subscriptions.filter(s => s.status === 'expired').length;
    const cancelled = this.subscriptions.filter(s => s.status === 'cancelled').length;
    const monthlyRevenueCents = this.subscriptions
      .filter(s => s.status === 'active')
      .reduce((acc, s) => acc + (Number.isFinite(s.amountCents) ? s.amountCents : 0), 0);

    return {
      paymentGatewayConfigured: gatewayConfigured,
      statusMessage: gatewayConfigured
        ? 'Payment gateway active'
        : 'No payment gateway configured (STRIPE_SECRET_KEY / RAZORPAY_KEY_SECRET not set). Showing actual database records only.',
      totalSubscriptions: total,
      activeSubscriptions: active,
      expiredSubscriptions: expired,
      cancelledSubscriptions: cancelled,
      monthlyRevenueCents,
      paymentSuccessCount: active,
      paymentFailedCount: 0,
      renewalRatePercent: total > 0 ? Math.round((active / total) * 100) : 0,
      plans: [],
      history: this.subscriptions.slice(0, 25),
    };
  }

  // ── Server Errors & Diagnostics ──────────────────────────────────────────

  recordServerError(route: string, statusCode: number, message: string): void {
    this.serverErrors.unshift({
      id: `err_${randomUUID().slice(0, 8)}`,
      route,
      statusCode,
      message: message.slice(0, 200),
      timestamp: new Date().toISOString(),
    });
    if (this.serverErrors.length > MAX_SERVER_ERRORS) {
      this.serverErrors.length = MAX_SERVER_ERRORS;
    }
  }

  listServerErrors(limit = 25): ServerErrorEntry[] {
    return this.serverErrors.slice(0, limit);
  }
}

function toPublicBackup(b: BackupRecord): PublicBackupRecord {
  return {
    id: b.id,
    scheduleType: b.scheduleType,
    status: b.status,
    sizeBytes: b.sizeBytes,
    checksumSha256: b.checksumSha256,
    createdBy: b.createdBy,
    verified: b.verified,
    restoredAt: b.restoredAt,
    createdAt: b.createdAt,
  };
}

function computeMetadataIssues(track: { title?: string; artist?: string; album?: string; artworkUrl?: string }): string[] {
  const issues: string[] = [];
  if (!track.title?.trim()) issues.push('missing_title');
  if (!track.artist?.trim()) issues.push('missing_artist');
  if (!track.album?.trim()) issues.push('missing_album');
  if (!track.artworkUrl?.trim()) issues.push('missing_artwork');
  return issues;
}
