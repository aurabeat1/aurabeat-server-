import fs from 'node:fs';
import type { Config } from '../config.js';
import type { AudioInspectorStats } from './audio-inspector.js';
import type { ProviderAtmosCapability, ServerAudioCapabilities } from './audio-types.js';
import { sanitizeExecutablePath } from './audio-validation.js';
import { probeOpenJocBinary, isSupportedOpenJocPlatform, type OpenJocProbeResult } from './decoder-adapter.js';

export const BUILTIN_PROVIDER_ATMOS_CAPABILITIES: readonly ProviderAtmosCapability[] = [
  {
    id: 'instable',
    name: 'Arcod Lossless Source',
    atmosSelectionSupported: false,
    forwardsAtmosQuery: false,
    exposesAudioModesInSearch: false,
    preservesStreamMetadata: true,
    upstreamClaimsAtmos: false,
    upstreamSuppliedAtmosStream: false,
    atmosIndependentlyVerified: false,
    canSupplyAtmos: 'no',
    note: 'Serves Qobuz stereo FLAC/MP3 renditions; upstream API does not offer Dolby Atmos.',
  },
  {
    id: 'monochrome',
    name: 'Monochrome Lossless Core',
    atmosSelectionSupported: false,
    forwardsAtmosQuery: false,
    exposesAudioModesInSearch: false,
    preservesStreamMetadata: false,
    upstreamClaimsAtmos: false,
    upstreamSuppliedAtmosStream: false,
    atmosIndependentlyVerified: false,
    canSupplyAtmos: 'no',
    note: 'Serves FLAC lossless audio; upstream API does not support Dolby Atmos selection.',
  },
  {
    id: 'qobuzdl',
    name: 'Legacy Source (Qobuz-DL)',
    atmosSelectionSupported: false,
    forwardsAtmosQuery: false,
    exposesAudioModesInSearch: false,
    preservesStreamMetadata: false,
    upstreamClaimsAtmos: false,
    upstreamSuppliedAtmosStream: false,
    atmosIndependentlyVerified: false,
    canSupplyAtmos: 'no',
    note: 'Exposes FLAC/MP3 quality IDs only; upstream worker currently returns HTTP 400 (inner 401 auth failure).',
  },
  {
    id: 'lastbabe',
    name: 'LastBabe Source',
    atmosSelectionSupported: false,
    forwardsAtmosQuery: false,
    exposesAudioModesInSearch: true,
    preservesStreamMetadata: true,
    upstreamClaimsAtmos: false,
    upstreamSuppliedAtmosStream: false,
    atmosIndependentlyVerified: false,
    canSupplyAtmos: 'no',
    note: 'Forwards stream metadata if provided by upstream; does not support Atmos query selection.',
  },
  {
    id: 'deezer',
    name: 'Deezer Fallback (Remote Addon)',
    atmosSelectionSupported: false,
    forwardsAtmosQuery: true,
    exposesAudioModesInSearch: true,
    preservesStreamMetadata: true,
    upstreamClaimsAtmos: false,
    upstreamSuppliedAtmosStream: false,
    atmosIndependentlyVerified: false,
    canSupplyAtmos: 'unverified',
    note: 'Configured host exposes /track/?isrc= FLAC endpoint with 0/46 accounts available; /manifest.json and /search return HTTP 404.',
  },
  {
    id: 'eljohnzc',
    name: 'Lossless Alternate (Remote Addon)',
    atmosSelectionSupported: false,
    forwardsAtmosQuery: true,
    exposesAudioModesInSearch: true,
    preservesStreamMetadata: true,
    upstreamClaimsAtmos: false,
    upstreamSuppliedAtmosStream: false,
    atmosIndependentlyVerified: false,
    canSupplyAtmos: 'unverified',
    note: 'Forwards ?atmos= query parameter, but upstream host returned HTTP 503 App unavailable during audit.',
  },
];

let cachedProbe: { path: string; expiresAt: number; result: OpenJocProbeResult } | undefined;

async function getCachedOpenJocProbe(binaryPath: string, timeoutMs: number): Promise<OpenJocProbeResult> {
  if (cachedProbe && cachedProbe.path === binaryPath && cachedProbe.expiresAt > Date.now()) {
    return cachedProbe.result;
  }
  const result = await probeOpenJocBinary(binaryPath, timeoutMs);
  cachedProbe = { path: binaryPath, expiresAt: Date.now() + 30_000, result };
  return result;
}

export interface CapabilitySourceSummary {
  id: string;
  name: string;
  type?: 'built-in' | 'remote-addon';
  enabled?: boolean;
  atmosSelectionSupported?: boolean;
}

/**
 * Report truthful server-side audio detection, passthrough, decoding, rendering,
 * and per-provider Atmos verification capabilities.
 */
export async function getServerAudioCapabilities(
  config: Config,
  activeSources?: CapabilitySourceSummary[],
  inspectorStats?: AudioInspectorStats,
): Promise<ServerAudioCapabilities> {
  const supportedPlatform = isSupportedOpenJocPlatform();
  const configuredPath = sanitizeExecutablePath(config.openJocBinaryPath);

  let available = false;
  let version: string | undefined;
  let reason: string | undefined;

  if (!config.openJocEnabled) {
    reason = 'OPENJOC_ENABLED is false';
  } else if (!supportedPlatform) {
    reason = `Unsupported platform/arch for OpenJOC: ${process.platform}/${process.arch}`;
  } else if (!configuredPath) {
    reason = 'OPENJOC_BINARY_PATH is not configured';
  } else {
    let isRegularFile = false;
    try {
      isRegularFile = fs.statSync(configuredPath).isFile();
    } catch {
      isRegularFile = false;
    }
    if (!isRegularFile) {
      reason = 'Configured OPENJOC_BINARY_PATH does not exist or is not a file';
    } else {
      const probe = await getCachedOpenJocProbe(configuredPath, config.openJocTimeoutMs);
      available = probe.available;
      version = probe.version;
      reason = probe.reason;
    }
  }

  const providers: ProviderAtmosCapability[] = BUILTIN_PROVIDER_ATMOS_CAPABILITIES.map(entry => {
    const live = activeSources?.find(s => s.id === entry.id);
    const runtime = inspectorStats?.bySource[entry.id];
    const verified = runtime?.atmosIndependentlyVerified ?? entry.atmosIndependentlyVerified;
    const claims = runtime?.upstreamClaimsAtmos ?? entry.upstreamClaimsAtmos;
    const supplied = runtime?.upstreamSuppliedAtmosStream ?? entry.upstreamSuppliedAtmosStream;
    return {
      ...entry,
      ...(live ? { enabled: live.enabled !== false } : {}),
      upstreamClaimsAtmos: claims,
      upstreamSuppliedAtmosStream: supplied,
      atmosIndependentlyVerified: verified,
      canSupplyAtmos: verified ? 'verified' : entry.canSupplyAtmos,
    };
  });

  if (config.provider === 'http') {
    const runtime = inspectorStats?.bySource['http'];
    const verified = runtime?.atmosIndependentlyVerified ?? false;
    providers.unshift({
      id: 'http',
      name: 'Configured HTTP Provider',
      enabled: true,
      atmosSelectionSupported: verified,
      forwardsAtmosQuery: true,
      exposesAudioModesInSearch: true,
      preservesStreamMetadata: true,
      upstreamClaimsAtmos: runtime?.upstreamClaimsAtmos ?? false,
      upstreamSuppliedAtmosStream: runtime?.upstreamSuppliedAtmosStream ?? false,
      atmosIndependentlyVerified: verified,
      canSupplyAtmos: verified ? 'verified' : 'unverified',
      note: 'Forwards ?atmos= and optional Bearer token to configured QOBUZ_API_BASE_URL; Atmos depends on upstream.',
    });
  }

  if (activeSources) {
    for (const s of activeSources) {
      if (!providers.some(p => p.id === s.id)) {
        const isRemote = s.type === 'remote-addon';
        const runtime = inspectorStats?.bySource[s.id];
        const verified = runtime?.atmosIndependentlyVerified ?? false;
        const claims = runtime?.upstreamClaimsAtmos ?? false;
        const supplied = runtime?.upstreamSuppliedAtmosStream ?? false;
        providers.push({
          id: s.id,
          name: s.name,
          enabled: s.enabled !== false,
          atmosSelectionSupported: Boolean(s.atmosSelectionSupported),
          forwardsAtmosQuery: isRemote,
          exposesAudioModesInSearch: isRemote,
          preservesStreamMetadata: isRemote,
          upstreamClaimsAtmos: claims,
          upstreamSuppliedAtmosStream: supplied,
          atmosIndependentlyVerified: verified,
          canSupplyAtmos: verified ? 'verified' : isRemote ? 'unverified' : 'no',
          note: isRemote
            ? 'Dynamic remote addon forwards ?atmos= query parameter; Atmos delivery requires upstream support and bitstream verification.'
            : 'Custom built-in provider.',
        });
      }
    }
  }

  const upstreamClaimsAtmos = (inspectorStats?.upstreamHintCount ?? 0) > 0 || providers.some(p => p.upstreamClaimsAtmos);
  const upstreamSuppliedAtmosStream = (inspectorStats?.suppliedAtmosStreamCount ?? 0) > 0 || providers.some(p => p.upstreamSuppliedAtmosStream);
  const atmosIndependentlyVerified = (inspectorStats?.verifiedAtmosCount ?? 0) > 0 || providers.some(p => p.atmosIndependentlyVerified);

  const unsupportedReasons: string[] = [];
  if (!available && reason) {
    unsupportedReasons.push(`OpenJOC decoding/rendering unavailable: ${reason}`);
  }
  if (!atmosIndependentlyVerified) {
    unsupportedReasons.push('No authorized upstream provider in this deployment has supplied an independently verified Dolby Atmos (E-AC-3 JOC) rendition.');
  }
  if (!config.audioAutoInspect) {
    unsupportedReasons.push('Automatic pre-playback inspection is disabled (AUDIO_AUTO_INSPECT=false) to avoid adding RTT delay to lossless playback; pass ?inspect=1, ?atmos=true, or stream /stream/:id/audio to inspect.');
  }

  return {
    detectionEnabled: config.atmosDetectionEnabled,
    passthroughEnabled: config.atmosPassthroughEnabled,
    autoInspectEnabled: config.audioAutoInspect,
    upstreamClaimsAtmos,
    upstreamSuppliedAtmosStream,
    atmosIndependentlyVerified,
    unsupportedReasons,
    verificationModel: {
      independentlyVerifiedVia: ['eac3-emdf-joc', 'isobmff-dec3-joc', ...(available ? ['openjoc-cli'] : [])],
      upstreamHintsAreUnverified: true,
    },
    openJoc: {
      enabled: config.openJocEnabled,
      available,
      supportedPlatform,
      platform: process.platform,
      arch: process.arch,
      binaryPathConfigured: Boolean(configuredPath),
      ...(version ? { version } : {}),
      ...(reason ? { reason } : {}),
    },
    providers,
    capabilities: {
      detection: {
        supported: config.atmosDetectionEnabled,
        codecs: ['eac3-joc', 'eac3', 'ac3', 'truehd', 'flac', 'alac', 'aac', 'mp3', 'wav', 'aiff', 'opus', 'vorbis'],
        containers: ['raw-ec3', 'raw-ac3', 'raw-truehd', 'mp4', 'm4a', 'cmaf', 'dash', 'hls', 'flac', 'wav', 'aiff', 'ogg', 'mpeg', 'aac-adts', 'matroska'],
        distinguishesEac3FromJoc: true,
      },
      passthrough: {
        supported: config.atmosPassthroughEnabled,
        preservesOriginalBytes: true,
        rangeRequests: true,
        zeroTempFiles: true,
      },
      decoding: {
        supported: available,
        codec: available ? 'eac3-joc' : 'none',
        provider: available ? 'openjoc-cli' : 'none',
        note: available
          ? 'Optional OpenJOC E-AC-3 JOC decoding is available for supported carriers; original stream passthrough remains default.'
          : 'Server operates in passthrough + bitstream detection mode; no native Atmos decoder is active.',
      },
      rendering: {
        supported: available,
        provider: available ? 'openjoc-cli' : 'none',
        note: available
          ? 'OpenJOC carrier-local speaker/binaural rendering is available via explicit opt-in; not Dolby-certified and does not recover authored stems.'
          : 'Spatial rendering is performed by the downstream client/AVR over passthrough.',
      },
    },
    dolbyCertified: false,
  };
}
