import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Audius Decentralized Music Protocol (https://api.audius.co).
 * Open-source protocol with public REST API (no auth required for read/stream).
 */
export class AudiusProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'audius',
      name: 'Audius Decentralized Music',
      category: 'decentralized',
      repository: 'https://github.com/AudiusProject/audius-protocol',
      license: 'Apache-2.0',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsPlaylists: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'hls'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const base = (this.config.audiusBaseUrl ?? 'https://discoveryprovider.audius.co').replace(/\/+$/, '');
    const url = new URL(`${base}/v1/tracks/search`);
    url.searchParams.set('query', query);
    url.searchParams.set('app_name', 'AuraBeat');

    const data = await this.getJson<JsonRecord>(url.toString());
    const items = Array.isArray(data.data) ? data.data.filter(isRecord) : [];
    return items.slice(0, 25).flatMap((t): QobuzTrack[] => {
      const id = typeof t.id === 'string' ? t.id : undefined;
      const title = typeof t.title === 'string' ? t.title.trim() : '';
      if (!id || !title || !/^[A-Za-z0-9_-]+$/.test(id)) return [];
      const user = isRecord(t.user) ? t.user : undefined;
      const artwork = isRecord(t.artwork) ? t.artwork : undefined;
      return [{
        upstreamId: id,
        title,
        artist: typeof user?.name === 'string' ? user.name : undefined,
        duration: typeof t.duration === 'number' ? t.duration : undefined,
        artworkURL: typeof artwork?.['480x480'] === 'string' ? artwork['480x480'] : undefined,
        format: 'mp3',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    const base = (this.config.audiusBaseUrl ?? 'https://discoveryprovider.audius.co').replace(/\/+$/, '');
    const streamUrl = `${base}/v1/tracks/${encodeURIComponent(id)}/stream?app_name=AuraBeat`;
    if (!isSafeHttpsUrl(streamUrl)) return null;
    return { url: streamUrl, format: 'mp3', quality, codec: 'mp3', manifest: 'none', encrypted: false };
  }
}
