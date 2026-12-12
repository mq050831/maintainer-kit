#!/usr/bin/env node
// maintainer-kit CLI — one tool for the jobs a maintainer repeats:
//   pr-review     <owner/repo> <pr-number> [--comment]  review summary from a PR diff
//   triage        <owner/repo> [--apply] [--dry-run] [--close-duplicates]  label + prioritize open issues
//   release-notes <owner/repo> [--since tag] [--version vX.Y.Z] [--changelog] [--write CHANGELOG.md]
//   audit         [--dir path]               npm audit + outdated + licenses
//   deps          [--dir path]               dependency freshness + score
//   insights      <owner/repo> [--since date]  bus factor, concentration, maintainer risk
//   stale         <owner/repo> [--days-issue n] [--days-pr n] [--close] [--apply]  find untouched issues and PRs
//   discussions   <owner/repo> [--limit n] [--days n]  unanswered and stale GitHub Discussions (GraphQL, needs a token)
//   contributors  <owner/repo> [--since date]  contributor activity summary
//   health        <owner/repo>               repo health scorecard (0-100)
//   first-issue   <owner/repo> [--limit n]   most approachable issues for newcomers
//   doctor                             verify setup: token, config, Node/npm, cache
//   config init [--force]              scaffold a commented .maintainerkit.json
//   weekly        <owner/repo>               combined health + stale + contributors digest
//   release       <owner/repo> [--since tag] [--version vX.Y.Z] [--dry-run] [--apply]  create a GitHub release from generated notes
//   dashboard     <owner/repo> [--out file] [--audit]  static HTML dashboard (health, stale, contributors, PRs)
//   review-queue  <owner/repo> [--limit n]  open PRs ranked by review urgency
//   milestone     <owner/repo> [--milestone title]  progress of open milestones
//   labels [sync] <owner/repo> [--apply] [--dry-run]  sync .maintainerkit.json labels to the repo
//   achievements  <owner/repo> [--since date]  earned contributor badges
//   leaderboard   <owner/repo> [--since date] [--season n]  ranked contributor board
//   trends        <owner/repo> [--weeks n]  activity per week (commits, PRs, issues)
//   compare       <owner/repo> <owner/repo>  side-by-side health comparison
//   response-time <owner/repo> [--days n] [--sla-hours n] [--limit n]  first-response SLA tracking
//   codeowners    <owner/repo> [--limit n]  CODEOWNERS coverage of open PRs
//   release-ready <owner/repo> [--version vX.Y.Z]  release readiness checklist
//   ai-review     <owner/repo> <pr-number> [--budget n]  hybrid PR review: compression, CODEOWNERS, grounding
//   ask           "<query>" [owner/repo]    bilingual assistant; no repo means the offline demo answer
//   semantic-triage <owner/repo>            TF-IDF duplicate clusters, priorities, reply drafts
//   benchmark                               offline ablation benchmark (compression, redaction, routing)
//   ci init [--force]                       scaffold a read-only GitHub Actions workflow
//   mcp                                     native MCP server over stdio (12 tools)
//   studio [--port n]                       local AI Studio web console
//   demo [command]                          offline demo of the read-only commands (no network/token)
//   motivate [--seed n]                     a random encouragement line for maintainers
//   --version                                print the version and today's maintainer tip
// Flags: --token <gh token> (or GITHUB_TOKEN/GH_TOKEN env), --json
// Read-only by default; these write, and only when asked:
//   triage --apply (set labels), pr-review --comment (post the review),
//   triage --close-duplicates --apply (close high-confidence duplicates),
//   stale --close --apply (close stale issues and PRs),
//   release-notes --write <file> (prepend a CHANGELOG section),
//   release --apply (create a GitHub release), config init (write a file),
//   ci init (write a workflow file).
// Repo config: an optional `.maintainerkit.json` (searched upward from the
// working directory) customizes risk paths, triage labels, staleness, and
// generated-file patterns; see docs/configuration.md.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitHub, mapWithConcurrency, parseRepoSlug, resolveToken } from './github.js';
import { DEFAULT_CONFIG, loadConfig } from './config.js';
import { reviewToMarkdown, summarizePull } from './pr-review.js';
import { findDuplicates, labelsForTriage, triageBlock, triageIssue } from './triage.js';
import { groupPulls, notesToChangelog, notesToMarkdown, previousContributorsFromCommits } from './release-notes.js';
import { auditDirectory, auditToMarkdown } from './audit.js';
import { findStale, staleToMarkdown } from './stale.js';
import { closeStaleItems, planStaleClose, staleCloseToMarkdown } from './stale-close.js';
import { contributorsToMarkdown, summarizeContributors } from './contributors.js';
import { fetchHealthInputs, healthToMarkdown, scoreHealth } from './health.js';
import { firstIssuesToMarkdown, rankFirstIssues } from './first-issue.js';
import { prependChangelog } from './changelog-write.js';
import { postReviewComment } from './pr-comment.js';
import { closeDuplicate } from './duplicate-close.js';
import { doctorToMarkdown, runDoctorChecks } from './doctor.js';
import { initConfigFile } from './config-init.js';
import { weeklyToMarkdown, type WeeklyDigest } from './weekly.js';
import { buildReleasePlan, createRelease, releasePreviewToMarkdown } from './release.js';
import { renderDashboard, buildTrendData, type DashboardData } from './dashboard.js';
import { rankReviewQueue, reviewQueueToMarkdown, type ReviewQueueInput } from './review-queue.js';
import { milestoneToMarkdown, summarizeMilestone } from './milestone.js';
import { labelSyncToMarkdown, planLabelSync } from './labels.js';
import { demoData, demoHelp, DEMO_COMMANDS, DEMO_DATE, DEMO_PR_NUMBER, DEMO_REPO, DEMO_SINCE_TAG, DEMO_VERSION } from './demo.js';
import { achievementsToMarkdown, evaluateAchievements } from './achievements.js';
import { buildLeaderboardFromHistory, leaderboardToMarkdown } from './leaderboard.js';
import { fetchTrends, trendsToMarkdown, DEFAULT_WEEKS, MAX_WEEKS } from './trends.js';
import { compareRepos, compareToMarkdown } from './compare.js';
import { randomMotivation, tipForDay } from './motivate.js';
import { auditDeps, depsToMarkdown } from './deps.js';
import { analyzeInsights, insightsToMarkdown } from './insights.js';
import { analyzeResponseTime, fetchResponseTime, responseTimeToMarkdown, DEFAULT_RESPONSE_LIMIT, DEFAULT_RESPONSE_WINDOW_DAYS, DEFAULT_SLA_HOURS } from './response-time.js';
import { fetchCodeownersCoverage, codeownersToMarkdown, DEFAULT_CODEOWNERS_LIMIT } from './codeowners.js';
import { fetchReleaseReady, releaseReadyToMarkdown } from './release-ready.js';
import { discussionsToMarkdown, fetchDiscussions, summarizeDiscussions, DEFAULT_DISCUSSIONS_DAYS, DEFAULT_DISCUSSIONS_LIMIT } from './discussions.js';
import { runAiReview, runAsk, runBenchmarkCommand, runSemanticTriage } from './ai-commands.js';
import { runMaintainerTool } from './ai-tools.js';
import { CI_WORKFLOW_PATH, initCiWorkflow } from './ci-init.js';
import { startMcpServer } from './mcp-server.js';
import { startStudio } from './studio.js';

const USAGE = `maintainer-kit: maintainer automation for open-source projects

Usage:
  maintainer-kit --help
  maintainer-kit pr-review <owner/repo> <pr-number> [--comment] [--json]
  maintainer-kit triage <owner/repo> [--apply] [--dry-run] [--close-duplicates] [--json]
  maintainer-kit release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog] [--write <file>] [--json]
  maintainer-kit audit [--dir <path>] [--json]
  maintainer-kit deps [--dir <path>] [--json]
  maintainer-kit insights <owner/repo> [--since <ISO date>] [--json]
  maintainer-kit stale <owner/repo> [--days-issue <n>] [--days-pr <n>] [--close] [--apply] [--json]
  maintainer-kit discussions <owner/repo> [--limit <n>] [--days <n>] [--json]
  maintainer-kit contributors <owner/repo> [--since <ISO date>] [--json]
  maintainer-kit health <owner/repo> [--json]
  maintainer-kit first-issue <owner/repo> [--limit <n>] [--json]
  maintainer-kit doctor [--json]
  maintainer-kit config init [--force] [--json]
  maintainer-kit weekly <owner/repo> [--json]
  maintainer-kit release <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--dry-run] [--apply] [--json]
  maintainer-kit dashboard <owner/repo> [--out <file>] [--audit] [--json]
  maintainer-kit review-queue <owner/repo> [--limit <n>] [--json]
  maintainer-kit milestone <owner/repo> [--milestone <title>] [--json]
  maintainer-kit labels [sync] <owner/repo> [--apply] [--dry-run] [--json]
  maintainer-kit achievements <owner/repo> [--since <ISO date>] [--json]
  maintainer-kit leaderboard <owner/repo> [--since <ISO date>] [--season <days>] [--json]
  maintainer-kit trends <owner/repo> [--weeks <n>] [--json]
  maintainer-kit compare <owner/repo> <owner/repo> [--json]
  maintainer-kit response-time <owner/repo> [--days <n>] [--sla-hours <n>] [--limit <n>] [--json]
  maintainer-kit codeowners <owner/repo> [--limit <n>] [--json]
  maintainer-kit release-ready <owner/repo> [--version <vX.Y.Z>] [--json]
  maintainer-kit ai-review <owner/repo> <pr-number> [--budget <n>] [--json]
  maintainer-kit ask "<query>" [owner/repo] [--json]
  maintainer-kit semantic-triage <owner/repo> [--json]
  maintainer-kit benchmark [--json]
  maintainer-kit ci init [--force] [--json]
  maintainer-kit mcp
  maintainer-kit studio [--port <n>]
  maintainer-kit demo [command] [--json]
  maintainer-kit motivate [--seed <n>] [--json]
  maintainer-kit --version

Options:
  --token <token>   GitHub token (or GITHUB_TOKEN / GH_TOKEN env). Needed for any write.
  --json            Print machine-readable JSON instead of Markdown.
  --dir <path>      audit/deps: project directory to inspect (default: current directory).
  --since <value>   release-notes/release: tag; contributors/achievements/leaderboard/insights: ISO date.
  --apply           triage/labels: actually apply the changes; release: create the release (default is a dry run).
  --dry-run         triage/release/labels: show exactly what would change, without applying. Wins over --apply.
  --close-duplicates  triage: with --apply, close issues that duplicate an older one (score >= 0.8).
  --close           stale: close the stale issues/PRs (dry run by default; --apply closes them).
  --days-issue <n>  stale: days without an update after which an open issue counts as stale.
  --days-pr <n>     stale: days without an update after which an open pull request counts as stale.
  --comment         pr-review: post the review as a PR comment (needs a token).
  --changelog       release-notes: print Keep-a-Changelog output instead of notes.
  --write <file>    release-notes: prepend the changelog section to <file> (needs --version).
  --force           config init: overwrite an existing .maintainerkit.json; ci init: overwrite an existing workflow.
  --budget <n>      ai-review: context packet token budget.
  --port <n>        studio: port to listen on (default 4173).
  --out <file>      dashboard: write the HTML to <file> instead of stdout.
  --audit           dashboard: also audit the local checkout's dependencies and include it.
  --milestone <title>  milestone: report only the milestone with this title.
  --season <days>   leaderboard: rank activity from the last <days> days.
  --seed <n>        motivate: print a reproducible line for this seed instead of a random one.
  --weeks <n>       trends: weeks of history to show (default ${DEFAULT_WEEKS}, max ${MAX_WEEKS}).
  --days <n>        response-time: only items created in the last <n> days (default ${DEFAULT_RESPONSE_WINDOW_DAYS}); discussions: days without an update after which an unanswered discussion counts as stale (default ${DEFAULT_DISCUSSIONS_DAYS}).
  --sla-hours <n>   response-time: SLA target in hours (default ${DEFAULT_SLA_HOURS}).
  --limit <n>       first-issue: show only the top <n>; review-queue: rank only the <n> oldest-waiting PRs (default 30); response-time/codeowners: sample only the <n> newest items / open PRs (default ${DEFAULT_RESPONSE_LIMIT} / ${DEFAULT_CODEOWNERS_LIMIT}); discussions: scan only the <n> most recently updated discussions (default ${DEFAULT_DISCUSSIONS_LIMIT}).

Environment:
  GITHUB_TOKEN / GH_TOKEN   GitHub token. Prefer this over --token: a flag value can show up in shell history and process listings.
  MAINTAINER_KIT_CACHE_DIR  Opt-in cache directory for GitHub GET responses (off by default).
  MAINTAINER_KIT_CACHE_TTL_MS  Cache lifetime in milliseconds (default: 1 hour).
`;

interface Flags {
  token?: string;
  json: boolean;
  apply: boolean;
  dryRun: boolean;
  changelog: boolean;
  comment: boolean;
  closeDuplicates: boolean;
  close: boolean;
  since?: string;
  version?: string;
  dir: string;
  write?: string;
  daysIssue?: number;
  daysPR?: number;
  limit?: number;
  force: boolean;
  out?: string;
  audit: boolean;
  milestone?: string;
  season?: number;
  seed?: number;
  weeks?: number;
  days?: number;
  slaHours?: number;
  port?: number;
  budget?: number;
}

/** Read the value after a value flag. Rejects a missing value and refuses
 *  to swallow the next flag as the value (e.g. `--token --json`). */
function flagValue(args: string[], i: number, flag: string): string {
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) {
    throw new Error(`Missing value for ${flag}: expected a value after the flag (e.g. ${flag} <value>). Run maintainer-kit --help for usage.`);
  }
  return v;
}

/** Read a non-negative integer after a flag such as --days-issue. */
function flagDays(args: string[], i: number, flag: string): number {
  const raw = flagValue(args, i, flag);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid value for ${flag}: "${raw}". Expected a non-negative integer (number of days).`);
  }
  return n;
}

/** Read a non-negative integer after a flag such as --seed. */
function flagNonNegativeInt(args: string[], i: number, flag: string): number {
  const raw = flagValue(args, i, flag);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid value for ${flag}: "${raw}". Expected a non-negative integer.`);
  }
  return n;
}

/** Read a positive integer after a flag such as --limit. */
function flagPositiveInt(args: string[], i: number, flag: string): number {
  const raw = flagValue(args, i, flag);
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid value for ${flag}: "${raw}". Expected a positive integer.`);
  }
  return n;
}

function parseFlags(args: string[]): { rest: string[]; flags: Flags } {
  const flags: Flags = { json: false, apply: false, dryRun: false, changelog: false, comment: false, closeDuplicates: false, close: false, dir: '.', force: false, audit: false };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json') flags.json = true;
    else if (a === '--apply') flags.apply = true;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--force') flags.force = true;
    else if (a === '--changelog') flags.changelog = true;
    else if (a === '--comment') flags.comment = true;
    else if (a === '--close-duplicates') flags.closeDuplicates = true;
    else if (a === '--close') flags.close = true;
    else if (a === '--token') { flags.token = flagValue(args, i, '--token'); i += 1; }
    else if (a === '--since') { flags.since = flagValue(args, i, '--since'); i += 1; }
    else if (a === '--version') { flags.version = flagValue(args, i, '--version'); i += 1; }
    else if (a === '--dir') { flags.dir = flagValue(args, i, '--dir'); i += 1; }
    else if (a === '--write') { flags.write = flagValue(args, i, '--write'); i += 1; }
    else if (a === '--limit') { flags.limit = flagPositiveInt(args, i, '--limit'); i += 1; }
    else if (a === '--out') { flags.out = flagValue(args, i, '--out'); i += 1; }
    else if (a === '--audit') flags.audit = true;
    else if (a === '--milestone') { flags.milestone = flagValue(args, i, '--milestone'); i += 1; }
    else if (a === '--season') { flags.season = flagPositiveInt(args, i, '--season'); i += 1; }
    else if (a === '--seed') { flags.seed = flagNonNegativeInt(args, i, '--seed'); i += 1; }
    else if (a === '--weeks') { flags.weeks = flagPositiveInt(args, i, '--weeks'); i += 1; }
    else if (a === '--days') { flags.days = flagPositiveInt(args, i, '--days'); i += 1; }
    else if (a === '--sla-hours') { flags.slaHours = flagPositiveInt(args, i, '--sla-hours'); i += 1; }
    else if (a === '--port') { flags.port = flagPositiveInt(args, i, '--port'); i += 1; }
    else if (a === '--budget') { flags.budget = flagPositiveInt(args, i, '--budget'); i += 1; }
    else if (a === '--days-issue') { flags.daysIssue = flagDays(args, i, '--days-issue'); i += 1; }
    else if (a === '--days-pr') { flags.daysPR = flagDays(args, i, '--days-pr'); i += 1; }
    else if (a.startsWith('--')) throw new Error(`Unknown flag: ${a}. Run maintainer-kit --help for the full list of commands and flags.`);
    else rest.push(a);
  }
  return { rest, flags };
}

/** Guard against echoing a GitHub token in an error message: if the user
 *  pastes a token where a repo slug, flag, or other argument belongs, the
 *  error that quotes it back must not leak the secret. Matches the
 *  documented token formats (ghp_/gho_/ghu_/ghs_/ghr_/ghx_ and the
 *  fine-grained github_pat_ prefix). */
const TOKEN_PATTERN = /(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/g;

function redact(text: string): string {
  return text.replace(TOKEN_PATTERN, '[REDACTED]');
}

/** Actionable next step for the errors users hit most, keyed off the
 *  (already redacted) message. */
function hintFor(message: string): string | undefined {
  if (/GitHub API 404/.test(message)) {
    return 'Check the owner/repo slug (owner/repo or a https://github.com/owner/repo URL). If the repo is private, set a token with access via --token or GITHUB_TOKEN.';
  }
  if (/GitHub API 401/.test(message)) {
    return 'The GitHub token was rejected. Check --token / GITHUB_TOKEN / GH_TOKEN. It may be expired, revoked, or mistyped.';
  }
  if (/GitHub API 422/.test(message)) {
    return 'GitHub rejected the request as invalid. Check the arguments (repo slug, PR number, date format).';
  }
  if (/requires a GitHub token|needs a GitHub token/.test(message)) {
    return 'Pass --token <token> or set GITHUB_TOKEN (or GH_TOKEN). The token needs write access to the repo for comments, labels, and closing issues.';
  }
  if (/Not a repo slug/.test(message)) {
    return 'Use owner/repo, e.g. maintainer-kit triage octocat/hello-world, or a https://github.com/owner/repo URL.';
  }
  if (/Unknown flag|Unknown command/.test(message)) {
    return 'Run maintainer-kit --help for the full list of commands and flags.';
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(message)) {
    return 'Could not reach api.github.com. Check your network connection and try again.';
  }
  if (/Invalid JSON in|Invalid config in/.test(message)) {
    return 'Fix or remove the .maintainerkit.json file named above, or run from a directory without one.';
  }
  return undefined;
}

function out(flags: Flags, text: string, json: unknown): void {
  console.log(flags.json ? JSON.stringify(json, null, 2) : text);
}

/** Remove a trailing "Generated by maintainer-kit." footer line, for
 *  outputs that join two rendered reports or append a line after one:
 *  the joined output keeps exactly one footer, at the very end. */
function stripFooter(md: string): string {
  return md.replace(/\n> Generated by maintainer-kit\.$/, '');
}

function tokenFor(flags: Flags): string | undefined {
  return resolveToken(flags.token);
}

async function cmdPrReview(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 2) throw new Error('pr-review needs <owner/repo> and <pr-number>. Usage: maintainer-kit pr-review <owner/repo> <pr-number> [--comment] [--json]');
  if (rest.length > 2) throw new Error(`pr-review takes exactly <owner/repo> and <pr-number>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit pr-review <owner/repo> <pr-number> [--comment] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const n = Number(rest[1]);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Not a PR number: ${rest[1]}. Expected a positive integer, e.g. pr-review octocat/hello-world 42`);
  if (flags.comment && !tokenFor(flags)) {
    throw new Error('pr-review --comment requires a GitHub token: pass --token <token> or set GITHUB_TOKEN (commenting is a write).');
  }
  const config = loadConfig();
  const gh = new GitHub(tokenFor(flags));
  const pr = await gh.pull(owner, repo, n);
  const files = await gh.pullFiles(owner, repo, n);
  const author = pr.user?.login ?? 'ghost';
  // Reviewer lookups are independent per file — run up to 5 at once.
  // Rank reviewers by how many of the sampled files they recently
  // committed to (recentCommitters dedupes per file, so each count is
  // files touched, not commits): the best-informed reviewer first.
  const perFile = await mapWithConcurrency(files.slice(0, 5), 5, (f) =>
    gh.recentCommitters(owner, repo, f.filename, author),
  );
  const fileCounts = new Map<string, number>();
  for (const list of perFile) {
    for (const r of list) fileCounts.set(r, (fileCounts.get(r) ?? 0) + 1);
  }
  const ranked = [...fileCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5);
  const review = summarizePull(
    pr,
    files,
    ranked.map(([login]) => login),
    config,
    Object.fromEntries(ranked),
  );
  const markdown = reviewToMarkdown(review);
  if (flags.comment) {
    const posted = await postReviewComment(gh, owner, repo, n, markdown, tokenFor(flags));
    const text = `${stripFooter(markdown)}\n\nPosted as a comment: ${posted.html_url}\n\n> Generated by maintainer-kit.`;
    out(flags, text, { ...review, commentUrl: posted.html_url });
    return;
  }
  out(flags, markdown, review);
}

/** Whether triage will write labels: --apply requests it, --dry-run vetoes
 *  it. A dry run never writes, even when --apply was also passed. Exported
 *  for tests (cli.ts runs main() only when invoked as the CLI binary). */
export function resolveWriteMode(apply: boolean, dryRun: boolean): boolean {
  return apply && !dryRun;
}

async function cmdTriage(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('triage needs <owner/repo>. Usage: maintainer-kit triage <owner/repo> [--apply] [--dry-run] [--close-duplicates] [--json]');
  if (rest.length > 1) throw new Error(`triage takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit triage <owner/repo> [--apply] [--dry-run] [--close-duplicates] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const config = loadConfig();
  // --dry-run wins over --apply: a dry run never writes, even if --apply
  // was also passed (previously --dry-run was parsed but ignored).
  const willWrite = resolveWriteMode(flags.apply, flags.dryRun);
  // Fail fast: any write needs a token, before any triage work happens.
  if (willWrite && !tokenFor(flags)) {
    throw new Error('--apply needs a GitHub token: pass --token <token> or set GITHUB_TOKEN (or GH_TOKEN). Without a token, triage runs as a dry run and changes nothing.');
  }
  if (flags.closeDuplicates && willWrite && !tokenFor(flags)) {
    throw new Error('triage --close-duplicates needs a GitHub token: pass --token <token> or set GITHUB_TOKEN (closing issues is a write).');
  }
  const gh = new GitHub(tokenFor(flags));
  const issues = await gh.openIssues(owner, repo);
  const results = [];
  for (const issue of issues) {
    const result = triageIssue(issue.title, issue.body, config);
    const duplicates = findDuplicates(
      issue,
      issues.filter((o) => o.number !== issue.number),
    );
    // High-confidence duplicate of an older issue: this issue is the newer
    // one (higher number) and the best match is older (lower number).
    const strongDup = duplicates.find((d) => d.score >= 0.8 && d.number < issue.number);
    let closedAsDuplicate: { of: number; score: number; commentUrl: string } | null = null;
    if (strongDup && flags.closeDuplicates) {
      if (willWrite) {
        const closed = await closeDuplicate(gh, owner, repo, issue.number, strongDup.number, strongDup.score, tokenFor(flags));
        closedAsDuplicate = { of: closed.duplicateOf, score: closed.score, commentUrl: closed.commentUrl };
      }
    }
    results.push({ number: issue.number, title: issue.title, ...result, duplicates, closedAsDuplicate });
    if (willWrite) {
      await gh.patch(`/repos/${owner}/${repo}/issues/${issue.number}`, {
        labels: labelsForTriage(issue.labels.map((l) => l.name), result),
      });
    }
  }
  // One applied/dry-run line and one footer for the whole run, not one
  // after every issue (triageToMarkdown renders a single issue block).
  const mode = willWrite ? 'Applied.' : 'Dry run. Nothing changed. Add --apply to set the labels.';
  const text = results.length === 0
    ? 'No open issues to triage.\n\n> Generated by maintainer-kit.'
    : `${results.map((r) => {
      const dupAction = r.closedAsDuplicate
        ? `\nClosed as a duplicate of #${r.closedAsDuplicate.of} (score ${r.closedAsDuplicate.score}).`
        : (r.duplicates.some((d) => d.score >= 0.8 && d.number < r.number) && flags.closeDuplicates && !willWrite
          ? `\nWould close as a duplicate of #${r.duplicates.find((d) => d.score >= 0.8 && d.number < r.number)?.number} (dry run: add --apply to close).`
          : '');
      return triageBlock({ number: r.number, title: r.title }, r, r.duplicates, dupAction);
    }).join('\n\n')}\n\n${mode}\n\n> Generated by maintainer-kit.`;
  // JSON mirrors the Markdown, including the duplicates, the changes, and
  // whether the labels were actually applied (the Markdown's Applied/Dry-run line).
  out(flags, text, { repo: `${owner}/${repo}`, applied: willWrite, results });
}

/** Resolve a tag to its commit date (ISO), or null when the tag is unknown. */
async function tagDate(gh: GitHub, owner: string, repo: string, tag: string): Promise<string | null> {
  return gh.tagCommitDate(owner, repo, tag);
}

/**
 * Logins who contributed before `sinceDate`, from two sources: merged PRs
 * and commit history. The commit source matters on big repos where the
 * merged-PR list is capped at 500 — a contributor whose only PR is past
 * the cap still shows up via an old commit and is not a first-timer.
 */
async function previousContributors(
  gh: GitHub,
  owner: string,
  repo: string,
  sinceDate: string,
): Promise<Set<string>> {
  const sinceMs = Date.parse(sinceDate);
  const [all, commits] = await Promise.all([
    gh.mergedPulls(owner, repo),
    gh.listCommits(owner, repo),
  ]);
  const previous = new Set<string>(
    all
      .filter((pr) => pr.merged_at && Date.parse(pr.merged_at) <= sinceMs)
      .map((pr) => pr.user?.login ?? 'ghost'),
  );
  for (const login of previousContributorsFromCommits(commits, sinceDate)) {
    previous.add(login);
  }
  return previous;
}

/** Warn on stderr that --since could not be resolved (stdout stays clean JSON). */
function warnUnknownTag(owner: string, repo: string, since: string): void {
  console.error(`warning: could not resolve tag "${since}" in ${owner}/${repo}. Showing all merged pull requests instead. Check the tag name (git tag -l) or drop --since.`);
}

async function cmdReleaseNotes(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('release-notes needs <owner/repo>. Usage: maintainer-kit release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog] [--write <file>] [--json]');
  if (rest.length > 1) throw new Error(`release-notes takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog] [--write <file>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  if (flags.write && !flags.version) {
    throw new Error('release-notes --write needs --version <vX.Y.Z>: the version names the CHANGELOG section to add, e.g. --version v0.2.0 --write CHANGELOG.md.');
  }
  const gh = new GitHub(tokenFor(flags));
  // Tag date and the merged-PR list only need the tag, not each other —
  // fetch them concurrently.
  const [pulls, sinceDate] = flags.since
    ? await Promise.all([
      gh.mergedPulls(owner, repo, flags.since),
      tagDate(gh, owner, repo, flags.since),
    ])
    : [await gh.mergedPulls(owner, repo), null];
  const version = flags.version ?? (flags.since ? `Since ${flags.since}` : 'Unreleased');
  let previous: Set<string> | undefined;
  if (flags.since) {
    if (sinceDate) {
      previous = await previousContributors(gh, owner, repo, sinceDate);
    } else {
      // mergedPulls silently falls back to all merged PRs for an unknown
      // tag; say so on stderr (stdout stays clean JSON when --json is on)
      // instead of silently covering the wrong range.
      warnUnknownTag(owner, repo, flags.since);
    }
  }
  const notes = groupPulls(version, pulls, previous, { since: flags.since, repoSlug: `${owner}/${repo}` });
  if (flags.write) {
    const file = resolve(flags.write);
    const existing = existsSync(file) ? readFileSync(file, 'utf8') : null;
    const changelog = notesToChangelog(notes);
    // prependChangelog generates its own `## [version] - date` heading, so
    // strip the heading line from the rendered changelog body first.
    const section = changelog.split('\n').slice(1).join('\n');
    const result = prependChangelog(existing, section, version);
    if (result.changed) writeFileSync(file, result.content, 'utf8');
    const text = result.changed
      ? `${changelog}\n\nWrote ${file} (${result.reason})`
      : `${changelog}\n\nDid not write ${file}: ${result.reason}`;
    out(flags, text, { ...notes, changelog, writtenTo: result.changed ? file : null, writeReason: result.reason });
    return;
  }
  if (flags.changelog) {
    const changelog = notesToChangelog(notes);
    // JSON mirrors the Markdown: include the rendered changelog text.
    out(flags, changelog, { ...notes, changelog });
  } else {
    out(flags, notesToMarkdown(notes), notes);
  }
}

async function cmdAudit(rest: string[], flags: Flags): Promise<void> {
  if (rest.length > 0) throw new Error(`audit takes no positional arguments. Got ${rest.length} (${rest.join(' ')}). Usage: maintainer-kit audit [--dir <path>] [--json]`);
  // Resolve for display and for auditDirectory, which validates that the
  // directory exists, is a directory, and holds a package.json.
  const dir = resolve(flags.dir);
  const { audit, outdated, licenses, warnings } = await auditDirectory(dir);
  out(
    flags,
    auditToMarkdown(dir, audit, outdated, licenses, warnings),
    { dir, audit, outdated, licenses, warnings },
  );
}

async function cmdDeps(rest: string[], flags: Flags): Promise<void> {
  if (rest.length > 0) throw new Error(`deps takes no positional arguments. Got ${rest.length} (${rest.join(' ')}). Usage: maintainer-kit deps [--dir <path>] [--json]`);
  // Resolve for display and for auditDeps, which validates that the
  // directory exists, is a directory, and holds a package.json.
  const dir = resolve(flags.dir);
  const report = await auditDeps(dir);
  out(flags, depsToMarkdown(report), report);
}

async function cmdStale(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('stale needs <owner/repo>. Usage: maintainer-kit stale <owner/repo> [--days-issue <n>] [--days-pr <n>] [--close] [--apply] [--json]');
  if (rest.length > 1) throw new Error(`stale takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit stale <owner/repo> [--days-issue <n>] [--days-pr <n>] [--close] [--apply] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const config = loadConfig();
  const daysIssue = flags.daysIssue ?? config.staleDaysIssue ?? 30;
  const daysPR = flags.daysPR ?? config.staleDaysPR ?? 14;
  // --dry-run wins over --apply: a dry run never closes, even if --apply
  // was also passed. --close without --apply is a dry run by default.
  const willWrite = flags.close && resolveWriteMode(flags.apply, flags.dryRun);
  // Fail fast: closing needs a token, before any API work happens.
  if (willWrite && !tokenFor(flags)) {
    throw new Error('stale --close --apply needs a GitHub token: pass --token <token> or set GITHUB_TOKEN (or GH_TOKEN). Without a token, stale --close runs as a dry run and closes nothing.');
  }
  const gh = new GitHub(tokenFor(flags));
  const [issues, pulls] = await Promise.all([gh.openIssues(owner, repo), gh.openPulls(owner, repo)]);
  const report = {
    issues: findStale(issues, daysIssue, new Date(), config.staleExemptLabels ?? []),
    prs: findStale(pulls, daysPR, new Date(), config.staleExemptLabels ?? []),
    daysIssue,
    daysPR,
  };
  if (!flags.close) {
    out(flags, staleToMarkdown(report, `${owner}/${repo}`), report);
    return;
  }
  const plan = planStaleClose(report);
  if (!willWrite) {
    const text = `${stripFooter(staleToMarkdown(report, `${owner}/${repo}`))}\n\n${staleCloseToMarkdown(plan, false)}`;
    out(flags, text, { ...report, close: { applied: false, wouldClose: plan } });
    return;
  }
  const closed = await closeStaleItems(gh, owner, repo, plan, tokenFor(flags));
  const text = `${stripFooter(staleToMarkdown(report, `${owner}/${repo}`))}\n\n${staleCloseToMarkdown(plan, true)}`;
  out(flags, text, { ...report, close: { applied: true, closed } });
}

async function cmdDiscussions(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('discussions needs <owner/repo>. Usage: maintainer-kit discussions <owner/repo> [--limit <n>] [--days <n>] [--json]');
  if (rest.length > 1) throw new Error(`discussions takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit discussions <owner/repo> [--limit <n>] [--days <n>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const limit = flags.limit ?? DEFAULT_DISCUSSIONS_LIMIT;
  const days = flags.days ?? DEFAULT_DISCUSSIONS_DAYS;
  const gh = new GitHub(tokenFor(flags));
  // GraphQL always needs a token: fetchDiscussions fails fast without
  // one, before any request, with the token hint.
  const { discussionsEnabled, total, discussions } = await fetchDiscussions(gh, owner, repo, limit);
  const report = summarizeDiscussions(discussions, days, new Date(), `${owner}/${repo}`, total, discussionsEnabled);
  out(flags, discussionsToMarkdown(report), report);
}

async function cmdContributors(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('contributors needs <owner/repo>. Usage: maintainer-kit contributors <owner/repo> [--since <ISO date>] [--json]');
  if (rest.length > 1) throw new Error(`contributors takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit contributors <owner/repo> [--since <ISO date>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  if (flags.since !== undefined && Number.isNaN(Date.parse(flags.since))) {
    throw new Error(`Invalid --since date: "${flags.since}". Expected an ISO date, e.g. --since 2026-01-01.`);
  }
  const gh = new GitHub(tokenFor(flags));
  const commits = await gh.listCommits(owner, repo, flags.since);
  const summary = summarizeContributors(commits, flags.since);
  const windowLabel = flags.since ? `since ${flags.since}` : 'all time (latest 300 commits)';
  // JSON mirrors the Markdown, including the window the summary covers
  // (the Markdown's "since …" / "all time" heading).
  out(flags, contributorsToMarkdown(summary, windowLabel, `${owner}/${repo}`), {
    repo: `${owner}/${repo}`,
    since: flags.since ?? null,
    window: windowLabel,
    contributors: summary,
  });
}

async function cmdInsights(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('insights needs <owner/repo>. Usage: maintainer-kit insights <owner/repo> [--since <ISO date>] [--json]');
  if (rest.length > 1) throw new Error(`insights takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit insights <owner/repo> [--since <ISO date>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  if (flags.since !== undefined && Number.isNaN(Date.parse(flags.since))) {
    throw new Error(`Invalid --since date: "${flags.since}". Expected an ISO date, e.g. --since 2026-01-01.`);
  }
  const gh = new GitHub(tokenFor(flags));
  // No `since` on the fetch: first-time vs returning needs each
  // contributor's earliest commit, which a since-filtered list cannot
  // tell. The analysis itself applies the window (default: last 90 days).
  const commits = await gh.listCommits(owner, repo);
  const report = analyzeInsights(commits, { repo: `${owner}/${repo}`, since: flags.since });
  out(flags, insightsToMarkdown(report), report);
}

async function cmdHealth(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('health needs <owner/repo>. Usage: maintainer-kit health <owner/repo> [--json]');
  if (rest.length > 1) throw new Error(`health takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit health <owner/repo> [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(tokenFor(flags));
  const inputs = await fetchHealthInputs(gh, owner, repo);
  const report = scoreHealth(inputs);
  out(flags, healthToMarkdown(report, `${owner}/${repo}`), report);
}

async function cmdFirstIssue(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('first-issue needs <owner/repo>. Usage: maintainer-kit first-issue <owner/repo> [--limit <n>] [--json]');
  if (rest.length > 1) throw new Error(`first-issue takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit first-issue <owner/repo> [--limit <n>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(tokenFor(flags));
  const issues = await gh.openIssues(owner, repo);
  const ranked = rankFirstIssues(issues.map((i) => ({
    number: i.number,
    title: i.title,
    body: i.body,
    labels: i.labels,
    comments: i.comments ?? 0,
    created_at: i.created_at,
  })));
  const limit = flags.limit ?? 10;
  const top = ranked.slice(0, limit);
  // firstIssuesToMarkdown carries the empty state ("No first-issue
  // candidates found."), so the live command and demo agree on it.
  out(flags, firstIssuesToMarkdown(top), { repo: `${owner}/${repo}`, limit, issues: top });
}

async function cmdDoctor(rest: string[], flags: Flags): Promise<void> {
  if (rest.length > 0) throw new Error(`doctor takes no positional arguments. Got ${rest.length} (${rest.join(' ')}). Usage: maintainer-kit doctor [--json]`);
  const report = await runDoctorChecks({ token: tokenFor(flags) });
  out(flags, doctorToMarkdown(report), report);
}

async function cmdConfig(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('config needs a subcommand. Usage: maintainer-kit config init [--force] [--json]');
  if (rest[0] !== 'init') throw new Error(`Unknown config subcommand: ${rest[0]}. Usage: maintainer-kit config init [--force] [--json]`);
  if (rest.length > 1) throw new Error(`config init takes no positional arguments. Got ${rest.length - 1} (${rest.slice(1).join(' ')}). Usage: maintainer-kit config init [--force] [--json]`);
  const { path } = initConfigFile(process.cwd(), flags.force);
  out(flags, `Created ${path}`, { path, created: true });
}

async function cmdWeekly(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('weekly needs <owner/repo>. Usage: maintainer-kit weekly <owner/repo> [--json]');
  if (rest.length > 1) throw new Error(`weekly takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit weekly <owner/repo> [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const config = loadConfig();
  const daysIssue = config.staleDaysIssue ?? 30;
  const daysPR = config.staleDaysPR ?? 14;
  const gh = new GitHub(tokenFor(flags));
  // Same fetches as the health, stale, and contributors commands.
  const [inputs, issues, pulls, commits] = await Promise.all([
    fetchHealthInputs(gh, owner, repo),
    gh.openIssues(owner, repo),
    gh.openPulls(owner, repo),
    gh.listCommits(owner, repo),
  ]);
  const health = scoreHealth(inputs);
  const staleReport = {
    issues: findStale(issues, daysIssue, new Date(), config.staleExemptLabels ?? []),
    prs: findStale(pulls, daysPR, new Date(), config.staleExemptLabels ?? []),
    daysIssue,
    daysPR,
  };
  const contributors = summarizeContributors(commits);
  const windowLabel = 'all time (latest 300 commits)';
  const digest: WeeklyDigest = {
    repo: `${owner}/${repo}`,
    health,
    stale: staleReport,
    contributors,
    contributorsWindow: windowLabel,
  };
  out(flags, weeklyToMarkdown(digest), digest);
}

async function cmdRelease(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('release needs <owner/repo>. Usage: maintainer-kit release <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--dry-run] [--apply] [--json]');
  if (rest.length > 1) throw new Error(`release takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit release <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--dry-run] [--apply] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  if (!flags.version) {
    throw new Error('release needs --version <vX.Y.Z>: the version names the tag and the release title, e.g. release owner/repo --since v0.1.0 --version v0.2.0.');
  }
  // --dry-run wins over --apply: a dry run never creates a release.
  const willWrite = resolveWriteMode(flags.apply, flags.dryRun);
  // Fail fast: creating a release needs a token, before any notes work happens.
  if (willWrite && !tokenFor(flags)) {
    throw new Error('--apply needs a GitHub token: pass --token <token> or set GITHUB_TOKEN (or GH_TOKEN). Creating a release is a write.');
  }
  const gh = new GitHub(tokenFor(flags));
  const [pulls, sinceDate] = flags.since
    ? await Promise.all([
      gh.mergedPulls(owner, repo, flags.since),
      tagDate(gh, owner, repo, flags.since),
    ])
    : [await gh.mergedPulls(owner, repo), null];
  // First-time contributors, same as release-notes: authors who merged
  // nothing before the --since tag.
  let previous: Set<string> | undefined;
  if (flags.since) {
    if (sinceDate) {
      previous = await previousContributors(gh, owner, repo, sinceDate);
    } else {
      // mergedPulls silently falls back to all merged PRs for an unknown
      // tag; say so on stderr (stdout stays clean JSON when --json is on)
      // instead of silently covering the wrong range.
      warnUnknownTag(owner, repo, flags.since);
    }
  }
  const notes = groupPulls(flags.version, pulls, previous, { since: flags.since, repoSlug: `${owner}/${repo}` });
  const plan = buildReleasePlan(flags.version, notes);
  if (!willWrite) {
    out(flags, releasePreviewToMarkdown(plan, `${owner}/${repo}`), {
      repo: `${owner}/${repo}`,
      tag: plan.tag,
      name: plan.name,
      body: plan.body,
      applied: false,
    });
    return;
  }
  const created = await createRelease(gh, owner, repo, plan, tokenFor(flags));
  out(
    flags,
    releasePreviewToMarkdown(plan, `${owner}/${repo}`, created.html_url),
    {
      repo: `${owner}/${repo}`,
      tag: created.tag_name,
      name: created.name,
      body: plan.body,
      applied: true,
      url: created.html_url,
      id: created.id,
    },
  );
}

/** Read the package version (kept in sync with package.json). */
function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

async function cmdDashboard(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('dashboard needs <owner/repo>. Usage: maintainer-kit dashboard <owner/repo> [--out <file>] [--audit] [--json]');
  if (rest.length > 1) throw new Error(`dashboard takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit dashboard <owner/repo> [--out <file>] [--audit] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const config = loadConfig();
  const daysIssue = config.staleDaysIssue ?? 30;
  const daysPR = config.staleDaysPR ?? 14;
  const gh = new GitHub(tokenFor(flags));
  const [repoInfo, inputs, issues, pulls, commits, merged, repoLabels] = await Promise.all([
    gh.getRepo(owner, repo),
    fetchHealthInputs(gh, owner, repo),
    gh.openIssues(owner, repo),
    gh.openPulls(owner, repo),
    gh.listCommits(owner, repo),
    gh.mergedPulls(owner, repo),
    // Label colours for the distribution chart; a failure here must not
    // break the dashboard, so it resolves to [] instead of rejecting.
    gh.listLabels(owner, repo).catch(() => []),
  ]);
  const recentMerged = merged.slice(0, 10);
  // Reviews for the recent merged PRs (at most 10 calls, concurrency
  // capped) — the top-reviewers section and the contributor scores.
  const reviewLists = await mapWithConcurrency(recentMerged, 5, (pr) =>
    gh.listReviews(owner, repo, pr.number).catch(() => []),
  );
  const reviewCounts = new Map<string, number>();
  for (const list of reviewLists) {
    for (const r of list) {
      const login = r.user?.login;
      if (login) reviewCounts.set(login, (reviewCounts.get(login) ?? 0) + 1);
    }
  }
  const reviewers = [...reviewCounts.entries()]
    .map(([login, reviews]) => ({ login, reviews }))
    .sort((a, b) => b.reviews - a.reviews || a.login.localeCompare(b.login))
    .slice(0, 10);
  const prCounts: Record<string, number> = {};
  for (const pr of merged) {
    const login = pr.user?.login;
    if (login) prCounts[login] = (prCounts[login] ?? 0) + 1;
  }
  // Label distribution across open issues and PRs, coloured from the
  // repo's label definitions (unknown names fall back to teal in the UI).
  const labelColors = new Map(repoLabels.map((l) => [l.name, l.color]));
  const labelCounts = new Map<string, number>();
  for (const item of [...issues, ...pulls]) {
    for (const l of item.labels ?? []) {
      labelCounts.set(l.name, (labelCounts.get(l.name) ?? 0) + 1);
    }
  }
  const labels = [...labelCounts.entries()]
    .map(([name, count]) => ({ name, color: labelColors.get(name) ?? '14b8a6', count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 8);
  const data: DashboardData = {
    repo: {
      name: repoInfo.name,
      fullName: repoInfo.full_name,
      description: repoInfo.description,
      defaultBranch: repoInfo.default_branch,
      openIssues: repoInfo.open_issues_count,
    },
    health: scoreHealth(inputs),
    stale: {
      issues: findStale(issues, daysIssue, new Date(), config.staleExemptLabels ?? []),
      prs: findStale(pulls, daysPR, new Date(), config.staleExemptLabels ?? []),
      daysIssue,
      daysPR,
    },
    contributors: summarizeContributors(commits),
    recentMergedPRs: recentMerged,
    prCounts,
    reviewers,
    labels,
    achievements: evaluateAchievements(commits, merged, Object.fromEntries(reviewCounts)),
    trends: buildTrendData(commits, merged, issues),
  };
  if (flags.audit) {
    const dir = resolve('.');
    const { audit, outdated, warnings } = await auditDirectory(dir);
    data.audit = audit;
    data.outdated = outdated;
    data.auditWarnings = warnings;
  }
  const html = renderDashboard(data);
  if (flags.out) {
    const file = resolve(flags.out);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html, 'utf8');
    out(flags, `Wrote dashboard to ${file}`, { ...data, writtenTo: file });
    return;
  }
  if (flags.json) {
    out(flags, '', data);
    return;
  }
  console.log(html);
}

async function cmdReviewQueue(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('review-queue needs <owner/repo>. Usage: maintainer-kit review-queue <owner/repo> [--json]');
  if (rest.length > 1) throw new Error(`review-queue takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit review-queue <owner/repo> [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(tokenFor(flags));
  // Each PR needs its own reviews + check-status calls, so cap the queue:
  // reviewing the 30 oldest-waiting PRs is the useful view, and fetching
  // reviews/checks for 1000 open PRs would take minutes and burn the
  // rate limit. openPulls returns oldest-updated first, so the slice
  // keeps the PRs that have waited longest.
  const limit = flags.limit ?? 30;
  const pulls = (await gh.openPulls(owner, repo)).slice(0, limit);
  // The list endpoint has no diff stats and no head SHA, so fetch the
  // per-PR detail for each queued PR (concurrency-capped); reviews and
  // check status ride on the same detail fetch.
  const inputs = await mapWithConcurrency(pulls, 5, async (pr): Promise<ReviewQueueInput> => {
    const [detail, reviews] = await Promise.all([
      gh.pull(owner, repo, pr.number),
      gh.listReviews(owner, repo, pr.number),
    ]);
    const sha = detail.head?.sha ?? pr.head?.sha;
    const checks = sha ? await gh.checkRuns(owner, repo, sha) : { state: 'unknown', total: 0 };
    const checkState = checks.state === 'success' || checks.state === 'pending' || checks.state === 'failure'
      ? checks.state
      : 'unknown';
    return {
      number: pr.number,
      title: pr.title,
      author: pr.user?.login ?? 'ghost',
      createdAt: detail.created_at ?? pr.created_at ?? pr.updated_at,
      updatedAt: pr.updated_at,
      additions: detail.additions,
      deletions: detail.deletions,
      changedFiles: detail.changed_files,
      reviews: reviews.map((r) => ({ state: r.state })),
      checks: { state: checkState, total: checks.total },
    };
  });
  const ranked = rankReviewQueue(inputs);
  // reviewQueueToMarkdown carries the empty state, so the live command
  // agrees with it. The "Showing ..." note only applies to a non-empty
  // queue, and the --limit hint only when the queue may have been cut
  // short by the limit (fewer PRs than the limit means there are no more).
  const note = ranked.length === 0
    ? undefined
    : `Showing the ${ranked.length} oldest-waiting open PR${ranked.length === 1 ? '' : 's'}${ranked.length === limit ? ' (use --limit <n> to see more)' : ''}.`;
  out(flags, reviewQueueToMarkdown(ranked, note), { repo: `${owner}/${repo}`, limit, queue: ranked });
}

async function cmdMilestone(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('milestone needs <owner/repo>. Usage: maintainer-kit milestone <owner/repo> [--milestone <title>] [--json]');
  if (rest.length > 1) throw new Error(`milestone takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit milestone <owner/repo> [--milestone <title>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(tokenFor(flags));
  const milestones = await gh.listMilestones(owner, repo);
  const picked = flags.milestone
    ? milestones.filter((m) => m.title === flags.milestone)
    : milestones;
  if (flags.milestone && picked.length === 0) {
    throw new Error(`No open milestone named "${flags.milestone}" in ${owner}/${repo}.`);
  }
  const reports = picked.map((m) => summarizeMilestone({
    title: m.title,
    dueOn: m.due_on,
    openIssues: m.open_issues,
    closedIssues: m.closed_issues,
  }));
  const text = reports.length === 0
    ? 'No open milestones.\n\n> Generated by maintainer-kit.'
    : reports.map((r) => milestoneToMarkdown(r)).join('\n\n');
  out(flags, text, { repo: `${owner}/${repo}`, milestones: reports });
}

async function cmdLabels(rest: string[], flags: Flags): Promise<void> {
  // Accept both `labels <owner/repo>` and `labels sync <owner/repo>`.
  const args = rest[0] === 'sync' ? rest.slice(1) : rest;
  if (args.length < 1) throw new Error('labels needs <owner/repo>. Usage: maintainer-kit labels [sync] <owner/repo> [--apply] [--dry-run] [--json]');
  if (args.length > 1) throw new Error(`labels takes exactly <owner/repo>. Got ${args.length} arguments (${args.join(' ')}). Usage: maintainer-kit labels [sync] <owner/repo> [--apply] [--dry-run] [--json]`);
  const { owner, repo } = parseRepoSlug(args[0]);
  // --dry-run wins over --apply: a dry run never writes, even if --apply
  // was also passed.
  const willWrite = resolveWriteMode(flags.apply, flags.dryRun);
  if (willWrite && !tokenFor(flags)) {
    throw new Error('--apply needs a GitHub token: pass --token <token> or set GITHUB_TOKEN (or GH_TOKEN). Creating and updating labels is a write.');
  }
  const config = loadConfig();
  const desired = config.labels ?? DEFAULT_CONFIG.labels;
  const gh = new GitHub(tokenFor(flags));
  const existing = await gh.listLabels(owner, repo);
  const changes = planLabelSync(desired, existing);
  if (willWrite) {
    for (const change of changes) {
      if (change.action === 'create') {
        await gh.createLabel(owner, repo, { name: change.name, color: change.color ?? '', description: change.description ?? null });
      } else if (change.action === 'update') {
        await gh.updateLabel(owner, repo, change.name, { name: change.name, color: change.color ?? '', description: change.description ?? null });
      }
    }
  }
  const text = labelSyncToMarkdown(changes, !willWrite);
  out(flags, text, { repo: `${owner}/${repo}`, applied: willWrite, changes });
}

/** Resolve --since / --season into an ISO date (or undefined for all time). */
function sinceFromFlags(flags: Flags): string | undefined {
  if (flags.since !== undefined) {
    if (Number.isNaN(Date.parse(flags.since))) {
      throw new Error(`Invalid --since date: "${flags.since}". Expected an ISO date, e.g. --since 2026-01-01.`);
    }
    return flags.since;
  }
  if (flags.season !== undefined) {
    return new Date(Date.now() - flags.season * 24 * 60 * 60 * 1000).toISOString();
  }
  return undefined;
}

async function cmdAchievements(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('achievements needs <owner/repo>. Usage: maintainer-kit achievements <owner/repo> [--since <ISO date>] [--json]');
  if (rest.length > 1) throw new Error(`achievements takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit achievements <owner/repo> [--since <ISO date>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const since = sinceFromFlags(flags);
  const gh = new GitHub(tokenFor(flags));
  const [commits, pulls] = await Promise.all([
    gh.listCommits(owner, repo, since),
    gh.mergedPulls(owner, repo),
  ]);
  const sinceMs = since ? Date.parse(since) : null;
  const merged = pulls.filter((pr) => pr.merged_at && (sinceMs === null || Date.parse(pr.merged_at) >= sinceMs));
  const list = evaluateAchievements(commits, merged);
  const text = list.length === 0 ? 'No achievements earned yet.' : achievementsToMarkdown(list);
  out(flags, text, { repo: `${owner}/${repo}`, since: since ?? null, achievements: list });
}

async function cmdLeaderboard(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('leaderboard needs <owner/repo>. Usage: maintainer-kit leaderboard <owner/repo> [--since <ISO date>] [--season <days>] [--json]');
  if (rest.length > 1) throw new Error(`leaderboard takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit leaderboard <owner/repo> [--since <ISO date>] [--season <days>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const since = sinceFromFlags(flags);
  const gh = new GitHub(tokenFor(flags));
  const [commits, pulls] = await Promise.all([
    gh.listCommits(owner, repo, since),
    gh.mergedPulls(owner, repo),
  ]);
  const board = buildLeaderboardFromHistory(commits, pulls, undefined, since);
  const windowLabel = since ? `since ${since}` : 'all time (latest 300 commits)';
  const text = board.length === 0 ? 'No activity in this window.' : leaderboardToMarkdown(board, windowLabel);
  out(flags, text, { repo: `${owner}/${repo}`, since: since ?? null, window: windowLabel, leaderboard: board });
}

async function cmdTrends(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('trends needs <owner/repo>. Usage: maintainer-kit trends <owner/repo> [--weeks <n>] [--json]');
  if (rest.length > 1) throw new Error(`trends takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit trends <owner/repo> [--weeks <n>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const weeks = flags.weeks ?? DEFAULT_WEEKS;
  if (weeks > MAX_WEEKS) {
    throw new Error(`Invalid value for --weeks: "${weeks}". Expected 1-${MAX_WEEKS}.`);
  }
  const gh = new GitHub(tokenFor(flags));
  const report = await fetchTrends(gh, owner, repo, weeks);
  out(flags, trendsToMarkdown(report), report);
}

async function cmdCompare(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 2) throw new Error('compare needs two repos. Usage: maintainer-kit compare <owner/repo> <owner/repo> [--json]');
  if (rest.length > 2) throw new Error(`compare takes exactly two <owner/repo> arguments. Got ${rest.length} (${rest.join(' ')}). Usage: maintainer-kit compare <owner/repo> <owner/repo> [--json]`);
  const a = parseRepoSlug(rest[0]);
  const b = parseRepoSlug(rest[1]);
  // parseRepoSlug also accepts GitHub URLs, so compare the normalized
  // slugs: the same repo passed as a slug and as a URL is still the same repo.
  if (`${a.owner}/${a.repo}` === `${b.owner}/${b.repo}`) {
    throw new Error(`compare needs two different repos. Got ${a.owner}/${a.repo} twice.`);
  }
  const config = loadConfig();
  const gh = new GitHub(tokenFor(flags));
  const report = await compareRepos(gh, a, b, {
    daysIssue: config.staleDaysIssue ?? 30,
    daysPR: config.staleDaysPR ?? 14,
    exemptLabels: config.staleExemptLabels ?? [],
  });
  out(flags, compareToMarkdown(report), report);
}

async function cmdResponseTime(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('response-time needs <owner/repo>. Usage: maintainer-kit response-time <owner/repo> [--days <n>] [--sla-hours <n>] [--limit <n>] [--json]');
  if (rest.length > 1) throw new Error(`response-time takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit response-time <owner/repo> [--days <n>] [--sla-hours <n>] [--limit <n>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const windowDays = flags.days ?? DEFAULT_RESPONSE_WINDOW_DAYS;
  const slaHours = flags.slaHours ?? DEFAULT_SLA_HOURS;
  const limit = flags.limit ?? DEFAULT_RESPONSE_LIMIT;
  const gh = new GitHub(tokenFor(flags));
  const items = await fetchResponseTime(gh, owner, repo, { windowDays, limit });
  const report = analyzeResponseTime(items, { repo: `${owner}/${repo}`, windowDays, slaHours });
  out(flags, responseTimeToMarkdown(report), report);
}

async function cmdCodeowners(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('codeowners needs <owner/repo>. Usage: maintainer-kit codeowners <owner/repo> [--limit <n>] [--json]');
  if (rest.length > 1) throw new Error(`codeowners takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit codeowners <owner/repo> [--limit <n>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const limit = flags.limit ?? DEFAULT_CODEOWNERS_LIMIT;
  const gh = new GitHub(tokenFor(flags));
  const report = await fetchCodeownersCoverage(gh, owner, repo, { limit });
  out(flags, codeownersToMarkdown(report), report);
}

async function cmdReleaseReady(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('release-ready needs <owner/repo>. Usage: maintainer-kit release-ready <owner/repo> [--version <vX.Y.Z>] [--json]');
  if (rest.length > 1) throw new Error(`release-ready takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit release-ready <owner/repo> [--version <vX.Y.Z>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(tokenFor(flags));
  const report = await fetchReleaseReady(gh, owner, repo, { version: flags.version });
  out(flags, releaseReadyToMarkdown(report), report);
}

async function cmdAiReview(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 2) throw new Error('ai-review needs <owner/repo> and <pr-number>. Usage: maintainer-kit ai-review <owner/repo> <pr-number> [--budget <n>] [--json]');
  if (rest.length > 2) throw new Error(`ai-review takes exactly <owner/repo> and <pr-number>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit ai-review <owner/repo> <pr-number> [--budget <n>] [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const n = Number(rest[1]);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Not a PR number: ${rest[1]}. Expected a positive integer, e.g. ai-review octocat/hello-world 42`);
  const result = await runAiReview({ repo: `${owner}/${repo}`, prNumber: n, budget: flags.budget });
  out(flags, result.text, result.data);
}

async function cmdAsk(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('ask needs a query. Usage: maintainer-kit ask "<query>" [owner/repo] [--json]. With no repo, ask answers from the offline demo data.');
  if (rest.length > 2) throw new Error(`ask takes a query and an optional <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Quote the query so it stays one argument, e.g. maintainer-kit ask "can we release v0.4.0?" owner/repo`);
  const query = rest[0].trim();
  if (query === '') throw new Error('ask needs a non-empty query. Usage: maintainer-kit ask "<query>" [owner/repo] [--json]');
  // No repo: demo mode answer, offline with no token. A repo slug is
  // validated here so a typo fails fast with the usual slug error
  // instead of surfacing from inside the routed tool.
  let repo: string | undefined;
  if (rest.length === 2) {
    const parsed = parseRepoSlug(rest[1]);
    repo = `${parsed.owner}/${parsed.repo}`;
  }
  const result = await runAsk({ query, repo, demo: repo === undefined });
  out(flags, result.text, result.data);
}

async function cmdSemanticTriage(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('semantic-triage needs <owner/repo>. Usage: maintainer-kit semantic-triage <owner/repo> [--json]');
  if (rest.length > 1) throw new Error(`semantic-triage takes exactly <owner/repo>. Got ${rest.length} arguments (${rest.join(' ')}). Usage: maintainer-kit semantic-triage <owner/repo> [--json]`);
  const { owner, repo } = parseRepoSlug(rest[0]);
  const result = await runSemanticTriage({ repo: `${owner}/${repo}` });
  out(flags, result.text, result.data);
}

async function cmdBenchmark(rest: string[], flags: Flags): Promise<void> {
  if (rest.length > 0) throw new Error(`benchmark takes no positional arguments. Got ${rest.length} (${rest.join(' ')}). Usage: maintainer-kit benchmark [--json]`);
  const result = runBenchmarkCommand();
  out(flags, result.text, result.data);
}

async function cmdCi(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('ci needs a subcommand. Usage: maintainer-kit ci init [--force] [--json]');
  if (rest[0] !== 'init') throw new Error(`Unknown ci subcommand: ${rest[0]}. Usage: maintainer-kit ci init [--force] [--json]`);
  if (rest.length > 1) throw new Error(`ci init takes no positional arguments. Got ${rest.length - 1} (${rest.slice(1).join(' ')}). Usage: maintainer-kit ci init [--force] [--json]`);
  const result = initCiWorkflow(process.cwd(), { force: flags.force });
  const text = `Created ${result.path}\nThe workflow runs health and release-ready weekly with read-only permissions. Commit ${CI_WORKFLOW_PATH} to enable it.`;
  out(flags, text, { path: result.path, written: result.written, content: result.content });
}

async function cmdMcp(rest: string[], _flags: Flags): Promise<void> {
  if (rest.length > 0) throw new Error(`mcp takes no positional arguments. Got ${rest.length} (${rest.join(' ')}). Usage: maintainer-kit mcp`);
  // Stdio is the protocol: no extra stdout chatter, one JSON-RPC
  // response per line until stdin closes.
  await startMcpServer();
}

async function cmdStudio(rest: string[], _flags: Flags): Promise<void> {
  if (rest.length > 0) throw new Error(`studio takes no positional arguments. Got ${rest.length} (${rest.join(' ')}). Usage: maintainer-kit studio [--port <n>]`);
  const port = _flags.port ?? 4173;
  if (port > 65535) throw new Error(`Invalid value for --port: "${port}". Expected a port between 1 and 65535.`);
  const handle = await startStudio({ port });
  console.log(`AI Studio running at ${handle.url} (press Ctrl+C to stop)`);
  // Keep the process alive until SIGINT or SIGTERM, then close the
  // server and let main() return.
  await new Promise<void>((resolvePromise) => {
    const stop = (): void => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      handle.close().then(
        () => resolvePromise(),
        () => resolvePromise(),
      );
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}

async function cmdMotivate(_rest: string[], flags: Flags): Promise<void> {
  if (_rest.length > 0) throw new Error(`motivate takes no positional arguments. Got ${_rest.length} (${_rest.join(' ')}). Usage: maintainer-kit motivate [--seed <n>] [--json]`);
  const line = randomMotivation(flags.seed);
  out(flags, line, { line });
}

async function cmdDemo(rest: string[], flags: Flags): Promise<void> {
  const [sub, ...subArgs] = rest;
  const d = demoData();
  const demoNow = new Date(DEMO_DATE);
  const config = loadConfig();
  // Demo mode never touches the network and never writes: --apply is
  // refused for the write-capable subcommands, and --token is ignored.
  const refuseWrite = (name: string): void => {
    if (flags.apply) throw new Error(`demo ${name} is read-only: --apply does nothing in demo mode. Run the real ${name} command against a repo to apply changes.`);
  };
  if (!sub || sub === '--help' || sub === '-h') {
    console.log(demoHelp());
    return;
  }
  if (!DEMO_COMMANDS.some((c) => c === `maintainer-kit demo ${sub}` || c.startsWith(`maintainer-kit demo ${sub} `))) {
    throw new Error(`Unknown demo command: ${sub}. Run maintainer-kit demo for the list of demo commands.`);
  }
  if (sub === 'pr-review') {
    if (flags.comment) throw new Error('demo pr-review is read-only: --comment does nothing in demo mode. Run the real pr-review command against a repo to post a comment.');
    const n = subArgs.length > 0 ? Number(subArgs[0]) : DEMO_PR_NUMBER;
    if (!Number.isInteger(n) || n <= 0) throw new Error(`Not a PR number: ${subArgs[0]}. Expected a positive integer.`);
    const pull = [...d.pulls, ...d.openPulls].find((p) => p.number === n);
    if (!pull) throw new Error(`No demo PR #${n}. Try ${DEMO_PR_NUMBER}.`);
    const files = d.prFiles[n] ?? [];
    const review = summarizePull(pull, files, [], config);
    out(flags, reviewToMarkdown(review), review);
    return;
  }
  if (sub === 'triage') {
    refuseWrite('triage');
    const results = d.openIssues.map((issue) => {
      const result = triageIssue(issue.title, issue.body, config);
      const duplicates = findDuplicates(issue, d.openIssues.filter((o) => o.number !== issue.number));
      // closedAsDuplicate: null keeps the demo JSON the same shape as
      // the live command's (which always carries the key).
      return { number: issue.number, title: issue.title, ...result, duplicates, closedAsDuplicate: null };
    });
    // Same per-issue blocks as the live command (including the
    // duplicates line), one footer for the whole run. With
    // --close-duplicates, show the "Would close" line for high-confidence
    // duplicates of older issues: the old code passed no dupAction, so
    // the flag was silently ignored in demo mode.
    const text = results.length === 0
      ? 'No open issues to triage.\n\n> Generated by maintainer-kit.'
      : `${results.map((r) => {
          const strongDup = flags.closeDuplicates
            ? r.duplicates.find((dup) => dup.score >= 0.8 && dup.number < r.number)
            : undefined;
          const dupAction = strongDup
            ? `\nWould close as a duplicate of #${strongDup.number} (demo is read-only: nothing was closed).`
            : '';
          return triageBlock({ number: r.number, title: r.title }, r, r.duplicates, dupAction);
        }).join('\n\n')}\n\n> Generated by maintainer-kit.`;
    out(flags, text, { repo: d.repo, applied: false, results });
    return;
  }
  if (sub === 'release-notes') {
    if (flags.write) throw new Error('demo release-notes is read-only: --write does nothing in demo mode. Run the real release-notes command against a repo to write the CHANGELOG.');
    const notes = groupPulls(d.version, d.pulls, new Set(d.previousContributors), { since: d.sinceTag, repoSlug: d.repo });
    if (flags.changelog) {
      const changelog = notesToChangelog(notes);
      out(flags, changelog, { ...notes, changelog });
    } else {
      out(flags, notesToMarkdown(notes), notes);
    }
    return;
  }
  if (sub === 'stale') {
    refuseWrite('stale');
    const report = {
      issues: findStale(d.openIssues, config.staleDaysIssue ?? 30, demoNow, config.staleExemptLabels ?? []),
      prs: findStale(d.openPulls, config.staleDaysPR ?? 14, demoNow, config.staleExemptLabels ?? []),
      daysIssue: config.staleDaysIssue ?? 30,
      daysPR: config.staleDaysPR ?? 14,
    };
    // --close shows the close plan as a dry-run preview, like the live
    // command's default: the old code ignored the flag silently.
    if (flags.close) {
      const targets = planStaleClose(report);
      out(
        flags,
        staleCloseToMarkdown(targets, false, 'Demo is read-only: --apply is refused in demo mode. Run the real stale command to close these.'),
        { repo: d.repo, applied: false, targets },
      );
      return;
    }
    out(flags, staleToMarkdown(report, d.repo), report);
    return;
  }
  if (sub === 'contributors') {
    const summary = summarizeContributors(d.commits);
    const windowLabel = 'all time (latest 300 commits)';
    // Same JSON shape as the live command: since and window included.
    out(flags, contributorsToMarkdown(summary, windowLabel, d.repo), { repo: d.repo, since: null, window: windowLabel, contributors: summary });
    return;
  }
  if (sub === 'health') {
    const report = scoreHealth(d.healthInputs);
    out(flags, healthToMarkdown(report, d.repo), report);
    return;
  }
  if (sub === 'first-issue') {
    const ranked = rankFirstIssues(d.openIssues, demoNow);
    const limit = flags.limit ?? 10;
    const top = ranked.slice(0, limit);
    out(flags, firstIssuesToMarkdown(top), { repo: d.repo, limit, issues: top });
    return;
  }
  if (sub === 'audit') {
    out(flags, auditToMarkdown(d.repo, d.audit, d.outdated, d.licenses, []), { dir: d.repo, audit: d.audit, outdated: d.outdated, licenses: d.licenses, warnings: [] });
    return;
  }
  if (sub === 'weekly') {
    const digest: WeeklyDigest = {
      repo: d.repo,
      health: scoreHealth(d.healthInputs),
      stale: {
        issues: findStale(d.openIssues, config.staleDaysIssue ?? 30, demoNow, config.staleExemptLabels ?? []),
        prs: findStale(d.openPulls, config.staleDaysPR ?? 14, demoNow, config.staleExemptLabels ?? []),
        daysIssue: config.staleDaysIssue ?? 30,
        daysPR: config.staleDaysPR ?? 14,
      },
      contributors: summarizeContributors(d.commits),
      contributorsWindow: 'all time (latest 300 commits)',
    };
    out(flags, weeklyToMarkdown(digest), digest);
    return;
  }
  if (sub === 'labels') {
    refuseWrite('labels');
    const changes = planLabelSync(DEFAULT_CONFIG.labels, d.existingLabels);
    out(flags, labelSyncToMarkdown(changes), { repo: d.repo, applied: false, changes });
    return;
  }
  if (sub === 'achievements') {
    const list = evaluateAchievements(d.commits, d.pulls);
    // achievementsToMarkdown carries the empty state, footer included.
    out(flags, achievementsToMarkdown(list), { repo: d.repo, since: null, achievements: list });
    return;
  }
  if (sub === 'leaderboard') {
    const board = buildLeaderboardFromHistory(d.commits, d.pulls);
    // Same JSON shape as the live command: since and window included.
    out(flags, leaderboardToMarkdown(board, 'demo window'), { repo: d.repo, since: null, window: 'demo window', leaderboard: board });
    return;
  }
  if (sub === 'discussions') {
    const limit = flags.limit ?? DEFAULT_DISCUSSIONS_LIMIT;
    const days = flags.days ?? DEFAULT_DISCUSSIONS_DAYS;
    const report = summarizeDiscussions(d.discussions.slice(0, limit), days, demoNow, d.repo, d.discussions.length, true);
    out(flags, discussionsToMarkdown(report), report);
    return;
  }
  // The AI and analysis subcommands below run through the shared tool
  // layer in demo mode: same implementations as the MCP tools and the
  // live commands, fed with the offline fixtures.
  if (sub === 'release-ready') {
    const result = await runMaintainerTool('maintainer_release_ready', {
      demo: true,
      version: flags.version ?? d.version,
    });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'ask') {
    const query = subArgs.join(' ').trim();
    if (query === '') {
      throw new Error('demo ask needs a query. Usage: maintainer-kit demo ask "<query>", e.g. maintainer-kit demo ask "can we release v0.4.0?"');
    }
    const result = await runAsk({ query, demo: true });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'ai-review') {
    if (subArgs.length > 1) throw new Error(`demo ai-review takes at most one PR number. Got ${subArgs.length} arguments (${subArgs.join(' ')}). Usage: maintainer-kit demo ai-review [pr-number]`);
    const n = subArgs.length > 0 ? Number(subArgs[0]) : DEMO_PR_NUMBER;
    if (!Number.isInteger(n) || n <= 0) throw new Error(`Not a PR number: ${subArgs[0]}. Expected a positive integer.`);
    const result = await runAiReview({ demo: true, prNumber: n, budget: flags.budget });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'semantic-triage') {
    const result = await runSemanticTriage({ demo: true });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'codeowners') {
    const result = await runMaintainerTool('maintainer_codeowners', {
      demo: true,
      ...(flags.limit !== undefined ? { limit: flags.limit } : {}),
    });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'response-time') {
    const result = await runMaintainerTool('maintainer_response_time', {
      demo: true,
      ...(flags.days !== undefined ? { days: flags.days } : {}),
      ...(flags.slaHours !== undefined ? { slaHours: flags.slaHours } : {}),
    });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'review-queue') {
    const result = await runMaintainerTool('maintainer_review_queue', {
      demo: true,
      ...(flags.limit !== undefined ? { limit: flags.limit } : {}),
    });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'insights') {
    const result = await runMaintainerTool('maintainer_insights', {
      demo: true,
      ...(flags.since !== undefined ? { since: flags.since } : {}),
    });
    out(flags, result.text, result.data);
    return;
  }
  if (sub === 'dashboard') {
    const prCounts: Record<string, number> = {};
    for (const pr of d.pulls) {
      const login = pr.user?.login;
      if (login) prCounts[login] = (prCounts[login] ?? 0) + 1;
    }
    const labelCounts = new Map<string, number>();
    for (const item of [...d.openIssues, ...d.openPulls]) {
      for (const l of item.labels ?? []) {
        labelCounts.set(l.name, (labelCounts.get(l.name) ?? 0) + 1);
      }
    }
    const labels = [...labelCounts.entries()]
      .map(([name, count]) => ({ name, color: '14b8a6', count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 8);
    const data: DashboardData = {
      repo: { name: 'maintainer-kit', fullName: d.repo, description: 'Demo repository for maintainer-kit.', defaultBranch: 'main', openIssues: d.openIssues.length },
      health: scoreHealth(d.healthInputs),
      stale: {
        issues: findStale(d.openIssues, config.staleDaysIssue ?? 30, demoNow, config.staleExemptLabels ?? []),
        prs: findStale(d.openPulls, config.staleDaysPR ?? 14, demoNow, config.staleExemptLabels ?? []),
        daysIssue: config.staleDaysIssue ?? 30,
        daysPR: config.staleDaysPR ?? 14,
      },
      contributors: summarizeContributors(d.commits),
      recentMergedPRs: d.pulls.slice(0, 10),
      prCounts,
      reviewers: [],
      labels,
      achievements: evaluateAchievements(d.commits, d.pulls),
      trends: buildTrendData(d.commits, d.pulls, d.openIssues, demoNow),
      audit: d.audit,
      outdated: d.outdated,
    };
    const html = renderDashboard(data);
    if (flags.out) {
      const file = resolve(flags.out);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, html, 'utf8');
      out(flags, `Wrote dashboard to ${file}`, { ...data, writtenTo: file });
      return;
    }
    if (flags.json) {
      out(flags, '', data);
      return;
    }
    console.log(html);
    return;
  }
  throw new Error(`Unknown demo command: ${sub}. Run maintainer-kit demo for the list of demo commands.`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const [cmd, ...args] = argv;
  // --version prints the version plus today's maintainer tip.
  if (cmd === '--version' || cmd === '-v') {
    console.log(`maintainer-kit ${packageVersion()}\nTip: ${tipForDay()}`);
    return;
  }
  // --help / -h anywhere (including after a command) prints usage.
  if (!cmd || cmd === '--help' || cmd === '-h' || args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const { rest, flags } = parseFlags(args);
  if (cmd === 'pr-review') await cmdPrReview(rest, flags);
  else if (cmd === 'triage') await cmdTriage(rest, flags);
  else if (cmd === 'release-notes') await cmdReleaseNotes(rest, flags);
  else if (cmd === 'audit') await cmdAudit(rest, flags);
  else if (cmd === 'deps') await cmdDeps(rest, flags);
  else if (cmd === 'insights') await cmdInsights(rest, flags);
  else if (cmd === 'stale') await cmdStale(rest, flags);
  else if (cmd === 'discussions') await cmdDiscussions(rest, flags);
  else if (cmd === 'contributors') await cmdContributors(rest, flags);
  else if (cmd === 'health') await cmdHealth(rest, flags);
  else if (cmd === 'first-issue') await cmdFirstIssue(rest, flags);
  else if (cmd === 'doctor') await cmdDoctor(rest, flags);
  else if (cmd === 'config') await cmdConfig(rest, flags);
  else if (cmd === 'weekly') await cmdWeekly(rest, flags);
  else if (cmd === 'release') await cmdRelease(rest, flags);
  else if (cmd === 'dashboard') await cmdDashboard(rest, flags);
  else if (cmd === 'review-queue') await cmdReviewQueue(rest, flags);
  else if (cmd === 'milestone') await cmdMilestone(rest, flags);
  else if (cmd === 'labels') await cmdLabels(rest, flags);
  else if (cmd === 'achievements') await cmdAchievements(rest, flags);
  else if (cmd === 'leaderboard') await cmdLeaderboard(rest, flags);
  else if (cmd === 'trends') await cmdTrends(rest, flags);
  else if (cmd === 'compare') await cmdCompare(rest, flags);
  else if (cmd === 'response-time') await cmdResponseTime(rest, flags);
  else if (cmd === 'codeowners') await cmdCodeowners(rest, flags);
  else if (cmd === 'release-ready') await cmdReleaseReady(rest, flags);
  else if (cmd === 'ai-review') await cmdAiReview(rest, flags);
  else if (cmd === 'ask') await cmdAsk(rest, flags);
  else if (cmd === 'semantic-triage') await cmdSemanticTriage(rest, flags);
  else if (cmd === 'benchmark') await cmdBenchmark(rest, flags);
  else if (cmd === 'ci') await cmdCi(rest, flags);
  else if (cmd === 'mcp') await cmdMcp(rest, flags);
  else if (cmd === 'studio') await cmdStudio(rest, flags);
  else if (cmd === 'demo') await cmdDemo(rest, flags);
  else if (cmd === 'motivate') await cmdMotivate(rest, flags);
  else throw new Error(`Unknown command: ${cmd}\n${USAGE}`);
}

const invokedAsCli = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsCli) {
  main().catch((err: unknown) => {
    // Redact any token-shaped string before printing: an error that quotes
    // back user input (e.g. a token pasted as a repo slug) must not leak it.
    const message = redact((err as Error).message ?? String(err));
    const hint = hintFor(message);
    console.error(`maintainer-kit: ${message}${hint ? `\n${hint}` : ''}`);
    process.exit(1);
  });
}
