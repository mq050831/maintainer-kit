import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseAudit, parseOutdated } from './audit.js';
import { contributorRows, packageVersion, renderDashboard, type DashboardData } from './dashboard.js';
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
  for (const name of ['health', 'contributors', 'stale', 'prs', 'activity', 'labels', 'reviewers', 'dashboard', 'achievements']) {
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
  assert.ok(html.includes('&hellip;and 5 more stale issues.'), 'overflow noted for issues');
  assert.ok(html.includes('&hellip;and 5 more stale pull requests.'), 'overflow noted for PRs');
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
  assert.match(html, /4\.0\.0 → 5\.9\.0/);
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

test('design system: light and dark theme CSS variables, dot-grid background, cards', () => {
  const html = renderDashboard(data());
  // Light theme (default).
  assert.ok(html.includes('--bg: #f8fafc'), 'light background');
  assert.ok(html.includes('--card: #ffffff'), 'light cards');
  assert.ok(html.includes('--ink: #0f172a'), 'navy headings');
  assert.ok(html.includes('--accent: #14b8a6'), 'teal accent');
  assert.ok(html.includes('--amber: #f59e0b'), 'amber highlight');
  // Dark theme is driven by html[data-theme="dark"] (theme toggle).
  assert.match(html, /html\[data-theme="dark"\] \{/);
  assert.ok(html.includes('--bg: #0f172a'), 'dark background');
  assert.ok(html.includes('--card: #1e293b'), 'dark cards');
  assert.ok(html.includes('--ink: #e2e8f0'), 'dark text');
  // Subtle dot-grid background, drawn inline — no external image.
  assert.match(html, /background-image: radial-gradient\(circle/);
  // Sections are cards with the design-system radius and shadow.
  assert.ok(html.includes('--radius: 12px'), 'card radius variable');
  assert.match(html, /section\.card \{[^}]*border-radius: var\(--radius\)/);
  assert.match(html, /section\.card \{[^}]*box-shadow: var\(--shadow\)/);
  // Gradient header.
  assert.match(html, /header\.hero \{[^}]*background: linear-gradient\(135deg/);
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
  assert.match(html, /<footer>Generated by maintainer-kit v[\d.]+ &middot; 2026-12-08T12:00:00Z<\/footer>/);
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
