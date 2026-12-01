import { createHash, randomBytes } from 'node:crypto';
import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * OpenSubsonic / Navidrome / Gonic / Ampache provider (MIT/GPL OpenSubsonic standard).
 * Uses /rest/search3.view & /rest/stream.view?format=raw for lossless/Hi-Res passthrough.
 */
export class OpenSubsonicProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.subsonicBaseUrl && this.config.subsonicUsername && this.config.subsonicPassword);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'opensubsonic',
      name: 'OpenSubsonic / Navidrome',
      category: 'self-hosted',
      repository: 'https://github.com/opensubsonic/open-subsonic-api',
      license: 'MIT / GPL-3.0',
      authRequired: true,
      authType: 'user-token',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsPlaylists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'alac', 'wav', 'opus', 'aac', 'mp3'],
      audioClassification: 'verified_hires',
      atmosVerified: false,
      eac3Support: 'unverified',
      enabledByDefault: false,
      notes: 'Standardized OpenSubsonic REST API compatible with Navidrome, Gonic, LMS, and Ampache.',
    };
  }

  protected async doSearch(query: string, _quality: Quality, _atmos: string): Promise<QobuzTrack[]> {
    const url = this.buildSubsonicUrl('/rest/search3.view', { query, songCount: '25', albumCount: '0', artistCount: '0' });
    const data = await this.getJson<JsonRecord>(url, undefined, this.config.allowPrivateProviders);
    const root = isRecord(data['subsonic-response']) ? data['subsonic-response'] : undefined;
    const result = isRecord(root?.searchResult3) ? root.searchResult3 : undefined;
    const songs = Array.isArray(result?.song) ? result.song.filter(isRecord) : [];
    return songs.map(song => mapSubsonicSong(song)).filter((t): t is QobuzTrack => t !== null);
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    const url = this.buildSubsonicUrl('/rest/stream.view', {
      id,
      ...(quality === 'LOSSLESS' ? { format: 'raw' } : { maxBitRate: quality === 'HIGH' ? '320' : '128' }),
    });
    return {
      url,
      format: quality === 'LOSSLESS' ? 'flac' : 'mp3',
      quality,
      manifest: 'none',
      encrypted: false,
    };
  }

  private buildSubsonicUrl(endpoint: string, extra: Record<string, string>): string {
    if (!this.config.subsonicBaseUrl) throw new UpstreamError(503, 'SUBSONIC_BASE_URL is not configured');
    const base = this.config.subsonicBaseUrl.replace(/\/+$/, '');
    const url = new URL(`${base}${endpoint}`);
    const salt = randomBytes(6).toString('hex');
    const token = createHash('md5').update(`${this.config.subsonicPassword ?? ''}${salt}`).digest('hex');
    url.searchParams.set('u', this.config.subsonicUsername ?? '');
    url.searchParams.set('t', token);
    url.searchParams.set('s', salt);
    url.searchParams.set('v', '1.16.1');
    url.searchParams.set('c', 'AuraBeat');
    url.searchParams.set('f', 'json');
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
    return url.toString();
  }
}

function mapSubsonicSong(song: JsonRecord): QobuzTrack | null {
  const id = song.id !== undefined ? String(song.id) : undefined;
  const title = typeof song.title === 'string' ? song.title.trim() : '';
  if (!id || !title) return null;
  const suffix = typeof song.suffix === 'string' ? song.suffix.toLowerCase() : 'flac';
  const bitDepth = typeof song.bitDepth === 'number' ? song.bitDepth : undefined;
  return {
    upstreamId: id,
    title,
    artist: typeof song.artist === 'string' ? song.artist : undefined,
    album: typeof song.album === 'string' ? song.album : undefined,
    duration: typeof song.duration === 'number' ? song.duration : undefined,
    format: suffix,
    audioQuality: bitDepth && bitDepth >= 24 ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
  };
}
