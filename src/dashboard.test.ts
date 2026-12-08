import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAudit, parseOutdated } from './audit.js';
import { packageVersion, renderDashboard, type DashboardData } from './dashboard.js';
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
    ...overrides,
  };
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

test('health gauge renders the score', () => {
  const html = renderDashboard(data());
  const score = scoreHealth(healthInputs()).score;
  assert.ok(html.includes(`>${score}<`), 'gauge shows the numeric score');
  assert.ok(html.includes(`stroke-dasharray="${score} 100"`), 'gauge arc sized to the score');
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
  }));
  assert.match(html, /Health score/);
  assert.match(html, /Top contributors \(0\)/);
  assert.match(html, /No commits in this window/);
  assert.match(html, /Stale items/);
  assert.match(html, /No items stale for 90\+ days/);
  assert.match(html, /No merged PRs in this window/);
  assert.match(html, /Dependency audit/);
  assert.match(html, /Clean: no vulnerabilities/);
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
  // The table cell is HTML-escaped, and the JSON payload escapes < as \u003c.
  assert.ok(html.includes('&lt;/script&gt;'), 'login escaped in the table');
  assert.ok(html.includes('\\u003c/script\\u003e'), 'login escaped in the embedded JSON');
});

test('contributors chart data is embedded as JSON for the canvas', () => {
  const html = renderDashboard(data());
  assert.match(html, /<canvas id="contributors-chart"/);
  assert.ok(html.includes('window.__contributors'), 'chart data assigned to a global');
  assert.ok(html.includes('"login":"alice"'), 'alice in chart JSON');
  assert.ok(html.includes('"commits":50'), 'commit counts in chart JSON');
  assert.ok(html.includes('getContext'), 'inline JS draws the chart');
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

test('header carries the inline SVG logo mark next to the repo name', () => {
  const html = renderDashboard(data());
  assert.match(html, /class="logo-mark"/, 'logo svg present');
  assert.match(html, /aria-label="maintainer-kit logo"/);
  assert.match(html, /<header>[\s\S]*<h1>octo\/demo<\/h1>/, 'logo sits in the header');
  // Logo mark is drawn from the brand palette, not an external image.
  assert.ok(html.includes('fill="#14b8a6"'), 'logo uses teal');
  assert.ok(html.includes('fill="#f59e0b"'), 'logo uses amber');
  assert.ok(html.includes('fill="#0f172a"'), 'logo uses navy');
});

test('every section heading carries an inline SVG icon (24x24, stroke 2, round caps)', () => {
  const html = renderDashboard(data());
  const headings = html.match(/<h2><span class="section-icon">([\s\S]*?)<\/span>/g);
  assert.ok(headings, 'section headings with icons exist');
  assert.equal(headings.length, 5, 'health, contributors, stale, PRs, audit each get an icon');
  for (const h of headings) {
    assert.match(h, /<svg[^>]*width="24" height="24"[^>]*>/, 'icon is 24x24');
    assert.match(h, /stroke-width="2"/, 'icon stroke is 2');
    assert.match(h, /stroke-linecap="round"/, 'icon caps are round');
    assert.match(h, /stroke="currentColor"/, 'icon inherits its colour from CSS');
  }
  assert.match(html, /aria-label="Health score"/);
  assert.match(html, /aria-label="Top contributors"/);
  assert.match(html, /aria-label="Stale items"/);
  assert.match(html, /aria-label="Recent merged PRs"/);
  assert.match(html, /aria-label="Dependency audit"/);
});

test('design system: light and dark theme CSS variables, dot-grid background, cards', () => {
  const html = renderDashboard(data());
  // Light theme (default).
  assert.ok(html.includes('--bg: #f8fafc'), 'light background');
  assert.ok(html.includes('--card: #ffffff'), 'light cards');
  assert.ok(html.includes('--ink: #0f172a'), 'navy headings');
  assert.ok(html.includes('--accent: #14b8a6'), 'teal accent');
  assert.ok(html.includes('--amber: #f59e0b'), 'amber highlight');
  // Dark theme follows prefers-color-scheme.
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.ok(html.includes('--bg: #0f172a'), 'dark background');
  assert.ok(html.includes('--card: #1e293b'), 'dark cards');
  assert.ok(html.includes('--ink: #e2e8f0'), 'dark text');
  // Subtle dot-grid background, drawn inline — no external image.
  assert.match(html, /background-image: radial-gradient\(circle/);
  // Sections are cards with the design-system radius and shadow.
  assert.ok(html.includes('--radius: 12px'), 'card radius variable');
  assert.match(html, /section\.card \{[^}]*border-radius: var\(--radius\)/);
  assert.match(html, /section\.card \{[^}]*box-shadow: var\(--shadow\)/);
});

test('health gauge uses the palette: teal good, amber warn, red bad', () => {
  const html = renderDashboard(data());
  assert.match(html, /\.gauge-arc\.good \{ stroke: var\(--accent\); \}/);
  assert.match(html, /\.gauge-arc\.warn \{ stroke: var\(--amber\); \}/);
  assert.match(html, /\.gauge-arc\.bad \{ stroke: var\(--bad\); \}/);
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
  assert.doesNotMatch(html, /⚠️/, 'bus-factor callout uses an SVG icon, not emoji');
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u, 'no emoji pictographs');
  assert.match(html, /Bus factor risk/, 'callout text still present');
  assert.match(html, /aria-label="Warning"/, 'callout carries a warning icon');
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
