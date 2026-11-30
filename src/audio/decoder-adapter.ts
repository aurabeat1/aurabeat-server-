import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { AudioCodec, JocMetadata } from './audio-types.js';
import { isValidLocalInputFilePath, sanitizeExecutablePath } from './audio-validation.js';

export interface OpenJocProbeResult {
  available: boolean;
  version?: string;
  reason?: string;
}

export interface OpenJocInspectResult {
  ok: boolean;
  fallbackToPassthrough: boolean;
  codec?: AudioCodec;
  joc?: JocMetadata;
  sampleRate?: number;
  channels?: number;
  duration?: number;
  rawReport?: Record<string, unknown>;
  reason?: string;
}

export interface OpenJocDecodeResult {
  ok: boolean;
  fallbackToPassthrough: boolean;
  outputPath?: string;
  reason?: string;
}

export interface OpenJocAdapterOptions {
  enabled: boolean;
  binaryPath?: string;
  timeoutMs?: number;
  maxConcurrency?: number;
  maxInputBytes?: number;
  execFileImpl?: typeof execFile;
}

const SUPPORTED_PLATFORMS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['linux', new Set(['x64', 'arm64'])],
  ['win32', new Set(['x64'])],
  ['darwin', new Set(['x64', 'arm64'])],
]);

export function isSupportedOpenJocPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean {
  const arches = SUPPORTED_PLATFORMS.get(platform);
  return arches ? arches.has(arch) : false;
}

export async function probeOpenJocBinary(
  binaryPath: string,
  timeoutMs = 5000,
  execFileImpl: typeof execFile = execFile,
): Promise<OpenJocProbeResult> {
  const safePath = sanitizeExecutablePath(binaryPath);
  if (!safePath) return { available: false, reason: 'invalid binary path' };

  try {
    const stdout = await runSafeExecFile(safePath, ['--version'], timeoutMs, execFileImpl);
    const version = stdout.trim().split(/\r?\n/)[0]?.trim() || 'unknown';
    return { available: true, version };
  } catch (err: any) {
    return {
      available: false,
      reason: err?.message || 'failed to execute OpenJOC binary',
    };
  }
}

/**
 * Isolated optional OpenJOC CLI subprocess adapter.
 *
 * - Never blocks server startup if OpenJOC is missing or disabled.
 * - Never invokes a shell (`shell: false`, explicit argv arrays).
 * - Enforces concurrency, file size, path validation, and timeout limits.
 * - Always reports `fallbackToPassthrough: true` on unavailability or failure.
 */
export class OpenJocDecoderAdapter {
  private activeJobs = 0;
  private readonly maxConcurrency: number;
  private readonly timeoutMs: number;
  private readonly maxInputBytes: number;
  private readonly execFileImpl: typeof execFile;

  constructor(private readonly options: OpenJocAdapterOptions) {
    this.maxConcurrency = Math.max(1, Math.min(options.maxConcurrency ?? 2, 8));
    this.timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 15_000, 120_000));
    this.maxInputBytes = Math.max(1024 * 1024, options.maxInputBytes ?? 256 * 1024 * 1024);
    this.execFileImpl = options.execFileImpl ?? execFile;
  }

  private getValidatedBinaryPath(): { ok: true; path: string } | { ok: false; reason: string } {
    if (!this.options.enabled) {
      return { ok: false, reason: 'OpenJOC adapter is disabled (OPENJOC_ENABLED=false)' };
    }
    if (!isSupportedOpenJocPlatform()) {
      return { ok: false, reason: `Unsupported OS/architecture: ${process.platform}/${process.arch}` };
    }
    const safePath = sanitizeExecutablePath(this.options.binaryPath);
    if (!safePath) {
      return { ok: false, reason: 'OPENJOC_BINARY_PATH is not configured or invalid' };
    }
    try {
      if (!fs.statSync(safePath).isFile()) {
        return { ok: false, reason: 'OPENJOC_BINARY_PATH is not a regular file' };
      }
    } catch {
      return { ok: false, reason: 'OpenJOC binary does not exist at OPENJOC_BINARY_PATH' };
    }
    return { ok: true, path: safePath };
  }

  private validateLocalInput(filePath: string): { ok: true } | { ok: false; reason: string } {
    if (!isValidLocalInputFilePath(filePath)) {
      return { ok: false, reason: 'input path must be an absolute path without null bytes' };
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return { ok: false, reason: 'input file does not exist or cannot be stat-ed' };
    }
    if (!stat.isFile()) {
      return { ok: false, reason: 'input path is not a regular file' };
    }
    if (stat.size <= 0) {
      return { ok: false, reason: 'input file is empty' };
    }
    if (stat.size > this.maxInputBytes) {
      return { ok: false, reason: `input file exceeds max allowed size (${this.maxInputBytes} bytes)` };
    }
    return { ok: true };
  }

  async inspectFile(filePath: string, signal?: AbortSignal): Promise<OpenJocInspectResult> {
    const bin = this.getValidatedBinaryPath();
    if (!bin.ok) {
      return { ok: false, fallbackToPassthrough: true, reason: bin.reason };
    }
    const fileCheck = this.validateLocalInput(filePath);
    if (!fileCheck.ok) {
      return { ok: false, fallbackToPassthrough: true, reason: fileCheck.reason };
    }
    if (this.activeJobs >= this.maxConcurrency) {
      return { ok: false, fallbackToPassthrough: true, reason: 'OpenJOC concurrency limit reached' };
    }

    this.activeJobs += 1;
    try {
      const stdout = await runSafeExecFile(
        bin.path,
        ['inspect', filePath, '--json'],
        this.timeoutMs,
        this.execFileImpl,
        signal,
      );
      const parsed = JSON.parse(stdout) as Record<string, unknown>;
      return parseOpenJocInspectJson(parsed);
    } catch (err: any) {
      return {
        ok: false,
        fallbackToPassthrough: true,
        reason: err?.message || 'OpenJOC inspect failed',
      };
    } finally {
      this.activeJobs -= 1;
    }
  }

  async decodeToWav(
    inputPath: string,
    outputPath: string,
    options?: { layout?: string; binaural?: boolean; signal?: AbortSignal },
  ): Promise<OpenJocDecodeResult> {
    const bin = this.getValidatedBinaryPath();
    if (!bin.ok) {
      return { ok: false, fallbackToPassthrough: true, reason: bin.reason };
    }
    const fileCheck = this.validateLocalInput(inputPath);
    if (!fileCheck.ok) {
      return { ok: false, fallbackToPassthrough: true, reason: fileCheck.reason };
    }
    if (!isValidLocalInputFilePath(outputPath) || !outputPath.toLowerCase().endsWith('.wav')) {
      return { ok: false, fallbackToPassthrough: true, reason: 'outputPath must be an absolute .wav path' };
    }
    if (this.activeJobs >= this.maxConcurrency) {
      return { ok: false, fallbackToPassthrough: true, reason: 'OpenJOC concurrency limit reached' };
    }

    const args = ['render-joc', inputPath];
    if (options?.binaural) {
      args.push('--binaural');
    } else {
      const layout = options?.layout ?? '7.1.4';
      if (!/^[0-9]+(\.[0-9]+){1,2}$/.test(layout)) {
        return { ok: false, fallbackToPassthrough: true, reason: 'invalid speaker layout format' };
      }
      args.push('--layout', layout);
    }
    args.push('--output', outputPath, '--no-progress');

    this.activeJobs += 1;
    try {
      await runSafeExecFile(bin.path, args, this.timeoutMs, this.execFileImpl, options?.signal);
      return { ok: true, fallbackToPassthrough: false, outputPath };
    } catch (err: any) {
      return {
        ok: false,
        fallbackToPassthrough: true,
        reason: err?.message || 'OpenJOC decode failed',
      };
    } finally {
      this.activeJobs -= 1;
    }
  }
}

export function parseOpenJocInspectJson(report: Record<string, unknown>): OpenJocInspectResult {
  if (!report || typeof report !== 'object') {
    return { ok: false, fallbackToPassthrough: true, reason: 'malformed OpenJOC JSON output' };
  }

  const input = isRecord(report.input) ? report.input : undefined;
  const jocObj = isRecord(report.joc) ? report.joc : undefined;
  const formatName = typeof input?.format === 'string' ? input.format : '';
  const jocPresent = jocObj?.present === true || /joc/i.test(formatName);
  const isEac3 = /e-?ac-?3/i.test(formatName);

  const codec: AudioCodec = jocPresent ? 'eac3-joc' : isEac3 ? 'eac3' : /ac-?3/i.test(formatName) ? 'ac3' : 'unknown';
  if (codec === 'unknown') {
    return {
      ok: false,
      fallbackToPassthrough: true,
      reason: `unsupported or unrecognized format in OpenJOC report: ${formatName || 'unknown'}`,
      rawReport: report,
    };
  }

  const jocProfile = typeof jocObj?.profile === 'string' ? jocObj.profile : undefined;
  const duration = typeof input?.duration_s === 'number' ? input.duration_s : typeof input?.duration === 'number' ? input.duration : undefined;
  const sampleRate = typeof input?.sample_rate_hz === 'number' ? input.sample_rate_hz : undefined;

  return {
    ok: true,
    fallbackToPassthrough: false,
    codec,
    joc: {
      present: jocPresent,
      verified: jocPresent,
      ...(jocProfile ? { profile: jocProfile } : {}),
      evidenceSource: 'decoder-inspector',
    },
    ...(sampleRate ? { sampleRate } : {}),
    ...(duration !== undefined ? { duration } : {}),
    rawReport: report,
  };
}

function runSafeExecFile(
  file: string,
  args: string[],
  timeoutMs: number,
  execFileImpl: typeof execFile,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFileImpl(
      file,
      args,
      {
        shell: false,
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = typeof stderr === 'string' && stderr.trim() ? `: ${stderr.trim().slice(0, 200)}` : '';
          reject(new Error(`${error.message}${detail}`));
          return;
        }
        resolve(typeof stdout === 'string' ? stdout : String(stdout));
      },
    );
    child.on('error', reject);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
