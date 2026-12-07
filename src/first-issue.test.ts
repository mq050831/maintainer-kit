// Tests for first-issue ranking (src/first-issue.ts): label bonuses and
// caps, body/comment/age penalties, ranking order, and Markdown output.
// All pure — no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { firstIssuesToMarkdown, rankFirstIssues, type FirstIssueInput } from './first-issue.js';

const NOW = new Date('2026-12-08T00:00:00Z');

function issue(overrides: Partial<FirstIssueInput> = {}): FirstIssueInput {
  return {
    number: 1,
    title: 'Fix a typo',
    body: 'A short description of the typo.',
    labels: [],
    comments: 0,
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

test('a good-first-issue label ranks above a plain issue', () => {
  const ranked = rankFirstIssues([
    issue({ number: 2, labels: [] }),
    issue({ number: 1, labels: [{ name: 'good first issue' }] }),
  ], NOW);
  assert.equal(ranked[0].number, 1);
  assert.ok(ranked[0].score > ranked[1].score);
  assert.match(ranked[0].reasons.join(' '), /good first issue/);
});

test('label bonus is capped at +30', () => {
  const [ranked] = rankFirstIssues([
    issue({ labels: [{ name: 'good first issue' }, { name: 'help wanted' }, { name: 'beginner-friendly' }] }),
  ], NOW);
  // 50 base + 30 capped labels + 10 short body + 5 no comments = 95.
  assert.equal(ranked.score, 95);
  assert.match(ranked.reasons.join(' '), /capped at \+30/);
});

test('security labels are heavily penalized', () => {
  const [ranked] = rankFirstIssues([
    issue({ labels: [{ name: 'good first issue' }, { name: 'security' }] }),
  ], NOW);
  // 50 + 25 label + 10 body + 5 comments - 30 security = 60.
  assert.equal(ranked.score, 60);
  assert.match(ranked.reasons.join(' '), /security/);
});

test('very long bodies and many comments are penalized', () => {
  const [ranked] = rankFirstIssues([
    issue({ body: 'x'.repeat(6000), comments: 25 }),
  ], NOW);
  // 50 - 15 long body - 20 many comments = 15.
  assert.equal(ranked.score, 15);
  assert.match(ranked.reasons.join(' '), /very long body/);
  assert.match(ranked.reasons.join(' '), /25 comments/);
});

test('empty bodies are penalized; medium bodies are neutral', () => {
  const [empty] = rankFirstIssues([issue({ body: '' })], NOW);
  const [medium] = rankFirstIssues([issue({ body: 'x'.repeat(3000) })], NOW);
  // Empty: 50 - 10 + 5 = 45. Medium: 50 + 0 + 5 = 55.
  assert.equal(empty.score, 45);
  assert.equal(medium.score, 55);
});

test('old stale issues are penalized', () => {
  const [stale] = rankFirstIssues([
    issue({ created_at: '2026-01-01T00:00:00Z' }),
  ], NOW);
  // 50 + 10 body + 5 comments - 15 stale = 50.
  assert.equal(stale.score, 50);
  assert.match(stale.reasons.join(' '), /stale/);

  const [warn] = rankFirstIssues([
    issue({ created_at: '2026-09-01T00:00:00Z' }),
  ], NOW);
  // 98 days old: -5 → 60.
  assert.equal(warn.score, 60);
});

test('ranking order follows score, ties break by issue number', () => {
  const ranked = rankFirstIssues([
    issue({ number: 9, labels: [{ name: 'help wanted' }] }),
    issue({ number: 3, labels: [{ name: 'help wanted' }] }),
    issue({ number: 5 }),
  ], NOW);
  assert.deepEqual(ranked.map((r) => r.number), [3, 9, 5]);
});

test('scores clamp to 0–100', () => {
  const [worst] = rankFirstIssues([
    issue({
      labels: [{ name: 'security' }],
      body: 'x'.repeat(9000),
      comments: 99,
      created_at: '2020-01-01T00:00:00Z',
    }),
  ], NOW);
  // 50 - 30 - 15 - 20 - 15 = -30 → clamped to 0.
  assert.equal(worst.score, 0);
});

test('plain string labels work as well as label objects', () => {
  const [ranked] = rankFirstIssues([
    issue({ labels: ['good-first-issue'] }),
  ], NOW);
  assert.ok(ranked.score > 50);
  assert.match(ranked.reasons.join(' '), /good-first-issue/);
});

test('firstIssuesToMarkdown renders a table and handles an empty list', () => {
  const ranked = rankFirstIssues([
    issue({ number: 7, labels: [{ name: 'good first issue' }] }),
    issue({ number: 8 }),
  ], NOW);
  const md = firstIssuesToMarkdown(ranked);
  assert.match(md, /# Good first issues/);
  assert.match(md, /\| 7 \| Fix a typo \| 90 \|/);
  assert.match(md, /\| 8 \| Fix a typo \| 65 \|/);
  assert.equal(firstIssuesToMarkdown([]), 'No first-issue candidates found.');
});
