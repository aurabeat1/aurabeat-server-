import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * SomaFM Independent Listener-Supported Radio (https://somafm.com/channels.json).
 */
export class SomaFmProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'somafm',
      name: 'SomaFM Radio',
      category: 'public-radio',
      repository: 'https://somafm.com/channels.json',
      license: 'Free Public Streams',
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
    const data = await this.getJson<JsonRecord>('https://somafm.com/channels.json');
    const channels = Array.isArray(data.channels) ? data.channels.filter(isRecord) : [];
    const q = query.trim().toLowerCase();
    const filtered = channels.filter(c => {
      const title = String(c.title ?? '').toLowerCase();
      const genre = String(c.genre ?? '').toLowerCase();
      const desc = String(c.description ?? '').toLowerCase();
      return !q || title.includes(q) || genre.includes(q) || desc.includes(q);
    });
    const pool = filtered.length > 0 ? filtered : channels.slice(0, 15);
    return pool.slice(0, 20).flatMap((c): QobuzTrack[] => {
      const id = typeof c.id === 'string' ? c.id : undefined;
      const title = typeof c.title === 'string' ? c.title.trim() : '';
      if (!id || !title || !/^[A-Za-z0-9_-]+$/.test(id)) return [];
      return [{
        upstreamId: id,
        title,
        artist: 'SomaFM',
        album: typeof c.genre === 'string' ? c.genre : undefined,
        artworkURL: typeof c.image === 'string' && isSafeHttpsUrl(c.image) ? c.image : undefined,
        format: 'mp3',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    const streamUrl = `https://ice2.somafm.com/${encodeURIComponent(id)}-128-mp3`;
    if (!isSafeHttpsUrl(streamUrl)) return null;
    return { url: streamUrl, format: 'mp3', quality, codec: 'mp3', manifest: 'none', encrypted: false };
  }
}
