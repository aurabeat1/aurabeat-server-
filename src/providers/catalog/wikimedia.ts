import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Wikimedia Commons Audio via MediaWiki Action API (File namespace = 6).
 */
export class WikimediaCommonsProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'wikimedia',
      name: 'Wikimedia Commons Audio',
      category: 'public-cc',
      repository: 'https://www.mediawiki.org/wiki/API:Main_page',
      license: 'CC-BY-SA / Public Domain',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'ogg', 'opus', 'wav', 'mp3'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL('https://commons.wikimedia.org/w/api.php');
    url.searchParams.set('action', 'query');
    url.searchParams.set('generator', 'search');
    url.searchParams.set('gsrnamespace', '6');
    url.searchParams.set('gsrsearch', `${query} filetype:audio`);
    url.searchParams.set('gsrlimit', '20');
    url.searchParams.set('prop', 'imageinfo');
    url.searchParams.set('iiprop', 'url|mime|size');
    url.searchParams.set('format', 'json');

    const data = await this.getJson<JsonRecord>(url.toString());
    const qObj = isRecord(data.query) ? data.query : undefined;
    const pages = isRecord(qObj?.pages) ? Object.values(qObj.pages).filter(isRecord) : [];
    return pages.flatMap((page): QobuzTrack[] => {
      const title = typeof page.title === 'string' ? page.title.replace(/^File:/, '').trim() : '';
      const info = Array.isArray(page.imageinfo) && isRecord(page.imageinfo[0]) ? page.imageinfo[0] : undefined;
      const mediaUrl = typeof info?.url === 'string' ? info.url : undefined;
      const mime = typeof info?.mime === 'string' ? info.mime.toLowerCase() : '';
      if (!title || !mediaUrl || !isSafeHttpsUrl(mediaUrl) || !mime.startsWith('audio/')) return [];
      const format = mime.includes('flac') ? 'flac' : mime.includes('ogg') ? 'ogg' : mime.includes('mpeg') ? 'mp3' : 'wav';
      return [{
        upstreamId: Buffer.from(mediaUrl, 'utf8').toString('base64url'),
        title,
        artist: 'Wikimedia Commons',
        format,
        audioQuality: format === 'flac' || format === 'wav' ? 'LOSSLESS' : 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    const url = Buffer.from(id, 'base64url').toString('utf8');
    if (!isSafeHttpsUrl(url)) return null;
    let ext = 'ogg';
    try {
      const pathname = new URL(url).pathname;
      const parsedExt = pathname.split('.').pop()?.toLowerCase();
      if (parsedExt && /^[a-z0-9]{2,5}$/.test(parsedExt)) ext = parsedExt;
    } catch {
      // keep default
    }
    return { url, format: ext, quality, manifest: 'none', encrypted: false };
  }
}
