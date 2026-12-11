// Contributor achievements from commit + merged-PR history.
// Pure functions, no network. Consumes the same shapes as
// contributors.ts (CommitInput) and github.ts (GhPull).
//
// Thresholds (each achievement has exactly one, documented below):
//   first-pr        — at least 1 merged PR
//   ten-prs         — 10+ merged PRs
//   reviewer        — 5+ PR reviews (needs reviewsByLogin; skipped when
//                     review data is not supplied)
//   bug-hunter      — 3+ merged PRs labeled `bug`
//   docs-hero       — 3+ merged PRs labeled `documentation` or `docs`
//   streak-keeper   — commits on 7+ consecutive calendar days
//   night-owl       — 5+ commits in the 00:00–05:00 hour band
//   weekend-warrior — 5+ commits on Saturday or Sunday
//   comeback-kid    — a gap of 90+ days between two consecutive commits,
//                     followed by a new commit
//
// Time assumptions: GitHub returns commit/PR timestamps in UTC
// (ISO strings ending in `Z`). All hour / weekday / day math below uses
// the UTC fields of those timestamps, i.e. the hour and weekday as
// recorded by GitHub. A contributor's local time may differ; the
// thresholds are about the recorded times, not local time zones.

import type { CommitInput } from './contributors.js';

export interface MergedPrInput {
  user: { login: string };
  title: string;
  /** Label objects ({ name }) or plain label name strings. */
  labels: { name: string }[] | string[];
  /** Only PRs with a non-null merged_at count as merged. */
  merged_at: string | null;
}

export interface Achievement {
  id: string;
  name: string;
  description: string;
  /** Short text glyph (★ ♦ ● …). Never an emoji — keeps Markdown
   *  output portable across terminals and renderers. */
  icon: string;
}

export interface ContributorAchievements {
  login: string;
  achievements: Achievement[];
}

const FIRST_PR: Achievement = {
  id: 'first-pr',
  name: 'First PR',
  description: 'Merged a first pull request.',
  icon: '★',
};

const TEN_PRS: Achievement = {
  id: 'ten-prs',
  name: 'Ten PRs',
  description: 'Merged 10 or more pull requests.',
  icon: '♦',
};

const REVIEWER: Achievement = {
  id: 'reviewer',
  name: 'Reviewer',
  description: 'Reviewed 5 or more pull requests.',
  icon: '●',
};

const BUG_HUNTER: Achievement = {
  id: 'bug-hunter',
  name: 'Bug Hunter',
  description: 'Merged 3 or more pull requests labeled bug.',
  icon: '◆',
};

const DOCS_HERO: Achievement = {
  id: 'docs-hero',
  name: 'Docs Hero',
  description: 'Merged 3 or more pull requests labeled documentation or docs.',
  icon: '✎',
};

const STREAK_KEEPER: Achievement = {
  id: 'streak-keeper',
  name: 'Streak Keeper',
  description: 'Committed on 7 or more consecutive days.',
  icon: '▲',
};

const NIGHT_OWL: Achievement = {
  id: 'night-owl',
  name: 'Night Owl',
  description: 'Made 5 or more commits between 00:00 and 05:00 (UTC hour as recorded).',
  icon: '☾',
};

const WEEKEND_WARRIOR: Achievement = {
  id: 'weekend-warrior',
  name: 'Weekend Warrior',
  description: 'Made 5 or more commits on a Saturday or Sunday.',
  icon: '■',
};

const COMEBACK_KID: Achievement = {
  id: 'comeback-kid',
  name: 'Comeback Kid',
  description: 'Returned with a new commit after a gap of 90 or more days.',
  icon: '↺',
};

/** Canonical display order for a contributor's achievements. */
const ACHIEVEMENT_ORDER = [
  FIRST_PR,
  TEN_PRS,
  REVIEWER,
  BUG_HUNTER,
  DOCS_HERO,
  STREAK_KEEPER,
  NIGHT_OWL,
  WEEKEND_WARRIOR,
  COMEBACK_KID,
];

const DAY_MS = 24 * 60 * 60 * 1000;
const STREAK_DAYS = 7;
const NIGHT_HOURS = { start: 0, end: 5 }; // [00:00, 05:00)
const NIGHT_OWL_MIN = 5;
const WEEKEND_MIN = 5;
const COMEBACK_GAP_DAYS = 90;
const TEN_PRS_MIN = 10;
const REVIEWER_MIN = 5;
const BUG_HUNTER_MIN = 3;
const DOCS_HERO_MIN = 3;

function loginOfCommit(c: CommitInput): string | null {
  return c.author?.login ?? c.commit?.author?.name ?? null;
}

function labelNames(pr: MergedPrInput): string[] {
  return pr.labels.map((l) => (typeof l === 'string' ? l : l.name).toLowerCase());
}

/** Longest run of consecutive calendar days (UTC) in a set of day keys. */
function longestStreak(dayKeys: Set<string>): number {
  const days = [...dayKeys].map((k) => new Date(`${k}T00:00:00Z`).getTime()).sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  let prev: number | null = null;
  for (const d of days) {
    run = prev !== null && d - prev === DAY_MS ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

/**
 * Evaluate achievements per contributor.
 *
 * `commits` and `prs` reuse the CommitInput / GhPull shapes. Only merged
 * PRs (merged_at non-null) count. `reviewsByLogin` maps a login to the
 * number of PR reviews they did; when it is omitted the Reviewer
 * achievement is simply not awarded to anyone. Contributors who earn no
 * achievement are omitted. Output is sorted by login asc, and each
 * contributor's achievements follow the canonical order above, so the
 * result is deterministic for the same input.
 */
export function evaluateAchievements(
  commits: CommitInput[],
  prs: MergedPrInput[],
  reviewsByLogin?: Record<string, number>,
): ContributorAchievements[] {
  interface Stats {
    commitTimes: number[];
    dayKeys: Set<string>;
    nightCommits: number;
    weekendCommits: number;
    mergedPrs: number;
    bugPrs: number;
    docsPrs: number;
  }
  const byLogin = new Map<string, Stats>();
  const statsFor = (login: string): Stats => {
    let s = byLogin.get(login);
    if (!s) {
      s = {
        commitTimes: [],
        dayKeys: new Set(),
        nightCommits: 0,
        weekendCommits: 0,
        mergedPrs: 0,
        bugPrs: 0,
        docsPrs: 0,
      };
      byLogin.set(login, s);
    }
    return s;
  };

  for (const c of commits) {
    const login = loginOfCommit(c);
    const date = c.commit?.author?.date ?? null;
    if (!login || !date) continue;
    const d = new Date(date);
    const ms = d.getTime();
    if (Number.isNaN(ms)) continue;
    const s = statsFor(login);
    s.commitTimes.push(ms);
    // Day keys are UTC dates: date.slice(0, 10) keeps the date as
    // written, so a commit at 23:30+02:00 (21:30 UTC) counted toward the
    // wrong day and a streak could be awarded for days with no UTC
    // commit at all. Night/weekend math already uses UTC fields.
    s.dayKeys.add(d.toISOString().slice(0, 10));
    const hour = d.getUTCHours();
    if (hour >= NIGHT_HOURS.start && hour < NIGHT_HOURS.end) s.nightCommits += 1;
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) s.weekendCommits += 1;
  }

  for (const pr of prs) {
    if (!pr.merged_at) continue;
    if (Number.isNaN(new Date(pr.merged_at).getTime())) continue;
    const login = pr.user?.login;
    if (!login) continue;
    const s = statsFor(login);
    s.mergedPrs += 1;
    const labels = labelNames(pr);
    if (labels.includes('bug')) s.bugPrs += 1;
    if (labels.includes('documentation') || labels.includes('docs')) s.docsPrs += 1;
  }

  const out: ContributorAchievements[] = [];
  for (const login of [...byLogin.keys()].sort((a, b) => a.localeCompare(b))) {
    const s = byLogin.get(login)!;
    const earned = new Set<string>();
    if (s.mergedPrs >= 1) earned.add(FIRST_PR.id);
    if (s.mergedPrs >= TEN_PRS_MIN) earned.add(TEN_PRS.id);
    if (reviewsByLogin && (reviewsByLogin[login] ?? 0) >= REVIEWER_MIN) earned.add(REVIEWER.id);
    if (s.bugPrs >= BUG_HUNTER_MIN) earned.add(BUG_HUNTER.id);
    if (s.docsPrs >= DOCS_HERO_MIN) earned.add(DOCS_HERO.id);
    if (longestStreak(s.dayKeys) >= STREAK_DAYS) earned.add(STREAK_KEEPER.id);
    if (s.nightCommits >= NIGHT_OWL_MIN) earned.add(NIGHT_OWL.id);
    if (s.weekendCommits >= WEEKEND_MIN) earned.add(WEEKEND_WARRIOR.id);
    const sorted = [...s.commitTimes].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] >= COMEBACK_GAP_DAYS * DAY_MS) {
        earned.add(COMEBACK_KID.id);
        break;
      }
    }
    if (earned.size === 0) continue;
    out.push({
      login,
      achievements: ACHIEVEMENT_ORDER.filter((a) => earned.has(a.id)),
    });
  }
  return out;
}

/** Render per-contributor achievements as a Markdown table. */
export function achievementsToMarkdown(list: ContributorAchievements[]): string {
  const lines = ['# Contributor achievements', '', `Total contributors with achievements: ${list.length}`, ''];
  if (list.length === 0) {
    lines.push('No achievements earned yet.', '');
  } else {
    lines.push('| Contributor | Achievements | Count |');
    lines.push('|---|---|---:|');
    for (const entry of list) {
      const names = entry.achievements.map((a) => `${a.icon} ${a.name}`).join(', ');
      lines.push(`| @${entry.login} | ${names} | ${entry.achievements.length} |`);
    }
    lines.push('');
  }
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}
