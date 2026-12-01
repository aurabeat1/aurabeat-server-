import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Invidious Open-Source Frontend API (AGPL-3.0).
 * Configurable public instance via INVIDIOUS_BASE_URL.
 */
export class InvidiousProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'invidious',
      name: 'Invidious Audio Proxy',
      category: 'public-proxy',
      repository: 'https://github.com/iv-org/invidious',
      license: 'AGPL-3.0',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['opus', 'aac', 'm4a'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Uses configurable public Invidious instance; audio-only adaptive formats.',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const base = (this.config.invidiousBaseUrl ?? 'https://inv.nadeko.net').replace(/\/+$/, '');
    const url = new URL(`${base}/api/v1/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('type', 'video');
    const data = await this.getJson<unknown>(url.toString());
    const items = Array.isArray(data) ? data.filter(isRecord) : [];
    return items.slice(0, 20).flatMap((v): QobuzTrack[] => {
      const id = typeof v.videoId === 'string' ? v.videoId : undefined;
      const title = typeof v.title === 'string' ? v.title.trim() : '';
      if (!id || !title || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return [];
      return [{
        upstreamId: id,
        title,
        artist: typeof v.author === 'string' ? v.author : undefined,
        duration: typeof v.lengthSeconds === 'number' ? v.lengthSeconds : undefined,
        format: 'opus',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
    const base = (this.config.invidiousBaseUrl ?? 'https://inv.nadeko.net').replace(/\/+$/, '');
    const data = await this.getJson<JsonRecord>(`${base}/api/v1/videos/${encodeURIComponent(id)}`);
    const adaptive = Array.isArray(data.adaptiveFormats) ? data.adaptiveFormats.filter(isRecord) : [];
    const audioOnly = adaptive
      .filter(f => typeof f.type === 'string' && f.type.startsWith('audio/') && typeof f.url === 'string' && isSafeHttpsUrl(f.url))
      .sort((a, b) => Number(b.bitrate ?? 0) - Number(a.bitrate ?? 0));
    const best = audioOnly[0];
    if (!best || typeof best.url !== 'string') return null;
    const isOpus = String(best.type ?? '').includes('opus');
    return {
      url: best.url,
      format: isOpus ? 'opus' : 'm4a',
      codec: isOpus ? 'opus' : 'aac',
      quality,
      manifest: 'none',
      encrypted: false,
    };
  }
}
