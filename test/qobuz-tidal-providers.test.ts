import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createProvider, createSourceProvider } from '../src/providers/index.js';
import { QobuzDirectProvider } from '../src/providers/qobuz-direct.js';
import { TidalProvider } from '../src/providers/tidal.js';
import { RacingProvider } from '../src/providers/racing.js';
import { app } from '../src/server.js';

const baseConfig = loadConfig();

test('createProvider registers qobuz and tidal disabled when unconfigured, enabled when configured', () => {
  const unconfigured = createProvider({
    ...baseConfig,
    provider: 'multi',
    qobuzAppSecret: undefined,
    qobuzUserAuthToken: undefined,
    tidalAccessToken: undefined,
    tidalRefreshToken: undefined,
  }) as RacingProvider;

  const sourcesUnconf = unconfigured.getSources();
  const qUnconf = sourcesUnconf.find(s => s.id === 'qobuz');
  const tUnconf = sourcesUnconf.find(s => s.id === 'tidal');
  assert.ok(qUnconf);
  assert.ok(tUnconf);
  assert.equal(qUnconf.enabled, false);
  assert.equal(tUnconf.enabled, false);
  assert.equal(tUnconf.atmosSelectionSupported, true);

  const configured = createProvider({
    ...baseConfig,
    provider: 'multi',
    qobuzAppSecret: 'secret123',
    qobuzUserAuthToken: 'token123',
    tidalAccessToken: 'tidal-access-123',
  }) as RacingProvider;

  const sourcesConf = configured.getSources();
  assert.equal(sourcesConf.find(s => s.id === 'qobuz')?.enabled, true);
  assert.equal(sourcesConf.find(s => s.id === 'tidal')?.enabled, true);
});

test('createSourceProvider returns QobuzDirectProvider and TidalProvider', () => {
  const q = createSourceProvider(baseConfig, 'qobuz');
  const t = createSourceProvider(baseConfig, 'tidal');
  assert.ok(q instanceof QobuzDirectProvider);
  assert.ok(t instanceof TidalProvider);
});

test('QobuzDirectProvider searches, signs getFileUrl with MD5, rejects samples, and labels quality honestly', async () => {
  const provider = new QobuzDirectProvider({
    ...baseConfig,
    qobuzAppId: '312369995',
    qobuzAppSecret: 'my-app-secret',
    qobuzUserAuthToken: 'my-user-token',
  });

  const originalFetch = globalThis.fetch;
  let capturedSig = '';
  let capturedTs = '';

  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/track/search')) {
      return new Response(JSON.stringify({
        tracks: {
          items: [
            {
              id: 987654,
              title: 'Time',
              version: '2011 Remaster',
              duration: 413,
              streamable: true,
              hires_streamable: true,
              maximum_bit_depth: 24,
              maximum_sampling_rate: 192,
              performer: { name: 'Pink Floyd' },
              album: {
                title: 'The Dark Side of the Moon',
                image: { large: 'https://static.qobuz.com/images/covers/dsotm.jpg' },
              },
            },
          ],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (url.pathname.endsWith('/track/getFileUrl')) {
      capturedTs = url.searchParams.get('request_ts') ?? '';
      capturedSig = url.searchParams.get('request_sig') ?? '';
      const fmt = url.searchParams.get('format_id');
      if (fmt === '27') {
        return new Response(JSON.stringify({
          url: 'https://streaming-qobuz.example.com/24-192.flac',
          format_id: 27,
          mime_type: 'audio/flac',
          bit_depth: 24,
          sampling_rate: 192,
          restrictions: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (fmt === '5') {
        return new Response(JSON.stringify({
          url: 'https://streaming-qobuz.example.com/320.mp3',
          format_id: 5,
          mime_type: 'audio/mpeg',
          bit_depth: 16,
          sampling_rate: 44.1,
          restrictions: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
    }

    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const tracks = await provider.search('Pink Floyd Time', 'LOSSLESS', 'auto');
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].upstreamId, '987654');
    assert.equal(tracks[0].title, 'Time (2011 Remaster)');
    assert.equal(tracks[0].artist, 'Pink Floyd');
    assert.equal(tracks[0].format, 'flac');
    assert.equal(tracks[0].audioQuality, 'HI_RES_LOSSLESS');

    const stream = await provider.getStream('987654', 'LOSSLESS', 'auto');
    assert.ok(stream);
    assert.equal(stream.url, 'https://streaming-qobuz.example.com/24-192.flac');
    assert.equal(stream.format, 'flac');
    assert.equal(stream.bitDepth, 24);
    assert.equal(stream.sampleRate, 192000);
    assert.match(stream.quality ?? '', /Hi-Res · 24-bit \/ 192 kHz/);

    const expectedSig = createHash('md5')
      .update(`trackgetFileUrlformat_id27intentstreamtrack_id987654${capturedTs}my-app-secret`)
      .digest('hex');
    assert.equal(capturedSig, expectedSig);

    const mp3Stream = await provider.getStream('987654', 'HIGH', 'auto');
    assert.ok(mp3Stream);
    assert.equal(mp3Stream.format, 'mp3');
    assert.equal(mp3Stream.codec, 'mp3');
    assert.doesNotMatch(mp3Stream.quality ?? '', /lossless|hi-res/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('QobuzDirectProvider rejects 30-second sample responses', async () => {
  const provider = new QobuzDirectProvider({
    ...baseConfig,
    qobuzAppId: '312369995',
    qobuzAppSecret: 'my-app-secret',
    qobuzUserAuthToken: 'my-user-token',
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    url: 'https://streaming-qobuz.example.com/sample.flac?range=20-30',
    sample: true,
    format_id: 27,
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;

  try {
    await assert.rejects(() => provider.getStream('12345', 'LOSSLESS', 'auto'), /30-second sample/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TidalProvider handles search, BTS Atmos, single-file DASH, and segmented DASH MPD serving', async () => {
  const provider = new TidalProvider({
    ...baseConfig,
    tidalAccessToken: 'tidal-token',
    tidalCountryCode: 'US',
    appBaseUrl: 'https://aurabeat-server.vercel.app',
  });

  const btsAtmosManifest = Buffer.from(JSON.stringify({
    encryptionType: 'NONE',
    codecs: 'ec-3',
    bitrate: 768000,
    urls: ['https://sp-ad-cf.audio.tidal.com/atmos.m4a'],
  })).toString('base64');

  const segmentedMpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">
  <Period>
    <AdaptationSet contentType="audio">
      <Representation id="0" codecs="flac" audioSamplingRate="192000">
        <SegmentTemplate media="seg_$Number$.m4s" initialization="init.m4s"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
  const dashManifestB64 = Buffer.from(segmentedMpd).toString('base64');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/search/tracks')) {
      return new Response(JSON.stringify({
        items: [
          {
            id: 555111,
            title: 'Midnight City',
            duration: 243,
            allowStreaming: true,
            streamReady: true,
            audioQuality: 'HI_RES_LOSSLESS',
            audioModes: ['STEREO', 'DOLBY_ATMOS'],
            mediaMetadata: { tags: ['HIRES_LOSSLESS', 'DOLBY_ATMOS'] },
            artist: { name: 'M83' },
            album: { title: 'Hurry Up', cover: '1111-2222-3333-4444' },
          },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (url.pathname.includes('/playbackinfopostpaywall')) {
      if (url.searchParams.get('audioMode') === 'DOLBY_ATMOS') {
        return new Response(JSON.stringify({
          manifestMimeType: 'application/vnd.tidal.bts',
          manifest: btsAtmosManifest,
          audioQuality: 'LOW',
          audioMode: 'DOLBY_ATMOS',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        manifestMimeType: 'application/dash+xml',
        manifest: dashManifestB64,
        audioQuality: 'HI_RES_LOSSLESS',
        bitDepth: 24,
        sampleRate: 192000,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const tracks = await provider.search('Midnight City', 'LOSSLESS', 'true');
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].upstreamId, '555111');
    assert.equal(tracks[0].atmos, true);
    assert.equal(tracks[0].artworkURL, 'https://resources.tidal.com/images/1111/2222/3333/4444/640x640.jpg');

    const atmosStream = await provider.getStream('555111', 'LOSSLESS', 'true');
    assert.ok(atmosStream);
    assert.equal(atmosStream.codec, 'eac3');
    assert.equal(atmosStream.atmos, true);
    assert.equal(atmosStream.manifest, 'none');

    const hiresDash = await provider.getStream('555111', 'LOSSLESS', 'false');
    assert.ok(hiresDash);
    assert.equal(hiresDash.manifest, 'dash');
    assert.equal(hiresDash.bitDepth, 24);
    assert.equal(hiresDash.sampleRate, 192000);
    assert.match(hiresDash.url, /^https:\/\/aurabeat-server\.vercel\.app\/dash\/[a-f0-9]{32}\.mpd$/);

    const mpdPath = new URL(hiresDash.url).pathname;
    const mpdRes = await app.inject({ method: 'GET', url: mpdPath });
    assert.equal(mpdRes.statusCode, 200);
    assert.match(mpdRes.headers['content-type'] ?? '', /application\/dash\+xml/);
    assert.match(mpdRes.payload, /audioSamplingRate="192000"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Isolated manifests /g and /h return valid BitChord manifests', async () => {
  for (const prefix of ['/g', '/h']) {
    const res = await app.inject({ method: 'GET', url: `${prefix}/manifest.json` });
    assert.equal(res.statusCode, 200);
    const data = JSON.parse(res.payload);
    assert.match(data.id, /^com\.bitchord\.qobuz\./);
    assert.deepEqual(data.resources, ['search', 'stream']);
    assert.equal(data.allowDownloads, 0);
  }
});

test('GET /api/telemetry shows Tidal Direct API (/h) and Qobuz Direct API (/g)', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/telemetry' });
  assert.equal(res.statusCode, 200);
  const data = JSON.parse(res.payload);
  const tidalSource = data.sources.find((s: any) => s.route === '/h');
  const qobuzSource = data.sources.find((s: any) => s.route === '/g');
  assert.ok(tidalSource);
  assert.equal(tidalSource.name, 'Tidal Direct API');
  assert.equal(tidalSource.atmosSelectionSupported, true);
  assert.match(tidalSource.quality, /Dolby Atmos/);
  assert.ok(qobuzSource);
  assert.equal(qobuzSource.name, 'Qobuz Direct API');
});

test('GET / dashboard HTML includes provider list with Tidal Direct API', async () => {
  const res = await app.inject({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 200);
  assert.match(res.payload, /id="dashboard-node-list"/);
  assert.match(res.payload, /Tidal Direct API/);
  assert.match(res.payload, /Qobuz Direct API/);
  const scripts = [...res.payload.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0);
  for (const match of scripts) {
    assert.doesNotThrow(() => new Function(match[1]));
  }
});

test('GET /api/plays returns play ledger snapshot and #page-plays is rendered on /', async () => {
  const pageRes = await app.inject({ method: 'GET', url: '/' });
  assert.equal(pageRes.statusCode, 200);
  assert.match(pageRes.payload, /id="page-plays"/);
  assert.match(pageRes.payload, /id="tab-btn-plays"/);

  const playsRes = await app.inject({ method: 'GET', url: '/api/plays?tier=high_320' });
  assert.equal(playsRes.statusCode, 200);
  const data = JSON.parse(playsRes.payload);
  assert.equal(data.tier, 'high_320');
  assert.equal(typeof data.totalPlays, 'number');
  assert.ok(Array.isArray(data.topTracks));
  assert.ok(Array.isArray(data.recent));
  assert.ok(data.qualityMix);

  const playsRouteRes = await app.inject({ method: 'GET', url: '/plays?tier=high_320' });
  assert.equal(playsRouteRes.statusCode, 200);
  assert.match(playsRouteRes.payload, /plays-tier-filters/);
  assert.match(playsRouteRes.payload, /high_320/);
});
