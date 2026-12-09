// Unit tests for deps: semver range handling, lock-file current
// versions, registry lookup (stubbed), and the unreachable-registry
// warning. No network is involved.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  auditDeps,
  depsToMarkdown,
  freshnessScore,
  maxSatisfying,
  parseVersion,
  compareVersions,
  satisfiesRange,
  type PackumentResult,
} from './deps.js';

function stubRegistry(docs: Record<string, PackumentResult | null>): (name: string) => Promise<PackumentResult | null> {
  return async (name: string) => {
    if (!(name in docs)) throw new Error(`unexpected package ${name}`);
    return docs[name];
  };
}

function makeProject(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mk-deps-'));
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    if (name.includes('/')) mkdirSync(join(dir, name.split('/').slice(0, -1).join('/')), { recursive: true });
    writeFileSync(path, content);
  }
  return dir;
}

test('parseVersion handles v prefix, partial versions, and prereleases', () => {
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [] });
  assert.deepEqual(parseVersion('v2.0.0'), { major: 2, minor: 0, patch: 0, prerelease: [] });
  assert.deepEqual(parseVersion('1.2'), { major: 1, minor: 2, patch: 0, prerelease: [] });
  assert.deepEqual(parseVersion('1'), { major: 1, minor: 0, patch: 0, prerelease: [] });
  assert.deepEqual(parseVersion('1.0.0-beta.1')?.prerelease, ['beta', '1']);
  assert.equal(parseVersion('not-a-version'), null);
  assert.equal(parseVersion('1.2.3.4'), null);
});

test('compareVersions orders prereleases below the release', () => {
  assert.ok(compareVersions(parseVersion('1.0.0-alpha')!, parseVersion('1.0.0')!) < 0);
  assert.ok(compareVersions(parseVersion('2.0.0')!, parseVersion('1.9.9')!) > 0);
  assert.equal(compareVersions(parseVersion('1.2.3')!, parseVersion('1.2.3')!), 0);
  assert.ok(compareVersions(parseVersion('1.0.0-alpha.1')!, parseVersion('1.0.0-alpha.2')!) < 0);
});

test('satisfiesRange handles the common npm range shapes', () => {
  assert.equal(satisfiesRange('1.5.0', '^1.2.3'), true);
  assert.equal(satisfiesRange('2.0.0', '^1.2.3'), false);
  assert.equal(satisfiesRange('1.2.9', '^1.2.3'), true);
  assert.equal(satisfiesRange('1.2.2', '^1.2.3'), false);
  assert.equal(satisfiesRange('0.2.9', '^0.2.3'), true);
  assert.equal(satisfiesRange('0.3.0', '^0.2.3'), false);
  assert.equal(satisfiesRange('0.0.3', '^0.0.3'), true);
  assert.equal(satisfiesRange('0.0.4', '^0.0.3'), false);
  assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true);
  assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false);
  assert.equal(satisfiesRange('1.2.0', '~1.2'), true);
  assert.equal(satisfiesRange('1.3.0', '~1.2'), false);
  assert.equal(satisfiesRange('1.9.0', '~1'), true);
  assert.equal(satisfiesRange('2.0.0', '~1'), false);
  assert.equal(satisfiesRange('1.2.3', '1.2.3'), true);
  assert.equal(satisfiesRange('1.2.4', '1.2.3'), false);
  assert.equal(satisfiesRange('1.2.9', '1.2'), true);
  assert.equal(satisfiesRange('1.3.0', '1.2'), false);
  assert.equal(satisfiesRange('1.5.0', '>=1.0.0 <2.0.0'), true);
  assert.equal(satisfiesRange('2.0.0', '>=1.0.0 <2.0.0'), false);
  assert.equal(satisfiesRange('3.0.0', '1.x'), false);
  assert.equal(satisfiesRange('1.9.9', '1.x'), true);
  assert.equal(satisfiesRange('9.9.9', '*'), true);
  assert.equal(satisfiesRange('1.0.0', '^1.0.0 || ^2.0.0'), true);
  assert.equal(satisfiesRange('2.0.0', '^1.0.0 || ^2.0.0'), true);
  assert.equal(satisfiesRange('3.0.0', '^1.0.0 || ^2.0.0'), false);
  // An unparseable range never claims a match.
  assert.equal(satisfiesRange('1.0.0', 'github:user/repo'), false);
});

test('maxSatisfying picks the highest matching version', () => {
  assert.equal(maxSatisfying(['1.0.0', '1.5.0', '2.0.0'], '^1.0.0'), '1.5.0');
  assert.equal(maxSatisfying(['1.0.0', '2.0.0'], '^3.0.0'), null);
  assert.equal(maxSatisfying([], '*'), null);
});

test('auditDeps classifies major/minor/up-to-date from a stubbed registry', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({
      dependencies: { alpha: '^1.0.0', beta: '~2.0.0' },
      devDependencies: { gamma: '^3.0.0' },
    }),
    'package-lock.json': JSON.stringify({
      packages: {
        '': {},
        'node_modules/alpha': { version: '1.2.0' },
        'node_modules/beta': { version: '2.0.5' },
        'node_modules/gamma': { version: '3.0.0' },
      },
    }),
  });
  try {
    const report = await auditDeps(dir, {
      fetchPackument: stubRegistry({
        alpha: { versions: ['1.0.0', '1.2.0', '1.9.0', '2.0.0'], latest: '2.0.0' },
        beta: { versions: ['2.0.0', '2.0.5', '2.1.0'], latest: '2.1.0' },
        gamma: { versions: ['3.0.0'], latest: '3.0.0' },
      }),
    });
    assert.equal(report.total, 3);
    assert.equal(report.major, 1);
    assert.equal(report.minor, 1);
    assert.equal(report.upToDate, 1);
    assert.equal(report.unknown, 0);
    assert.equal(report.registryReachable, true);
    assert.deepEqual(report.warnings, []);
    const byName = Object.fromEntries(report.dependencies.map((d) => [d.name, d]));
    assert.equal(byName.alpha.status, 'major');
    assert.equal(byName.alpha.current, '1.2.0');
    assert.equal(byName.alpha.wanted, '1.9.0');
    assert.equal(byName.alpha.latest, '2.0.0');
    assert.equal(byName.beta.status, 'minor');
    assert.equal(byName.beta.wanted, '2.0.5');
    assert.equal(byName.gamma.status, 'up-to-date');
    assert.equal(byName.gamma.kind, 'devDependencies');
    // Score: (20 + 60 + 100) / 3 = 60.
    assert.equal(report.score, 60);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('auditDeps reads current versions from node_modules when there is no lock file', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ dependencies: { alpha: '^1.0.0' } }),
    'node_modules/alpha/package.json': JSON.stringify({ name: 'alpha', version: '1.4.0' }),
  });
  try {
    const report = await auditDeps(dir, {
      fetchPackument: stubRegistry({
        alpha: { versions: ['1.0.0', '1.4.0', '1.5.0'], latest: '1.5.0' },
      }),
    });
    assert.equal(report.dependencies[0].current, '1.4.0');
    assert.equal(report.dependencies[0].status, 'minor');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('auditDeps reads lockfile v1 dependencies', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ dependencies: { alpha: '^1.0.0' } }),
    'package-lock.json': JSON.stringify({
      dependencies: { alpha: { version: '1.1.0' } },
    }),
  });
  try {
    const report = await auditDeps(dir, {
      fetchPackument: stubRegistry({
        alpha: { versions: ['1.0.0', '1.1.0'], latest: '1.1.0' },
      }),
    });
    assert.equal(report.dependencies[0].current, '1.1.0');
    assert.equal(report.dependencies[0].status, 'up-to-date');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a package missing from the registry is unknown, not a registry outage', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ dependencies: { ghost: '^1.0.0' } }),
  });
  try {
    const report = await auditDeps(dir, {
      fetchPackument: stubRegistry({ ghost: null }),
    });
    assert.equal(report.registryReachable, true);
    assert.equal(report.dependencies[0].status, 'unknown');
    assert.equal(report.dependencies[0].latest, null);
    assert.equal(report.score, null);
    assert.match(report.warnings.join(' '), /not found on the npm registry/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a registry failure warns clearly and reports incomplete, not clean', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ dependencies: { alpha: '^1.0.0' } }),
  });
  try {
    const report = await auditDeps(dir, {
      fetchPackument: async () => { throw new Error('connect ECONNREFUSED'); },
    });
    assert.equal(report.registryReachable, false);
    assert.equal(report.dependencies[0].status, 'unknown');
    assert.equal(report.score, null);
    assert.equal(report.warnings.length, 1);
    assert.match(report.warnings[0], /registry unreachable/);
    assert.match(report.warnings[0], /incomplete, not a clean bill of health/);
    const md = depsToMarkdown(report);
    assert.match(md, /registry unreachable/);
    assert.match(md, /Freshness score: n\/a/);
    assert.doesNotMatch(md, /All direct dependencies are up to date/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('freshnessScore weights up-to-date 100, minor 60, major 20, and skips unknown', () => {
  const entry = (status: 'up-to-date' | 'minor' | 'major' | 'unknown'): Parameters<typeof freshnessScore>[0][number] => ({
    name: 'x', kind: 'dependencies', range: '*', current: null, wanted: null, latest: null, status,
  });
  assert.equal(freshnessScore([entry('up-to-date')]), 100);
  assert.equal(freshnessScore([entry('major')]), 20);
  assert.equal(freshnessScore([entry('minor'), entry('major')]), 40);
  assert.equal(freshnessScore([entry('unknown')]), null);
  assert.equal(freshnessScore([]), null);
});

test('auditDeps fails clearly for a missing dir, a file, or no package.json', async () => {
  await assert.rejects(() => auditDeps('/nonexistent-dir-xyz'), /deps: directory not found/);
  const dir = mkdtempSync(join(tmpdir(), 'mk-deps-val-'));
  try {
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, 'x');
    await assert.rejects(() => auditDeps(file), /deps: not a directory/);
    await assert.rejects(() => auditDeps(dir), /deps: no package\.json/);
    writeFileSync(join(dir, 'package.json'), '{not json');
    await assert.rejects(() => auditDeps(dir), /deps: invalid package\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('auditDeps with no direct dependencies reports zero and a null score', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ name: 't', version: '1.0.0' }),
  });
  try {
    const report = await auditDeps(dir, { fetchPackument: stubRegistry({}) });
    assert.equal(report.total, 0);
    assert.equal(report.score, null);
    assert.match(depsToMarkdown(report), /No direct dependencies/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('depsToMarkdown renders the outdated table and the clean line', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ dependencies: { alpha: '^1.0.0', beta: '^1.0.0' } }),
    'package-lock.json': JSON.stringify({
      packages: {
        '': {},
        'node_modules/alpha': { version: '1.0.0' },
        'node_modules/beta': { version: '1.0.0' },
      },
    }),
  });
  try {
    const report = await auditDeps(dir, {
      fetchPackument: stubRegistry({
        alpha: { versions: ['1.0.0', '2.0.0'], latest: '2.0.0' },
        beta: { versions: ['1.0.0'], latest: '1.0.0' },
      }),
    });
    const md = depsToMarkdown(report);
    assert.match(md, /# Dependency freshness: /);
    assert.match(md, /Freshness score: 60\/100/);
    assert.match(md, /\| \*\*alpha\*\* \| 1\.0\.0 \| 1\.0\.0 \| 2\.0\.0 \| major \|/);
    assert.doesNotMatch(md, /All direct dependencies are up to date/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a dependency newer than the registry latest is up to date, not outdated', async () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ name: 't', version: '1.0.0', dependencies: { ahead: '^1.0.0' } }),
    'package-lock.json': JSON.stringify({ packages: { '': {}, 'node_modules/ahead': { version: '2.0.0' } } }),
  });
  try {
    const report = await auditDeps(dir, {
      fetchPackument: stubRegistry({ ahead: { versions: ['1.0.0', '1.9.0'], latest: '1.9.0' } }),
    });
    assert.equal(report.dependencies[0].status, 'up-to-date', 'installed 2.0.0 is ahead of latest 1.9.0');
    assert.equal(report.upToDate, 1);
    assert.equal(report.major, 0);
    assert.doesNotMatch(depsToMarkdown(report), /Outdated dependencies/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
