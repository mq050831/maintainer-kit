import assert from 'node:assert/strict';
import test from 'node:test';
import {
  achievementsToMarkdown,
  evaluateAchievements,
  type MergedPrInput,
} from './achievements.js';
import type { CommitInput } from './contributors.js';

function commit(login: string, date: string): CommitInput {
  return { author: { login }, commit: { author: { name: login, date } } };
}

function pr(login: string, labels: string[] = [], mergedAt: string | null = '2026-12-01T10:00:00Z'): MergedPrInput {
  return { user: { login }, title: 'PR', labels: labels.map((name) => ({ name })), merged_at: mergedAt };
}

function ids(login: string, commits: CommitInput[] = [], prs: MergedPrInput[] = [], reviews?: Record<string, number>): string[] {
  const found = evaluateAchievements(commits, prs, reviews).find((e) => e.login === login);
  return found ? found.achievements.map((a) => a.id) : [];
}

test('first PR: one merged PR earns it, unmerged does not', () => {
  assert.deepEqual(ids('alice', [], [pr('alice')]), ['first-pr']);
  assert.deepEqual(ids('alice', [], [pr('alice', [], null)]), []);
  assert.deepEqual(ids('alice', [], [pr('alice', [], 'not-a-date')]), []);
});

test('ten PRs: 10 merged PRs earn it, 9 do not', () => {
  const ten = Array.from({ length: 10 }, () => pr('alice'));
  const nine = Array.from({ length: 9 }, () => pr('alice'));
  assert.ok(ids('alice', [], ten).includes('ten-prs'));
  assert.ok(!ids('alice', [], nine).includes('ten-prs'));
  // 10 merged PRs also earn first-pr.
  assert.deepEqual(ids('alice', [], ten), ['first-pr', 'ten-prs']);
});

test('reviewer: 5+ reviews earn it, 4 do not, missing review data skips it', () => {
  assert.ok(ids('alice', [], [pr('alice')], { alice: 5 }).includes('reviewer'));
  assert.ok(!ids('alice', [], [pr('alice')], { alice: 4 }).includes('reviewer'));
  assert.ok(!ids('alice', [], [pr('alice')]).includes('reviewer'));
  assert.ok(!ids('alice', [], [pr('alice')], {}).includes('reviewer'));
});

test('bug hunter: 3+ merged PRs labeled bug (case-insensitive), 2 do not', () => {
  const three = [pr('alice', ['Bug']), pr('alice', ['bug']), pr('alice', ['BUG'])];
  const two = [pr('alice', ['bug']), pr('alice', ['bug'])];
  assert.ok(ids('alice', [], three).includes('bug-hunter'));
  assert.ok(!ids('alice', [], two).includes('bug-hunter'));
  // An unmerged bug PR does not count.
  const twoPlusUnmerged = [...two, pr('alice', ['bug'], null)];
  assert.ok(!ids('alice', [], twoPlusUnmerged).includes('bug-hunter'));
});

test('docs hero: 3+ merged PRs labeled documentation or docs, 2 do not', () => {
  const mixed = [pr('alice', ['documentation']), pr('alice', ['docs']), pr('alice', ['Documentation'])];
  assert.ok(ids('alice', [], mixed).includes('docs-hero'));
  const two = [pr('alice', ['docs']), pr('alice', ['docs'])];
  assert.ok(!ids('alice', [], two).includes('docs-hero'));
});

test('streak keeper: commits on 7 consecutive days earn it, 6 do not', () => {
  const seven = Array.from({ length: 7 }, (_, i) =>
    commit('alice', `2026-12-0${i + 1}T10:00:00Z`));
  const six = Array.from({ length: 6 }, (_, i) =>
    commit('alice', `2026-12-0${i + 1}T10:00:00Z`));
  assert.ok(ids('alice', seven).includes('streak-keeper'));
  assert.ok(!ids('alice', six).includes('streak-keeper'));
  // A gap breaks the streak: 4 + 4 days with a day missing is not 7.
  const gapped = [
    ...Array.from({ length: 4 }, (_, i) => commit('alice', `2026-12-0${i + 1}T10:00:00Z`)),
    ...Array.from({ length: 4 }, (_, i) => commit('alice', `2026-12-0${i + 6}T10:00:00Z`)),
  ];
  assert.ok(!ids('alice', gapped).includes('streak-keeper'));
});

test('night owl: 5+ commits at 00:00–04:59 earn it, 4 do not', () => {
  const five = Array.from({ length: 5 }, (_, i) =>
    commit('alice', `2026-12-0${i + 1}T02:30:00Z`));
  const four = Array.from({ length: 4 }, (_, i) =>
    commit('alice', `2026-12-0${i + 1}T02:30:00Z`));
  assert.ok(ids('alice', five).includes('night-owl'));
  assert.ok(!ids('alice', four).includes('night-owl'));
  // 05:00 is outside the band; 00:00 is inside it.
  const boundary = [
    ...Array.from({ length: 4 }, (_, i) => commit('alice', `2026-12-0${i + 1}T00:00:00Z`)),
    commit('alice', '2026-12-05T05:00:00Z'),
  ];
  assert.ok(!ids('alice', boundary).includes('night-owl'));
  const atMidnight = [
    ...Array.from({ length: 4 }, (_, i) => commit('alice', `2026-12-0${i + 1}T00:00:00Z`)),
    commit('alice', '2026-12-05T00:00:00Z'),
  ];
  assert.ok(ids('alice', atMidnight).includes('night-owl'));
});

test('weekend warrior: 5+ commits on Sat/Sun earn it, 4 do not', () => {
  // 2026-12-05 is a Saturday, 2026-12-06 a Sunday.
  const five = [
    commit('alice', '2026-12-05T10:00:00Z'),
    commit('alice', '2026-12-05T11:00:00Z'),
    commit('alice', '2026-12-05T12:00:00Z'),
    commit('alice', '2026-12-06T10:00:00Z'),
    commit('alice', '2026-12-06T11:00:00Z'),
  ];
  const four = five.slice(0, 4);
  assert.ok(ids('alice', five).includes('weekend-warrior'));
  assert.ok(!ids('alice', four).includes('weekend-warrior'));
  // Weekday commits do not count.
  const weekdays = Array.from({ length: 5 }, (_, i) =>
    commit('alice', `2026-12-0${i + 7}T10:00:00Z`)); // Mon 2026-12-07 onwards
  assert.ok(!ids('alice', weekdays).includes('weekend-warrior'));
});

test('comeback kid: a 90+ day gap followed by a commit earns it, 89 days do not', () => {
  // 2026-01-01 → 2026-04-01 is exactly 90 days.
  const comeback = [commit('alice', '2026-01-01T10:00:00Z'), commit('alice', '2026-04-01T10:00:00Z')];
  assert.ok(ids('alice', comeback).includes('comeback-kid'));
  // 2026-01-01 → 2026-03-31 is 89 days.
  const shortGap = [commit('alice', '2026-01-01T10:00:00Z'), commit('alice', '2026-03-31T10:00:00Z')];
  assert.ok(!ids('alice', shortGap).includes('comeback-kid'));
  // A single commit has no gap to come back from.
  assert.ok(!ids('alice', [commit('alice', '2026-01-01T10:00:00Z')]).includes('comeback-kid'));
});

test('empty inputs give an empty list', () => {
  assert.deepEqual(evaluateAchievements([], []), []);
});

test('contributors with no achievement are omitted; output is sorted by login', () => {
  const out = evaluateAchievements(
    [commit('zoe', '2026-12-01T10:00:00Z'), commit('amy', '2026-12-01T10:00:00Z')],
    [pr('zoe')],
  );
  assert.deepEqual(out.map((e) => e.login), ['zoe']);
  const out2 = evaluateAchievements([], [pr('zoe'), pr('amy')]);
  assert.deepEqual(out2.map((e) => e.login), ['amy', 'zoe']);
});

test('achievements within a contributor follow the canonical order', () => {
  const out = evaluateAchievements(
    Array.from({ length: 7 }, (_, i) => commit('alice', `2026-12-0${i + 1}T02:30:00Z`)),
    Array.from({ length: 10 }, () => pr('alice', ['bug'])),
    { alice: 5 },
  );
  assert.deepEqual(out[0].achievements.map((a) => a.id), [
    'first-pr',
    'ten-prs',
    'reviewer',
    'bug-hunter',
    'streak-keeper',
    'night-owl',
  ]);
});

test('achievement icons are plain text glyphs, never emoji', () => {
  const out = evaluateAchievements(
    Array.from({ length: 7 }, (_, i) => commit('alice', `2026-12-0${i + 1}T02:30:00Z`)),
    Array.from({ length: 10 }, () => pr('alice', ['bug', 'docs'])),
    { alice: 5 },
  );
  for (const a of out[0].achievements) {
    assert.equal(a.icon.length, 1);
    // Text glyphs live in the BMP symbol blocks; emoji live in the
    // supplementary emoji planes (>= U+1F000) or as keycap sequences.
    // (★ ♦ ● etc. are Extended_Pictographic in newer Unicode data, so a
    // pictographic-property check would wrongly reject them.)
    assert.ok(
      a.icon.codePointAt(0)! < 0x1f000,
      `${a.id} icon must be a plain text glyph, not emoji: ${a.icon}`,
    );
  }
});

test('achievementsToMarkdown renders a table and handles empty input', () => {
  const md = achievementsToMarkdown([
    { login: 'alice', achievements: [{ id: 'first-pr', name: 'First PR', description: '', icon: '★' }] },
  ]);
  assert.match(md, /# Contributor achievements/);
  assert.match(md, /Total contributors with achievements: 1/);
  assert.match(md, /\| @alice \| ★ First PR \| 1 \|/);
  const empty = achievementsToMarkdown([]);
  assert.match(empty, /Total contributors with achievements: 0/);
  assert.match(empty, /No achievements earned yet/);
});

test('streak keeper uses UTC days, not the date as written', () => {
  // Seven commits on consecutive local dates 2026-01-01..07, at
  // 01:00+02:00 / 23:30+02:00. In UTC they fall on Dec 31, Jan 2, Jan 2,
  // Jan 4, Jan 4, Jan 6, Jan 6 — no 7-day UTC run, so no streak. The old
  // code sliced the date as written and awarded the streak.
  const offset = [
    '2026-01-01T01:00:00+02:00',
    '2026-01-02T23:30:00+02:00',
    '2026-01-03T01:00:00+02:00',
    '2026-01-04T23:30:00+02:00',
    '2026-01-05T01:00:00+02:00',
    '2026-01-06T23:30:00+02:00',
    '2026-01-07T01:00:00+02:00',
  ].map((d) => commit('alice', d));
  assert.ok(!ids('alice', offset).includes('streak-keeper'));
  // Same local days at 10:00+02:00 are 08:00 UTC on the same days, so
  // the streak is genuinely 7 consecutive UTC days and still counts.
  const utcAligned = Array.from({ length: 7 }, (_, i) =>
    commit('alice', `2026-12-0${i + 1}T10:00:00+02:00`));
  assert.ok(ids('alice', utcAligned).includes('streak-keeper'));
});
