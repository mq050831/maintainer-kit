// Static HTML dashboard for a repo: health score, contributors, stale
// items, recent merged PRs, and the dependency audit in one file.
//
// renderDashboard() is pure (no network) — the CLI fetches the inputs
// and passes them in. The output is a single self-contained HTML
// document: inline CSS and inline JS only, no external requests, no
// fonts, no CDN. Every user-derived string (repo names, titles,
// logins) is HTML-escaped, and JSON embedded in the inline <script>
// is escaped so a hostile login or title can never break out of it.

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
    ? `<p class="callout bad">⚠️ Bus factor risk: the top contributor wrote ${Math.round(health.topContributorShare * 100)}% of counted commits.</p>`
    : '';
  return `<section>
    <h2>Health score</h2>
    <div class="health-wrap">
      <svg class="gauge" viewBox="0 0 120 120" role="img" aria-label="Health score ${health.score} out of 100">
        <circle cx="60" cy="60" r="52" fill="none" stroke="#e5e7eb" stroke-width="12" />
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
  return `<section>
    <h2>Top contributors (${contributors.length})</h2>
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
  return `<section>
    <h2>Stale items</h2>
    ${table('Stale issues', stale.issues, stale.daysIssue)}
    ${table('Stale pull requests', stale.prs, stale.daysPR)}
  </section>`;
}

function prsSection(prs: GhPull[]): string {
  if (prs.length === 0) {
    return `<section><h2>Recent merged PRs</h2><p class="empty">No merged PRs in this window.</p></section>`;
  }
  const rows = prs
    .map(
      (pr) =>
        `<tr><td>#${pr.number}</td><td>${escapeHtml(pr.title)}</td><td>${escapeHtml(pr.user.login)}</td><td>${escapeHtml((pr.merged_at ?? '').slice(0, 10))}</td><td>+${pr.additions}/−${pr.deletions}</td></tr>`,
    )
    .join('\n');
  return `<section>
    <h2>Recent merged PRs (${prs.length})</h2>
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
  return `<section>
    <h2>Dependency audit</h2>
    <p class="callout ${tone}">${audit.total === 0 && outdated.count === 0 ? 'Clean: no vulnerabilities and no outdated packages.' : 'See counts below.'}</p>
    ${counts}
    ${vulnList}
    ${majorList}
  </section>`;
}

const CSS = `
body { font-family: system-ui, -apple-system, sans-serif; max-width: 900px; margin: 0 auto; padding: 24px; color: #111827; background: #fff; line-height: 1.5; }
header { border-bottom: 2px solid #e5e7eb; margin-bottom: 24px; padding-bottom: 12px; }
h1 { font-size: 28px; margin: 0 0 4px; }
h2 { font-size: 20px; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; }
h3 { font-size: 16px; margin: 16px 0 8px; }
.meta { color: #6b7280; font-size: 14px; }
section { margin-bottom: 32px; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { border: 1px solid #e5e7eb; padding: 6px 10px; text-align: left; }
th { background: #f9fafb; }
.good { color: #15803d; } .warn { color: #b45309; } .bad { color: #b91c1c; }
.bar { background: #e5e7eb; border-radius: 4px; height: 12px; flex: 1; overflow: hidden; }
.bar-fill { height: 100%; border-radius: 4px; }
.bar-fill.good { background: #16a34a; } .bar-fill.warn { background: #d97706; } .bar-fill.bad { background: #dc2626; }
.callout { padding: 10px 14px; border-radius: 6px; }
.callout.good { background: #dcfce7; } .callout.warn { background: #fef3c7; } .callout.bad { background: #fee2e2; }
.empty { color: #6b7280; font-style: italic; }
.health-wrap { display: flex; gap: 24px; align-items: flex-start; flex-wrap: wrap; }
.gauge { width: 160px; height: 160px; flex: none; }
.gauge-arc.good { stroke: #16a34a; } .gauge-arc.warn { stroke: #d97706; } .gauge-arc.bad { stroke: #dc2626; }
.gauge-text { font-size: 30px; font-weight: 700; fill: #111827; }
.gauge-sub { font-size: 12px; fill: #6b7280; }
.health-areas { flex: 1; min-width: 280px; }
.area-row { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
.area-label { width: 130px; font-weight: 600; }
.area-score { width: 52px; text-align: right; font-variant-numeric: tabular-nums; }
.area-notes { width: 100%; color: #6b7280; font-size: 13px; }
.sev { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
.sev.critical { background: #fee2e2; color: #991b1b; } .sev.high { background: #ffedd5; color: #9a3412; }
.sev.moderate { background: #fef9c3; color: #854d0e; } .sev.low { background: #dbeafe; color: #1e40af; }
.sev.info { background: #e5e7eb; color: #374151; }
canvas { max-width: 100%; border: 1px solid #e5e7eb; border-radius: 6px; }
footer { color: #6b7280; font-size: 13px; border-top: 1px solid #e5e7eb; padding-top: 12px; }
`;

const CHART_JS = `
(function () {
  var data = window.__contributors || [];
  var canvas = document.getElementById('contributors-chart');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx || data.length === 0) return;
  var max = Math.max.apply(null, data.map(function (d) { return d.commits; }));
  var pad = { left: 90, right: 16, top: 12, bottom: 24 };
  var w = canvas.width - pad.left - pad.right;
  var rowH = (canvas.height - pad.top - pad.bottom) / data.length;
  var barH = Math.min(18, rowH * 0.6);
  ctx.font = '12px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  data.forEach(function (d, i) {
    var y = pad.top + i * rowH + rowH / 2;
    ctx.fillStyle = '#111827';
    ctx.textAlign = 'right';
    ctx.fillText(String(d.login).slice(0, 14), pad.left - 8, y);
    var bw = max > 0 ? (d.commits / max) * w : 0;
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(pad.left, y - barH / 2, bw, barH);
    ctx.fillStyle = '#374151';
    ctx.textAlign = 'left';
    ctx.fillText(String(d.commits), pad.left + bw + 6, y);
  });
})();
`;

/** Render the full dashboard as one self-contained HTML document. */
export function renderDashboard(data: DashboardData): string {
  const generatedAt = data.generatedAt ?? new Date().toISOString();
  const repo = data.repo;
  const description = repo.description
    ? `<p>${escapeHtml(repo.description)}</p>`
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
<h1>${escapeHtml(repo.fullName)}</h1>
${description}
<p class="meta">Default branch: ${escapeHtml(repo.defaultBranch)} &middot; Open issues: ${repo.openIssues} &middot; Generated ${escapeHtml(generatedAt)}</p>
</header>
${healthSection(data.health)}
${contributorsSection(data.contributors)}
${staleSection(data.stale)}
${prsSection(data.recentMergedPRs)}
${data.audit && data.outdated ? auditSection(data.audit, data.outdated) : ''}
<footer>Generated by maintainer-kit.</footer>
<script>${CHART_JS}</script>
</body>
</html>`;
}
