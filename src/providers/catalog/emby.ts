import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Emby Media Server provider (documented REST API).
 * Preserves original E-AC-3 / E-AC-3 JOC / FLAC streams for authorized user libraries.
 */
export class EmbyProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.embyBaseUrl && this.config.embyApiKey);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'emby',
      name: 'Emby Media Server',
      category: 'self-hosted',
      license: 'Proprietary Server / Open REST API',
      authRequired: true,
      authType: 'server-key',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'alac', 'wav', 'eac3', 'eac3-joc', 'aac', 'mp3'],
      audioClassification: 'verified_hires',
      atmosVerified: false,
      eac3Support: 'joc',
      enabledByDefault: false,
      notes: 'Self-hosted user library via Emby REST API with ?static=true passthrough.',
    };
  }

  protected async doSearch(query: string, _quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const base = this.baseUrl();
    const url = new URL('/emby/Items', base);
    url.searchParams.set('SearchTerm', query);
    url.searchParams.set('IncludeItemTypes', 'Audio');
    url.searchParams.set('Recursive', 'true');
    url.searchParams.set('Fields', 'MediaSources,MediaStreams,RunTimeTicks,Album,Artists');
    url.searchParams.set('Limit', '25');

    const data = await this.getJson<JsonRecord>(url.toString(), this.authHeaders(), this.config.allowPrivateProviders);
    const items = Array.isArray(data.Items) ? data.Items : [];
    const tracks = items.filter(isRecord).map(item => mapEmbyItem(item, base)).filter((t): t is QobuzTrack => t !== null);
    if (atmos.trim().toLowerCase() === 'true') {
      return tracks.filter(t => t.atmos === true);
    }
    return tracks;
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    const base = this.baseUrl();
    const streamUrl = new URL(`/emby/Audio/${encodeURIComponent(id)}/stream`, base);
    streamUrl.searchParams.set('static', 'true');
    streamUrl.searchParams.set('api_key', this.config.embyApiKey ?? '');

    return {
      url: streamUrl.toString(),
      format: 'flac',
      quality,
      manifest: 'none',
      encrypted: false,
    };
  }

  private baseUrl(): string {
    if (!this.config.embyBaseUrl) throw new UpstreamError(503, 'EMBY_BASE_URL is not configured');
    return this.config.embyBaseUrl.replace(/\/+$/, '');
  }

  private authHeaders(): Record<string, string> {
    return { 'X-Emby-Token': this.config.embyApiKey ?? '' };
  }
}

function mapEmbyItem(item: JsonRecord, base: string): QobuzTrack | null {
  const id = typeof item.Id === 'string' ? item.Id : undefined;
  const title = typeof item.Name === 'string' ? item.Name.trim() : '';
  if (!id || !title) return null;
  const artists = Array.isArray(item.Artists) ? item.Artists.filter((a): a is string => typeof a === 'string') : [];
  const ticks = typeof item.RunTimeTicks === 'number' ? item.RunTimeTicks : undefined;
  const sources = Array.isArray(item.MediaSources) ? item.MediaSources.filter(isRecord) : [];
  const streams = Array.isArray(sources[0]?.MediaStreams) ? sources[0].MediaStreams.filter(isRecord) : [];
  const audio = streams.find(s => s.Type === 'Audio');
  const codec = typeof audio?.Codec === 'string' ? audio.Codec.toLowerCase() : 'flac';
  const profile = typeof audio?.Profile === 'string' ? audio.Profile.toLowerCase() : '';
  const isAtmos = codec === 'eac3' && (profile.includes('atmos') || profile.includes('joc'));
  return {
    upstreamId: id,
    title,
    artist: artists[0],
    album: typeof item.Album === 'string' ? item.Album : undefined,
    duration: ticks ? Math.round(ticks / 10_000_000) : undefined,
    artworkURL: `${base}/emby/Items/${encodeURIComponent(id)}/Images/Primary`,
    format: codec,
    audioQuality: isAtmos ? 'DOLBY_ATMOS' : 'LOSSLESS',
    audioModes: isAtmos ? ['DOLBY_ATMOS'] : ['STEREO'],
    atmos: isAtmos ? true : undefined,
  };
}
