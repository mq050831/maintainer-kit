// Activity trends over time: commits, PRs opened, and issues opened per
// week over the last N weeks, rendered as plain-text bar charts (ASCII
// bars, no emoji). Pure bucketing/rendering plus a capped live gather
// (read-only) so a huge repo never triggers an unbounded walk: commits
// come from GitHub.listCommits (latest 300) and issues/PRs from the
// issues list endpoint (state=all, 5 pages / 500 items, newest first).
// When a fetch hits its cap the report says so — the counts are then
// lower bounds, not exact totals.

import { GitHub } from './github.js';
import type { GhCommit, GhIssue } from './github.js';
import { formatCount } from './format.js';

export const DEFAULT_WEEKS = 8;
export const MAX_WEEKS = 52;
const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_ISSUE_PAGES = 5;
const MAX_ISSUES = MAX_ISSUE_PAGES * 100;
const MAX_COMMITS = 300;
const BAR_WIDTH = 30;

export interface WeekBucket {
  /** ISO date (YYYY-MM-DD) of the first day of the week. */
  weekStart: string;
  commits: number;
  prs: number;
  issues: number;
}

export interface TrendsReport {
  repo: string;
  weeks: number;
  /** ISO date of the first day of the oldest week. */
  windowStart: string;
  /** ISO date of the last day included. */
  windowEnd: string;
  /** True when a fetch hit its cap, so counts are lower bounds. */
  capped: boolean;
  totals: { commits: number; prs: number; issues: number };
  /** Oldest week first. */
  buckets: WeekBucket[];
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Bucket dated items into weeks. `items` are dated by `dateOf`; a PR is
 * an issue item carrying a `pull_request` field. Buckets are oldest
 * first; bucket 0 starts `weeks` weeks ago, the last bucket is the
 * current (partial) week. Items older than the window or with an
 * unparseable date are skipped; items dated in the future land in the
 * current week (clock skew) rather than being dropped.
 */
export function bucketTrends(
  commits: GhCommit[],
  items: GhIssue[],
  weeks: number,
  now: Date = new Date(),
): WeekBucket[] {
  const nowMs = now.getTime();
  const windowStartMs = nowMs - weeks * MS_PER_WEEK;
  const buckets: WeekBucket[] = Array.from({ length: weeks }, (_, i) => ({
    weekStart: isoDay(windowStartMs + i * MS_PER_WEEK),
    commits: 0,
    prs: 0,
    issues: 0,
  }));
  const place = (date: string | null | undefined, field: 'commits' | 'prs' | 'issues'): void => {
    if (!date) return;
    const ms = new Date(date).getTime();
    if (Number.isNaN(ms)) return;
    if (ms < windowStartMs) return;
    // Weeks are counted back from now: index 0 is the oldest week.
    // A boundary instant belongs to the week starting then, so the
    // count uses ceil, not floor: an item exactly 1 week before now
    // starts the current week, it does not end the previous one.
    // Clamp both ends: future-dated items land in the current week.
    const fromEnd = Math.ceil((nowMs - ms) / MS_PER_WEEK) - 1;
    const index = weeks - 1 - Math.min(Math.max(fromEnd, 0), weeks - 1);
    buckets[index][field] += 1;
  };
  for (const c of commits) place(c.commit?.author?.date, 'commits');
  for (const item of items) {
    place(item.created_at, item.pull_request ? 'prs' : 'issues');
  }
  return buckets;
}

function totalsOf(buckets: WeekBucket[]): { commits: number; prs: number; issues: number } {
  return {
    commits: buckets.reduce((s, b) => s + b.commits, 0),
    prs: buckets.reduce((s, b) => s + b.prs, 0),
    issues: buckets.reduce((s, b) => s + b.issues, 0),
  };
}

/** One ASCII bar: '#' repeated in proportion to value/max, width 30. */
export function renderBar(value: number, max: number, width: number = BAR_WIDTH): string {
  if (max <= 0 || value <= 0) return '';
  return '#'.repeat(Math.max(1, Math.round((value / max) * width)));
}

function section(title: string, total: number, weeks: number, values: number[], labels: string[]): string[] {
  const max = Math.max(...values, 0);
  const avg = weeks > 0 ? (total / weeks).toFixed(1) : '0.0';
  const lines = [`## ${title} (total ${formatCount(total)}, avg ${avg}/week)`, ``];
  values.forEach((v, i) => {
    lines.push(`${labels[i]}  ${renderBar(v, max).padEnd(BAR_WIDTH)} ${formatCount(v)}`);
  });
  lines.push(``);
  return lines;
}

/** Render a trends report as Markdown with one ASCII bar chart per metric. */
export function trendsToMarkdown(report: TrendsReport): string {
  const labels = report.buckets.map((b) => b.weekStart);
  const lines = [
    `# Activity trends: ${report.repo} (last ${report.weeks} weeks)`,
    ``,
    `Weeks run ${report.windowStart} to ${report.windowEnd} (oldest first).`,
    ``,
  ];
  const { commits, prs, issues } = report.totals;
  if (commits === 0 && prs === 0 && issues === 0) {
    lines.push(`No commits, PRs, or issues in the last ${report.weeks} weeks.`, ``);
  }
  lines.push(
    ...section('Commits per week', commits, report.weeks, report.buckets.map((b) => b.commits), labels),
    ...section('PRs opened per week', prs, report.weeks, report.buckets.map((b) => b.prs), labels),
    ...section('Issues opened per week', issues, report.weeks, report.buckets.map((b) => b.issues), labels),
  );
  if (report.capped) {
    lines.push(
      '> Note: counts are lower bounds. The commit list (latest 300) or the issue/PR list (latest 500) hit its cap on this repo, so activity older than the cap is missing.',
      ``,
    );
  }
  lines.push(`> Generated by maintainer-kit.`);
  return lines.join('\n');
}

/**
 * Gather trends from the GitHub API. Read-only; capped at the latest 300
 * commits and the 500 newest issues/PRs, so a huge repo never triggers
 * an unbounded walk. An empty repo returns all-zero buckets, not an
 * error; API failures propagate to the caller.
 */
export async function fetchTrends(
  gh: GitHub,
  owner: string,
  repo: string,
  weeks: number = DEFAULT_WEEKS,
  now: Date = new Date(),
): Promise<TrendsReport> {
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > MAX_WEEKS) {
    throw new Error(`Invalid weeks: ${weeks}. Expected 1-${MAX_WEEKS}.`);
  }
  const since = new Date(now.getTime() - weeks * MS_PER_WEEK).toISOString();
  const [commits, items] = await Promise.all([
    gh.listCommits(owner, repo, since),
    gh.getAll<GhIssue>(
      `/repos/${owner}/${repo}/issues?state=all&sort=created&direction=desc`,
      MAX_ISSUE_PAGES,
    ),
  ]);
  const buckets = bucketTrends(commits, items, weeks, now);
  return {
    repo: `${owner}/${repo}`,
    weeks,
    windowStart: buckets[0]?.weekStart ?? isoDay(now.getTime() - weeks * MS_PER_WEEK),
    windowEnd: isoDay(now.getTime()),
    capped: commits.length >= MAX_COMMITS || items.length >= MAX_ISSUES,
    totals: totalsOf(buckets),
    buckets,
  };
}
