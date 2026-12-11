import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Ampache Media Server provider (GPL-3.0, documented JSON API).
 * Serves the original, unmodified audio file via /stream/{id}, so E-AC-3 /
 * E-AC-3 JOC (Dolby Atmos) and Hi-Res FLAC survive intact when the user's
 * permission level allows original-quality playback.
 */
export class AmpacheProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.ampacheBaseUrl && this.config.ampacheApiToken);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'ampache',
      name: 'Ampache Media Server',
      category: 'self-hosted',
      repository: 'https://github.com/ampache/ampache',
      license: 'GPL-3.0',
      authRequired: true,
      authType: 'user-token',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'alac', 'wav', 'eac3', 'eac3-joc', 'aac', 'mp3', 'ogg', 'opus'],
      audioClassification: 'verified_hires',
      atmosVerified: false,
      eac3Support: 'joc',
      enabledByDefault: false,
      notes: 'Self-hosted user library. /stream/{id} passes the original file, preserving E-AC-3 / E-AC-3 JOC (Atmos) when allowed.',
    };
  }

  protected async doSearch(query: string, _quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const url = this.buildApiUrl({
      action: 'search',
      target: 'item',
      search: query,
      fields: 'all',
      limit: '25',
      offset: '0',
    });

    const data = await this.getJson<JsonRecord>(url, this.authHeaders(), this.config.allowPrivateProviders);
    const rows = Array.isArray(data.item) ? data.item : Array.isArray(data) ? data : [];
    const tracks = rows.filter(isRecord).map(item => this.mapItem(item)).filter((t): t is QobuzTrack => t !== null);
    if (atmos.trim().toLowerCase() === 'true') {
      return tracks.filter(t => t.atmos === true || t.audioModes?.includes('DOLBY_ATMOS'));
    }
    return tracks;
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;

    const detail = await this.getItemDetail(id).catch(() => undefined);
    const codec = detail?.codec;
    const isAtmos = detail?.isAtmos ?? false;

    const streamUrl = this.buildStreamUrl(id);
    return {
      url: streamUrl,
      format: codec,
      quality,
      codec,
      channels: detail?.channels,
      bitrate: detail?.bitrate,
      sampleRate: detail?.sampleRate,
      audioMode: isAtmos ? 'DOLBY_ATMOS' : undefined,
      audioModes: isAtmos ? ['DOLBY_ATMOS'] : undefined,
      atmos: isAtmos ? true : undefined,
      manifest: 'none',
      encrypted: false,
    };
  }

  private async getItemDetail(id: string): Promise<{
    codec?: string;
    channels?: number;
    bitrate?: number;
    sampleRate?: number;
    isAtmos: boolean;
  }> {
    const url = this.buildApiUrl({
      action: 'get',
      target: 'item',
      in: `[{ "id": "${id}" }]`,
      fields: 'all',
    });
    const data = await this.getJson<JsonRecord>(url, this.authHeaders(), this.config.allowPrivateProviders);
    const rows = Array.isArray(data.item) ? data.item : Array.isArray(data) ? data : [];
    const item = rows.filter(isRecord)[0];
    if (!item) throw new UpstreamError(404, 'Ampache item not found');
    return extractAmpacheAudio(item);
  }

  private buildApiUrl(params: Record<string, string>): string {
    const base = this.baseUrl();
    const url = new URL(`${base}/api/`);
    url.searchParams.set('client', 'api');
    url.searchParams.set('api_token', this.config.ampacheApiToken ?? '');
    url.searchParams.set('format', 'json');
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  }

  private buildStreamUrl(id: string): string {
    const base = this.baseUrl();
    const url = new URL(`${base}/stream/${encodeURIComponent(id)}`);
    url.searchParams.set('client', 'api');
    url.searchParams.set('api_token', this.config.ampacheApiToken ?? '');
    return url.toString();
  }

  private baseUrl(): string {
    if (!this.config.ampacheBaseUrl) throw new UpstreamError(503, 'AMPACHE_BASE_URL is not configured');
    return this.config.ampacheBaseUrl.replace(/\/+$/, '');
  }

  private authHeaders(): Record<string, string> {
    return { Accept: 'application/json' };
  }

  private mapItem(item: JsonRecord): QobuzTrack | null {
    const id = item.id !== undefined ? String(item.id) : undefined;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!id || !title) return null;
    const audio = extractAmpacheAudio(item);
    return {
      upstreamId: id,
      title,
      artist: typeof item.artist === 'string' ? item.artist : undefined,
      album: typeof item.album === 'string' ? item.album : undefined,
      duration: typeof item.length === 'number' ? Math.round(item.length) : undefined,
      artworkURL: this.artworkUrl(id),
      format: audio.codec,
      audioQuality: audio.isAtmos ? 'DOLBY_ATMOS' : audio.codec === 'flac' ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
      audioModes: audio.isAtmos ? ['DOLBY_ATMOS'] : undefined,
      atmos: audio.isAtmos ? true : undefined,
    };
  }

  private artworkUrl(id: string): string {
    const base = this.baseUrl();
    const url = new URL(`${base}/image`);
    url.searchParams.set('client', 'api');
    url.searchParams.set('api_token', this.config.ampacheApiToken ?? '');
    url.searchParams.set('type', 'item');
    url.searchParams.set('id', id);
    url.searchParams.set('size', '300');
    return url.toString();
  }
}

function extractAmpacheAudio(item: JsonRecord): {
  codec?: string;
  channels?: number;
  bitrate?: number;
  sampleRate?: number;
  isAtmos: boolean;
} {
  const codec = typeof item.audio_codec === 'string' ? item.audio_codec.toLowerCase() : undefined;
  const codecId = typeof item.audio_codec_id === 'number' ? item.audio_codec_id : undefined;
  // Ampache audio_codec_id: eac3/atmos variants surface the codec name via
  // the `audio_codec` field; JOC (Atmos) is E-AC-3 with an Atmos track flag.
  const isJoc =
    (codec === 'eac3' || codec === 'ec-3' || codec === 'eac3-joc' || codecId === 9) &&
    (typeof item.audio_codec === 'string' &&
      (/joc/i.test(item.audio_codec) || /atmos/i.test(item.audio_codec)));
  const channels = typeof item.channels === 'number' ? item.channels : undefined;
  const bitrate = typeof item.bitrate === 'number' ? Math.round(item.bitrate / 1000) : undefined;
  const sampleRate = typeof item.samplerate === 'number' ? item.samplerate : undefined;
  return { codec, channels, bitrate, sampleRate, isAtmos: isJoc };
}
