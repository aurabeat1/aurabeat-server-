import { createHash, randomBytes } from 'node:crypto';
import type { PublicTrack, QobuzStream } from './types.js';

export type PlayQualityTier = 'dolby_atmos' | 'hires_24bit' | 'lossless_16bit' | 'high_320';

export interface PlayTrackMeta {
  upstreamId: string;
  title: string;
  artist?: string;
  album?: string;
  artworkURL?: string;
}

export interface TrackPlaySummary {
  id: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string;
  plays: number;
  listeners: number;
  quality: Partial<Record<PlayQualityTier, number>>;
  lastSeen: number;
}

export interface RecentPlayEntry {
  title: string;
  artist: string;
  album: string;
  artwork?: string;
  qualityTier: PlayQualityTier;
  qualityLabel: string;
  provider: string;
  playedAt: number;
}

export interface PlaysSnapshot {
  tier: PlayQualityTier | 'all';
  totalPlays: number;
  uniqueTracks: number;
  qualityMix: Record<PlayQualityTier, number>;
  byProvider: Record<string, number>;
  topTracks: TrackPlaySummary[];
  recent: RecentPlayEntry[];
}

const QUALITY_LABELS: Record<PlayQualityTier, string> = {
  dolby_atmos: 'Dolby Atmos',
  hires_24bit: '24-bit Hi-Res',
  lossless_16bit: 'CD Lossless',
  high_320: 'High 320 kbps',
};

const MAX_META = 2000;
const MAX_TRACKS = 500;
const MAX_RECENT = 100;
const MAX_LISTENERS_PER_TRACK = 200;

interface InternalTrackRecord {
  id: string;
  title: string;
  artist: string;
  album: string;
  artwork?: string;
  plays: number;
  listeners: Set<string>;
  quality: Partial<Record<PlayQualityTier, number>>;
  firstSeen: number;
  lastSeen: number;
}

export class PlayLedger {
  private readonly salt = randomBytes(32).toString('hex');
  private readonly metaByUpstreamId = new Map<string, PlayTrackMeta>();
  private readonly tracks = new Map<string, InternalTrackRecord>();
  private readonly recent: RecentPlayEntry[] = [];
  private totalPlays = 0;
  private readonly playsByProvider = new Map<string, number>();
  private readonly qualityMix: Record<PlayQualityTier, number> = {
    dolby_atmos: 0,
    hires_24bit: 0,
    lossless_16bit: 0,
    high_320: 0,
  };

  rememberTracks(tracks: Array<{ upstreamId: string; title: string; artist?: string; album?: string; artworkURL?: string }>): void {
    for (const track of tracks) {
      if (!track.upstreamId || !track.title) continue;
      if (this.metaByUpstreamId.size >= MAX_META) {
        const oldestKey = this.metaByUpstreamId.keys().next().value;
        if (oldestKey) this.metaByUpstreamId.delete(oldestKey);
      }
      this.metaByUpstreamId.set(track.upstreamId, {
        upstreamId: track.upstreamId,
        title: track.title,
        artist: track.artist,
        album: track.album,
        artworkURL: track.artworkURL,
      });
    }
  }

  recordPlay(input: {
    upstreamId: string;
    provider: string;
    stream: QobuzStream;
    clientIp?: string;
  }): void {
    const meta = this.metaByUpstreamId.get(input.upstreamId);
    const tier = classifyQualityTier(input.stream);
    const nowSec = Math.floor(Date.now() / 1000);
    const minuteRounded = nowSec - (nowSec % 60);
    const clientHash = this.hashClient(input.clientIp ?? 'anonymous');

    this.totalPlays += 1;
    this.qualityMix[tier] += 1;
    this.playsByProvider.set(input.provider, (this.playsByProvider.get(input.provider) ?? 0) + 1);

    const title = meta?.title ?? `Track ${input.upstreamId.split(':').pop() ?? input.upstreamId}`;
    const artist = meta?.artist ?? input.provider;
    const album = meta?.album ?? '';
    const artwork = meta?.artworkURL;

    let entry = this.tracks.get(input.upstreamId);
    if (!entry) {
      if (this.tracks.size >= MAX_TRACKS) {
        let lowestKey: string | undefined;
        let lowestPlays = Infinity;
        for (const [k, v] of this.tracks.entries()) {
          if (v.plays < lowestPlays) {
            lowestPlays = v.plays;
            lowestKey = k;
          }
        }
        if (lowestKey) this.tracks.delete(lowestKey);
      }
      entry = {
        id: input.upstreamId,
        title,
        artist,
        album,
        artwork,
        plays: 0,
        listeners: new Set(),
        quality: {},
        firstSeen: minuteRounded,
        lastSeen: minuteRounded,
      };
      this.tracks.set(input.upstreamId, entry);
    }

    entry.plays += 1;
    entry.lastSeen = minuteRounded;
    entry.quality[tier] = (entry.quality[tier] ?? 0) + 1;
    if (entry.listeners.size < MAX_LISTENERS_PER_TRACK) {
      entry.listeners.add(clientHash);
    }

    this.recent.unshift({
      title: entry.title,
      artist: entry.artist,
      album: entry.album,
      artwork: entry.artwork,
      qualityTier: tier,
      qualityLabel: QUALITY_LABELS[tier],
      provider: input.provider,
      playedAt: minuteRounded * 1000,
    });
    if (this.recent.length > MAX_RECENT) {
      this.recent.length = MAX_RECENT;
    }
  }

  snapshot(limit = 25, tier?: string, query?: string): PlaysSnapshot {
    const validTiers = new Set<PlayQualityTier>(['dolby_atmos', 'hires_24bit', 'lossless_16bit', 'high_320']);
    const normalizedTier = tier && validTiers.has(tier as PlayQualityTier) ? (tier as PlayQualityTier) : 'all';
    const q = (query ?? '').trim().toLowerCase();

    const matchesQuery = (title: string, artist: string, album: string): boolean =>
      !q || title.toLowerCase().includes(q) || artist.toLowerCase().includes(q) || album.toLowerCase().includes(q);

    const topTracks = [...this.tracks.values()]
      .filter(t => (normalizedTier === 'all' || (t.quality[normalizedTier] ?? 0) > 0) && matchesQuery(t.title, t.artist, t.album))
      .sort((a, b) => (b.plays - a.plays) || (b.listeners.size - a.listeners.size) || (a.firstSeen - b.firstSeen))
      .slice(0, limit)
      .map(t => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        artwork: t.artwork,
        plays: normalizedTier === 'all' ? t.plays : (t.quality[normalizedTier] ?? 0),
        listeners: t.listeners.size,
        quality: t.quality,
        lastSeen: t.lastSeen * 1000,
      }));

    const recent = this.recent
      .filter(r => (normalizedTier === 'all' || r.qualityTier === normalizedTier) && matchesQuery(r.title, r.artist, r.album))
      .slice(0, limit);

    return {
      tier: normalizedTier,
      totalPlays: this.totalPlays,
      uniqueTracks: this.tracks.size,
      qualityMix: { ...this.qualityMix },
      byProvider: Object.fromEntries(this.playsByProvider.entries()),
      topTracks,
      recent,
    };
  }

  private hashClient(subject: string): string {
    return createHash('sha256').update(`${this.salt}:${subject}`).digest('hex').slice(0, 12);
  }
}

export function classifyQualityTier(stream: QobuzStream): PlayQualityTier {
  if (stream.audio?.atmosVerified || stream.atmos === true || stream.codec === 'eac3' || stream.codec === 'ac4') {
    return 'dolby_atmos';
  }
  const fmt = (stream.format ?? stream.codec ?? '').toLowerCase();
  if (fmt === 'mp3' || fmt === 'aac' || fmt === 'm4a') {
    return 'high_320';
  }
  if ((stream.bitDepth ?? 0) >= 24 || (stream.sampleRate ?? 0) > 48_000 || /hi-?res|^27$|^7$/i.test(stream.quality ?? '')) {
    return 'hires_24bit';
  }
  return 'lossless_16bit';
}

export function normalizeRememberedTrack(raw: PublicTrack, upstreamId: string): PlayTrackMeta {
  return {
    upstreamId,
    title: raw.title,
    artist: raw.artist,
    album: raw.album,
    artworkURL: raw.artworkURL,
  };
}
