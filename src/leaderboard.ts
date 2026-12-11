// Ranked contributor leaderboard. Pure functions, no network.
//
// Points formula (documented here so the board is explainable):
//   points = commits * 1 + merged PRs * 5 + reviews * 2
// A merged PR is worth five commits because it carries review, CI and
// merge effort; a review is worth two commits.
//
// Tiers (by points):
//   Core     — points >= 50
//   Regular  — points >= 20
//   Rising   — points >= 8
//   Newcomer — points < 8

import type { CommitInput } from './contributors.js';
import type { MergedPrInput } from './achievements.js';
import { formatCount } from './format.js';

export type LeaderboardTier = 'Core' | 'Regular' | 'Rising' | 'Newcomer';

export interface LeaderboardEntry {
  login: string;
  points: number;
  prs: number;
  commits: number;
  reviews: number;
  tier: LeaderboardTier;
}

/** Per-login activity counts. `lastActive` (ISO date) is only used for
 *  `since` filtering; entries without it are never filtered out. */
export interface LeaderboardActivity {
  login: string;
  commits: number;
  prs: number;
  reviews: number;
  lastActive?: string;
}

export const POINTS_PER_COMMIT = 1;
export const POINTS_PER_PR = 5;
export const POINTS_PER_REVIEW = 2;

export const TIER_CORE_MIN = 50;
export const TIER_REGULAR_MIN = 20;
export const TIER_RISING_MIN = 8;

export function pointsFor(commits: number, prs: number, reviews: number): number {
  return commits * POINTS_PER_COMMIT + prs * POINTS_PER_PR + reviews * POINTS_PER_REVIEW;
}

export function tierFor(points: number): LeaderboardTier {
  if (points >= TIER_CORE_MIN) return 'Core';
  if (points >= TIER_REGULAR_MIN) return 'Regular';
  if (points >= TIER_RISING_MIN) return 'Rising';
  return 'Newcomer';
}

function toEntry(login: string, commits: number, prs: number, reviews: number): LeaderboardEntry {
  const points = pointsFor(commits, prs, reviews);
  return { login, points, prs, commits, reviews, tier: tierFor(points) };
}

function sortBoard(board: LeaderboardEntry[]): LeaderboardEntry[] {
  return board.sort((a, b) => b.points - a.points || a.login.localeCompare(b.login));
}

/**
 * Build the leaderboard from per-login counts. If `since` is given (ISO
 * date string), entries whose `lastActive` is before it are dropped;
 * entries with no `lastActive` are kept. Sorted by points desc, then
 * login asc for a deterministic order.
 */
export function buildLeaderboard(activity: LeaderboardActivity[], since?: string): LeaderboardEntry[] {
  let sinceMs: number | null = null;
  if (since) {
    sinceMs = new Date(since).getTime();
    if (Number.isNaN(sinceMs)) throw new Error(`Invalid since date: ${since}`);
  }
  const board: LeaderboardEntry[] = [];
  for (const a of activity) {
    if (sinceMs !== null && a.lastActive) {
      const lastMs = new Date(a.lastActive).getTime();
      if (!Number.isNaN(lastMs) && lastMs < sinceMs) continue;
    }
    board.push(toEntry(a.login, a.commits, a.prs, a.reviews));
  }
  return sortBoard(board);
}

/**
 * Build the leaderboard directly from commit + merged-PR history
 * (same CommitInput / GhPull shapes as achievements.ts). Only merged
 * PRs (merged_at non-null) count. `reviewsByLogin` maps a login to the
 * number of PR reviews they did. If `since` is given, commits and PRs
 * before it are ignored. Reviews carry no dates, so they cannot be
 * windowed: with `since` set, review points are excluded entirely
 * (otherwise all-time review counts would put people on a windowed
 * board they had no activity in). Sorted by points desc, then login asc.
 */
export function buildLeaderboardFromHistory(
  commits: CommitInput[],
  prs: MergedPrInput[],
  reviewsByLogin?: Record<string, number>,
  since?: string,
): LeaderboardEntry[] {
  let sinceMs: number | null = null;
  if (since) {
    sinceMs = new Date(since).getTime();
    if (Number.isNaN(sinceMs)) throw new Error(`Invalid since date: ${since}`);
  }
  const counts = new Map<string, { commits: number; prs: number }>();
  const bump = (login: string, key: 'commits' | 'prs'): void => {
    const c = counts.get(login) ?? { commits: 0, prs: 0 };
    c[key] += 1;
    counts.set(login, c);
  };

  for (const c of commits) {
    const login = c.author?.login ?? c.commit?.author?.name ?? null;
    const date = c.commit?.author?.date ?? null;
    if (!login || !date) continue;
    const ms = new Date(date).getTime();
    if (Number.isNaN(ms)) continue;
    if (sinceMs !== null && ms < sinceMs) continue;
    bump(login, 'commits');
  }
  for (const pr of prs) {
    if (!pr.merged_at) continue;
    const ms = new Date(pr.merged_at).getTime();
    if (Number.isNaN(ms)) continue;
    if (sinceMs !== null && ms < sinceMs) continue;
    const login = pr.user?.login;
    if (!login) continue;
    bump(login, 'prs');
  }
  // Review-only contributors still appear on the board — but only
  // when there is no `since` window: review counts carry no dates, so
  // with a window they would be all-time points on a windowed board.
  // (buildLeaderboard's per-login activity is different: its review
  // counts are windowed by lastActive there.)
  if (reviewsByLogin && sinceMs === null) {
    for (const login of Object.keys(reviewsByLogin)) {
      if (!counts.has(login)) counts.set(login, { commits: 0, prs: 0 });
    }
  }

  const board: LeaderboardEntry[] = [];
  for (const [login, c] of counts) {
    board.push(toEntry(login, c.commits, c.prs, sinceMs === null ? (reviewsByLogin?.[login] ?? 0) : 0));
  }
  return sortBoard(board);
}

/** Render a leaderboard as a Markdown table. */
export function leaderboardToMarkdown(board: LeaderboardEntry[], windowLabel: string): string {
  const lines = ['# Leaderboard: ' + windowLabel, '', `Total contributors: ${formatCount(board.length)}`, ''];
  if (board.length === 0) {
    lines.push('No activity in this window.', '');
  } else {
    lines.push('| # | Contributor | Points | PRs | Commits | Reviews | Tier |');
    lines.push('|---:|---|---:|---:|---:|---:|---|');
    board.forEach((e, i) => {
      lines.push(`| ${i + 1} | @${e.login} | ${formatCount(e.points)} | ${formatCount(e.prs)} | ${formatCount(e.commits)} | ${formatCount(e.reviews)} | ${e.tier} |`);
    });
    lines.push('');
  }
  // Formula and footer are separate lines, like every other command's
  // single trailing "Generated by maintainer-kit." footer.
  lines.push('> Points = commits × 1 + merged PRs × 5 + reviews × 2.');
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}
