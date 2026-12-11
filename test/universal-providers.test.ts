import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { isPrivateOrLoopbackHost, validateExternalUrl } from '../src/audio/audio-validation.js';
import { detectAudioFormat } from '../src/audio/format-detector.js';
import { ProviderCircuitBreaker, fetchGuarded } from '../src/providers/universal-adapter.js';
import { createCatalogProviders } from '../src/providers/registry.js';
import { ArchiveOrgProvider } from '../src/providers/catalog/archive-org.js';
import { AudiusProvider } from '../src/providers/catalog/audius.js';
import { RadioBrowserProvider } from '../src/providers/catalog/radio-browser.js';
import { JellyfinProvider } from '../src/providers/catalog/jellyfin.js';
import { AmpacheProvider } from '../src/providers/catalog/ampache.js';
import { AtmosTestVectorsProvider } from '../src/providers/catalog/atmos-test-vectors.js';
import { app } from '../src/server.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('SSRF guard blocks loopback, private RFC1918, link-local metadata, and IPv6 ULA', () => {
  assert.equal(isPrivateOrLoopbackHost('127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackHost('localhost'), true);
  assert.equal(isPrivateOrLoopbackHost('169.254.169.254'), true);
  assert.equal(isPrivateOrLoopbackHost('10.0.0.5'), true);
  assert.equal(isPrivateOrLoopbackHost('172.16.0.1'), true);
  assert.equal(isPrivateOrLoopbackHost('192.168.1.1'), true);
  assert.equal(isPrivateOrLoopbackHost('::1'), true);
  assert.equal(isPrivateOrLoopbackHost('fc00::1'), true);
  assert.equal(isPrivateOrLoopbackHost('archive.org'), false);

  assert.equal(validateExternalUrl('https://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateExternalUrl('http://archive.org/metadata/test').valid, false);
  assert.equal(validateExternalUrl('https://archive.org/metadata/test').valid, true);
});

test('ProviderCircuitBreaker opens after threshold failures and resets on success', () => {
  const breaker = new ProviderCircuitBreaker(3, 1000);
  assert.equal(breaker.isOpen(100), false);
  breaker.recordFailure(100);
  breaker.recordFailure(200);
  assert.equal(breaker.isOpen(250), false);
  breaker.recordFailure(300);
  assert.equal(breaker.isOpen(500), true);
  assert.equal(breaker.isOpen(1300), false); // half-open after cooldown
  breaker.recordSuccess();
  assert.equal(breaker.state, 'closed');
});

test('fetchGuarded rejects unsafe URLs and handles HTTP 429 / invalid JSON', async () => {
  await assert.rejects(
    () => fetchGuarded('https://127.0.0.1/secret', 'json'),
    /Blocked unsafe upstream URL/,
  );

  await assert.rejects(
    () =>
      fetchGuarded('https://example.com/api', 'json', {
        retries: 0,
        fetchImpl: async () => new Response('not-json', { status: 200 }),
      }),
    /invalid JSON/,
  );

  await assert.rejects(
    () =>
      fetchGuarded('https://example.com/api', 'json', {
        retries: 0,
        fetchImpl: async () => new Response('rate limit', { status: 429 }),
      }),
    /HTTP 429/,
  );
});

test('All 27 catalog providers have unique IDs, licenses, and valid classifications', () => {
  const config = loadConfig();
  const entries = createCatalogProviders(config);
  assert.equal(entries.length, 27);

  const ids = new Set(entries.map(e => e.id));
  assert.equal(ids.size, 27);

  for (const entry of entries) {
    assert.ok(entry.capabilities.name.length > 0);
    assert.ok(entry.capabilities.license.length > 0);
    assert.ok(entry.capabilities.supportedFormats.length > 0);
  }
});

test('AmpacheProvider is unconfigured by default', async () => {
  const config = loadConfig();
  const unconfigured = new AmpacheProvider(config);
  assert.equal(unconfigured.isConfigured, false);
});

test('ArchiveOrgProvider, AudiusProvider, and RadioBrowserProvider search and resolve streams cleanly', async () => {
  const config = loadConfig();

  const archive = new ArchiveOrgProvider(config, async (input) => {
    const u = String(input);
    if (u.includes('advancedsearch.php')) {
      return jsonResponse({
        response: { docs: [{ identifier: 'gd1977-05-08', title: 'Live at Barton Hall', creator: ['Grateful Dead'] }] },
      });
    }
    return jsonResponse({ files: [{ name: 'track01.flac' }, { name: 'track01.mp3' }] });
  });
  const arcTracks = await archive.search('Barton Hall', 'LOSSLESS', 'auto');
  assert.equal(arcTracks.length, 1);
  const arcStream = await archive.getStream(arcTracks[0].upstreamId, 'LOSSLESS', 'auto');
  assert.equal(arcStream?.format, 'flac');
  assert.ok(arcStream?.url.startsWith('https://archive.org/download/'));

  const audius = new AudiusProvider(config, async () =>
    jsonResponse({ data: [{ id: 'abc123', title: 'Ambient Pulse', user: { name: 'Artist' }, duration: 180 }] }),
  );
  const audTracks = await audius.search('Ambient', 'HIGH', 'auto');
  assert.equal(audTracks.length, 1);
  const audStream = await audius.getStream(audTracks[0].upstreamId, 'HIGH', 'auto');
  assert.ok(audStream?.url.includes('/v1/tracks/abc123/stream'));

  const radio = new RadioBrowserProvider(config, async () =>
    jsonResponse([{ stationuuid: 'uuid-1', name: 'Lossless FM', url_resolved: 'https://stream.example.org/flac', codec: 'FLAC' }]),
  );
  const radTracks = await radio.search('Lossless', 'LOSSLESS', 'auto');
  assert.equal(radTracks.length, 1);
  const radStream = await radio.getStream(radTracks[0].upstreamId, 'LOSSLESS', 'auto');
  assert.equal(radStream?.url, 'https://stream.example.org/flac');
});

test('JellyfinProvider preserves Atmos/FLAC metadata and AtmosTestVectorsProvider distinguishes JOC vs E-AC-3', async () => {
  const config = {
    ...loadConfig(),
    jellyfinBaseUrl: 'https://jf.example.org',
    jellyfinApiKey: 'test-key',
  };
  const jf = new JellyfinProvider(config, async (input) => {
    const u = String(input);
    if (u.includes('/Items?')) {
      return jsonResponse({
        Items: [{
          Id: 'jf1',
          Name: 'Spatial Track',
          Artists: ['Spatial Artist'],
          MediaSources: [{ Container: 'm4a', MediaStreams: [{ Type: 'Audio', Codec: 'eac3', Profile: 'Dolby Digital Plus + Dolby Atmos', Channels: 6 }] }],
        }],
      });
    }
    return jsonResponse({
      MediaSources: [{ Container: 'm4a', MediaStreams: [{ Type: 'Audio', Codec: 'eac3', Profile: 'Dolby Digital Plus + Dolby Atmos', Channels: 6 }] }],
    });
  });

  const tracks = await jf.search('Spatial', 'LOSSLESS', 'true');
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].atmos, true);
  const stream = await jf.getStream('jf1', 'LOSSLESS', 'true');
  assert.ok(stream?.url.includes('static=true'));
  assert.equal(stream?.codec, 'eac3');

  const vectors = new AtmosTestVectorsProvider(loadConfig());
  const all = await vectors.search('', 'LOSSLESS', 'auto');
  assert.equal(all.length, 3);
  const atmosOnly = await vectors.search('', 'LOSSLESS', 'true');
  assert.equal(atmosOnly.length, 2);
  const nonAtmos = await vectors.search('', 'LOSSLESS', 'false');
  assert.equal(nonAtmos.length, 1);
  assert.equal(nonAtmos[0].upstreamId, 'dashif-eac3-51');
});

test('HLS/DASH JOC manifest signaling is extracted without falsifying bitstream verification', () => {
  const hls = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="eac3",NAME="Atmos",CHANNELS="12/JOC"\n#EXT-X-STREAM-INF:BANDWIDTH=768000,CODECS="ec-3"\nseg.m3u8';
  const hlsRes = detectAudioFormat(Buffer.from(hls, 'utf8'), 'application/vnd.apple.mpegurl');
  assert.equal(hlsRes.codec, 'eac3');
  assert.equal(hlsRes.container, 'hls');
  assert.equal(hlsRes.details?.hlsJocChannels, '12/JOC');

  const dash = '<MPD><AdaptationSet codecs="ec-3"><SupplementalProperty schemeIdUri="tag:dolby.com,2018:dash:EC3_ExtensionType:2018" value="JOC"/><SupplementalProperty schemeIdUri="tag:dolby.com,2018:dash:EC3_ExtensionComplexityIndex:2018" value="16"/></AdaptationSet></MPD>';
  const dashRes = detectAudioFormat(Buffer.from(dash, 'utf8'), 'application/dash+xml');
  assert.equal(dashRes.codec, 'eac3');
  assert.equal(dashRes.container, 'dash');
  assert.equal(dashRes.details?.dashJocSignaled, true);
  assert.equal(dashRes.details?.jocComplexityIndex, 16);
});

test('Server exposes /api/providers/catalog and /p/:id/manifest.json with allowDownloads=0', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/providers/catalog' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.catalogCount, 26);
  assert.equal(body.totalProviders, 34);

  const manifestRes = await app.inject({ method: 'GET', url: '/p/archive-org/manifest.json' });
  assert.equal(manifestRes.statusCode, 200);
  const manifest = manifestRes.json();
  assert.equal(manifest.allowDownloads, 0);
});
