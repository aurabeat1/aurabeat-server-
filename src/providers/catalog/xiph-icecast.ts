import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isSafeHttpsUrl } from '../universal-adapter.js';

/**
 * Xiph / Icecast Public Stream Directory (https://dir.xiph.org/yp.xml).
 */
export class XiphIcecastProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'xiph-icecast',
      name: 'Xiph / Icecast Directory',
      category: 'public-radio',
      repository: 'https://gitlab.xiph.org/xiph/icecast-server',
      license: 'GPL-2.0 / Open Directory',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'ogg', 'opus', 'flac', 'aac'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const xml = await this.getText('https://dir.xiph.org/yp.xml');
    const q = query.trim().toLowerCase();
    const entries = xml.split('<entry>').slice(1, 250);
    const results: QobuzTrack[] = [];
    for (const entry of entries) {
      const name = extractXmlTag(entry, 'server_name');
      const url = extractXmlTag(entry, 'listen_url');
      const genre = extractXmlTag(entry, 'genre');
      const mime = extractXmlTag(entry, 'server_type');
      if (!name || !url || !isSafeHttpsUrl(url)) continue;
      if (q && !name.toLowerCase().includes(q) && !(genre ?? '').toLowerCase().includes(q)) continue;
      const isFlac = (mime ?? '').toLowerCase().includes('flac');
      results.push({
        upstreamId: Buffer.from(url, 'utf8').toString('base64url'),
        title: name,
        artist: genre ?? 'Icecast Stream',
        format: isFlac ? 'flac' : 'mp3',
        audioQuality: isFlac ? 'LOSSLESS' : 'HIGH',
      });
      if (results.length >= 20) break;
    }
    return results;
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const url = Buffer.from(cleanTrackId(trackId), 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    return { url, format: 'mp3', quality, manifest: 'none', encrypted: false };
  }
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i').exec(xml);
  return m?.[1]?.trim() || undefined;
}
