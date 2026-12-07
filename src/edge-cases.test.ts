// Edge-case tests for the pure functions: duplicate-detection similarity
// thresholds, stale-day boundaries, contributor since-filtering, changelog
// rendering, audit license edge cases, and invalid config shapes.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import { findDuplicates } from './triage.js';
import { findStale } from './stale.js';
import { summarizeContributors } from './contributors.js';
import { groupPulls, notesToChangelog, notesToMarkdown } from './release-notes.js';
import { scanLicenses, auditToMarkdown, parseAudit } from './audit.js';
import { loadConfig } from './config.js';
import type { GhPull } from './github.js';

// ---------------------------------------------------------------------------
// Duplicate detection thresholds
// ---------------------------------------------------------------------------

describe('findDuplicates similarity thresholds', () => {
  test('identical titles score exactly 1', () => {
    const matches = findDuplicates(
      { title: 'Crash on startup every time' },
      [{ number: 1, title: 'Crash on startup every time' }],
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].score, 1);
  });

  test('exactly at the 0.5 threshold is included', () => {
    // Base tokens {alpha, beta, gamma}; other adds 3 more: 3/6 = 0.5.
    const matches = findDuplicates(
      { title: 'alpha beta gamma' },
      [{ number: 1, title: 'alpha beta gamma delta epsilon zeta' }],
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].score, 0.5);
  });

  test('just below 0.5 is excluded', () => {
    // Intersection 4, union 9 -> 0.444...
    const matches = findDuplicates(
      { title: 'alpha beta gamma delta epsilon' },
      [{ number: 1, title: 'alpha beta gamma delta zeta eta theta iota' }],
    );
    assert.deepEqual(matches, []);
  });

  test('just above 0.5 is included', () => {
    // Intersection 4, union 7 -> 0.571...
    const matches = findDuplicates(
      { title: 'alpha beta gamma delta epsilon' },
      [{ number: 1, title: 'alpha beta gamma delta zeta eta' }],
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].score, 0.571);
  });

  test('an empty base title matches nothing', () => {
    assert.deepEqual(
      findDuplicates({ title: '' }, [{ number: 1, title: 'alpha beta gamma' }]),
      [],
    );
  });

  test('an empty other title never matches', () => {
    assert.deepEqual(
      findDuplicates({ title: 'alpha beta gamma' }, [{ number: 1, title: '' }]),
      [],
    );
  });

  test('an other title of only stopwords never matches', () => {
    assert.deepEqual(
      findDuplicates({ title: 'alpha beta gamma' }, [{ number: 1, title: 'the bug in the' }]),
      [],
    );
  });

  test('stopwords in the middle do not change the score', () => {
    // 'the'/'on'/'of' are stopwords, so both titles tokenize to
    // {crash, startup, login} -> score 1.
    const matches = findDuplicates(
      { title: 'The crash on startup of login' },
      [{ number: 1, title: 'crash startup login' }],
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].score, 1);
  });
});

// ---------------------------------------------------------------------------
// Stale day boundaries
// ---------------------------------------------------------------------------

describe('findStale day boundaries', () => {
  const NOW = new Date('2026-12-08T12:00:00Z');
  const DAY_MS = 24 * 60 * 60 * 1000;

  function item(number: number, updatedAt: string, labels: string[] = []) {
    return { number, title: `Item ${number}`, updated_at: updatedAt, labels: labels.map((name) => ({ name })) };
  }
  function daysAgo(n: number): string {
    return new Date(NOW.getTime() - n * DAY_MS).toISOString();
  }

  test('one day below the threshold is excluded', () => {
    assert.deepEqual(findStale([item(1, daysAgo(29))], 30, NOW), []);
  });

  test('just under the threshold (30 days minus 1 hour) is excluded', () => {
    const updated = new Date(NOW.getTime() - 30 * DAY_MS + 60 * 60 * 1000).toISOString();
    assert.deepEqual(findStale([item(1, updated)], 30, NOW), []);
  });

  test('just over the threshold (30 days plus 1 second) is included', () => {
    const updated = new Date(NOW.getTime() - 30 * DAY_MS - 1000).toISOString();
    const stale = findStale([item(1, updated)], 30, NOW);
    assert.equal(stale.length, 1);
    assert.equal(stale[0].daysStale, 30);
  });

  test('an item updated in the future is never stale', () => {
    const updated = new Date(NOW.getTime() + DAY_MS).toISOString();
    assert.deepEqual(findStale([item(1, updated)], 30, NOW), []);
  });

  test('an exempt label anywhere in the label list exempts the item', () => {
    const stale = findStale(
      [
        item(1, daysAgo(90), ['bug', 'PiNnEd', 'help wanted']),
        item(2, daysAgo(90), ['bug', 'wontfix']),
        item(3, daysAgo(90), ['bug']),
      ],
      30,
      NOW,
      ['pinned', 'WONTFIX'],
    );
    assert.deepEqual(stale.map((s) => s.number), [3]);
  });

  test('a zero-day threshold includes everything updated at or before now', () => {
    const stale = findStale([item(1, daysAgo(0)), item(2, daysAgo(1))], 0, NOW);
    assert.deepEqual(stale.map((s) => s.number), [2, 1]);
    assert.equal(stale[0].daysStale, 1);
    assert.equal(stale[1].daysStale, 0);
  });
});

// ---------------------------------------------------------------------------
// Contributor since-filtering
// ---------------------------------------------------------------------------

describe('summarizeContributors since-filtering', () => {
  function commit(login: string | null, name: string, date: string) {
    return { author: login ? { login } : null, commit: { author: { name, date } } };
  }

  test('a commit exactly at since is included (on/after)', () => {
    const summary = summarizeContributors(
      [
        commit('alice', 'Alice', '2026-12-01T00:00:00Z'),
        commit('bob', 'Bob', '2026-11-30T23:59:59Z'),
      ],
      '2026-12-01T00:00:00Z',
    );
    assert.deepEqual(summary.map((s) => s.login), ['alice']);
  });

  test('a commit one second before since is excluded', () => {
    const summary = summarizeContributors(
      [commit('alice', 'Alice', '2026-11-30T23:59:59Z')],
      '2026-12-01T00:00:00Z',
    );
    assert.deepEqual(summary, []);
  });

  test('since splits one contributor into only their in-window commits', () => {
    const summary = summarizeContributors(
      [
        commit('alice', 'Alice', '2026-10-01T10:00:00Z'),
        commit('alice', 'Alice', '2026-12-02T10:00:00Z'),
        commit('alice', 'Alice', '2026-12-03T10:00:00Z'),
      ],
      '2026-12-01T00:00:00Z',
    );
    assert.equal(summary.length, 1);
    assert.equal(summary[0].commits, 2);
    assert.equal(summary[0].firstSeen, '2026-12-02T10:00:00Z');
    assert.equal(summary[0].lastSeen, '2026-12-03T10:00:00Z');
  });

  test('a commit with an unparseable date is skipped when since is set', () => {
    const summary = summarizeContributors(
      [
        commit('alice', 'Alice', 'not-a-date'),
        commit('bob', 'Bob', '2026-12-02T10:00:00Z'),
      ],
      '2026-12-01T00:00:00Z',
    );
    assert.deepEqual(summary.map((s) => s.login), ['bob']);
  });

  test('a null-login commit merges with the same author name as a login', () => {
    const summary = summarizeContributors([
      commit(null, 'Dana', '2026-12-01T10:00:00Z'),
      commit('Dana', 'Dana', '2026-12-02T10:00:00Z'),
    ]);
    assert.equal(summary.length, 1);
    assert.equal(summary[0].login, 'Dana');
    assert.equal(summary[0].commits, 2);
  });

  test('a commit with a login but no author date is skipped', () => {
    const summary = summarizeContributors([
      { author: { login: 'alice' }, commit: { author: null } },
      commit('bob', 'Bob', '2026-12-01T10:00:00Z'),
    ]);
    assert.deepEqual(summary.map((s) => s.login), ['bob']);
  });

  test('three-way ordering ties break by login ascending', () => {
    const summary = summarizeContributors([
      commit('zoe', 'Zoe', '2026-12-01T10:00:00Z'),
      commit('amy', 'Amy', '2026-12-01T10:00:00Z'),
      commit('max', 'Max', '2026-12-01T10:00:00Z'),
    ]);
    assert.deepEqual(summary.map((s) => s.login), ['amy', 'max', 'zoe']);
  });
});

// ---------------------------------------------------------------------------
// Changelog formatting
// ---------------------------------------------------------------------------

describe('notesToChangelog formatting', () => {
  function pr(number: number, title: string, labels: string[], opts: { body?: string | null; login?: string } = {}): GhPull {
    return {
      number, title, body: opts.body ?? null, user: { login: opts.login ?? 'alice' },
      labels: labels.map((name) => ({ name })),
      additions: 0, deletions: 0, changed_files: 0,
      merged_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', state: 'closed',
    };
  }

  test('no breaking changes means no Breaking changes section', () => {
    const notes = groupPulls('v0.2.0', [pr(1, 'Add dark mode', ['enhancement'])]);
    const changelog = notesToChangelog(notes, '2026-12-08');
    assert.ok(!changelog.includes('### Breaking changes'));
    assert.ok(changelog.includes('### Added'));
    assert.ok(changelog.includes('Add dark mode (#1)'));
  });

  test('docs and other changes merge into the Changed section', () => {
    const notes = groupPulls('v0.2.0', [
      pr(1, 'Update README', ['documentation']),
      pr(2, 'Refactor internals', []),
    ]);
    const changelog = notesToChangelog(notes, '2026-12-08');
    assert.ok(changelog.includes('### Changed'));
    assert.ok(changelog.includes('Update README (#1)'));
    assert.ok(changelog.includes('Refactor internals (#2)'));
    assert.ok(!changelog.includes('### Documentation'), 'docs do not get their own section in changelog form');
  });

  test('breaking section is present and first when breaking changes exist', () => {
    const notes = groupPulls('v0.2.0', [
      pr(1, 'Add dark mode', ['enhancement']),
      pr(2, 'feat!: drop Node 18', ['enhancement']),
    ]);
    const changelog = notesToChangelog(notes, '2026-12-08');
    assert.ok(changelog.includes('### Breaking changes'));
    assert.ok(changelog.includes('feat!: drop Node 18 (#2)'));
    assert.ok(changelog.indexOf('### Breaking changes') < changelog.indexOf('### Added'));
  });

  test('compare URL appears in the changelog for a real version', () => {
    const notes = groupPulls('v0.2.0', [pr(1, 'Add dark mode', ['enhancement'])], undefined,
      { since: 'v0.1.0', repoSlug: 'mq050831/maintainer-kit' });
    const changelog = notesToChangelog(notes, '2026-12-08');
    assert.ok(changelog.includes('[Full changelog](https://github.com/mq050831/maintainer-kit/compare/v0.1.0...v0.2.0)'));
  });

  test('an empty release renders a dated header and the no-PRs line', () => {
    const changelog = notesToChangelog(groupPulls('v0.3.0', []), '2026-12-08');
    assert.ok(changelog.startsWith('## [v0.3.0] - 2026-12-08'));
    assert.ok(changelog.includes('_No merged pull requests in this range._'));
    assert.ok(!changelog.includes('### Contributors'));
  });

  test('contributors section marks first-timers in the changelog', () => {
    const notes = groupPulls('v0.2.0', [
      pr(1, 'Add dark mode', ['enhancement'], { login: 'alice' }),
      pr(2, 'Fix crash', ['bug'], { login: 'bob' }),
    ], new Set(['alice']));
    const changelog = notesToChangelog(notes, '2026-12-08');
    assert.ok(changelog.includes('### Contributors'));
    assert.ok(changelog.includes('- @alice'));
    assert.ok(changelog.includes('- @bob — first contribution 🎉'));
  });

  test('Markdown notes omit the Breaking section when there are none', () => {
    const md = notesToMarkdown(groupPulls('v0.2.0', [pr(1, 'Add dark mode', ['enhancement'])]));
    assert.ok(!md.includes('Breaking changes'));
  });
});

// ---------------------------------------------------------------------------
// Audit license edge cases
// ---------------------------------------------------------------------------

describe('scanLicenses edge cases', () => {
  function withModules(setup: (dir: string) => void): string {
    const dir = mkdtempSync(join(tmpdir(), 'mk-lic-'));
    setup(dir);
    return dir;
  }
  function pkg(dir: string, name: string, contents: unknown): void {
    mkdirSync(join(dir, 'node_modules', name), { recursive: true });
    writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify(contents));
  }

  test('a package.json without a license field counts as UNKNOWN', () => {
    const dir = withModules((d) => pkg(d, 'a', { name: 'a', version: '1.0.0' }));
    try {
      const s = scanLicenses(dir);
      assert.equal(s.available, true);
      assert.equal(s.total, 1);
      assert.equal(s.counts['UNKNOWN'], 1);
      assert.deepEqual(s.nonPermissive, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('license as an object or an array is read', () => {
    const dir = withModules((d) => {
      pkg(d, 'a', { name: 'a', license: { type: 'MIT' } });
      pkg(d, 'b', { name: 'b', license: [{ type: 'MIT' }, { type: 'Apache-2.0' }] });
      pkg(d, 'c', { name: 'c', license: { type: '' } });
    });
    try {
      const s = scanLicenses(dir);
      assert.equal(s.total, 3);
      assert.equal(s.counts['MIT'], 1);
      assert.equal(s.counts['MIT / Apache-2.0'], 1);
      // Note: an empty-string license type is counted under '' (not
      // 'UNKNOWN') — licenseOf returns '' and only null/undefined fall
      // back to UNKNOWN. Minor quirk, asserted as-is.
      assert.equal(s.counts[''], 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the whole GPL family is flagged, permissive licenses are not', () => {
    const dir = withModules((d) => {
      pkg(d, 'gpl', { name: 'gpl', license: 'GPL-3.0' });
      pkg(d, 'agpl', { name: 'agpl', license: 'AGPL-3.0-only' });
      pkg(d, 'lgpl', { name: 'lgpl', license: 'LGPL-2.1' });
      pkg(d, 'sspl', { name: 'sspl', license: 'SSPL-1.0' });
      pkg(d, 'busl', { name: 'busl', license: 'BUSL-1.1' });
      pkg(d, 'epl', { name: 'epl', license: 'EPL-2.0' });
      pkg(d, 'mit', { name: 'mit', license: 'MIT' });
      pkg(d, 'bsd', { name: 'bsd', license: 'BSD-3-Clause' });
      pkg(d, 'cc0', { name: 'cc0', license: 'CC0-1.0' });
    });
    try {
      const s = scanLicenses(dir);
      assert.equal(s.total, 9);
      assert.deepEqual([...s.nonPermissive].sort(), ['agpl', 'busl', 'epl', 'gpl', 'lgpl', 'sspl']);
      const md = auditToMarkdown(dir, parseAudit({}), { count: 0, major: [], minor: [] }, s);
      assert.match(md, /Non-permissive licenses detected/);
      assert.ok(md.includes('**gpl**'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an unreadable package.json is skipped, not fatal', () => {
    const dir = withModules((d) => {
      pkg(d, 'good', { name: 'good', license: 'MIT' });
      mkdirSync(join(d, 'node_modules', 'broken'), { recursive: true });
      writeFileSync(join(d, 'node_modules', 'broken', 'package.json'), '{ not json');
    });
    try {
      const s = scanLicenses(dir);
      assert.equal(s.total, 1);
      assert.equal(s.counts['MIT'], 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('plain files and dot-directories inside node_modules are skipped', () => {
    const dir = withModules((d) => {
      pkg(d, 'good', { name: 'good', license: 'MIT' });
      writeFileSync(join(d, 'node_modules', 'loose-file.txt'), 'hello');
      mkdirSync(join(d, 'node_modules', '.bin'), { recursive: true });
      writeFileSync(join(d, 'node_modules', '.bin', 'package.json'), JSON.stringify({ name: '.bin', license: 'GPL-3.0' }));
    });
    try {
      const s = scanLicenses(dir);
      assert.equal(s.total, 1);
      assert.deepEqual(s.nonPermissive, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Invalid config shapes
// ---------------------------------------------------------------------------

describe('loadConfig invalid shapes', () => {
  async function withConfig(contents: string, fn: (dir: string) => void): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'mk-cfg-'));
    try {
      writeFileSync(join(dir, '.maintainerkit.json'), contents);
      fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test('null JSON throws', async () => {
    await withConfig('null', (dir) => {
      assert.throws(() => loadConfig(dir), /expected a JSON object/);
    });
  });

  test('scalar JSON throws', async () => {
    await withConfig('42', (dir) => {
      assert.throws(() => loadConfig(dir), /expected a JSON object/);
    });
    await withConfig('"hello"', (dir) => {
      assert.throws(() => loadConfig(dir), /expected a JSON object/);
    });
  });

  test('an empty config file throws naming the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mk-cfg-empty-'));
    try {
      const file = join(dir, '.maintainerkit.json');
      writeFileSync(file, '');
      assert.throws(() => loadConfig(dir), (err: unknown) => {
        assert.ok((err as Error).message.includes(file));
        assert.ok((err as Error).message.includes('Invalid JSON'));
        return true;
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a non-numeric staleDaysIssue is rejected', async () => {
    await withConfig(JSON.stringify({ staleDaysIssue: 'thirty' }), (dir) => {
      assert.throws(() => loadConfig(dir), /staleDaysIssue/);
    });
  });
});
