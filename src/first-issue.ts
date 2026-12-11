// Rank open issues by how approachable they are for a first-time
// contributor. Pure function: no network, deterministic given the same
// input and reference date.
//
// Scoring starts at 50 and adjusts:
//   + labels good-first-issue / help-wanted / beginner-friendly (capped)
//   + short, well-described body (not empty, not huge)
//   + few or no comments (a quiet issue is easier to pick up)
//   - security labels, very long bodies, many comments, old stale issues

import { escapeTableCell, plural } from './format.js';

export interface FirstIssueInput {
  number: number;
  title: string;
  body: string | null;
  /** Label objects ({ name }) or plain label name strings. */
  labels: { name: string }[] | string[];
  comments: number;
  created_at: string;
}

export interface RankedFirstIssue {
  number: number;
  title: string;
  /** Approachability score, 0–100 (higher = more approachable). */
  score: number;
  /** One line per scoring adjustment, so the ranking is explainable. */
  reasons: string[];
}

const GOOD_FIRST_LABELS: Record<string, { bonus: number; text: string }> = {
  'good first issue': { bonus: 25, text: "label 'good first issue' (+25)" },
  'help wanted': { bonus: 15, text: "label 'help wanted' (+15)" },
  'beginner-friendly': { bonus: 15, text: "label 'beginner-friendly' (+15)" },
  beginner: { bonus: 10, text: "label 'beginner' (+10)" },
  'good-first-issue': { bonus: 25, text: "label 'good-first-issue' (+25)" },
};

const LABEL_BONUS_CAP = 30;
const STALE_DAYS = 180;
const WARN_DAYS = 90;

function labelNames(issue: FirstIssueInput): string[] {
  return issue.labels.map((l) => (typeof l === 'string' ? l : l.name).toLowerCase());
}

function scoreOne(issue: FirstIssueInput, now: Date): RankedFirstIssue {
  let score = 50;
  const reasons: string[] = [];
  const labels = labelNames(issue);

  // Labels.
  let labelBonus = 0;
  for (const [name, info] of Object.entries(GOOD_FIRST_LABELS)) {
    if (labels.includes(name)) {
      labelBonus += info.bonus;
      reasons.push(info.text);
    }
  }
  if (labelBonus > LABEL_BONUS_CAP) {
    reasons.push(`label bonus capped at +${LABEL_BONUS_CAP}`);
    labelBonus = LABEL_BONUS_CAP;
  }
  score += labelBonus;
  if (labels.includes('security')) {
    score -= 30;
    reasons.push("label 'security': not a first issue (-30)");
  }

  // Body length: well-described but not huge is ideal.
  const bodyLen = (issue.body ?? '').trim().length;
  if (bodyLen === 0) {
    score -= 10;
    reasons.push('empty body: no description to work from (-10)');
  } else if (bodyLen <= 2000) {
    score += 10;
    reasons.push(`short, well-described body (${bodyLen} chars) (+10)`);
  } else if (bodyLen <= 5000) {
    reasons.push(`medium body (${bodyLen} chars) (+0)`);
  } else {
    score -= 15;
    reasons.push(`very long body (${bodyLen} chars) (-15)`);
  }

  // Comment count: a quiet issue is easier to pick up.
  if (issue.comments === 0) {
    score += 5;
    reasons.push('no comments yet (+5)');
  } else if (issue.comments <= 3) {
    reasons.push(`${issue.comments} ${plural(issue.comments, 'comment')} (+0)`);
  } else if (issue.comments <= 9) {
    score -= 10;
    reasons.push(`${issue.comments} comments: already a busy thread (-10)`);
  } else {
    score -= 20;
    reasons.push(`${issue.comments} comments: long-running discussion (-20)`);
  }

  // Age: old untouched issues are usually stale or abandoned. An
  // unparseable created_at has no age at all: score it as unknown and
  // say so, instead of silently treating it as fresh (NaN fails every
  // comparison, so the old code applied no penalty and recorded no
  // age reason).
  const createdMs = new Date(issue.created_at).getTime();
  const ageDays = Number.isNaN(createdMs)
    ? NaN
    : (now.getTime() - createdMs) / (24 * 60 * 60 * 1000);
  if (Number.isNaN(ageDays)) {
    reasons.push('created date unknown: age not scored (+0)');
  } else if (ageDays > STALE_DAYS) {
    score -= 15;
    reasons.push(`created ${Math.floor(ageDays)} days ago: stale (-15)`);
  } else if (ageDays > WARN_DAYS) {
    score -= 5;
    reasons.push(`created ${Math.floor(ageDays)} days ago (-5)`);
  }

  return {
    number: issue.number,
    title: issue.title,
    score: Math.max(0, Math.min(100, score)),
    reasons: reasons.length > 0 ? reasons : ['No strong signals either way.'],
  };
}

/**
 * Rank issues most-approachable first. `now` is the reference date for
 * staleness (defaults to the current time; pass a fixed date in tests).
 */
export function rankFirstIssues(issues: FirstIssueInput[], now: Date = new Date()): RankedFirstIssue[] {
  return issues
    .map((issue) => scoreOne(issue, now))
    .sort((a, b) => b.score - a.score || a.number - b.number);
}

/** Render a ranked list as Markdown. */
export function firstIssuesToMarkdown(list: RankedFirstIssue[]): string {
  // The empty state carries the same footer as the non-empty table,
  // so every first-issue run ends the same way.
  if (list.length === 0) return 'No first-issue candidates found.\n\n> Generated by maintainer-kit.';
  const lines: string[] = [];
  lines.push('# Good first issues');
  lines.push('');
  lines.push('| # | Issue | Score | Why |');
  lines.push('| --- | --- | ---: | --- |');
  for (const item of list) {
    lines.push(
      `| ${item.number} | ${escapeTableCell(item.title)} | ${item.score} | ${item.reasons.join('; ')} |`,
    );
  }
  lines.push('');
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}
