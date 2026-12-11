// First-response SLA tracking: time from an issue or PR being opened to
// the first reply from someone other than the author, with a per-label
// breakdown and a configurable SLA target (default 24h).
//
// analyzeResponseTime() is pure (no network) so it is easy to test and
// reuse. fetchResponseTime() gathers the data from the GitHub API,
// read-only, capped at `--limit` items (default 30) so a busy repo never
// triggers an unbounded walk: one list call plus one comments call per
// sampled item.
//
// "First response" means the first comment by someone other than the
// item's author. A comment by the author (e.g. adding details) does not
// count as a response, and neither does a bot that comments as the
// author. A bot commenting under its own account does count, which the
// API cannot cheaply distinguish; treat the numbers as a maintainer
// responsiveness signal, not an exact human-response time. Items with no
// non-author comment yet are reported as unanswered with their age, not
// guessed at.

import { GitHub, mapWithConcurrency } from './github.js';
import type { GhIssue } from './github.js';
import { escapeTableCell } from './format.js';

export interface ResponseTimeItem {
  number: number;
  kind: 'issue' | 'pr';
  title: string;
  author: string;
  labels: string[];
  createdAt: string;
  /** Hours from creation to the first non-author comment, or null when unanswered. */
  firstResponseHours: number | null;
  /** Login of the first non-author commenter, or null when unanswered. */
  firstResponder: string | null;
}

export interface LabelResponseStats {
  label: string;
  /** Items carrying this label. */
  count: number;
  /** Items with a first response. */
  answered: number;
  /** Median first-response hours over answered items, or null when none answered. */
  medianHours: number | null;
  /** Share of answered items within the SLA (0-1), or null when none answered. */
  withinSla: number | null;
}

export interface UnansweredItem {
  number: number;
  kind: 'issue' | 'pr';
  title: string;
  /** Hours since the item was created, or null when the created date is unparseable. */
  ageHours: number | null;
}

export interface ResponseTimeReport {
  repo: string;
  /** Window in days the sampled items were created in. */
  windowDays: number;
  /** SLA target in hours. */
  slaHours: number;
  /** Items sampled (created in the window, capped by --limit). */
  sampled: number;
  answered: number;
  unanswered: number;
  /** Median first-response hours over answered items, or null when none answered. */
  medianHours: number | null;
  /** 90th percentile first-response hours, or null when none answered. */
  p90Hours: number | null;
  /** Answered items within the SLA target. */
  withinSla: number;
  /** Share of answered items within the SLA (0-1), or null when none answered. */
  withinSlaPct: number | null;
  byLabel: LabelResponseStats[];
  unansweredItems: UnansweredItem[];
  items: ResponseTimeItem[];
}

export interface AnalyzeResponseTimeOptions {
  repo?: string;
  windowDays?: number;
  slaHours?: number;
  /** Reference time for unanswered ages (injectable for tests). */
  now?: Date;
}

export const DEFAULT_RESPONSE_WINDOW_DAYS = 30;
export const DEFAULT_SLA_HOURS = 24;
export const DEFAULT_RESPONSE_LIMIT = 30;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(med * 10) / 10;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index] * 10) / 10;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Analyse already-gathered items into an SLA report. Pure: no network. */
export function analyzeResponseTime(
  items: ResponseTimeItem[],
  opts: AnalyzeResponseTimeOptions = {},
): ResponseTimeReport {
  const windowDays = opts.windowDays ?? DEFAULT_RESPONSE_WINDOW_DAYS;
  const slaHours = opts.slaHours ?? DEFAULT_SLA_HOURS;
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();

  const answered = items.filter((i) => i.firstResponseHours !== null);
  const hours = answered.map((i) => i.firstResponseHours as number);
  const withinSla = hours.filter((h) => h <= slaHours).length;

  // Per-label breakdown: an item with several labels counts toward each
  // of them. Labels are sorted by item count, then name.
  const labelHours = new Map<string, number[]>();
  const labelCounts = new Map<string, number>();
  for (const item of items) {
    for (const label of item.labels) {
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
      if (item.firstResponseHours !== null) {
        const list = labelHours.get(label) ?? [];
        list.push(item.firstResponseHours);
        labelHours.set(label, list);
      }
    }
  }
  const byLabel: LabelResponseStats[] = [...labelCounts.entries()]
    .map(([label, count]) => {
      const answeredHours = labelHours.get(label) ?? [];
      const within = answeredHours.filter((h) => h <= slaHours).length;
      return {
        label,
        count,
        answered: answeredHours.length,
        medianHours: median(answeredHours),
        withinSla: answeredHours.length > 0 ? within / answeredHours.length : null,
      };
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const unansweredItems: UnansweredItem[] = items
    .filter((i) => i.firstResponseHours === null)
    .map((i) => {
      const ageMs = nowMs - new Date(i.createdAt).getTime();
      return {
        number: i.number,
        kind: i.kind,
        title: i.title,
        // An unparseable created date is unknown, not zero: Math.max(0,
        // NaN) is NaN, which used to render as "NaNh" in Markdown and
        // null in JSON with no explanation.
        ageHours: Number.isNaN(ageMs) ? null : round1(Math.max(0, ageMs / (60 * 60 * 1000))),
      };
    })
    // Unknown ages sort last (as -1) instead of breaking the sort with NaN.
    .sort((a, b) => (b.ageHours ?? -1) - (a.ageHours ?? -1));

  return {
    repo: opts.repo ?? '',
    windowDays,
    slaHours,
    sampled: items.length,
    answered: answered.length,
    unanswered: items.length - answered.length,
    medianHours: median(hours),
    p90Hours: percentile(hours, 90),
    withinSla,
    withinSlaPct: answered.length > 0 ? withinSla / answered.length : null,
    byLabel,
    unansweredItems,
    items,
  };
}

function hoursOrNull(n: number | null): string {
  return n === null ? 'n/a' : `${n}h`;
}

function pct(share: number | null): string {
  return share === null ? 'n/a' : `${Math.round(share * 100)}%`;
}

export function responseTimeToMarkdown(report: ResponseTimeReport): string {
  const lines: string[] = [];
  lines.push(`# First-response time: ${report.repo} (last ${report.windowDays} days, SLA ${report.slaHours}h)`);
  lines.push('');
  lines.push(`- Sampled: ${report.sampled} items (${report.answered} answered, ${report.unanswered} unanswered)`);
  lines.push(`- Median first response: ${hoursOrNull(report.medianHours)}`);
  lines.push(`- 90th percentile: ${hoursOrNull(report.p90Hours)}`);
  lines.push(`- Within SLA (${report.slaHours}h): ${report.withinSla} of ${report.answered} answered (${pct(report.withinSlaPct)})`);
  lines.push('');
  if (report.byLabel.length > 0) {
    lines.push('## By label');
    lines.push('');
    lines.push('| Label | Items | Answered | Median | Within SLA |');
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const l of report.byLabel) {
      lines.push(`| ${escapeTableCell(l.label)} | ${l.count} | ${l.answered} | ${hoursOrNull(l.medianHours)} | ${pct(l.withinSla)} |`);
    }
    lines.push('');
  }
  if (report.unansweredItems.length > 0) {
    lines.push('## Still waiting for a first response');
    lines.push('');
    lines.push('| # | Type | Title | Waiting |');
    lines.push('| ---: | --- | --- | ---: |');
    for (const u of report.unansweredItems) {
      lines.push(`| #${u.number} | ${u.kind} | ${escapeTableCell(u.title)} | ${u.ageHours === null ? 'unknown' : `${u.ageHours}h`} |`);
    }
    lines.push('');
  }
  lines.push('> First response means the first comment by someone other than the author. A bot commenting under its own account counts, so treat the numbers as a responsiveness signal, not an exact human-response time.');
  lines.push('> Only the first 10 comments (and, for PRs, the first 10 reviews) are read per item, so an item whose first response came after 10 author comments is reported unanswered rather than guessed at.');
  lines.push('');
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Live gathering (read-only)
// ---------------------------------------------------------------------------

export interface FetchResponseTimeOptions {
  /** Window in days: only items created in the last N days (default 30). */
  windowDays?: number;
  /** How many of the newest items to sample (default 30). */
  limit?: number;
}

interface GhComment {
  user: { login: string } | null;
  created_at: string;
}

interface GhReview {
  user: { login: string } | null;
  state: string;
  submitted_at: string;
}

/** GET that tolerates 404 as "absent" and rethrows anything else. */
async function tryGet<T>(gh: GitHub, path: string): Promise<T | null> {
  try {
    return await gh.get<T>(path);
  } catch (err) {
    if (err instanceof Error && /GitHub API 404/.test(err.message)) return null;
    throw err;
  }
}

/**
 * Gather first-response data from the GitHub API. Read-only; capped at
 * `limit` items (default 30) with one comments call per item, plus one
 * reviews call per sampled PR, so a busy repo never triggers an
 * unbounded walk. The issues list endpoint covers PRs too (they carry a
 * `pull_request` field), and issue comments on a PR are reachable
 * through the same comments endpoint — but a PR answered only by a
 * review is not: reviews live under `/pulls/{n}/reviews`, so PRs get
 * that call as well. Draft (PENDING) reviews are skipped: they are not
 * visible to the PR author, so they are not a response.
 *
 * Only the first 10 comments (and, for PRs, the first 10 reviews) are
 * read per item: the first non-author comment is almost always among
 * them, and reading the whole thread for every item would burn the
 * rate limit. An item whose first 10 comments are all from the author
 * is reported as unanswered rather than guessed. A comment dated
 * before the item (clock skew) or with an unparseable date is skipped,
 * and a later valid response is still examined.
 */
export async function fetchResponseTime(
  gh: GitHub,
  owner: string,
  repo: string,
  opts: FetchResponseTimeOptions = {},
): Promise<ResponseTimeItem[]> {
  const windowDays = opts.windowDays ?? DEFAULT_RESPONSE_WINDOW_DAYS;
  const limit = opts.limit ?? DEFAULT_RESPONSE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`Invalid limit: ${limit}. Expected a positive integer.`);
  }
  if (!Number.isInteger(windowDays) || windowDays < 1) {
    throw new Error(`Invalid windowDays: ${windowDays}. Expected a positive integer.`);
  }
  const cutoffMs = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const base = `/repos/${owner}/${repo}`;

  // Newest first (the list endpoint sorts by created desc by default),
  // capped at 2 pages (200 items): the window filter and the limit cut
  // the sample down from there.
  const all = await gh.getAll<GhIssue>(`${base}/issues?state=all&sort=created&direction=desc`, 2);
  const sampled = all
    .filter((i) => new Date(i.created_at).getTime() >= cutoffMs)
    .slice(0, limit);

  const items = await mapWithConcurrency(sampled, 5, async (issue): Promise<ResponseTimeItem> => {
    const author = issue.user?.login ?? 'ghost';
    const createdMs = new Date(issue.created_at).getTime();
    // Every non-author reply is a candidate; the earliest one wins.
    // Candidates are collected, not short-circuited: an early comment
    // with an invalid date must not hide a later valid response.
    const candidates: { login: string; hours: number }[] = [];
    const consider = (login: string | null | undefined, at: string | undefined): void => {
      if (!login || login === author || !at) return;
      const hours = (new Date(at).getTime() - createdMs) / (60 * 60 * 1000);
      if (Number.isFinite(hours) && hours >= 0) {
        candidates.push({ login, hours: Math.round(hours * 10) / 10 });
      }
    };
    const comments = await tryGet<GhComment[]>(
      gh,
      `${base}/issues/${issue.number}/comments?per_page=10`,
    );
    for (const c of comments ?? []) consider(c.user?.login, c.created_at);
    if (issue.pull_request) {
      const reviews = await tryGet<GhReview[]>(
        gh,
        `${base}/pulls/${issue.number}/reviews?per_page=10`,
      );
      for (const r of reviews ?? []) {
        if (r.state === 'PENDING') continue;
        consider(r.user?.login, r.submitted_at);
      }
    }
    candidates.sort((a, b) => a.hours - b.hours);
    const first = candidates[0] ?? null;
    return {
      number: issue.number,
      kind: issue.pull_request ? 'pr' : 'issue',
      title: issue.title,
      author,
      labels: (issue.labels ?? []).map((l) => l.name),
      createdAt: issue.created_at,
      firstResponseHours: first?.hours ?? null,
      firstResponder: first?.login ?? null,
    };
  });
  return items;
}
