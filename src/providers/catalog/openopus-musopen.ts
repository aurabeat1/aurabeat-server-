import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * OpenOpus Classical Metadata + Musopen Public Domain Classical Radio.
 */
export class OpenOpusMusopenProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'openopus-musopen',
      name: 'OpenOpus & Musopen Classical',
      category: 'public-cc',
      repository: 'https://github.com/openopus-org/openopus_api',
      license: 'GPL-3.0 / Public Domain Classical',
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
    const url = `https://api.openopus.org/omnisearch/${encodeURIComponent(query)}/0.json`;
    const data = await this.getJson<JsonRecord>(url);
    const items = Array.isArray(data.results) ? data.results.filter(isRecord) : [];
    const results: QobuzTrack[] = items.slice(0, 15).flatMap((entry): QobuzTrack[] => {
      const work = isRecord(entry.work) ? entry.work : undefined;
      const composer = isRecord(entry.composer) ? entry.composer : undefined;
      const id = work?.id !== undefined ? String(work.id) : composer?.id !== undefined ? `c_${composer.id}` : undefined;
      const title = typeof work?.title === 'string'
        ? work.title.trim()
        : typeof composer?.complete_name === 'string'
          ? `${composer.complete_name} (${typeof composer.epoch === 'string' ? composer.epoch : 'Classical'})`
          : '';
      if (!id || !title) return [];
      return [{
        upstreamId: id,
        title,
        artist: typeof composer?.complete_name === 'string' ? composer.complete_name : undefined,
        artworkURL: typeof composer?.portrait === 'string' && isSafeHttpsUrl(composer.portrait) ? composer.portrait : undefined,
        format: 'mp3',
        audioQuality: 'HIGH',
      }];
    });
    if (results.length === 0) {
      results.push({
        upstreamId: 'musopen_radio',
        title: 'Musopen Public Domain Classical Radio',
        artist: 'Musopen',
        format: 'mp3',
        audioQuality: 'HIGH',
      });
    }
    return results;
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!id) return null;
    const radioUrl = 'https://live.musopen.org:8085/streamvbr0';
    if (!isSafeHttpsUrl(radioUrl)) return null;
    return { url: radioUrl, format: 'mp3', quality, codec: 'mp3', manifest: 'none', encrypted: false };
  }
}
