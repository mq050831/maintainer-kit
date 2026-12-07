#!/usr/bin/env node
// maintainer-kit CLI — one tool for the jobs a maintainer repeats:
//   pr-review     <owner/repo> <pr-number>   review summary from a PR diff
//   triage        <owner/repo> [--apply]     label + prioritize open issues
//   release-notes <owner/repo> [--since tag] [--version vX.Y.Z] [--changelog]
//   audit         [--dir path]               npm audit + outdated + licenses
//   stale         <owner/repo>               find untouched issues and PRs
//   contributors  <owner/repo> [--since date] contributor activity summary
// Flags: --token <gh token> (or GITHUB_TOKEN/GH_TOKEN env), --json
// Read-only by default; only `triage --apply` writes (sets labels via API).
// Repo config: an optional `.maintainerkit.json` (searched upward from the
// working directory) customizes risk paths, triage labels, staleness, and
// generated-file patterns; see docs/configuration.md.

import { GitHub, parseRepoSlug, resolveToken } from './github.js';
import { loadConfig } from './config.js';
import { reviewToMarkdown, summarizePull } from './pr-review.js';
import { findDuplicates, triageIssue, triageToMarkdown } from './triage.js';
import { groupPulls, notesToChangelog, notesToMarkdown } from './release-notes.js';
import { auditDirectory, auditToMarkdown } from './audit.js';
import { findStale, staleToMarkdown } from './stale.js';
import { contributorsToMarkdown, summarizeContributors } from './contributors.js';

const USAGE = `maintainer-kit — maintainer automation for open-source projects

Usage:
  maintainer-kit pr-review <owner/repo> <pr-number> [--json]
  maintainer-kit triage <owner/repo> [--apply] [--dry-run] [--json]
  maintainer-kit release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog] [--json]
  maintainer-kit audit [--dir <path>] [--json]
  maintainer-kit stale <owner/repo> [--days-issue <n>] [--days-pr <n>] [--json]
  maintainer-kit contributors <owner/repo> [--since <ISO date>] [--json]

Options:
  --token <token>   GitHub token (or GITHUB_TOKEN / GH_TOKEN env). Read-only unless --apply.
  --json            Print machine-readable JSON instead of Markdown.
  --apply           triage: actually set the labels (default is a dry run).
  --dry-run         triage: show exactly what would change, without applying.
  --changelog       release-notes: print Keep-a-Changelog output instead of notes.
`;

interface Flags {
  token?: string;
  json: boolean;
  apply: boolean;
  dryRun: boolean;
  changelog: boolean;
  since?: string;
  version?: string;
  dir: string;
  daysIssue?: number;
  daysPR?: number;
}

function parseFlags(args: string[]): { rest: string[]; flags: Flags } {
  const flags: Flags = { json: false, apply: false, dryRun: false, changelog: false, dir: '.' };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json') flags.json = true;
    else if (a === '--apply') flags.apply = true;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--changelog') flags.changelog = true;
    else if (a === '--token') flags.token = args[++i];
    else if (a === '--since') flags.since = args[++i];
    else if (a === '--version') flags.version = args[++i];
    else if (a === '--dir') flags.dir = args[++i];
    else if (a === '--days-issue') flags.daysIssue = Number(args[++i]);
    else if (a === '--days-pr') flags.daysPR = Number(args[++i]);
    else if (a.startsWith('--')) throw new Error(`Unknown flag: ${a}`);
    else rest.push(a);
  }
  return { rest, flags };
}

function out(flags: Flags, text: string, json: unknown): void {
  console.log(flags.json ? JSON.stringify(json, null, 2) : text);
}

function tokenFor(flags: Flags): string | undefined {
  return resolveToken(flags.token);
}

async function cmdPrReview(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 2) throw new Error('pr-review needs <owner/repo> and <pr-number>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const n = Number(rest[1]);
  if (!Number.isInteger(n)) throw new Error(`Not a PR number: ${rest[1]}`);
  const config = loadConfig();
  const gh = new GitHub(tokenFor(flags));
  const pr = await gh.pull(owner, repo, n);
  const files = await gh.pullFiles(owner, repo, n);
  const reviewers = new Set<string>();
  for (const f of files.slice(0, 5)) {
    for (const r of await gh.recentCommitters(owner, repo, f.filename, pr.user.login)) reviewers.add(r);
  }
  const review = summarizePull(pr, files, [...reviewers].slice(0, 5), config);
  out(flags, reviewToMarkdown(review), review);
}

async function cmdTriage(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('triage needs <owner/repo>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const config = loadConfig();
  const gh = new GitHub(tokenFor(flags));
  const issues = await gh.openIssues(owner, repo);
  const results = [];
  for (const issue of issues) {
    const result = triageIssue(issue.title, issue.body, config);
    const duplicates = findDuplicates(
      issue,
      issues.filter((o) => o.number !== issue.number),
    );
    results.push({ number: issue.number, title: issue.title, ...result, duplicates });
    if (flags.apply) {
      if (!tokenFor(flags)) throw new Error('--apply needs a GitHub token');
      await gh.patch(`/repos/${owner}/${repo}/issues/${issue.number}`, {
        labels: [...new Set([...issue.labels.map((l) => l.name), ...result.labels, `priority:${result.priority}`])],
      });
    }
  }
  const text = results.length === 0
    ? 'No open issues to triage.'
    : results.map((r) => {
      const base = triageToMarkdown({ number: r.number, title: r.title }, r);
      const dup = r.duplicates.length > 0
        ? `\nPossible duplicates: ${r.duplicates.map((d) => `#${d.number} “${d.title}” (${d.score})`).join('; ')}`
        : '';
      const mode = flags.apply ? '\nApplied.' : '\nDry run — nothing changed. Add --apply to set the labels.';
      return base + dup + mode;
    }).join('\n\n');
  out(flags, text, results);
}

/** Resolve a tag to its commit date (ISO), or null when the tag is unknown. */
async function tagDate(gh: GitHub, owner: string, repo: string, tag: string): Promise<string | null> {
  try {
    const ref = await gh.get<{ object: { sha: string } }>(
      `/repos/${owner}/${repo}/git/ref/tags/${encodeURIComponent(tag)}`,
    );
    const commit = await gh.get<{ commit: { committer: { date: string } } }>(
      `/repos/${owner}/${repo}/git/commits/${ref.object.sha}`,
    );
    return commit.commit.committer.date;
  } catch {
    return null;
  }
}

async function cmdReleaseNotes(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('release-notes needs <owner/repo>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(tokenFor(flags));
  const pulls = await gh.mergedPulls(owner, repo, flags.since);
  const version = flags.version ?? (flags.since ? `Since ${flags.since}` : 'Unreleased');
  let previous: Set<string> | undefined;
  if (flags.since) {
    const sinceDate = await tagDate(gh, owner, repo, flags.since);
    if (sinceDate) {
      const all = await gh.mergedPulls(owner, repo);
      previous = new Set(
        all.filter((pr) => pr.merged_at && pr.merged_at <= sinceDate).map((pr) => pr.user.login),
      );
    }
  }
  const notes = groupPulls(version, pulls, previous, { since: flags.since, repoSlug: `${owner}/${repo}` });
  if (flags.changelog) {
    out(flags, notesToChangelog(notes), notes);
  } else {
    out(flags, notesToMarkdown(notes), notes);
  }
}

async function cmdAudit(rest: string[], flags: Flags): Promise<void> {
  void rest;
  const { audit, outdated, licenses } = await auditDirectory(flags.dir);
  out(
    flags,
    auditToMarkdown(flags.dir, audit, outdated, licenses),
    { dir: flags.dir, audit, outdated, licenses },
  );
}

async function cmdStale(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('stale needs <owner/repo>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const config = loadConfig();
  const daysIssue = flags.daysIssue ?? config.staleDaysIssue ?? 30;
  const daysPR = flags.daysPR ?? config.staleDaysPR ?? 14;
  const gh = new GitHub(tokenFor(flags));
  const [issues, pulls] = await Promise.all([gh.openIssues(owner, repo), gh.openPulls(owner, repo)]);
  const report = {
    issues: findStale(issues, daysIssue, new Date(), config.staleExemptLabels ?? []),
    prs: findStale(pulls, daysPR, new Date(), config.staleExemptLabels ?? []),
    daysIssue,
    daysPR,
  };
  out(flags, staleToMarkdown(report), report);
}

async function cmdContributors(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('contributors needs <owner/repo>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(tokenFor(flags));
  const commits = await gh.listCommits(owner, repo, flags.since);
  const summary = summarizeContributors(commits, flags.since);
  const windowLabel = flags.since ? `since ${flags.since}` : 'all time (latest 300 commits)';
  out(flags, contributorsToMarkdown(summary, windowLabel), summary);
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    return;
  }
  const { rest, flags } = parseFlags(args);
  if (cmd === 'pr-review') await cmdPrReview(rest, flags);
  else if (cmd === 'triage') await cmdTriage(rest, flags);
  else if (cmd === 'release-notes') await cmdReleaseNotes(rest, flags);
  else if (cmd === 'audit') await cmdAudit(rest, flags);
  else if (cmd === 'stale') await cmdStale(rest, flags);
  else if (cmd === 'contributors') await cmdContributors(rest, flags);
  else throw new Error(`Unknown command: ${cmd}\n${USAGE}`);
}

main().catch((err: unknown) => {
  console.error(`maintainer-kit: ${(err as Error).message}`);
  process.exit(1);
});
