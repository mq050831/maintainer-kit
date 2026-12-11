// doctor — verify the local setup before doing real work: GitHub token,
// config file, Node/npm, and the opt-in cache directory.
//
// runDoctorChecks() takes injectable dependency functions so the checks
// are fully testable offline; the CLI passes the real implementations
// (a live rate-limit call, `npm --version`, fs writes). Every check
// reports pass / warn / fail with a fix hint, and nothing here ever
// prints a token.

import { spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findConfigFile, loadConfig } from './config.js';

export type DoctorStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
  /** What to do about a warn/fail. Omitted for passing checks. */
  fix?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  /** True when no check failed (warnings are fine). */
  ok: boolean;
}

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  /** ISO date when the current window resets. */
  reset: string;
}

export interface ConfigCheckResult {
  /** Absolute path of the config file found, or null when there is none. */
  file: string | null;
  valid: boolean;
  error?: string;
}

export interface DoctorDeps {
  token?: string;
  checkToken?: (token: string) => Promise<RateLimitInfo>;
  nodeVersion?: string;
  npmVersion?: () => Promise<string | null>;
  cacheDir?: string;
  checkCache?: (dir: string) => Promise<void>;
  config?: () => ConfigCheckResult;
}

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 18;

function parseNodeVersion(v: string): { major: number; minor: number; patch: number } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

function nodeMeetsMinimum(parsed: { major: number; minor: number } | null): boolean {
  if (!parsed) return false;
  return parsed.major > MIN_NODE_MAJOR
    || (parsed.major === MIN_NODE_MAJOR && parsed.minor >= MIN_NODE_MINOR);
}

/**
 * Run every setup check. All dependencies are injectable; omitted ones
 * fall back to the live implementations below, so the CLI just passes
 * the token and tests pass fakes. Never throws for a failed check — a
 * failure is a `fail` entry in the report, not an exception.
 */
export async function runDoctorChecks(deps: DoctorDeps = {}): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];

  // (a) GitHub token: present and valid (rate-limit endpoint), or a
  // warning when absent — public data still works, at 60 req/h.
  const token = deps.token;
  if (!token) {
    checks.push({
      name: 'GitHub token',
      status: 'warn',
      detail: 'no token (public data only, 60 req/h)',
      fix: 'Set GITHUB_TOKEN or pass --token <token> for private repos and 5000 req/h.',
    });
  } else {
    try {
      const info = await (deps.checkToken ?? checkTokenLive)(token);
      checks.push({
        name: 'GitHub token',
        status: 'pass',
        detail: `Token valid: ${info.remaining} of ${info.limit} requests remaining; resets at ${info.reset}.`,
      });
    } catch (err) {
      checks.push({
        name: 'GitHub token',
        status: 'fail',
        detail: `Token check failed: ${(err as Error).message}`,
        fix: 'Check --token / GITHUB_TOKEN / GH_TOKEN. The token may be expired, revoked, or mistyped.',
      });
    }
  }

  // (b) Config file: found and valid JSON, or "no config, using defaults".
  // The check itself is guarded: a throwing config() is a failed check,
  // not an exception — this function never throws for a failed check.
  let configResult: ConfigCheckResult | null = null;
  try {
    configResult = (deps.config ?? checkConfigLive)();
  } catch (err) {
    checks.push({
      name: 'Config file',
      status: 'fail',
      detail: `Config check failed: ${(err as Error).message}`,
      fix: 'Fix or remove the file, or run from a directory without one.',
    });
  }
  if (configResult && !configResult.file) {
    checks.push({
      name: 'Config file',
      status: 'warn',
      detail: 'no config file, using defaults',
      fix: 'Run `maintainer-kit config init` to scaffold a commented .maintainerkit.json.',
    });
  } else if (configResult?.valid) {
    checks.push({
      name: 'Config file',
      status: 'pass',
      detail: `Config file found: ${configResult.file}`,
    });
  } else if (configResult) {
    checks.push({
      name: 'Config file',
      status: 'fail',
      detail: `Invalid config in ${configResult.file}: ${configResult.error ?? 'unknown error'}`,
      fix: 'Fix or remove the file, or run from a directory without one.',
    });
  }

  // (c) Node version >= 22.18 and npm available. npm is only warned
  // about, not failed: everything but `audit` works without it.
  const nodeVersion = deps.nodeVersion ?? process.version;
  const parsed = parseNodeVersion(nodeVersion);
  if (!nodeMeetsMinimum(parsed)) {
    checks.push({
      name: 'Node.js and npm',
      status: 'fail',
      detail: parsed
        ? `Node ${nodeVersion} is below the required v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.`
        : `Could not parse Node version: ${nodeVersion}.`,
      fix: `Upgrade Node.js to ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} or later (https://nodejs.org/).`,
    });
  } else {
    // The npm check is guarded the same way: a throwing npmVersion is
    // a failed check, not an exception.
    let npm: string | null = null;
    let npmFailed: string | null = null;
    try {
      npm = await (deps.npmVersion ?? checkNpmLive)();
    } catch (err) {
      npmFailed = (err as Error).message;
    }
    if (npmFailed !== null) {
      checks.push({
        name: 'Node.js and npm',
        status: 'fail',
        detail: `Node ${nodeVersion} (>= v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}); npm check failed: ${npmFailed}.`,
        fix: 'Install npm (it ships with Node.js) or check your PATH. The audit command needs npm.',
      });
    } else if (npm) {
      checks.push({
        name: 'Node.js and npm',
        status: 'pass',
        detail: `Node ${nodeVersion} (>= v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}); npm ${npm} available.`,
      });
    } else {
      checks.push({
        name: 'Node.js and npm',
        status: 'warn',
        detail: `Node ${nodeVersion} (>= v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}); npm not found.`,
        fix: 'Install npm (it ships with Node.js) or check your PATH. The audit command needs npm.',
      });
    }
  }

  // (d) Cache directory, when configured: must be writable. Unset means
  // caching is off (opt-in), which is fine.
  const cacheDir = deps.cacheDir ?? process.env.MAINTAINER_KIT_CACHE_DIR;
  if (!cacheDir) {
    checks.push({
      name: 'Cache directory',
      status: 'pass',
      detail: 'Cache disabled: MAINTAINER_KIT_CACHE_DIR is not set (opt-in).',
    });
  } else {
    try {
      await (deps.checkCache ?? checkCacheLive)(cacheDir);
      checks.push({
        name: 'Cache directory',
        status: 'pass',
        detail: `Cache directory ${cacheDir} is writable.`,
      });
    } catch (err) {
      checks.push({
        name: 'Cache directory',
        status: 'fail',
        detail: `Cache directory ${cacheDir} is not writable: ${(err as Error).message}`,
        fix: 'Set MAINTAINER_KIT_CACHE_DIR to a writable directory, or unset it to disable caching.',
      });
    }
  }

  return { checks, ok: checks.every((c) => c.status !== 'fail') };
}

const STATUS_ICON: Record<DoctorStatus, string> = {
  pass: '[PASS]',
  warn: '[WARN]',
  fail: '[FAIL]',
};

export function doctorToMarkdown(report: DoctorReport): string {
  const lines = ['# Doctor: setup check', ''];
  for (const c of report.checks) {
    lines.push(`- ${STATUS_ICON[c.status]} **${c.name}**: ${c.detail}`);
    if (c.fix) lines.push(`  Fix: ${c.fix}`);
  }
  lines.push('');
  const fails = report.checks.filter((c) => c.status === 'fail').length;
  const warns = report.checks.filter((c) => c.status === 'warn').length;
  if (fails === 0 && warns === 0) {
    lines.push('All checks passed.');
  } else {
    if (fails > 0) lines.push(`${fails} check${fails === 1 ? '' : 's'} failed.`);
    if (warns > 0) lines.push(`${warns} warning${warns === 1 ? '' : 's'}. See the fix hints above.`);
  }
  lines.push('', '> Generated by maintainer-kit.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Live implementations (used by the CLI; tests inject fakes instead)
// ---------------------------------------------------------------------------

interface RateLimitResponse {
  rate?: { limit: number; remaining: number; reset: number };
  resources?: { core?: { limit: number; remaining: number; reset: number } };
}

/**
 * Live token check: GET /rate_limit with a plain fetch — not the cached
 * GitHub.get, because a cached rate-limit answer would report stale
 * remaining/reset numbers. The token is never included in an error.
 */
export async function checkTokenLive(token: string): Promise<RateLimitInfo> {
  const res = await fetch('https://api.github.com/rate_limit', {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'maintainer-kit',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub API ${res.status} for /rate_limit: ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as RateLimitResponse;
  const core = data.rate ?? data.resources?.core;
  if (!core) throw new Error('Unexpected /rate_limit response: no rate information.');
  return {
    limit: core.limit,
    remaining: core.remaining,
    reset: new Date(core.reset * 1000).toISOString(),
  };
}

/**
 * Live npm check: spawn `npm --version`. Any failure (npm missing,
 * spawn error, non-zero exit) returns null instead of throwing — the
 * caller reports it as a warning.
 */
export async function checkNpmLive(): Promise<string | null> {
  try {
    const r = spawnSync('npm', ['--version'], { encoding: 'utf8' });
    if (r.error || r.status !== 0) return null;
    const v = r.stdout.trim();
    return v.length > 0 ? v : null;
  } catch {
    return null;
  }
}

/**
 * Live cache check: create the directory and write + remove a probe
 * file inside it. Throws on failure.
 */
export async function checkCacheLive(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const probe = join(dir, `.maintainer-kit-doctor-${process.pid}.tmp`);
  try {
    await writeFile(probe, 'doctor probe', 'utf8');
  } finally {
    await rm(probe, { force: true });
  }
}

/**
 * Live config check: find the nearest .maintainerkit.json (searching
 * upward from `startDir`) and validate it by loading it — loadConfig
 * throws on invalid JSON. `startDir` exists so tests can point it at a
 * temp directory; the CLI passes nothing and it defaults to the cwd.
 */
export function checkConfigLive(startDir: string = process.cwd()): ConfigCheckResult {
  const file = findConfigFile(startDir);
  if (!file) return { file: null, valid: true };
  try {
    loadConfig(startDir);
    return { file, valid: true };
  } catch (err) {
    return { file, valid: false, error: (err as Error).message };
  }
}
