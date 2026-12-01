import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Europeana Cultural Heritage Audio API (https://api.europeana.eu/record/v2/search.json).
 */
export class EuropeanaProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.europeanaApiKey);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'europeana',
      name: 'Europeana Audio Archive',
      category: 'public-archive',
      repository: 'https://pro.europeana.eu/page/apis',
      license: 'Open Cultural Heritage / CC',
      authRequired: true,
      authType: 'api-key',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'ogg', 'wav'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Requires EUROPEANA_API_KEY.',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const key = this.config.europeanaApiKey;
    if (!key) throw new UpstreamError(503, 'EUROPEANA_API_KEY is not configured');
    const url = new URL('https://api.europeana.eu/record/v2/search.json');
    url.searchParams.set('wskey', key);
    url.searchParams.set('query', query);
    url.searchParams.set('qf', 'TYPE:SOUND');
    url.searchParams.set('rows', '20');

    const data = await this.getJson<JsonRecord>(url.toString());
    const items = Array.isArray(data.items) ? data.items.filter(isRecord) : [];
    return items.flatMap((item): QobuzTrack[] => {
      const titles = Array.isArray(item.title) ? item.title : [];
      const title = typeof titles[0] === 'string' ? titles[0].trim() : '';
      const media = Array.isArray(item.edmIsShownBy) ? item.edmIsShownBy : [];
      const streamUrl = typeof media[0] === 'string' ? media[0] : undefined;
      if (!title || !streamUrl || !isSafeHttpsUrl(streamUrl)) return [];
      return [{
        upstreamId: Buffer.from(streamUrl, 'utf8').toString('base64url'),
        title,
        artist: Array.isArray(item.dcCreator) ? String(item.dcCreator[0] ?? '') : 'Europeana',
        format: 'mp3',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const url = Buffer.from(cleanTrackId(trackId), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return { url, format: 'mp3', quality, manifest: 'none', encrypted: false };
  }
}
