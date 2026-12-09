// Maintainer insights for a repo: bus factor, contributor concentration,
// single-maintainer risk, and first-time vs returning contributors in a
// window. Pure analysis over commit history (GitHub.listCommits shape),
// so it is testable offline; the CLI fetches the commits.
//
// The analysis covers the latest 300 commits (GitHub.listCommits cap),
// so "first-time" means "first commit in that 300-commit history is
// inside the window" — a contributor whose earlier commits fell outside
// the cap can look first-time. The report says so instead of hiding it.
//
// Bus factor: the smallest number of top contributors whose commits
// together make up at least half of all commits — how many people the
// project cannot afford to lose at once.

import { summarizeContributors, type CommitInput, type ContributorSummary } from './contributors.js';
import { formatCount } from './format.js';

export type MaintainerRisk = 'none' | 'moderate' | 'high' | 'critical';

/** Default window for the first-time / returning split: last 90 days. */
export const DEFAULT_INSIGHTS_WINDOW_DAYS = 90;

export interface InsightsReport {
  repo: string;
  /** Human-readable window, e.g. "since 2026-09-09" / "last 90 days". */
  window: string;
  /** ISO date the first-time / returning split is measured from. */
  since: string;
  totalCommits: number;
  totalContributors: number;
  /** Smallest number of top contributors holding >= 50% of commits. */
  busFactor: number;
  /** Share of commits (0-1) held by the bus-factor set. */
  busFactorShare: number;
  topContributor: { login: string; commits: number; share: number } | null;
  /** Share of commits (0-1) held by the top 3 contributors. */
  top3Share: number;
  singleMaintainerRisk: MaintainerRisk;
  /** Plain-language warning when risk is high or critical, else null. */
  riskWarning: string | null;
  /** Contributors whose first commit (in the analysed history) is in
   *  the window — new blood since `since`. */
  firstTime: number;
  /** Contributors whose first commit predates the window. */
  returning: number;
  contributors: ContributorSummary[];
  /** True when the commit list hit the 300-commit cap. */
  capped: boolean;
}

/** Risk from the top contributor's share of commits: >= 80% critical,
 *  >= 50% high, >= 35% moderate. */
export function riskForTopShare(share: number): MaintainerRisk {
  if (share >= 0.8) return 'critical';
  if (share >= 0.5) return 'high';
  if (share >= 0.35) return 'moderate';
  return 'none';
}

/**
 * Analyse commits into an insights report. `since` is the ISO date the
 * first-time / returning split is measured from; when omitted it
 * defaults to 90 days before `now` (injectable for tests).
 */
export function analyzeInsights(
  commits: CommitInput[],
  opts: { repo?: string; since?: string; now?: Date } = {},
): InsightsReport {
  const now = opts.now ?? new Date();
  const since = opts.since ?? new Date(now.getTime() - DEFAULT_INSIGHTS_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const sinceMs = Date.parse(since);
  if (Number.isNaN(sinceMs)) throw new Error(`Invalid since date: ${since}`);
  const window = opts.since ? `since ${opts.since}` : `last ${DEFAULT_INSIGHTS_WINDOW_DAYS} days`;

  const contributors = summarizeContributors(commits);
  const totalCommits = contributors.reduce((n, c) => n + c.commits, 0);
  const totalContributors = contributors.length;

  // Bus factor: accumulate top contributors until >= 50% of commits.
  let busFactor = 0;
  let busFactorShare = 0;
  if (totalCommits > 0) {
    let acc = 0;
    for (const c of contributors) {
      acc += c.commits;
      busFactor += 1;
      if (acc * 2 >= totalCommits) break;
    }
    busFactorShare = acc / totalCommits;
  }

  const top = contributors[0] ?? null;
  const topShare = top && totalCommits > 0 ? top.commits / totalCommits : 0;
  const top3Share = totalCommits > 0
    ? contributors.slice(0, 3).reduce((n, c) => n + c.commits, 0) / totalCommits
    : 0;
  const risk = riskForTopShare(topShare);
  let riskWarning: string | null = null;
  if (top && (risk === 'high' || risk === 'critical')) {
    const pct = Math.round(topShare * 100);
    riskWarning = risk === 'critical'
      ? `Single-maintainer risk (critical): @${top.login} wrote ${pct}% of commits. If they step away, almost all commit activity stops. Prioritise onboarding a second maintainer and documenting tribal knowledge.`
      : `Single-maintainer risk: @${top.login} wrote ${pct}% of commits. More than half the project rests on one person. Consider spreading review and release duties.`;
  }

  // First-time vs returning: a contributor is first-time when their
  // earliest commit in the analysed history falls inside the window.
  let firstTime = 0;
  let returning = 0;
  for (const c of contributors) {
    const firstMs = Date.parse(c.firstSeen);
    if (Number.isNaN(firstMs) || firstMs < sinceMs) returning += 1;
    else firstTime += 1;
  }

  return {
    repo: opts.repo ?? '',
    window,
    since,
    totalCommits,
    totalContributors,
    busFactor,
    busFactorShare,
    topContributor: top ? { login: top.login, commits: top.commits, share: topShare } : null,
    top3Share,
    singleMaintainerRisk: risk,
    riskWarning,
    firstTime,
    returning,
    contributors,
    capped: commits.length >= 300,
  };
}

function pct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

export function insightsToMarkdown(report: InsightsReport): string {
  const lines = [
    `# Maintainer insights: ${report.repo} (${report.window})`,
    ``,
    `- Total commits: ${formatCount(report.totalCommits)}${report.capped ? ' (latest 300 commits analysed)' : ''}`,
    `- Total contributors: ${formatCount(report.totalContributors)}`,
    `- Bus factor: ${report.busFactor}${report.totalCommits > 0 ? ` (top ${report.busFactor} contributor${report.busFactor === 1 ? '' : 's'} wrote ${pct(report.busFactorShare)} of commits)` : ''}`,
    `- Top contributor: ${report.topContributor ? `@${report.topContributor.login}: ${formatCount(report.topContributor.commits)} commits (${pct(report.topContributor.share)})` : '-'}`,
    `- Top 3 share: ${pct(report.top3Share)}`,
    ``,
  ];
  if (report.riskWarning) {
    lines.push(`> ${report.riskWarning}`, ``);
  }
  lines.push(
    `## First-time vs returning contributors (${report.window})`,
    ``,
    `- First-time: ${formatCount(report.firstTime)}`,
    `- Returning: ${formatCount(report.returning)}`,
    ``,
  );
  if (report.contributors.length > 0) {
    lines.push(`### Top contributors`, ``);
    lines.push(`| # | Contributor | Commits | Share | First seen |`);
    lines.push(`|---:|---|---:|---:|---|`);
    report.contributors.slice(0, 10).forEach((c, i) => {
      lines.push(`| ${i + 1} | @${c.login} | ${formatCount(c.commits)} | ${pct(report.totalCommits > 0 ? c.commits / report.totalCommits : 0)} | ${c.firstSeen.slice(0, 10)} |`);
    });
    lines.push(``);
  } else {
    lines.push(`No commits in this window.`, ``);
  }
  if (report.capped) {
    lines.push(`> Note: based on the latest 300 commits. A contributor whose earlier commits fell outside that window can look first-time.`, ``);
  }
  lines.push(`> Generated by maintainer-kit.`);
  return lines.join('\n');
}
