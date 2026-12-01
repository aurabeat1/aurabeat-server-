import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * ccMixter Creative Commons Music & Remixes (ccHost Query API).
 */
export class CcMixterProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'ccmixter',
      name: 'ccMixter Creative Commons',
      category: 'public-cc',
      repository: 'https://ccmixter.org/query-api',
      license: 'Creative Commons',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'flac'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL('https://ccmixter.org/api/query');
    url.searchParams.set('f', 'json');
    url.searchParams.set('search', query);
    url.searchParams.set('limit', '20');
    const data = await this.getJson<unknown>(url.toString());
    const items = Array.isArray(data) ? data.filter(isRecord) : [];
    return items.flatMap((item): QobuzTrack[] => {
      const title = typeof item.upload_name === 'string' ? item.upload_name.trim() : '';
      const files = Array.isArray(item.files) ? item.files.filter(isRecord) : [];
      const firstFile = files.find(f => typeof f.download_url === 'string' && isSafeHttpsUrl(f.download_url));
      const downloadUrl = typeof firstFile?.download_url === 'string' ? firstFile.download_url : undefined;
      if (!title || !downloadUrl) return [];
      return [{
        upstreamId: Buffer.from(downloadUrl, 'utf8').toString('base64url'),
        title,
        artist: typeof item.user_real_name === 'string' ? item.user_real_name : undefined,
        format: downloadUrl.toLowerCase().endsWith('.flac') ? 'flac' : 'mp3',
        audioQuality: downloadUrl.toLowerCase().endsWith('.flac') ? 'LOSSLESS' : 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const url = Buffer.from(cleanTrackId(trackId), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return {
      url,
      format: url.toLowerCase().endsWith('.flac') ? 'flac' : 'mp3',
      quality,
      manifest: 'none',
      encrypted: false,
    };
  }
}
