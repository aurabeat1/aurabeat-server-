import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Relisten Live Music Archive API (https://api.relisten.net).
 * Open-source live concert archive (MIT/Open API, no key required).
 */
export class RelistenProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'relisten',
      name: 'Relisten Live Archive',
      category: 'public-archive',
      repository: 'https://github.com/RelistenNet/relisten-api',
      license: 'MIT / Taper-Friendly Live Recordings',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsArtists: true,
      supportsStreaming: true,
      supportedFormats: ['mp3', 'flac'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL('https://api.relisten.net/api/v2/search');
    url.searchParams.set('q', query);
    const data = await this.getJson<JsonRecord>(url.toString());
    const songs = Array.isArray(data.Songs) ? data.Songs.filter(isRecord) : [];
    const results: QobuzTrack[] = [];

    for (const s of songs.slice(0, 15)) {
      const title = typeof s.name === 'string' ? s.name.trim() : '';
      const songSlug = typeof s.slug === 'string' ? s.slug.trim() : '';
      const artistObj = isRecord(s.slim_artist) ? s.slim_artist : undefined;
      const artistSlug = typeof artistObj?.slug === 'string' ? artistObj.slug.trim() : '';
      const artistName = typeof artistObj?.name === 'string' ? artistObj.name.trim() : undefined;
      if (!title || !songSlug || !artistSlug) continue;
      results.push({
        upstreamId: `${artistSlug}/${songSlug}`,
        title,
        artist: artistName,
        format: 'mp3',
        audioQuality: 'HIGH',
      });
    }

    if (results.length === 0) {
      const artists = Array.isArray(data.Artists) ? data.Artists.filter(isRecord) : [];
      for (const a of artists.slice(0, 10)) {
        const slug = typeof a.slug === 'string' ? a.slug.trim() : '';
        const name = typeof a.name === 'string' ? a.name.trim() : '';
        if (!slug || !name) continue;
        results.push({
          upstreamId: `artist:${slug}`,
          title: `${name} — Live Archive`,
          artist: name,
          format: 'mp3',
          audioQuality: 'HIGH',
        });
      }
    }

    return results;
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!id) return null;

    if (id.startsWith('artist:')) {
      const artistSlug = id.slice('artist:'.length);
      if (!/^[a-z0-9-]+$/i.test(artistSlug)) return null;
      const yearsData = await this.getJson<JsonRecord>(`https://api.relisten.net/api/v2/artists/${encodeURIComponent(artistSlug)}/years`);
      const years = Array.isArray(yearsData) ? yearsData : Array.isArray(yearsData.data) ? yearsData.data : [];
      const firstYear = isRecord(years[0]) && typeof years[0].year === 'string' ? years[0].year : undefined;
      if (!firstYear) return null;
      const yearObj = await this.getJson<JsonRecord>(`https://api.relisten.net/api/v2/artists/${encodeURIComponent(artistSlug)}/years/${encodeURIComponent(firstYear)}`);
      const shows = Array.isArray(yearObj.shows) ? yearObj.shows.filter(isRecord) : [];
      const showUuid = typeof shows[0]?.uuid === 'string' ? shows[0].uuid : undefined;
      if (!showUuid) return null;
      return this.resolveShowTrack(showUuid, quality);
    }

    const slash = id.indexOf('/');
    if (slash <= 0) return null;
    const artistSlug = id.slice(0, slash);
    const songSlug = id.slice(slash + 1);
    if (!/^[a-z0-9-]+$/i.test(artistSlug) || !/^[a-z0-9-]+$/i.test(songSlug)) return null;

    const songData = await this.getJson<JsonRecord>(
      `https://api.relisten.net/api/v2/artists/${encodeURIComponent(artistSlug)}/songs/${encodeURIComponent(songSlug)}`,
    );
    const inner = isRecord(songData.data) ? songData.data : songData;
    const shows = Array.isArray(inner.shows) ? inner.shows.filter(isRecord) : [];
    const showUuid = typeof shows[0]?.uuid === 'string' ? shows[0].uuid : undefined;
    if (!showUuid) return null;
    return this.resolveShowTrack(showUuid, quality);
  }

  private async resolveShowTrack(showUuid: string, quality: Quality): Promise<QobuzStream | null> {
    const showData = await this.getJson<JsonRecord>(`https://api.relisten.net/api/v2/shows/${encodeURIComponent(showUuid)}`);
    const inner = isRecord(showData.data) ? showData.data : showData;
    const sources = Array.isArray(inner.sources) ? inner.sources.filter(isRecord) : [];
    for (const src of sources) {
      const sets = Array.isArray(src.sets) ? src.sets.filter(isRecord) : [];
      for (const set of sets) {
        const tracks = Array.isArray(set.tracks) ? set.tracks.filter(isRecord) : [];
        for (const t of tracks) {
          const flacUrl = typeof t.flac_url === 'string' ? t.flac_url : undefined;
          const mp3Url = typeof t.mp3_url === 'string' ? t.mp3_url : undefined;
          const chosen = (quality === 'LOSSLESS' && flacUrl && isSafeHttpsUrl(flacUrl))
            ? flacUrl
            : (mp3Url && isSafeHttpsUrl(mp3Url))
              ? mp3Url
              : undefined;
          if (chosen) {
            return {
              url: chosen,
              format: chosen.toLowerCase().endsWith('.flac') ? 'flac' : 'mp3',
              quality,
              manifest: 'none',
              encrypted: false,
            };
          }
        }
      }
    }
    return null;
  }
}
