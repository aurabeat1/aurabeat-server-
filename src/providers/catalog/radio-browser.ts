import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl } from '../universal-adapter.js';

/**
 * Radio Browser Open Community Radio Directory (https://api.radio-browser.info).
 * Supports MP3, AAC, OGG, Opus, and FLAC internet radio streams.
 */
export class RadioBrowserProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'radio-browser',
      name: 'Radio Browser Directory',
      category: 'public-radio',
      repository: 'https://github.com/segler-alex/radiobrowser-api-rust',
      license: 'GPL-3.0 / Public Data',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'opus', 'ogg', 'aac', 'mp3'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL('https://de1.api.radio-browser.info/json/stations/search');
    url.searchParams.set('name', query);
    url.searchParams.set('limit', '20');
    url.searchParams.set('hidebroken', 'true');
    url.searchParams.set('order', 'votes');
    url.searchParams.set('reverse', 'true');

    const data = await this.getJson<unknown>(url.toString());
    const items = Array.isArray(data) ? data.filter(isRecord) : [];
    return items.flatMap((s): QobuzTrack[] => {
      const uuid = typeof s.stationuuid === 'string' ? s.stationuuid : undefined;
      const name = typeof s.name === 'string' ? s.name.trim() : '';
      const streamUrl = typeof s.url_resolved === 'string' ? s.url_resolved : typeof s.url === 'string' ? s.url : undefined;
      if (!uuid || !name || !streamUrl || !isSafeHttpsUrl(streamUrl)) return [];
      const codec = typeof s.codec === 'string' ? s.codec.toLowerCase() : 'mp3';
      return [{
        upstreamId: `${uuid}.${Buffer.from(streamUrl, 'utf8').toString('base64url')}`,
        title: name,
        artist: typeof s.country === 'string' ? s.country : 'Live Radio',
        artworkURL: typeof s.favicon === 'string' && isSafeHttpsUrl(s.favicon) ? s.favicon : undefined,
        format: codec,
        audioQuality: codec === 'flac' ? 'LOSSLESS' : 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    const dot = id.indexOf('.');
    if (dot <= 0) return null;
    const url = Buffer.from(id.slice(dot + 1), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return { url, format: 'mp3', quality, manifest: 'none', encrypted: false };
  }
}
