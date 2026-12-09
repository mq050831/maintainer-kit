import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseAudit, parseOutdated } from './audit.js';
import { contributorRows, buildTrendData, packageVersion, renderDashboard, type DashboardData } from './dashboard.js';
import { scoreHealth, type HealthInputs } from './health.js';

function healthInputs(overrides: Partial<HealthInputs> = {}): HealthInputs {
  return {
    hasReadme: true,
    hasLicense: true,
    licenseSpdx: 'MIT',
    hasContributing: true,
    hasCodeOfConduct: true,
    ciWorkflows: ['ci.yml', 'release.yml'],
    hasIssueTemplates: true,
    hasPrTemplate: true,
    openIssues: 2,
    closedIssues: 8,
    openPRs: 1,
    closedPRs: 4,
    staleIssues: 0,
    stalePRs: 0,
    contributorCommitCounts: [50, 30, 20],
    medianFirstResponseHours: 3,
    ...overrides,
  };
}

function data(overrides: Partial<DashboardData> = {}): DashboardData {
  return {
    repo: {
      name: 'demo',
      fullName: 'octo/demo',
      description: 'A demo repo',
      defaultBranch: 'main',
      openIssues: 3,
    },
    generatedAt: '2026-12-08T12:00:00Z',
    health: scoreHealth(healthInputs()),
    stale: {
      issues: [{ number: 9, title: 'Old bug', daysStale: 95 }],
      prs: [],
      daysIssue: 90,
      daysPR: 30,
    },
    contributors: [
      { login: 'alice', commits: 50, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-12-01T00:00:00Z' },
      { login: 'bob', commits: 30, firstSeen: '2026-02-01T00:00:00Z', lastSeen: '2026-11-01T00:00:00Z' },
    ],
    recentMergedPRs: [
      {
        number: 42,
        title: 'Add the widget',
        body: null,
        user: { login: 'alice' },
        labels: [],
        additions: 120,
        deletions: 10,
        changed_files: 3,
        merged_at: '2026-12-07T10:00:00Z',
        updated_at: '2026-12-07T10:00:00Z',
        state: 'closed',
      },
    ],
    audit: parseAudit({
      vulnerabilities: {
        lodash: {
          severity: 'high',
          title: 'Prototype pollution',
          via: [{ title: 'Prototype pollution', url: 'https://github.com/advisories/GHSA-123', range: '<4.17.21', severity: 'high' }],
          fixAvailable: { name: 'lodash', version: '4.17.21', isSemVerMajor: false },
        },
      },
    }),
    outdated: parseOutdated({ typescript: { current: '4.0.0', wanted: '4.9.0', latest: '5.9.0' } }),
    prCounts: { alice: 3, bob: 1 },
    reviewers: [{ login: 'carol', reviews: 5 }],
    labels: [{ name: 'bug', color: 'd73a4a', count: 4 }],
    achievements: [
      { login: 'alice', achievements: [{ id: 'first-pr', name: 'First PR', description: 'Merged a first pull request.', icon: '★' }] },
    ],
    ...overrides,
  };
}

/** A 1x1 transparent PNG, used as a fixture icon. */
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Build a temp assets dir holding a logo and every section icon. */
function fixtureAssets(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mk-dash-assets-'));
  mkdirSync(join(dir, 'icons'), { recursive: true });
  writeFileSync(join(dir, 'logo.png'), ONE_PX_PNG);
  for (const name of ['health', 'contributors', 'stale', 'prs', 'activity', 'labels', 'reviewers', 'dashboard', 'achievements', 'trends']) {
    writeFileSync(join(dir, 'icons', `${name}.png`), ONE_PX_PNG);
  }
  return dir;
}

test('renders a full HTML document with inline CSS/JS and no external requests', () => {
  const html = renderDashboard(data());
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<\/html>\s*$/);
  assert.match(html, /<style>/);
  assert.match(html, /<script>/);
  assert.doesNotMatch(html, /https?:\/\//, 'no external URLs (fonts, CDN, links)');
  assert.doesNotMatch(html, /<link\b/);
  assert.doesNotMatch(html, /src="http/);
});

test('no SVG anywhere in the generated HTML', () => {
  const html = renderDashboard(data());
  assert.doesNotMatch(html, /<svg/i, 'no svg elements');
  assert.doesNotMatch(html, /\.svg/i, 'no .svg references');
  assert.doesNotMatch(html, /data:image\/svg/i, 'no SVG data URIs');
  assert.doesNotMatch(html, /xmlns/i, 'no SVG namespace leftovers');
});

test('health gauge renders the score as a CSS conic-gradient (no SVG)', () => {
  const html = renderDashboard(data());
  const score = scoreHealth(healthInputs()).score;
  assert.ok(html.includes(`>${score}<`), 'gauge shows the numeric score');
  assert.match(html, /class="gauge tone-/, 'gauge carries its tone class');
  assert.ok(html.includes(`style="--gpct:${score}"`), 'gauge percentage set inline');
  assert.match(html, /background: conic-gradient\(var\(--gauge-color\) calc\(var\(--gpct\) \* 1%\), var\(--border\) 0deg\)/, 'gauge is a conic-gradient');
  assert.ok(html.includes(`Health score ${score} out of 100`), 'accessible gauge label');
  assert.match(html, /Documentation/);
  assert.match(html, /Automation/);
  assert.match(html, /Responsiveness/);
  assert.match(html, /Community/);
});

test('all sections present with empty inputs (no crash)', () => {
  const html = renderDashboard(data({
    health: scoreHealth(healthInputs({
      hasReadme: false, hasLicense: false, hasContributing: false, hasCodeOfConduct: false,
      ciWorkflows: [], hasIssueTemplates: false, hasPrTemplate: false,
      openIssues: 0, closedIssues: 0, openPRs: 0, closedPRs: 0,
      staleIssues: 0, stalePRs: 0, contributorCommitCounts: [], medianFirstResponseHours: null,
    })),
    stale: { issues: [], prs: [], daysIssue: 90, daysPR: 30 },
    contributors: [],
    recentMergedPRs: [],
    audit: parseAudit({}),
    outdated: parseOutdated({}),
    prCounts: {},
    reviewers: [],
    labels: [],
    achievements: [],
  }));
  assert.match(html, /Health score/);
  assert.match(html, /Top contributors \(0\)/);
  assert.match(html, /No commits in this window/);
  assert.match(html, /Stale items/);
  assert.match(html, /No items stale for 90\+ days/);
  assert.match(html, /No merged PRs in this window/);
  assert.match(html, /Dependency audit/);
  assert.match(html, /Clean: no vulnerabilities/);
  assert.match(html, /No achievements earned in this window/);
  assert.match(html, /No reviews on the recent merged PRs/);
  assert.match(html, /No labels on open issues or PRs/);
});

test('a malicious PR title is escaped and cannot break out of the HTML', () => {
  const evil = '<script>alert(1)</script>';
  const html = renderDashboard(data({
    recentMergedPRs: [{
      number: 1,
      title: evil,
      body: null,
      user: { login: 'mallory' },
      labels: [],
      additions: 1,
      deletions: 0,
      changed_files: 1,
      merged_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
      state: 'closed',
    }],
  }));
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/, 'raw script tag must not appear');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'title is HTML-escaped');
});

test('a malicious contributor login cannot break out of the embedded chart JSON', () => {
  const evil = 'x</script><script>alert(1)';
  const html = renderDashboard(data({
    contributors: [
      { login: evil, commits: 5, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-12-01T00:00:00Z' },
    ],
  }));
  assert.doesNotMatch(html, /<\/script><script>alert\(1\)/, 'no script breakout via JSON');
  // The embedded JSON payload escapes < as \u003c.
  assert.ok(html.includes('\\u003c/script\\u003e'), 'login escaped in the embedded JSON');
});

test('contributors chart data is embedded as JSON for the canvas', () => {
  const html = renderDashboard(data());
  assert.match(html, /<canvas id="contributors-chart"/);
  assert.ok(html.includes('window.__dashboardData'), 'data payload assigned to a global');
  assert.ok(html.includes('"login":"alice"'), 'alice in chart JSON');
  assert.ok(html.includes('"commits":50'), 'commit counts in chart JSON');
  assert.ok(html.includes('"prs":3'), 'PR counts in chart JSON');
  assert.ok(html.includes('"score":'), 'scores in chart JSON');
  assert.ok(html.includes('getContext'), 'inline JS draws the chart');
});

test('stale lists cap at 25 rows per group with a "more" note', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ number: i + 1, title: `Old ${i + 1}`, daysStale: 100 + i }));
  const html = renderDashboard(data({
    stale: { issues: many, prs: many, daysIssue: 90, daysPR: 30 },
  }));
  assert.ok(html.includes('Stale issues (30)'), 'full count still shown in the heading');
  assert.ok(html.includes('And 5 more stale issues.'), 'overflow noted for issues');
  assert.ok(html.includes('And 5 more stale pull requests.'), 'overflow noted for PRs');
  assert.doesNotMatch(html, /Old 30/, 'rows past the cap are not rendered');
  assert.ok(html.includes('"staleTotals":{"issues":30,"prs":30}'), 'payload carries the true totals');
});

test('stale and PR tables list their rows', () => {
  const html = renderDashboard(data());
  assert.match(html, /#9/);
  assert.match(html, /Old bug/);
  assert.match(html, /95d/);
  assert.match(html, /#42/);
  assert.match(html, /Add the widget/);
  assert.match(html, /\+120\/−10/);
});

test('audit summary shows counts, top vulnerabilities, and major updates', () => {
  const html = renderDashboard(data());
  assert.match(html, /Vulnerabilities: <strong>1<\/strong>/);
  assert.match(html, /critical 0, high 1/);
  assert.match(html, /Prototype pollution/);
  assert.match(html, /Major updates available/);
  assert.match(html, /typescript/);
  assert.match(html, /<td>4\.0\.0<\/td><td>4\.9\.0<\/td><td>5\.9\.0<\/td>/);
});

test('repo header shows the full name, description, branch, and open issues', () => {
  const html = renderDashboard(data());
  assert.match(html, /<h1>octo\/demo<\/h1>/);
  assert.match(html, /A demo repo/);
  assert.match(html, /Default branch: main/);
  assert.match(html, /Open issues: 3/);
  assert.match(html, /Generated 2026-12-08T12:00:00Z/);
});

test('header carries the PNG logo (or a letter tile when it is missing)', () => {
  const dir = fixtureAssets();
  try {
    const html = renderDashboard(data(), { assetsDir: dir });
    assert.match(html, /class="logo-img"/, 'logo element present');
    assert.match(html, /alt="maintainer-kit logo"/);
    assert.match(html, /<header class="hero">[\s\S]*<h1>octo\/demo<\/h1>/, 'logo sits in the header');
    assert.ok(html.includes('src="data:image/png;base64,'), 'logo is an embedded PNG');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Missing assets: a plain CSS tile, never SVG or an external file.
  const empty = mkdtempSync(join(tmpdir(), 'mk-dash-empty-'));
  try {
    const html = renderDashboard(data(), { assetsDir: empty });
    assert.match(html, /class="icon-tile logo-img"/, 'logo falls back to a tile');
    assert.doesNotMatch(html, /<svg/i);
    assert.doesNotMatch(html, /src="http/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('every section heading carries a PNG icon (or a letter tile), never SVG', () => {
  const dir = fixtureAssets();
  try {
    const html = renderDashboard(data(), { assetsDir: dir });
    const headings = html.match(/<h2><span class="section-icon">([\s\S]*?)<\/span>/g);
    assert.ok(headings, 'section headings with icons exist');
    assert.ok(headings.length >= 8, `expected 8+ icon headings, got ${headings.length}`);
    for (const h of headings) {
      assert.match(h, /<img class="section-icon-img" src="data:image\/png;base64,/, 'icon is an embedded PNG');
    }
    assert.match(html, /alt="Health score"/);
    assert.match(html, /alt="Top contributors \(2\)"/);
    assert.match(html, /alt="Stale items"/);
    assert.match(html, /alt="Recent merged PRs \(1\)"/);
    assert.match(html, /alt="Dependency audit"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('contributors icon falls back to achievements.png when contributors.png is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-dash-cfb-'));
  try {
    mkdirSync(join(dir, 'icons'), { recursive: true });
    writeFileSync(join(dir, 'icons', 'achievements.png'), ONE_PX_PNG);
    const html = renderDashboard(data(), { assetsDir: dir });
    // The contributors heading still gets an embedded PNG (from
    // achievements.png) instead of a fallback tile.
    const heading = html.match(/<h2><span class="section-icon">([\s\S]*?)<\/span>Top contributors/);
    assert.ok(heading, 'contributors heading present');
    assert.match(heading[1], /<img class="section-icon-img" src="data:image\/png;base64,/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('design system: light and dark theme CSS variables, colourful mesh backdrop, glass cards', () => {
  const html = renderDashboard(data());
  // Light theme (default).
  assert.ok(html.includes('--bg: #f8fafc'), 'light background');
  assert.ok(html.includes('--card: #ffffff'), 'light cards');
  assert.ok(html.includes('--ink: #0f172a'), 'navy headings');
  assert.ok(html.includes('--accent: #14b8a6'), 'teal accent');
  assert.ok(html.includes('--amber: #f59e0b'), 'amber highlight');
  // Dark theme is driven by html[data-theme="dark"] (theme toggle).
  assert.match(html, /html\[data-theme="dark"\] \{/);
  assert.ok(html.includes('--bg: #0b1120'), 'dark background');
  assert.ok(html.includes('--card: #1e293b'), 'dark cards');
  assert.ok(html.includes('--ink: #f1f5f9'), 'dark text');
  // Liquid Glass: the page background is a rich, colourful mesh, not a
  // flat colour — teal, amber, violet, sky and pink glows over a tint.
  assert.match(html, /--mesh: radial-gradient\(/, 'mesh backdrop variable');
  const mesh = html.match(/--mesh: ([^;]+);/)?.[1] ?? '';
  assert.ok((mesh.match(/radial-gradient/g) ?? []).length >= 4, 'mesh has several colour glows');
  assert.match(mesh, /rgba\(94, 234, 212/, 'mesh has a teal glow');
  assert.match(mesh, /rgba\(167, 139, 250/, 'mesh has a violet glow');
  assert.ok(html.includes('background-image: var(--mesh)'), 'body uses the mesh');
  // Cards are frosted glass: translucent, blurred, specular highlight.
  assert.ok(html.includes('--glass-bg: rgba(255, 255, 255, 0.58)'), 'light glass surface');
  assert.ok(html.includes('--glass-blur: blur(20px) saturate(170%)'), 'glass blur + saturate');
  assert.match(html, /section\.card \{[^}]*backdrop-filter: var\(--glass-blur\)/, 'cards blur the backdrop');
  assert.match(html, /section\.card \{[^}]*border-radius: var\(--radius\)/, 'cards use the design radius');
  assert.match(html, /section\.card \{[^}]*box-shadow: inset 0 1px 0 var\(--glass-specular\)/, 'cards have a specular top edge');
  assert.ok(html.includes('--radius: 20px'), 'large glass corner radius');
  // Gradient header + accent bar.
  assert.match(html, /header\.hero \{[^}]*background: linear-gradient\(135deg/, 'glass hero');
  assert.match(html, /\.accent-bar \{[^}]*background: linear-gradient\(90deg, #14b8a6/, 'gradient accent bar under the header');
  assert.ok(html.includes('<div class="accent-bar"'), 'accent bar rendered');
});

test('Liquid Glass motion: panel fade/slide, hover lift, theme cross-fade, reduced motion', () => {
  const html = renderDashboard(data());
  assert.match(html, /@keyframes panel-in \{ from \{ opacity: 0; transform: translateY\(10px\); \} to \{ opacity: 1; transform: translateY\(0\); \} \}/, 'tab panels fade/slide in');
  assert.match(html, /\.panel\.active \{[^}]*animation: panel-in 0\.35s ease both/, 'active panel animates');
  assert.match(html, /section\.card:hover \{[^}]*transform: translateY\(-2px\)/, 'cards lift on hover');
  assert.match(html, /\.btn:hover \{[^}]*transform: translateY\(-1px\)/, 'buttons lift on hover');
  assert.match(html, /\.btn:active \{[^}]*transform: translateY\(0\) scale\(0\.97\)/, 'buttons press down');
  assert.match(html, /\.tab\.active \{[^}]*background: linear-gradient\(135deg, #14b8a6, #0d9488\)/, 'active tab is a teal glass pill');
  // Theme toggle cross-fades surfaces instead of snapping.
  assert.match(html, /transition: background-color 0\.35s ease, color 0\.35s ease, border-color 0\.35s ease/, 'theme colours transition');
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{/, 'reduced-motion disables animation');
});

test('empty states are icon panels with friendly copy', () => {
  const html = renderDashboard(data({
    health: scoreHealth(healthInputs({
      hasReadme: false, hasLicense: false, hasContributing: false, hasCodeOfConduct: false,
      ciWorkflows: [], hasIssueTemplates: false, hasPrTemplate: false,
      openIssues: 0, closedIssues: 0, openPRs: 0, closedPRs: 0,
      staleIssues: 0, stalePRs: 0, contributorCommitCounts: [], medianFirstResponseHours: null,
    })),
    stale: { issues: [], prs: [], daysIssue: 90, daysPR: 30 },
    contributors: [],
    recentMergedPRs: [],
    audit: parseAudit({}),
    outdated: parseOutdated({}),
    prCounts: {},
    reviewers: [],
    labels: [],
    achievements: [],
  }));
  assert.match(html, /<div class="empty-state">/, 'empty states use the panel markup');
  assert.match(html, /class="empty-state-icon"/, 'empty states carry an icon');
  assert.match(html, /No items stale for 90\+ days\. Nice work!/, 'stale empty state is friendly');
  assert.match(html, /No commits in this window\./);
  assert.match(html, /No merged PRs in this window\./);
  assert.match(html, /No vulnerabilities found\./);
  assert.match(html, /No achievements earned in this window yet\./);
  assert.match(html, /No reviews on the recent merged PRs\./);
  assert.match(html, /No labels on open issues or PRs\./);
});

test('health gauge uses the palette: teal good, amber warn, red bad', () => {
  const html = renderDashboard(data());
  assert.match(html, /\.gauge\.tone-good \{ --gauge-color: var\(--accent\); \}/);
  assert.match(html, /\.gauge\.tone-warn \{ --gauge-color: var\(--amber\); \}/);
  assert.match(html, /\.gauge\.tone-bad \{ --gauge-color: var\(--bad\); \}/);
});

test('contributors chart reads teal/amber from the CSS variables (top bar amber)', () => {
  const html = renderDashboard(data());
  assert.ok(html.includes("cssVar('--accent', '#14b8a6')"), 'bars are teal');
  assert.ok(html.includes("cssVar('--amber', '#f59e0b')"), 'top contributor bar is amber');
  assert.ok(html.includes('i === 0 ? amber : teal'), 'first bar highlighted');
});

test('no emoji anywhere in the HTML output', () => {
  const html = renderDashboard(data({
    health: scoreHealth(healthInputs({ contributorCommitCounts: [95, 5] })),
  }));
  assert.doesNotMatch(html, /⚠️/, 'bus-factor callout uses a CSS dot, not emoji');
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u, 'no emoji pictographs');
  assert.match(html, /Bus factor risk/, 'callout text still present');
});

test('no external URLs in src/href/link attributes or CSS', () => {
  const html = renderDashboard(data());
  assert.doesNotMatch(html, /src="https?:/);
  assert.doesNotMatch(html, /href="https?:/);
  assert.doesNotMatch(html, /<link\b/);
  assert.doesNotMatch(html, /url\(https?:/);
  assert.doesNotMatch(html, /@import/);
});

test('footer contains the package version and the generation timestamp', () => {
  const version = packageVersion();
  assert.notEqual(version, 'unknown', 'version is read from package.json');
  const html = renderDashboard(data());
  assert.ok(html.includes(`Generated by maintainer-kit v${version}`), 'footer names the version');
  assert.ok(html.includes('2026-12-08T12:00:00Z'), 'footer carries the timestamp');
  assert.match(html, /<footer>Generated by maintainer-kit v[\d.]+ on 2026-12-08T12:00:00Z<\/footer>/);
});

test('an explicit version override is used in the footer', () => {
  const html = renderDashboard(data({ version: '9.9.9' }));
  assert.match(html, /Generated by maintainer-kit v9\.9\.9/);
});

test('merged PRs without diff stats show a dash, never +undefined', () => {
  const html = renderDashboard(data({
    recentMergedPRs: [{
      number: 7,
      title: 'No stats from the list endpoint',
      body: null,
      user: { login: 'gaearon' },
      labels: [],
      additions: undefined as unknown as number,
      deletions: undefined as unknown as number,
      changed_files: 0,
      merged_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
      state: 'closed',
    }],
  }));
  assert.doesNotMatch(html, /undefined/);
  assert.match(html, /<td>—<\/td>/);
});

// --- Interactive controls -------------------------------------------------

test('all working controls are present with stable ids', () => {
  const html = renderDashboard(data());
  for (const id of [
    'theme-toggle',
    'export-json', 'print-btn', 'copy-summary', 'copy-status',
    'tab-overview', 'tab-contributors', 'tab-stale', 'tab-prs', 'tab-activity',
    'panel-overview', 'panel-contributors', 'panel-stale', 'panel-prs', 'panel-activity',
    'sort-commits', 'sort-prs', 'sort-score',
    'filter-all', 'filter-issues', 'filter-prs',
    'contributors-chart', 'labels-chart',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `control ${id} present`);
  }
  for (const key of ['health', 'contributors', 'stale', 'prs', 'activity', 'reviewers', 'labels', 'achievements', 'quick-actions', 'audit']) {
    assert.ok(html.includes(`id="collapse-${key}"`), `collapse button for ${key} present`);
  }
});

test('print CSS hides controls and expands all sections', () => {
  const html = renderDashboard(data());
  assert.match(html, /@media print \{/);
  assert.ok(html.includes('.toolbar, .tabs, .collapse-btn, #theme-toggle { display: none'), 'controls hidden in print');
  assert.ok(html.includes('.panel { display: block !important; }'), 'all panels shown in print');
  assert.ok(html.includes('section.card.collapsed .card-body { display: block !important; }'), 'collapsed cards expand in print');
});

test('inline JS wires theme toggle, tabs, filters, sort, collapse, export, print, copy', () => {
  const html = renderDashboard(data());
  assert.ok(html.includes("localStorage.setItem('mk-dashboard-theme'"), 'theme choice persists');
  assert.ok(html.includes("window.print()"), 'print button calls window.print');
  assert.ok(html.includes("new Blob([JSON.stringify(data, null, 2)]"), 'export builds a JSON blob');
  assert.ok(html.includes("navigator.clipboard.writeText"), 'copy uses the clipboard API');
  assert.ok(html.includes("document.execCommand('copy')"), 'copy has a textarea fallback');
  assert.ok(html.includes("data-tab"), 'tabs carry data-tab');
  assert.ok(html.includes("data-filter"), 'filters carry data-filter');
  assert.ok(html.includes("data-sort"), 'sort buttons carry data-sort');
  assert.ok(html.includes("classList.toggle('collapsed'"), 'collapse toggles the card');
});

test('enriched sections: activity timeline, top reviewers, label chart, achievements, quick actions', () => {
  const html = renderDashboard(data());
  assert.match(html, /Activity timeline/);
  assert.ok(html.includes('#42 Add the widget'), 'timeline lists the merged PR');
  assert.ok(html.includes('2026-12-07'), 'timeline shows the merge date');
  assert.match(html, /Top reviewers/);
  assert.ok(html.includes('carol'), 'reviewer listed');
  assert.match(html, /Label distribution/);
  assert.match(html, /<canvas id="labels-chart"/);
  assert.ok(html.includes('"name":"bug"'), 'label data embedded');
  assert.match(html, /Achievements preview/);
  assert.ok(html.includes('First PR'), 'badge shown');
  assert.match(html, /Quick actions/);
  assert.ok(html.includes('maintainer-kit health octo/demo'), 'health command listed');
  assert.ok(html.includes('maintainer-kit dashboard octo/demo --out dashboard.html'), 'dashboard command listed');
});

test('contributorRows merges commits, PRs, reviews into a leaderboard score', () => {
  const rows = contributorRows(
    [
      { login: 'alice', commits: 50, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-12-01T00:00:00Z' },
      { login: 'bob', commits: 30, firstSeen: '2026-02-01T00:00:00Z', lastSeen: '2026-11-01T00:00:00Z' },
    ],
    { alice: 3, bob: 1 },
    [{ login: 'alice', reviews: 2 }],
  );
  assert.equal(rows[0].prs, 3);
  assert.equal(rows[0].reviews, 2);
  assert.equal(rows[0].score, 50 * 1 + 3 * 5 + 2 * 2, 'score = commits + 5/PR + 2/review');
  assert.equal(rows[1].score, 30 * 1 + 1 * 5 + 0);
});

// --- Trends ---------------------------------------------------------------

test('trends section renders only when trend data is present', () => {
  const withTrends = renderDashboard(data({
    trends: {
      weeks: [
        { week: '2026-11-23', commits: 5, prs: 2, issues: 1 },
        { week: '2026-11-30', commits: 8, prs: 3, issues: 0 },
      ],
    },
  }));
  assert.match(withTrends, /Trends/);
  assert.ok(withTrends.includes('id="card-trends"'), 'trends card present');
  assert.ok(withTrends.includes('id="trends-chart"'), 'trends canvas present');
  assert.ok(withTrends.includes('id="collapse-trends"'), 'trends collapse button present');
  assert.ok(withTrends.includes('Commits'), 'legend names commits');
  assert.ok(withTrends.includes('Merged PRs'), 'legend names merged PRs');
  assert.ok(withTrends.includes('Issues opened'), 'legend names issues opened');
  assert.ok(withTrends.includes('"week":"2026-11-23"'), 'trend data embedded for the chart JS');
  assert.ok(withTrends.includes('drawTrends'), 'trends chart JS present');

  const withoutTrends = renderDashboard(data());
  assert.ok(!withoutTrends.includes('id="card-trends"'), 'no trends card without data');
  assert.ok(!withoutTrends.includes('id="trends-chart"'), 'no trends canvas without data');
  assert.ok(!withoutTrends.includes('id="collapse-trends"'), 'no trends collapse button without data');

  const emptyTrends = renderDashboard(data({ trends: { weeks: [] } }));
  assert.ok(!emptyTrends.includes('id="card-trends"'), 'empty trend data also hides the section');
});

test('buildTrendData buckets commits, merged PRs, and opened issues by Monday week', () => {
  const commits = [
    { commit: { author: { name: 'a', date: '2026-12-02T10:00:00Z' } }, author: { login: 'a' } },
    { commit: { author: { name: 'a', date: '2026-12-03T10:00:00Z' } }, author: { login: 'a' } },
    { commit: { author: { name: 'b', date: '2026-11-25T10:00:00Z' } }, author: { login: 'b' } },
    { commit: { author: null }, author: null },
    { commit: { author: { name: 'c', date: 'not-a-date' } }, author: null },
    { commit: { author: { name: 'd', date: '2026-01-05T10:00:00Z' } }, author: null },
  ];
  const merged = [
    { number: 1, title: 'x', body: null, user: { login: 'a' }, labels: [], additions: 1, deletions: 0, changed_files: 1, merged_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', state: 'closed' },
    { number: 2, title: 'y', body: null, user: { login: 'a' }, labels: [], additions: 1, deletions: 0, changed_files: 1, merged_at: null, updated_at: '2026-12-01T10:00:00Z', state: 'closed' },
  ];
  const issues = [
    { number: 9, title: 'i', body: null, user: { login: 'a' }, labels: [], created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', comments: 0 },
    { number: 10, title: 'old', body: null, user: { login: 'a' }, labels: [], created_at: '2026-11-26T10:00:00Z', updated_at: '2026-11-26T10:00:00Z', comments: 0 },
  ];
  // 2026-12-08 is a Tuesday; 2 weeks cover Mon 2026-11-30 … Sun 2026-12-13.
  // The 2026-11-25 commit and 2026-11-26 issue belong to the week starting
  // Mon 2026-11-23, outside the window, so they are skipped.
  const trends = buildTrendData(commits, merged, issues, new Date('2026-12-08T12:00:00Z'), 2);
  assert.deepEqual(trends.weeks.map((w) => w.week), ['2026-11-30', '2026-12-07']);
  assert.deepEqual(trends.weeks[0], { week: '2026-11-30', commits: 2, prs: 1, issues: 1 });
  assert.deepEqual(trends.weeks[1], { week: '2026-12-07', commits: 0, prs: 0, issues: 0 });
});

test('buildTrendData defaults to 8 weeks and counts a Sunday in the Monday week', () => {
  const commits = [
    { commit: { author: { name: 'a', date: '2026-12-06T23:00:00Z' } }, author: { login: 'a' } },
  ];
  const trends = buildTrendData(commits, [], [], new Date('2026-12-08T12:00:00Z'));
  assert.equal(trends.weeks.length, 8);
  assert.equal(trends.weeks[6].week, '2026-11-30');
  assert.equal(trends.weeks[6].commits, 1, 'Sunday 2026-12-06 belongs to the week starting Mon 2026-11-30');
});

test('quick actions list the new commands, including stale --close', () => {
  const html = renderDashboard(data());
  assert.ok(html.includes('maintainer-kit trends octo/demo'), 'trends command listed');
  assert.ok(html.includes('maintainer-kit insights octo/demo'), 'insights command listed');
  assert.ok(html.includes('maintainer-kit stale octo/demo --close'), 'stale --close command listed');
  assert.ok(html.includes('maintainer-kit health octo/demo'), 'existing health command still listed');
  // compare needs a second repo and deps takes no positional arguments,
  // so neither can run as printed with one slug: they must not be listed.
  assert.ok(!html.includes('maintainer-kit compare octo/demo'), 'compare is not listed with a single repo');
  assert.ok(!html.includes('maintainer-kit deps octo/demo'), 'deps is not listed with a repo slug');
});

// --- Headless Chromium checks (CDP) ---------------------------------------
// The dashboard is interactive; static string tests cannot prove the
// controls work. These tests drive a real headless Chromium over the
// Chrome DevTools Protocol using only Node built-ins (the global
// WebSocket client + fetch): no Playwright/puppeteer dependency is
// added to the repo. They skip when no headless Chromium is installed
// (e.g. CI without a browser); point CHROME_HEADLESS_SHELL at a
// chrome-headless-shell (or full Chromium) binary to run them.

/** Locate a headless Chromium: env override, then the Playwright cache. */
function findHeadlessChrome(): string | null {
  const candidates: string[] = [];
  if (process.env.CHROME_HEADLESS_SHELL) candidates.push(process.env.CHROME_HEADLESS_SHELL);
  const cache = join(homedir(), '.cache', 'ms-playwright');
  try {
    // Prefer the headless shell (needs no X server) over full Chromium.
    const entries = readdirSync(cache).sort();
    for (const entry of entries) {
      if (entry.startsWith('chromium_headless_shell-')) {
        candidates.push(join(cache, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
      }
    }
    for (const entry of entries) {
      if (entry.startsWith('chromium-')) {
        candidates.push(join(cache, entry, 'chrome-linux', 'chrome'));
      }
    }
  } catch {
    // No Playwright cache — fall through to the env override only.
  }
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  // CDP wraps every call's payload one level deep: Runtime.evaluate
  // returns { result: { value }, exceptionDetails }, Page methods
  // return their own fields — hence the index signature.
  result?: {
    result?: { value?: unknown };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
    [key: string]: unknown;
  };
  error?: { message: string };
}

/** Minimal CDP client over a WebSocket: send/receive + event waits. */
class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: CdpMessage['result']) => void; reject: (e: Error) => void }>();
  private eventWaiters: Array<{ method: string; resolve: (params: unknown) => void }> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String((ev as MessageEvent).data)) as CdpMessage;
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        for (let i = this.eventWaiters.length - 1; i >= 0; i--) {
          if (this.eventWaiters[i].method === msg.method) {
            const [w] = this.eventWaiters.splice(i, 1);
            w.resolve(msg.params);
          }
        }
      }
    });
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<CdpMessage['result']> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method: string, timeoutMs = 20000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${method}`)), timeoutMs);
      this.eventWaiters.push({
        method,
        resolve: (p) => {
          clearTimeout(timer);
          resolve(p);
        },
      });
    });
  }

  async evaluate(expression: string): Promise<unknown> {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    const details = r?.exceptionDetails;
    if (details) {
      throw new Error(`page JS threw: ${details.exception?.description ?? details.text ?? 'unknown error'}`);
    }
    return r?.result?.value;
  }
}

interface ChromeHandle {
  proc: ChildProcess;
  session: CdpSession;
  close: () => Promise<void>;
}

async function launchHeadlessChrome(chromePath: string, profileDir: string): Promise<ChromeHandle> {
  const args = ['--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, 'about:blank'];
  // Full Chromium needs an explicit headless flag (no X server here);
  // the headless shell is headless by construction.
  if (chromePath.includes('chrome-linux')) args.unshift('--headless=new');
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  const wsUrl = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('chrome did not print a DevTools URL')), 20000);
    proc.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`chrome exited early with code ${code}: ${stderr.slice(-500)}`));
    });
  });
  const port = new URL(wsUrl).port;
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
    type: string;
    webSocketDebuggerUrl: string;
  }>;
  const page = targets.find((t) => t.type === 'page');
  assert.ok(page, 'a page target exists');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('CDP websocket failed to connect')));
  });
  const session = new CdpSession(ws);
  await session.send('Page.enable');
  await session.send('Runtime.enable');
  return {
    proc,
    session,
    close: async () => {
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      proc.kill('SIGKILL');
    },
  };
}

const chromePath = findHeadlessChrome();

test('headless Chromium: glass renders, theme toggle, tabs, filters, sort, collapse all work', { skip: !chromePath }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-dash-headless-'));
  try {
    const html = renderDashboard(data({
      // Bob leads on PRs but trails on commits, so sorting by PRs must
      // reorder the table (alice first by commits, bob first by PRs).
      prCounts: { alice: 1, bob: 5 },
      stale: {
        issues: [{ number: 9, title: 'Old bug', daysStale: 95 }],
        prs: [{ number: 12, title: 'Old PR', daysStale: 40 }],
        daysIssue: 90,
        daysPR: 30,
      },
    }));
    const file = join(dir, 'dashboard.html');
    writeFileSync(file, html);
    const chrome = await launchHeadlessChrome(chromePath!, dir);
    try {
      const { session } = chrome;
      await session.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      const loaded = session.waitForEvent('Page.loadEventFired');
      await session.send('Page.navigate', { url: `file://${file}` });
      await loaded;
      await new Promise((r) => setTimeout(r, 400)); // inline JS runs, charts draw
      // The glass is really applied: backdrop-filter computes to a blur.
      const filter = await session.evaluate(`getComputedStyle(document.querySelector('section.card')).backdropFilter`);
      assert.notEqual(filter, 'none', `card backdrop-filter should be a blur, got ${filter}`);
      assert.match(String(filter), /blur\(/);
      // Theme toggle flips the theme both ways.
      assert.equal(await session.evaluate(`document.documentElement.getAttribute('data-theme')`), 'light');
      await session.evaluate(`document.getElementById('theme-toggle').click()`);
      assert.equal(await session.evaluate(`document.documentElement.getAttribute('data-theme')`), 'dark');
      await session.evaluate(`document.getElementById('theme-toggle').click()`);
      assert.equal(await session.evaluate(`document.documentElement.getAttribute('data-theme')`), 'light');
      // Tabs switch panels.
      await session.evaluate(`document.getElementById('tab-stale').click()`);
      assert.equal(await session.evaluate(`document.getElementById('panel-stale').classList.contains('active')`), true);
      assert.equal(await session.evaluate(`document.getElementById('panel-overview').classList.contains('active')`), false);
      // Stale filters hide/show the matching group.
      await session.evaluate(`document.getElementById('filter-issues').click()`);
      assert.equal(await session.evaluate(`document.querySelector('.stale-group[data-stale-kind="pr"]').classList.contains('hidden')`), true);
      assert.equal(await session.evaluate(`document.querySelector('.stale-group[data-stale-kind="issue"]').classList.contains('hidden')`), false);
      await session.evaluate(`document.getElementById('filter-all').click()`);
      assert.equal(await session.evaluate(`document.querySelector('.stale-group[data-stale-kind="pr"]').classList.contains('hidden')`), false);
      // Contributor sort reorders the table.
      await session.evaluate(`document.getElementById('tab-contributors').click()`);
      assert.equal(await session.evaluate(`document.querySelector('#contributors-body tr td:nth-child(2)').textContent`), 'alice');
      await session.evaluate(`document.getElementById('sort-prs').click()`);
      assert.equal(await session.evaluate(`document.querySelector('#contributors-body tr td:nth-child(2)').textContent`), 'bob');
      // Collapse hides the card body, and expands again.
      await session.evaluate(`document.getElementById('tab-overview').click()`);
      await session.evaluate(`document.getElementById('collapse-health').click()`);
      assert.equal(await session.evaluate(`document.getElementById('card-health').classList.contains('collapsed')`), true);
      await session.evaluate(`document.getElementById('collapse-health').click()`);
      assert.equal(await session.evaluate(`document.getElementById('card-health').classList.contains('collapsed')`), false);
      // Export / copy buttons are wired and do not throw on click.
      await session.evaluate(`document.getElementById('export-json').click(); document.getElementById('copy-summary').click(); 'ok'`);
    } finally {
      await chrome.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a merged PR from a deleted (null-user) account renders as ghost instead of crashing', () => {
  const base = data().recentMergedPRs[0];
  const ghost = { ...base, user: null } as unknown as typeof base;
  const html = renderDashboard(data({ recentMergedPRs: [ghost] }));
  assert.ok(html.includes('ghost'), 'null author falls back to ghost in the PR table, timeline, and payload');
  assert.match(html, /Add the widget/);
});

test('audit warnings are shown and suppress the Clean line', () => {
  const html = renderDashboard(data({
    audit: parseAudit({}),
    outdated: parseOutdated({}),
    auditWarnings: ['npm audit produced no result (registry unreachable?). Vulnerability counts are incomplete, not necessarily zero.'],
  }));
  assert.match(html, /registry unreachable/);
  assert.doesNotMatch(html, /Clean: no vulnerabilities/, 'zero counts from a failed audit are not a clean audit');
});

test('quick actions list only commands that run as printed', () => {
  const html = renderDashboard(data());
  assert.doesNotMatch(html, /maintainer-kit compare /, 'compare needs two repos, so it must not appear with one');
  assert.doesNotMatch(html, /maintainer-kit deps /, 'deps takes no positional arguments');
  assert.ok(html.includes('maintainer-kit health octo/demo'), 'health command still listed');
});
