import assert from 'node:assert/strict';
import test from 'node:test';
import { contributorsToMarkdown, summarizeContributors } from './contributors.js';

function commit(login: string | null, name: string, date: string) {
  return { author: login ? { login } : null, commit: { author: { name, date } } };
}

test('groups commits by login, sorted by count desc', () => {
  const summary = summarizeContributors([
    commit('alice', 'Alice', '2026-12-01T10:00:00Z'),
    commit('bob', 'Bob', '2026-12-02T10:00:00Z'),
    commit('alice', 'Alice', '2026-12-03T10:00:00Z'),
    commit('alice', 'Alice', '2026-12-04T10:00:00Z'),
  ]);
  assert.deepEqual(summary.map((s) => s.login), ['alice', 'bob']);
  assert.equal(summary[0].commits, 3);
  assert.equal(summary[1].commits, 1);
});

test('falls back to commit author name when login is null', () => {
  const summary = summarizeContributors([
    commit(null, 'Carol', '2026-12-01T10:00:00Z'),
    commit(null, 'Carol', '2026-12-05T10:00:00Z'),
    commit('alice', 'Alice', '2026-12-02T10:00:00Z'),
  ]);
  assert.deepEqual(summary.map((s) => s.login), ['Carol', 'alice']);
  assert.equal(summary[0].commits, 2);
});

test('tracks first and last seen dates', () => {
  const summary = summarizeContributors([
    commit('alice', 'Alice', '2026-12-05T10:00:00Z'),
    commit('alice', 'Alice', '2026-12-01T10:00:00Z'),
    commit('alice', 'Alice', '2026-12-03T10:00:00Z'),
  ]);
  assert.equal(summary[0].firstSeen, '2026-12-01T10:00:00Z');
  assert.equal(summary[0].lastSeen, '2026-12-05T10:00:00Z');
});

test('since filters out older commits', () => {
  const summary = summarizeContributors(
    [
      commit('alice', 'Alice', '2026-11-01T10:00:00Z'),
      commit('alice', 'Alice', '2026-12-02T10:00:00Z'),
      commit('bob', 'Bob', '2026-11-15T10:00:00Z'),
    ],
    '2026-12-01T00:00:00Z',
  );
  assert.deepEqual(summary.map((s) => s.login), ['alice']);
  assert.equal(summary[0].commits, 1);
});

test('skips commits with neither login nor author name', () => {
  const summary = summarizeContributors([
    { author: null, commit: { author: null } },
    commit('alice', 'Alice', '2026-12-01T10:00:00Z'),
  ]);
  assert.deepEqual(summary.map((s) => s.login), ['alice']);
});

test('ties break by login ascending for a deterministic order', () => {
  const summary = summarizeContributors([
    commit('zoe', 'Zoe', '2026-12-01T10:00:00Z'),
    commit('amy', 'Amy', '2026-12-01T10:00:00Z'),
  ]);
  assert.deepEqual(summary.map((s) => s.login), ['amy', 'zoe']);
});

test('empty input gives an empty summary', () => {
  assert.deepEqual(summarizeContributors([]), []);
});

test('an invalid since date throws instead of silently disabling the filter', () => {
  assert.throws(
    () => summarizeContributors([commit('alice', 'Alice', '2026-12-01T10:00:00Z')], 'not-a-date'),
    /Invalid since date: not-a-date/,
  );
});

test('a commit with an unparseable date is skipped even without since', () => {
  const summary = summarizeContributors([
    commit('alice', 'Alice', 'not-a-date'),
    commit('bob', 'Bob', '2026-12-02T10:00:00Z'),
  ]);
  assert.deepEqual(summary.map((s) => s.login), ['bob']);
});

test('first/last seen compare as instants, not strings', () => {
  // '2026-12-01T10:00:00.500Z' is later than '2026-12-01T10:00:00Z',
  // but sorts before it as a string ('.' < 'Z').
  const summary = summarizeContributors([
    commit('alice', 'Alice', '2026-12-01T10:00:00Z'),
    commit('alice', 'Alice', '2026-12-01T10:00:00.500Z'),
  ]);
  assert.equal(summary[0].firstSeen, '2026-12-01T10:00:00Z');
  assert.equal(summary[0].lastSeen, '2026-12-01T10:00:00.500Z');
});

test('contributorsToMarkdown renders a ranked table', () => {
  const md = contributorsToMarkdown(
    [
      { login: 'alice', commits: 3, firstSeen: '2026-12-01T10:00:00Z', lastSeen: '2026-12-05T10:00:00Z' },
      { login: 'bob', commits: 1, firstSeen: '2026-12-02T10:00:00Z', lastSeen: '2026-12-02T10:00:00Z' },
    ],
    'last 30 days',
  );
  assert.match(md, /# Contributors: last 30 days/);
  assert.match(md, /Total contributors: 2/);
  assert.match(md, /\| 1 \| @alice \| 3 \| 2026-12-01 \| 2026-12-05 \|/);
  assert.match(md, /\| 2 \| @bob \| 1 \| 2026-12-02 \| 2026-12-02 \|/);
});

test('contributorsToMarkdown handles an empty summary', () => {
  const md = contributorsToMarkdown([], 'last 30 days');
  assert.match(md, /Total contributors: 0/);
  assert.match(md, /No commits in this window/);
});

test('contributorsToMarkdown names the repo in the heading when given a slug', () => {
  const md = contributorsToMarkdown([], 'last 30 days', 'octo/demo');
  assert.match(md, /^# Contributors: octo\/demo - last 30 days/m);
});

test('contributorsToMarkdown separates thousands in commit counts', () => {
  const md = contributorsToMarkdown(
    [{ login: 'alice', commits: 1234, firstSeen: '2026-12-01T10:00:00Z', lastSeen: '2026-12-05T10:00:00Z' }],
    'last 30 days',
  );
  assert.match(md, /\| 1 \| @alice \| 1,234 \| 2026-12-01 \| 2026-12-05 \|/);
});
