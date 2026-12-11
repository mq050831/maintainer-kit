// Side-by-side health comparison of two repos. Pure table rendering
// plus a live gather that reuses the existing health, stale, and
// contributors logic (fetchHealthInputs, findStale, summarizeContributors)
// instead of duplicating it. Read-only.
//
// A full dependency audit needs a local checkout, so compare does not
// pretend to audit a remote repo: the audit section carries the hygiene
// signals the health check already gathers (license, README, CI) and
// points at `maintainer-kit audit` for the real dependency audit.

import { GitHub } from './github.js';
import { fetchHealthInputs, scoreHealth, type HealthReport } from './health.js';
import { findStale, type StaleReport } from './stale.js';
import { summarizeContributors, type ContributorSummary } from './contributors.js';
import { formatCount, plural } from './format.js';

export interface CompareSide {
  repo: string;
  health: HealthReport;
  openIssues: number;
  openPRs: number;
  stale: StaleReport;
  /** Top 3 contributors by commit count. */
  topContributors: ContributorSummary[];
  /** Hygiene signals from the health check (not a dependency audit). */
  audit: {
    note: string;
    licenseSpdx: string | null;
    hasReadme: boolean;
    ciWorkflows: string[];
  };
}

export interface CompareReport {
  repos: [CompareSide, CompareSide];
  /** Slug of the repo with the higher health score, or null on a tie. */
  higherHealth: string | null;
}

export interface FetchCompareOptions {
  /** Age in days after which an open issue counts as stale (default 30). */
  daysIssue?: number;
  /** Age in days after which an open PR counts as stale (default 14). */
  daysPR?: number;
  /** Labels that exempt an item from staleness (same policy as the
   *  stale command's config; default: none). */
  exemptLabels?: string[];
}

/**
 * Gather one side of a comparison. Read-only; same fetches as the
 * health, stale, and contributors commands, run concurrently.
 */
export async function fetchCompareSide(
  gh: GitHub,
  owner: string,
  repo: string,
  opts: FetchCompareOptions = {},
): Promise<CompareSide> {
  const daysIssue = opts.daysIssue ?? 30;
  const daysPR = opts.daysPR ?? 14;
  const exemptLabels = opts.exemptLabels ?? [];
  const [inputs, issues, pulls, commits] = await Promise.all([
    fetchHealthInputs(gh, owner, repo),
    gh.openIssues(owner, repo),
    gh.openPulls(owner, repo),
    gh.listCommits(owner, repo),
  ]);
  const health = scoreHealth(inputs);
  // Open counts: the exact search totals when that bucket's search
  // worked, else the lengths of the same 1000-capped lists the stale
  // counts come from. The exactness is per bucket: a failed closed
  // search must not discard an exact open total. Using the health
  // inputs' approximate fallback (a 200-item list) would let the stale
  // count exceed the open count in the same table.
  const openIssues = inputs.openIssuesApproximate ? issues.length : inputs.openIssues;
  const openPRs = inputs.openPRsApproximate ? pulls.length : inputs.openPRs;
  return {
    repo: `${owner}/${repo}`,
    health,
    openIssues,
    openPRs,
    stale: {
      issues: findStale(issues, daysIssue, new Date(), exemptLabels),
      prs: findStale(pulls, daysPR, new Date(), exemptLabels),
      daysIssue,
      daysPR,
    },
    topContributors: summarizeContributors(commits).slice(0, 3),
    audit: {
      note: 'Dependency audit needs a local checkout. Run `maintainer-kit audit` in each repo\'s checkout for the full npm audit.',
      licenseSpdx: inputs.licenseSpdx,
      hasReadme: inputs.hasReadme,
      ciWorkflows: inputs.ciWorkflows,
    },
  };
}

/** Gather both sides concurrently and decide which has the higher health score. */
export async function compareRepos(
  gh: GitHub,
  a: { owner: string; repo: string },
  b: { owner: string; repo: string },
  opts: FetchCompareOptions = {},
): Promise<CompareReport> {
  const [left, right] = await Promise.all([
    fetchCompareSide(gh, a.owner, a.repo, opts),
    fetchCompareSide(gh, b.owner, b.repo, opts),
  ]);
  const higherHealth =
    left.health.score === right.health.score
      ? null
      : left.health.score > right.health.score
        ? left.repo
        : right.repo;
  return { repos: [left, right], higherHealth };
}

function topContributorCell(side: CompareSide): string {
  const top = side.topContributors[0];
  return top ? `@${top.login} (${top.commits} commits)` : '-';
}

function shareCell(side: CompareSide): string {
  return side.health.topContributorShare === null
    ? 'unknown'
    : `${Math.round(side.health.topContributorShare * 100)}%`;
}

function responseCell(side: CompareSide): string {
  const hours = side.health.inputs.medianFirstResponseHours;
  return hours === null ? 'unknown' : `${hours}h`;
}

/** Render a comparison as a Markdown table, plus the audit note. */
export function compareToMarkdown(report: CompareReport): string {
  const [a, b] = report.repos;
  const row = (metric: string, left: string, right: string): string =>
    `| ${metric} | ${left} | ${right} |`;
  const lines = [
    `# Repo comparison: ${a.repo} vs ${b.repo}`,
    ``,
    `| Metric | ${a.repo} | ${b.repo} |`,
    `| --- | ---: | ---: |`,
    row('Health score', `${a.health.score}/100`, `${b.health.score}/100`),
    row('Documentation', `${a.health.areas.documentation.score}/25`, `${b.health.areas.documentation.score}/25`),
    row('Automation', `${a.health.areas.automation.score}/25`, `${b.health.areas.automation.score}/25`),
    row('Responsiveness', `${a.health.areas.responsiveness.score}/25`, `${b.health.areas.responsiveness.score}/25`),
    row('Community', `${a.health.areas.community.score}/25`, `${b.health.areas.community.score}/25`),
    row('Open issues', `${formatCount(a.openIssues)}`, `${formatCount(b.openIssues)}`),
    row('Open PRs', `${formatCount(a.openPRs)}`, `${formatCount(b.openPRs)}`),
    row(`Stale issues (${a.stale.daysIssue}d)`, `${formatCount(a.stale.issues.length)}`, `${formatCount(b.stale.issues.length)}`),
    row(`Stale PRs (${a.stale.daysPR}d)`, `${formatCount(a.stale.prs.length)}`, `${formatCount(b.stale.prs.length)}`),
    row('Top contributor', topContributorCell(a), topContributorCell(b)),
    row('Top contributor share', shareCell(a), shareCell(b)),
    row('Median first response', responseCell(a), responseCell(b)),
    row('License', a.audit.licenseSpdx ?? 'none', b.audit.licenseSpdx ?? 'none'),
    row('CI workflows', `${formatCount(a.audit.ciWorkflows.length)}`, `${formatCount(b.audit.ciWorkflows.length)}`),
    ``,
  ];
  if (report.higherHealth) {
    const winner = report.higherHealth === a.repo ? a : b;
    const loser = report.higherHealth === a.repo ? b : a;
    lines.push(
      `Higher health score: **${winner.repo}** (${winner.health.score} vs ${loser.health.score}).`,
      ``,
    );
  } else {
    lines.push(`Both repos score ${a.health.score}/100, a tie.`, ``);
  }
  if (a.health.inputs.countsApproximate || b.health.inputs.countsApproximate) {
    lines.push(
      '> Note: issue/PR counts are approximate for at least one repo. The GitHub search API was unavailable for it, so any count that fell back to the capped list fetch is a lower bound and closed counts from a failed search are unknown.',
      ``,
    );
  }
  lines.push(
    `## Audit summary`,
    ``,
    `${a.audit.note}`,
    ``,
    `- ${a.repo}: license ${a.audit.licenseSpdx ?? 'none'}, README ${a.audit.hasReadme ? 'present' : 'missing'}, ${formatCount(a.audit.ciWorkflows.length)} CI ${plural(a.audit.ciWorkflows.length, 'workflow')}.`,
    `- ${b.repo}: license ${b.audit.licenseSpdx ?? 'none'}, README ${b.audit.hasReadme ? 'present' : 'missing'}, ${formatCount(b.audit.ciWorkflows.length)} CI ${plural(b.audit.ciWorkflows.length, 'workflow')}.`,
    ``,
    `> Generated by maintainer-kit.`,
  );
  return lines.join('\n');
}
