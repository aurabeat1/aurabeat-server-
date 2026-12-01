import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl } from '../universal-adapter.js';

/**
 * Hearthis.at Independent Electronic & DJ Audio Platform (https://api-v2.hearthis.at).
 */
export class HearthisProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'hearthis',
      name: 'Hearthis.at',
      category: 'public-cc',
      repository: 'https://hearthis.at/api-v2/',
      license: 'Public REST API',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'aac'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL('https://api-v2.hearthis.at/search/');
    url.searchParams.set('t', query);
    url.searchParams.set('count', '20');
    const data = await this.getJson<unknown>(url.toString());
    const items = Array.isArray(data) ? data.filter(isRecord) : [];
    return items.flatMap((t): QobuzTrack[] => {
      const id = t.id !== undefined ? String(t.id) : undefined;
      const title = typeof t.title === 'string' ? t.title.trim() : '';
      const streamUrl = typeof t.stream_url === 'string' ? t.stream_url : undefined;
      if (!id || !title || !streamUrl || !isSafeHttpsUrl(streamUrl)) return [];
      const user = isRecord(t.user) ? t.user : undefined;
      return [{
        upstreamId: `${id}.${Buffer.from(streamUrl, 'utf8').toString('base64url')}`,
        title,
        artist: typeof user?.username === 'string' ? user.username : undefined,
        duration: typeof t.duration === 'string' ? Number(t.duration) || undefined : typeof t.duration === 'number' ? t.duration : undefined,
        artworkURL: typeof t.artwork_url === 'string' && isSafeHttpsUrl(t.artwork_url) ? t.artwork_url : undefined,
        format: 'mp3',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    const dot = id.indexOf('.');
    if (dot <= 0) return null;
    const url = Buffer.from(id.slice(dot + 1), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return { url, format: 'mp3', quality, codec: 'mp3', manifest: 'none', encrypted: false };
  }
}
