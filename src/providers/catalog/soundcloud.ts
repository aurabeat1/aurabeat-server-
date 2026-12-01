import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * SoundCloud Official Public API (requires registered SOUNDCLOUD_CLIENT_ID).
 */
export class SoundCloudProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.soundcloudClientId);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'soundcloud',
      name: 'SoundCloud Official API',
      category: 'public-cc',
      repository: 'https://developers.soundcloud.com/docs/api/explorer/open-api',
      license: 'Official Developer API',
      authRequired: true,
      authType: 'oauth',
      supportsSearch: true,
      supportsPlaylists: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'opus', 'aac'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Requires SOUNDCLOUD_CLIENT_ID (official developer registration).',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const clientId = this.config.soundcloudClientId;
    if (!clientId) throw new UpstreamError(503, 'SOUNDCLOUD_CLIENT_ID is not configured');
    const url = new URL('https://api.soundcloud.com/tracks');
    url.searchParams.set('q', query);
    url.searchParams.set('limit', '20');
    url.searchParams.set('client_id', clientId);

    const data = await this.getJson<unknown>(url.toString());
    const items = Array.isArray(data) ? data.filter(isRecord) : [];
    return items.flatMap((t): QobuzTrack[] => {
      const id = t.id !== undefined ? String(t.id) : undefined;
      const title = typeof t.title === 'string' ? t.title.trim() : '';
      if (!id || !title || !/^\d+$/.test(id)) return [];
      const user = isRecord(t.user) ? t.user : undefined;
      return [{
        upstreamId: id,
        title,
        artist: typeof user?.username === 'string' ? user.username : undefined,
        duration: typeof t.duration === 'number' ? Math.round(t.duration / 1000) : undefined,
        artworkURL: typeof t.artwork_url === 'string' && isSafeHttpsUrl(t.artwork_url) ? t.artwork_url : undefined,
        format: 'mp3',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    const clientId = this.config.soundcloudClientId;
    if (!/^\d+$/.test(id) || !clientId) return null;
    const data = await this.getJson<JsonRecord>(`https://api.soundcloud.com/tracks/${encodeURIComponent(id)}/streams?client_id=${encodeURIComponent(clientId)}`);
    const url = typeof data.http_mp3_128_url === 'string' ? data.http_mp3_128_url : typeof data.hls_mp3_128_url === 'string' ? data.hls_mp3_128_url : undefined;
    if (!url || !isSafeHttpsUrl(url)) return null;
    return {
      url,
      format: 'mp3',
      quality,
      manifest: url.includes('.m3u8') ? 'hls' : 'none',
      encrypted: false,
    };
  }
}
