import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG, findConfigFile, loadConfig, mergeConfig } from './config.js';

async function withTmpDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'maintainer-kit-config-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('no config file returns defaults', async () => {
  await withTmpDir(async (dir) => {
    const cfg = loadConfig(dir);
    assert.equal(cfg.staleDaysIssue, 30);
    assert.equal(cfg.staleDaysPR, 14);
    assert.deepEqual(cfg.staleExemptLabels, ['pinned', 'wontfix', 'blocked']);
    assert.ok(cfg.riskPaths?.includes('auth'));
    assert.ok(cfg.generatedFilePatterns?.includes('dist/'));
    assert.ok(cfg.testDirs?.includes('__tests__'));
  });
});

test('config file merges over defaults', async () => {
  await withTmpDir(async (dir) => {
    await writeFile(
      join(dir, '.maintainerkit.json'),
      JSON.stringify({ staleDaysIssue: 7, riskPaths: ['payments'], triageLabels: { bug: ['bug', 'needs-triage'] } }),
      'utf8',
    );
    const cfg = loadConfig(dir);
    assert.equal(cfg.staleDaysIssue, 7);
    assert.equal(cfg.staleDaysPR, 14, 'unspecified keys keep defaults');
    assert.deepEqual(cfg.riskPaths, ['payments'], 'arrays are replaced wholesale');
    assert.deepEqual(cfg.triageLabels?.bug, ['bug', 'needs-triage']);
    assert.deepEqual(cfg.triageLabels?.security, ['security'], 'triageLabels merge by key');
  });
});

test('config is found by searching upward', async () => {
  await withTmpDir(async (dir) => {
    await writeFile(join(dir, '.maintainerkit.json'), JSON.stringify({ staleDaysPR: 3 }), 'utf8');
    const nested = join(dir, 'a', 'b');
    await mkdir(nested, { recursive: true });
    assert.equal(loadConfig(nested).staleDaysPR, 3);
    assert.equal(findConfigFile(nested), join(dir, '.maintainerkit.json'));
  });
});

test('nearest config file wins', async () => {
  await withTmpDir(async (dir) => {
    await writeFile(join(dir, '.maintainerkit.json'), JSON.stringify({ staleDaysPR: 3 }), 'utf8');
    const nested = join(dir, 'sub');
    await mkdir(nested);
    await writeFile(join(nested, '.maintainerkit.json'), JSON.stringify({ staleDaysPR: 9 }), 'utf8');
    assert.equal(loadConfig(nested).staleDaysPR, 9);
  });
});

test('invalid JSON throws naming the file', async () => {
  await withTmpDir(async (dir) => {
    const file = join(dir, '.maintainerkit.json');
    await writeFile(file, '{ not json', 'utf8');
    assert.throws(() => loadConfig(dir), (err: unknown) => {
      assert.ok((err as Error).message.includes(file));
      assert.ok((err as Error).message.includes('Invalid JSON'));
      return true;
    });
  });
});

test('non-object JSON throws', async () => {
  await withTmpDir(async (dir) => {
    await writeFile(join(dir, '.maintainerkit.json'), '["staleDaysPR"]', 'utf8');
    assert.throws(() => loadConfig(dir), /expected a JSON object/);
  });
});

test('findConfigFile returns null when absent', async () => {
  await withTmpDir(async (dir) => {
    assert.equal(findConfigFile(dir), null);
  });
});

test('mergeConfig keeps defaults for unspecified keys', () => {
  const merged = mergeConfig({ staleDaysIssue: 5 });
  assert.equal(merged.staleDaysIssue, 5);
  assert.equal(merged.staleDaysPR, DEFAULT_CONFIG.staleDaysPR);
  assert.deepEqual(merged.generatedFilePatterns, DEFAULT_CONFIG.generatedFilePatterns);
});

test('mergeConfig rejects wrong field types, naming the field', () => {
  assert.throws(() => mergeConfig({ riskPaths: 'auth' as unknown as string[] }), /riskPaths/);
  assert.throws(() => mergeConfig({ riskPaths: ['auth', 42] as unknown as string[] }), /riskPaths/);
  assert.throws(() => mergeConfig({ staleDaysIssue: 'thirty' as unknown as number }), /staleDaysIssue/);
  assert.throws(() => mergeConfig({ staleDaysIssue: -1 }), /staleDaysIssue/);
  assert.throws(() => mergeConfig({ staleDaysIssue: Number.NaN }), /staleDaysIssue/);
  assert.throws(() => mergeConfig({ triageLabels: ['bug'] as unknown as Record<string, string[]> }), /triageLabels/);
  assert.throws(
    () => mergeConfig({ triageLabels: { bug: 'bug' as unknown as string[] } }),
    /triageLabels\.bug/,
  );
});

test('mergeConfig treats null as absent, like an omitted key', () => {
  const merged = mergeConfig({ riskPaths: null as unknown as string[], staleDaysIssue: null as unknown as number });
  assert.deepEqual(merged.riskPaths, DEFAULT_CONFIG.riskPaths);
  assert.equal(merged.staleDaysIssue, DEFAULT_CONFIG.staleDaysIssue);
});

test('mergeConfig returns fresh arrays that never alias DEFAULT_CONFIG', async () => {
  const merged = mergeConfig({});
  (merged.riskPaths as string[]).push('injected');
  assert.ok(!DEFAULT_CONFIG.riskPaths.includes('injected'));
  await withTmpDir(async (dir) => {
    const noFile = loadConfig(dir);
    (noFile.testDirs as string[]).push('injected');
    assert.ok(!DEFAULT_CONFIG.testDirs.includes('injected'));
  });
});

test('a wrong-typed field in a config file throws naming the field', async () => {
  await withTmpDir(async (dir) => {
    await writeFile(join(dir, '.maintainerkit.json'), JSON.stringify({ riskPaths: 'auth' }), 'utf8');
    assert.throws(() => loadConfig(dir), /riskPaths/);
  });
});

test('DEFAULT_CONFIG is a complete config', () => {
  for (const key of [
    'riskPaths', 'triageLabels', 'labels', 'staleDaysIssue', 'staleDaysPR',
    'staleExemptLabels', 'generatedFilePatterns', 'testDirs',
  ] as const) {
    assert.ok(DEFAULT_CONFIG[key] !== undefined, `DEFAULT_CONFIG.${key} should be set`);
  }
});

test('DEFAULT_CONFIG labels cover the labels the tool itself uses', () => {
  const names = Object.keys(DEFAULT_CONFIG.labels);
  for (const name of [
    'bug', 'security', 'enhancement', 'documentation', 'question',
    'performance', 'triage-needed', 'good-first-issue',
    'priority:P0', 'priority:P1', 'priority:P2', 'priority:P3',
  ]) {
    assert.ok(names.includes(name), `default labels should include ${name}`);
  }
  const colors = names.map((n) => DEFAULT_CONFIG.labels[n].color);
  assert.equal(new Set(colors).size, colors.length, 'default label colors should be distinct');
  for (const color of colors) {
    assert.match(color, /^[0-9a-f]{6}$/, 'default colors are lowercase 6-digit hex without #');
  }
});

test('mergeConfig shallow-merges labels over defaults like triageLabels', () => {
  const merged = mergeConfig({
    labels: {
      bug: { color: 'FF0000', description: 'Custom bug wording' },
      'my-label': { color: '123abc' },
    },
  });
  // User keys override/add; untouched defaults survive.
  assert.deepEqual(merged.labels?.bug, { color: 'ff0000', description: 'Custom bug wording' });
  assert.deepEqual(merged.labels?.['my-label'], { color: '123abc' });
  assert.equal(merged.labels?.security.color, '5319e7');
  assert.equal(merged.labels?.['priority:P0'].color, 'b60205');
});

test('mergeConfig normalizes label colors to lowercase', () => {
  const merged = mergeConfig({ labels: { bug: { color: 'D73A4A' } } });
  assert.equal(merged.labels?.bug.color, 'd73a4a');
});

test('mergeConfig rejects invalid labels, naming the label', () => {
  assert.throws(
    () => mergeConfig({ labels: ['bug'] as unknown as Record<string, { color: string }> }),
    /labels/,
  );
  assert.throws(
    () => mergeConfig({ labels: { bug: { color: 'red' } } }),
    /labels\.bug\.color/,
  );
  assert.throws(
    () => mergeConfig({ labels: { bug: { color: '#d73a4a' } } }),
    /labels\.bug\.color/,
  );
  assert.throws(
    () => mergeConfig({ labels: { bug: { color: 'd73a4' } } }),
    /labels\.bug\.color/,
  );
  assert.throws(
    () => mergeConfig({ labels: { bug: 'd73a4a' as unknown as { color: string } } }),
    /labels\.bug/,
  );
  assert.throws(
    () => mergeConfig({ labels: { bug: { color: 'd73a4a', description: 42 as unknown as string } } }),
    /labels\.bug\.description/,
  );
});
