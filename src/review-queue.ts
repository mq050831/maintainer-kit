// Review queue: rank open PRs by review urgency so a maintainer can see
// what needs attention first. Pure functions, no network. The CLI feeds
// this with GitHub.openPulls results enriched with reviews (via
// GitHub.listReviews) and check status (via GitHub.checkRuns).

import { escapeTableCell } from './format.js';

export interface ReviewQueueInput {
  number: number;
  title: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  reviews: { state: string }[];
  checks?: { state: 'pending' | 'success' | 'failure' | 'unknown'; total: number };
}

export interface RankedPR extends ReviewQueueInput {
  /** Total urgency score (higher = review sooner). See rankReviewQueue. */
  score: number;
  /** Human-readable reasons for the score, most important first. */
  reasons: string[];
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Scoring formula (all components additive, score clamped to >= 0):
//   age      = min(days since created, 30)            — older PRs wait longer
//   wait     = min(days since updated, 14)            — untouched the longest
//   size     = min(floor((additions + deletions) / 50), 10)
//              — larger diffs cost more reviewer effort (capped)
//   reviews  = +15 no reviews yet
//            | +8 only comments, no decision yet
//            | +5 latest decision is CHANGES_REQUESTED
//            | +8 latest decision is DISMISSED (approval revoked, needs
//                 a fresh review)
//            | -20 latest decision is APPROVED (ready to merge, lowest urgency)
//   checks   = +12 failing checks, +2 pending checks, 0 otherwise
// Ordering is score desc, then PR number asc (ties: the older PR first).
// The formula is deliberately simple and transparent: every point can be
// traced to one of the reasons on the ranked PR.

function wholeDays(fromMs: number, toMs: number): number {
  const days = Math.floor((toMs - fromMs) / MS_PER_DAY);
  return Number.isFinite(days) ? Math.max(0, days) : 0;
}

/**
 * Rank open PRs by review urgency. `now` defaults to the current time.
 * PRs with unparseable dates score 0 for the age/wait components rather
 * than throwing. Deterministic: equal scores break by PR number ascending.
 */
export function rankReviewQueue(items: ReviewQueueInput[], now: Date = new Date()): RankedPR[] {
  const nowMs = now.getTime();
  const ranked = items.map((item) => {
    const reasons: string[] = [];
    let score = 0;

    const createdMs = new Date(item.createdAt).getTime();
    const ageDays = Number.isNaN(createdMs) ? 0 : wholeDays(createdMs, nowMs);
    const agePoints = Math.min(ageDays, 30);
    score += agePoints;
    if (agePoints > 0) reasons.push(`${ageDays}d old (+${agePoints})`);

    const updatedMs = new Date(item.updatedAt).getTime();
    const waitDays = Number.isNaN(updatedMs) ? 0 : wholeDays(updatedMs, nowMs);
    const waitPoints = Math.min(waitDays, 14);
    score += waitPoints;
    if (waitPoints > 0) reasons.push(`untouched for ${waitDays}d (+${waitPoints})`);

    // The list endpoint does not return diff stats, so treat a missing
    // additions/deletions/changedFiles as 0 (the CLI fills them in from
    // the per-PR detail endpoint when it can).
    const lines = Math.max(0, item.additions ?? 0) + Math.max(0, item.deletions ?? 0);
    const sizePoints = Math.min(Math.floor(lines / 50), 10);
    score += sizePoints;
    if (sizePoints > 0) {
      reasons.push(
        `${lines} lines changed across ${Math.max(0, item.changedFiles ?? 0)} files (+${sizePoints})`,
      );
    }

    const reviews = item.reviews ?? [];
    // GitHub returns reviews oldest first, so the last decisive review
    // is the current state; COMMENTED reviews never decide. DISMISSED
    // is decisive too: it revokes the approval it follows, so a PR
    // whose latest review is DISMISSED is not "ready to merge" — it
    // needs a fresh review. The old code only recognised APPROVED /
    // CHANGES_REQUESTED, so a dismissed approval kept the -20.
    const decisive = [...reviews].reverse().find(
      (r) => r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED' || r.state === 'DISMISSED',
    );
    if (reviews.length === 0) {
      score += 15;
      reasons.push('no reviews yet (+15)');
    } else if (decisive?.state === 'APPROVED') {
      score -= 20;
      reasons.push('approved: ready to merge (-20)');
    } else if (decisive?.state === 'CHANGES_REQUESTED') {
      score += 5;
      reasons.push('changes requested (+5)');
    } else if (decisive?.state === 'DISMISSED') {
      score += 8;
      reasons.push('approval dismissed: needs a fresh review (+8)');
    } else {
      score += 8;
      reasons.push('commented, no review decision yet (+8)');
    }

    const checks = item.checks;
    if (checks?.state === 'failure') {
      score += 12;
      reasons.push('failing checks (+12)');
    } else if (checks?.state === 'pending') {
      score += 2;
      reasons.push('checks pending (+2)');
    }

    return { ...item, score: Math.max(0, score), reasons };
  });
  ranked.sort((a, b) => b.score - a.score || a.number - b.number);
  return ranked;
}

export function reviewQueueToMarkdown(list: RankedPR[], note?: string): string {
  const lines = [`# Review queue (${list.length})`, ``];
  if (list.length === 0) {
    lines.push('No open pull requests awaiting review.', ``);
  } else {
    // One PR column only: the old table had both a "#" column and a
    // "#N: title" column repeating the same number in every row.
    lines.push('| PR | Author | Score | Why |');
    lines.push('|---|---|---:|---|');
    for (const pr of list) {
      lines.push(
        `| #${pr.number}: ${escapeTableCell(pr.title)} | @${pr.author} | ${pr.score} | ${pr.reasons.join('; ') || '-'} |`,
      );
    }
    lines.push(``);
  }
  // A caller-supplied note (e.g. how many PRs are shown) goes before
  // the footer, not after it.
  if (note) lines.push(note, ``);
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}
