// Tests for activity trends (src/trends.ts): pure week bucketing, bar
// rendering, Markdown output, and the live gather with stubbed fetch
// (no network).
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import {
  bucketTrends,
  DEFAULT_WEEKS,
  fetchTrends,
  MAX_WEEKS,
  renderBar,
  trendsToMarkdown,
  type TrendsReport,
} from './trends.js';

const originalFetch = globalThis.fetch;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    return handler(String(input), init);
  }) as typeof fetch;
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

function commit(login: string, date: string) {
  return { author: { login }, commit: { author: { name: login, date } } };
}

function issue(number: number, created_at: string, isPr = false) {
  return {
    number,
    title: `item ${number}`,
    body: null,
    user: { login: 'a' },
    labels: [],
    created_at,
    updated_at: created_at,
    comments: 0,
    ...(isPr ? { pull_request: {} } : {}),
  };
}

// Fixed "now": Monday 2026-12-07 12:00 UTC, so week boundaries fall on
// Mondays and the math is easy to check by hand.
const NOW = new Date('2026-12-07T12:00:00Z');

// ---------------------------------------------------------------------------
// Pure bucketing
// ---------------------------------------------------------------------------

test('bucketTrends puts commits, PRs, and issues in the right weeks, oldest first', () => {
  const buckets = bucketTrends(
    [
      commit('alice', '2026-12-07T08:00:00Z'), // current week
      commit('alice', '2026-12-06T08:00:00Z'), // current week (Sun)
      commit('bob', '2026-12-01T08:00:00Z'), // current week (Tue, 6 days ago)
      commit('bob', '2026-11-25T08:00:00Z'), // 12 days ago: previous week
      commit('bob', '2026-11-10T08:00:00Z'), // 27 days ago: 4th week back
      commit('future', '2026-12-08T08:00:00Z'), // future-dated: current week
      commit('old', '2026-01-01T08:00:00Z'), // outside the window: skipped
      commit('bad', 'not-a-date'), // unparseable: skipped
    ],
    [
      issue(1, '2026-12-05T08:00:00Z', true), // PR, current week
      issue(2, '2026-11-30T08:00:00Z'), // issue, previous week
      issue(3, '2026-11-30T08:00:00Z', true), // PR, previous week
      issue(4, '2026-01-01T08:00:00Z'), // outside the window: skipped
    ],
    4,
    NOW,
  );
  assert.equal(buckets.length, 4);
  // Week starts: 2026-11-09, 2026-11-16, 2026-11-23, 2026-11-30.
  assert.deepEqual(buckets.map((b) => b.weekStart), ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
  assert.deepEqual(buckets[0], { weekStart: '2026-11-09', commits: 1, prs: 0, issues: 0 });
  assert.deepEqual(buckets[1], { weekStart: '2026-11-16', commits: 0, prs: 0, issues: 0 });
  assert.deepEqual(buckets[2], { weekStart: '2026-11-23', commits: 1, prs: 1, issues: 1 });
  assert.deepEqual(buckets[3], { weekStart: '2026-11-30', commits: 4, prs: 1, issues: 0 });
});

test('bucketTrends with no activity returns all-zero buckets', () => {
  const buckets = bucketTrends([], [], 2, NOW);
  assert.deepEqual(buckets, [
    { weekStart: '2026-11-23', commits: 0, prs: 0, issues: 0 },
    { weekStart: '2026-11-30', commits: 0, prs: 0, issues: 0 },
  ]);
});

test('bucketTrends puts an item exactly on a week boundary in the week starting then', () => {
  // NOW is 2026-12-07T12:00:00Z; 8 weeks start 2026-10-12, 10-19,
  // 10-26, 11-02, 11-09, 11-16, 11-23, 11-30. A boundary instant
  // belongs to the bucket starting then, not the one ending then.
  const buckets = bucketTrends(
    [
      commit('a', '2026-11-30T12:00:00Z'), // exactly 1 week ago: last bucket
      commit('b', '2026-11-23T12:00:00Z'), // exactly 2 weeks ago: bucket 6
      commit('c', '2026-10-12T12:00:00Z'), // exactly 8 weeks ago: bucket 0 (window start)
      commit('d', '2026-12-07T12:00:00Z'), // exactly now: last bucket
    ],
    [],
    8,
    NOW,
  );
  assert.deepEqual(buckets.map((b) => b.weekStart), [
    '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02',
    '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30',
  ]);
  assert.equal(buckets[0].commits, 1, 'window-start boundary lands in the first bucket');
  assert.equal(buckets[6].commits, 1, '2-week boundary lands in the 2026-11-23 bucket');
  assert.equal(buckets[7].commits, 2, '1-week boundary and now land in the last bucket');
  assert.equal(buckets.slice(1, 6).reduce((s, b) => s + b.commits, 0), 0);
});

// ---------------------------------------------------------------------------
// Bars and Markdown
// ---------------------------------------------------------------------------

test('renderBar scales to the max and never exceeds the width', () => {
  assert.equal(renderBar(0, 10), '');
  assert.equal(renderBar(10, 10), '#'.repeat(30));
  assert.equal(renderBar(5, 10), '#'.repeat(15));
  assert.equal(renderBar(1, 100), '#', 'a nonzero value always shows at least one #');
  assert.equal(renderBar(5, 0), '', 'max 0 means no activity to scale');
  assert.ok(renderBar(7, 10, 10).length <= 10);
});

test('trendsToMarkdown renders three charts, totals, and an empty-repo note', () => {
  const buckets = bucketTrends(
    [commit('a', '2026-12-07T08:00:00Z')],
    [issue(1, '2026-12-06T08:00:00Z', true)],
    2,
    NOW,
  );
  const report: TrendsReport = {
    repo: 'octocat/hello-world',
    weeks: 2,
    windowStart: buckets[0].weekStart,
    windowEnd: '2026-12-07',
    capped: false,
    totals: { commits: 1, prs: 1, issues: 0 },
    buckets,
  };
  const md = trendsToMarkdown(report);
  assert.match(md, /Activity trends: octocat\/hello-world \(last 2 weeks\)/);
  assert.match(md, /Commits per week \(total 1, avg 0\.5\/week\)/);
  assert.match(md, /PRs opened per week \(total 1/);
  assert.match(md, /Issues opened per week \(total 0/);
  assert.match(md, /2026-12-07/);
  assert.match(md, /#/); // at least one bar
  assert.doesNotMatch(md, /lower bounds/);

  const empty: TrendsReport = {
    ...report,
    totals: { commits: 0, prs: 0, issues: 0 },
    buckets: bucketTrends([], [], 2, NOW),
  };
  assert.match(trendsToMarkdown(empty), /No commits, PRs, or issues in the last 2 weeks/);

  const capped: TrendsReport = { ...report, capped: true };
  assert.match(trendsToMarkdown(capped), /lower bounds/);
});

test('the report is JSON-serializable', () => {
  const buckets = bucketTrends([commit('a', '2026-12-07T08:00:00Z')], [], 2, NOW);
  const report: TrendsReport = {
    repo: 'o/r',
    weeks: 2,
    windowStart: buckets[0].weekStart,
    windowEnd: '2026-12-07',
    capped: false,
    totals: { commits: 1, prs: 0, issues: 0 },
    buckets,
  };
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});

// ---------------------------------------------------------------------------
// Live gathering (stubbed fetch)
// ---------------------------------------------------------------------------

test('fetchTrends gathers commits and issues/PRs and buckets them', async () => {
  const calls: string[] = [];
  stubFetch((url) => {
    calls.push(url);
    if (url.includes('/commits')) {
      const page = new URL(url).searchParams.get('page');
      if (page !== '1') return json([]);
      return json([
        commit('alice', '2026-12-07T08:00:00Z'),
        commit('bob', '2026-11-30T08:00:00Z'),
      ]);
    }
    if (url.includes('/issues?state=all')) {
      const page = new URL(url).searchParams.get('page');
      if (page !== '1') return json([]);
      return json([
        issue(1, '2026-12-05T08:00:00Z', true),
        issue(2, '2026-11-29T08:00:00Z'),
      ]);
    }
    throw new Error(`unexpected URL: ${url}`);
  });

  const gh = new GitHub();
  const report = await fetchTrends(gh, 'o', 'r', 2, NOW);
  assert.equal(report.repo, 'o/r');
  assert.equal(report.weeks, 2);
  assert.equal(report.capped, false);
  assert.deepEqual(report.totals, { commits: 2, prs: 1, issues: 1 });
  assert.equal(report.buckets.length, 2);
  // The commits endpoint was asked for the window start as `since`.
  const commitsCall = calls.find((c) => c.includes('/commits'));
  assert.ok(commitsCall?.includes('since=2026-11-23'), commitsCall);
  // The issues walk stops at the first short page (2 pages max here: the
  // empty page 2 ends it, never an unbounded walk).
  assert.ok(calls.filter((c) => c.includes('/issues?state=all')).length <= 2);
});

test('fetchTrends flags capped when a list hits its limit', async () => {
  stubFetch((url) => {
    if (url.includes('/commits')) {
      // 300 commits on page 1..3 (listCommits caps at 3 pages / 300).
      const page = Number(new URL(url).searchParams.get('page'));
      if (page > 3) return json([]);
      return json(Array.from({ length: 100 }, (_, i) => commit('a', '2026-12-07T08:00:00Z')));
    }
    if (url.includes('/issues?state=all')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  });

  const gh = new GitHub();
  const report = await fetchTrends(gh, 'o', 'r', 2, NOW);
  assert.equal(report.capped, true);
  assert.equal(report.totals.commits, 300);
  assert.match(trendsToMarkdown(report), /lower bounds/);
});

test('fetchTrends on an empty repo returns all-zero buckets, not an error', async () => {
  stubFetch((url) => {
    if (url.includes('/commits') || url.includes('/issues?state=all')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  });

  const gh = new GitHub();
  const report = await fetchTrends(gh, 'o', 'r', DEFAULT_WEEKS, NOW);
  assert.deepEqual(report.totals, { commits: 0, prs: 0, issues: 0 });
  assert.equal(report.buckets.length, DEFAULT_WEEKS);
  assert.match(trendsToMarkdown(report), /No commits, PRs, or issues/);
});

test('fetchTrends rejects out-of-range weeks', async () => {
  const gh = new GitHub();
  await assert.rejects(() => fetchTrends(gh, 'o', 'r', 0, NOW), /Invalid weeks/);
  await assert.rejects(() => fetchTrends(gh, 'o', 'r', MAX_WEEKS + 1, NOW), /Invalid weeks/);
});

test('fetchTrends propagates API errors instead of returning empty data', async () => {
  stubFetch(() => new Response('{"message":"Not Found"}', { status: 404 }));

  const gh = new GitHub();
  await assert.rejects(() => fetchTrends(gh, 'o', 'r', 2, NOW), /GitHub API 404/);
});
