// Unit tests for insights: bus factor, concentration, single-maintainer
// risk, and first-time vs returning split. Pure analysis, no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeInsights, insightsToMarkdown, riskForTopShare } from './insights.js';

function commit(login: string | null, name: string, date: string) {
  return { author: login ? { login } : null, commit: { author: { name, date } } };
}

/** N commits by `login` on consecutive days from `start`. */
function commitsBy(login: string, n: number, start: string): ReturnType<typeof commit>[] {
  const out: ReturnType<typeof commit>[] = [];
  const base = Date.parse(start);
  for (let i = 0; i < n; i += 1) {
    out.push(commit(login, login, new Date(base + i * 24 * 60 * 60 * 1000).toISOString()));
  }
  return out;
}

test('risk thresholds: 80% critical, 50% high, 35% moderate, below none', () => {
  assert.equal(riskForTopShare(0.8), 'critical');
  assert.equal(riskForTopShare(0.95), 'critical');
  assert.equal(riskForTopShare(0.5), 'high');
  assert.equal(riskForTopShare(0.79), 'high');
  assert.equal(riskForTopShare(0.35), 'moderate');
  assert.equal(riskForTopShare(0.49), 'moderate');
  assert.equal(riskForTopShare(0.34), 'none');
  assert.equal(riskForTopShare(0), 'none');
});

test('bus factor is the smallest set holding at least half the commits', () => {
  // alice 6, bob 3, carol 1 of 10: top 1 already holds 60%.
  const report = analyzeInsights([
    ...commitsBy('alice', 6, '2026-10-01T10:00:00Z'),
    ...commitsBy('bob', 3, '2026-10-01T10:00:00Z'),
    ...commitsBy('carol', 1, '2026-10-01T10:00:00Z'),
  ], { repo: 'o/r', since: '2026-09-01' });
  assert.equal(report.busFactor, 1);
  assert.equal(report.busFactorShare, 0.6);
  assert.equal(report.topContributor?.login, 'alice');
  assert.equal(report.topContributor?.share, 0.6);
  assert.equal(report.top3Share, 1);
  assert.equal(report.singleMaintainerRisk, 'high');
  assert.match(report.riskWarning ?? '', /@alice wrote 60% of commits/);
});

test('bus factor grows when commits are spread out', () => {
  // 4 contributors with 3 commits each (12 total): top 2 hold 50%.
  const report = analyzeInsights([
    ...commitsBy('alice', 3, '2026-10-01T10:00:00Z'),
    ...commitsBy('bob', 3, '2026-10-01T10:00:00Z'),
    ...commitsBy('carol', 3, '2026-10-01T10:00:00Z'),
    ...commitsBy('dave', 3, '2026-10-01T10:00:00Z'),
  ], { repo: 'o/r', since: '2026-09-01' });
  assert.equal(report.busFactor, 2);
  assert.equal(report.busFactorShare, 0.5);
  assert.equal(report.topContributor?.share, 0.25);
  assert.equal(report.top3Share, 0.75);
  assert.equal(report.singleMaintainerRisk, 'none');
  assert.equal(report.riskWarning, null);
});

test('a lone maintainer is a critical risk', () => {
  const report = analyzeInsights(commitsBy('solo', 10, '2026-10-01T10:00:00Z'), { repo: 'o/r', since: '2026-09-01' });
  assert.equal(report.busFactor, 1);
  assert.equal(report.busFactorShare, 1);
  assert.equal(report.top3Share, 1);
  assert.equal(report.singleMaintainerRisk, 'critical');
  assert.match(report.riskWarning ?? '', /critical/);
  assert.match(report.riskWarning ?? '', /@solo wrote 100% of commits/);
});

test('first-time vs returning splits on firstSeen against the window', () => {
  const report = analyzeInsights([
    // alice: first commit before the window, still active in it.
    commit('alice', 'Alice', '2026-08-01T10:00:00Z'),
    commit('alice', 'Alice', '2026-11-15T10:00:00Z'),
    // bob: first commit inside the window.
    commit('bob', 'Bob', '2026-11-10T10:00:00Z'),
    commit('bob', 'Bob', '2026-11-20T10:00:00Z'),
    // carol: only commit inside the window.
    commit('carol', 'Carol', '2026-11-05T10:00:00Z'),
  ], { repo: 'o/r', since: '2026-11-01' });
  assert.equal(report.firstTime, 2);
  assert.equal(report.returning, 1);
  assert.equal(report.totalContributors, 3);
  assert.equal(report.totalCommits, 5);
});

test('default window is the last 90 days from now', () => {
  const now = new Date('2026-12-08T00:00:00Z');
  const report = analyzeInsights([
    commit('alice', 'Alice', '2026-12-01T10:00:00Z'),
    commit('bob', 'Bob', '2026-08-01T10:00:00Z'),
  ], { repo: 'o/r', now });
  assert.equal(report.since, '2026-09-09');
  assert.equal(report.window, 'last 90 days');
  // alice first seen 2026-12-01 (in window), bob 2026-08-01 (before).
  assert.equal(report.firstTime, 1);
  assert.equal(report.returning, 1);
});

test('empty input gives zeros and no risk', () => {
  const report = analyzeInsights([], { repo: 'o/r', since: '2026-11-01' });
  assert.equal(report.totalCommits, 0);
  assert.equal(report.totalContributors, 0);
  assert.equal(report.busFactor, 0);
  assert.equal(report.busFactorShare, 0);
  assert.equal(report.topContributor, null);
  assert.equal(report.top3Share, 0);
  assert.equal(report.singleMaintainerRisk, 'none');
  assert.equal(report.riskWarning, null);
  assert.equal(report.firstTime, 0);
  assert.equal(report.returning, 0);
  assert.match(insightsToMarkdown(report), /No commits in this window/);
});

test('an invalid since date throws instead of silently disabling the window', () => {
  assert.throws(
    () => analyzeInsights([commit('alice', 'Alice', '2026-12-01T10:00:00Z')], { since: 'not-a-date' }),
    /Invalid since date: not-a-date/,
  );
});

test('capped is true at 300 commits and the markdown says so', () => {
  const many = commitsBy('alice', 300, '2026-01-01T10:00:00Z');
  const report = analyzeInsights(many, { repo: 'o/r', since: '2026-01-01' });
  assert.equal(report.capped, true);
  assert.match(insightsToMarkdown(report), /latest 300 commits/);
  const small = analyzeInsights(commitsBy('alice', 5, '2026-01-01T10:00:00Z'), { repo: 'o/r', since: '2026-01-01' });
  assert.equal(small.capped, false);
  assert.doesNotMatch(insightsToMarkdown(small), /latest 300 commits/);
});

test('insightsToMarkdown renders the report with a risk warning', () => {
  const report = analyzeInsights([
    ...commitsBy('alice', 8, '2026-10-01T10:00:00Z'),
    ...commitsBy('bob', 2, '2026-10-01T10:00:00Z'),
  ], { repo: 'octocat/hello-world', since: '2026-09-01' });
  const md = insightsToMarkdown(report);
  assert.match(md, /# Maintainer insights — octocat\/hello-world \(since 2026-09-01\)/);
  assert.match(md, /Total commits: 10/);
  assert.match(md, /Total contributors: 2/);
  assert.match(md, /Bus factor: 1 \(top 1 contributor wrote 80% of commits\)/);
  assert.match(md, /Top contributor: @alice — 8 commits \(80%\)/);
  assert.match(md, /Top 3 share: 100%/);
  assert.match(md, /Single-maintainer risk \(critical\): @alice wrote 80% of commits/);
  assert.match(md, /First-time vs returning contributors \(since 2026-09-01\)/);
  assert.match(md, /\| 1 \| @alice \| 8 \| 80% \| 2026-10-01 \|/);
});
