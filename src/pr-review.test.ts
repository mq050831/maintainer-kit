import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizePull } from './pr-review.js';
import type { GhFile, GhPull } from './github.js';

function pr(over: Partial<GhPull> = {}): GhPull {
  return {
    number: 42, title: 'Add login', body: 'Adds login flow with tests.',
    user: { login: 'alice' }, labels: [], additions: 10, deletions: 2,
    changed_files: 1, merged_at: null, state: 'open', ...over,
  };
}
function file(filename: string, additions = 10, deletions = 0): GhFile {
  return { filename, status: 'added', additions, deletions };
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
