// Static HTML dashboard for a repo: health score, contributors, stale
// items, recent merged PRs, activity, weekly trends, and the dependency
// audit in one file.
//
// renderDashboard() is pure apart from reading PNG assets and
// package.json — it makes no network calls. The CLI fetches the inputs
// and passes them in. The output is a single self-contained HTML
// document: inline CSS and inline JS only, no external requests, no
// fonts, no CDN. Every user-derived string (repo names, titles,
// logins) is HTML-escaped, and JSON embedded in the inline <script>
// is escaped so a hostile login or title can never break out of it.
//
// Visual design: Apple Liquid Glass (iOS 26) over the maintainer-kit
// brand palette (see docs/design.md) — dark navy #0f172a, teal
// #14b8a6, amber #f59e0b, light teal #5eead4 — as CSS variables, with
// a light theme by default and a dark theme via the theme-toggle
// button (initial choice follows localStorage, then
// prefers-color-scheme). Cards are translucent frosted glass
// (backdrop-filter blur + saturate) floating over a rich, colourful
// mesh-gradient backdrop, so the translucency is visible in both
// themes; specular inset highlights and gradient borders catch the
// light, corners are large, and hover/press states are fluid (subtle
// lift/scale + glow). Tab switches fade/slide in, and every surface
// cross-fades its colours when the theme changes. Section headings
// carry PNG icons (docs/assets/icons/*.png) embedded as base64 data
// URIs at generation time; when an icon file is missing a plain CSS
// letter tile is used instead. There is NO SVG anywhere in the
// output: the health gauge is a CSS conic-gradient, the charts are
// <canvas>, and the background is CSS gradients only. There is no
// emoji anywhere either. Contrast comes first: glass surfaces keep
// enough opacity (and the gauge centre stays near-opaque) that body
// text stays legible over the mesh in both themes.
//
// The dashboard is interactive: theme toggle, view tabs
// (Overview / Contributors / Stale / PRs / Activity), stale-list
// filters, contributor sorting, per-card collapse/expand, JSON export,
// print, and copy-a-Markdown-summary. All controls are wired with
// inline JS and carry stable ids so tests (and headless checks) can
// drive them. The footer shows the maintainer-kit version read from
// package.json (never hardcoded) and the generation timestamp.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContributorAchievements } from './achievements.js';
import type { AuditSummary, OutdatedSummary } from './audit.js';
import type { ContributorSummary } from './contributors.js';
import type { GhCommit, GhIssue, GhPull } from './github.js';
import type { HealthReport } from './health.js';
import { pointsFor } from './leaderboard.js';
import type { StaleReport } from './stale.js';

export interface DashboardRepo {
  name: string;
  fullName: string;
  description: string | null;
  defaultBranch: string;
  openIssues: number;
}

export interface ReviewerSummary {
  login: string;
  reviews: number;
}

/** One week of activity: commits made, PRs merged, issues opened. */
export interface TrendWeek {
  /** ISO date (YYYY-MM-DD) of the Monday starting the week. */
  week: string;
  commits: number;
  prs: number;
  issues: number;
}

/**
 * Weekly activity trend. The dashboard renders the Trends section
 * only when this is present with at least one week — callers that
 * have no trend data simply omit it and the page is unchanged.
 */
export interface TrendData {
  weeks: TrendWeek[];
}

export interface LabelCount {
  name: string;
  /** 6-digit hex colour without '#', as returned by the GitHub API. */
  color: string;
  count: number;
}

export interface DashboardData {
  repo: DashboardRepo;
  /** ISO timestamp the dashboard was generated at (defaults to now). */
  generatedAt?: string;
  /** Shown in the footer; defaults to the version in package.json. */
  version?: string;
  health: HealthReport;
  stale: StaleReport;
  /** Sorted by commit count desc (summarizeContributors order). */
  contributors: ContributorSummary[];
  recentMergedPRs: GhPull[];
  /** Local dependency audit — only present when the caller audited a local
   *  checkout (e.g. `dashboard --audit`); a remote repo has no audit. */
  audit?: AuditSummary;
  outdated?: OutdatedSummary;
  /** Warnings from the local audit (e.g. the npm registry was
   *  unreachable, so the audit counts are incomplete). Rendered in the
   *  audit card and suppresses its "Clean" line. */
  auditWarnings?: string[];
  /** Merged-PR counts per login, tallied from the full merged-PR list
   *  (not just the 10 shown). Used for contributor sorting and scoring. */
  prCounts?: Record<string, number>;
  /** Top reviewers by review count on the recent merged PRs. */
  reviewers?: ReviewerSummary[];
  /** Label distribution across open issues and PRs (top labels). */
  labels?: LabelCount[];
  /** Achievements earned in the window (evaluateAchievements output). */
  achievements?: ContributorAchievements[];
  /** Weekly activity trend — omitted when the caller has no trend
   *  data; the Trends section is then hidden, not empty. */
  trends?: TrendData;
}

export interface DashboardOptions {
  /** Directory holding logo.png and icons/. Defaults to the repo's
   *  docs/assets (resolved relative to this module). Tests pass a
   *  fixture directory here. */
  assetsDir?: string;
}

/** Escape text for insertion into HTML content or attribute values. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Serialize a value for embedding inside an inline <script> block.
 * JSON.stringify alone is not enough: a string containing "</script>"
 * would close the block. Escaping <, > and & as \uXXXX keeps the JSON
 * valid while making breakout impossible.
 */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Read the maintainer-kit version from package.json next to this module
 * (src/ in dev, dist/ after build — both sit one level below the root).
 * Cached after the first read; 'unknown' if the file cannot be read.
 */
let cachedVersion: string | null = null;
export function packageVersion(): string {
  if (cachedVersion === null) {
    try {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
      cachedVersion = pkg.version ?? 'unknown';
    } catch {
      cachedVersion = 'unknown';
    }
  }
  return cachedVersion;
}

type Tone = 'good' | 'warn' | 'bad';

function scoreTone(score: number): Tone {
  if (score >= 80) return 'good';
  if (score >= 50) return 'warn';
  return 'bad';
}

function areaTone(score: number, max: number): Tone {
  const ratio = max > 0 ? score / max : 0;
  if (ratio >= 0.8) return 'good';
  if (ratio >= 0.5) return 'warn';
  return 'bad';
}

function vulnTone(summary: AuditSummary): Tone {
  if (summary.critical > 0) return 'bad';
  if (summary.high > 0 || summary.total > 0) return 'warn';
  return 'good';
}

const AREA_LABELS: [keyof HealthReport['areas'], string][] = [
  ['documentation', 'Documentation'],
  ['automation', 'Automation'],
  ['responsiveness', 'Responsiveness'],
  ['community', 'Community'],
];

// ---------------------------------------------------------------------------
// PNG icons. Every icon is a PNG file under docs/assets/icons/ (with
// docs/assets/logo.png for the header logo), embedded as a base64 data
// URI at generation time. A parallel workstream owns those files; when
// one is missing the generator falls back to a plain CSS letter tile —
// it NEVER emits SVG and NEVER references an external file.
//
// Lookup order per icon: docs/assets/icons-embed/<name>.png (small
// optimized copies for embedding, created when the source PNGs are
// large), then docs/assets/icons/<name>.png. The contributors icon
// falls back to achievements.png when contributors.png is absent.
// ---------------------------------------------------------------------------

export const DASHBOARD_ICON_NAMES = [
  'health',
  'contributors',
  'stale',
  'prs',
  'activity',
  'labels',
  'reviewers',
  'dashboard',
  'achievements',
  'trends',
] as const;

type IconName = (typeof DASHBOARD_ICON_NAMES)[number];

/** Fallback tile colour + letter per icon, used when the PNG is missing. */
const ICON_FALLBACK: Record<IconName, { bg: string; letter: string }> = {
  health: { bg: '#14b8a6', letter: 'H' },
  contributors: { bg: '#f59e0b', letter: 'C' },
  stale: { bg: '#64748b', letter: 'S' },
  prs: { bg: '#0ea5e9', letter: 'P' },
  activity: { bg: '#8b5cf6', letter: 'A' },
  labels: { bg: '#ec4899', letter: 'L' },
  reviewers: { bg: '#16a34a', letter: 'R' },
  dashboard: { bg: '#0f172a', letter: 'D' },
  achievements: { bg: '#f59e0b', letter: 'A' },
  trends: { bg: '#8b5cf6', letter: 'T' },
};

/** Candidate file names (relative to the assets dir) for one icon. */
function iconCandidates(name: IconName): string[] {
  const names = name === 'contributors' ? ['contributors', 'achievements'] : [name];
  const out: string[] = [];
  for (const n of names) {
    out.push(`icons-embed/${n}.png`, `icons/${n}.png`);
  }
  return out;
}

function defaultAssetsDir(): string {
  return fileURLToPath(new URL('../docs/assets/', import.meta.url));
}

/** Read a PNG asset as a base64 data URI, or null when it is missing. */
function pngDataUri(assetsDir: string, rel: string): string | null {
  const path = join(assetsDir, rel);
  if (!existsSync(path)) return null;
  try {
    return `data:image/png;base64,${readFileSync(path).toString('base64')}`;
  } catch {
    return null;
  }
}

function iconDataUri(assetsDir: string, name: IconName): string | null {
  for (const rel of iconCandidates(name)) {
    const uri = pngDataUri(assetsDir, rel);
    if (uri) return uri;
  }
  return null;
}

/**
 * An <img> for a PNG icon, or a CSS letter tile when the file is
 * missing. `cls` is the CSS class for the element (section-icon img or
 * the header logo).
 */
function iconHtml(assetsDir: string, name: IconName, label: string, cls: string): string {
  const uri = iconDataUri(assetsDir, name);
  if (uri) {
    return `<img class="${cls}" src="${uri}" alt="${escapeHtml(label)}" width="24" height="24">`;
  }
  const fb = ICON_FALLBACK[name];
  return `<span class="icon-tile ${cls}" style="--tile-bg:${fb.bg}" role="img" aria-label="${escapeHtml(label)}">${fb.letter}</span>`;
}

function logoHtml(assetsDir: string): string {
  // Prefer the small optimized copy for embedding; fall back to the
  // full-size brand logo (both are PNG, never SVG).
  const uri = pngDataUri(assetsDir, 'icons-embed/logo.png') ?? pngDataUri(assetsDir, 'logo.png');
  if (uri) {
    return `<img class="logo-img" src="${uri}" alt="maintainer-kit logo" width="48" height="48">`;
  }
  return `<span class="icon-tile logo-img" style="--tile-bg:#0f172a" role="img" aria-label="maintainer-kit logo">M</span>`;
}

function sectionHeading(assetsDir: string, iconName: IconName, title: string): string {
  return `<h2><span class="section-icon">${iconHtml(assetsDir, iconName, title, 'section-icon-img')}</span>${escapeHtml(title)}</h2>`;
}

/**
 * A friendly empty state: the section's PNG icon above the message,
 * on a dashed glass panel. The message text keeps the wording of the
 * plain `.empty` paragraphs it replaces, so existing copy still reads.
 */
function emptyState(assetsDir: string, iconName: IconName, label: string, text: string): string {
  return `<div class="empty-state">${iconHtml(assetsDir, iconName, label, 'empty-state-icon')}<p class="empty">${escapeHtml(text)}</p></div>`;
}

// ---------------------------------------------------------------------------
// Section builders. Each card has a collapse/expand button with a
// stable id (collapse-<key>) and a .card-body wrapper the button hides.
// ---------------------------------------------------------------------------

function collapseButton(key: string, label: string): string {
  return `<button type="button" class="collapse-btn" id="collapse-${key}" aria-expanded="true" aria-label="Collapse ${escapeHtml(label)} section" title="Collapse section">\u2212</button>`;
}

function cardHead(assetsDir: string, key: string, iconName: IconName, title: string): string {
  return `<div class="card-head">${sectionHeading(assetsDir, iconName, title)}${collapseButton(key, title)}</div>`;
}

function healthSection(assetsDir: string, health: HealthReport): string {
  const tone = scoreTone(health.score);
  const areaRows = AREA_LABELS.map(([key, label]) => {
    const a = health.areas[key];
    const pct = a.max > 0 ? Math.round((a.score / a.max) * 100) : 0;
    return `<div class="area-row">
      <span class="area-label">${escapeHtml(label)}</span>
      <div class="bar"><div class="bar-fill ${areaTone(a.score, a.max)}" style="width:${pct}%"></div></div>
      <span class="area-score">${a.score}/${a.max}</span>
      <span class="area-notes">${escapeHtml(a.notes.join(' '))}</span>
    </div>`;
  }).join('\n');
  const busFactor = health.busFactorRisk && health.topContributorShare !== null
    ? `<p class="callout bad"><span class="callout-dot" aria-hidden="true"></span><span>Bus factor risk: the top contributor wrote ${Math.round(health.topContributorShare * 100)}% of counted commits.</span></p>`
    : '';
  return `<section class="card" id="card-health">
    ${cardHead(assetsDir, 'health', 'health', 'Health score')}
    <div class="card-body">
    <div class="health-wrap">
      <div class="gauge tone-${tone}" style="--gpct:${health.score}" role="img" aria-label="Health score ${health.score} out of 100">
        <div class="gauge-inner"><span class="gauge-num">${health.score}</span><span class="gauge-sub">/ 100</span></div>
      </div>
      <div class="health-areas">${areaRows}</div>
    </div>
    ${busFactor}
    </div>
  </section>`;
}

export interface ContributorRow extends ContributorSummary {
  prs: number;
  reviews: number;
  score: number;
}

/** Merge commit counts with PR/review counts into sortable rows. */
export function contributorRows(
  contributors: ContributorSummary[],
  prCounts: Record<string, number> = {},
  reviews: ReviewerSummary[] = [],
): ContributorRow[] {
  const reviewMap = new Map(reviews.map((r) => [r.login, r.reviews]));
  return contributors.map((c) => {
    const prs = prCounts[c.login] ?? 0;
    const rev = reviewMap.get(c.login) ?? 0;
    return { ...c, prs, reviews: rev, score: pointsFor(c.commits, prs, rev) };
  });
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The Monday (UTC) starting the week containing `d`. */
function mondayOf(d: Date): Date {
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
}

/**
 * Bucket commits (by commit date), merged PRs (by merged_at), and open
 * issues (by created_at, i.e. issues *opened* that week) into the last
 * `weeks` calendar weeks ending with the week containing `now`.
 * Items with an unparseable or out-of-range date are skipped. Pure —
 * the CLI builds this from data it already fetched, with no extra API
 * calls and no dependency on any other command.
 */
export function buildTrendData(
  commits: GhCommit[],
  mergedPRs: GhPull[],
  issues: GhIssue[],
  now: Date = new Date(),
  weeks: number = 8,
): TrendData {
  const start = mondayOf(now);
  start.setUTCDate(start.getUTCDate() - (weeks - 1) * 7);
  const buckets: TrendWeek[] = [];
  for (let i = 0; i < weeks; i += 1) {
    const monday = new Date(start.getTime() + i * 7 * MS_PER_DAY);
    buckets.push({ week: monday.toISOString().slice(0, 10), commits: 0, prs: 0, issues: 0 });
  }
  const indexOf = (dateStr: string | null | undefined): number => {
    if (!dateStr) return -1;
    const ms = Date.parse(dateStr);
    if (Number.isNaN(ms)) return -1;
    const monday = mondayOf(new Date(ms));
    const idx = Math.floor((monday.getTime() - start.getTime()) / (7 * MS_PER_DAY));
    return idx >= 0 && idx < weeks ? idx : -1;
  };
  for (const c of commits) {
    const i = indexOf(c.commit?.author?.date ?? null);
    if (i >= 0) buckets[i].commits += 1;
  }
  for (const pr of mergedPRs) {
    const i = indexOf(pr.merged_at);
    if (i >= 0) buckets[i].prs += 1;
  }
  for (const issue of issues) {
    const i = indexOf(issue.created_at);
    if (i >= 0) buckets[i].issues += 1;
  }
  return { weeks: buckets };
}

/**
 * Weekly trends chart (canvas, grouped bars). Rendered only when
 * trend data is present — without it the section is omitted entirely,
 * so dashboards built from data without trends are unchanged.
 */
function trendsSection(assetsDir: string, trends: TrendData | undefined): string {
  const weeks = trends?.weeks ?? [];
  if (weeks.length === 0) return '';
  return `<section class="card" id="card-trends">
    ${cardHead(assetsDir, 'trends', 'trends', 'Trends')}
    <div class="card-body">
    <p class="muted">Weekly commits, merged PRs, and issues opened over the last ${weeks.length} weeks.</p>
    <div class="trends-legend" aria-hidden="true"><span><span class="legend-dot dot-teal"></span>Commits</span><span><span class="legend-dot dot-amber"></span>Merged PRs</span><span><span class="legend-dot dot-violet"></span>Issues opened</span></div>
    <canvas id="trends-chart" width="640" height="260" aria-label="Grouped bar chart of weekly commits, merged PRs, and issues opened"></canvas>
    </div>
  </section>`;
}

function contributorsSection(assetsDir: string, contributors: ContributorSummary[], rows: ContributorRow[]): string {
  const top = rows.slice(0, 10);
  const body = top.length === 0
    ? emptyState(assetsDir, 'contributors', 'Top contributors', 'No commits in this window.')
    : `<canvas id="contributors-chart" width="640" height="240" aria-label="Bar chart of commits per contributor"></canvas>
    <table>
      <colgroup><col style="width:5%"><col style="width:20%"><col style="width:10%"><col style="width:8%"><col style="width:9%"><col style="width:9%"><col style="width:19.5%"><col style="width:19.5%"></colgroup>
      <thead><tr><th>#</th><th>Contributor</th><th>Commits</th><th>PRs</th><th>Reviews</th><th>Score</th><th>First seen</th><th>Last seen</th></tr></thead>
      <tbody id="contributors-body"></tbody>
    </table>`;
  return `<section class="card" id="card-contributors">
    ${cardHead(assetsDir, 'contributors', 'contributors', `Top contributors (${contributors.length})`)}
    <div class="card-body">
    <div class="btn-row" role="group" aria-label="Sort contributors">
      <span class="btn-label">Sort by:</span>
      <button type="button" class="btn btn-small sort-btn active" id="sort-commits" data-sort="commits">Commits</button>
      <button type="button" class="btn btn-small sort-btn" id="sort-prs" data-sort="prs">PRs</button>
      <button type="button" class="btn btn-small sort-btn" id="sort-score" data-sort="score">Score</button>
    </div>
    ${body}
    </div>
  </section>`;
}

function staleSection(assetsDir: string, stale: StaleReport): string {
  // Very active repos can have hundreds of stale items; render the
  // stalest 25 per group and note the rest instead of emitting a
  // multi-hundred-row table (and a matching payload).
  const MAX_STALE_ROWS = 25;
  const table = (kind: 'issue' | 'pr', title: string, items: { number: number; title: string; daysStale: number }[], days: number): string => {
    if (items.length === 0) {
      return `<div class="stale-group" data-stale-kind="${kind}"><h3>${escapeHtml(title)}</h3>${emptyState(assetsDir, 'stale', title, `No items stale for ${days}+ days. Nice work!`)}</div>`;
    }
    const shown = items.slice(0, MAX_STALE_ROWS);
    const rows = shown
      .map(
        (i) =>
          `<tr><td>#${i.number}</td><td>${escapeHtml(i.title)}</td><td>${i.daysStale}d</td></tr>`,
      )
      .join('\n');
    const more = items.length > MAX_STALE_ROWS
      ? `<p class="muted">And ${items.length - MAX_STALE_ROWS} more stale ${kind === 'issue' ? 'issues' : 'pull requests'}.</p>`
      : '';
    return `<div class="stale-group" data-stale-kind="${kind}"><h3>${escapeHtml(title)} (${items.length})</h3>
    <table>
      <colgroup><col style="width:12%"><col style="width:70%"><col style="width:18%"></colgroup>
      <thead><tr><th>#</th><th>Title</th><th>Stale for</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>${more}</div>`;
  };
  return `<section class="card" id="card-stale">
    ${cardHead(assetsDir, 'stale', 'stale', 'Stale items')}
    <div class="card-body" id="stale-body">
    <div class="btn-row" role="group" aria-label="Filter stale items">
      <span class="btn-label">Show:</span>
      <button type="button" class="btn btn-small filter-btn active" id="filter-all" data-filter="all">All</button>
      <button type="button" class="btn btn-small filter-btn" id="filter-issues" data-filter="issue">Issues</button>
      <button type="button" class="btn btn-small filter-btn" id="filter-prs" data-filter="pr">PRs</button>
    </div>
    ${table('issue', 'Stale issues', stale.issues, stale.daysIssue)}
    ${table('pr', 'Stale pull requests', stale.prs, stale.daysPR)}
    </div>
  </section>`;
}

function prsSection(assetsDir: string, prs: GhPull[]): string {
  if (prs.length === 0) {
    return `<section class="card" id="card-prs">${cardHead(assetsDir, 'prs', 'prs', 'Recent merged PRs')}<div class="card-body">${emptyState(assetsDir, 'prs', 'Recent merged PRs', 'No merged PRs in this window.')}</div></section>`;
  }
  const rows = prs
    .map(
      (pr) =>
        // The list-PRs endpoint does not return diff stats, so mergedPulls
      // PRs may carry no additions/deletions — show a dash, never
      // "+undefined/−undefined".
        // pr.user is null for deleted/ghost accounts; never crash on it
        // (same fallback as release-notes).
      `<tr><td>#${pr.number}</td><td>${escapeHtml(pr.title)}</td><td>${escapeHtml(pr.user?.login ?? 'ghost')}</td><td>${escapeHtml((pr.merged_at ?? '').slice(0, 10))}</td><td>${typeof pr.additions !== 'number' || typeof pr.deletions !== 'number' ? '—' : `+${pr.additions}/−${pr.deletions}`}</td></tr>`,
    )
    .join('\n');
  return `<section class="card" id="card-prs">
    ${cardHead(assetsDir, 'prs', 'prs', `Recent merged PRs (${prs.length})`)}
    <div class="card-body">
    <table>
      <colgroup><col style="width:8%"><col style="width:52%"><col style="width:15%"><col style="width:13%"><col style="width:12%"></colgroup>
      <thead><tr><th>#</th><th>Title</th><th>Author</th><th>Merged</th><th>Diff</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    </div>
  </section>`;
}

function auditSection(assetsDir: string, audit: AuditSummary, outdated: OutdatedSummary, warnings: string[] = []): string {
  const tone = vulnTone(audit);
  const counts = `<p>Vulnerabilities: <strong>${audit.total}</strong> total (critical ${audit.critical}, high ${audit.high}, moderate ${audit.moderate}, low ${audit.low}${audit.info > 0 ? `, info ${audit.info}` : ''}).</p>
    <p>Outdated packages: <strong>${outdated.count}</strong> (${outdated.major.length} major, ${outdated.minor.length} minor).</p>`;
  // Incomplete data is never "Clean": a registry outage leaves the
  // counts at zero, so the warning must be shown and the clean line
  // suppressed (same rule as auditToMarkdown).
  const warningBlock = warnings.length > 0
    ? warnings.map((w) => `<p class="callout warn">${escapeHtml(w)}</p>`).join('\n    ')
    : '';
  const vulnList = audit.top.length === 0
    ? emptyState(assetsDir, 'dashboard', 'Dependency audit', 'No vulnerabilities found.')
    : `<h3>Top vulnerabilities</h3>
    <table>
      <colgroup><col style="width:13%"><col style="width:22%"><col style="width:65%"></colgroup>
      <thead><tr><th>Severity</th><th>Package</th><th>Title</th></tr></thead>
      <tbody>${audit.top.map((v) => `<tr><td><span class="sev ${escapeHtml(v.severity)}">${escapeHtml(v.severity)}</span></td><td><strong>${escapeHtml(v.name)}</strong></td><td>${escapeHtml(v.title)}</td></tr>`).join('\n')}</tbody>
    </table>`;
  const majorList = outdated.major.length === 0
    ? ''
    : `<h3>Major updates available</h3>
    <table>
      <colgroup><col style="width:28%"><col style="width:24%"><col style="width:24%"><col style="width:24%"></colgroup>
      <thead><tr><th>Package</th><th>Current</th><th>Wanted</th><th>Latest</th></tr></thead>
      <tbody>${outdated.major.map((d) => `<tr><td><strong>${escapeHtml(d.name)}</strong></td><td>${escapeHtml(d.current)}</td><td>${escapeHtml(d.wanted)}</td><td>${escapeHtml(d.latest)}</td></tr>`).join('\n')}</tbody>
    </table>`;
  return `<section class="card" id="card-audit">
    ${cardHead(assetsDir, 'audit', 'dashboard', 'Dependency audit')}
    <div class="card-body">
    ${warningBlock}
    <p class="callout ${tone}">${audit.total === 0 && outdated.count === 0 && warnings.length === 0 ? 'Clean: no vulnerabilities and no outdated packages.' : 'See counts below.'}</p>
    ${counts}
    ${vulnList}
    ${majorList}
    </div>
  </section>`;
}

function achievementsSection(assetsDir: string, achievements: ContributorAchievements[] | undefined): string {
  const earned = (achievements ?? []).filter((c) => c.achievements.length > 0);
  // Top badges in the window: most badges first, then login asc; cap at 8.
  const flat = earned
    .flatMap((c) => c.achievements.map((a) => ({ login: c.login, name: a.name, description: a.description, count: c.achievements.length })))
    .sort((x, y) => y.count - x.count || x.login.localeCompare(y.login) || x.name.localeCompare(y.name))
    .slice(0, 8);
  const body = flat.length === 0
    ? emptyState(assetsDir, 'achievements', 'Achievements preview', 'No achievements earned in this window yet.')
    : `<table>
      <colgroup><col style="width:20%"><col style="width:30%"><col style="width:50%"></colgroup>
      <thead><tr><th>Contributor</th><th>Achievement</th><th>Description</th></tr></thead>
      <tbody>${flat.map((b) => `<tr><td>${escapeHtml(b.login)}</td><td>${escapeHtml(b.name)}</td><td class="muted">${escapeHtml(b.description)}</td></tr>`).join('\n')}</tbody>
    </table>`;
  return `<section class="card" id="card-achievements">
    ${cardHead(assetsDir, 'achievements', 'achievements', 'Achievements preview')}
    <div class="card-body">${body}</div>
  </section>`;
}

function quickActionsSection(assetsDir: string, fullName: string): string {
  const slug = escapeHtml(fullName);
  const cmds = [
    `maintainer-kit health ${slug}`,
    `maintainer-kit stale ${slug}`,
    `maintainer-kit stale ${slug} --close`,
    `maintainer-kit contributors ${slug}`,
    `maintainer-kit review-queue ${slug}`,
    `maintainer-kit trends ${slug}`,
    `maintainer-kit insights ${slug}`,
    `maintainer-kit dashboard ${slug} --out dashboard.html`,
  ];
  return `<section class="card" id="card-quick-actions">
    ${cardHead(assetsDir, 'quick-actions', 'dashboard', 'Quick actions')}
    <div class="card-body">
    <p class="muted">The most useful commands for this repo:</p>
    <ul class="cmd-list">${cmds.map((c) => `<li><code>${c}</code></li>`).join('\n')}</ul>
    </div>
  </section>`;
}

function activitySection(assetsDir: string, prs: GhPull[], reviewers: ReviewerSummary[] | undefined, labels: LabelCount[] | undefined): string {
  const merged = [...prs]
    .filter((pr) => pr.merged_at)
    .sort((a, b) => (b.merged_at ?? '').localeCompare(a.merged_at ?? ''))
    .slice(0, 10);
  const timeline = merged.length === 0
    ? emptyState(assetsDir, 'activity', 'Activity timeline', 'No merged PRs in this window.')
    : `<table>
      <colgroup><col style="width:13%"><col style="width:67%"><col style="width:20%"></colgroup>
      <thead><tr><th>Date</th><th>PR</th><th>Author</th></tr></thead>
      <tbody>${merged.map((pr) => `<tr><td>${escapeHtml((pr.merged_at ?? '').slice(0, 10))}</td><td>#${pr.number} ${escapeHtml(pr.title)}</td><td>${escapeHtml(pr.user?.login ?? 'ghost')}</td></tr>`).join('\n')}</tbody>
    </table>`;
  const reviewerList = (reviewers ?? []).slice(0, 10);
  const reviewersBody = reviewerList.length === 0
    ? emptyState(assetsDir, 'reviewers', 'Top reviewers', 'No reviews on the recent merged PRs.')
    : `<table><colgroup><col style="width:8%"><col style="width:72%"><col style="width:20%"></colgroup><thead><tr><th>#</th><th>Reviewer</th><th>Reviews</th></tr></thead><tbody>${reviewerList.map((r, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(r.login)}</td><td>${r.reviews}</td></tr>`).join('\n')}</tbody></table>`;
  const labelList = (labels ?? []).slice(0, 8);
  const labelsBody = labelList.length === 0
    ? emptyState(assetsDir, 'labels', 'Label distribution', 'No labels on open issues or PRs.')
    : `<canvas id="labels-chart" width="640" height="220" aria-label="Bar chart of label distribution"></canvas>`;
  return `<section class="card" id="card-activity">
    ${cardHead(assetsDir, 'activity', 'activity', 'Activity timeline')}
    <div class="card-body">${timeline}</div>
  </section>
  <section class="card" id="card-reviewers">
    ${cardHead(assetsDir, 'reviewers', 'reviewers', 'Top reviewers')}
    <div class="card-body">${reviewersBody}</div>
  </section>
  <section class="card" id="card-labels">
    ${cardHead(assetsDir, 'labels', 'labels', 'Label distribution')}
    <div class="card-body">${labelsBody}</div>
  </section>`;
}

// Design system: Apple Liquid Glass over the brand palette (see
// docs/design.md). The page background is a rich, colourful mesh of
// radial gradients (teal, amber, violet, sky, pink) so the frosted
// glass cards — translucent, blurred, specular-highlighted — read as
// glass in both themes; the dark theme is the same mesh deepened to
// navy. Typography scale on the system font stack, consistent
// spacing, large card radii, and a gradient accent bar under the
// hero. The dark theme is driven by html[data-theme="dark"], set by
// the theme-toggle button (initial value from localStorage, else
// prefers-color-scheme). Print CSS flattens the glass to solid white
// so the page prints cleanly.
const CSS = `
:root {
  --bg: #f8fafc;
  --card: #ffffff;
  --surface-muted: rgba(255, 255, 255, 0.55);
  --ink: #0f172a;
  --body: #1e293b;
  --muted: #475569;
  --border: rgba(15, 23, 42, 0.12);
  --accent: #14b8a6;
  --accent-light: #5eead4;
  --accent-soft: #ccfbf1;
  --amber: #f59e0b;
  --amber-soft: #fef3c7;
  --good: #15803d;
  --good-soft: rgba(22, 163, 74, 0.14);
  --bad: #b91c1c;
  --bad-soft: rgba(220, 38, 38, 0.14);
  --warn: #92400e;
  --warn-soft: rgba(245, 158, 11, 0.18);
  --radius: 20px;
  --radius-sm: 14px;
  --shadow: 0 8px 24px rgba(15, 23, 42, 0.10), 0 2px 6px rgba(15, 23, 42, 0.06);
  --shadow-hover: 0 16px 40px rgba(15, 23, 42, 0.16), 0 0 0 1px rgba(20, 184, 166, 0.18), 0 0 28px rgba(20, 184, 166, 0.14);
  --font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;
  /* Liquid Glass tokens: translucent surfaces over a colourful mesh. */
  --glass-bg: rgba(255, 255, 255, 0.58);
  --glass-hi: rgba(255, 255, 255, 0.80);
  --glass-border: rgba(255, 255, 255, 0.70);
  --glass-specular: rgba(255, 255, 255, 0.75);
  --glass-blur: blur(20px) saturate(170%);
  --chip-bg: rgba(255, 255, 255, 0.65);
  --btn-bg: linear-gradient(180deg, rgba(255, 255, 255, 0.85), rgba(255, 255, 255, 0.55));
  --gauge-inner: rgba(255, 255, 255, 0.88);
  --mesh: radial-gradient(1000px 620px at 8% -10%, rgba(94, 234, 212, 0.55), transparent 60%), radial-gradient(900px 560px at 95% -5%, rgba(251, 191, 36, 0.45), transparent 55%), radial-gradient(1100px 700px at 85% 105%, rgba(167, 139, 250, 0.45), transparent 60%), radial-gradient(900px 600px at -5% 100%, rgba(56, 189, 248, 0.45), transparent 55%), radial-gradient(700px 500px at 50% 40%, rgba(244, 114, 182, 0.22), transparent 60%), linear-gradient(180deg, #e0f2fe 0%, #f0fdfa 45%, #fdf2f8 100%);
}
html[data-theme="dark"] {
  --bg: #0b1120;
  --card: #1e293b;
  --surface-muted: rgba(255, 255, 255, 0.07);
  --ink: #f1f5f9;
  --body: #e2e8f0;
  --muted: #b6c2d2;
  --border: rgba(255, 255, 255, 0.14);
  --accent-soft: rgba(20, 184, 166, 0.22);
  --amber-soft: rgba(245, 158, 11, 0.20);
  --good: #4ade80;
  --good-soft: rgba(74, 222, 128, 0.16);
  --bad: #f87171;
  --bad-soft: rgba(248, 113, 113, 0.16);
  --warn: #fbbf24;
  --warn-soft: rgba(251, 191, 36, 0.18);
  --shadow: 0 8px 24px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.35);
  --shadow-hover: 0 16px 40px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(94, 234, 212, 0.22), 0 0 28px rgba(20, 184, 166, 0.20);
  --glass-bg: rgba(30, 41, 59, 0.48);
  --glass-hi: rgba(148, 163, 184, 0.16);
  --glass-border: rgba(255, 255, 255, 0.16);
  --glass-specular: rgba(255, 255, 255, 0.16);
  --chip-bg: rgba(255, 255, 255, 0.10);
  --btn-bg: linear-gradient(180deg, rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0.06));
  --gauge-inner: rgba(11, 17, 32, 0.88);
  --mesh: radial-gradient(1000px 620px at 8% -10%, rgba(20, 184, 166, 0.50), transparent 60%), radial-gradient(900px 560px at 95% -5%, rgba(245, 158, 11, 0.38), transparent 55%), radial-gradient(1100px 700px at 85% 105%, rgba(139, 92, 246, 0.48), transparent 60%), radial-gradient(900px 600px at -5% 100%, rgba(14, 165, 233, 0.42), transparent 55%), radial-gradient(700px 500px at 50% 40%, rgba(236, 72, 153, 0.28), transparent 60%), linear-gradient(180deg, #0b1120 0%, #111c33 50%, #1a1033 100%);
}
html[data-theme="dark"] .sev.low { background: #1e3a8a; color: #bfdbfe; }
* { box-sizing: border-box; }
body { font-family: var(--font); font-size: 15px; line-height: 1.55; max-width: 960px; margin: 0 auto; padding: var(--space-5); color: var(--body); background-color: var(--bg); background-image: var(--mesh); }
/* Theme changes cross-fade instead of snapping: every surface animates
 * its colours, so the theme toggle feels like the glass re-tinting. */
body, header.hero, section.card, .btn, .tab, .collapse-btn, th, td, .callout, canvas, .empty-state, footer, .cmd-list code { transition: background-color 0.35s ease, color 0.35s ease, border-color 0.35s ease, box-shadow 0.3s ease, transform 0.25s ease; }
header.hero { display: flex; gap: var(--space-4); align-items: center; margin-bottom: var(--space-3); padding: var(--space-5); border-radius: 24px; background: linear-gradient(135deg, rgba(15, 23, 42, 0.86) 0%, rgba(19, 78, 74, 0.78) 62%, rgba(13, 148, 136, 0.72) 100%); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid rgba(255, 255, 255, 0.22); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(255, 255, 255, 0.06), 0 12px 32px rgba(15, 23, 42, 0.28); color: #e2e8f0; }
.accent-bar { height: 6px; border-radius: 999px; margin: 0 8px var(--space-5); background: linear-gradient(90deg, #14b8a6, #5eead4 22%, #f59e0b 48%, #a78bfa 74%, #38bdf8); box-shadow: 0 0 18px rgba(20, 184, 166, 0.45), 0 2px 8px rgba(15, 23, 42, 0.12); }
.logo-img { flex: none; width: 48px; height: 48px; border-radius: 12px; object-fit: cover; background: #0f172a; }
.header-text { min-width: 0; flex: 1; }
h1 { font-size: 30px; line-height: 1.2; margin: 0 0 var(--space-1); color: #ffffff; overflow-wrap: anywhere; letter-spacing: -0.01em; }
.repo-desc { font-size: 15px; margin: 0 0 var(--space-2); color: #cbd5e1; }
.meta { color: #94a3b8; font-size: 14px; margin: 0; }
h2 { font-size: 21px; line-height: 1.3; margin: 0; color: var(--ink); display: flex; align-items: center; gap: 10px; letter-spacing: -0.01em; }
h3 { font-size: 16px; line-height: 1.35; margin: var(--space-4) 0 var(--space-2); color: var(--ink); }
p { margin: 0 0 var(--space-3); }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: var(--space-4); padding-bottom: 12px; border-bottom: 1px solid var(--border); }
.card-head h2 { border: 0; padding: 0; margin: 0; }
section.card { background: linear-gradient(135deg, var(--glass-hi), var(--glass-bg) 55%); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); border-radius: var(--radius); box-shadow: inset 0 1px 0 var(--glass-specular), inset 0 -1px 0 rgba(255, 255, 255, 0.05), var(--shadow); padding: 20px var(--space-5); margin-bottom: var(--space-5); transition: transform 0.25s ease, box-shadow 0.3s ease, background-color 0.35s ease, border-color 0.35s ease; }
section.card:hover { transform: translateY(-2px); box-shadow: inset 0 1px 0 var(--glass-specular), inset 0 -1px 0 rgba(255, 255, 255, 0.05), var(--shadow-hover); }
section.card.collapsed .card-body { display: none; }
section.card.collapsed .card-head { margin-bottom: 0; padding-bottom: 0; border-bottom: 0; }
.section-icon { color: var(--accent); flex: none; display: inline-flex; align-items: center; justify-content: center; padding: 4px; border-radius: 10px; background: var(--chip-bg); border: 1px solid var(--glass-border); box-shadow: inset 0 1px 0 var(--glass-specular), 0 2px 6px rgba(15, 23, 42, 0.08); }
.section-icon-img { display: block; width: 24px; height: 24px; object-fit: contain; border-radius: 6px; }
.icon-tile { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 6px; background: var(--tile-bg, #64748b); color: #fff; font-size: 14px; font-weight: 700; line-height: 1; }
.icon-tile.logo-img { width: 48px; height: 48px; border-radius: 12px; font-size: 24px; }
table { border-collapse: collapse; width: 100%; font-size: 14px; table-layout: fixed; font-variant-numeric: tabular-nums; }
th, td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; }
th { background: var(--surface-muted); color: var(--ink); white-space: nowrap; }
td { overflow-wrap: break-word; }
td:first-child { white-space: nowrap; }
tbody tr { transition: background-color 0.2s ease; }
tbody tr:hover { background: rgba(20, 184, 166, 0.08); }
.muted { color: var(--muted); }
.good { color: var(--good); } .warn { color: var(--warn); } .bad { color: var(--bad); }
.bar { background: var(--border); border-radius: 4px; height: 12px; flex: 1; overflow: hidden; box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.10); }
.bar-fill { height: 100%; border-radius: 4px; }
.bar-fill.good { background: var(--good); } .bar-fill.warn { background: var(--amber); } .bar-fill.bad { background: var(--bad); }
.callout { display: flex; gap: 10px; align-items: flex-start; padding: 10px 14px; border-radius: 8px; border: 1px solid var(--border); border-left: 4px solid var(--muted); background: var(--surface-muted); color: var(--body); -webkit-backdrop-filter: blur(10px) saturate(140%); backdrop-filter: blur(10px) saturate(140%); }
.callout-dot { flex: none; width: 12px; height: 12px; border-radius: 50%; background: currentColor; margin-top: 5px; }
.callout.good { background: var(--good-soft); border-left-color: var(--good); }
.callout.warn { background: var(--warn-soft); border-left-color: var(--amber); }
.callout.bad { background: var(--bad-soft); border-left-color: var(--bad); }
.empty { color: var(--muted); font-style: italic; }
.empty-state { display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; padding: var(--space-5) var(--space-4); border-radius: var(--radius-sm); background: var(--surface-muted); border: 1px dashed var(--border); }
.empty-state-icon { display: block; width: 40px; height: 40px; object-fit: contain; border-radius: 10px; opacity: 0.9; }
.icon-tile.empty-state-icon { width: 40px; height: 40px; border-radius: 10px; font-size: 20px; }
.empty-state .empty { margin: 0; font-style: normal; font-size: 15px; }
.health-wrap { display: flex; gap: var(--space-5); align-items: flex-start; flex-wrap: wrap; }
.gauge { width: 160px; height: 160px; flex: none; border-radius: 50%; display: grid; place-items: center; background: conic-gradient(var(--gauge-color) calc(var(--gpct) * 1%), var(--border) 0deg); box-shadow: 0 8px 20px rgba(15, 23, 42, 0.12), inset 0 1px 0 var(--glass-specular); }
.gauge.tone-good { --gauge-color: var(--accent); }
.gauge.tone-warn { --gauge-color: var(--amber); }
.gauge.tone-bad { --gauge-color: var(--bad); }
.gauge-inner { width: 118px; height: 118px; border-radius: 50%; background: var(--gauge-inner); display: flex; flex-direction: column; align-items: center; justify-content: center; }
.gauge-num { font-size: 34px; font-weight: 700; line-height: 1.1; color: var(--ink); }
.gauge-sub { font-size: 13px; color: var(--muted); }
.health-areas { flex: 1; min-width: 280px; }
.area-row { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
.area-label { width: 130px; font-weight: 600; color: var(--ink); }
.area-score { width: 52px; text-align: right; font-variant-numeric: tabular-nums; color: var(--ink); }
.area-notes { width: 100%; color: var(--muted); font-size: 13px; }
.sev { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
.sev.critical { background: var(--bad-soft); color: var(--bad); } .sev.high { background: var(--warn-soft); color: var(--warn); }
.sev.moderate { background: var(--amber-soft); color: var(--warn); } .sev.low { background: #dbeafe; color: #1e40af; }
.sev.info { background: var(--surface-muted); color: var(--muted); }
canvas { max-width: 100%; height: auto; border: 1px solid var(--glass-border); border-radius: var(--radius-sm); background: linear-gradient(135deg, var(--glass-hi), var(--glass-bg)); -webkit-backdrop-filter: blur(12px) saturate(150%); backdrop-filter: blur(12px) saturate(150%); box-shadow: inset 0 1px 0 var(--glass-specular); display: block; margin-bottom: var(--space-4); }
footer { color: var(--muted); font-size: 13px; border-top: 1px solid var(--border); padding-top: var(--space-3); }
.btn { font: inherit; font-size: 14px; font-weight: 600; padding: 8px 14px; border-radius: 12px; border: 1px solid var(--glass-border); background: var(--btn-bg); -webkit-backdrop-filter: blur(12px) saturate(150%); backdrop-filter: blur(12px) saturate(150%); color: var(--ink); cursor: pointer; box-shadow: inset 0 1px 0 var(--glass-specular), 0 2px 8px rgba(15, 23, 42, 0.08); transition: transform 0.2s ease, box-shadow 0.25s ease, border-color 0.25s ease, background-color 0.3s ease, color 0.25s ease; }
.btn:hover { transform: translateY(-1px); border-color: var(--accent); box-shadow: inset 0 1px 0 var(--glass-specular), 0 6px 16px rgba(15, 23, 42, 0.12), 0 0 16px rgba(20, 184, 166, 0.28); }
.btn:active { transform: translateY(0) scale(0.97); }
.btn-small { padding: 5px 10px; font-size: 13px; border-radius: 9px; }
.btn.active { background: linear-gradient(135deg, #14b8a6, #0d9488); border-color: transparent; color: #fff; box-shadow: 0 4px 14px rgba(20, 184, 166, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.35); }
.btn-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: var(--space-4); }
.btn-label { font-size: 13px; font-weight: 600; color: var(--muted); }
.toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: var(--space-4); }
.toolbar .spacer { flex: 1; }
#copy-status { font-size: 13px; color: var(--good); min-width: 70px; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; margin-bottom: var(--space-5); padding: 6px; border-radius: 16px; background: linear-gradient(135deg, var(--glass-hi), var(--glass-bg)); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); box-shadow: inset 0 1px 0 var(--glass-specular), var(--shadow); }
.tab { font: inherit; font-size: 15px; font-weight: 600; padding: 10px 16px; border: 0; border-radius: 10px; background: none; color: var(--muted); cursor: pointer; transition: color 0.25s ease, background-color 0.25s ease, box-shadow 0.25s ease, transform 0.2s ease; }
.tab:hover { color: var(--ink); background: rgba(20, 184, 166, 0.10); }
.tab:active { transform: scale(0.97); }
.tab.active { color: #fff; background: linear-gradient(135deg, #14b8a6, #0d9488); box-shadow: 0 4px 12px rgba(20, 184, 166, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.35); }
.panel { display: none; }
.panel.active { display: block; animation: panel-in 0.35s ease both; }
@keyframes panel-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
.collapse-btn { flex: none; font: inherit; font-size: 18px; line-height: 1; width: 28px; height: 28px; border-radius: 9px; border: 1px solid var(--glass-border); background: var(--btn-bg); color: var(--muted); cursor: pointer; box-shadow: inset 0 1px 0 var(--glass-specular); transition: transform 0.2s ease, border-color 0.25s ease, color 0.25s ease, box-shadow 0.25s ease; }
.collapse-btn:hover { border-color: var(--accent); color: var(--accent); transform: scale(1.06); }
.collapse-btn:active { transform: scale(0.94); }
#theme-toggle { flex: none; }
.stale-group.hidden { display: none; }
.cmd-list { list-style: none; margin: 0; padding: 0; }
.cmd-list li { padding: 4px 0; }
.cmd-list code { background: var(--surface-muted); border: 1px solid var(--border); border-radius: 6px; padding: 2px 8px; font-size: 13px; overflow-wrap: anywhere; }
.trends-legend { display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: var(--space-3); font-size: 13px; color: var(--muted); }
.trends-legend > span { display: inline-flex; align-items: center; gap: 6px; }
.legend-dot { display: inline-block; width: 10px; height: 10px; border-radius: 3px; }
.legend-dot.dot-teal { background: var(--accent); }
.legend-dot.dot-amber { background: var(--amber); }
.legend-dot.dot-violet { background: #8b5cf6; }
@media (max-width: 640px) {
  body { padding: var(--space-4); }
  section.card { padding: var(--space-4); }
  header.hero { padding: var(--space-4); flex-wrap: wrap; }
  .area-label { width: 110px; }
  .gauge { width: 132px; height: 132px; }
  .gauge-inner { width: 96px; height: 96px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
@media print {
  body { background: #fff; background-image: none; padding: 0; max-width: none; }
  .toolbar, .tabs, .collapse-btn, #theme-toggle { display: none !important; }
  .panel { display: block !important; }
  section.card.collapsed .card-body { display: block !important; }
  section.card { box-shadow: none; break-inside: avoid; background: #fff !important; -webkit-backdrop-filter: none; backdrop-filter: none; }
  header.hero { box-shadow: none; background: #0f172a !important; -webkit-backdrop-filter: none; backdrop-filter: none; }
  .accent-bar { display: none !important; }
}
`;

// Interactive behaviour: theme toggle, tabs, stale filters, contributor
// sorting (+ chart redraw), collapse/expand, JSON export, print, and
// copy-summary. Reads window.__dashboardData, which renderDashboard
// embeds below. Written without template literals so it can live inside
// the generator's own template literal untouched.
const DASHBOARD_JS = `
(function () {
  var data = window.__dashboardData || {};
  var root = document.documentElement;

  function $(id) { return document.getElementById(id); }

  // -- Theme: explicit choice wins, else follow the OS, else light. --
  var themeBtn = $('theme-toggle');
  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    if (themeBtn) themeBtn.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
    try { localStorage.setItem('mk-dashboard-theme', theme); } catch (e) {}
    // Charts sample CSS variables when drawn, so redraw them in the
    // new theme (function declarations hoist, so this is safe here).
    if (typeof renderContributors === 'function') renderContributors(currentSort);
    if (typeof drawLabels === 'function') drawLabels();
    if (typeof drawTrends === 'function') drawTrends();
  }
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      applyTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    });
  }

  // -- View tabs: show only the matching panel. --
  var tabs = document.querySelectorAll('.tab');
  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      var name = tab.getAttribute('data-tab');
      tabs.forEach(function (t) {
        var on = t === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      document.querySelectorAll('.panel').forEach(function (panel) {
        panel.classList.toggle('active', panel.id === 'panel-' + name);
      });
    });
  });

  // -- Stale filters: All / Issues / PRs. --
  var filterBtns = document.querySelectorAll('.filter-btn');
  filterBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var f = btn.getAttribute('data-filter');
      filterBtns.forEach(function (b) { b.classList.toggle('active', b === btn); });
      document.querySelectorAll('.stale-group').forEach(function (g) {
        g.classList.toggle('hidden', f !== 'all' && g.getAttribute('data-stale-kind') !== f);
      });
    });
  });

  // -- Contributors: sort the table rows and redraw the chart. --
  var sortBtns = document.querySelectorAll('.sort-btn');
  var contributors = (data.contributors || []).slice();
  var currentSort = 'commits';
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function renderContributors(key) {
    var rows = contributors.slice().sort(function (a, b) {
      if (key === 'prs') return b.prs - a.prs || b.commits - a.commits || a.login.localeCompare(b.login);
      if (key === 'score') return b.score - a.score || b.commits - a.commits || a.login.localeCompare(b.login);
      return b.commits - a.commits || a.login.localeCompare(b.login);
    });
    var body = $('contributors-body');
    if (body) {
      body.innerHTML = rows.slice(0, 10).map(function (c, i) {
        return '<tr><td>' + (i + 1) + '</td><td>' + esc(c.login) + '</td><td>' + c.commits + '</td><td>' + c.prs + '</td><td>' + c.reviews + '</td><td>' + c.score + '</td><td>' + esc(String(c.firstSeen).slice(0, 10)) + '</td><td>' + esc(String(c.lastSeen).slice(0, 10)) + '</td></tr>';
      }).join('');
    }
    drawContributors(rows.slice(0, 10));
  }
  sortBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      sortBtns.forEach(function (b) { b.classList.toggle('active', b === btn); });
      currentSort = btn.getAttribute('data-sort');
      renderContributors(currentSort);
    });
  });

  // -- Collapse / expand per card. --
  document.querySelectorAll('.collapse-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var card = btn.closest('.card');
      if (!card) return;
      var collapsed = card.classList.toggle('collapsed');
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      btn.textContent = collapsed ? '+' : '\\u2212';
    });
  });

  // -- Export the embedded data as a JSON download. --
  var exportBtn = $('export-json');
  if (exportBtn) {
    exportBtn.addEventListener('click', function () {
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'dashboard-' + String(data.repo && data.repo.fullName ? data.repo.fullName : 'repo').replace(/\\//g, '-') + '.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 100);
    });
  }

  // -- Print / save as PDF (print CSS hides controls, expands cards). --
  var printBtn = $('print-btn');
  if (printBtn) printBtn.addEventListener('click', function () { window.print(); });

  // -- Copy a Markdown summary to the clipboard. --
  var copyBtn = $('copy-summary');
  var copyStatus = $('copy-status');
  function summaryMarkdown() {
    var lines = ['# ' + (data.repo ? data.repo.fullName : 'repo') + ': maintainer dashboard'];
    lines.push('');
    if (data.health) lines.push('- Health score: ' + data.health.score + '/100');
    if (data.contributors && data.contributors.length) {
      var top = data.contributors[0];
      lines.push('- Top contributor: ' + top.login + ' (' + top.commits + ' commits)');
    }
    if (data.stale) {
      var totals = data.staleTotals || { issues: data.stale.issues.length, prs: data.stale.prs.length };
      lines.push('- Stale: ' + totals.issues + ' issues, ' + totals.prs + ' PRs');
    }
    if (data.recentMergedPRs) lines.push('- Recent merged PRs: ' + data.recentMergedPRs.length);
    if (data.audit) lines.push('- Vulnerabilities: ' + data.audit.total + ' (critical ' + data.audit.critical + ', high ' + data.audit.high + ')');
    if (data.reviewers && data.reviewers.length) lines.push('- Top reviewer: ' + data.reviewers[0].login + ' (' + data.reviewers[0].reviews + ' reviews)');
    lines.push('');
    lines.push('Generated ' + (data.generatedAt || ''));
    return lines.join('\\n');
  }
  if (copyBtn) {
    copyBtn.addEventListener('click', function () {
      var text = summaryMarkdown();
      function done(ok) {
        if (copyStatus) copyStatus.textContent = ok ? 'Copied!' : 'Copy failed';
        if (ok) setTimeout(function () { if (copyStatus) copyStatus.textContent = ''; }, 2000);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { fallbackCopy(text, done); });
      } else {
        fallbackCopy(text, done);
      }
    });
  }
  function fallbackCopy(text, done) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      done(ok);
    } catch (e) { done(false); }
  }

  // -- Charts (canvas only): contributors + label distribution. --
  function cssVar(name, fallback) {
    var v = (getComputedStyle(document.documentElement).getPropertyValue(name) || '').trim();
    return v || fallback;
  }
  function drawBars(canvas, items, valueKey, labelKey, colorFn) {
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx || !items || items.length === 0) return;
    var ink = cssVar('--ink', '#0f172a');
    var muted = cssVar('--muted', '#64748b');
    var max = Math.max.apply(null, items.map(function (d) { return d[valueKey]; }));
    var pad = { left: 150, right: 44, top: 12, bottom: 24 };
    var w = canvas.width - pad.left - pad.right;
    var rowH = (canvas.height - pad.top - pad.bottom) / items.length;
    var barH = Math.min(18, rowH * 0.6);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    items.forEach(function (d, i) {
      var y = pad.top + i * rowH + rowH / 2;
      ctx.fillStyle = ink;
      ctx.textAlign = 'right';
      ctx.fillText(String(d[labelKey]).slice(0, 20), pad.left - 8, y);
      var bw = max > 0 ? (d[valueKey] / max) * w : 0;
      ctx.fillStyle = colorFn(d, i);
      if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(pad.left, y - barH / 2, Math.max(bw, 2), barH, 4);
        ctx.fill();
      } else {
        ctx.fillRect(pad.left, y - barH / 2, Math.max(bw, 2), barH);
      }
      ctx.fillStyle = muted;
      ctx.textAlign = 'left';
      ctx.fillText(String(d[valueKey]), pad.left + bw + 6, y);
    });
  }
  function drawContributors(rows) {
    var teal = cssVar('--accent', '#14b8a6');
    var amber = cssVar('--amber', '#f59e0b');
    drawBars($('contributors-chart'), rows, 'commits', 'login', function (d, i) { return i === 0 ? amber : teal; });
  }
  function drawLabels() {
    drawBars($('labels-chart'), (data.labels || []).slice(0, 8), 'count', 'name', function (d) {
      return /^[0-9a-fA-F]{6}$/.test(d.color || '') ? '#' + d.color : cssVar('--accent', '#14b8a6');
    });
  }
  // -- Trends: grouped vertical bars, one group per week (commits /
  // merged PRs / issues opened). No-op when the page has no trend data.
  function drawTrends() {
    var canvas = $('trends-chart');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    var weeks = (data.trends && data.trends.weeks) || [];
    if (!ctx || weeks.length === 0) return;
    var muted = cssVar('--muted', '#64748b');
    var colors = [cssVar('--accent', '#14b8a6'), cssVar('--amber', '#f59e0b'), '#8b5cf6'];
    var keys = ['commits', 'prs', 'issues'];
    var max = 0;
    weeks.forEach(function (w) {
      keys.forEach(function (k) { if (w[k] > max) max = w[k]; });
    });
    var pad = { left: 40, right: 12, top: 12, bottom: 28 };
    var plotW = canvas.width - pad.left - pad.right;
    var plotH = canvas.height - pad.top - pad.bottom;
    var groupW = plotW / weeks.length;
    var barW = Math.max(4, Math.min(18, (groupW - 12) / 3));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = muted;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top + plotH);
    ctx.lineTo(pad.left + plotW, pad.top + plotH);
    ctx.stroke();
    weeks.forEach(function (w, i) {
      var gx = pad.left + i * groupW;
      keys.forEach(function (k, j) {
        var v = w[k] || 0;
        var h = max > 0 ? (v / max) * plotH : 0;
        var x = gx + (groupW - barW * 3 - 4) / 2 + j * (barW + 2);
        var y = pad.top + plotH - h;
        ctx.fillStyle = colors[j];
        if (ctx.roundRect) {
          ctx.beginPath();
          ctx.roundRect(x, y, barW, Math.max(h, 0), 3);
          ctx.fill();
        } else {
          ctx.fillRect(x, y, barW, Math.max(h, 0));
        }
      });
      ctx.fillStyle = muted;
      ctx.textAlign = 'center';
      ctx.fillText(String(w.week).slice(5), gx + groupW / 2, pad.top + plotH + 14);
    });
    ctx.fillStyle = muted;
    ctx.textAlign = 'left';
    ctx.fillText(max > 0 ? String(max) : '0', 6, pad.top + 6);
  }
  renderContributors('commits');
  drawLabels();
  drawTrends();
})();
`;

/** Render the full dashboard as one self-contained HTML document. */
export function renderDashboard(data: DashboardData, opts: DashboardOptions = {}): string {
  const generatedAt = data.generatedAt ?? new Date().toISOString();
  const version = data.version ?? packageVersion();
  const repo = data.repo;
  const assetsDir = opts.assetsDir ?? defaultAssetsDir();
  const rows = contributorRows(data.contributors, data.prCounts ?? {}, data.reviewers ?? []);
  const description = repo.description
    ? `<p class="repo-desc">${escapeHtml(repo.description)}</p>`
    : '';
  // The embedded payload drives the export/copy/sort/chart JS. Keep it
  // to what the page needs (no raw bodies, no tokens).
  const payload = {
    repo: { fullName: repo.fullName, name: repo.name, defaultBranch: repo.defaultBranch, openIssues: repo.openIssues },
    generatedAt,
    version,
    health: { score: data.health.score, areas: data.health.areas },
    stale: {
      // Match the rendered cap: the page shows at most 25 rows per group.
      issues: data.stale.issues.slice(0, 25).map((i) => ({ number: i.number, title: i.title, daysStale: i.daysStale })),
      prs: data.stale.prs.slice(0, 25).map((i) => ({ number: i.number, title: i.title, daysStale: i.daysStale })),
    },
    staleTotals: { issues: data.stale.issues.length, prs: data.stale.prs.length },
    contributors: rows,
    recentMergedPRs: data.recentMergedPRs.map((pr) => ({ number: pr.number, title: pr.title, login: pr.user?.login ?? 'ghost', mergedAt: pr.merged_at })),
    reviewers: data.reviewers ?? [],
    labels: data.labels ?? [],
    achievements: (data.achievements ?? []).map((c) => ({ login: c.login, badges: c.achievements.map((a) => a.name) })),
    trends: data.trends ?? null,
    audit: data.audit ? { total: data.audit.total, critical: data.audit.critical, high: data.audit.high } : null,
  };
  const tab = (id: string, name: string, label: string, active: boolean): string =>
    `<button type="button" class="tab${active ? ' active' : ''}" id="tab-${id}" data-tab="${name}" role="tab" aria-selected="${active ? 'true' : 'false'}">${escapeHtml(label)}</button>`;
  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dashboard: ${escapeHtml(repo.fullName)}</title>
<script>(function(){try{var t=localStorage.getItem('mk-dashboard-theme');if(t){document.documentElement.setAttribute('data-theme',t);}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.setAttribute('data-theme','dark');}}catch(e){}})();</script>
<style>${CSS}</style>
</head>
<body>
<header class="hero">
${logoHtml(assetsDir)}
<div class="header-text">
<h1>${escapeHtml(repo.fullName)}</h1>
${description}
<p class="meta">Default branch: ${escapeHtml(repo.defaultBranch)}. Open issues: ${repo.openIssues}. Generated ${escapeHtml(generatedAt)}</p>
</div>
<button type="button" class="btn" id="theme-toggle" aria-label="Toggle dark mode">Dark mode</button>
</header>
<div class="accent-bar" aria-hidden="true"></div>
<div class="toolbar" role="toolbar" aria-label="Dashboard actions">
  <button type="button" class="btn" id="export-json">Export JSON</button>
  <button type="button" class="btn" id="print-btn">Print / Save as PDF</button>
  <button type="button" class="btn" id="copy-summary">Copy summary</button>
  <span id="copy-status" role="status" aria-live="polite"></span>
</div>
<nav class="tabs" role="tablist" aria-label="Dashboard views">
${tab('overview', 'overview', 'Overview', true)}
${tab('contributors', 'contributors', 'Contributors', false)}
${tab('stale', 'stale', 'Stale', false)}
${tab('prs', 'prs', 'PRs', false)}
${tab('activity', 'activity', 'Activity', false)}
</nav>
<main>
<div class="panel active" id="panel-overview" role="tabpanel">
${healthSection(assetsDir, data.health)}
${trendsSection(assetsDir, data.trends)}
${data.audit && data.outdated ? auditSection(assetsDir, data.audit, data.outdated, data.auditWarnings ?? []) : ''}
${achievementsSection(assetsDir, data.achievements)}
${quickActionsSection(assetsDir, repo.fullName)}
</div>
<div class="panel" id="panel-contributors" role="tabpanel">
${contributorsSection(assetsDir, data.contributors, rows)}
</div>
<div class="panel" id="panel-stale" role="tabpanel">
${staleSection(assetsDir, data.stale)}
</div>
<div class="panel" id="panel-prs" role="tabpanel">
${prsSection(assetsDir, data.recentMergedPRs)}
</div>
<div class="panel" id="panel-activity" role="tabpanel">
${activitySection(assetsDir, data.recentMergedPRs, data.reviewers, data.labels)}
</div>
</main>
<footer>Generated by maintainer-kit v${escapeHtml(version)} on ${escapeHtml(generatedAt)}</footer>
<script>window.__dashboardData = ${jsonForScript(payload)};</script>
<script>${DASHBOARD_JS}</script>
</body>
</html>`;
}
