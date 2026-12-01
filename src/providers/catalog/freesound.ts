import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Freesound API v2 (https://freesound.org/apiv2).
 * Collaborative Creative Commons audio, samples, and field recordings.
 */
export class FreesoundProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.freesoundApiKey);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'freesound',
      name: 'Freesound CC Audio',
      category: 'public-cc',
      repository: 'https://github.com/MTG/freesound',
      license: 'AGPL-3.0 / Creative Commons',
      authRequired: true,
      authType: 'api-key',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'ogg', 'wav', 'flac'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Requires FREESOUND_API_KEY. Streams high-quality HQ MP3/OGG previews.',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const key = this.config.freesoundApiKey;
    if (!key) throw new UpstreamError(503, 'FREESOUND_API_KEY is not configured');
    const url = new URL('https://freesound.org/apiv2/search/text/');
    url.searchParams.set('query', query);
    url.searchParams.set('fields', 'id,name,username,duration,previews');
    url.searchParams.set('page_size', '20');
    url.searchParams.set('token', key);

    const data = await this.getJson<JsonRecord>(url.toString());
    const results = Array.isArray(data.results) ? data.results.filter(isRecord) : [];
    return results.flatMap((s): QobuzTrack[] => {
      const id = s.id !== undefined ? String(s.id) : undefined;
      const title = typeof s.name === 'string' ? s.name.trim() : '';
      const previews = isRecord(s.previews) ? s.previews : undefined;
      const hq = typeof previews?.['preview-hq-mp3'] === 'string' ? previews['preview-hq-mp3'] : undefined;
      if (!id || !title || !hq || !isSafeHttpsUrl(hq)) return [];
      return [{
        upstreamId: `${id}.${Buffer.from(hq, 'utf8').toString('base64url')}`,
        title,
        artist: typeof s.username === 'string' ? s.username : undefined,
        duration: typeof s.duration === 'number' ? Math.round(s.duration) : undefined,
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
