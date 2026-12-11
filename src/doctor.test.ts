// Tests for doctor (src/doctor.ts): setup checks with injectable
// dependencies, so every check is testable fully offline. The live
// implementations are exercised only where they touch no network
// (cache writes, config loading); the live token check is covered by
// the fetch-stub tests at the bottom.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  checkCacheLive,
  checkConfigLive,
  checkTokenLive,
  doctorToMarkdown,
  runDoctorChecks,
  type DoctorDeps,
  type RateLimitInfo,
} from './doctor.js';

const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Base deps where every check passes, so each test varies one thing. */
function passingDeps(overrides: DoctorDeps = {}): DoctorDeps {
  return {
    token: 'tok_test_12345',
    checkToken: async (): Promise<RateLimitInfo> => ({
      limit: 5000,
      remaining: 4992,
      reset: '2026-12-08T08:00:00.000Z',
    }),
    nodeVersion: 'v22.18.0',
    npmVersion: async () => '10.9.0',
    cacheDir: '',
    config: () => ({ file: '/somewhere/.maintainerkit.json', valid: true }),
    ...overrides,
  };
}

test('all checks pass with a valid token, config, node, npm, and no cache dir', async () => {
  const report = await runDoctorChecks(passingDeps());
  assert.equal(report.ok, true);
  assert.equal(report.checks.length, 4);
  for (const c of report.checks) assert.equal(c.status, 'pass', c.name);
  const token = report.checks[0];
  assert.match(token.detail, /Token valid/);
  assert.match(token.detail, /4992 of 5000/);
  assert.match(token.detail, /2026-12-08T08:00:00.000Z/);
});

test('no token is a warning, not a failure, with the exact public-data wording', async () => {
  const report = await runDoctorChecks(passingDeps({ token: undefined }));
  const token = report.checks[0];
  assert.equal(token.status, 'warn');
  assert.equal(token.detail, 'no token (public data only, 60 req/h)');
  assert.match(token.fix ?? '', /GITHUB_TOKEN/);
  assert.equal(report.ok, true, 'a warning alone does not fail the report');
});

test('a token check failure is a failure with a fix hint', async () => {
  const report = await runDoctorChecks(passingDeps({
    checkToken: async () => {
      throw new Error('GitHub API 401 for /rate_limit: Bad credentials');
    },
  }));
  const token = report.checks[0];
  assert.equal(token.status, 'fail');
  assert.match(token.detail, /Token check failed: GitHub API 401/);
  assert.match(token.fix ?? '', /expired, revoked, or mistyped/);
  assert.equal(report.ok, false);
});

test('no config file is a warning with a config-init hint', async () => {
  const report = await runDoctorChecks(passingDeps({
    config: () => ({ file: null, valid: true }),
  }));
  const config = report.checks[1];
  assert.equal(config.status, 'warn');
  assert.equal(config.detail, 'no config file, using defaults');
  assert.match(config.fix ?? '', /config init/);
  assert.equal(report.ok, true);
});

test('an invalid config file is a failure naming the error', async () => {
  const report = await runDoctorChecks(passingDeps({
    config: () => ({
      file: '/x/.maintainerkit.json',
      valid: false,
      error: 'Invalid JSON in /x/.maintainerkit.json: Unexpected token',
    }),
  }));
  const config = report.checks[1];
  assert.equal(config.status, 'fail');
  assert.match(config.detail, /Invalid config in \/x\/\.maintainerkit\.json/);
  assert.match(config.detail, /Unexpected token/);
  assert.equal(report.ok, false);
});

test('node version below 22.18 fails; 22.18, 22.19, and 23 pass', async () => {
  for (const v of ['v20.11.0', 'v22.17.9', 'v21.7.0']) {
    const report = await runDoctorChecks(passingDeps({ nodeVersion: v }));
    assert.equal(report.checks[2].status, 'fail', v);
    assert.match(report.checks[2].detail, /below the required v22\.18/);
    assert.match(report.checks[2].fix ?? '', /Upgrade Node\.js/);
    assert.equal(report.ok, false);
  }
  for (const v of ['v22.18.0', 'v22.19.1', 'v23.0.0', '22.18.0']) {
    const report = await runDoctorChecks(passingDeps({ nodeVersion: v }));
    assert.equal(report.checks[2].status, 'pass', v);
  }
});

test('an unparseable node version fails instead of crashing', async () => {
  const report = await runDoctorChecks(passingDeps({ nodeVersion: 'banana' }));
  assert.equal(report.checks[2].status, 'fail');
  assert.match(report.checks[2].detail, /Could not parse Node version/);
});

test('npm missing is a warning, not a failure', async () => {
  const report = await runDoctorChecks(passingDeps({ npmVersion: async () => null }));
  const node = report.checks[2];
  assert.equal(node.status, 'warn');
  assert.match(node.detail, /npm not found/);
  assert.match(node.fix ?? '', /audit command needs npm/);
  assert.equal(report.ok, true);
});

test('cache dir unset is a pass (caching is opt-in)', async () => {
  const report = await runDoctorChecks(passingDeps({ cacheDir: '' }));
  const cache = report.checks[3];
  assert.equal(cache.status, 'pass');
  assert.match(cache.detail, /Cache disabled/);
});

test('a writable cache dir passes; an unwritable one fails', async () => {
  const ok = await runDoctorChecks(passingDeps({
    cacheDir: '/tmp/mk-cache',
    checkCache: async () => {},
  }));
  assert.equal(ok.checks[3].status, 'pass');
  assert.match(ok.checks[3].detail, /is writable/);

  const bad = await runDoctorChecks(passingDeps({
    cacheDir: '/root/nope',
    checkCache: async () => {
      throw new Error('EACCES: permission denied');
    },
  }));
  assert.equal(bad.checks[3].status, 'fail');
  assert.match(bad.checks[3].detail, /is not writable: EACCES/);
  assert.match(bad.checks[3].fix ?? '', /MAINTAINER_KIT_CACHE_DIR/);
  assert.equal(bad.ok, false);
});

test('doctorToMarkdown renders a checklist with status labels, fixes, and a summary', async () => {
  const report = await runDoctorChecks(passingDeps({
    token: undefined,
    checkToken: undefined,
    nodeVersion: 'v20.0.0',
  }));
  const md = doctorToMarkdown(report);
  assert.match(md, /^# Doctor: setup check/m);
  assert.match(md, /\[WARN\] \*\*GitHub token\*\*: no token/);
  assert.match(md, /\[FAIL\] \*\*Node\.js and npm\*\*: Node v20\.0\.0 is below/);
  assert.match(md, /Fix: Set GITHUB_TOKEN/);
  assert.match(md, /Fix: Upgrade Node\.js/);
  assert.match(md, /1 check failed\./);
  assert.match(md, /1 warning/);
  assert.match(md, /> Generated by maintainer-kit\./);
});

test('doctorToMarkdown says all checks passed when nothing warns or fails', async () => {
  const md = doctorToMarkdown(await runDoctorChecks(passingDeps()));
  assert.match(md, /All checks passed\./);
  assert.match(md, /\[PASS\] \*\*GitHub token\*\*/);
});

// ---------------------------------------------------------------------------
// Live implementations (no network)
// ---------------------------------------------------------------------------

test('checkCacheLive writes and removes a probe file in a real directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mk-doctor-cache-'));
  try {
    const target = join(dir, 'nested');
    await checkCacheLive(target);
    // Probe file is removed again; the directory itself remains.
    assert.deepEqual(await readdir(target), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('checkCacheLive throws when the cache path is a file, not a directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mk-doctor-cache-file-'));
  try {
    const file = join(dir, 'not-a-dir');
    await writeFile(file, 'x', 'utf8');
    await assert.rejects(() => checkCacheLive(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('checkConfigLive finds a valid config and flags an invalid one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mk-doctor-config-'));
  try {
    assert.deepEqual(checkConfigLive(dir), { file: null, valid: true });
    await writeFile(join(dir, '.maintainerkit.json'), JSON.stringify({ staleDaysIssue: 7 }), 'utf8');
    const found = checkConfigLive(dir);
    assert.equal(found.file, join(dir, '.maintainerkit.json'));
    assert.equal(found.valid, true);
    await writeFile(join(dir, '.maintainerkit.json'), '{ not json', 'utf8');
    const bad = checkConfigLive(dir);
    assert.equal(bad.valid, false);
    assert.match(bad.error ?? '', /Invalid JSON/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('checkTokenLive parses the rate-limit response (fetch stubbed)', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    rate: { limit: 5000, remaining: 4999, reset: 1790000000, used: 1 },
  }), { status: 200 })) as typeof fetch;
  const info = await checkTokenLive('tok_test_12345');
  assert.equal(info.limit, 5000);
  assert.equal(info.remaining, 4999);
  assert.equal(info.reset, new Date(1790000000 * 1000).toISOString());
});

test('checkTokenLive falls back to resources.core and throws on non-200', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    resources: { core: { limit: 60, remaining: 59, reset: 1790000000 } },
  }), { status: 200 })) as typeof fetch;
  const info = await checkTokenLive('tok_test_12345');
  assert.equal(info.limit, 60);
  assert.equal(info.remaining, 59);

  globalThis.fetch = (async () => new Response('Bad credentials', { status: 401 })) as typeof fetch;
  await assert.rejects(
    () => checkTokenLive('tok_test_12345'),
    (err: unknown) => {
      assert.match((err as Error).message, /GitHub API 401 for \/rate_limit/);
      assert.ok(!(err as Error).message.includes('tok_test_12345'), 'token must not leak into the error');
      return true;
    },
  );
});

test('a throwing npmVersion check is a failure, not an exception', async () => {
  const report = await runDoctorChecks(passingDeps({
    npmVersion: async () => { throw new Error('boom'); },
  }));
  assert.equal(report.ok, false);
  const npm = report.checks.find((c) => c.name === 'Node.js and npm');
  assert.equal(npm?.status, 'fail');
  assert.match(npm?.detail ?? '', /npm check failed/);
});

test('a throwing config check is a failure, not an exception', async () => {
  const report = await runDoctorChecks(passingDeps({
    config: () => { throw new Error('boom'); },
  }));
  assert.equal(report.ok, false);
  const config = report.checks.find((c) => c.name === 'Config file');
  assert.equal(config?.status, 'fail');
  assert.match(config?.detail ?? '', /Config check failed/);
  assert.equal(
    report.checks.filter((c) => c.name === 'Config file').length,
    1,
    'exactly one Config file entry',
  );
});
