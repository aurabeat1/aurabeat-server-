import type { Config } from '../../config.js';
import type { ProviderCapabilities, QobuzStream, QobuzTrack, Quality } from '../../types.js';
import { BasePublicProvider, cleanTrackId } from '../universal-adapter.js';

interface TestVectorEntry {
  id: string;
  title: string;
  artist: string;
  url: string;
  manifest: 'hls' | 'dash';
  codec: 'eac3' | 'eac3-joc';
  atmos: boolean;
  channels: number;
  note: string;
}

const PUBLIC_TEST_VECTORS: readonly TestVectorEntry[] = [
  {
    id: 'unfold-atmos-hls',
    title: 'Unfold — Dolby Atmos HLS Test Vector (E-AC-3 JOC)',
    artist: 'Public Spatial Test Vector',
    url: 'https://s3.eu-west-1.wasabisys.com/womb/unfold/atmos-hls.m3u8',
    manifest: 'hls',
    codec: 'eac3-joc',
    atmos: true,
    channels: 12,
    note: 'Public HLS E-AC-3 JOC test manifest referenced in hls.js discussions.',
  },
  {
    id: 'unfold-atmos-dash',
    title: 'Unfold — Dolby Atmos DASH Test Vector (E-AC-3 JOC)',
    artist: 'Public Spatial Test Vector',
    url: 'https://s3.eu-west-1.wasabisys.com/womb/unfold/atmos-dash.mpd',
    manifest: 'dash',
    codec: 'eac3-joc',
    atmos: true,
    channels: 12,
    note: 'Public DASH E-AC-3 JOC test manifest.',
  },
  {
    id: 'dashif-eac3-51',
    title: 'DASH-IF Multi-Channel E-AC-3 5.1 (Non-Atmos)',
    artist: 'DASH Industry Forum',
    url: 'https://dash.akamaized.net/dashif/TestCases/10a/1/Manifest.mpd',
    manifest: 'dash',
    codec: 'eac3',
    atmos: false,
    channels: 6,
    note: 'Standard E-AC-3 5.1 reference stream; must NOT be classified as Dolby Atmos.',
  },
];

/**
 * Public Standards Test Vectors provider for verifying E-AC-3 JOC vs ordinary E-AC-3 detection.
 * Disabled by default in public search; intended for automated diagnostics and QA.
 */
export class AtmosTestVectorsProvider extends BasePublicProvider {
  constructor(config: Config, fetchImpl?: typeof fetch) {
    super(config, fetchImpl);
  }

  getCapabilities(): ProviderCapabilities {
    return {
      id: 'atmos-test-vectors',
      name: 'Public E-AC-3 / Atmos Test Vectors',
      category: 'test-vector',
      repository: 'https://github.com/Dash-Industry-Forum/dash.js',
      license: 'Public Standards Test Vectors',
      authRequired: false,
      authType: 'none',
      supportsSearch: true,
      supportsStreaming: true,
      supportedFormats: ['eac3', 'eac3-joc', 'hls', 'dash'],
      audioClassification: 'verified_eac3_joc',
      atmosVerified: false,
      eac3Support: 'joc',
      enabledByDefault: false,
      notes: 'Diagnostic test-vector source for verifying E-AC-3 JOC vs ordinary E-AC-3 classification.',
    };
  }

  protected async doSearch(query: string, _quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const q = query.trim().toLowerCase();
    const onlyAtmos = atmos.trim().toLowerCase() === 'true';
    const noAtmos = atmos.trim().toLowerCase() === 'false';
    return PUBLIC_TEST_VECTORS.filter(v => {
      if (onlyAtmos && !v.atmos) return false;
      if (noAtmos && v.atmos) return false;
      return !q || v.title.toLowerCase().includes(q) || v.artist.toLowerCase().includes(q) || v.codec.includes(q);
    }).map(v => ({
      upstreamId: v.id,
      title: v.title,
      artist: v.artist,
      format: v.codec,
      audioQuality: v.atmos ? 'DOLBY_ATMOS' : 'EAC3_5_1',
      audioModes: v.atmos ? ['DOLBY_ATMOS'] : ['SURROUND_5_1'],
      atmos: v.atmos ? true : undefined,
    }));
  }

  protected async doGetStream(trackId: string, quality: Quality): Promise<QobuzStream | null> {
    const id = cleanTrackId(trackId);
    const entry = PUBLIC_TEST_VECTORS.find(v => v.id === id);
    if (!entry) return null;
    return {
      url: entry.url,
      format: entry.codec,
      quality,
      codec: entry.codec,
      container: entry.manifest,
      channels: entry.channels,
      audioMode: entry.atmos ? 'DOLBY_ATMOS' : 'SURROUND_5_1',
      audioModes: entry.atmos ? ['DOLBY_ATMOS'] : ['SURROUND_5_1'],
      atmos: entry.atmos,
      manifest: entry.manifest,
      encrypted: false,
    };
  }
}
