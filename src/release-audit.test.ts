import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupPulls, notesToMarkdown, notesToChangelog, isBreakingChange, previousContributorsFromCommits } from './release-notes.js';
import { parseAudit, parseOutdated, scanLicenses, auditToMarkdown } from './audit.js';
import type { GhCommit, GhPull } from './github.js';

function pr(number: number, title: string, labels: string[], opts: { body?: string | null; login?: string } = {}): GhPull {
  return {
    number, title, body: opts.body ?? null, user: { login: opts.login ?? 'alice' },
    labels: labels.map((name) => ({ name })),
    additions: 0, deletions: 0, changed_files: 0, merged_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', state: 'closed',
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

test('release notes list unique contributors and first-timers', () => {
  const notes = groupPulls('v0.2.0', [
    pr(1, 'Add dark mode', ['enhancement'], { login: 'alice' }),
    pr(2, 'Fix crash', ['bug'], { login: 'bob' }),
    pr(3, 'Refactor', [], { login: 'alice' }),
  ], new Set(['alice']));
  assert.deepEqual(notes.contributors, ['alice', 'bob']);
  assert.deepEqual(notes.firstTimers, ['bob']);
  const md = notesToMarkdown(notes);
  assert.ok(md.includes('@alice'));
  assert.ok(md.includes('@bob (first contribution'));
});

test('release notes without previous contributors list no first-timers', () => {
  const notes = groupPulls('v0.2.0', [pr(1, 'Add dark mode', ['enhancement'], { login: 'alice' })]);
  assert.deepEqual(notes.firstTimers, []);
});

function commit(login: string | null, date: string | null): GhCommit {
  return {
    commit: { author: date ? { name: login ?? 'ghost', date } : null },
    author: login ? { login } : null,
  };
}

test('previousContributorsFromCommits returns logins of commits on or before the cutoff', () => {
  const set = previousContributorsFromCommits([
    commit('carol', '2026-11-15T10:00:00Z'), // before the tag
    commit('dave', '2026-12-01T00:00:00Z'), // exactly at the tag instant
    commit('erin', '2026-12-02T00:00:00Z'), // after the tag: not previous
    commit(null, '2026-11-01T00:00:00Z'), // no GitHub login: unattributable
    commit('frank', null), // no date: unattributable
    commit('grace', 'not-a-date'), // unparseable date: skipped
    commit('carol', '2026-11-20T10:00:00Z'), // duplicate login: deduped
  ], '2026-12-01T00:00:00Z');
  assert.deepEqual([...set].sort(), ['carol', 'dave']);
});

test('previousContributorsFromCommits returns an empty set for an unparseable cutoff', () => {
  assert.deepEqual([...previousContributorsFromCommits([commit('carol', '2026-11-15T00:00:00Z')], 'not-a-date')], []);
});

test('first-timer detection uses the union of merged PRs and old commits', () => {
  // Simulates a big repo: `carol`'s only PR predates the 500-PR cap, so
  // the merged-PR source knows only `alice` — but her old commit still
  // proves she contributed before. `dave` has neither, so he is a
  // genuine first-timer.
  const fromPulls = new Set(['alice']);
  const fromCommits = previousContributorsFromCommits(
    [commit('carol', '2026-11-15T10:00:00Z')],
    '2026-12-01T00:00:00Z',
  );
  const previous = new Set([...fromPulls, ...fromCommits]);
  const notes = groupPulls('v0.2.0', [
    pr(1, 'Add dark mode', ['enhancement'], { login: 'alice' }),
    pr(2, 'Fix crash', ['bug'], { login: 'carol' }),
    pr(3, 'Refactor', [], { login: 'dave' }),
  ], previous);
  assert.deepEqual(notes.contributors, ['alice', 'carol', 'dave']);
  assert.deepEqual(notes.firstTimers, ['dave']);
});

test('breaking changes detected from label, feat! and BREAKING CHANGE', () => {
  const byLabel = pr(1, 'Rename API', ['breaking-change']);
  const byBang = pr(2, 'feat!: drop Node 18 support', ['enhancement']);
  const byBody = pr(3, 'Change config format', [], { body: 'BREAKING CHANGE: config keys renamed' });
  const plain = pr(4, 'Add dark mode', ['enhancement']);
  assert.equal(isBreakingChange(byLabel), true);
  assert.equal(isBreakingChange(byBang), true);
  assert.equal(isBreakingChange(byBody), true);
  assert.equal(isBreakingChange(plain), false);
  const notes = groupPulls('v0.2.0', [byLabel, byBang, byBody, plain]);
  assert.equal(notes.breaking.length, 3);
  // Breaking PRs stay in their normal group too.
  assert.equal(notes.features.length, 2);
  const md = notesToMarkdown(notes);
  assert.ok(md.includes('Breaking changes'));
  assert.ok(md.indexOf('Breaking changes') < md.indexOf('Features'));
});

test('a denied breaking change is not breaking, unless an explicit marker wins', () => {
  const denied = pr(5, 'Tidy up', [], { body: 'No breaking changes here' });
  const notBreaking = pr(6, 'Tidy up', [], { body: 'this is not a breaking change' });
  const nonBreaking = pr(7, 'Tidy up', [], { body: 'a non-breaking refactor' });
  const markerWins = pr(8, 'Change config', [], { body: 'No breaking changes in the old API. BREAKING CHANGE: config keys renamed' });
  assert.equal(isBreakingChange(denied), false);
  assert.equal(isBreakingChange(notBreaking), false);
  assert.equal(isBreakingChange(nonBreaking), false);
  assert.equal(isBreakingChange(markerWins), true);
});

test('previousContributorsFromCommits uses the committer date, not the author date', () => {
  // `heidi` authored before the tag but the change landed (was
  // committed/merged) after it, so she is not a previous contributor.
  // `ivan` landed before the tag and is. A commit with no committer
  // date falls back to the author date.
  const withCommitter = (login: string, authorDate: string, committerDate: string | null): GhCommit => ({
    commit: {
      author: { name: login, date: authorDate },
      committer: committerDate ? { name: login, date: committerDate } : null,
    },
    author: { login },
  });
  const set = previousContributorsFromCommits([
    withCommitter('heidi', '2026-11-15T00:00:00Z', '2026-12-05T00:00:00Z'),
    withCommitter('ivan', '2026-11-15T00:00:00Z', '2026-11-20T00:00:00Z'),
    withCommitter('judy', '2026-11-15T00:00:00Z', null),
  ], '2026-12-01T00:00:00Z');
  assert.deepEqual([...set].sort(), ['ivan', 'judy']);
});

test('compare URL built only for real versions', () => {
  const notes = groupPulls('v0.2.0', [pr(1, 'Add dark mode', ['enhancement'])], undefined,
    { since: 'v0.1.0', repoSlug: 'mq050831/maintainer-kit' });
  assert.equal(notes.compareUrl, 'https://github.com/mq050831/maintainer-kit/compare/v0.1.0...v0.2.0');
  const unreleased = groupPulls('Unreleased', [], undefined, { since: 'v0.1.0', repoSlug: 'mq050831/maintainer-kit' });
  assert.equal(unreleased.compareUrl, undefined);
  const sinceLabel = groupPulls('Since v0.1.0', [], undefined, { since: 'v0.1.0', repoSlug: 'mq050831/maintainer-kit' });
  assert.equal(sinceLabel.compareUrl, undefined);
  const noSlug = groupPulls('v0.2.0', [], undefined, { since: 'v0.1.0' });
  assert.equal(noSlug.compareUrl, undefined);
});

test('changelog output is Keep-a-Changelog style with breaking first', () => {
  const notes = groupPulls('v0.2.0', [
    pr(1, 'feat!: drop Node 18', ['enhancement']),
    pr(2, 'Add dark mode', ['enhancement']),
    pr(3, 'Fix crash', ['bug']),
  ]);
  const changelog = notesToChangelog(notes, '2026-12-08');
  assert.ok(changelog.startsWith('## [v0.2.0] - 2026-12-08'));
  assert.ok(changelog.includes('### Breaking changes'));
  assert.ok(changelog.includes('### Added'));
  assert.ok(changelog.includes('### Fixed'));
  assert.ok(changelog.indexOf('Breaking changes') < changelog.indexOf('### Added'));
  assert.ok(changelog.includes('Add dark mode (#2)'));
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

test('audit parser counts info-severity advisories in their own bucket', () => {
  const s = parseAudit({
    vulnerabilities: {
      lodash: { severity: 'high', title: 'Prototype pollution' },
      'info-pkg': { severity: 'info', title: 'Informational advisory' },
      qs: { severity: 'low', title: 'Minor' },
    },
  });
  assert.equal(s.total, 3);
  assert.equal(s.info, 1);
  assert.equal(s.high, 1);
  assert.equal(s.low, 1);
  // Info sorts after low in the detail list (worst severity first).
  assert.deepEqual(s.details.map((d) => d.severity), ['high', 'low', 'info']);
  const md = auditToMarkdown('.', s, { count: 0, major: [], minor: [] });
  assert.ok(md.includes('Vulnerabilities: 3 total (critical 0, high 1, moderate 0, low 1, info 1)'));
  assert.ok(md.includes('[info] **info-pkg**'));
});

test('audit parser counts info-severity v6 advisories', () => {
  const s = parseAudit({
    advisories: {
      1: { module_name: 'old-pkg', severity: 'info', title: 'Old informational advisory', url: '', vulnerable_versions: '<2.0.0' },
    },
  });
  assert.equal(s.total, 1);
  assert.equal(s.info, 1);
  assert.equal(s.low, 0);
});

test('audit markdown omits the info bucket when there are no info advisories', () => {
  const s = parseAudit({
    vulnerabilities: {
      lodash: { severity: 'high', title: 'Prototype pollution' },
    },
  });
  assert.equal(s.info, 0);
  const md = auditToMarkdown('.', s, { count: 0, major: [], minor: [] });
  assert.ok(md.includes('Vulnerabilities: 1 total (critical 0, high 1, moderate 0, low 0)'));
  assert.ok(!md.includes('info'));
});

test('audit parser handles empty input', () => {
  const s = parseAudit({});
  assert.equal(s.total, 0);
  assert.deepEqual(s.top, []);
  assert.deepEqual(s.details, []);
});

test('audit parser surfaces CVE-level detail and fix suggestions', () => {
  const s = parseAudit({
    vulnerabilities: {
      lodash: {
        severity: 'high',
        range: '<4.17.21',
        via: [{ name: 'lodash', title: 'Prototype Pollution in lodash', url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm', range: '<4.17.21' }],
        fixAvailable: { name: 'lodash', version: '4.17.21', isSemVerMajor: false },
      },
      minimist: {
        severity: 'critical',
        range: '<1.2.7',
        via: ['minimist'],
        fixAvailable: { name: 'minimist', version: '1.2.8', isSemVerMajor: true },
      },
      qs: { severity: 'low', title: 'Minor', via: [], fixAvailable: false },
    },
  });
  assert.equal(s.total, 3);
  assert.equal(s.details[0].name, 'minimist');
  const lodash = s.details.find((d) => d.name === 'lodash')!;
  assert.equal(lodash.title, 'Prototype Pollution in lodash');
  assert.equal(lodash.url, 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm');
  assert.equal(lodash.range, '<4.17.21');
  assert.equal(lodash.fixSuggestion, 'update lodash to >=4.17.21');
  const minimist = s.details.find((d) => d.name === 'minimist')!;
  assert.ok(minimist.title.includes('via minimist'));
  assert.ok(minimist.fixSuggestion!.includes('major version bump'));
  const qs = s.details.find((d) => d.name === 'qs')!;
  assert.equal(qs.fixAvailable, false);
  assert.equal(qs.fixSuggestion, undefined);
  const md = auditToMarkdown('.', s, { count: 0, major: [], minor: [] });
  assert.ok(md.includes('GHSA-35jh-r3h4-6jhm'));
  assert.ok(md.includes('update lodash to >=4.17.21'));
  assert.ok(md.includes('no fix available'));
});

test('license scan counts licenses and flags non-permissive ones', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-licenses-'));
  try {
    const pkg = (name: string, license: string) => {
      mkdirSync(join(dir, 'node_modules', name), { recursive: true });
      writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, license }));
    };
    pkg('a', 'MIT');
    pkg('b', 'MIT');
    pkg('c', 'Apache-2.0');
    pkg('d', 'GPL-3.0');
    mkdirSync(join(dir, 'node_modules', '@scope', 'e'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', '@scope', 'e', 'package.json'), JSON.stringify({ name: '@scope/e', license: 'ISC' }));
    const s = scanLicenses(dir);
    assert.equal(s.available, true);
    assert.equal(s.total, 5);
    assert.equal(s.counts['MIT'], 2);
    assert.equal(s.counts['Apache-2.0'], 1);
    assert.equal(s.counts['ISC'], 1);
    assert.deepEqual(s.nonPermissive, ['d']);
    const md = auditToMarkdown(dir, parseAudit({}), { count: 0, major: [], minor: [] }, s);
    assert.ok(md.includes('MIT: 2'));
    assert.ok(md.includes('Non-permissive licenses detected'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('license scan reports unavailable without node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-nolic-'));
  try {
    const s = scanLicenses(dir);
    assert.equal(s.available, false);
    const md = auditToMarkdown(dir, parseAudit({}), { count: 0, major: [], minor: [] }, s);
    assert.ok(md.includes('Licenses unavailable (run npm install)'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('license scan flags parenthesised non-permissive expressions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-licenses-paren-'));
  try {
    const pkg = (name: string, license: string) => {
      mkdirSync(join(dir, 'node_modules', name), { recursive: true });
      writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, license }));
    };
    pkg('a', '(GPL-3.0 OR MIT)');
    pkg('b', '(GPL-3.0)');
    pkg('c', 'MIT OR Apache-2.0');
    const s = scanLicenses(dir);
    // The old check never matched the '(' on the first alternative, so
    // both GPL packages slipped through as permissive.
    assert.deepEqual(s.nonPermissive, ['a', 'b']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test('auditToMarkdown lists minor updates, not just major ones', () => {
  const md = auditToMarkdown('.', parseAudit({}), parseOutdated({
    typescript: { current: '5.6.2', wanted: '5.6.3', latest: '5.7.2' },
    undici: { current: '5.28.0', wanted: '5.28.4', latest: '6.19.0' },
  }));
  assert.match(md, /### Major updates available/);
  assert.match(md, /undici.*5\.28\.0 to 6\.19\.0/);
  assert.match(md, /### Minor updates available/);
  assert.match(md, /typescript.*5\.6\.2 to 5\.7\.2/);
});

test('scoped conventional-commit bang markers are breaking changes', () => {
  assert.equal(isBreakingChange(pr(1, 'feat(api)!: drop the v1 endpoint', ['enhancement'])), true);
  assert.equal(isBreakingChange(pr(2, 'fix(core)!: change error shape', ['bug'])), true);
  assert.equal(isBreakingChange(pr(3, 'feat(api): add a new endpoint', ['enhancement'])), false);
});

test('a PR by a deleted (null-user) author does not throw', () => {
  const ghost = { ...pr(1, 'Add dark mode', ['enhancement']), user: null } as unknown as GhPull;
  const notes = groupPulls('v0.2.0', [ghost]);
  assert.deepEqual(notes.contributors, ['ghost']);
  assert.ok(notes.features[0].includes('@ghost'));
});

test('outdated parser skips entries with no current or latest version', () => {
  const s = parseOutdated({
    bare: {},
    partial: { current: '1.0.0' },
    complete: { current: '1.0.0', wanted: '1.0.0', latest: '2.0.0' },
  });
  // An entry with no current or latest version is unclassifiable, not
  // outdated: the old code coerced the missing field to '' and filed
  // it as a major or minor update.
  assert.equal(s.count, 1);
  assert.deepEqual(s.major, [{ name: 'complete', current: '1.0.0', wanted: '1.0.0', latest: '2.0.0' }]);
  assert.deepEqual(s.minor, []);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('audit parser ignores a malformed fixAvailable instead of rendering undefined', () => {
  const s = parseAudit({
    vulnerabilities: {
      weird: { severity: 'high', title: 'Weird', fixAvailable: { name: 'weird' } },
    },
  });
  assert.equal(s.details[0].fixAvailable, false);
  assert.equal(s.details[0].fixSuggestion, undefined);
  const md = auditToMarkdown('.', s, { count: 0, major: [], minor: [] });
  assert.ok(!md.includes('undefined'));
  assert.ok(md.includes('no fix available'));
});

test('audit parser tolerates v6 advisories without a module name', () => {
  const s = parseAudit({
    advisories: {
      1: { severity: 'high', title: 'Old advisory', url: '', vulnerable_versions: '<2.0.0' },
    },
  });
  assert.equal(s.total, 1);
  assert.equal(s.details[0].name, 'unknown');
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('license scan reads the legacy licenses array and flags dual licensing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-licenses-dual-'));
  try {
    const pkg = (name: string, contents: unknown) => {
      mkdirSync(join(dir, 'node_modules', name), { recursive: true });
      writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify(contents));
    };
    pkg('legacy', { name: 'legacy', licenses: [{ type: 'GPL-3.0' }] });
    pkg('dual', { name: 'dual', license: 'MIT OR GPL-3.0' });
    pkg('ok', { name: 'ok', license: 'MIT OR Apache-2.0' });
    const s = scanLicenses(dir);
    assert.equal(s.total, 3);
    assert.equal(s.counts['GPL-3.0'], 1);
    assert.deepEqual([...s.nonPermissive].sort(), ['dual', 'legacy']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('license scan follows symlinked package dirs (pnpm layout)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-licenses-link-'));
  try {
    const real = join(dir, 'real-pkg');
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, 'package.json'), JSON.stringify({ name: 'linked', license: 'MIT' }));
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    symlinkSync(real, join(dir, 'node_modules', 'linked'));
    const s = scanLicenses(dir);
    assert.equal(s.total, 1);
    assert.equal(s.counts['MIT'], 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('audit markdown does not claim Clean when the registry was unreachable', () => {
  const warnings = [
    'npm audit produced no result (registry unreachable?). Vulnerability counts are incomplete, not necessarily zero.',
  ];
  const md = auditToMarkdown('dir', parseAudit(null), parseOutdated(null), undefined, warnings);
  assert.match(md, /registry unreachable/);
  assert.doesNotMatch(md, /Clean: no vulnerabilities/, 'zero counts from a failed audit are not a clean audit');
});
