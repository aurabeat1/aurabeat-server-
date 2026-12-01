import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Jamendo Creative Commons Music API v3 (https://api.jamendo.com/v3.0).
 * Supports FLAC and MP3 streams with a free non-commercial client_id.
 */
export class JamendoProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.jamendoClientId);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'jamendo',
      name: 'Jamendo Creative Commons',
      category: 'public-cc',
      repository: 'https://developer.jamendo.com/v3.0',
      license: 'Creative Commons (Non-Commercial Free API)',
      authRequired: true,
      authType: 'api-key',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsPlaylists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'mp3', 'ogg'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Requires JAMENDO_CLIENT_ID. Supports lossless FLAC via audioformat=flac.',
    };
  }

  protected async doSearch(query: string, quality: Quality): Promise<QobuzTrack[]> {
    const clientId = this.config.jamendoClientId;
    if (!clientId) throw new UpstreamError(503, 'JAMENDO_CLIENT_ID is not configured');
    const url = new URL('https://api.jamendo.com/v3.0/tracks/');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('format', 'json');
    url.searchParams.set('limit', '20');
    url.searchParams.set('search', query);
    url.searchParams.set('audioformat', quality === 'LOSSLESS' ? 'flac' : 'mp32');

    const data = await this.getJson<JsonRecord>(url.toString());
    const results = Array.isArray(data.results) ? data.results.filter(isRecord) : [];
    return results.flatMap((t): QobuzTrack[] => {
      const id = t.id !== undefined ? String(t.id) : undefined;
      const title = typeof t.name === 'string' ? t.name.trim() : '';
      const audio = typeof t.audio === 'string' ? t.audio : undefined;
      if (!id || !title || !audio || !isSafeHttpsUrl(audio)) return [];
      return [{
        upstreamId: `${id}.${Buffer.from(audio, 'utf8').toString('base64url')}`,
        title,
        artist: typeof t.artist_name === 'string' ? t.artist_name : undefined,
        album: typeof t.album_name === 'string' ? t.album_name : undefined,
        duration: typeof t.duration === 'number' ? t.duration : undefined,
        artworkURL: typeof t.album_image === 'string' && isSafeHttpsUrl(t.album_image) ? t.album_image : undefined,
        format: quality === 'LOSSLESS' ? 'flac' : 'mp3',
        audioQuality: quality === 'LOSSLESS' ? 'LOSSLESS' : 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    const dot = id.indexOf('.');
    if (dot <= 0) return null;
    const url = Buffer.from(id.slice(dot + 1), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return { url, format: quality === 'LOSSLESS' ? 'flac' : 'mp3', quality, manifest: 'none', encrypted: false };
  }
}
