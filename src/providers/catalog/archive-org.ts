import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId, isRecord, isSafeHttpsUrl, type JsonRecord } from '../universal-adapter.js';

/**
 * Internet Archive Audio (Live Music Archive / etree / Public Domain Audio).
 * Uses public Advanced Search & Metadata JSON APIs (no API key required).
 */
export class ArchiveOrgProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'archive-org',
      name: 'Internet Archive Audio',
      category: 'public-archive',
      repository: 'https://archive.org/services/docs/api/',
      license: 'Public Domain / Creative Commons / Taper-Friendly',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsAlbums: true,
      supportsArtists: true,
      supportsStreaming: true,
      supportedFormats: ['flac', 'ogg', 'mp3', 'wav'],
      audioClassification: 'verified_lossless',
      atmosVerified: false,
      eac3Support: 'none',
      enabledByDefault: true,
      notes: 'Supports 16/24-bit FLAC from Live Music Archive (etree) and public domain audio.',
    };
  }

  protected async doSearch(query: string): Promise<QobuzTrack[]> {
    const url = new URL('https://archive.org/advancedsearch.php');
    url.searchParams.set('q', `(${query}) AND mediatype:(audio OR etree) AND NOT access-restricted-item:true AND NOT collection:(inlibrary OR printdisabled)`);
    url.searchParams.append('fl[]', 'identifier');
    url.searchParams.append('fl[]', 'title');
    url.searchParams.append('fl[]', 'creator');
    url.searchParams.append('rows', '20');
    url.searchParams.set('output', 'json');

    const data = await this.getJson<JsonRecord>(url.toString());
    const response = isRecord(data.response) ? data.response : undefined;
    const docs = Array.isArray(response?.docs) ? response.docs.filter(isRecord) : [];
    return docs.flatMap((doc): QobuzTrack[] => {
      const id = typeof doc.identifier === 'string' ? doc.identifier.trim() : '';
      const title = typeof doc.title === 'string' ? doc.title.trim() : '';
      if (!id || !title || !/^[A-Za-z0-9._-]+$/.test(id)) return [];
      const creator = Array.isArray(doc.creator)
        ? String(doc.creator[0] ?? '')
        : typeof doc.creator === 'string'
          ? doc.creator
          : undefined;
      return [{
        upstreamId: id,
        title,
        artist: creator?.trim() || undefined,
        artworkURL: `https://archive.org/services/img/${encodeURIComponent(id)}`,
        format: 'flac',
        audioQuality: 'LOSSLESS',
      }];
    });
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return null;
    const meta = await this.getJson<JsonRecord>(`https://archive.org/metadata/${encodeURIComponent(id)}`);
    const files = Array.isArray(meta.files) ? meta.files.filter(isRecord) : [];
    const preferFlac = quality === 'LOSSLESS';

    const audioFiles = files.filter(f => {
      if (f.private === 'true' || f.private === true) return false;
      const name = typeof f.name === 'string' ? f.name.toLowerCase() : '';
      return /\.(flac|mp3|ogg|wav)$/i.test(name);
    });
    if (audioFiles.length === 0) return null;

    const chosen =
      (preferFlac ? audioFiles.find(f => String(f.name).toLowerCase().endsWith('.flac')) : undefined) ??
      audioFiles.find(f => String(f.name).toLowerCase().endsWith('.mp3')) ??
      audioFiles[0];

    const fileName = typeof chosen?.name === 'string' ? chosen.name : '';
    if (!fileName) return null;
    const streamUrl = `https://archive.org/download/${encodeURIComponent(id)}/${fileName.split('/').map(encodeURIComponent).join('/')}`;
    if (!isSafeHttpsUrl(streamUrl)) return null;

    const ext = fileName.split('.').pop()?.toLowerCase() ?? 'mp3';
    return {
      url: streamUrl,
      format: ext,
      quality: ext === 'flac' ? 'LOSSLESS' : quality,
      codec: ext === 'flac' ? 'flac' : ext === 'ogg' ? 'vorbis' : ext,
      manifest: 'none',
      encrypted: false,
    };
  }
}
