#!/usr/bin/env node
// maintainer-kit CLI — one tool for the four jobs a maintainer repeats:
//   pr-review     <owner/repo> <pr-number>   review summary from a PR diff
//   triage        <owner/repo> [--apply]     label + prioritize open issues
//   release-notes <owner/repo> [--since tag] [--version vX.Y.Z]
//   audit         [--dir path]               npm audit + outdated summary
// Flags: --token <gh token> (or GITHUB_TOKEN env), --json
// Read-only by default; only `triage --apply` writes (sets labels via API).

import { GitHub, parseRepoSlug } from './github.js';
import { reviewToMarkdown, summarizePull } from './pr-review.js';
import { triageIssue, triageToMarkdown } from './triage.js';
import { groupPulls, notesToMarkdown } from './release-notes.js';
import { auditDirectory, auditToMarkdown } from './audit.js';

const USAGE = `maintainer-kit — maintainer automation for open-source projects

Usage:
  maintainer-kit pr-review <owner/repo> <pr-number> [--json]
  maintainer-kit triage <owner/repo> [--apply] [--json]
  maintainer-kit release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--json]
  maintainer-kit audit [--dir <path>] [--json]

Options:
  --token <token>   GitHub token (or GITHUB_TOKEN env). Read-only unless --apply.
  --json            Print machine-readable JSON instead of Markdown.
`;

interface Flags { token?: string; json: boolean; apply: boolean; since?: string; version?: string; dir: string; }

function parseFlags(args: string[]): { rest: string[]; flags: Flags } {
  const flags: Flags = { json: false, apply: false, dir: '.' };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json') flags.json = true;
    else if (a === '--apply') flags.apply = true;
    else if (a === '--token') flags.token = args[++i];
    else if (a === '--since') flags.since = args[++i];
    else if (a === '--version') flags.version = args[++i];
    else if (a === '--dir') flags.dir = args[++i];
    else if (a.startsWith('--')) throw new Error(`Unknown flag: ${a}`);
    else rest.push(a);
  }
  return { rest, flags };
}

function out(flags: Flags, text: string, json: unknown): void {
  console.log(flags.json ? JSON.stringify(json, null, 2) : text);
}

async function cmdPrReview(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 2) throw new Error('pr-review needs <owner/repo> and <pr-number>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const n = Number(rest[1]);
  if (!Number.isInteger(n)) throw new Error(`Not a PR number: ${rest[1]}`);
  const gh = new GitHub(flags.token ?? process.env.GITHUB_TOKEN);
  const pr = await gh.pull(owner, repo, n);
  const files = await gh.pullFiles(owner, repo, n);
  const reviewers = new Set<string>();
  for (const f of files.slice(0, 5)) {
    for (const r of await gh.recentCommitters(owner, repo, f.filename, pr.user.login)) reviewers.add(r);
  }
  const review = summarizePull(pr, files, [...reviewers].slice(0, 5));
  out(flags, reviewToMarkdown(review), review);
}

async function cmdTriage(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('triage needs <owner/repo>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(flags.token ?? process.env.GITHUB_TOKEN);
  const issues = await gh.openIssues(owner, repo);
  const results = [];
  for (const issue of issues) {
    const result = triageIssue(issue.title, issue.body);
    results.push({ number: issue.number, title: issue.title, ...result });
    if (flags.apply) {
      if (!flags.token && !process.env.GITHUB_TOKEN) throw new Error('--apply needs a GitHub token');
      await gh.patch(`/repos/${owner}/${repo}/issues/${issue.number}`, {
        labels: [...new Set([...issue.labels.map((l) => l.name), ...result.labels, `priority:${result.priority}`])],
      });
    }
  }
  const text = results.length === 0
    ? 'No open issues to triage.'
    : results.map((r) => triageToMarkdown({ number: r.number, title: r.title }, r)).join('\n\n');
  out(flags, text, results);
}

async function cmdReleaseNotes(rest: string[], flags: Flags): Promise<void> {
  if (rest.length < 1) throw new Error('release-notes needs <owner/repo>');
  const { owner, repo } = parseRepoSlug(rest[0]);
  const gh = new GitHub(flags.token ?? process.env.GITHUB_TOKEN);
  const pulls = await gh.mergedPulls(owner, repo, flags.since);
  const version = flags.version ?? (flags.since ? `Since ${flags.since}` : 'Unreleased');
  const notes = groupPulls(version, pulls);
  out(flags, notesToMarkdown(notes), notes);
}

async function cmdAudit(rest: string[], flags: Flags): Promise<void> {
  void rest;
  const { audit, outdated } = await auditDirectory(flags.dir);
  out(flags, auditToMarkdown(flags.dir, audit, outdated), { dir: flags.dir, audit, outdated });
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
  else throw new Error(`Unknown command: ${cmd}\n${USAGE}`);
}

main().catch((err: unknown) => {
  console.error(`maintainer-kit: ${(err as Error).message}`);
  process.exit(1);
});
