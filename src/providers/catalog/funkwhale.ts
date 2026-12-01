import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Funkwhale Federated Open-Source Audio Platform (AGPL-3.0).
 * Uses documented Funkwhale REST API v1 (/api/v1/tracks/).
 */
export class FunkwhaleProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'funkwhale',
      name: 'Funkwhale Federated Pod',
      category: 'decentralized',
      repository: 'https://dev.funkwhale.audio/funkwhale/funkwhale',
      license: 'AGPL-3.0',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'ogg', 'mp3'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Configurable pod via FUNKWHALE_BASE_URL (default: https://open.audio).',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const base = (this.config.funkwhaleBaseUrl ?? 'https://open.audio').replace(/\/+$/, '');
    const url = new URL(`${base}/api/v1/tracks/`);
    url.searchParams.set('q', query);
    url.searchParams.set('playable', 'true');
    url.searchParams.set('page_size', '20');

    const data = await this.getJson<JsonRecord>(url.toString(), undefined, this.config.allowPrivateProviders);
    const results = Array.isArray(data.results) ? data.results.filter(isRecord) : [];
    return results.flatMap((t): QobuzTrack[] => {
      const id = t.id !== undefined ? String(t.id) : undefined;
      const title = typeof t.title === 'string' ? t.title.trim() : '';
      const listenUrl = typeof t.listen_url === 'string' ? `${base}${t.listen_url}` : undefined;
      if (!id || !title || !listenUrl || !isSafeHttpsUrl(listenUrl)) return [];
      const artist = isRecord(t.artist) && typeof t.artist.name === 'string' ? t.artist.name : undefined;
      const album = isRecord(t.album) && typeof t.album.title === 'string' ? t.album.title : undefined;
      return [{
        upstreamId: `${id}.${Buffer.from(listenUrl, 'utf8').toString('base64url')}`,
        title,
        artist,
        album,
        format: 'flac',
        audioQuality: 'LOSSLESS',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    const dot = id.indexOf('.');
    if (dot <= 0) return null;
    const url = Buffer.from(id.slice(dot + 1), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return { url, format: 'flac', quality, manifest: 'none', encrypted: false };
  }
}
