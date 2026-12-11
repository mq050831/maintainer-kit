import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLeaderboard,
  buildLeaderboardFromHistory,
  leaderboardToMarkdown,
  pointsFor,
  tierFor,
} from './leaderboard.js';
import type { CommitInput } from './contributors.js';
import type { MergedPrInput } from './achievements.js';

function commit(login: string, date: string): CommitInput {
  return { author: { login }, commit: { author: { name: login, date } } };
}

function pr(login: string, mergedAt: string | null = '2026-12-01T10:00:00Z'): MergedPrInput {
  return { user: { login }, title: 'PR', labels: [], merged_at: mergedAt };
}

test('point math: commits × 1 + PRs × 5 + reviews × 2', () => {
  assert.equal(pointsFor(0, 0, 0), 0);
  assert.equal(pointsFor(3, 2, 4), 3 + 10 + 8);
  assert.equal(pointsFor(1, 0, 0), 1);
  assert.equal(pointsFor(0, 1, 0), 5);
  assert.equal(pointsFor(0, 0, 1), 2);
  const board = buildLeaderboard([{ login: 'alice', commits: 3, prs: 2, reviews: 4 }]);
  assert.equal(board[0].points, 21);
  assert.equal(board[0].tier, 'Regular');
});

test('tier boundaries: 50 Core, 20 Regular, 8 Rising', () => {
  assert.equal(tierFor(50), 'Core');
  assert.equal(tierFor(49), 'Regular');
  assert.equal(tierFor(20), 'Regular');
  assert.equal(tierFor(19), 'Rising');
  assert.equal(tierFor(8), 'Rising');
  assert.equal(tierFor(7), 'Newcomer');
  assert.equal(tierFor(0), 'Newcomer');
  const board = buildLeaderboard([
    { login: 'core', commits: 50, prs: 0, reviews: 0 },
    { login: 'regular', commits: 20, prs: 0, reviews: 0 },
    { login: 'rising', commits: 8, prs: 0, reviews: 0 },
    { login: 'new', commits: 7, prs: 0, reviews: 0 },
  ]);
  assert.deepEqual(board.map((e) => e.tier), ['Core', 'Regular', 'Rising', 'Newcomer']);
});

test('sorting: points desc, ties break by login asc', () => {
  const board = buildLeaderboard([
    { login: 'zoe', commits: 1, prs: 0, reviews: 0 },
    { login: 'amy', commits: 1, prs: 0, reviews: 0 },
    { login: 'max', commits: 0, prs: 2, reviews: 0 },
  ]);
  assert.deepEqual(board.map((e) => e.login), ['max', 'amy', 'zoe']);
  assert.deepEqual(board.map((e) => e.points), [10, 1, 1]);
});

test('empty input gives an empty board', () => {
  assert.deepEqual(buildLeaderboard([]), []);
  assert.deepEqual(buildLeaderboardFromHistory([], []), []);
});

test('since filters by lastActive; entries without lastActive are kept', () => {
  const board = buildLeaderboard(
    [
      { login: 'old', commits: 10, prs: 0, reviews: 0, lastActive: '2026-11-01T10:00:00Z' },
      { login: 'new', commits: 1, prs: 0, reviews: 0, lastActive: '2026-12-02T10:00:00Z' },
      { login: 'unknown', commits: 1, prs: 0, reviews: 0 },
    ],
    '2026-12-01T00:00:00Z',
  );
  assert.deepEqual(board.map((e) => e.login), ['new', 'unknown']);
  assert.throws(
    () => buildLeaderboard([{ login: 'a', commits: 1, prs: 0, reviews: 0 }], 'not-a-date'),
    /Invalid since date: not-a-date/,
  );
});

test('buildLeaderboardFromHistory aggregates commits, merged PRs and reviews', () => {
  const board = buildLeaderboardFromHistory(
    [commit('alice', '2026-12-01T10:00:00Z'), commit('alice', '2026-12-02T10:00:00Z'), commit('bob', '2026-12-01T10:00:00Z')],
    [pr('alice'), pr('alice', null), pr('bob')],
    { alice: 3, carol: 5 },
  );
  // alice: 2 commits + 1 merged PR + 3 reviews = 2 + 5 + 6 = 13
  // bob:   1 commit + 1 merged PR = 1 + 5 = 6
  // carol: 0 commits + 0 PRs + 5 reviews = 10 (review-only still appears)
  assert.deepEqual(board.map((e) => e.login), ['alice', 'carol', 'bob']);
  assert.deepEqual(board.map((e) => e.points), [13, 10, 6]);
  assert.equal(board[0].commits, 2);
  assert.equal(board[0].prs, 1);
  assert.equal(board[0].reviews, 3);
});

test('buildLeaderboardFromHistory since filters commits and PRs by date', () => {
  const board = buildLeaderboardFromHistory(
    [commit('alice', '2026-11-01T10:00:00Z'), commit('alice', '2026-12-02T10:00:00Z')],
    [pr('alice', '2026-11-15T10:00:00Z'), pr('alice', '2026-12-03T10:00:00Z')],
    undefined,
    '2026-12-01T00:00:00Z',
  );
  assert.equal(board.length, 1);
  assert.equal(board[0].commits, 1);
  assert.equal(board[0].prs, 1);
  assert.equal(board[0].points, 6);
  assert.throws(
    () => buildLeaderboardFromHistory([], [], undefined, 'not-a-date'),
    /Invalid since date: not-a-date/,
  );
});

test('leaderboardToMarkdown renders a ranked table and handles empty input', () => {
  const md = leaderboardToMarkdown(
    [{ login: 'alice', points: 21, prs: 2, commits: 3, reviews: 4, tier: 'Regular' }],
    'last 30 days',
  );
  assert.match(md, /# Leaderboard: last 30 days/);
  assert.match(md, /Total contributors: 1/);
  assert.match(md, /\| 1 \| @alice \| 21 \| 2 \| 3 \| 4 \| Regular \|/);
  assert.match(md, /Points = commits × 1 \+ merged PRs × 5 \+ reviews × 2/);
  const empty = leaderboardToMarkdown([], 'last 30 days');
  assert.match(empty, /Total contributors: 0/);
  assert.match(empty, /No activity in this window/);
});

test('buildLeaderboardFromHistory with since excludes review points (no dates on reviews)', () => {
  const board = buildLeaderboardFromHistory(
    [commit('alice', '2026-12-02T10:00:00Z'), commit('bob', '2020-01-01T10:00:00Z')],
    [pr('alice', '2026-12-03T10:00:00Z'), pr('bob', '2020-01-01T10:00:00Z')],
    { alice: 10, carol: 10 },
    '2026-12-01T00:00:00Z',
  );
  // alice: 1 commit + 1 merged PR + 0 reviews (excluded in a window) = 6
  // bob: pre-window activity excluded entirely
  // carol: review-only, no dated activity in the window, so absent
  assert.deepEqual(board.map((e) => e.login), ['alice']);
  assert.equal(board[0].points, 6);
  assert.equal(board[0].reviews, 0);
});
