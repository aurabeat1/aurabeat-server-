import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Piped Open-Source Privacy Proxy API (AGPL-3.0).
 * Configurable public instance via PIPED_BASE_URL.
 */
export class PipedProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'piped',
      name: 'Piped Audio Proxy',
      category: 'public-proxy',
      repository: 'https://github.com/TeamPiped/Piped',
      license: 'AGPL-3.0',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['opus', 'm4a', 'aac'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Uses configurable public Piped API instance; audioStreams extraction.',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const base = (this.config.pipedBaseUrl ?? 'https://pipedapi.kavin.rocks').replace(/\/+$/, '');
    const url = new URL(`${base}/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('filter', 'music_songs');
    const data = await this.getJson<JsonRecord>(url.toString());
    const items = Array.isArray(data.items) ? data.items.filter(isRecord) : [];
    return items.slice(0, 20).flatMap((item): QobuzTrack[] => {
      const rawUrl = typeof item.url === 'string' ? item.url : '';
      const vMatch = /[?&]v=([A-Za-z0-9_-]{6,20})/.exec(rawUrl);
      const id = vMatch?.[1];
      const title = typeof item.title === 'string' ? item.title.trim() : '';
      if (!id || !title) return [];
      return [{
        upstreamId: id,
        title,
        artist: typeof item.uploaderName === 'string' ? item.uploaderName : undefined,
        duration: typeof item.duration === 'number' ? item.duration : undefined,
        artworkURL: typeof item.thumbnail === 'string' && isSafeHttpsUrl(item.thumbnail) ? item.thumbnail : undefined,
        format: 'opus',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
    const base = (this.config.pipedBaseUrl ?? 'https://pipedapi.kavin.rocks').replace(/\/+$/, '');
    const data = await this.getJson<JsonRecord>(`${base}/streams/${encodeURIComponent(id)}`);
    const streams = Array.isArray(data.audioStreams) ? data.audioStreams.filter(isRecord) : [];
    const sorted = streams
      .filter(s => typeof s.url === 'string' && isSafeHttpsUrl(s.url))
      .sort((a, b) => Number(b.bitrate ?? 0) - Number(a.bitrate ?? 0));
    const best = sorted[0];
    if (!best || typeof best.url !== 'string') return null;
    const codec = String(best.codec ?? 'opus').toLowerCase();
    return {
      url: best.url,
      format: codec.includes('opus') ? 'opus' : 'm4a',
      codec: codec.includes('opus') ? 'opus' : 'aac',
      quality,
      manifest: 'none',
      encrypted: false,
    };
  }
}
