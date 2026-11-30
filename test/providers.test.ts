import test from 'node:test';
import assert from 'node:assert/strict';
import { RacingProvider } from '../src/providers/racing.js';
import { RemoteAddonProvider } from '../src/providers/remote-addon.js';
import { UpstreamError } from '../src/providers/http.js';
import type { QobuzProvider, QobuzTrack, QobuzStream, Quality } from '../src/types.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig();

test('RacingProvider returns first successful tracks', async () => {
  const slowProvider: QobuzProvider = {
    async search() {
      await new Promise(r => setTimeout(r, 100));
      return [{ upstreamId: 'slow-1', title: 'Slow Song' }];
    },
    async getStream() { return null; },
  };

  const fastProvider: QobuzProvider = {
    async search() {
      return [{ upstreamId: 'fast-1', title: 'Fast Song' }];
    },
    async getStream() { return null; },
  };

  const racing = new RacingProvider([
    { name: 'slow', provider: slowProvider },
    { name: 'fast', provider: fastProvider },
  ]);

  const results = await racing.search('query', 'LOSSLESS', 'auto');
  assert.equal(results.length, 1);
  assert.equal(results[0].upstreamId, 'fast:fast-1');
  assert.equal(results[0].title, 'Fast Song');
});

test('RacingProvider tolerates failing providers and returns surviving results', async () => {
  const failingProvider: QobuzProvider = {
    async search() { throw new UpstreamError(502, 'Failing source down'); },
    async getStream() { return null; },
  };

  const goodProvider: QobuzProvider = {
    async search() {
      await new Promise(r => setTimeout(r, 20));
      return [{ upstreamId: 'good-1', title: 'Good Song' }];
    },
    async getStream() { return null; },
  };

  const racing = new RacingProvider([
    { name: 'fail', provider: failingProvider },
    { name: 'good', provider: goodProvider },
  ]);

  const results = await racing.search('query', 'LOSSLESS', 'auto');
  assert.equal(results.length, 1);
  assert.equal(results[0].upstreamId, 'good:good-1');
});

test('RacingProvider returns empty list when a provider cleanly finds no tracks', async () => {
  const emptyProvider: QobuzProvider = {
    async search() { return []; },
    async getStream() { return null; },
  };

  const failingProvider: QobuzProvider = {
    async search() {
      await new Promise(r => setTimeout(r, 20));
      throw new UpstreamError(502, 'Outage');
    },
    async getStream() { return null; },
  };

  const racing = new RacingProvider([
    { name: 'empty', provider: emptyProvider },
    { name: 'fail', provider: failingProvider },
  ]);

  const results = await racing.search('unknown-song-xyz', 'LOSSLESS', 'auto');
  assert.deepEqual(results, []);
});

test('RacingProvider routes getStream using source prefix', async () => {
  const providerA: QobuzProvider = {
    async search() { return []; },
    async getStream(id) {
      if (id === 'track-a') return { url: 'https://cdn.example/a.flac', format: 'flac', manifest: 'none' };
      return null;
    },
  };

  const racing = new RacingProvider([
    { name: 'srcA', provider: providerA },
  ]);

  const stream = await racing.getStream('srcA:track-a', 'LOSSLESS', 'auto');
  assert.ok(stream);
  assert.equal(stream.url, 'https://cdn.example/a.flac');
});

test('Provider metadata mapping preserves genuine fields and keeps upstream Atmos hints unverified', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes('/search')) {
      return new Response(JSON.stringify({
        tracks: [{
          id: 't1',
          title: 'Spatial Demo',
          artist: 'Artist',
          format: 'eac3',
          audioQuality: 'ATMOS',
          audioModes: ['dolby_atmos'],
          atmos: true,
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      url: 'https://cdn.example/stream.m4a',
      format: 'm4a',
      codec: 'eac3-joc',
      container: 'mp4',
      sampleRate: 48000,
      channels: 6,
      bitrate: 768000,
      duration: 215,
      audioMode: 'Dolby Atmos',
      atmos: true,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    const remote = new RemoteAddonProvider(config, 'https://remote.example');
    const tracks = await remote.search('Spatial Demo', 'LOSSLESS', 'auto');
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].atmos, true);
    assert.deepEqual(tracks[0].audioModes, ['dolby_atmos']);

    const stream = await remote.getStream('t1', 'LOSSLESS', 'auto');
    assert.ok(stream);
    assert.equal(stream.codec, 'eac3-joc');
    assert.equal(stream.container, 'mp4');
    assert.equal(stream.sampleRate, 48000);
    assert.equal(stream.channels, 6);
    assert.equal(stream.bitrate, 768000);
    assert.equal(stream.duration, 215);
    assert.equal(stream.atmos, true);

    // streamResponse must keep unverified upstream hints separated from verified Atmos
    const { streamResponse } = await import('../src/normalize.js');
    const normalized = streamResponse(stream, 'LOSSLESS');
    assert.ok(normalized.audio);
    assert.equal(normalized.audio.atmosVerified, false);
    assert.equal(normalized.audio.atmos, false);
    assert.equal(normalized.audio.upstreamAtmosHint, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('RacingProvider prioritizes Atmos-capable sources when atmos=true without breaking atmos=auto', async () => {
  const fastLossless: QobuzProvider = {
    async search() {
      return [{ upstreamId: 'fl-1', title: 'Lossless Track', format: 'flac', audioQuality: 'LOSSLESS' }];
    },
    async getStream() {
      return { url: 'https://cdn.example/lossless.flac', format: 'flac', manifest: 'none' };
    },
  };

  let receivedAtmosParam: string | undefined;
  const slowerAtmosSource: QobuzProvider = {
    async search(_q, _qual, atmos) {
      receivedAtmosParam = atmos;
      await new Promise(r => setTimeout(r, 30));
      return [{
        upstreamId: 'at-1',
        title: 'Atmos Track',
        format: 'eac3',
        audioModes: ['dolby_atmos'],
        atmos: true,
      }];
    },
    async getStream(_id, _qual, atmos) {
      receivedAtmosParam = atmos;
      return { url: 'https://cdn.example/atmos.m4a', format: 'm4a', codec: 'eac3-joc', atmos: true, manifest: 'none' };
    },
  };

  const racing = new RacingProvider([
    { id: 'instable', name: 'Fast Lossless', provider: fastLossless, atmosSelectionSupported: false },
    { id: 'remote', name: 'Atmos Remote', provider: slowerAtmosSource, atmosSelectionSupported: true },
  ]);

  // auto mode prefers Atmos when available and falls back to lossless when unavailable
  const autoTracks = await racing.search('Song', 'LOSSLESS', 'auto');
  assert.equal(autoTracks[0].upstreamId, 'remote:at-1');
  assert.equal(autoTracks[1].upstreamId, 'instable:fl-1');

  // explicit atmos mode prefers Atmos-capable source and forwards atmos parameter
  const atmosTracks = await racing.search('Song', 'LOSSLESS', 'true');
  assert.equal(receivedAtmosParam, 'true');
  assert.equal(atmosTracks[0].upstreamId, 'remote:at-1');
  assert.equal(atmosTracks[0].atmos, true);

  // atmos=false selects non-Atmos rendition
  const nonAtmosTracks = await racing.search('Song', 'LOSSLESS', 'false');
  assert.equal(nonAtmosTracks[0].upstreamId, 'instable:fl-1');

  // auto mode with lossless-only sources keeps fast lossless fallback
  const losslessRacing = new RacingProvider([
    { id: 'instable', name: 'Fast Lossless', provider: fastLossless, atmosSelectionSupported: false },
  ]);
  const losslessAuto = await losslessRacing.search('Song', 'LOSSLESS', 'auto');
  assert.equal(losslessAuto[0].upstreamId, 'instable:fl-1');
});

test('RacingProvider does not cross-query a different provider with a source-prefixed trackId', async () => {
  let monochromeCalled = false;
  const instableStub: QobuzProvider = {
    async search() { return []; },
    async getStream() { return null; },
  };
  const monochromeStub: QobuzProvider = {
    async search() { return []; },
    async getStream() {
      monochromeCalled = true;
      return { url: 'https://cdn.example/wrong-song.flac', format: 'flac', manifest: 'none' };
    },
  };
  const racing = new RacingProvider([
    { id: 'instable', name: 'Instable', provider: instableStub, atmosSelectionSupported: false },
    { id: 'monochrome', name: 'Monochrome', provider: monochromeStub, atmosSelectionSupported: false },
  ]);

  const result = await racing.getStream('instable:44900294', 'LOSSLESS', 'auto');
  assert.equal(result, null);
  assert.equal(monochromeCalled, false);
});

test('RacingProvider search with atmos=true returns empty list when no Atmos source exists', async () => {
  const losslessOnly: QobuzProvider = {
    async search() { return [{ upstreamId: '1', title: 'Stereo Song', format: 'flac' }]; },
    async getStream() { return null; },
  };
  const racing = new RacingProvider([
    { id: 'instable', name: 'Instable', provider: losslessOnly, atmosSelectionSupported: false, forwardsAtmosQuery: false },
  ]);

  const atmosTracks = await racing.search('Stereo Song', 'LOSSLESS', 'true');
  assert.deepEqual(atmosTracks, []);
});

test('RemoteAddonProvider, HttpQobuzProvider, and QobuzDlProvider handle 404, 503, 401/403 auth, and malformed JSON', async () => {
  const { HttpQobuzProvider } = await import('../src/providers/http.js');
  const { QobuzDlProvider } = await import('../src/providers/qobuzdl.js');
  const originalFetch = globalThis.fetch;

  try {
    // 1. 404 Not Found
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'Not found' }), { status: 404 })) as typeof fetch;
    const remote = new RemoteAddonProvider(config, 'https://remote.example');
    await assert.rejects(
      () => remote.search('test', 'LOSSLESS', 'auto'),
      (err: any) => err instanceof UpstreamError && err.status === 404,
    );

    // 2. 503 Service Unavailable
    globalThis.fetch = (async () => new Response('App unavailable', { status: 503 })) as typeof fetch;
    await assert.rejects(
      () => remote.search('test', 'LOSSLESS', 'auto'),
      (err: any) => err instanceof UpstreamError && (err.status === 502 || err.status === 503),
    );

    // 3. 401 Auth failure on HttpQobuzProvider & RemoteAddonProvider & QobuzDlProvider
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })) as typeof fetch;
    const httpProv = new HttpQobuzProvider({
      ...config,
      apiBaseUrl: 'https://provider.example',
      searchPath: '/search',
      streamPath: '/stream/{id}',
      apiToken: 'secret-token',
    });
    await assert.rejects(
      () => httpProv.search('test', 'LOSSLESS', 'auto'),
      (err: any) => err instanceof UpstreamError && err.status === 502 && /authentication/i.test(err.message),
    );
    await assert.rejects(
      () => remote.search('test', 'LOSSLESS', 'auto'),
      (err: any) => err instanceof UpstreamError && err.status === 502 && /authentication/i.test(err.message),
    );

    globalThis.fetch = (async () => new Response(JSON.stringify({ success: false, error: 'Request failed with status code 401' }), { status: 400 })) as typeof fetch;
    const qobuzdl = new QobuzDlProvider(config);
    await assert.rejects(
      () => qobuzdl.search('test', 'LOSSLESS', 'auto'),
      (err: any) => err instanceof UpstreamError && err.status === 502,
    );

    // 4. Malformed JSON
    globalThis.fetch = (async () => new Response('{not-json', { status: 200 })) as typeof fetch;
    await assert.rejects(
      () => remote.search('test', 'LOSSLESS', 'auto'),
      (err: any) => err instanceof UpstreamError && err.status === 502,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('RacingProvider unprefixed fallback resolves across enabled providers cleanly', async () => {
  const emptyProv: QobuzProvider = {
    async search() { return []; },
    async getStream() { return null; },
  };
  const fallbackProv: QobuzProvider = {
    async search() { return []; },
    async getStream(id) {
      return id === 'legacy-1' ? { url: 'https://cdn.example/legacy.flac', format: 'flac', manifest: 'none' } : null;
    },
  };
  const racing = new RacingProvider([
    { id: 'empty', name: 'Empty', provider: emptyProv },
    { id: 'fallback', name: 'Fallback', provider: fallbackProv },
  ]);
  const res = await racing.getStream('legacy-1', 'LOSSLESS', 'auto');
  assert.ok(res);
  assert.equal(res.url, 'https://cdn.example/legacy.flac');
});

test('HttpQobuzProvider forwards atmos parameter and strips untrusted atmosVerified claims', async () => {
  const { HttpQobuzProvider } = await import('../src/providers/http.js');
  const originalFetch = globalThis.fetch;
  let seenAtmos = '';
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    seenAtmos = u.searchParams.get('atmos') ?? '';
    return new Response(JSON.stringify({
      url: 'https://cdn.example/track.m4a',
      codec: 'eac3-joc',
      atmos: true,
      audio: { codec: 'eac3-joc', atmos: true, atmosVerified: true },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    const httpProv = new HttpQobuzProvider({
      ...config,
      apiBaseUrl: 'https://provider.example',
      searchPath: '/search',
      streamPath: '/stream/{id}',
    });
    const stream = await httpProv.getStream('123', 'LOSSLESS', 'only');
    assert.equal(seenAtmos, 'only');
    assert.ok(stream);
    assert.equal(stream.audio, undefined);
    assert.equal(stream.atmos, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
