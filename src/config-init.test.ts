// Tests for config init (src/config-init.ts): scaffold a commented
// .maintainerkit.json, refuse to overwrite without --force, overwrite
// with it. Filesystem tests run in temp directories only.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildConfigTemplate, initConfigFile } from './config-init.js';
import { DEFAULT_CONFIG, loadConfig } from './config.js';

async function withTmpDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'maintainer-kit-config-init-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('the template is valid JSON with the default values and a _comment per key', () => {
  const parsed = JSON.parse(buildConfigTemplate()) as Record<string, unknown>;
  assert.deepEqual(parsed.riskPaths, DEFAULT_CONFIG.riskPaths);
  assert.deepEqual(parsed.triageLabels, DEFAULT_CONFIG.triageLabels);
  assert.equal(parsed.staleDaysIssue, DEFAULT_CONFIG.staleDaysIssue);
  assert.equal(parsed.staleDaysPR, DEFAULT_CONFIG.staleDaysPR);
  assert.deepEqual(parsed.staleExemptLabels, DEFAULT_CONFIG.staleExemptLabels);
  assert.deepEqual(parsed.generatedFilePatterns, DEFAULT_CONFIG.generatedFilePatterns);
  assert.deepEqual(parsed.testDirs, DEFAULT_CONFIG.testDirs);
  const comment = parsed._comment as Record<string, string>;
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    assert.equal(typeof comment[key], 'string', `_comment should explain ${key}`);
    assert.ok(comment[key].length > 10, `_comment for ${key} should be a real sentence`);
  }
});

test('a scaffolded file loads exactly like the defaults', async () => {
  await withTmpDir(async (dir) => {
    const { path } = initConfigFile(dir);
    assert.equal(path, join(dir, '.maintainerkit.json'));
    const cfg = loadConfig(dir);
    assert.equal(cfg.staleDaysIssue, DEFAULT_CONFIG.staleDaysIssue);
    assert.deepEqual(cfg.riskPaths, DEFAULT_CONFIG.riskPaths);
  });
});

test('init creates the file and returns its path', async () => {
  await withTmpDir(async (dir) => {
    const { path } = initConfigFile(dir);
    const content = await readFile(path, 'utf8');
    assert.equal(content, buildConfigTemplate());
    assert.match(content, /"_comment"/);
  });
});

test('init refuses to overwrite an existing file without --force', async () => {
  await withTmpDir(async (dir) => {
    const file = join(dir, '.maintainerkit.json');
    await writeFile(file, JSON.stringify({ staleDaysIssue: 7 }), 'utf8');
    assert.throws(
      () => initConfigFile(dir),
      (err: unknown) => {
        assert.match((err as Error).message, /already exists/);
        assert.match((err as Error).message, /--force/);
        return true;
      },
    );
    // The existing file is untouched.
    assert.equal(await readFile(file, 'utf8'), JSON.stringify({ staleDaysIssue: 7 }));
  });
});

test('init with --force overwrites an existing file', async () => {
  await withTmpDir(async (dir) => {
    const file = join(dir, '.maintainerkit.json');
    await writeFile(file, JSON.stringify({ staleDaysIssue: 7 }), 'utf8');
    const { path } = initConfigFile(dir, true);
    assert.equal(path, file);
    assert.equal(await readFile(file, 'utf8'), buildConfigTemplate());
    assert.equal(loadConfig(dir).staleDaysIssue, DEFAULT_CONFIG.staleDaysIssue);
  });
});
