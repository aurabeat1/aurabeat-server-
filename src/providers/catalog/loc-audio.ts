import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Library of Congress Public Audio Collection (loc.gov/audio/?fo=json).
 */
export class LocAudioProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'loc-audio',
      name: 'Library of Congress Audio',
      category: 'public-archive',
      repository: 'https://libraryofcongress.github.io/data-exploration/',
      license: 'Public Domain / U.S. Government Works',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'wav'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL('https://www.loc.gov/audio/');
    url.searchParams.set('q', query);
    url.searchParams.set('fo', 'json');
    url.searchParams.set('c', '20');
    const data = await this.getJson<JsonRecord>(url.toString());
    const results = Array.isArray(data.results) ? data.results.filter(isRecord) : [];
    return results.flatMap((item): QobuzTrack[] => {
      const title = typeof item.title === 'string' ? item.title.trim() : '';
      const resources = Array.isArray(item.resources) ? item.resources.filter(isRecord) : [];
      const audioUrl = resources
        .map(r => (typeof r.url === 'string' ? r.url : undefined))
        .find((u): u is string => Boolean(u && isSafeHttpsUrl(u)));
      if (!title || !audioUrl) return [];
      return [{
        upstreamId: Buffer.from(audioUrl, 'utf8').toString('base64url'),
        title,
        artist: Array.isArray(item.contributor) ? String(item.contributor[0] ?? '') : undefined,
        format: audioUrl.toLowerCase().endsWith('.wav') ? 'wav' : 'mp3',
        audioQuality: audioUrl.toLowerCase().endsWith('.wav') ? 'LOSSLESS' : 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const url = Buffer.from(cleanTrackId(trackId), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return {
      url,
      format: url.toLowerCase().endsWith('.wav') ? 'wav' : 'mp3',
      quality,
      manifest: 'none',
      encrypted: false,
    };
  }
}
