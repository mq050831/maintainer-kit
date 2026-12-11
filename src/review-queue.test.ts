import assert from 'node:assert/strict';
import test from 'node:test';
import { rankReviewQueue, reviewQueueToMarkdown, type ReviewQueueInput } from './review-queue.js';

const NOW = new Date('2026-12-08T12:00:00Z');

function pr(overrides: Partial<ReviewQueueInput> = {}): ReviewQueueInput {
  return {
    number: 1,
    title: 'Some PR',
    author: 'alice',
    createdAt: '2026-12-07T12:00:00Z',
    updatedAt: '2026-12-07T12:00:00Z',
    additions: 10,
    deletions: 5,
    changedFiles: 1,
    reviews: [],
    ...overrides,
  };
}

test('older PRs rank above newer ones', () => {
  const ranked = rankReviewQueue([
    pr({ number: 1, createdAt: '2026-12-07T12:00:00Z', updatedAt: '2026-12-07T12:00:00Z' }),
    pr({ number: 2, createdAt: '2026-11-08T12:00:00Z', updatedAt: '2026-11-08T12:00:00Z' }),
  ], NOW);
  assert.deepEqual(ranked.map((p) => p.number), [2, 1]);
  assert.ok(ranked[0].score > ranked[1].score);
});

test('age points cap at 30 and wait points cap at 14', () => {
  const ranked = rankReviewQueue([
    pr({ createdAt: '2026-01-01T12:00:00Z', updatedAt: '2026-01-01T12:00:00Z' }),
  ], NOW);
  // 30 (age cap) + 14 (wait cap) + 0 (small diff) + 15 (no reviews) = 59
  assert.equal(ranked[0].score, 59);
});

test('larger diffs rank higher, capped at 10 size points', () => {
  const ranked = rankReviewQueue([
    pr({ number: 1, additions: 10, deletions: 0 }),
    pr({ number: 2, additions: 400, deletions: 100 }),
    pr({ number: 3, additions: 5000, deletions: 5000 }),
  ], NOW);
  // #2 (500 lines) and #3 (10,000 lines) both hit the +10 size cap, so
  // they tie and break by number; both sit above the small PR.
  assert.deepEqual(ranked.map((p) => p.number), [2, 3, 1]);
  assert.equal(ranked[0].score, ranked[1].score, 'both hit the +10 size cap');
  assert.ok(ranked[0].score > ranked[2].score);
});

test('PRs with no reviews rank above reviewed ones', () => {
  const ranked = rankReviewQueue([
    pr({ number: 1, reviews: [{ state: 'COMMENTED' }] }),
    pr({ number: 2, reviews: [] }),
    pr({ number: 3, reviews: [{ state: 'CHANGES_REQUESTED' }] }),
  ], NOW);
  assert.deepEqual(ranked.map((p) => p.number), [2, 1, 3]);
});

test('approved PRs rank lowest, below commented and changes-requested ones', () => {
  const ranked = rankReviewQueue([
    pr({ number: 1, reviews: [{ state: 'APPROVED' }] }),
    pr({ number: 2, reviews: [{ state: 'COMMENTED' }] }),
    pr({ number: 3, reviews: [{ state: 'CHANGES_REQUESTED' }] }),
    pr({ number: 4, reviews: [] }),
  ], NOW);
  assert.deepEqual(ranked.map((p) => p.number), [4, 2, 3, 1]);
  assert.equal(ranked[3].score, 0, 'approved score clamps at 0');
});

test('the latest decisive review wins over earlier ones', () => {
  const ranked = rankReviewQueue([
    pr({ number: 1, reviews: [{ state: 'CHANGES_REQUESTED' }, { state: 'APPROVED' }] }),
    pr({ number: 2, reviews: [{ state: 'APPROVED' }, { state: 'CHANGES_REQUESTED' }] }),
  ], NOW);
  // #1 is approved (lowest), #2 is changes-requested (higher).
  assert.deepEqual(ranked.map((p) => p.number), [2, 1]);
});

test('failing checks bump urgency above an otherwise identical PR', () => {
  const ranked = rankReviewQueue([
    pr({ number: 1, checks: { state: 'success', total: 3 } }),
    pr({ number: 2, checks: { state: 'failure', total: 3 } }),
    pr({ number: 3, checks: { state: 'pending', total: 3 } }),
  ], NOW);
  assert.deepEqual(ranked.map((p) => p.number), [2, 3, 1]);
});

test('wait time (days since updated) matters independently of age', () => {
  const ranked = rankReviewQueue([
    pr({ number: 1, createdAt: '2026-11-08T12:00:00Z', updatedAt: '2026-12-07T12:00:00Z' }),
    pr({ number: 2, createdAt: '2026-11-08T12:00:00Z', updatedAt: '2026-11-18T12:00:00Z' }),
  ], NOW);
  assert.deepEqual(ranked.map((p) => p.number), [2, 1]);
});

test('ties break by PR number ascending', () => {
  const ranked = rankReviewQueue([pr({ number: 9 }), pr({ number: 3 }), pr({ number: 5 })], NOW);
  assert.deepEqual(ranked.map((p) => p.number), [3, 5, 9]);
  assert.ok(ranked.every((p) => p.score === ranked[0].score));
});

test('empty list ranks to an empty list', () => {
  assert.deepEqual(rankReviewQueue([], NOW), []);
});

test('unparseable dates score 0 for age/wait instead of throwing', () => {
  const ranked = rankReviewQueue([pr({ createdAt: 'not-a-date', updatedAt: 'also-bad' })], NOW);
  assert.equal(ranked[0].score, 15, 'only the no-reviews points');
});

test('reviewQueueToMarkdown renders the ranking with reasons', () => {
  const md = reviewQueueToMarkdown(rankReviewQueue([
    pr({ number: 7, title: 'Fix the thing', author: 'bob' }),
  ], NOW));
  assert.match(md, /# Review queue \(1\)/);
  assert.match(md, /#7: Fix the thing/);
  assert.match(md, /@bob/);
  assert.match(md, /no reviews yet/);
});

test('reviewQueueToMarkdown shows the PR number once per row', () => {
  const md = reviewQueueToMarkdown(rankReviewQueue([
    pr({ number: 7, title: 'Fix the thing', author: 'bob' }),
  ], NOW));
  // One PR column: the old table had both a "#" column and a "#N: title"
  // column, repeating the number in every row.
  assert.match(md, /\| PR \| Author \| Score \| Why \|/);
  assert.doesNotMatch(md, /\| # \| PR \|/);
  assert.equal((md.match(/#7/g) ?? []).length, 1);
});

test('reviewQueueToMarkdown puts an optional note before the footer', () => {
  const md = reviewQueueToMarkdown(rankReviewQueue([
    pr({ number: 7, title: 'Fix the thing', author: 'bob' }),
  ], NOW), 'Showing the 1 oldest-waiting open PR.');
  assert.ok(md.indexOf('Showing the 1 oldest-waiting open PR.') < md.indexOf('> Generated by maintainer-kit.'));
  assert.ok(md.trimEnd().endsWith('> Generated by maintainer-kit.'));
});

test('reviewQueueToMarkdown handles an empty queue', () => {
  assert.match(reviewQueueToMarkdown([]), /No open pull requests awaiting review/);
});

test('reviewQueueToMarkdown escapes pipes in titles', () => {
  const md = reviewQueueToMarkdown(rankReviewQueue([
    pr({ number: 7, title: 'Fix | break', author: 'bob' }),
  ], NOW));
  assert.ok(md.includes('| #7: Fix \\| break | @bob |'));
});

test('missing diff stats (list-endpoint shape) score 0 for size, never NaN', () => {
  // GitHub's list-PR endpoint returns no additions/deletions/changedFiles;
  // the queue must not produce NaN scores for those items.
  const ranked = rankReviewQueue([
    pr({ number: 1, title: 'Old PR', author: 'alice', additions: undefined, deletions: undefined, changedFiles: undefined }),
  ], NOW);
  assert.equal(Number.isNaN(ranked[0].score), false);
  assert.ok(ranked[0].score >= 0);
  assert.ok(!ranked[0].reasons.some((r) => r.includes('NaN')));
});

test('a dismissed approval is not ready to merge', () => {
  const ranked = rankReviewQueue([
    pr({ reviews: [{ state: 'APPROVED' }, { state: 'DISMISSED' }] }),
  ], NOW);
  // 1d old (+1) + 1d untouched (+1) + 0 size + 8 dismissed = 10. The old
  // code ignored DISMISSED and kept the -20 "approved" score.
  assert.equal(ranked[0].score, 10);
  assert.ok(ranked[0].reasons.some((r) => r.includes('approval dismissed')));
  // A re-approval after the dismissal counts again.
  const reapproved = rankReviewQueue([
    pr({ reviews: [{ state: 'APPROVED' }, { state: 'DISMISSED' }, { state: 'APPROVED' }] }),
  ], NOW);
  assert.equal(reapproved[0].score, 0);
  assert.ok(reapproved[0].reasons.some((r) => r.includes('approved: ready to merge')));
});
