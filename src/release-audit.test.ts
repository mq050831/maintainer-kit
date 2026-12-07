import assert from 'node:assert/strict';
import test from 'node:test';
import { groupPulls, notesToMarkdown } from './release-notes.js';
import { parseAudit, parseOutdated } from './audit.js';
import type { GhPull } from './github.js';

function pr(number: number, title: string, labels: string[]): GhPull {
  return {
    number, title, body: null, user: { login: 'alice' },
    labels: labels.map((name) => ({ name })),
    additions: 0, deletions: 0, changed_files: 0, merged_at: '2026-12-01T00:00:00Z', state: 'closed',
  };
}

test('release notes group by label', () => {
  const notes = groupPulls('v0.2.0', [
    pr(1, 'Add dark mode', ['enhancement']),
    pr(2, 'Fix crash on start', ['bug']),
    pr(3, 'Update README', ['documentation']),
    pr(4, 'Refactor internals', []),
  ]);
  assert.equal(notes.features.length, 1);
  assert.equal(notes.fixes.length, 1);
  assert.equal(notes.docs.length, 1);
  assert.equal(notes.other.length, 1);
  const md = notesToMarkdown(notes);
  assert.ok(md.includes('## v0.2.0'));
  assert.ok(md.includes('Add dark mode (#1)'));
  assert.ok(md.includes('Fix crash on start (#2)'));
});

test('empty release notes say so', () => {
  const md = notesToMarkdown(groupPulls('v0.3.0', []));
  assert.ok(md.includes('No merged pull requests'));
});

test('audit parser counts severities', () => {
  const s = parseAudit({
    vulnerabilities: {
      lodash: { severity: 'high', title: 'Prototype pollution' },
      minimist: { severity: 'critical', title: 'RCE' },
      qs: { severity: 'low', title: 'Minor' },
    },
  });
  assert.equal(s.total, 3);
  assert.equal(s.critical, 1);
  assert.equal(s.high, 1);
  assert.equal(s.low, 1);
  assert.equal(s.top[0].name, 'minimist');
});

test('audit parser handles empty input', () => {
  const s = parseAudit({});
  assert.equal(s.total, 0);
  assert.deepEqual(s.top, []);
});

test('outdated parser separates major from minor', () => {
  const s = parseOutdated({
    typescript: { current: '4.9.5', wanted: '4.9.5', latest: '5.9.0' },
    lodash: { current: '4.17.20', wanted: '4.17.21', latest: '4.17.21' },
  });
  assert.equal(s.count, 2);
  assert.equal(s.major.length, 1);
  assert.equal(s.major[0].name, 'typescript');
  assert.equal(s.minor.length, 1);
});
