// Prose cleanliness: user-facing prose stays free of AI-typical decorative
// punctuation. The CLI strings, the docs, and the dashboard HTML use plain
// minimal punctuation: no em dashes, no middle dots, no arrows in prose,
// no emoji or decorative symbols, and no filler ellipses. Punctuation that
// carries real meaning is kept: hyphens in flags and ranges (1-52, 0-100),
// the ellipsis in code (spread `...`, compare URLs), and the en dash in
// numeric ranges in the docs (0-100 is written 0–100 there).
//
// The checks below read the rendered output, not this file: the forbidden
// characters appear in this file's own comments and patterns because the
// file has to name what it forbids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseAudit, parseOutdated } from './audit.js';
import { renderDashboard, type DashboardData } from './dashboard.js';
import { scoreHealth, type HealthInputs } from './health.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Remove fenced code blocks (``` or ~~~) from Markdown lines. */
function stripFencedCode(lines: string[]): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (fence === null && (trimmed.startsWith('```') || trimmed.startsWith('~~~'))) {
      fence = trimmed.slice(0, 3);
      continue;
    }
    if (fence !== null) {
      if (trimmed.startsWith(fence)) fence = null;
      continue;
    }
    out.push(line);
  }
  return out;
}

/** Remove inline code spans (`...`) from one line of Markdown. */
function stripInlineCode(line: string): string {
  return line.replace(/`[^`\n]*`/g, '');
}

/**
 * Strings that may remain in the docs prose after code stripping, each with
 * the reason it is meaningful rather than decorative. Keep this list tiny:
 * anything not listed here fails the prose test.
 */
const PROSE_ALLOWLIST: Array<{ text: string; reason: string }> = [
  {
    // docs/design.md documents the card gradient as `--glass-hi` →
    // `--glass-bg`. Each variable is its own inline code span, so stripping
    // code leaves the arrow behind as "( → )". The arrow is part of a code
    // expression (a gradient from one CSS variable to another), not prose.
    text: '( → )',
    reason: 'remnant of the inline-code gradient `--glass-hi` → `--glass-bg` in docs/design.md',
  },
];

function applyAllowlist(text: string): string {
  let out = text;
  for (const entry of PROSE_ALLOWLIST) out = out.split(entry.text).join('');
  return out;
}

const FORBIDDEN_PROSE_CHARS = ['—', '·', '→', '…'] as const;
/** Emoji pictographs plus the warning/status glyphs. */
const FORBIDDEN_PROSE_SYMBOLS = /[\p{Extended_Pictographic}⚠✅❌★♦●🎉]/u;

interface ProseViolation {
  file: string;
  line: number;
  found: string;
  excerpt: string;
}

function proseViolations(file: string, text: string): ProseViolation[] {
  const violations: ProseViolation[] = [];
  const lines = stripFencedCode(text.split('\n'));
  lines.forEach((rawLine, index) => {
    const line = applyAllowlist(stripInlineCode(rawLine));
    for (const ch of FORBIDDEN_PROSE_CHARS) {
      if (line.includes(ch)) {
        violations.push({ file, line: index + 1, found: ch, excerpt: line.trim().slice(0, 120) });
      }
    }
    if (line.includes('...')) {
      violations.push({ file, line: index + 1, found: '...', excerpt: line.trim().slice(0, 120) });
    }
    const symbol = line.match(FORBIDDEN_PROSE_SYMBOLS);
    if (symbol) {
      violations.push({ file, line: index + 1, found: symbol[0], excerpt: line.trim().slice(0, 120) });
    }
  });
  return violations;
}

function docsFiles(): string[] {
  const docs = readdirSync(path.join(ROOT, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => path.join('docs', name));
  return ['README.md', 'CHANGELOG.md', ...docs].sort();
}

test('docs prose has no em dash, middle dot, arrow, emoji, or filler ellipsis', () => {
  const violations: ProseViolation[] = [];
  for (const file of docsFiles()) {
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    violations.push(...proseViolations(file, text));
  }
  assert.deepEqual(
    violations,
    [],
    `prose violations (file:line found "excerpt"):\n${violations
      .map((v) => `  ${v.file}:${v.line} found ${JSON.stringify(v.found)} in "${v.excerpt}"`)
      .join('\n')}`,
  );
});

/** Split one Markdown table row into its cells. */
function tableCells(row: string): string[] {
  const trimmed = row.trim().replace(/^\||\|$/g, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isSeparatorRow(row: string): boolean {
  const cells = tableCells(row);
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}

test('every Markdown table in README.md is well-formed', () => {
  const text = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const lines = stripFencedCode(text.split('\n'));
  const tables: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.trim().startsWith('|')) {
      current.push(line);
    } else if (current.length > 0) {
      tables.push(current);
      current = [];
    }
  }
  if (current.length > 0) tables.push(current);

  assert.ok(tables.length > 0, 'README.md should contain at least one table');
  for (const table of tables) {
    const counts = table.map((row) => tableCells(row).length);
    const header = counts[0];
    assert.ok(
      counts.every((count) => count === header),
      `table starting "${table[0].trim().slice(0, 80)}" has inconsistent column counts: ${counts.join(', ')}`,
    );
    assert.ok(table.length >= 2, `table starting "${table[0].trim().slice(0, 80)}" has no separator row`);
    assert.ok(
      isSeparatorRow(table[1]),
      `table starting "${table[0].trim().slice(0, 80)}" has no valid separator row: "${table[1].trim()}"`,
    );
  }
});

/** Minimal healthy-inputs fixture for the dashboard, mirroring dashboard.test.ts. */
function dashboardData(overrides: Partial<DashboardData> = {}): DashboardData {
  const healthInputs: HealthInputs = {
    hasReadme: true,
    hasLicense: true,
    licenseSpdx: 'MIT',
    hasContributing: true,
    hasCodeOfConduct: true,
    ciWorkflows: ['ci.yml'],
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
  };
  return {
    repo: {
      name: 'demo',
      fullName: 'octo/demo',
      description: 'A demo repo',
      defaultBranch: 'main',
      openIssues: 3,
    },
    generatedAt: '2026-12-08T12:00:00Z',
    health: scoreHealth(healthInputs),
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
      // No diff stats: exercises the empty-cell placeholder in the PR table.
      {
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

/**
 * The dashboard is checked by rendering it, not by reading its source:
 * rendering is what the user actually sees, and it sidesteps the source
 * file's own comments (which may name the forbidden characters while
 * explaining this rule).
 */
function visibleDashboardText(html: string): string {
  let text = html;
  // The em dash in `<td>—</td>` is not prose: it is the empty-cell
  // placeholder meaning "no diff stats for this PR" (dashboard.ts renders
  // it when additions/deletions are not numbers). Remove exactly that cell
  // before checking; any other em dash is a violation.
  text = text.split('<td>—</td>').join('');
  // Diff counts use the Unicode minus sign in "+120/−10": a numeric sign,
  // not prose punctuation, so it is not part of the forbidden set below.
  text = text.replace(/<style>[\s\S]*?<\/style>/g, '');
  text = text.replace(/<script>[\s\S]*?<\/script>/g, '');
  text = text.replace(/<[^>]+>/g, ' ');
  return text;
}

test('dashboard HTML has no em dash, middle dot, arrow, emoji, or filler ellipsis in visible text', () => {
  const html = renderDashboard(dashboardData());
  const visible = visibleDashboardText(html);
  for (const ch of FORBIDDEN_PROSE_CHARS) {
    assert.ok(!visible.includes(ch), `dashboard visible text contains ${JSON.stringify(ch)}: "${visible.slice(0, 200)}"`);
  }
  assert.ok(!visible.includes('...'), `dashboard visible text contains filler "...": "${visible.slice(0, 200)}"`);
  const symbol = visible.match(FORBIDDEN_PROSE_SYMBOLS);
  assert.equal(symbol, null, `dashboard visible text contains decorative symbol ${JSON.stringify(symbol?.[0])}`);
  // The same characters must not sneak back in as HTML entities.
  for (const entity of ['&mdash;', '&middot;', '&rarr;', '&hellip;']) {
    assert.ok(!html.includes(entity), `dashboard HTML contains entity ${entity}`);
  }
});

test('dashboard tables have consistent headers', () => {
  const html = renderDashboard(dashboardData());
  const tables = [...html.matchAll(/<table>[\s\S]*?<\/table>/g)].map((m) => m[0]);
  assert.ok(tables.length >= 5, `expected at least 5 tables in the dashboard, found ${tables.length}`);
  for (const table of tables) {
    const rows = [...table.matchAll(/<tr>[\s\S]*?<\/tr>/g)].map((m) => m[0]);
    assert.ok(rows.length >= 1, 'dashboard table has no rows');
    const headerCells = (rows[0].match(/<th[\s>]/g) ?? []).length;
    assert.ok(headerCells >= 1, `dashboard table has no <th> header cells: ${table.slice(0, 120)}`);
    for (const row of rows) {
      const cells = (row.match(/<th[\s>]/g) ?? []).length + (row.match(/<td[\s>]/g) ?? []).length;
      assert.equal(
        cells,
        headerCells,
        `dashboard table row has ${cells} cells, header has ${headerCells}: ${row.slice(0, 120)}`,
      );
    }
  }
});
