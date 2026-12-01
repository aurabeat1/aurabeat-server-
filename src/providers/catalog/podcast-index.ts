import { createHash } from 'node:crypto';
import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Podcast Index Open API (https://api.podcastindex.org/api/1.0).
 * Open podcast & spoken-audio directory using free API key + SHA-1 auth.
 */
export class PodcastIndexProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.podcastIndexApiKey && this.config.podcastIndexApiSecret);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'podcast-index',
      name: 'Podcast Index Open Directory',
      category: 'public-archive',
      repository: 'https://github.com/Podcastindex-org/podcast-namespace',
      license: 'MIT / Open RSS',
      authRequired: true,
      authType: 'api-key',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'aac', 'opus'],
      audioClassification: 'standard_only',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: false,
      notes: 'Requires PODCAST_INDEX_API_KEY and PODCAST_INDEX_API_SECRET.',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const apiKey = this.config.podcastIndexApiKey;
    const apiSecret = this.config.podcastIndexApiSecret;
    if (!apiKey || !apiSecret) throw new UpstreamError(503, 'Podcast Index credentials are not configured');

    const authDate = Math.floor(Date.now() / 1000).toString();
    const signature = createHash('sha1').update(`${apiKey}${apiSecret}${authDate}`).digest('hex');

    const url = new URL('https://api.podcastindex.org/api/1.0/search/byterm');
    url.searchParams.set('q', query);
    url.searchParams.set('max', '20');

    const data = await this.getJson<JsonRecord>(url.toString(), {
      'X-Auth-Key': apiKey,
      'X-Auth-Date': authDate,
      Authorization: signature,
    });
    const feeds = Array.isArray(data.feeds) ? data.feeds.filter(isRecord) : [];
    return feeds.flatMap((f): QobuzTrack[] => {
      const id = f.id !== undefined ? String(f.id) : undefined;
      const title = typeof f.title === 'string' ? f.title.trim() : '';
      if (!id || !title || !/^\d+$/.test(id)) return [];
      return [{
        upstreamId: id,
        title,
        artist: typeof f.author === 'string' ? f.author : undefined,
        artworkURL: typeof f.image === 'string' && isSafeHttpsUrl(f.image) ? f.image : undefined,
        format: 'mp3',
        audioQuality: 'HIGH',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^\d+$/.test(id)) return null;
    const apiKey = this.config.podcastIndexApiKey;
    const apiSecret = this.config.podcastIndexApiSecret;
    if (!apiKey || !apiSecret) return null;

    const authDate = Math.floor(Date.now() / 1000).toString();
    const signature = createHash('sha1').update(`${apiKey}${apiSecret}${authDate}`).digest('hex');
    const data = await this.getJson<JsonRecord>(
      `https://api.podcastindex.org/api/1.0/episodes/byfeedid?id=${encodeURIComponent(id)}&max=1`,
      { 'X-Auth-Key': apiKey, 'X-Auth-Date': authDate, Authorization: signature },
    );
    const items = Array.isArray(data.items) ? data.items.filter(isRecord) : [];
    const ep = items[0];
    const url = typeof ep?.enclosureUrl === 'string' ? ep.enclosureUrl : undefined;
    if (!url || !isSafeHttpsUrl(url)) return null;
    return { url, format: 'mp3', quality, codec: 'mp3', manifest: 'none', encrypted: false };
  }
}
