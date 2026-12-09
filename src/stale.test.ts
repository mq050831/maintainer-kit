import assert from 'node:assert/strict';
import test from 'node:test';
import { findStale, staleToMarkdown } from './stale.js';

const NOW = new Date('2026-12-08T12:00:00Z');

function item(number: number, daysAgo: number, labels: string[] = []) {
  const updated = new Date(NOW.getTime() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
  return {
    number,
    title: `Issue ${number}`,
    updated_at: updated,
    labels: labels.map((name) => ({ name })),
  };
}

test('finds items untouched for the threshold, most-stale first', () => {
  const stale = findStale(
    [item(1, 10), item(2, 90), item(3, 45), item(4, 5)],
    30,
    NOW,
  );
  assert.deepEqual(stale.map((s) => s.number), [2, 3]);
  assert.deepEqual(stale.map((s) => s.daysStale), [90, 45]);
});

test('an item updated exactly threshold days ago is stale', () => {
  const stale = findStale([item(1, 30)], 30, NOW);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].daysStale, 30);
});

test('exempt labels keep an item out, case-insensitively', () => {
  const stale = findStale(
    [item(1, 90, ['pinned']), item(2, 90, ['Pinned']), item(3, 90, ['keep'])],
    30,
    NOW,
    ['pinned'],
  );
  assert.deepEqual(stale.map((s) => s.number), [3]);
});

test('no exempt labels means nothing is excluded', () => {
  const stale = findStale([item(1, 90, ['pinned'])], 30, NOW);
  assert.equal(stale.length, 1);
});

test('items with an unparseable updated_at are skipped', () => {
  const bad = { number: 1, title: 'Bad date', updated_at: 'not-a-date', labels: [] };
  assert.deepEqual(findStale([bad, item(2, 40)], 30, NOW).map((s) => s.number), [2]);
});

test('empty input gives an empty report', () => {
  assert.deepEqual(findStale([], 30, NOW), []);
});

test('staleToMarkdown renders issues and PRs with thresholds', () => {
  const md = staleToMarkdown({
    issues: [{ number: 2, title: 'Old bug', daysStale: 90 }],
    prs: [{ number: 5, title: 'Stale PR', daysStale: 45 }],
    daysIssue: 30,
    daysPR: 14,
  });
  assert.match(md, /Stale issues: 1 \(threshold: 30 days\)/);
  assert.match(md, /Stale PRs: 1 \(threshold: 14 days\)/);
  assert.match(md, /#2: Old bug \(90d stale\)/);
  assert.match(md, /#5: Stale PR \(45d stale\)/);
});

test('staleToMarkdown handles empty sections', () => {
  const md = staleToMarkdown({ issues: [], prs: [], daysIssue: 30, daysPR: 14 });
  assert.match(md, /No items stale for 30\+ days/);
  assert.match(md, /No items stale for 14\+ days/);
});

test('staleToMarkdown names the repo in the heading when given a slug', () => {
  const md = staleToMarkdown({ issues: [], prs: [], daysIssue: 30, daysPR: 14 }, 'octo/demo');
  assert.match(md, /^# Stale report: octo\/demo/m);
});

test('staleToMarkdown separates thousands in counts', () => {
  const md = staleToMarkdown({
    issues: Array.from({ length: 1200 }, (_, i) => ({ number: i + 1, title: `Issue ${i + 1}`, daysStale: 90 })),
    prs: [],
    daysIssue: 30,
    daysPR: 14,
  });
  assert.match(md, /Stale issues: 1,200 \(threshold: 30 days\)/);
});
