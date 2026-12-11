// Discussions triage: list open GitHub Discussions, flag unanswered and
// stale ones, so a maintainer can see which community questions still
// need a reply.
//
// GitHub Discussions have no REST endpoint — they are GraphQL-only — so
// this uses the hand-rolled GitHub.graphql call over built-in fetch:
// one POST, no new dependency, and the zero-dependency rule stays
// intact. GraphQL always requires a token: the call fails fast without
// one (see github.ts). The pure classification (summarizeDiscussions)
// is testable offline; only fetchDiscussions touches the network.

import { GitHub } from './github.js';
import { escapeTableCell, formatCount, plural } from './format.js';

/** Default number of discussions to scan (newest first). */
export const DEFAULT_DISCUSSIONS_LIMIT = 50;
/** Default days of inactivity after which an unanswered discussion counts as stale. */
export const DEFAULT_DISCUSSIONS_DAYS = 30;

export interface DiscussionInput {
  number: number;
  title: string;
  category: string;
  /** True when the category accepts an answer (Q&A style). */
  answerable: boolean;
  createdAt: string;
  updatedAt: string;
  author: string;
  /** Number of comments (replies), not counting a chosen answer. */
  comments: number;
  /** When an answer was chosen, or null when none was. */
  answerChosenAt: string | null;
}

export interface DiscussionReport {
  repo: string;
  /** Total discussions in the repo (from the query's totalCount). */
  total: number;
  /** Discussions scanned (the --limit cap). */
  scanned: number;
  /** Answerable discussions among those scanned. */
  answerable: number;
  /** Discussions with a chosen answer among those scanned. */
  answered: number;
  /** Answerable discussions with no chosen answer, newest first. */
  unanswered: DiscussionInput[];
  /** Unanswered discussions untouched for `days` days. */
  stale: DiscussionInput[];
  /** Days of inactivity that counts as stale. */
  days: number;
  /** False when Discussions are disabled for the repo. */
  discussionsEnabled: boolean;
}

const DISCUSSIONS_QUERY = `query($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    hasDiscussionsEnabled
    discussions(first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      nodes {
        number
        title
        category { name isAnswerable }
        createdAt
        updatedAt
        author { login }
        comments { totalCount }
        answerChosenAt
      }
    }
  }
}`;

interface RawDiscussionNode {
  number: number;
  title: string;
  category: { name: string; isAnswerable: boolean } | null;
  createdAt: string;
  updatedAt: string;
  author: { login: string } | null;
  comments: { totalCount: number } | null;
  answerChosenAt: string | null;
}

interface DiscussionsQueryResult {
  repository: {
    hasDiscussionsEnabled: boolean;
    discussions: { totalCount: number; nodes: RawDiscussionNode[] | null } | null;
  } | null;
}

/**
 * Fetch the newest discussions for a repo (newest first, capped by
 * `limit`). Returns `discussionsEnabled: false` with an empty list when
 * Discussions are disabled; throws when the repo is not found or not
 * accessible, or when no token is available (GraphQL needs one).
 */
export async function fetchDiscussions(
  gh: GitHub,
  owner: string,
  repo: string,
  limit: number = DEFAULT_DISCUSSIONS_LIMIT,
): Promise<{ discussionsEnabled: boolean; total: number; discussions: DiscussionInput[] }> {
  const data = await gh.graphql<DiscussionsQueryResult>(DISCUSSIONS_QUERY, {
    owner,
    name: repo,
    first: limit,
  });
  const repository = data.repository;
  if (!repository) {
    throw new Error(
      `GitHub repository not found or not accessible: ${owner}/${repo}. Check the owner/repo slug (a private repo needs a token with access).`,
    );
  }
  if (!repository.hasDiscussionsEnabled || !repository.discussions) {
    return { discussionsEnabled: false, total: 0, discussions: [] };
  }
  const discussions = (repository.discussions.nodes ?? []).map((n) => ({
    number: n.number,
    title: n.title,
    category: n.category?.name ?? 'Uncategorized',
    answerable: n.category?.isAnswerable ?? false,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    author: n.author?.login ?? 'ghost',
    comments: n.comments?.totalCount ?? 0,
    answerChosenAt: n.answerChosenAt,
  }));
  return { discussionsEnabled: true, total: repository.discussions.totalCount, discussions };
}

/**
 * Classify discussions. Pure: no network, deterministic given the same
 * input and reference date. `unanswered` means an answerable discussion
 * with no chosen answer (comments do not count as answers); `stale`
 * means unanswered and untouched for `days` days. An unparseable
 * updatedAt is never counted stale — an unknown date is not evidence
 * of neglect.
 */
export function summarizeDiscussions(
  discussions: DiscussionInput[],
  days: number,
  now: Date = new Date(),
  repo = '',
  total?: number,
  discussionsEnabled = true,
): DiscussionReport {
  const cutoff = now.getTime() - days * 24 * 60 * 60 * 1000;
  const unanswered = discussions.filter((d) => d.answerable && d.answerChosenAt === null);
  const stale = unanswered.filter((d) => {
    const ms = new Date(d.updatedAt).getTime();
    return !Number.isNaN(ms) && ms < cutoff;
  });
  return {
    repo,
    total: total ?? discussions.length,
    scanned: discussions.length,
    answerable: discussions.filter((d) => d.answerable).length,
    answered: discussions.filter((d) => d.answerChosenAt !== null).length,
    unanswered,
    stale,
    days,
    discussionsEnabled,
  };
}

/** Render a discussion report as Markdown. */
export function discussionsToMarkdown(report: DiscussionReport): string {
  if (!report.discussionsEnabled) {
    return [
      `# Discussions: ${report.repo}`,
      ``,
      `Discussions are not enabled for this repository.`,
      ``,
      `> Generated by maintainer-kit.`,
    ].join('\n');
  }
  const lines = [
    `# Discussions: ${report.repo}`,
    ``,
    `- Total discussions: ${formatCount(report.total)}${report.scanned < report.total ? ` (showing the ${formatCount(report.scanned)} most recently updated)` : ''}`,
    `- Answerable: ${formatCount(report.answerable)}`,
    `- Answered: ${formatCount(report.answered)}`,
    `- Unanswered: ${formatCount(report.unanswered.length)}`,
    `- Stale unanswered (no update in ${report.days} ${plural(report.days, 'day')}): ${formatCount(report.stale.length)}`,
    ``,
  ];
  if (report.unanswered.length === 0) {
    lines.push(`No unanswered discussions.`, ``);
  } else {
    lines.push(`| # | Discussion | Category | Comments | Updated | Status |`);
    lines.push(`| --- | --- | --- | ---: | --- | --- |`);
    for (const d of report.unanswered) {
      const isStale = report.stale.includes(d);
      lines.push(`| ${d.number} | ${escapeTableCell(d.title)} | ${escapeTableCell(d.category)} | ${formatCount(d.comments)} | ${d.updatedAt.slice(0, 10)} | ${isStale ? 'stale' : 'waiting'} |`);
    }
    lines.push(``);
  }
  lines.push(`> Generated by maintainer-kit.`);
  return lines.join('\n');
}
