// Repo health scorecard: a 0–100 score from documentation, automation,
// responsiveness, and community signals, plus a Markdown report.
//
// scoreHealth() is pure (no network) so it is easy to test and reuse.
// fetchHealthInputs() gathers what the GitHub API allows, read-only, and
// is capped so a huge repo never triggers an unbounded walk (at most ~200
// issues and ~200 PRs are listed, plus a small comment sample).

import { GitHub, isRateLimitError, mapWithConcurrency } from './github.js';
import type { GhCommit, GhIssue } from './github.js';
import { formatCount } from './format.js';

export interface HealthInputs {
  hasReadme: boolean;
  hasLicense: boolean;
  /** SPDX identifier from the license endpoint, or null when unknown. */
  licenseSpdx: string | null;
  hasContributing: boolean;
  hasCodeOfConduct: boolean;
  /** Workflow file names under .github/workflows (e.g. ["ci.yml"]). */
  ciWorkflows: string[];
  hasIssueTemplates: boolean;
  hasPrTemplate: boolean;
  openIssues: number;
  closedIssues: number;
  openPRs: number;
  closedPRs: number;
  staleIssues: number;
  stalePRs: number;
  /** Commit counts per contributor, any order (top contributor first is fine). */
  contributorCommitCounts: number[];
  /** Median hours from issue creation to first comment, or null when unknown. */
  medianFirstResponseHours: number | null;
  /**
   * True when the open/closed totals could not come from the search API
   * (GitHub returns 422 for some public repos, e.g. facebook/react) and
   * fell back to the capped list lengths: open counts are then lower
   * bounds and closed counts are unknown (0). The scorer treats the
   * closure rate as unknown rather than 0% in that case.
   */
  countsApproximate?: boolean;
  /**
   * True when the open-issues total fell back to the capped list
   * length (the open-issues search failed) while other buckets may
   * still be exact. Compare uses the exact open total where it
   * succeeded instead of discarding it for the whole report.
   */
  openIssuesApproximate?: boolean;
  /**
   * True when the open-PRs total fell back to the capped list length
   * (the open-PRs search failed) while other buckets may still be exact.
   */
  openPRsApproximate?: boolean;
  /**
   * True when the open issues or PRs list hit the 200-item fetch cap,
   * so stale counts cover only the newest 200 items: a "0 stale"
   * result says nothing about older open items, and any stale share
   * is a lower bound. The scorer halves the "0 stale" credit in that
   * case instead of awarding full points for an unscanned backlog.
   */
  staleSampleCapped?: boolean;
}

export interface AreaScore {
  /** Points earned in this area. */
  score: number;
  /** Points available in this area (always 25). */
  max: number;
  notes: string[];
}

export interface HealthReport {
  /** Overall score, 0–100 (integer). */
  score: number;
  areas: {
    documentation: AreaScore;
    automation: AreaScore;
    responsiveness: AreaScore;
    community: AreaScore;
  };
  /** Top contributor's share of all counted commits, 0–1, or null when unknown. */
  topContributorShare: number | null;
  /** True when the top contributor wrote more than half the counted commits. */
  busFactorRisk: boolean;
  /** Echo of the raw inputs, so the report is self-contained and JSON-serializable. */
  inputs: HealthInputs;
}

const AREA_MAX = 25;

function area(score: number, notes: string[]): AreaScore {
  return { score: Math.max(0, Math.min(AREA_MAX, Math.round(score))), max: AREA_MAX, notes };
}

function scoreDocumentation(input: HealthInputs): AreaScore {
  const notes: string[] = [];
  let score = 0;
  if (input.hasReadme) {
    score += 10;
    notes.push('README present (+10).');
  } else {
    notes.push('No README found (+0).');
  }
  if (input.hasLicense) {
    score += 8;
    notes.push(
      input.licenseSpdx
        ? `License present (${input.licenseSpdx}) (+8).`
        : 'License present, SPDX identifier unknown (+8).',
    );
  } else {
    notes.push('No license found (+0).');
  }
  if (input.hasContributing) {
    score += 4;
    notes.push('CONTRIBUTING guide present (+4).');
  } else {
    notes.push('No CONTRIBUTING guide (+0).');
  }
  if (input.hasCodeOfConduct) {
    score += 3;
    notes.push('Code of conduct present (+3).');
  } else {
    notes.push('No code of conduct (+0).');
  }
  return area(score, notes);
}

function scoreAutomation(input: HealthInputs): AreaScore {
  const notes: string[] = [];
  let score = 0;
  const workflows = input.ciWorkflows.length;
  if (workflows >= 2) {
    score += 12;
    notes.push(`${workflows} CI workflows found (+12).`);
  } else if (workflows === 1) {
    score += 8;
    notes.push(`1 CI workflow found (${input.ciWorkflows[0]}) (+8).`);
  } else {
    notes.push('No CI workflows found (+0).');
  }
  if (input.hasIssueTemplates) {
    score += 7;
    notes.push('Issue templates present (+7).');
  } else {
    notes.push('No issue templates (+0).');
  }
  if (input.hasPrTemplate) {
    score += 6;
    notes.push('Pull request template present (+6).');
  } else {
    notes.push('No pull request template (+0).');
  }
  return area(score, notes);
}

function responseTimeScore(hours: number | null): { score: number; note: string } {
  if (hours === null) {
    return {
      score: 5,
      note: 'Median first-response time unknown: no sampled issue had a comment (+5 of 15).',
    };
  }
  if (hours <= 4) return { score: 15, note: `Median first response ${hours}h (<= 4h) (+15).` };
  if (hours <= 24) return { score: 12, note: `Median first response ${hours}h (<= 24h) (+12).` };
  if (hours <= 72) return { score: 8, note: `Median first response ${hours}h (<= 72h) (+8).` };
  if (hours <= 168) return { score: 4, note: `Median first response ${hours}h (<= 7 days) (+4).` };
  return { score: 1, note: `Median first response ${hours}h (> 7 days) (+1).` };
}

function scoreResponsiveness(input: HealthInputs): AreaScore {
  const notes: string[] = [];
  const response = responseTimeScore(input.medianFirstResponseHours);
  notes.push(response.note);
  let score = response.score;

  const openTotal = input.openIssues + input.openPRs;
  const staleTotal = input.staleIssues + input.stalePRs;
  if (openTotal === 0) {
    score += 10;
    notes.push('Nothing open, so nothing is stale (+10).');
  } else {
    const ratio = staleTotal / openTotal;
    if (staleTotal === 0) {
      if (input.staleSampleCapped) {
        // Only the newest 200 open items were scanned: "0 stale" is
        // a partial result, not proof the whole backlog is fresh.
        score += 5;
        notes.push('No stale items in the newest 200 open items (+5). The full open backlog was not scanned.');
      } else {
        score += 10;
        notes.push('No stale open issues or PRs (+10).');
      }
    } else if (ratio <= 0.1) {
      score += 8;
      notes.push(`${staleTotal} of ${openTotal} open items stale (${Math.round(ratio * 100)}%) (+8).`);
    } else if (ratio <= 0.25) {
      score += 5;
      notes.push(`${staleTotal} of ${openTotal} open items stale (${Math.round(ratio * 100)}%) (+5).`);
    } else if (ratio <= 0.5) {
      score += 2;
      notes.push(`${staleTotal} of ${openTotal} open items stale (${Math.round(ratio * 100)}%) (+2).`);
    } else {
      notes.push(`${staleTotal} of ${openTotal} open items stale (${Math.round(ratio * 100)}%) (+0).`);
    }
    if (input.staleSampleCapped && staleTotal > 0) {
      notes.push('Stale counts cover only the newest 200 open items, so the stale share is a lower bound.');
    }
  }
  return area(score, notes);
}

function scoreCommunity(input: HealthInputs): AreaScore {
  const notes: string[] = [];
  let score = 0;

  const totalIssues = input.openIssues + input.closedIssues;
  const totalPRs = input.openPRs + input.closedPRs;
  const total = totalIssues + totalPRs;
  const closed = input.closedIssues + input.closedPRs;
  if (input.countsApproximate) {
    // Search totals were unavailable: open counts are lower bounds and
    // closed counts are unknown. Score neutrally instead of pretending
    // nothing was ever closed.
    score += 6;
    notes.push('Closure rate unknown (search API unavailable for this repo). Neutral (+6).');
  } else if (total === 0) {
    notes.push('No issues or PRs on record. Closure rate unknown (+0).');
  } else {
    const ratio = closed / total;
    if (ratio >= 0.8) {
      score += 12;
      notes.push(`${Math.round(ratio * 100)}% of issues/PRs closed (+12).`);
    } else if (ratio >= 0.6) {
      score += 9;
      notes.push(`${Math.round(ratio * 100)}% of issues/PRs closed (+9).`);
    } else if (ratio >= 0.4) {
      score += 6;
      notes.push(`${Math.round(ratio * 100)}% of issues/PRs closed (+6).`);
    } else if (ratio >= 0.2) {
      score += 3;
      notes.push(`${Math.round(ratio * 100)}% of issues/PRs closed (+3).`);
    } else {
      notes.push(`${Math.round(ratio * 100)}% of issues/PRs closed (+0).`);
    }
  }

  const commits = input.contributorCommitCounts;
  const totalCommits = commits.reduce((sum, n) => sum + n, 0);
  if (totalCommits === 0 || commits.length === 0) {
    notes.push('No commits counted. Bus factor unknown (+0).');
  } else {
    const top = Math.max(...commits);
    const share = top / totalCommits;
    if (share <= 0.25) {
      score += 13;
      notes.push(`Top contributor wrote ${Math.round(share * 100)}% of commits. Healthy spread (+13).`);
    } else if (share <= 0.5) {
      score += 9;
      notes.push(`Top contributor wrote ${Math.round(share * 100)}% of commits (+9).`);
    } else if (share <= 0.75) {
      score += 3;
      notes.push(
        `Top contributor wrote ${Math.round(share * 100)}% of commits. Bus factor risk (+3).`,
      );
    } else {
      score += 1;
      notes.push(
        `Top contributor wrote ${Math.round(share * 100)}% of commits. Bus factor risk (+1).`,
      );
    }
  }
  return area(score, notes);
}

/** Score a repo from already-gathered inputs. Pure: no network. */
export function scoreHealth(input: HealthInputs): HealthReport {
  const documentation = scoreDocumentation(input);
  const automation = scoreAutomation(input);
  const responsiveness = scoreResponsiveness(input);
  const community = scoreCommunity(input);
  const total = documentation.score + automation.score + responsiveness.score + community.score;

  const commits = input.contributorCommitCounts;
  const totalCommits = commits.reduce((sum, n) => sum + n, 0);
  const topContributorShare =
    totalCommits > 0 && commits.length > 0
      ? Math.max(...commits) / totalCommits
      : null;

  return {
    score: Math.max(0, Math.min(100, total)),
    areas: { documentation, automation, responsiveness, community },
    topContributorShare,
    busFactorRisk: topContributorShare !== null && topContributorShare > 0.5,
    inputs: input,
  };
}

/** Render a health report as Markdown. `slug` is "owner/repo" when known. */
export function healthToMarkdown(report: HealthReport, slug?: string): string {
  const lines: string[] = [];
  lines.push(`# Repo health${slug ? `: ${slug}` : ''}`);
  lines.push('');
  lines.push(`**Overall score: ${report.score}/100**`);
  lines.push('');
  lines.push('| Area | Score | Notes |');
  lines.push('| --- | ---: | --- |');
  for (const [name, a] of Object.entries(report.areas) as [string, AreaScore][]) {
    lines.push(`| ${name} | ${a.score}/${a.max} | ${a.notes.join(' ')} |`);
  }
  lines.push('');
  if (report.busFactorRisk && report.topContributorShare !== null) {
    lines.push(
      `> **Bus factor risk:** the top contributor wrote ${Math.round(report.topContributorShare * 100)}% of counted commits.`,
    );
    lines.push('');
  }
  const i = report.inputs;
  if (i.countsApproximate) {
    lines.push(
      '> Note: issue/PR counts are lower bounds. The GitHub search API was unavailable for this repo, so open counts come from the capped list fetch and closed counts are unknown.',
    );
    lines.push('');
  }
  lines.push('## Raw signals');
  lines.push('');
  lines.push(
    `- Issues: ${formatCount(i.openIssues)} open / ${formatCount(i.closedIssues)} closed (${formatCount(i.staleIssues)} stale)`,
  );
  lines.push(
    `- PRs: ${formatCount(i.openPRs)} open / ${formatCount(i.closedPRs)} closed (${formatCount(i.stalePRs)} stale)`,
  );
  lines.push(
    `- Median first response: ${i.medianFirstResponseHours === null ? 'unknown' : `${i.medianFirstResponseHours}h`}`,
  );
  lines.push(
    `- CI workflows: ${i.ciWorkflows.length > 0 ? i.ciWorkflows.join(', ') : 'none'}`,
  );
  lines.push(
    `- Contributors counted: ${formatCount(i.contributorCommitCounts.length)} (${formatCount(i.contributorCommitCounts.reduce((s, n) => s + n, 0))} commits)`,
  );
  lines.push('');
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Live gathering (read-only)
// ---------------------------------------------------------------------------

export interface FetchHealthOptions {
  /** Age in days after which an open issue/PR counts as stale (default 90). */
  staleDays?: number;
  /** How many of the newest open issues to sample for first response (default 10). */
  responseSampleSize?: number;
}

interface ContentsEntry {
  name: string;
  type: string;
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

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(med * 10) / 10;
}

/**
 * Gather health inputs from the GitHub API. Read-only; capped at ~200 open
 * issues and ~200 open PRs plus a small first-response sample, so a huge
 * repo never triggers an unbounded walk. Exact open/closed totals come
 * from the search API; when search refuses a repo (422), counts fall back
 * to the capped list lengths and the report is flagged approximate.
 *
 * Median first response is an approximation: for each of the newest open
 * issues (up to `responseSampleSize`), it takes the first comment's
 * `created_at` (comments list oldest first) and measures hours from the
 * issue's `created_at`. Issues with no comments are skipped, so a repo
 * where nobody ever replies reports null rather than a made-up number.
 * The first comment can also come from the issue author or a bot, which
 * the API does not cheaply distinguish — treat the number as a rough
 * responsiveness signal, not an exact maintainer-response time.
 */
export async function fetchHealthInputs(
  gh: GitHub,
  owner: string,
  repo: string,
  opts: FetchHealthOptions = {},
): Promise<HealthInputs> {
  const staleDays = opts.staleDays ?? 90;
  const responseSampleSize = opts.responseSampleSize ?? 10;
  const staleCutoff = Date.now() - staleDays * 24 * 60 * 60 * 1000;
  const base = `/repos/${owner}/${repo}`;

  const [readme, license, rootContents, ghContents, workflowContents] = await Promise.all([
    tryGet<{ name?: string }>(gh, `${base}/readme`),
    tryGet<{ license?: { spdx_id?: string | null } }>(gh, `${base}/license`),
    tryGet<ContentsEntry[]>(gh, `${base}/contents/`),
    tryGet<ContentsEntry[]>(gh, `${base}/contents/.github`),
    tryGet<ContentsEntry[]>(gh, `${base}/contents/.github/workflows`),
  ]);

  const rootNames = new Set((rootContents ?? []).map((e) => e.name.toLowerCase()));
  const ghNames = new Set((ghContents ?? []).map((e) => e.name.toLowerCase()));
  const hasFile = (names: Set<string>, candidates: string[]): boolean =>
    candidates.some((c) => names.has(c));
  const contributingCandidates = ['contributing.md', 'contributing', 'contributing.txt'];
  const conductCandidates = ['code_of_conduct.md', 'code-of-conduct.md', 'code_of_conduct'];
  const issueTemplateCandidates = ['issue_template.md', 'issue_template'];
  const prTemplateCandidates = ['pull_request_template.md', 'pull_request_template'];

  const ciWorkflows = (workflowContents ?? [])
    .filter((e) => e.type === 'file' && /\.(ya?ml)$/i.test(e.name))
    .map((e) => e.name);

  // Open issues/PRs for stale counts and the first-response sample.
  // Capped at 2 pages (200 items) each — never an unbounded walk.
  // When either list hits the cap, the stale counts cover only the
  // newest 200 items: flag it so the scorer does not award full
  // "0 stale" credit for an unscanned backlog.
  const STALE_SAMPLE_PAGES = 2;
  const STALE_SAMPLE_CAP = STALE_SAMPLE_PAGES * 100;
  const [openIssueList, openPullList] = await Promise.all([
    gh.getAll<GhIssue>(`${base}/issues?state=open`, STALE_SAMPLE_PAGES),
    gh.getAll<{ number: number; updated_at: string }>(`${base}/pulls?state=open`, STALE_SAMPLE_PAGES),
  ]);
  const staleSampleCapped = openIssueList.length >= STALE_SAMPLE_CAP
    || openPullList.length >= STALE_SAMPLE_CAP;
  const issuesOnly = openIssueList.filter((i) => !i.pull_request);
  const isStale = (updatedAt: string): boolean =>
    new Date(updatedAt).getTime() < staleCutoff;
  const staleIssues = issuesOnly.filter((i) => isStale(i.updated_at)).length;
  const stalePRs = openPullList.filter((p) => isStale(p.updated_at)).length;

  // Exact open/closed totals come from search (total_count only, one
  // request per bucket). The search API refuses some public repos with a
  // 422 ("cannot be searched") — e.g. facebook/react — so each bucket
  // falls back individually: open counts become the capped list lengths
  // (lower bounds) and closed counts become unknown (0). A failed search
  // must not kill the whole scorecard, except a rate limit, which is
  // transient and actionable and surfaces as an error instead.
  let countsApproximate = false;
  const searchCount = async (
    type: 'issue' | 'pr',
    state: 'open' | 'closed',
    fallback: number,
  ): Promise<{ total: number; approximate: boolean }> => {
    // Qualifiers are space-separated; encode the whole query so spaces
    // become %20 (a literal '+' would be read as part of a qualifier).
    const q = `repo:${owner}/${repo} type:${type} state:${state}`;
    try {
      const res = await gh.get<{ total_count: number }>(
        `/search/issues?q=${encodeURIComponent(q)}`,
      );
      return { total: res.total_count, approximate: false };
    } catch (err) {
      // A rate limit is transient and actionable (the error names the
      // reset time and the token fix), so it must surface instead of
      // silently degrading the counts. Any other failure (the search
      // API 422s for some public repos, e.g. facebook/react) falls
      // back to the capped list lengths as before.
      if (isRateLimitError(err)) throw err;
      countsApproximate = true;
      return { total: fallback, approximate: true };
    }
  };
  // Each bucket falls back individually: a failed closed-issues search
  // must not discard an exact open-issues total (compare needs it).
  const [openIssuesR, closedIssuesR, openPRsR, closedPRsR] = await Promise.all([
    searchCount('issue', 'open', issuesOnly.length),
    searchCount('issue', 'closed', 0),
    searchCount('pr', 'open', openPullList.length),
    searchCount('pr', 'closed', 0),
  ]);
  const openIssues = openIssuesR.total;
  const closedIssues = closedIssuesR.total;
  const openPRs = openPRsR.total;
  const closedPRs = closedPRsR.total;

  // Median first response: newest open issues first (the list endpoint
  // sorts by created desc by default), sample the first N. Compare as
  // instants, not strings: ISO timestamps with different precision
  // ("...00Z" vs "...00.500Z") do not order correctly as strings, and
  // the wrong issue would enter the sample. The comment fetches are
  // independent, so they run with 5 in flight (the same concurrency
  // cap the review queue uses) instead of one at a time: on a huge
  // repo the sequential loop was most of the command's time. Only the
  // median of the collected hours is used, so completion order does
  // not matter.
  const sample = [...issuesOnly]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, responseSampleSize);
  const responseHours: number[] = [];
  await mapWithConcurrency(sample, 5, async (issue) => {
    const comments = await tryGet<{ created_at: string }[]>(
      gh,
      `${base}/issues/${issue.number}/comments?per_page=1`,
    );
    const first = comments?.[0];
    if (!first) return; // no comments: unmeasurable, skip rather than guess
    const hours =
      (new Date(first.created_at).getTime() - new Date(issue.created_at).getTime())
      / (60 * 60 * 1000);
    if (Number.isFinite(hours) && hours >= 0) responseHours.push(hours);
  });
  const medianFirstResponseHours = median(responseHours);

  // Contributor commit counts from the newest commits (listCommits caps
  // at 300). Grouped by login, falling back to the commit author name
  // for commits without a linked GitHub account.
  const commits = await gh.listCommits(owner, repo);
  const counts = new Map<string, number>();
  for (const c of commits) {
    const key = c.author?.login ?? c.commit.author?.name ?? 'unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const contributorCommitCounts = [...counts.values()].sort((a, b) => b - a);

  return {
    hasReadme: readme !== null,
    hasLicense: license !== null,
    licenseSpdx: license?.license?.spdx_id ?? null,
    hasContributing:
      hasFile(rootNames, contributingCandidates) || hasFile(ghNames, contributingCandidates),
    hasCodeOfConduct:
      hasFile(rootNames, conductCandidates) || hasFile(ghNames, conductCandidates),
    ciWorkflows,
    hasIssueTemplates:
      hasFile(rootNames, issueTemplateCandidates)
      || hasFile(ghNames, issueTemplateCandidates)
      || ghNames.has('issue_template'),
    hasPrTemplate:
      hasFile(rootNames, prTemplateCandidates) || hasFile(ghNames, prTemplateCandidates),
    openIssues,
    closedIssues,
    openPRs,
    closedPRs,
    staleIssues,
    stalePRs,
    contributorCommitCounts,
    medianFirstResponseHours,
    countsApproximate: countsApproximate || undefined,
    openIssuesApproximate: openIssuesR.approximate || undefined,
    openPRsApproximate: openPRsR.approximate || undefined,
    staleSampleCapped: staleSampleCapped || undefined,
  };
}
