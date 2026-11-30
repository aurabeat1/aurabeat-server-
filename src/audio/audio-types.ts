export type AudioCodec =
  | 'eac3'
  | 'eac3-joc'
  | 'ac3'
  | 'truehd'
  | 'flac'
  | 'alac'
  | 'aac'
  | 'mp3'
  | 'wav'
  | 'aiff'
  | 'opus'
  | 'vorbis'
  | 'unknown';

export type AudioContainer =
  | 'raw-ec3'
  | 'raw-ac3'
  | 'raw-truehd'
  | 'mp4'
  | 'm4a'
  | 'cmaf'
  | 'dash'
  | 'hls'
  | 'flac'
  | 'wav'
  | 'aiff'
  | 'ogg'
  | 'mpeg'
  | 'aac-adts'
  | 'matroska'
  | 'unknown';

export type AudioEvidenceSource =
  | 'bitstream'
  | 'container-box'
  | 'decoder-inspector'
  | 'upstream-metadata'
  | 'mime'
  | 'unknown';

export interface JocMetadata {
  present: boolean;
  verified: boolean;
  profile?: string;
  complexityIndex?: number;
  objectCount?: number;
  oamdPresent?: boolean;
  emdfPayloadIds?: number[];
  evidenceSource: AudioEvidenceSource;
}

export type DetectionConfidence = 'high' | 'medium' | 'low' | 'none';

export interface AudioMetadataSummary {
  codec: AudioCodec;
  container: AudioContainer;
  sampleRate?: number;
  bitDepth?: number;
  channels?: number;
  channelLayout?: string;
  bitrate?: number;
  duration?: number;
  spatial: boolean;
  atmos: boolean;
  atmosVerified: boolean;
  upstreamAtmosHint?: boolean;
  confidence: DetectionConfidence;
  encrypted?: boolean;
  joc?: JocMetadata;
  passthrough: boolean;
  mimeType?: string;
  sourceFormat?: string;
  evidenceSource: AudioEvidenceSource;
  warnings?: string[];
  rawMetadata?: Record<string, unknown>;
}

export interface FormatDetectionResult {
  codec: AudioCodec;
  container: AudioContainer;
  sampleRate?: number;
  bitDepth?: number;
  channels?: number;
  channelLayout?: string;
  bitrate?: number;
  duration?: number;
  mimeType?: string;
  encrypted?: boolean;
  evidenceSource: AudioEvidenceSource;
  /** Validated E-AC-3 frames found inside buffer (if raw E-AC-3/AC-3). */
  eac3Frames?: Eac3FrameInfo[];
  /** ISO BMFF dec3 box bytes (if MP4/CMAF with ec-3). */
  dec3Payload?: Uint8Array;
  /** ISO BMFF sample entry fourccs discovered (e.g. ec-3, mlpa, fLaC). */
  sampleEntries?: string[];
  warnings?: string[];
  details?: Record<string, unknown>;
}

export interface Eac3FrameInfo {
  offset: number;
  frameSizeBytes: number;
  bsid: number;
  isEac3: boolean;
  streamType?: number;
  substreamId?: number;
  sampleRate: number;
  blocksPerFrame: number;
  acmod: number;
  lfeon: boolean;
  channels: number;
  channelLayout: string;
  rawFrame: Uint8Array;
}

export interface AudioInspectionResult {
  metadata: AudioMetadataSummary;
  bytesInspected: number;
  upstreamStatus?: number;
  upstreamContentType?: string;
  upstreamContentLength?: number;
  acceptRanges?: boolean;
  warnings: string[];
}

export interface ProviderAtmosCapability {
  id: string;
  name: string;
  enabled?: boolean;
  atmosSelectionSupported: boolean;
  forwardsAtmosQuery: boolean;
  exposesAudioModesInSearch: boolean;
  preservesStreamMetadata: boolean;
  upstreamClaimsAtmos: boolean;
  upstreamSuppliedAtmosStream: boolean;
  atmosIndependentlyVerified: boolean;
  canSupplyAtmos: 'verified' | 'unverified' | 'no';
  note: string;
}

export interface ServerAudioCapabilities {
  detectionEnabled: boolean;
  passthroughEnabled: boolean;
  autoInspectEnabled: boolean;
  upstreamClaimsAtmos: boolean;
  upstreamSuppliedAtmosStream: boolean;
  atmosIndependentlyVerified: boolean;
  unsupportedReasons: string[];
  verificationModel: {
    independentlyVerifiedVia: string[];
    upstreamHintsAreUnverified: true;
  };
  openJoc: {
    enabled: boolean;
    available: boolean;
    supportedPlatform: boolean;
    platform: string;
    arch: string;
    binaryPathConfigured: boolean;
    version?: string;
    reason?: string;
  };
  providers?: ProviderAtmosCapability[];
  capabilities: {
    detection: {
      supported: boolean;
      codecs: AudioCodec[];
      containers: AudioContainer[];
      distinguishesEac3FromJoc: boolean;
    };
    passthrough: {
      supported: boolean;
      preservesOriginalBytes: boolean;
      rangeRequests: boolean;
      zeroTempFiles: boolean;
    };
    decoding: {
      supported: boolean;
      codec: 'eac3-joc' | 'none';
      provider: 'openjoc-cli' | 'none';
      note: string;
    };
    rendering: {
      supported: boolean;
      provider: 'openjoc-cli' | 'none';
      note: string;
    };
  };
  dolbyCertified: false;
}
