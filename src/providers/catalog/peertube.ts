import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * PeerTube Federated Audio/Media Instances (AGPL-3.0).
 * Configurable instance via PEERTUBE_BASE_URL (default: https://peertube.tv).
 */
export class PeerTubeProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'peertube',
      name: 'PeerTube Federated Audio',
      category: 'decentralized',
      repository: 'https://github.com/Chocobozzz/PeerTube',
      license: 'AGPL-3.0',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp4', 'aac', 'hls'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Configurable PeerTube instance via PEERTUBE_BASE_URL.',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const base = (this.config.peertubeBaseUrl ?? 'https://peertube.tv').replace(/\/+$/, '');
    const url = new URL(`${base}/api/v1/search/videos`);
    url.searchParams.set('search', query);
    url.searchParams.set('count', '20');
    url.searchParams.set('categoryOneOf', '1'); // Music

    const data = await this.getJson<JsonRecord>(url.toString(), undefined, this.config.allowPrivateProviders);
    const items = Array.isArray(data.data) ? data.data.filter(isRecord) : [];
    return items.flatMap((v): QobuzTrack[] => {
      const uuid = typeof v.uuid === 'string' ? v.uuid : undefined;
      const title = typeof v.name === 'string' ? v.name.trim() : '';
      if (!uuid || !title || !/^[A-Za-z0-9-]+$/.test(uuid)) return [];
      const account = isRecord(v.account) ? v.account : undefined;
      return [{
        upstreamId: uuid,
        title,
        artist: typeof account?.displayName === 'string' ? account.displayName : undefined,
        duration: typeof v.duration === 'number' ? v.duration : undefined,
        format: 'mp4',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9-]+$/.test(id)) return null;
    const base = (this.config.peertubeBaseUrl ?? 'https://peertube.tv').replace(/\/+$/, '');
    const data = await this.getJson<JsonRecord>(`${base}/api/v1/videos/${encodeURIComponent(id)}`, undefined, this.config.allowPrivateProviders);
    const files = Array.isArray(data.files) ? data.files.filter(isRecord) : [];
    const fileUrl = files.map(f => (typeof f.fileUrl === 'string' ? f.fileUrl : undefined)).find((u): u is string => Boolean(u && isSafeHttpsUrl(u)));
    if (!fileUrl) return null;
    return { url: fileUrl, format: 'mp4', quality, manifest: 'none', encrypted: false };
  }
}
