import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Plex Media Server provider (documented Plex HTTP API).
 * Supports FLAC, ALAC, WAV, E-AC-3, and E-AC-3 JOC (Atmos) original file passthrough.
 */
export class PlexProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.plexBaseUrl && this.config.plexToken);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'plex',
      name: 'Plex Media Server',
      category: 'self-hosted',
      license: 'Proprietary Server / Documented HTTP API',
      authRequired: true,
      authType: 'user-token',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'alac', 'wav', 'eac3', 'eac3-joc', 'aac', 'mp3'],
      audioClassification: 'verified_hires',
      atmosVerified: false,
      eac3Support: 'joc',
      enabledByDefault: false,
      notes: 'Self-hosted user Plex music library with direct Media/Part passthrough.',
    };
  }

  protected async doSearch(query: string, _quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const base = this.baseUrl();
    const url = new URL('/hubs/search', base);
    url.searchParams.set('query', query);
    url.searchParams.set('limit', '25');

    const data = await this.getJson<JsonRecord>(url.toString(), this.authHeaders(), this.config.allowPrivateProviders);
    const container = isRecord(data.MediaContainer) ? data.MediaContainer : undefined;
    const hubs = Array.isArray(container?.Hub) ? container.Hub.filter(isRecord) : [];
    const trackHub = hubs.find(h => h.type === 'track');
    const items = Array.isArray(trackHub?.Metadata) ? trackHub.Metadata.filter(isRecord) : [];
    const tracks = items.map(item => mapPlexTrack(item, base)).filter((t): t is QobuzTrack => t !== null);
    if (atmos.trim().toLowerCase() === 'true') {
      return tracks.filter(t => t.atmos === true);
    }
    return tracks;
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    const base = this.baseUrl();
    const data = await this.getJson<JsonRecord>(`${base}/library/metadata/${encodeURIComponent(id)}`, this.authHeaders(), this.config.allowPrivateProviders);
    const container = isRecord(data.MediaContainer) ? data.MediaContainer : undefined;
    const meta = Array.isArray(container?.Metadata) && isRecord(container.Metadata[0]) ? container.Metadata[0] : undefined;
    const media = Array.isArray(meta?.Media) && isRecord(meta.Media[0]) ? meta.Media[0] : undefined;
    const part = Array.isArray(media?.Part) && isRecord(media.Part[0]) ? media.Part[0] : undefined;
    const partKey = typeof part?.key === 'string' ? part.key : undefined;
    if (!partKey) return null;

    const streamUrl = new URL(partKey, base);
    streamUrl.searchParams.set('X-Plex-Token', this.config.plexToken ?? '');
    const codec = typeof media?.audioCodec === 'string' ? media.audioCodec.toLowerCase() : 'flac';
    const profile = typeof media?.audioProfile === 'string' ? media.audioProfile.toLowerCase() : '';
    const isAtmos = codec === 'eac3' && (profile.includes('atmos') || profile.includes('joc'));

    return {
      url: streamUrl.toString(),
      format: codec,
      quality,
      codec,
      container: typeof media?.container === 'string' ? media.container.toLowerCase() : undefined,
      channels: typeof media?.audioChannels === 'number' ? media.audioChannels : undefined,
      bitrate: typeof media?.bitrate === 'number' ? media.bitrate : undefined,
      audioMode: isAtmos ? 'DOLBY_ATMOS' : undefined,
      audioModes: isAtmos ? ['DOLBY_ATMOS'] : undefined,
      atmos: isAtmos ? true : undefined,
      manifest: 'none',
      encrypted: false,
    };
  }

  private baseUrl(): string {
    if (!this.config.plexBaseUrl) throw new UpstreamError(503, 'PLEX_BASE_URL is not configured');
    return this.config.plexBaseUrl.replace(/\/+$/, '');
  }

  private authHeaders(): Record<string, string> {
    return {
      Accept: 'application/json',
      'X-Plex-Token': this.config.plexToken ?? '',
    };
  }
}

function mapPlexTrack(item: JsonRecord, base: string): QobuzTrack | null {
  const id = item.ratingKey !== undefined ? String(item.ratingKey) : undefined;
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  if (!id || !title) return null;
  const media = Array.isArray(item.Media) && isRecord(item.Media[0]) ? item.Media[0] : undefined;
  const codec = typeof media?.audioCodec === 'string' ? media.audioCodec.toLowerCase() : 'flac';
  const profile = typeof media?.audioProfile === 'string' ? media.audioProfile.toLowerCase() : '';
  const isAtmos = codec === 'eac3' && (profile.includes('atmos') || profile.includes('joc'));
  const thumb = typeof item.thumb === 'string' ? `${base}${item.thumb}` : undefined;
  return {
    upstreamId: id,
    title,
    artist: typeof item.grandparentTitle === 'string' ? item.grandparentTitle : undefined,
    album: typeof item.parentTitle === 'string' ? item.parentTitle : undefined,
    duration: typeof item.duration === 'number' ? Math.round(item.duration / 1000) : undefined,
    artworkURL: thumb,
    format: codec,
    audioQuality: isAtmos ? 'DOLBY_ATMOS' : 'LOSSLESS',
    audioModes: isAtmos ? ['DOLBY_ATMOS'] : ['STEREO'],
    atmos: isAtmos ? true : undefined,
  };
}
