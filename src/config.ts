export interface Config {
  host: string;
  port: number;
  requestTimeoutMs: number;
  upstreamRetries: number;
  cacheTtlMs: number;
  idSecret: string;
  provider: 'stub' | 'http' | 'qobuzdl' | 'multi';
  apiBaseUrl?: string;
  searchPath?: string;
  streamPath?: string;
  apiToken?: string;
  lastBabeBaseUrl?: string;
  monochromeBaseUrl?: string;
  deezerBaseUrl?: string;
  eljohnzcBaseUrl?: string;
  instableBaseUrl?: string;
  qobuzDirectBaseUrl: string;
  qobuzAppId: string;
  qobuzAppSecret?: string;
  qobuzUserAuthToken?: string;
  qobuzUserId?: string;
  qobuzEmail?: string;
  qobuzPassword?: string;
  qobuzPasswordMd5?: string;
  tidalApiBaseUrl: string;
  tidalAuthBaseUrl: string;
  tidalAccessToken?: string;
  tidalRefreshToken?: string;
  tidalCountryCode: string;
  tidalClientId: string;
  tidalClientSecret?: string;
  adminUsername: string;
  adminPassword: string;
  supabaseUrl: string;
  supabaseKey: string;
  googleClientId?: string;
  googleClientSecret?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  discordClientId?: string;
  discordClientSecret?: string;
  appBaseUrl?: string;
  resendApiKey?: string;
  authEmailFrom?: string;
  requireAuthForPublicAddon: boolean;
  atmosDetectionEnabled: boolean;
  atmosPassthroughEnabled: boolean;
  audioAutoInspect: boolean;
  openJocEnabled: boolean;
  openJocBinaryPath?: string;
  audioInspectionTimeoutMs: number;
  audioMaxMetadataSize: number;
  openJocTimeoutMs: number;
  openJocMaxConcurrency: number;
  allowPrivateProviders: boolean;
  enablePublicCatalogRacing: boolean;
  providerFlags: Record<string, boolean | undefined>;
  audiusBaseUrl?: string;
  invidiousBaseUrl?: string;
  pipedBaseUrl?: string;
  funkwhaleBaseUrl?: string;
  peertubeBaseUrl?: string;
  jamendoClientId?: string;
  freesoundApiKey?: string;
  podcastIndexApiKey?: string;
  podcastIndexApiSecret?: string;
  europeanaApiKey?: string;
  soundcloudClientId?: string;
  jellyfinBaseUrl?: string;
  jellyfinApiKey?: string;
  embyBaseUrl?: string;
  embyApiKey?: string;
  plexBaseUrl?: string;
  plexToken?: string;
  ampacheBaseUrl?: string;
  ampacheApiToken?: string;
  subsonicBaseUrl?: string;
  subsonicUsername?: string;
  subsonicPassword?: string;
}

const positiveInt = (name: string, fallback: number): number => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
};

const envTrimmed = (name: string): string | undefined => {
  const val = process.env[name]?.trim();
  return val ? val : undefined;
};

const envBool = (name: string, fallback: boolean): boolean => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const norm = raw.trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'false' || norm === '0' || norm === 'no') return false;
  return fallback;
};

export function loadConfig(): Config {
  const provider = (process.env.QOBUZ_PROVIDER ?? 'multi').toLowerCase();
  if (provider !== 'stub' && provider !== 'http' && provider !== 'qobuzdl' && provider !== 'multi') throw new Error('QOBUZ_PROVIDER must be stub, http, qobuzdl, or multi');
  const apiBaseUrl = process.env.QOBUZ_API_BASE_URL ?? process.env.QOBUZ_UPSTREAM_BASE_URL ?? 'https://qobuz-dll.foreyou.workers.dev';
  if (provider === 'http' && (!apiBaseUrl || !/^https:\/\//i.test(apiBaseUrl))) {
    throw new Error('QOBUZ_API_BASE_URL must be an HTTPS URL when QOBUZ_PROVIDER=http');
  }
  return {
    host: process.env.HOST ?? '0.0.0.0',
    port: positiveInt('PORT', Number(process.env.SERVER_PORT) || 3000),
    requestTimeoutMs: positiveInt('REQUEST_TIMEOUT_MS', 6000),
    upstreamRetries: positiveInt('UPSTREAM_RETRIES', 1),
    cacheTtlMs: positiveInt('CACHE_TTL_SECONDS', 300) * 1000,
    idSecret: process.env.QOBUZ_ID_SECRET ?? 'qobuz-bitchord-id-secret-v1',
    provider,
    apiBaseUrl,
    searchPath: process.env.QOBUZ_SEARCH_PATH,
    streamPath: process.env.QOBUZ_STREAM_PATH,
    apiToken: process.env.QOBUZ_API_TOKEN,
    lastBabeBaseUrl: process.env.LASTBABE_BASE_URL ?? 'https://lastbabe.velixir.run',
    monochromeBaseUrl: process.env.MONOCHROME_BASE_URL ?? 'https://tracks.monochrome.st',
    deezerBaseUrl: process.env.DEEZER_BASE_URL ?? 'https://dzr.tabs-vs-spaces.wtf',
    eljohnzcBaseUrl: process.env.ELJOHNZC_BASE_URL ?? 'https://eljohnzc-addon.de.deplexo.com/59efe06a96',
    instableBaseUrl: process.env.INSTABLE_BASE_URL ?? 'https://arcod.xyz',
    qobuzDirectBaseUrl: envTrimmed('QOBUZ_API_DIRECT_BASE_URL') ?? 'https://www.qobuz.com/api.json/0.2',
    qobuzAppId: envTrimmed('QOBUZ_APP_ID') ?? '312369995',
    qobuzAppSecret: envTrimmed('QOBUZ_APP_SECRET'),
    qobuzUserAuthToken: envTrimmed('QOBUZ_USER_AUTH_TOKEN'),
    qobuzUserId: envTrimmed('QOBUZ_USER_ID'),
    qobuzEmail: envTrimmed('QOBUZ_EMAIL'),
    qobuzPassword: envTrimmed('QOBUZ_PASSWORD'),
    qobuzPasswordMd5: envTrimmed('QOBUZ_PASSWORD_MD5'),
    tidalApiBaseUrl: envTrimmed('TIDAL_API_BASE_URL') ?? 'https://api.tidal.com/v1',
    tidalAuthBaseUrl: envTrimmed('TIDAL_AUTH_BASE_URL') ?? 'https://auth.tidal.com/v1/oauth2',
    tidalAccessToken: envTrimmed('TIDAL_ACCESS_TOKEN'),
    tidalRefreshToken: envTrimmed('TIDAL_REFRESH_TOKEN'),
    tidalCountryCode: (envTrimmed('TIDAL_COUNTRY_CODE') ?? 'US').toUpperCase(),
    tidalClientId: envTrimmed('TIDAL_CLIENT_ID') ?? '4N3n6Q1x95LL5K7p',
    tidalClientSecret:
      envTrimmed('TIDAL_CLIENT_SECRET') ??
      envTrimmed('TIDAL_ATMOS_CLIENT_SECRET') ??
      envTrimmed('TIDAL_FIRE_TV_CLIENT_SECRET') ??
      envTrimmed('TIDAL_LEGACY_CLIENT_SECRET'),
    adminUsername: envTrimmed('ADMIN_USERNAME') ?? 'superadmin',
    adminPassword: process.env.ADMIN_PASSWORD ?? 'ReZen#QuantumFLAC-2026!Vault',
    supabaseUrl: process.env.SUPABASE_URL ?? 'https://dtqqvjcpsyolfvudtonv.supabase.co',
    supabaseKey: process.env.SUPABASE_KEY ?? 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR0cXF2amNwc3lvbGZ2dWR0b252Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI5NjE1MjMsImV4cCI6MjA4ODUzNzUyM30.MHb8G9ESsEyifBGbQv4jH5mpOS5bkm3c6nkzvmXvk9s',
    googleClientId: envTrimmed('GOOGLE_CLIENT_ID'),
    googleClientSecret: envTrimmed('GOOGLE_CLIENT_SECRET'),
    githubClientId: envTrimmed('GITHUB_CLIENT_ID'),
    githubClientSecret: envTrimmed('GITHUB_CLIENT_SECRET'),
    discordClientId: envTrimmed('DISCORD_CLIENT_ID'),
    discordClientSecret: envTrimmed('DISCORD_CLIENT_SECRET'),
    appBaseUrl: envTrimmed('APP_BASE_URL'),
    resendApiKey: envTrimmed('RESEND_API_KEY'),
    authEmailFrom: envTrimmed('AUTH_EMAIL_FROM'),
    requireAuthForPublicAddon: envBool('REQUIRE_AUTH_FOR_PUBLIC_ADDON', false),
    atmosDetectionEnabled: envBool('ATMOS_DETECTION_ENABLED', true),
    atmosPassthroughEnabled: envBool('ATMOS_PASSTHROUGH_ENABLED', true),
    audioAutoInspect: envBool('AUDIO_AUTO_INSPECT', false),
    openJocEnabled: envBool('OPENJOC_ENABLED', false),
    openJocBinaryPath: process.env.OPENJOC_BINARY_PATH,
    audioInspectionTimeoutMs: positiveInt('AUDIO_INSPECTION_TIMEOUT_MS', 4000),
    audioMaxMetadataSize: positiveInt('AUDIO_MAX_METADATA_SIZE', 65536),
    openJocTimeoutMs: positiveInt('OPENJOC_TIMEOUT_MS', 15000),
    openJocMaxConcurrency: positiveInt('OPENJOC_MAX_CONCURRENCY', 2),
    allowPrivateProviders: envBool('ALLOW_PRIVATE_PROVIDERS', false),
    enablePublicCatalogRacing: envBool('ENABLE_PUBLIC_CATALOG_RACING', false),
    providerFlags: loadProviderFlags(),
    audiusBaseUrl: envTrimmed('AUDIUS_BASE_URL'),
    invidiousBaseUrl: envTrimmed('INVIDIOUS_BASE_URL'),
    pipedBaseUrl: envTrimmed('PIPED_BASE_URL'),
    funkwhaleBaseUrl: envTrimmed('FUNKWHALE_BASE_URL'),
    peertubeBaseUrl: envTrimmed('PEERTUBE_BASE_URL'),
    jamendoClientId: envTrimmed('JAMENDO_CLIENT_ID'),
    freesoundApiKey: envTrimmed('FREESOUND_API_KEY'),
    podcastIndexApiKey: envTrimmed('PODCAST_INDEX_API_KEY'),
    podcastIndexApiSecret: envTrimmed('PODCAST_INDEX_API_SECRET'),
    europeanaApiKey: envTrimmed('EUROPEANA_API_KEY'),
    soundcloudClientId: envTrimmed('SOUNDCLOUD_CLIENT_ID'),
    jellyfinBaseUrl: envTrimmed('JELLYFIN_BASE_URL'),
    jellyfinApiKey: envTrimmed('JELLYFIN_API_KEY'),
    embyBaseUrl: envTrimmed('EMBY_BASE_URL'),
    embyApiKey: envTrimmed('EMBY_API_KEY'),
    plexBaseUrl: envTrimmed('PLEX_BASE_URL'),
    plexToken: envTrimmed('PLEX_TOKEN'),
    subsonicBaseUrl: envTrimmed('SUBSONIC_BASE_URL'),
    subsonicUsername: envTrimmed('SUBSONIC_USERNAME'),
    subsonicPassword: envTrimmed('SUBSONIC_PASSWORD'),
    ampacheBaseUrl: envTrimmed('AMPACHE_BASE_URL'),
    ampacheApiToken: envTrimmed('AMPACHE_API_TOKEN'),
  };
}

function loadProviderFlags(): Record<string, boolean | undefined> {
  const flags: Record<string, boolean | undefined> = {};
  for (const [key, val] of Object.entries(process.env)) {
    const match = /^PROVIDER_([A-Z0-9_]+)_ENABLED$/.exec(key);
    if (!match || val === undefined || val === '') continue;
    const id = match[1].toLowerCase().replace(/_/g, '-');
    const norm = val.trim().toLowerCase();
    if (norm === 'true' || norm === '1' || norm === 'yes') flags[id] = true;
    else if (norm === 'false' || norm === '0' || norm === 'no') flags[id] = false;
  }
  return flags;
}
