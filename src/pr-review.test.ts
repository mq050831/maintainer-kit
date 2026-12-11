import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizePull, reviewToMarkdown, isRiskPath } from './pr-review.js';
import type { GhFile, GhPull } from './github.js';

function pr(over: Partial<GhPull> = {}): GhPull {
  return {
    number: 42, title: 'Add login', body: 'Adds login flow with tests.',
    user: { login: 'alice' }, labels: [], additions: 10, deletions: 2,
    changed_files: 1, merged_at: null, updated_at: '2026-12-01T00:00:00Z', state: 'open', ...over,
  };
}
function file(filename: string, additions = 10, deletions = 0, patch?: string): GhFile {
  return { filename, status: 'added', additions, deletions, patch };
}

test('docs-only PR is low risk', () => {
  const r = summarizePull(pr({ additions: 5, deletions: 0 }), [file('README.md', 5)], []);
  assert.equal(r.risk, 'low');
  assert.ok(r.risks.some((x) => x.area === 'docs-only'));
});

test('auth file change is high risk', () => {
  const r = summarizePull(pr(), [file('src/auth/session.ts')], []);
  assert.equal(r.risk, 'high');
  assert.ok(r.risks.some((x) => x.area === 'security-sensitive'));
});

test('risk paths match whole path segments, not substrings', () => {
  // `auth` is a segment here, so it matches.
  const hit = summarizePull(pr(), [file('src/auth/session.ts')], []);
  assert.ok(hit.risks.some((x) => x.area === 'security-sensitive'));
  // `author` is a different segment: `auth` must not match `author.ts`
  // or anything under `src/author/`.
  const authorFile = summarizePull(pr(), [file('author.ts')], []);
  assert.ok(!authorFile.risks.some((x) => x.area === 'security-sensitive'));
  const authorDir = summarizePull(pr(), [file('src/author/bio.ts')], []);
  assert.ok(!authorDir.risks.some((x) => x.area === 'security-sensitive'));
  // `-` splits segments, so `crypto` matches `crypto-utils.ts`.
  const cryptoFile = summarizePull(pr(), [file('crypto-utils.ts')], []);
  assert.ok(cryptoFile.risks.some((x) => x.area === 'security-sensitive'));
  // `security` as a directory segment matches.
  const securityDir = summarizePull(pr(), [file('src/security/policy.ts')], []);
  assert.ok(securityDir.risks.some((x) => x.area === 'security-sensitive'));
});

test('isRiskPath matches segments case-insensitively and multi-segment terms', () => {
  assert.equal(isRiskPath('src/Auth/Session.ts', ['auth']), true);
  assert.equal(isRiskPath('src/AUTHOR/bio.ts', ['auth']), false);
  assert.equal(isRiskPath('src/db/migrate/001.sql', ['db/migrate']), true);
  assert.equal(isRiskPath('src/db/migrations/001.sql', ['db/migrate']), false);
  assert.equal(isRiskPath('src/server.ts', ['auth']), false);
  assert.equal(isRiskPath('src/server.ts', ['']), false);
});

test('code without tests is a test gap', () => {
  const r = summarizePull(pr(), [file('src/server.ts')], []);
  assert.equal(r.testGap, true);
  assert.ok(r.risks.some((x) => x.area === 'test-gap'));
});

test('code with tests has no test gap', () => {
  const r = summarizePull(pr(), [file('src/server.ts'), file('src/server.test.ts')], []);
  assert.equal(r.testGap, false);
});

test('large diff is flagged', () => {
  const files = Array.from({ length: 25 }, (_, i) => file(`src/f${i}.ts`));
  const r = summarizePull(pr({ additions: 900, deletions: 200, changed_files: 25 }), files, []);
  assert.ok(r.risks.some((x) => x.area === 'large-diff'));
});

test('lockfile change is flagged', () => {
  const r = summarizePull(pr(), [file('package-lock.json', 500, 400)], []);
  assert.ok(r.risks.some((x) => x.area === 'dependencies'));
});

test('migration change is high risk', () => {
  const r = summarizePull(pr(), [file('migrations/001-add-users.sql')], []);
  assert.equal(r.risk, 'high');
  assert.ok(r.risks.some((x) => x.area === 'data-migration'));
});

test('suggested reviewers are passed through', () => {
  const r = summarizePull(pr(), [file('src/a.ts')], ['bob', 'carol']);
  assert.deepEqual(r.suggestedReviewers, ['bob', 'carol']);
});

// --- Deeper analysis ---

test('added/removed exports are breaking API changes', () => {
  const patch = [
    '--- a/src/api.ts', '+++ b/src/api.ts',
    '@@ -1,2 +1,2 @@',
    '-export const oldFn = () => {};',
    '+export function newFn() {}',
    '+export interface Options { x: number }',
    ' const internal = 1;',
  ].join('\n');
  const r = summarizePull(pr(), [file('src/api.ts', 2, 1, patch), file('src/api.test.ts')], []);
  assert.ok(r.breakingChanges.some((b) => b.kind === 'api' && b.detail.includes('removed export "oldFn"')));
  assert.ok(r.breakingChanges.some((b) => b.kind === 'api' && b.detail.includes('added export "newFn"')));
  assert.ok(r.breakingChanges.some((b) => b.kind === 'api' && b.detail.includes('added export "Options"')));
  assert.ok(r.risks.some((x) => x.area === 'breaking-change'));
});

test('breaking change without tests is needs-work', () => {
  const patch = [
    '--- a/src/api.ts', '+++ b/src/api.ts',
    '@@ -1,1 +1,1 @@',
    '-export const oldFn = () => {};',
  ].join('\n');
  const r = summarizePull(pr(), [file('src/api.ts', 0, 1, patch)], []);
  assert.equal(r.verdict, 'needs-work');
  assert.ok(r.verdictReasons.some((x) => x.includes('breaking change')));
});

test('config/schema file change is a breaking change', () => {
  const r = summarizePull(pr(), [file('tsconfig.json', 2, 1), file('src/x.test.ts')], []);
  assert.ok(r.breakingChanges.some((b) => b.kind === 'config' && b.detail.includes('tsconfig.json')));
  const schema = summarizePull(pr(), [file('schemas/user.schema.json', 3, 0)], []);
  assert.ok(schema.breakingChanges.some((b) => b.kind === 'config'));
});

test('major dependency bump is breaking; minor is not', () => {
  const majorPatch = [
    '--- a/package.json', '+++ b/package.json',
    '@@ -1,4 +1,4 @@',
    '   "dependencies": {',
    '-    "react": "^17.0.2",',
    '+    "react": "^18.2.0",',
    '   }',
  ].join('\n');
  const r = summarizePull(pr(), [file('package.json', 1, 1, majorPatch)], []);
  assert.deepEqual(
    r.dependencyChanges.filter((d) => d.name === 'react'),
    [{ name: 'react', type: 'bumped', from: '^17.0.2', to: '^18.2.0', bump: 'major' }],
  );
  assert.ok(r.breakingChanges.some((b) => b.kind === 'dependency' && b.detail.includes('react')));

  const minorPatch = [
    '--- a/package.json', '+++ b/package.json',
    '@@ -1,4 +1,4 @@',
    '   "dependencies": {',
    '-    "react": "^18.2.0",',
    '+    "react": "^18.3.1",',
    '   }',
  ].join('\n');
  const r2 = summarizePull(pr(), [file('package.json', 1, 1, minorPatch)], []);
  assert.equal(r2.dependencyChanges[0]?.bump, 'minor');
  assert.equal(r2.breakingChanges.length, 0);
});

test('added and removed dependencies are classified', () => {
  const patch = [
    '--- a/package.json', '+++ b/package.json',
    '@@ -1,5 +1,5 @@',
    '   "dependencies": {',
    '-    "left-pad": "1.3.0",',
    '+    "new-dep": "2.0.0",',
    '   }',
  ].join('\n');
  const r = summarizePull(pr(), [file('package.json', 1, 1, patch)], []);
  assert.ok(r.dependencyChanges.some((d) => d.name === 'left-pad' && d.type === 'removed'));
  assert.ok(r.dependencyChanges.some((d) => d.name === 'new-dep' && d.type === 'added'));
  assert.ok(r.breakingChanges.some((b) => b.kind === 'dependency' && b.detail.includes('left-pad')));
});

test('test gaps list per-file coverage, including __tests__ and spec dirs', () => {
  const r = summarizePull(
    pr(),
    [
      file('src/a.ts'), file('src/a.test.ts'),
      file('src/b.ts'),
      file('src/c.ts'), file('__tests__/c.test.ts'),
      file('src/d.ts'), file('spec/d.ts'),
    ],
    [],
  );
  assert.deepEqual(r.testGaps, ['src/b.ts']);
  assert.equal(r.testGap, true);
});

test('generated files are listed separately and excluded from risk scoring', () => {
  const r = summarizePull(
    pr(),
    [file('dist/auth-bundle.min.js', 100, 0), file('package-lock.json', 500, 400)],
    [],
  );
  assert.deepEqual(r.generatedFiles, ['dist/auth-bundle.min.js', 'package-lock.json']);
  assert.ok(!r.risks.some((x) => x.area === 'security-sensitive'), 'auth in a generated bundle must not flag');
  assert.ok(!r.risks.some((x) => x.area === 'test-gap'));
});

test('custom riskPaths from config are honoured', () => {
  const r = summarizePull(pr(), [file('src/payments/billing.ts')], [], { riskPaths: ['payments', 'billing'] });
  assert.ok(r.risks.some((x) => x.area === 'security-sensitive'));
  const plain = summarizePull(pr(), [file('src/payments/billing.ts')], []);
  assert.ok(!plain.risks.some((x) => x.area === 'security-sensitive'));
});

test('small well-tested PR is approved', () => {
  const r = summarizePull(pr(), [file('src/server.ts'), file('src/server.test.ts')], ['bob']);
  assert.equal(r.verdict, 'approve');
  assert.deepEqual(r.verdictReasons, []);
  assert.equal(r.risk, 'low');
});

test('large diff with no description is needs-work', () => {
  const files = Array.from({ length: 25 }, (_, i) => file(`src/f${i}.ts`));
  const r = summarizePull(
    pr({ body: '', additions: 900, deletions: 200, changed_files: 25 }),
    files,
    [],
  );
  assert.equal(r.verdict, 'needs-work');
  assert.ok(r.verdictReasons.some((x) => x.includes('large diff with no description')));
});

test('review is JSON-serializable', () => {
  const r = summarizePull(
    pr(),
    [file('src/api.ts', 2, 1, '+export function f() {}'), file('package-lock.json', 10, 0)],
    ['bob'],
  );
  const roundTripped = JSON.parse(JSON.stringify(r)) as typeof r;
  assert.deepEqual(roundTripped, r);
});

test('custom riskPaths replace the defaults instead of adding to them', () => {
  // docs/configuration.md: arrays are replaced wholesale when set.
  const r = summarizePull(pr(), [file('src/auth/session.ts')], [], { riskPaths: ['payments'] });
  assert.ok(!r.risks.some((x) => x.area === 'security-sensitive'), 'auth is not in the custom list');
  const r2 = summarizePull(pr(), [file('src/payments/billing.ts')], [], { riskPaths: ['payments'] });
  assert.ok(r2.risks.some((x) => x.area === 'security-sensitive'));
});

test('empty riskPaths means nothing is security-sensitive', () => {
  const r = summarizePull(pr(), [file('src/auth/session.ts')], [], { riskPaths: [] });
  assert.ok(!r.risks.some((x) => x.area === 'security-sensitive'));
});

test('a huge lockfile-only change is not a large diff', () => {
  const r = summarizePull(
    pr({ additions: 5000, deletions: 4000 }),
    [file('package-lock.json', 5000, 4000)],
    [],
  );
  assert.ok(!r.risks.some((x) => x.area === 'large-diff'), 'generated-file lines must not count toward diff size');
  assert.ok(r.risks.some((x) => x.area === 'dependencies'), 'lockfile change is still flagged');
});

test('directories named contest/latest/protest are not test directories', () => {
  const r = summarizePull(
    pr(),
    [file('src/contest/utils.ts'), file('src/latest/helpers.ts'), file('src/protest/form.ts')],
    [],
  );
  assert.deepEqual(r.testGaps, ['src/contest/utils.ts', 'src/latest/helpers.ts', 'src/protest/form.ts']);
});

test('a validation schema file is not a database migration', () => {
  const r = summarizePull(pr(), [file('src/schema.ts'), file('src/schema.test.ts')], []);
  assert.ok(!r.risks.some((x) => x.area === 'data-migration'));
  const migration = summarizePull(pr(), [file('db/migrate/001_add_users.rb')], []);
  assert.ok(migration.risks.some((x) => x.area === 'data-migration'));
  assert.equal(migration.risk, 'high');
});

test('package.json hunks are parsed per-hunk, not across hunk boundaries', () => {
  const patch = [
    '--- a/package.json', '+++ b/package.json',
    '@@ -1,3 +1,3 @@',
    '   "dependencies": {',
    '-    "react": "^17.0.2",',
    '+    "react": "^18.2.0",',
    '@@ -10,3 +10,3 @@',
    '-    "build": "tsc",',
    '+    "build": "tsc -b",',
  ].join('\n');
  const r = summarizePull(pr(), [file('package.json', 2, 2, patch)], []);
  assert.deepEqual(
    r.dependencyChanges.map((d) => d.name),
    ['react'],
    'the scripts "build" line in the second hunk is not a dependency',
  );
  assert.ok(r.breakingChanges.some((b) => b.kind === 'config'), 'scripts change is a config change');
});

test('a no-newline marker in a package.json patch is not a config change', () => {
  const patch = [
    '--- a/package.json', '+++ b/package.json',
    '@@ -1,4 +1,4 @@',
    '   "dependencies": {',
    '-    "react": "^18.2.0",',
    '+    "react": "^18.3.1",',
    '\\ No newline at end of file',
    '   }',
  ].join('\n');
  const r = summarizePull(pr(), [file('package.json', 1, 1, patch)], []);
  assert.equal(r.dependencyChanges[0]?.bump, 'minor');
  assert.deepEqual(r.breakingChanges, [], 'the backslash marker must not count as a non-dep change');
});

test('export type re-exports and declare exports are detected', () => {
  const patch = [
    '--- a/src/api.ts', '+++ b/src/api.ts',
    '@@ -1,1 +1,2 @@',
    "+export type { Foo } from './foo';",
    '+export declare function bar(): void;',
  ].join('\n');
  const r = summarizePull(pr(), [file('src/api.ts', 2, 0, patch), file('src/api.test.ts')], []);
  assert.ok(r.breakingChanges.some((b) => b.kind === 'api' && b.detail.includes('added export "Foo"')));
  assert.ok(r.breakingChanges.some((b) => b.kind === 'api' && b.detail.includes('added export "bar"')));
});

test('a non-semver bump has no bump key and round-trips through JSON exactly', () => {
  const patch = [
    '--- a/package.json', '+++ b/package.json',
    '@@ -1,4 +1,4 @@',
    '   "dependencies": {',
    '-    "react": "latest",',
    '+    "react": "1.0.0",',
    '   }',
  ].join('\n');
  const r = summarizePull(pr(), [file('package.json', 1, 1, patch)], []);
  const dep = r.dependencyChanges.find((d) => d.name === 'react');
  assert.ok(dep);
  assert.equal(dep.type, 'bumped');
  assert.ok(!('bump' in dep), 'bump must be absent, not undefined, when versions do not parse as semver');
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test('a PR by a deleted (null-user) author does not throw', () => {
  const ghost = pr({ user: null as unknown as { login: string } });
  const r = summarizePull(ghost, [file('src/a.ts'), file('src/a.test.ts')], []);
  assert.equal(r.author, 'ghost');
});

test('markdown includes verdict, breaking changes, deps and test gaps', () => {
  const patch = [
    '--- a/package.json', '+++ b/package.json',
    '@@ -1,4 +1,4 @@',
    '   "dependencies": {',
    '-    "react": "^17.0.2",',
    '+    "react": "^18.2.0",',
    '   }',
  ].join('\n');
  const r = summarizePull(pr(), [file('src/a.ts'), file('package.json', 1, 1, patch)], []);
  const md = reviewToMarkdown(r);
  assert.ok(md.includes('NEEDS WORK'));
  assert.ok(md.includes('### Breaking changes'));
  assert.ok(md.includes('### Dependency changes'));
  assert.ok(md.includes('react'));
  assert.ok(md.includes('### Missing tests'));
  assert.ok(md.includes('src/a.ts'));
});

test('suggested reviewers show files-touched counts when supplied', () => {
  const r = summarizePull(pr(), [file('src/a.ts')], ['alice', 'bob'], undefined, { alice: 3, bob: 1 });
  assert.deepEqual(r.suggestedReviewers, ['alice', 'bob']);
  assert.deepEqual(r.reviewerFileCounts, { alice: 3, bob: 1 });
  assert.match(r.summary, /Suggested reviewers: @alice \(3 files\), @bob \(1 file\)\./);
  const md = reviewToMarkdown(r);
  assert.match(md, /### Suggested reviewers/);
  assert.match(md, /@alice \(3 files\), @bob \(1 file\)/);
});

test('suggested reviewers render plainly when no counts are supplied', () => {
  const r = summarizePull(pr(), [file('src/a.ts')], ['bob', 'carol']);
  assert.equal(r.reviewerFileCounts, undefined);
  assert.match(r.summary, /Suggested reviewers: @bob, @carol\./);
  assert.match(reviewToMarkdown(r), /@bob, @carol/);
});
