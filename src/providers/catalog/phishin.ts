import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Phish.in Live Audio Archive (v2 keyless JSON API).
 */
export class PhishInProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'phishin',
      name: 'Phish.in Live Archive',
      category: 'public-archive',
      repository: 'https://github.com/jcraigk/phishin',
      license: 'MIT / Taper-Friendly Live Recordings',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL(`https://phish.in/api/v2/search/${encodeURIComponent(query)}`);
    const data = await this.getJson<JsonRecord>(url.toString());
    const tracks = Array.isArray(data.tracks) ? data.tracks.filter(isRecord) : [];
    return tracks.slice(0, 25).flatMap((t): QobuzTrack[] => {
      const id = t.id !== undefined ? String(t.id) : undefined;
      const title = typeof t.title === 'string' ? t.title.trim() : '';
      const mp3 = typeof t.mp3_url === 'string' ? t.mp3_url : undefined;
      if (!id || !title || !mp3 || !isSafeHttpsUrl(mp3)) return [];
      return [{
        upstreamId: `${id}.${Buffer.from(mp3, 'utf8').toString('base64url')}`,
        title,
        artist: 'Phish',
        album: typeof t.show_date === 'string' ? `Live ${t.show_date}` : undefined,
        duration: typeof t.duration === 'number' ? Math.round(t.duration / 1000) : undefined,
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
