import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OpenJocDecoderAdapter,
  getServerAudioCapabilities,
  parseOpenJocInspectJson,
} from '../src/audio/index.js';
import { loadConfig } from '../src/config.js';

function createTempFixtureFile(name: string, content: Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurabeat-openjoc-test-'));
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

test('OpenJOC adapter falls back gracefully when disabled or binary missing', async () => {
  const tmpFile = createTempFixtureFile('sample.ec3', Buffer.from([0x0b, 0x77, 0x00, 0x10]));
  try {
    const disabled = new OpenJocDecoderAdapter({ enabled: false, binaryPath: process.execPath });
    const res1 = await disabled.inspectFile(tmpFile);
    assert.equal(res1.ok, false);
    assert.equal(res1.fallbackToPassthrough, true);
    assert.match(res1.reason ?? '', /disabled/i);

    const missingBin = new OpenJocDecoderAdapter({
      enabled: true,
      binaryPath: path.join(os.tmpdir(), 'nonexistent-openjoc-binary-12345'),
    });
    const res2 = await missingBin.inspectFile(tmpFile);
    assert.equal(res2.ok, false);
    assert.equal(res2.fallbackToPassthrough, true);
    assert.match(res2.reason ?? '', /does not exist/i);
  } finally {
    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
  }
});

test('OpenJOC adapter validates input paths and rejects invalid/relative paths', async () => {
  const adapter = new OpenJocDecoderAdapter({
    enabled: true,
    binaryPath: process.execPath,
  });

  const relRes = await adapter.inspectFile('relative/path.ec3');
  assert.equal(relRes.ok, false);
  assert.equal(relRes.fallbackToPassthrough, true);

  const nullRes = await adapter.inspectFile('/tmp/bad\0file.ec3');
  assert.equal(nullRes.ok, false);
  assert.equal(nullRes.fallbackToPassthrough, true);

  const emptyFile = createTempFixtureFile('empty.ec3', Buffer.alloc(0));
  try {
    const emptyRes = await adapter.inspectFile(emptyFile);
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.fallbackToPassthrough, true);
    assert.match(emptyRes.reason ?? '', /empty/i);
  } finally {
    fs.rmSync(path.dirname(emptyFile), { recursive: true, force: true });
  }
});

test('OpenJOC adapter parses valid inspector JSON, handles timeouts, process errors, and unsupported formats', async () => {
  const tmpFile = createTempFixtureFile('sample.ec3', Buffer.from([0x0b, 0x77, 0x00, 0x10]));
  try {
    // 1. Simulated available OpenJOC binary returning inspect JSON
    const successAdapter = new OpenJocDecoderAdapter({
      enabled: true,
      binaryPath: process.execPath,
      execFileImpl: ((_file: string, _args: readonly string[], _opts: any, cb: any) => {
        cb(
          null,
          JSON.stringify({
            input: { format: 'E-AC-3 JOC', duration_s: 12.5, sample_rate_hz: 48000 },
            joc: { present: true, profile: '5.X' },
          }),
          '',
        );
        return { on: () => {} } as any;
      }) as any,
    });
    const okRes = await successAdapter.inspectFile(tmpFile);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.fallbackToPassthrough, false);
    assert.equal(okRes.codec, 'eac3-joc');
    assert.equal(okRes.joc?.present, true);
    assert.equal(okRes.joc?.verified, true);
    assert.equal(okRes.joc?.profile, '5.X');
    assert.equal(okRes.sampleRate, 48000);

    // 2. Unsupported format reported by OpenJOC
    const unsupported = parseOpenJocInspectJson({ input: { format: 'FLAC' }, joc: { present: false } });
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.fallbackToPassthrough, true);

    // 3. Process failure / non-zero exit
    const failAdapter = new OpenJocDecoderAdapter({
      enabled: true,
      binaryPath: process.execPath,
      execFileImpl: ((_file: string, _args: readonly string[], _opts: any, cb: any) => {
        cb(new Error('Command failed with exit code 1'), '', 'invalid bitstream');
        return { on: () => {} } as any;
      }) as any,
    });
    const failRes = await failAdapter.inspectFile(tmpFile);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.fallbackToPassthrough, true);
    assert.match(failRes.reason ?? '', /invalid bitstream/);

    // 4. Timeout handling
    const timeoutAdapter = new OpenJocDecoderAdapter({
      enabled: true,
      binaryPath: process.execPath,
      timeoutMs: 1000,
      execFileImpl: ((_file: string, _args: readonly string[], _opts: any, cb: any) => {
        const err = Object.assign(new Error('ETIMEDOUT'), { killed: true });
        cb(err, '', '');
        return { on: () => {} } as any;
      }) as any,
    });
    const timeoutRes = await timeoutAdapter.inspectFile(tmpFile);
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.fallbackToPassthrough, true);
  } finally {
    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
  }
});

test('getServerAudioCapabilities accurately reports non-certified server state', async () => {
  const cfg = loadConfig();
  const caps = await getServerAudioCapabilities(cfg);
  assert.equal(caps.dolbyCertified, false);
  assert.equal(caps.capabilities.detection.distinguishesEac3FromJoc, true);
  assert.equal(caps.capabilities.passthrough.preservesOriginalBytes, true);
  assert.equal(caps.capabilities.passthrough.rangeRequests, true);
  assert.equal(caps.openJoc.available, false);
  assert.equal(caps.capabilities.decoding.supported, false);
});
