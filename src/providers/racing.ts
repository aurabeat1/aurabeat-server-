import type { QobuzProvider, QobuzStream, QobuzTrack, Quality } from '../types.js';

export interface DynamicSource {
  id: string;
  name: string;
  type?: 'built-in' | 'remote-addon';
  baseUrl?: string;
  enabled?: boolean;
  atmosSelectionSupported?: boolean;
  forwardsAtmosQuery?: boolean;
  provider: QobuzProvider;
  healthStatus?: string;
  lastLatencyMs?: number;
}

export type Source =
  | DynamicSource
  | {
    name: string;
    provider: QobuzProvider;
    id?: string;
    enabled?: boolean;
    type?: string;
    baseUrl?: string;
    atmosSelectionSupported?: boolean;
    forwardsAtmosQuery?: boolean;
  };

function normalizeAtmosChoice(atmos: string): 'auto' | 'true' | 'false' {
  const norm = atmos.trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'only' || norm === 'require' || norm === 'atmos') return 'true';
  if (norm === 'false' || norm === '0' || norm === 'off' || norm === 'none') return 'false';
  return 'auto';
}

function trackHasAtmosHint(track: QobuzTrack): boolean {
  if (track.audio?.atmosVerified) return true;
  if (track.atmos === true) return true;
  if (Array.isArray(track.audioModes) && track.audioModes.some(m => /atmos|spatial|joc/i.test(m))) return true;
  return false;
}

export class RacingProvider implements QobuzProvider {
  private sources: DynamicSource[];

  constructor(initialSources: Source[]) {
    this.sources = initialSources.map(s => ({
      id: s.id ?? s.name,
      name: s.name,
      type: (s as any).type ?? 'built-in',
      baseUrl: (s as any).baseUrl,
      enabled: s.enabled !== false,
      atmosSelectionSupported: (s as any).atmosSelectionSupported ?? false,
      forwardsAtmosQuery: (s as any).forwardsAtmosQuery ?? ((s as any).type === 'remote-addon'),
      provider: s.provider,
      healthStatus: (s as any).healthStatus ?? 'operational',
      lastLatencyMs: (s as any).lastLatencyMs,
    }));
  }

  addSource(source: DynamicSource): void {
    const normalized: DynamicSource = {
      ...source,
      atmosSelectionSupported: source.atmosSelectionSupported ?? false,
      forwardsAtmosQuery: source.forwardsAtmosQuery ?? (source.type === 'remote-addon'),
    };
    const existingIndex = this.sources.findIndex(s => s.id === normalized.id);
    if (existingIndex >= 0) {
      this.sources[existingIndex] = { ...this.sources[existingIndex], ...normalized };
    } else {
      this.sources.push(normalized);
    }
  }

  removeSource(id: string): boolean {
    const initialLen = this.sources.length;
    this.sources = this.sources.filter(s => s.id !== id);
    return this.sources.length < initialLen;
  }

  setSourceEnabled(id: string, enabled: boolean): boolean {
    const source = this.sources.find(s => s.id === id);
    if (!source) return false;
    source.enabled = enabled;
    return true;
  }

  getSources(): DynamicSource[] {
    return [...this.sources];
  }

  getSourceByTrackId(trackId: string): DynamicSource | undefined {
    const separator = trackId.indexOf(':');
    if (separator <= 0) return undefined;
    const sourceName = trackId.slice(0, separator);
    return this.sources.find(c => c.id === sourceName || c.name === sourceName);
  }

  async search(query: string, quality: Quality, atmos: string): Promise<QobuzTrack[]> {
    const activeSources = this.sources.filter(s => s.enabled !== false);
    if (activeSources.length === 0) return [];

    const mode = normalizeAtmosChoice(atmos);
    const hasAtmosCandidateSource = activeSources.some(s => s.atmosSelectionSupported || s.forwardsAtmosQuery);

    // When atmos=true, only query sources that forward/support Atmos; never silently return stereo FLAC as Atmos.
    if (mode === 'true') {
      const candidates = activeSources.filter(s => s.atmosSelectionSupported || s.forwardsAtmosQuery);
      if (candidates.length === 0) return [];

      const settled = await Promise.allSettled(
        candidates.map(async source => ({
          source,
          tracks: await source.provider.search(query, quality, 'true'),
        })),
      );

      let anySuccess = false;
      let lastError: unknown;
      const atmosMatches: QobuzTrack[] = [];
      const supportedSourceTracks: QobuzTrack[] = [];

      for (const item of settled) {
        if (item.status === 'rejected') {
          lastError = item.reason;
          continue;
        }
        anySuccess = true;
        const { source, tracks } = item.value;
        const prefixed = tracks.map(t => ({ ...t, upstreamId: `${source.id}:${t.upstreamId}` }));
        for (const t of prefixed) {
          if (trackHasAtmosHint(t)) atmosMatches.push(t);
          else if (source.atmosSelectionSupported) supportedSourceTracks.push(t);
        }
      }

      if (!anySuccess && lastError !== undefined) throw lastError;
      if (atmosMatches.length > 0) return atmosMatches;
      return supportedSourceTracks;
    }

    // When atmos=auto and an Atmos-forwarding source is registered, collect all sources so verified/Atmos-labeled
    // tracks can be preferred without losing lossless fallback. When no Atmos source exists, keep fast-racing.
    if (mode === 'auto' && hasAtmosCandidateSource) {
      const settled = await Promise.allSettled(
        activeSources.map(async source => ({
          source,
          tracks: await source.provider.search(query, quality, 'auto'),
        })),
      );
      let anySuccess = false;
      let lastError: unknown;
      const atmosMatches: QobuzTrack[] = [];
      const losslessFallback: QobuzTrack[] = [];
      for (const item of settled) {
        if (item.status === 'rejected') {
          lastError = item.reason;
          continue;
        }
        anySuccess = true;
        const { source, tracks } = item.value;
        for (const t of tracks) {
          const prefixed = { ...t, upstreamId: `${source.id}:${t.upstreamId}` };
          if (trackHasAtmosHint(prefixed)) atmosMatches.push(prefixed);
          else losslessFallback.push(prefixed);
        }
      }
      if (!anySuccess && lastError !== undefined) throw lastError;
      return atmosMatches.length > 0 ? [...atmosMatches, ...losslessFallback] : losslessFallback;
    }

    // Standard fast-race path (atmos=auto with lossless-only sources, or atmos=false)
    return new Promise((resolve, reject) => {
      let pending = activeSources.length;
      let anySuccess = false;
      let lastError: unknown;
      let settled = false;

      for (const source of activeSources) {
        source.provider.search(query, quality, mode).then(tracks => {
          if (settled) return;
          anySuccess = true;
          const filtered = mode === 'false' ? tracks.filter(t => !trackHasAtmosHint(t)) : tracks;
          const usable = filtered.length > 0 ? filtered : tracks;
          if (usable.length > 0) {
            settled = true;
            resolve(usable.map(track => ({ ...track, upstreamId: `${source.id}:${track.upstreamId}` })));
            return;
          }
          pending -= 1;
          if (pending === 0) {
            settled = true;
            resolve([]);
          }
        }).catch(error => {
          if (settled) return;
          lastError = error;
          pending -= 1;
          if (pending === 0) {
            settled = true;
            if (anySuccess) {
              resolve([]);
            } else {
              reject(lastError);
            }
          }
        });
      }
    });
  }

  async getStream(trackId: string, quality: Quality, atmos: string): Promise<QobuzStream | null> {
    const mode = normalizeAtmosChoice(atmos);
    const separator = trackId.indexOf(':');
    if (separator > 0) {
      const sourceName = trackId.slice(0, separator);
      const upstreamId = trackId.slice(separator + 1);
      const source = this.sources.find(candidate => candidate.id === sourceName || candidate.name === sourceName);
      if (!source || source.enabled === false) {
        return null;
      }
      // Do NOT cross-query another provider with this provider's scoped track ID
      return source.provider.getStream(upstreamId, quality, mode);
    }

    // Only unprefixed legacy IDs fall back across enabled providers
    const active = this.sources.filter(s => s.enabled !== false);
    const ordered = mode === 'true'
      ? active.filter(s => s.atmosSelectionSupported || s.forwardsAtmosQuery)
      : active;
    for (const source of ordered) {
      try {
        const stream = await source.provider.getStream(trackId, quality, mode);
        if (stream) return stream;
      } catch {
        // Continue fallback attempts
      }
    }
    return null;
  }
}

export function createRacingProvider(
  qobuzdl: QobuzProvider,
  lastbabe: QobuzProvider,
  monochrome?: QobuzProvider,
  deezer?: QobuzProvider,
  eljohnzc?: QobuzProvider,
  instable?: QobuzProvider,
): RacingProvider {
  const sources: DynamicSource[] = [
    { id: 'lastbabe', name: 'LastBabe Source', provider: lastbabe, enabled: true, atmosSelectionSupported: false, forwardsAtmosQuery: false },
    { id: 'qobuzdl', name: 'Legacy Source', provider: qobuzdl, enabled: true, atmosSelectionSupported: false, forwardsAtmosQuery: false },
  ];
  if (deezer) sources.unshift({ id: 'deezer', name: 'Deezer Fallback', provider: deezer, enabled: true, atmosSelectionSupported: false, forwardsAtmosQuery: true });
  if (monochrome) sources.unshift({ id: 'monochrome', name: 'Monochrome Lossless Core', provider: monochrome, enabled: true, atmosSelectionSupported: false, forwardsAtmosQuery: false });
  if (eljohnzc) sources.unshift({ id: 'eljohnzc', name: 'Lossless Alternate', provider: eljohnzc, enabled: true, atmosSelectionSupported: false, forwardsAtmosQuery: true });
  if (instable) sources.unshift({ id: 'instable', name: 'Arcod Lossless', provider: instable, enabled: true, atmosSelectionSupported: false, forwardsAtmosQuery: false });
  return new RacingProvider(sources);
}
