import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, type JsonRecord } from '../universal-adapter.js';
import { UpstreamError } from '../http.js';

/**
 * Jellyfin Media Server provider (GPL-2.0, documented REST API).
 * Supports FLAC, ALAC, WAV, E-AC-3, and E-AC-3 JOC (Dolby Atmos) direct-stream passthrough
 * when configured against a user's authorized Jellyfin library.
 */
export class JellyfinProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  override get isConfigured(): boolean {
    return Boolean(this.config.jellyfinBaseUrl && this.config.jellyfinApiKey);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'jellyfin',
      name: 'Jellyfin Media Server',
      category: 'self-hosted',
      repository: 'https://github.com/jellyfin/jellyfin',
      license: 'GPL-2.0',
      authRequired: true,
      authType: 'server-key',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsPlaylists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'alac', 'wav', 'eac3', 'eac3-joc', 'aac', 'mp3', 'opus'],
      audioClassification: 'verified_hires',
      atmosVerified: false,
      eac3Support: 'joc',
      enabledByDefault: false,
      notes: 'Self-hosted user library. Preserves direct E-AC-3 / E-AC-3 JOC streams via ?static=true passthrough.',
    };
  }

  protected async doSearch(query: string, _quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const base = this.baseUrl();
    const url = new URL('/Items', base);
    url.searchParams.set('searchTerm', query);
    url.searchParams.set('IncludeItemTypes', 'Audio');
    url.searchParams.set('Recursive', 'true');
    url.searchParams.set('Fields', 'MediaSources,MediaStreams,RunTimeTicks,Album,Artists');
    url.searchParams.set('Limit', '25');

    const data = await this.getJson<JsonRecord>(url.toString(), this.authHeaders(), this.config.allowPrivateProviders);
    const items = Array.isArray(data.Items) ? data.Items : [];
    const tracks = items.filter(isRecord).map(item => this.mapItem(item, base)).filter((t): t is QobuzTrack => t !== null);
    if (atmos.trim().toLowerCase() === 'true') {
      return tracks.filter(t => t.atmos === true || t.audioModes?.includes('DOLBY_ATMOS'));
    }
    return tracks;
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    const base = this.baseUrl();
    const infoUrl = new URL(`/Items/${encodeURIComponent(id)}`, base);
    infoUrl.searchParams.set('Fields', 'MediaSources,MediaStreams');
    const item = await this.getJson<JsonRecord>(infoUrl.toString(), this.authHeaders(), this.config.allowPrivateProviders);
    const streamMeta = extractJellyfinAudioStream(item);

    const streamUrl = new URL(`/Audio/${encodeURIComponent(id)}/stream`, base);
    streamUrl.searchParams.set('static', 'true');
    streamUrl.searchParams.set('api_key', this.config.jellyfinApiKey ?? '');

    return {
      url: streamUrl.toString(),
      format: streamMeta.codec ?? 'flac',
      quality,
      codec: streamMeta.codec,
      container: streamMeta.container,
      sampleRate: streamMeta.sampleRate,
      bitDepth: streamMeta.bitDepth,
      channels: streamMeta.channels,
      bitrate: streamMeta.bitrate,
      audioMode: streamMeta.isAtmos ? 'DOLBY_ATMOS' : undefined,
      audioModes: streamMeta.isAtmos ? ['DOLBY_ATMOS'] : undefined,
      atmos: streamMeta.isAtmos ? true : undefined,
      manifest: 'none',
      encrypted: false,
    };
  }

  private baseUrl(): string {
    if (!this.config.jellyfinBaseUrl) throw new UpstreamError(503, 'JELLYFIN_BASE_URL is not configured');
    return this.config.jellyfinBaseUrl.replace(/\/+$/, '');
  }

  private authHeaders(): Record<string, string> {
    return { 'X-Emby-Token': this.config.jellyfinApiKey ?? '' };
  }

  private mapItem(item: JsonRecord, base: string): QobuzTrack | null {
    const id = typeof item.Id === 'string' ? item.Id : undefined;
    const title = typeof item.Name === 'string' ? item.Name.trim() : '';
    if (!id || !title) return null;
    const artists = Array.isArray(item.Artists) ? item.Artists.filter((a): a is string => typeof a === 'string') : [];
    const meta = extractJellyfinAudioStream(item);
    const ticks = typeof item.RunTimeTicks === 'number' ? item.RunTimeTicks : undefined;
    return {
      upstreamId: id,
      title,
      artist: artists[0] ?? (typeof item.AlbumArtist === 'string' ? item.AlbumArtist : undefined),
      album: typeof item.Album === 'string' ? item.Album : undefined,
      duration: ticks ? Math.round(ticks / 10_000_000) : undefined,
      artworkURL: `${base}/Items/${encodeURIComponent(id)}/Images/Primary`,
      format: meta.codec ?? 'flac',
      audioQuality: meta.isAtmos ? 'DOLBY_ATMOS' : meta.bitDepth && meta.bitDepth >= 24 ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
      audioModes: meta.isAtmos ? ['DOLBY_ATMOS'] : ['STEREO'],
      atmos: meta.isAtmos ? true : undefined,
    };
  }
}

function extractJellyfinAudioStream(item: JsonRecord): {
  codec?: string;
  container?: string;
  sampleRate?: number;
  bitDepth?: number;
  channels?: number;
  bitrate?: number;
  isAtmos: boolean;
} {
  const sources = Array.isArray(item.MediaSources) ? item.MediaSources.filter(isRecord) : [];
  const firstSource = sources[0];
  const streams = Array.isArray(firstSource?.MediaStreams)
    ? firstSource.MediaStreams.filter(isRecord)
    : Array.isArray(item.MediaStreams)
      ? item.MediaStreams.filter(isRecord)
      : [];
  const audio = streams.find(s => s.Type === 'Audio');
  const codec = typeof audio?.Codec === 'string' ? audio.Codec.toLowerCase() : undefined;
  const profile = typeof audio?.Profile === 'string' ? audio.Profile.toLowerCase() : '';
  const title = typeof audio?.DisplayTitle === 'string' ? audio.DisplayTitle.toLowerCase() : '';
  const isAtmos = (codec === 'eac3' || codec === 'ec-3' || codec === 'truehd') && (profile.includes('atmos') || profile.includes('joc') || title.includes('atmos'));
  return {
    codec: codec === 'ec-3' ? 'eac3' : codec,
    container: typeof firstSource?.Container === 'string' ? firstSource.Container.toLowerCase() : undefined,
    sampleRate: typeof audio?.SampleRate === 'number' ? audio.SampleRate : undefined,
    bitDepth: typeof audio?.BitDepth === 'number' ? audio.BitDepth : undefined,
    channels: typeof audio?.Channels === 'number' ? audio.Channels : undefined,
    bitrate: typeof audio?.BitRate === 'number' ? Math.round(audio.BitRate / 1000) : undefined,
    isAtmos,
  };
}
