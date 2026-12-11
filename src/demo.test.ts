import assert from 'node:assert/strict';
import test from 'node:test';
import { achievementsToMarkdown, evaluateAchievements } from './achievements.js';
import { auditToMarkdown } from './audit.js';
import { DEFAULT_CONFIG } from './config.js';
import { summarizeContributors } from './contributors.js';
import {
  DEMO_COMMANDS, DEMO_DATE, DEMO_PR_NUMBER, DEMO_REPO, demoData, demoHelp,
} from './demo.js';
import { rankFirstIssues } from './first-issue.js';
import { summarizeDiscussions } from './discussions.js';
import { scoreHealth } from './health.js';
import { planLabelSync } from './labels.js';
import { buildLeaderboardFromHistory, leaderboardToMarkdown } from './leaderboard.js';
import { summarizePull } from './pr-review.js';
import { groupPulls, notesToMarkdown } from './release-notes.js';
import { findStale } from './stale.js';
import { findDuplicates, triageIssue } from './triage.js';
import { weeklyToMarkdown } from './weekly.js';

const NOW = new Date(DEMO_DATE);

test('fixtures are valid: every required field is present', () => {
  const d = demoData();
  assert.equal(d.repo, DEMO_REPO);
  assert.ok(d.pulls.length >= 3);
  for (const pr of [...d.pulls, ...d.openPulls]) {
    assert.equal(typeof pr.number, 'number');
    assert.ok(pr.title.length > 0);
    assert.ok(pr.user.login.length > 0);
    assert.ok(Array.isArray(pr.labels));
    assert.equal(typeof pr.additions, 'number');
    assert.equal(typeof pr.updated_at, 'string');
    assert.ok(!Number.isNaN(Date.parse(pr.updated_at)), `PR #${pr.number} updated_at parses`);
  }
  for (const pr of d.pulls) {
    assert.ok(pr.merged_at, `merged PR #${pr.number} has merged_at`);
    assert.equal(pr.state, 'closed');
  }
  for (const pr of d.openPulls) {
    assert.equal(pr.merged_at, null);
    assert.equal(pr.state, 'open');
  }
  assert.ok(d.openIssues.length > 0);
  for (const issue of d.openIssues) {
    assert.ok(issue.title.length > 0);
    assert.ok(issue.user.login.length > 0);
    assert.equal(typeof issue.comments, 'number');
    assert.ok(!Number.isNaN(Date.parse(issue.created_at)));
    assert.ok(!Number.isNaN(Date.parse(issue.updated_at)));
    assert.equal(issue.pull_request, undefined, 'fixture issues are not PRs');
  }
  assert.ok(d.commits.length > 0);
  for (const c of d.commits) {
    assert.ok(c.author?.login);
    assert.ok(c.commit.author?.date);
    assert.ok(!Number.isNaN(Date.parse(c.commit.author.date)));
  }
  const h = d.healthInputs;
  for (const key of ['openIssues', 'closedIssues', 'openPRs', 'closedPRs', 'staleIssues', 'stalePRs'] as const) {
    assert.equal(typeof h[key], 'number', `healthInputs.${key} is a number`);
  }
  assert.equal(typeof h.medianFirstResponseHours, 'number');
  assert.ok(d.audit.total > 0);
  assert.equal(d.audit.details.length, d.audit.total);
});

test('demoData is deterministic and returns fresh objects each call', () => {
  const a = demoData();
  const b = demoData();
  assert.deepEqual(a, b);
  a.pulls[0].title = 'mutated';
  a.healthInputs.openIssues = 999;
  a.commits.push({ commit: { author: { name: 'mallory', date: '2026-11-01T00:00:00Z' } }, author: { login: 'mallory' } });
  const c = demoData();
  assert.notEqual(c.pulls[0].title, 'mutated');
  assert.notEqual(c.healthInputs.openIssues, 999);
  assert.equal(c.commits.length, a.commits.length - 1);
});

test('release-notes grouping over fixture PRs produces non-empty sections', () => {
  const d = demoData();
  const notes = groupPulls(d.version, d.pulls, new Set(d.previousContributors), {
    since: d.sinceTag,
    repoSlug: d.repo,
  });
  assert.ok(notes.features.length > 0, 'features non-empty');
  assert.ok(notes.fixes.length > 0, 'fixes non-empty');
  assert.ok(notes.docs.length > 0, 'docs non-empty');
  assert.ok(notes.breaking.length > 0, 'breaking non-empty (PR #39)');
  assert.deepEqual(notes.contributors, ['alice', 'bob', 'carol', 'dave']);
  assert.deepEqual(notes.firstTimers, ['carol']);
  assert.ok(notes.compareUrl?.includes('compare/v0.3.0...v0.4.0'));
  const md = notesToMarkdown(notes);
  assert.match(md, /### Features/);
  assert.match(md, /### Bug fixes/);
  assert.match(md, /### Documentation/);
  assert.match(md, /first contribution/);
});

test('health scoring over fixture inputs returns a score in 0..100', () => {
  const d = demoData();
  const report = scoreHealth(d.healthInputs);
  assert.ok(report.score >= 0 && report.score <= 100);
  // Exact score pins the fixture consistency: docs 25 + automation 25
  // + responsiveness 17 (6h median, 2/8 stale) + community 21.
  assert.equal(report.score, 88);
  assert.equal(report.busFactorRisk, false);
});

test('health inputs count the fixtures: stale counts and contributor counts match', () => {
  const d = demoData();
  const staleIssues = findStale(d.openIssues, 30, NOW);
  const stalePRs = findStale(d.openPulls, 14, NOW);
  assert.equal(staleIssues.length, d.healthInputs.staleIssues);
  assert.equal(stalePRs.length, d.healthInputs.stalePRs);
  assert.deepEqual(staleIssues.map((s) => s.number), [48]);
  assert.deepEqual(stalePRs.map((s) => s.number), [51]);
  assert.equal(d.openIssues.length, d.healthInputs.openIssues);
  assert.equal(d.openPulls.length, d.healthInputs.openPRs);
  const summary = summarizeContributors(d.commits);
  assert.deepEqual(
    summary.map((s) => s.commits),
    d.healthInputs.contributorCommitCounts,
  );
  assert.deepEqual(
    summary.map((s) => s.login),
    ['alice', 'bob', 'carol', 'dave'],
  );
});

test('pr-review runs over the fixture PRs', () => {
  const d = demoData();
  const pr42 = d.pulls.find((p) => p.number === DEMO_PR_NUMBER);
  assert.ok(pr42);
  const review = summarizePull(pr42, d.prFiles[42], []);
  assert.equal(review.number, 42);
  assert.equal(review.files, 3);
  assert.equal(review.author, 'alice');
  assert.ok(['approve', 'needs-work'].includes(review.verdict));
  assert.ok(review.summary.length > 0);
  // PR #39 bumps undici 5 -> 6: a major dependency bump is detected.
  const pr39 = d.pulls.find((p) => p.number === 39);
  assert.ok(pr39);
  const review39 = summarizePull(pr39, d.prFiles[39], []);
  assert.deepEqual(
    review39.dependencyChanges.map((c) => [c.name, c.type, c.bump]),
    [['undici', 'bumped', 'major']],
  );
  assert.ok(review39.breakingChanges.length > 0 || review39.risks.length > 0);
});

test('triage classifies the fixture issues', () => {
  const d = demoData();
  const byNumber = new Map(d.openIssues.map((i) => [i.number, i]));
  const security = triageIssue(byNumber.get(49)!.title, byNumber.get(49)!.body);
  assert.deepEqual(security.labels, ['security']);
  assert.equal(security.priority, 'P0');
  const crash = triageIssue(byNumber.get(45)!.title, byNumber.get(45)!.body);
  assert.ok(crash.labels.includes('bug'));
  assert.equal(crash.priority, 'P0');
  const question = triageIssue(byNumber.get(46)!.title, byNumber.get(46)!.body);
  assert.ok(question.labels.includes('question'));
});

test('fixture issue #50 is a near-duplicate of #45 above the close threshold', () => {
  const d = demoData();
  const issue50 = d.openIssues.find((i) => i.number === 50);
  assert.ok(issue50, 'fixture #50 exists');
  const duplicates = findDuplicates(issue50, d.openIssues.filter((o) => o.number !== 50));
  const match45 = duplicates.find((dup) => dup.number === 45);
  assert.ok(match45, 'issue #50 matches #45');
  assert.ok(match45.score >= 0.8, `score ${match45.score} must reach the 0.8 close threshold`);
});

test('first-issue ranking puts the good-first-issue fixture on top', () => {
  const d = demoData();
  const ranked = rankFirstIssues(d.openIssues, NOW);
  assert.equal(ranked[0].number, 47);
  for (const item of ranked) {
    assert.ok(item.score >= 0 && item.score <= 100);
    assert.ok(item.reasons.length > 0);
  }
});

test('labels plan over fixture existing labels: creates, one update, noops', () => {
  const d = demoData();
  const changes = planLabelSync(DEFAULT_CONFIG.labels ?? {}, d.existingLabels);
  const byAction = (action: string): string[] =>
    changes.filter((c) => c.action === action).map((c) => c.name);
  assert.deepEqual(byAction('noop'), ['bug', 'security']);
  assert.deepEqual(byAction('update'), ['enhancement']);
  assert.equal(byAction('create').length, Object.keys(DEFAULT_CONFIG.labels).length - 3);
});

test('audit fixture renders through auditToMarkdown', () => {
  const d = demoData();
  const md = auditToMarkdown(d.repo, d.audit, d.outdated, d.licenses, []);
  assert.match(md, /Vulnerabilities: 3 total \(critical 0, high 1, moderate 1, low 1\)/);
  assert.match(md, /lodash/);
  assert.match(md, /Outdated packages: 2 \(1 major, 1 minor\)/);
});

test('weekly digest renders from the fixtures', () => {
  const d = demoData();
  const md = weeklyToMarkdown({
    repo: d.repo,
    health: scoreHealth(d.healthInputs),
    stale: {
      issues: findStale(d.openIssues, 30, NOW),
      prs: findStale(d.openPulls, 14, NOW),
      daysIssue: 30,
      daysPR: 14,
    },
    contributors: summarizeContributors(d.commits),
    contributorsWindow: 'all time (latest 300 commits)',
  });
  assert.match(md, /# Weekly digest: demo\/maintainer-kit/);
  assert.match(md, /Overall score: 88\/100/);
  assert.match(md, /@alice/);
});

test('achievements and leaderboard run over the fixtures', () => {
  const d = demoData();
  const achievements = evaluateAchievements(d.commits, d.pulls);
  const byLogin = new Map(achievements.map((a) => [a.login, a]));
  // alice merged 2 fixture PRs and wrote 6 commits; carol merged 1.
  assert.ok(byLogin.get('alice')!.achievements.some((a) => a.id === 'first-pr'));
  assert.ok(byLogin.get('carol')!.achievements.some((a) => a.id === 'first-pr'));
  const board = buildLeaderboardFromHistory(d.commits, d.pulls);
  assert.equal(board[0].login, 'alice');
  // alice: 6 commits (6 pts) + 2 merged PRs (10 pts) = 16 points.
  assert.equal(board[0].points, 16);
  assert.equal(board[0].tier, 'Rising');
  const md = leaderboardToMarkdown(board, 'demo window');
  assert.match(md, /@alice/);
  const amd = achievementsToMarkdown(achievements);
  assert.match(amd, /@alice/);
});

test('DEMO_COMMANDS lists the exact CLI invocations', () => {
  assert.ok(DEMO_COMMANDS.length >= 10);
  assert.equal(new Set(DEMO_COMMANDS).size, DEMO_COMMANDS.length, 'no duplicates');
  for (const cmd of DEMO_COMMANDS) {
    assert.ok(cmd.startsWith('maintainer-kit demo '), cmd);
  }
  for (const sub of ['pr-review', 'triage', 'release-notes', 'stale', 'contributors', 'health', 'first-issue', 'audit', 'weekly', 'labels', 'achievements', 'leaderboard']) {
    assert.ok(DEMO_COMMANDS.includes(`maintainer-kit demo ${sub}`), sub);
  }
});

test('demoHelp describes demo mode', () => {
  const help = demoHelp();
  assert.match(help, new RegExp(DEMO_REPO.replace('/', '\\/')));
  assert.match(help, /no network/i);
  assert.match(help, /no token/i);
  assert.match(help, /maintainer-kit demo pr-review/);
});

test('discussions fixtures classify one stale unanswered question', () => {
  const d = demoData();
  assert.equal(d.discussions.length, 5);
  const report = summarizeDiscussions(d.discussions, 30, NOW, d.repo, d.discussions.length, true);
  assert.equal(report.total, 5);
  assert.equal(report.answerable, 3);
  assert.equal(report.answered, 1);
  assert.deepEqual(report.unanswered.map((x) => x.number), [1, 4]);
  assert.deepEqual(report.stale.map((x) => x.number), [4]);
});
