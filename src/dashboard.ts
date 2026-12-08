// Static HTML dashboard for a repo: health score, contributors, stale
// items, recent merged PRs, and the dependency audit in one file.
//
// renderDashboard() is pure (no network) — the CLI fetches the inputs
// and passes them in. The output is a single self-contained HTML
// document: inline CSS and inline JS only, no external requests, no
// fonts, no CDN. Every user-derived string (repo names, titles,
// logins) is HTML-escaped, and JSON embedded in the inline <script>
// is escaped so a hostile login or title can never break out of it.
//
// Visual design (see docs/design.md): the maintainer-kit brand palette
// — dark navy #0f172a, teal #14b8a6, amber #f59e0b, light teal #5eead4 —
// as CSS variables, with a light theme by default and a dark theme via
// prefers-color-scheme. Section headings carry inline SVG icons
// (24x24, stroke 2, round caps); there is no emoji anywhere in the
// output. The footer shows the maintainer-kit version read from
// package.json (never hardcoded) and the generation timestamp.

import { readFileSync } from 'node:fs';
import type { AuditSummary, OutdatedSummary } from './audit.js';
import type { ContributorSummary } from './contributors.js';
import type { GhPull } from './github.js';
import type { HealthReport } from './health.js';
import type { StaleReport } from './stale.js';

export interface DashboardRepo {
  name: string;
  fullName: string;
  description: string | null;
  defaultBranch: string;
  openIssues: number;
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
// Inline SVG icons. Every icon is 24x24, stroke 2, round caps and joins,
// stroke="currentColor", no fill — the colour comes from CSS
// (.section-icon is teal; callout icons inherit their tone colour).
// ---------------------------------------------------------------------------

function icon(inner: string, label: string): string {
  return `<svg class="icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${escapeHtml(label)}">${inner}</svg>`;
}

const ICONS = {
  /** Gauge with a needle — health score. */
  health: icon('<path d="M5 19a9 9 0 1 1 14 0"/><path d="M12 14l3.5-3.5"/><circle cx="12" cy="14" r="1.4" fill="currentColor" stroke="none"/>', 'Health score'),
  /** Two people — top contributors. */
  contributors: icon('<circle cx="9" cy="8" r="3.5"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><circle cx="17" cy="9" r="2.8"/><path d="M16.2 14.7c2.2.4 3.8 1.8 4.3 4.3"/>', 'Top contributors'),
  /** Clock — stale items. */
  stale: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>', 'Stale items'),
  /** Git merge — recent merged PRs. */
  prs: icon('<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>', 'Recent merged PRs'),
  /** Shield with a check — dependency audit. */
  audit: icon('<path d="M12 3l7 2.8v5.4c0 4.6-3 7.8-7 9.8-4-2-7-5.2-7-9.8V5.8L12 3z"/><path d="M9 11.5l2.2 2.2L15.5 9.5"/>', 'Dependency audit'),
  /** Warning triangle — bus-factor / caution callouts. */
  warning: icon('<path d="M12 4L2.8 20h18.4L12 4z"/><path d="M12 10v4.2"/><circle cx="12" cy="17.2" r="0.4" fill="currentColor" stroke="none"/>', 'Warning'),
};

/**
 * Logo mark: the brand squirrel from docs/assets/banner.png, reduced to a
 * geometric mark — amber ears on a teal head, with an amber wrench across
 * the lower-right corner — on a dark-navy rounded square.
 */
const LOGO_MARK = `<svg class="logo-mark" width="48" height="48" viewBox="0 0 48 48" role="img" aria-label="maintainer-kit logo">
  <rect x="1" y="1" width="46" height="46" rx="12" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>
  <path d="M13 10 L19 19 L9 19 Z" fill="#f59e0b"/>
  <path d="M35 10 L39 19 L29 19 Z" fill="#f59e0b"/>
  <circle cx="24" cy="27" r="12.5" fill="#14b8a6"/>
  <circle cx="19.5" cy="26" r="1.9" fill="#0f172a"/>
  <circle cx="28.5" cy="26" r="1.9" fill="#0f172a"/>
  <path d="M20.5 31.5 Q24 34 27.5 31.5" stroke="#0f172a" stroke-width="1.8" fill="none" stroke-linecap="round"/>
  <path d="M33.5 36.5 L38.5 31.5" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>
  <circle cx="40.5" cy="29.5" r="2.8" fill="none" stroke="#f59e0b" stroke-width="2.4"/>
</svg>`;

function sectionHeading(iconSvg: string, title: string): string {
  return `<h2><span class="section-icon">${iconSvg}</span>${escapeHtml(title)}</h2>`;
}

function healthSection(health: HealthReport): string {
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
    ? `<p class="callout bad"><span class="callout-icon">${ICONS.warning}</span><span>Bus factor risk: the top contributor wrote ${Math.round(health.topContributorShare * 100)}% of counted commits.</span></p>`
    : '';
  return `<section class="card">
    ${sectionHeading(ICONS.health, 'Health score')}
    <div class="health-wrap">
      <svg class="gauge" viewBox="0 0 120 120" role="img" aria-label="Health score ${health.score} out of 100">
        <circle cx="60" cy="60" r="52" fill="none" stroke="var(--border)" stroke-width="12" />
        <circle cx="60" cy="60" r="52" fill="none" class="gauge-arc ${tone}" stroke-width="12" stroke-linecap="round" pathLength="100" stroke-dasharray="${health.score} 100" transform="rotate(-90 60 60)" />
        <text x="60" y="67" text-anchor="middle" class="gauge-text">${health.score}</text>
        <text x="60" y="84" text-anchor="middle" class="gauge-sub">/ 100</text>
      </svg>
      <div class="health-areas">${areaRows}</div>
    </div>
    ${busFactor}
  </section>`;
}

function contributorsSection(contributors: ContributorSummary[]): string {
  const top = contributors.slice(0, 10);
  const chartData = top.map((c) => ({ login: c.login, commits: c.commits }));
  const rows = top
    .map(
      (c, i) =>
        `<tr><td>${i + 1}</td><td>${escapeHtml(c.login)}</td><td>${c.commits}</td><td>${escapeHtml(c.firstSeen.slice(0, 10))}</td><td>${escapeHtml(c.lastSeen.slice(0, 10))}</td></tr>`,
    )
    .join('\n');
  return `<section class="card">
    ${sectionHeading(ICONS.contributors, `Top contributors (${contributors.length})`)}
    ${top.length === 0
      ? '<p class="empty">No commits in this window.</p>'
      : `<canvas id="contributors-chart" width="640" height="240" aria-label="Bar chart of commits per contributor"></canvas>
    <table>
      <thead><tr><th>#</th><th>Contributor</th><th>Commits</th><th>First seen</th><th>Last seen</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`}
    <script>window.__contributors = ${jsonForScript(chartData)};</script>
  </section>`;
}

function staleSection(stale: StaleReport): string {
  const table = (title: string, items: { number: number; title: string; daysStale: number }[], days: number): string => {
    if (items.length === 0) {
      return `<h3>${escapeHtml(title)}</h3><p class="empty">No items stale for ${days}+ days.</p>`;
    }
    const rows = items
      .map(
        (i) =>
          `<tr><td>#${i.number}</td><td>${escapeHtml(i.title)}</td><td>${i.daysStale}d</td></tr>`,
      )
      .join('\n');
    return `<h3>${escapeHtml(title)} (${items.length})</h3>
    <table>
      <thead><tr><th>#</th><th>Title</th><th>Stale for</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  };
  return `<section class="card">
    ${sectionHeading(ICONS.stale, 'Stale items')}
    ${table('Stale issues', stale.issues, stale.daysIssue)}
    ${table('Stale pull requests', stale.prs, stale.daysPR)}
  </section>`;
}

function prsSection(prs: GhPull[]): string {
  if (prs.length === 0) {
    return `<section class="card">${sectionHeading(ICONS.prs, 'Recent merged PRs')}<p class="empty">No merged PRs in this window.</p></section>`;
  }
  const rows = prs
    .map(
      (pr) =>
        // The list-PRs endpoint does not return diff stats, so mergedPulls
      // PRs may carry no additions/deletions — show a dash, never
      // "+undefined/−undefined".
      `<tr><td>#${pr.number}</td><td>${escapeHtml(pr.title)}</td><td>${escapeHtml(pr.user.login)}</td><td>${escapeHtml((pr.merged_at ?? '').slice(0, 10))}</td><td>${typeof pr.additions !== 'number' || typeof pr.deletions !== 'number' ? '—' : `+${pr.additions}/−${pr.deletions}`}</td></tr>`,
    )
    .join('\n');
  return `<section class="card">
    ${sectionHeading(ICONS.prs, `Recent merged PRs (${prs.length})`)}
    <table>
      <thead><tr><th>#</th><th>Title</th><th>Author</th><th>Merged</th><th>Diff</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </section>`;
}

function auditSection(audit: AuditSummary, outdated: OutdatedSummary): string {
  const tone = vulnTone(audit);
  const counts = `<p>Vulnerabilities: <strong>${audit.total}</strong> total — critical ${audit.critical}, high ${audit.high}, moderate ${audit.moderate}, low ${audit.low}${audit.info > 0 ? `, info ${audit.info}` : ''}.</p>
    <p>Outdated packages: <strong>${outdated.count}</strong> (${outdated.major.length} major, ${outdated.minor.length} minor).</p>`;
  const vulnList = audit.top.length === 0
    ? '<p class="empty">No vulnerabilities found.</p>'
    : `<ul>${audit.top.map((v) => `<li><span class="sev ${escapeHtml(v.severity)}">${escapeHtml(v.severity)}</span> <strong>${escapeHtml(v.name)}</strong> — ${escapeHtml(v.title)}</li>`).join('\n')}</ul>`;
  const majorList = outdated.major.length === 0
    ? ''
    : `<h3>Major updates available</h3><ul>${outdated.major.map((d) => `<li><strong>${escapeHtml(d.name)}</strong>: ${escapeHtml(d.current)} → ${escapeHtml(d.latest)} (wanted ${escapeHtml(d.wanted)})</li>`).join('\n')}</ul>`;
  return `<section class="card">
    ${sectionHeading(ICONS.audit, 'Dependency audit')}
    <p class="callout ${tone}">${audit.total === 0 && outdated.count === 0 ? 'Clean: no vulnerabilities and no outdated packages.' : 'See counts below.'}</p>
    ${counts}
    ${vulnList}
    ${majorList}
  </section>`;
}

// Design system: brand palette as CSS variables (see docs/design.md),
// typography scale on the system font stack, consistent spacing, card
// style, and a subtle dot-grid background drawn with an inline radial
// gradient — no external requests. The dark theme follows
// prefers-color-scheme.
const CSS = `
:root {
  --bg: #f8fafc;
  --card: #ffffff;
  --surface-muted: #f1f5f9;
  --ink: #0f172a;
  --body: #334155;
  --muted: #64748b;
  --border: #e2e8f0;
  --accent: #14b8a6;
  --accent-light: #5eead4;
  --accent-soft: #ccfbf1;
  --amber: #f59e0b;
  --amber-soft: #fef3c7;
  --good: #16a34a;
  --good-soft: #dcfce7;
  --bad: #dc2626;
  --bad-soft: #fee2e2;
  --warn: #b45309;
  --warn-soft: #ffedd5;
  --radius: 12px;
  --shadow: 0 1px 3px rgba(15, 23, 42, 0.08), 0 4px 12px rgba(15, 23, 42, 0.05);
  --font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f172a;
    --card: #1e293b;
    --surface-muted: #0f172a;
    --ink: #e2e8f0;
    --body: #cbd5e1;
    --muted: #94a3b8;
    --border: #334155;
    --accent-soft: #134e4a;
    --amber-soft: #451a03;
    --good: #4ade80;
    --good-soft: #14532d;
    --bad: #f87171;
    --bad-soft: #450a0a;
    --warn: #fbbf24;
    --warn-soft: #431407;
    --shadow: 0 1px 3px rgba(0, 0, 0, 0.4), 0 4px 12px rgba(0, 0, 0, 0.3);
  }
  .sev.low { background: #1e3a8a; color: #bfdbfe; }
}
* { box-sizing: border-box; }
body { font-family: var(--font); font-size: 15px; line-height: 1.55; max-width: 920px; margin: 0 auto; padding: var(--space-5); color: var(--body); background-color: var(--bg); background-image: radial-gradient(circle, rgba(20, 184, 166, 0.13) 1px, transparent 1.4px); background-size: 24px 24px; }
header { display: flex; gap: var(--space-4); align-items: flex-start; margin-bottom: var(--space-5); padding-bottom: var(--space-4); border-bottom: 2px solid var(--border); }
.logo-mark { flex: none; width: 48px; height: 48px; }
.header-text { min-width: 0; }
h1 { font-size: 28px; line-height: 1.2; margin: 0 0 var(--space-1); color: var(--ink); overflow-wrap: anywhere; }
h2 { font-size: 20px; line-height: 1.3; margin: 0 0 var(--space-4); padding-bottom: 10px; border-bottom: 1px solid var(--border); color: var(--ink); display: flex; align-items: center; gap: 10px; }
h3 { font-size: 16px; line-height: 1.35; margin: var(--space-4) 0 var(--space-2); color: var(--ink); }
p { margin: 0 0 var(--space-3); }
.repo-desc { font-size: 15px; margin-bottom: var(--space-2); }
.meta { color: var(--muted); font-size: 14px; margin: 0; }
section.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); padding: 20px var(--space-5); margin-bottom: var(--space-5); }
.section-icon { color: var(--accent); flex: none; display: inline-flex; }
.section-icon .icon { display: block; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; }
th { background: var(--surface-muted); color: var(--ink); white-space: nowrap; }
td { overflow-wrap: break-word; }
td:first-child { white-space: nowrap; }
.good { color: var(--good); } .warn { color: var(--warn); } .bad { color: var(--bad); }
.bar { background: var(--border); border-radius: 4px; height: 12px; flex: 1; overflow: hidden; }
.bar-fill { height: 100%; border-radius: 4px; }
.bar-fill.good { background: var(--good); } .bar-fill.warn { background: var(--amber); } .bar-fill.bad { background: var(--bad); }
.callout { display: flex; gap: 10px; align-items: flex-start; padding: 10px 14px; border-radius: 8px; border-left: 4px solid var(--muted); background: var(--surface-muted); color: var(--body); }
.callout-icon { flex: none; display: inline-flex; margin-top: 1px; }
.callout-icon .icon { width: 20px; height: 20px; }
.callout.good { background: var(--good-soft); border-left-color: var(--good); }
.callout.warn { background: var(--warn-soft); border-left-color: var(--amber); }
.callout.bad { background: var(--bad-soft); border-left-color: var(--bad); }
.empty { color: var(--muted); font-style: italic; }
.health-wrap { display: flex; gap: var(--space-5); align-items: flex-start; flex-wrap: wrap; }
.gauge { width: 160px; height: 160px; flex: none; }
.gauge-arc.good { stroke: var(--accent); } .gauge-arc.warn { stroke: var(--amber); } .gauge-arc.bad { stroke: var(--bad); }
.gauge-text { font-size: 30px; font-weight: 700; fill: var(--ink); }
.gauge-sub { font-size: 12px; fill: var(--muted); }
.health-areas { flex: 1; min-width: 280px; }
.area-row { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
.area-label { width: 130px; font-weight: 600; color: var(--ink); }
.area-score { width: 52px; text-align: right; font-variant-numeric: tabular-nums; color: var(--ink); }
.area-notes { width: 100%; color: var(--muted); font-size: 13px; }
.sev { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
.sev.critical { background: var(--bad-soft); color: var(--bad); } .sev.high { background: var(--warn-soft); color: var(--warn); }
.sev.moderate { background: var(--amber-soft); color: var(--warn); } .sev.low { background: #dbeafe; color: #1e40af; }
.sev.info { background: var(--surface-muted); color: var(--muted); }
canvas { max-width: 100%; height: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--card); display: block; margin-bottom: var(--space-4); }
footer { color: var(--muted); font-size: 13px; border-top: 1px solid var(--border); padding-top: var(--space-3); }
@media (max-width: 640px) {
  body { padding: var(--space-4); }
  section.card { padding: var(--space-4); }
  .area-label { width: 110px; }
  .gauge { width: 132px; height: 132px; }
}
`;

// Contributors bar chart: teal bars, amber for the top contributor.
// Colours are read from the CSS variables so the chart follows the
// active (light/dark) theme; the fallbacks match the light theme.
const CHART_JS = `
(function () {
  var data = window.__contributors || [];
  var canvas = document.getElementById('contributors-chart');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx || data.length === 0) return;
  var cs = getComputedStyle(document.documentElement);
  function cssVar(name, fallback) {
    var v = (cs.getPropertyValue(name) || '').trim();
    return v || fallback;
  }
  var ink = cssVar('--ink', '#0f172a');
  var muted = cssVar('--muted', '#64748b');
  var teal = cssVar('--accent', '#14b8a6');
  var amber = cssVar('--amber', '#f59e0b');
  var max = Math.max.apply(null, data.map(function (d) { return d.commits; }));
  var pad = { left: 96, right: 40, top: 12, bottom: 24 };
  var w = canvas.width - pad.left - pad.right;
  var rowH = (canvas.height - pad.top - pad.bottom) / data.length;
  var barH = Math.min(18, rowH * 0.6);
  ctx.font = '12px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  data.forEach(function (d, i) {
    var y = pad.top + i * rowH + rowH / 2;
    ctx.fillStyle = ink;
    ctx.textAlign = 'right';
    ctx.fillText(String(d.login).slice(0, 14), pad.left - 8, y);
    var bw = max > 0 ? (d.commits / max) * w : 0;
    ctx.fillStyle = i === 0 ? amber : teal;
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(pad.left, y - barH / 2, Math.max(bw, 2), barH, 4);
      ctx.fill();
    } else {
      ctx.fillRect(pad.left, y - barH / 2, Math.max(bw, 2), barH);
    }
    ctx.fillStyle = muted;
    ctx.textAlign = 'left';
    ctx.fillText(String(d.commits), pad.left + bw + 6, y);
  });
})();
`;

/** Render the full dashboard as one self-contained HTML document. */
export function renderDashboard(data: DashboardData): string {
  const generatedAt = data.generatedAt ?? new Date().toISOString();
  const version = data.version ?? packageVersion();
  const repo = data.repo;
  const description = repo.description
    ? `<p class="repo-desc">${escapeHtml(repo.description)}</p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dashboard — ${escapeHtml(repo.fullName)}</title>
<style>${CSS}</style>
</head>
<body>
<header>
${LOGO_MARK}
<div class="header-text">
<h1>${escapeHtml(repo.fullName)}</h1>
${description}
<p class="meta">Default branch: ${escapeHtml(repo.defaultBranch)} &middot; Open issues: ${repo.openIssues} &middot; Generated ${escapeHtml(generatedAt)}</p>
</div>
</header>
${healthSection(data.health)}
${contributorsSection(data.contributors)}
${staleSection(data.stale)}
${prsSection(data.recentMergedPRs)}
${data.audit && data.outdated ? auditSection(data.audit, data.outdated) : ''}
<footer>Generated by maintainer-kit v${escapeHtml(version)} &middot; ${escapeHtml(generatedAt)}</footer>
<script>${CHART_JS}</script>
</body>
</html>`;
}
