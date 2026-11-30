import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Fastify from 'fastify';
import { AudioInspector, streamPassthrough } from '../src/audio/index.js';
import type { QobuzStream } from '../src/types.js';

function startMockUpstream(payload: Buffer, options?: { contentType?: string; contentLengthOverride?: string; statusCode?: number }) {
  const server = http.createServer((req, res) => {
    if (options?.statusCode && options.statusCode >= 400) {
      res.writeHead(options.statusCode, { 'Content-Type': 'text/plain' });
      res.end('upstream error');
      return;
    }

    const range = req.headers.range;
    if (range && /^bytes=(\d+)-(\d*)$/i.test(range)) {
      const m = /^bytes=(\d+)-(\d*)$/i.exec(range)!;
      const start = parseInt(m[1], 10);
      const end = m[2] ? Math.min(parseInt(m[2], 10), payload.length - 1) : payload.length - 1;
      const slice = payload.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Type': options?.contentType ?? 'audio/eac3',
        'Content-Range': `bytes ${start}-${end}/${payload.length}`,
        'Content-Length': options?.contentLengthOverride ?? String(slice.length),
        'Accept-Ranges': 'bytes',
      });
      res.end(slice);
      return;
    }

    const headers: Record<string, string> = {
      'Accept-Ranges': 'bytes',
    };
    if (options?.contentType !== undefined) headers['Content-Type'] = options.contentType;
    if (options?.contentLengthOverride !== undefined) {
      headers['Content-Length'] = options.contentLengthOverride;
    } else {
      headers['Content-Length'] = String(payload.length);
    }
    res.writeHead(200, headers);
    res.end(payload);
  });

  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}/audio.ec3`,
        close: () => new Promise<void>(r => server.close(() => r())),
      });
    });
  });
}

function buildValidJocEmdfBytes(): Uint8Array {
  const bits: number[] = [];
  const push = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i -= 1) bits.push((v >> i) & 1);
  };
  push(0, 2); push(0, 3); // version=0, key_id=0
  push(14, 5); // payload_id=14 (JOC)
  push(0, 1); push(0, 1); push(0, 1); // smploffste, duratione, groupide
  push(1, 1); push(0, 8); // codecdatae=1, codecdata=0
  push(0, 1); push(1, 1); push(0, 1); push(0, 1); // discard=0, aligned=1, dup=0,0
  push(0, 5); push(0, 2); // priority=0, proc_allowed=0
  push(2, 8); push(0, 1); push(0xaa, 8); push(0xbb, 8); // size=2, data
  push(0, 5); // end payload_id=0
  push(1, 2); push(0, 2); push(0, 8); // primary protection 1 byte
  while (bits.length % 8 !== 0) bits.push(0);
  const body = Buffer.alloc(bits.length / 8);
  for (let i = 0; i < body.length; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i * 8 + j];
    body[i] = b;
  }
  const out = Buffer.alloc(4 + body.length);
  out[0] = 0x58; out[1] = 0x38;
  out[2] = (body.length >> 8) & 0xff; out[3] = body.length & 0xff;
  body.copy(out, 4);
  return out;
}

test('passthrough preserves exact upstream bytes and MIME type without transcoding', async () => {
  // Valid synthetic E-AC-3 frame with Annex H EMDF JOC payload (id=14)
  const payload = Buffer.alloc(128);
  payload[0] = 0x0b; payload[1] = 0x77;
  payload[2] = 0x00; payload[3] = 0x1f;
  payload[4] = 0x3f; payload[5] = 0x87;
  Buffer.from(buildValidJocEmdfBytes()).copy(payload, 16);
  for (let i = 32; i < payload.length; i += 1) payload[i] = i & 0xff;

  const upstream = await startMockUpstream(payload, { contentType: 'audio/eac3' });
  const app = Fastify();
  const inspector = new AudioInspector();
  let detectedCodec: string | undefined;
  let detectedAtmos: boolean | undefined;

  app.get('/audio', async (request, reply) => {
    const stream: QobuzStream = { url: upstream.url, format: 'eac3', codec: 'eac3' };
    const body = await streamPassthrough({
      request,
      reply,
      stream,
      detectionEnabled: true,
      passthroughEnabled: true,
      inspector,
      onMetadataDetected: meta => {
        detectedCodec = meta.codec;
        detectedAtmos = meta.atmosVerified;
      },
    });
    return reply.send(body);
  });

  try {
    const res = await app.inject({ method: 'GET', url: '/audio' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'audio/eac3');
    assert.equal(res.headers['accept-ranges'], 'bytes');
    assert.equal(res.headers['x-aurabeat-audio-passthrough'], '1');
    assert.deepEqual(res.rawPayload, payload);
    assert.equal(detectedCodec, 'eac3-joc');
    assert.equal(detectedAtmos, true);
  } finally {
    await app.close();
    await upstream.close();
  }
});

test('passthrough supports HTTP Range requests and 206 Partial Content', async () => {
  const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  const upstream = await startMockUpstream(payload, { contentType: 'audio/flac' });
  const app = Fastify();

  app.get('/audio', async (request, reply) => {
    const stream: QobuzStream = { url: upstream.url, format: 'flac' };
    const body = await streamPassthrough({ request, reply, stream });
    return reply.send(body);
  });

  try {
    const res = await app.inject({
      method: 'GET',
      url: '/audio',
      headers: { range: 'bytes=10-19' },
    });
    assert.equal(res.statusCode, 206);
    assert.equal(res.headers['content-range'], `bytes 10-19/${payload.length}`);
    assert.equal(res.headers['content-length'], '10');
    assert.equal(res.payload, 'ABCDEFGHIJ');
  } finally {
    await app.close();
    await upstream.close();
  }
});

test('passthrough omits invalid Content-Length headers and handles upstream errors', async () => {
  const payload = Buffer.from('hello-audio-bytes');
  const upstreamError = await startMockUpstream(payload, { statusCode: 503 });
  const app = Fastify();

  app.get('/bad-len', async (request, reply) => {
    const body = await streamPassthrough({
      request,
      reply,
      stream: { url: 'https://cdn.example/song.mp3', format: 'mp3' },
      fetchImpl: async () => {
        const h = new Headers({
          'content-type': 'audio/mpeg',
          'content-length': 'invalid-len',
        });
        return new Response(payload, { status: 200, headers: h });
      },
    });
    return reply.send(body);
  });

  app.get('/err', async (request, reply) => {
    const body = await streamPassthrough({
      request,
      reply,
      stream: { url: upstreamError.url, format: 'flac' },
    });
    return reply.send(body);
  });

  try {
    const res1 = await app.inject({ method: 'GET', url: '/bad-len' });
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.headers['content-type'], 'audio/mpeg');
    assert.equal(res1.headers['content-length'], undefined);
    assert.deepEqual(res1.rawPayload, payload);

    const res2 = await app.inject({ method: 'GET', url: '/err' });
    assert.equal(res2.statusCode, 404);
  } finally {
    await app.close();
    await upstreamError.close();
  }
});

test('passthrough aborts upstream fetch on client disconnect', async () => {
  let upstreamAborted = false;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/flac' });
    res.write(Buffer.from('fLaC'));
    res.on('close', () => {
      upstreamAborted = true;
    });
  });

  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address() as { port: number };
  const app = Fastify();

  app.get('/audio', async (request, reply) => {
    const body = await streamPassthrough({
      request,
      reply,
      stream: { url: `http://127.0.0.1:${addr.port}/stream.flac`, format: 'flac' },
    });
    return reply.send(body);
  });

  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    await new Promise<void>((resolve) => {
      const req = http.get(`${address}/audio`, (res) => {
        res.once('data', () => {
          req.destroy();
          setTimeout(resolve, 100);
        });
      });
      req.on('error', () => {});
    });
    assert.equal(upstreamAborted, true);
  } finally {
    await app.close();
    await new Promise<void>(r => server.close(() => r()));
  }
});

test('AudioInspector reuses cached results, handles non-Range upstreams, timeouts, and invalid URLs', async () => {
  const flacPrefix = Buffer.from([
    0x66, 0x4c, 0x61, 0x43, 0x80, 0x00, 0x00, 0x22,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0x2e, 0xe0, 0x03, 0x70, // 192kHz, 2ch, 24-bit
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  const inspector = new AudioInspector(60_000, 50);

  // 1. Cache reuse & concurrent deduplication
  let fetchCalls = 0;
  const mockFetch: typeof fetch = async () => {
    fetchCalls += 1;
    await new Promise(r => setTimeout(r, 10));
    return new Response(flacPrefix, {
      status: 206,
      headers: { 'content-type': 'audio/flac', 'accept-ranges': 'bytes' },
    });
  };

  const [r1, r2] = await Promise.all([
    inspector.inspectRemoteStream({ url: 'https://cdn.example/track1.flac', fetchImpl: mockFetch }),
    inspector.inspectRemoteStream({ url: 'https://cdn.example/track1.flac', fetchImpl: mockFetch }),
  ]);
  const r3 = await inspector.inspectRemoteStream({ url: 'https://cdn.example/track1.flac', fetchImpl: mockFetch });
  assert.equal(fetchCalls, 1);
  assert.equal(r1.metadata.codec, 'flac');
  assert.equal(r1.metadata.sampleRate, 192000);
  assert.equal(r1.metadata.bitDepth, 24);
  assert.equal(r2.metadata.codec, 'flac');
  assert.equal(r3.metadata.codec, 'flac');

  // 2. Non-Range upstream returning 416 falls back to bounded prefix read without Range
  let rangeAttempted = 0;
  let fallbackUsed = 0;
  const nonRangeFetch: typeof fetch = async (_url, init) => {
    const headers = init?.headers as Record<string, string> | undefined;
    if (headers?.Range) {
      rangeAttempted += 1;
      return new Response('range not supported', { status: 416 });
    }
    fallbackUsed += 1;
    return new Response(flacPrefix, { status: 200, headers: { 'content-type': 'audio/flac' } });
  };
  const nonRangeRes = await inspector.inspectRemoteStream({
    url: 'https://cdn.example/non-range.flac',
    fetchImpl: nonRangeFetch,
  });
  assert.equal(rangeAttempted, 1);
  assert.equal(fallbackUsed, 1);
  assert.equal(nonRangeRes.metadata.codec, 'flac');
  assert.equal(nonRangeRes.metadata.sampleRate, 192000);
  assert.equal(nonRangeRes.metadata.bitDepth, 24);
  assert.ok(nonRangeRes.warnings.some(w => /416/i.test(w)));

  // 3. Inspection timeout & invalid URL
  const timeoutRes = await inspector.inspectRemoteStream({
    url: 'https://cdn.example/slow.flac',
    timeoutMs: 250,
    fetchImpl: async (_url, init) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => {
        rej(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    }),
  });
  assert.equal(timeoutRes.bytesInspected, 0);
  assert.ok(timeoutRes.warnings.some(w => /timed out/i.test(w)));

  const invalidRes = await inspector.inspectRemoteStream({ url: 'ftp://bad.example/file.flac' });
  assert.equal(invalidRes.bytesInspected, 0);
  assert.ok(invalidRes.warnings.some(w => /protocol/i.test(w)));
});

test('passthrough does not poison AudioInspector cache on tiny Range probes (bytes=0-1)', async () => {
  const payload = Buffer.from('fLaC\x80\x00\x00\x22' + '\x00'.repeat(40));
  const upstream = await startMockUpstream(payload, { contentType: 'audio/flac' });
  const app = Fastify();
  const inspector = new AudioInspector();

  app.get('/audio', async (request, reply) => {
    const body = await streamPassthrough({
      request,
      reply,
      stream: { url: upstream.url, format: 'flac' },
      inspector,
      detectionEnabled: true,
      onMetadataDetected: (_meta, inspection) => {
        inspector.setCached(upstream.url, inspection);
      },
    });
    return reply.send(body);
  });

  try {
    const probeRes = await app.inject({
      method: 'GET',
      url: '/audio',
      headers: { range: 'bytes=0-1' },
    });
    assert.equal(probeRes.statusCode, 206);
    assert.equal(probeRes.payload, 'fL');
    // 2-byte Range probe must NOT poison the inspection cache with incomplete codec='unknown'
    assert.equal(inspector.getCached(upstream.url), undefined);
  } finally {
    await app.close();
    await upstream.close();
  }
});
