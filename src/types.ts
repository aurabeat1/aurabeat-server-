import type { AudioMetadataSummary } from './audio/audio-types.js';

export type Quality = 'LOSSLESS' | 'HIGH' | 'LOW';

export interface QobuzTrack {
  upstreamId: string;
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
  artworkURL?: string;
  format?: string;
  audioQuality?: string;
  audioModes?: string[];
  atmos?: boolean;
  audio?: AudioMetadataSummary;
}

export interface QobuzStream {
  url: string;
  format?: string;
  quality?: string;
  codec?: string;
  container?: string;
  manifest?: 'none' | 'hls' | 'dash';
  encrypted?: boolean;
  sampleRate?: number;
  bitDepth?: number;
  channels?: number;
  bitrate?: number;
  duration?: number;
  audioMode?: string;
  audioModes?: string[];
  atmos?: boolean;
  audio?: AudioMetadataSummary;
}

export type AudioClassificationTier =
  | 'verified_dolby_atmos'
  | 'verified_eac3_joc'
  | 'verified_eac3_standard'
  | 'verified_lossless'
  | 'verified_hires'
  | 'standard_only'
  | 'unverified';

export interface ProviderCapabilities {
  id: string;
  name: string;
  category: 'commercial-direct' | 'public-archive' | 'public-cc' | 'public-radio' | 'decentralized' | 'self-hosted' | 'public-proxy' | 'test-vector';
  repository?: string;
  license: string;
  authRequired: boolean;
  authType?: 'none' | 'api-key' | 'oauth' | 'user-token' | 'server-key';
  supportsSearch: boolean;
  supportsAlbums?: boolean;
  supportsArtists?: boolean;
  supportsPlaylists?: boolean;
  supportsStreaming: boolean;
  supportedFormats: string[];
  audioClassification: AudioClassificationTier;
  atmosVerified: boolean;
  eac3Support: 'joc' | 'standard' | 'none' | 'unverified';
  enabledByDefault: boolean;
  notes?: string;
}

export interface ProviderHealth {
  ok: boolean;
  latencyMs: number;
  status: 'operational' | 'degraded' | 'offline' | 'unconfigured';
  error?: string;
  checkedAt: number;
}

export interface QobuzProvider {
  search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]>;
  getStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null>;
  getCapabilities?(): ProviderCapabilities;
  healthCheck?(): Promise<ProviderHealth>;
}

export interface PublicTrack extends Omit<QobuzTrack, 'upstreamId'> {
  id: string;
}
