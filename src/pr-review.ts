// PR review summary: what changed, where the risk is, who should look,
// and what tests are missing. Pure function over API data so it is testable.
//
// Deeper analysis (see summarizePull):
// - breaking changes: public API surface (exported symbols), config/schema
//   files, and major dependency bumps / removed dependencies;
// - test gaps: per source file, whether a matching test was touched;
// - dependency changes parsed from the package.json patch;
// - generated files (lockfiles, minified bundles, dist/, snapshots, ...)
//   are listed separately and excluded from risk scoring.

import type { GhFile, GhPull } from './github.js';
import { DEFAULT_CONFIG, mergeConfig, type MaintainerKitConfig } from './config.js';
import { plural } from './format.js';

export type RiskLevel = 'low' | 'medium' | 'high';

export interface RiskArea {
  area: string;
  level: RiskLevel;
  detail: string;
}

export interface BreakingChange {
  kind: 'api' | 'config' | 'dependency';
  detail: string;
}

export interface DependencyChange {
  name: string;
  type: 'added' | 'removed' | 'bumped';
  from?: string;
  to?: string;
  /** Semver level of a bump, when both versions parse as semver. */
  bump?: 'major' | 'minor' | 'patch';
}

export interface PrReview {
  number: number;
  title: string;
  author: string;
  files: number;
  additions: number;
  deletions: number;
  risk: RiskLevel;
  risks: RiskArea[];
  testGap: boolean;
  suggestedReviewers: string[];
  /** Files touched per suggested reviewer: how many of the PR's sampled
   *  files each reviewer recently committed to. Absent when the caller
   *  did not supply counts (e.g. demo mode). Lines touched is not
   *  cheaply available from the API, so files touched is the honest
   *  approximation — a reviewer who touched 3 of the PR's files outranks
   *  one who touched 1. */
  reviewerFileCounts?: Record<string, number>;
  summary: string;
  /** Breaking changes found (empty when none). */
  breakingChanges: BreakingChange[];
  /** Dependency adds/removes/bumps parsed from the package.json patch. */
  dependencyChanges: DependencyChange[];
  /** Changed files matching generatedFilePatterns (excluded from risk scoring). */
  generatedFiles: string[];
  /** Changed non-test source files with no matching test touched. */
  testGaps: string[];
  verdict: 'approve' | 'needs-work';
  verdictReasons: string[];
}

const LOCKFILES = /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Gemfile\.lock|Cargo\.lock|go\.sum)$/;
/**
 * Database migration signals: files under a migrations/ or db/migrate/
 * directory, any .sql file, or a file named migrate... / migration...
 * Deliberately NOT a bare "schema" substring: a validation/API schema
 * file such as src/schema.ts is not a database migration (previously
 * flagged high-risk) — real DB schema changes live in migrations/ or
 * are .sql files.
 */
const MIGRATION = /(^|\/)(migrations?|db\/migrate)\/|\.sql$|(^|\/)migrat(?:e|ion)[^/]*$/i;
const WORKFLOW = /^\.github\/workflows\//;
/**
 * Test files: `.test.`/`.spec.` in the name, or a file under a whole
 * path segment named test/tests/__tests__. The segment requirement
 * matters: a substring match would misclassify src/contest/,
 * src/latest/ or src/protest/ as test directories.
 */
const TEST_FILE = /(\.test\.|\.spec\.|(^|\/)(__tests__|test|tests)\/)/i;
const DOCS_ONLY = /(\.md$|^docs\/)/i;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|php|cs|cpp|c|h|swift|kt)$/i;
const API_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/i;
/** Config/schema files whose change is treated as potentially breaking. */
const CONFIG_SCHEMA_FILE = /(^|\/)(tsconfig(\.[^/]+)?\.json|\.env\.example)$|\.schema\.json$|(^|\/)(migrations?|db\/migrate)\//i;
const DEP_SECTIONS = new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']);
const DEP_LINE = /^\s*"([^"]+)"\s*:\s*"([^"]+)"\s*,?\s*$/;
const SECTION_OPEN = /^\s*"([^"]+)"\s*:\s*\{\s*$/;

function escapeRegExp(s: string): string {
  // Escapes regex specials including * and ? so glob conversion can restore them.
  return s.replace(/[.+^${}()|[\]\\*?]/g, '\\$&');
}

/**
 * True when a risk term matches the file path. The path is split into
 * segments on `/`, `.`, `-` and `_` and a term matches when it equals a
 * whole segment (case-insensitive) — a raw substring match would flag
 * `author.ts` for the `auth` term. A multi-segment term (e.g. a
 * user-configured `db/migrate`) matches a consecutive run of segments.
 * So `auth` matches `src/auth/session.ts` but not `author.ts` or
 * `src/author/bio.ts`, while `crypto` still matches `crypto-utils.ts`.
 */
export function isRiskPath(filename: string, riskPaths: string[]): boolean {
  const segments = filename.toLowerCase().split(/[/._-]+/).filter(Boolean);
  for (const term of riskPaths) {
    const parts = term.toLowerCase().split(/[/._-]+/).filter(Boolean);
    if (parts.length === 0) continue;
    for (let i = 0; i + parts.length <= segments.length; i++) {
      if (parts.every((p, j) => segments[i + j] === p)) return true;
    }
  }
  return false;
}

/** Match a generated-file pattern (glob-ish: `*`/`?`; trailing `/` = directory). */
export function isGeneratedFile(filename: string, patterns: string[]): boolean {
  const base = filename.split('/').pop() ?? filename;
  for (const pattern of patterns) {
    if (pattern.endsWith('/')) {
      if (filename.startsWith(pattern) || filename.includes(`/${pattern}`)) return true;
      continue;
    }
    const target = pattern.includes('/') ? filename : base;
    const re = new RegExp(
      `^${escapeRegExp(pattern).replace(/\\\*/g, '.*').replace(/\\\?/g, '.')}$`,
      'i',
    );
    if (re.test(target)) return true;
  }
  return false;
}

/** Basename without extension and without a trailing .test/.spec marker. */
function testBase(filename: string): string {
  const base = (filename.split('/').pop() ?? filename).replace(/\.[^.]+$/, '');
  return base.replace(/\.(test|spec)$/i, '');
}

function isTestFile(filename: string, testDirs: string[] = []): boolean {
  if (TEST_FILE.test(filename)) return true;
  // A file under a configured test directory (e.g. spec/) counts as a test.
  const segments = filename.split('/');
  return segments.slice(0, -1).some((seg) => testDirs.includes(seg));
}

/** Parse a semver core (ignoring ^, ~, >=, v prefixes); null when not semver. */
function parseSemver(v: string): [number, number, number] | null {
  const m = v.trim().replace(/^[v^~>=<\s]+/, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function classifyBump(from: string, to: string): 'major' | 'minor' | 'patch' | undefined {
  const a = parseSemver(from);
  const b = parseSemver(to);
  if (!a || !b) return undefined;
  if (b[0] !== a[0]) return 'major';
  if (b[1] !== a[1]) return 'minor';
  if (b[2] !== a[2]) return 'patch';
  return undefined;
}

interface PackageJsonDiff {
  deps: DependencyChange[];
  /** True when the patch changed something outside dependency version lines. */
  nonDepChanged: boolean;
}

/**
 * Parse the unified diff of package.json. Only lines inside a dependency
 * section count as dependency changes; anything else marks nonDepChanged.
 */
export function parsePackageJsonPatch(patch: string): PackageJsonDiff {
  const added = new Map<string, string>();
  const removed = new Map<string, string>();
  let nonDepChanged = false;
  let section: string | null = null;
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('+++') || raw.startsWith('---')) continue;
    // A new hunk may start in a different section than the previous one
    // ended in (a hunk need not include the closing brace), so the
    // section must be re-established from this hunk's own context lines.
    if (raw.startsWith('@@')) { section = null; continue; }
    // "\ No newline at end of file" is diff metadata, not a change.
    if (raw.startsWith('\\')) continue;
    const sign = raw[0];
    // Context lines (leading space) do not change dependencies, but they
    // do open/close sections — e.g. an unchanged `"dependencies": {` line.
    const line = sign === '+' || sign === '-' || sign === ' ' ? raw.slice(1) : raw;
    const sectionOpen = SECTION_OPEN.exec(line);
    if (sectionOpen) {
      section = DEP_SECTIONS.has(sectionOpen[1]) ? sectionOpen[1] : null;
      continue;
    }
    // A closing brace at section depth ends the current section.
    if (/^\s*\},?\s*$/.test(line) && section) {
      section = null;
      continue;
    }
    if (sign !== '+' && sign !== '-') continue; // context lines are not changes
    const dep = DEP_LINE.exec(line);
    if (dep && section) {
      (sign === '+' ? added : removed).set(dep[1], dep[2]);
    } else if (line.trim().length > 0) {
      nonDepChanged = true;
    }
  }
  const deps: DependencyChange[] = [];
  for (const [name, to] of added) {
    if (removed.has(name)) {
      const from = removed.get(name) as string;
      const bump = classifyBump(from, to);
      // Only include `bump` when it parsed: an `undefined` value would
      // survive in the object but vanish from JSON output.
      deps.push({ name, type: 'bumped', from, to, ...(bump ? { bump } : {}) });
    } else {
      deps.push({ name, type: 'added', to });
    }
  }
  for (const [name, from] of removed) {
    if (!added.has(name)) deps.push({ name, type: 'removed', from });
  }
  deps.sort((a, b) => a.name.localeCompare(b.name));
  return { deps, nonDepChanged };
}

const EXPORT_NAMED = /^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+function|function|class|interface|type|enum|const|let|var|abstract\s+class)\s+([A-Za-z_$][\w$]*)/;
const EXPORT_BRACED = /^export\s+(?:type\s+)?\{([^}]*)\}/;
const EXPORT_STAR = /^export\s*\*\s*from\s*['"]([^'"]+)['"]/;
const EXPORT_DEFAULT = /^export\s+default\b/;

/** Exported symbols added/removed by a unified diff (one entry per symbol). */
function exportedSymbols(patch: string, added: boolean): string[] {
  const out: string[] = [];
  const sign = added ? '+' : '-';
  for (const raw of patch.split('\n')) {
    if (!raw.startsWith(sign) || raw.startsWith(`${sign}${sign}${sign}`)) continue;
    const line = raw.slice(1).trim();
    const braced = EXPORT_BRACED.exec(line);
    if (braced) {
      for (const part of braced[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name && name !== 'default') out.push(name);
        else if (name === 'default') out.push('default');
      }
      continue;
    }
    const star = EXPORT_STAR.exec(line);
    if (star) {
      out.push(`* from '${star[1]}'`);
      continue;
    }
    const named = EXPORT_NAMED.exec(line);
    if (named) {
      out.push(named[1]);
      continue;
    }
    if (EXPORT_DEFAULT.test(line)) out.push('default');
  }
  return out;
}

export function summarizePull(
  pr: GhPull,
  files: GhFile[],
  suggestedReviewers: string[],
  config?: MaintainerKitConfig,
  reviewerFileCounts?: Record<string, number>,
): PrReview {
  const cfg = mergeConfig(config ?? {});
  const generatedPatterns = cfg.generatedFilePatterns ?? DEFAULT_CONFIG.generatedFilePatterns;
  // riskPaths are replaced wholesale by user config (see docs/configuration.md):
  // cfg already holds the merged list, so do NOT re-add the defaults here.
  const riskPaths = cfg.riskPaths ?? DEFAULT_CONFIG.riskPaths;
  const testDirs = cfg.testDirs ?? DEFAULT_CONFIG.testDirs;

  const risks: RiskArea[] = [];
  const breakingChanges: BreakingChange[] = [];
  const dependencyChanges: DependencyChange[] = [];
  const generatedFiles = files
    .filter((f) => isGeneratedFile(f.filename, generatedPatterns))
    .map((f) => f.filename);
  const generatedSet = new Set(generatedFiles);
  // Risk scoring ignores generated files (lockfiles, bundles, dist/, snapshots).
  const scored = files.filter((f) => !generatedSet.has(f.filename));
  const names = scored.map((f) => f.filename);
  // Size the diff from scored files only: a huge lockfile-only change
  // must not trip the large-diff flag (generated files are excluded
  // from risk scoring). PR-level totals still appear in the output.
  const scoredAdditions = scored.reduce((n, f) => n + f.additions, 0);
  const scoredDeletions = scored.reduce((n, f) => n + f.deletions, 0);
  const total = scoredAdditions + scoredDeletions;

  if (scored.length > 20 || total > 1000) {
    risks.push({
      area: 'large-diff',
      level: total > 3000 || scored.length > 50 ? 'high' : 'medium',
      detail: `${scored.length} files, +${scoredAdditions}/-${scoredDeletions} lines. Consider splitting the change.`,
    });
  }
  if (files.some((f) => LOCKFILES.test(f.filename))) {
    risks.push({ area: 'dependencies', level: 'medium', detail: 'Lockfile changed. Check the dependency diff and audit output.' });
  }
  // An empty riskPaths list means "nothing is sensitive". Matching is
  // by whole path segment (see isRiskPath), not raw substring, so
  // `auth` does not flag `author.ts`.
  if (riskPaths.length > 0) {
    const sensitive = names.filter((n) => isRiskPath(n, riskPaths));
    if (sensitive.length > 0) {
      risks.push({ area: 'security-sensitive', level: 'high', detail: `Touches auth/security surface: ${sensitive.slice(0, 3).join(', ')}` });
    }
  }
  if (names.some((n) => MIGRATION.test(n))) {
    risks.push({ area: 'data-migration', level: 'high', detail: 'Schema/migration change. Needs a rollback plan and a backup note.' });
  }
  if (names.some((n) => WORKFLOW.test(n))) {
    risks.push({ area: 'ci-workflow', level: 'medium', detail: 'CI workflow changed. Verify the workflow run passes on this PR.' });
  }

  // Per-file analysis: breaking changes, dependency changes, test gaps.
  const testFiles = files.filter((f) => isTestFile(f.filename, testDirs));
  const sourceFiles = scored.filter(
    (f) => CODE_EXT.test(f.filename) && !isTestFile(f.filename, testDirs),
  );
  const testGaps: string[] = [];
  for (const src of sourceFiles) {
    const base = testBase(src.filename);
    const covered = testFiles.some((t) => testBase(t.filename) === base);
    if (!covered) testGaps.push(src.filename);
  }
  const testGap = testGaps.length > 0;
  if (testGap) {
    risks.push({
      area: 'test-gap',
      level: 'medium',
      detail: `No test touched for: ${testGaps.slice(0, 5).join(', ')}${testGaps.length > 5 ? ` (+${testGaps.length - 5} more)` : ''}`,
    });
  }

  for (const f of scored) {
    if (API_EXT.test(f.filename) && f.patch) {
      for (const sym of exportedSymbols(f.patch, true)) {
        breakingChanges.push({ kind: 'api', detail: `${f.filename}: added export "${sym}"` });
      }
      for (const sym of exportedSymbols(f.patch, false)) {
        breakingChanges.push({ kind: 'api', detail: `${f.filename}: removed export "${sym}"` });
      }
    }
    if (f.filename === 'package.json' && f.patch) {
      const { deps, nonDepChanged } = parsePackageJsonPatch(f.patch);
      dependencyChanges.push(...deps);
      for (const d of deps) {
        if (d.type === 'bumped' && d.bump === 'major') {
          breakingChanges.push({ kind: 'dependency', detail: `Major bump of "${d.name}": ${d.from} -> ${d.to}` });
        } else if (d.type === 'removed') {
          breakingChanges.push({ kind: 'dependency', detail: `Removed dependency "${d.name}" (${d.from})` });
        }
      }
      // A package.json change outside dependency versions is a config change.
      if (nonDepChanged) {
        breakingChanges.push({ kind: 'config', detail: 'package.json changed outside dependency versions. Review for behavior/config impact.' });
      }
    } else if (CONFIG_SCHEMA_FILE.test(f.filename)) {
      breakingChanges.push({ kind: 'config', detail: `${f.filename} changed. Config/schema change, check for breaking behaviour.` });
    }
  }
  if (breakingChanges.length > 0) {
    risks.push({
      area: 'breaking-change',
      level: 'high',
      detail: `${breakingChanges.length} breaking ${plural(breakingChanges.length, 'change')}: ${breakingChanges.slice(0, 3).map((b) => b.detail).join('; ')}`,
    });
  }

  const missingDescription = !pr.body || pr.body.trim().length < 20;
  if (missingDescription) {
    risks.push({ area: 'missing-description', level: 'low', detail: 'PR body is empty or very short. Ask for what/why.' });
  }
  if (names.length > 0 && names.every((n) => DOCS_ONLY.test(n))) {
    risks.push({ area: 'docs-only', level: 'low', detail: 'Documentation only. Safe to merge after a skim.' });
  }

  const risk: RiskLevel = risks.some((r) => r.level === 'high')
    ? 'high'
    : risks.some((r) => r.level === 'medium')
      ? 'medium'
      : 'low';

  // Verdict.
  const verdictReasons: string[] = [];
  if (risk === 'high') {
    const highAreas = risks.filter((r) => r.level === 'high').map((r) => r.area);
    verdictReasons.push(`high-risk ${plural(highAreas.length, 'area')}: ${highAreas.join(', ')}`);
  }
  if (breakingChanges.length > 0 && testGap) {
    verdictReasons.push('breaking change without test coverage');
  }
  const hasLargeDiff = risks.some((r) => r.area === 'large-diff');
  if (missingDescription && hasLargeDiff) {
    verdictReasons.push('large diff with no description');
  }
  const verdict: 'approve' | 'needs-work' = verdictReasons.length > 0 ? 'needs-work' : 'approve';

  const summary = [
    `PR #${pr.number} "${pr.title}" by @${pr.user?.login ?? 'ghost'}: ${files.length} files, +${pr.additions}/-${pr.deletions}.`,
    `Overall risk: ${risk}.`,
    risks.length > 0 ? `Watch: ${risks.map((r) => r.area).join(', ')}.` : 'No risk areas flagged.',
    breakingChanges.length > 0 ? `${breakingChanges.length} breaking ${plural(breakingChanges.length, 'change')} detected.` : '',
    testGaps.length > 0 ? `Missing tests for: ${testGaps.slice(0, 3).join(', ')}.` : '',
    `Verdict: ${verdict}${verdictReasons.length > 0 ? ` (${verdictReasons.join('; ')})` : ''}.`,
    suggestedReviewers.length > 0
      ? `Suggested reviewers: ${formatReviewers(suggestedReviewers, reviewerFileCounts)}.`
      : 'No suggested reviewers found from recent committers.',
  ].filter(Boolean).join(' ');

  return {
    number: pr.number,
    title: pr.title,
    author: pr.user?.login ?? 'ghost',
    files: files.length,
    additions: pr.additions,
    deletions: pr.deletions,
    risk,
    risks,
    testGap,
    suggestedReviewers,
    ...(reviewerFileCounts ? { reviewerFileCounts } : {}),
    summary,
    breakingChanges,
    dependencyChanges,
    generatedFiles,
    testGaps,
    verdict,
    verdictReasons,
  };
}

/** Render suggested reviewers, with per-reviewer files-touched counts
 *  when the caller supplied them ("@alice (3 files), @bob (1 file)"). */
export function formatReviewers(reviewers: string[], fileCounts?: Record<string, number>): string {
  return reviewers.map((r) => {
    const n = fileCounts?.[r];
    return n === undefined ? `@${r}` : `@${r} (${n} ${plural(n, 'file')})`;
  }).join(', ');
}

export function reviewToMarkdown(r: PrReview): string {
  const lines = [
    `# Maintainer review: PR #${r.number}: ${r.title}`,
    ``,
    `- Author: @${r.author}`,
    `- Change: ${r.files} files, +${r.additions}/-${r.deletions}`,
    `- Overall risk: **${r.risk.toUpperCase()}**`,
    `- Verdict: **${r.verdict === 'approve' ? 'APPROVE' : 'NEEDS WORK'}**${r.verdictReasons.length > 0 ? ` (${r.verdictReasons.join('; ')})` : ''}`,
    ``,
  ];
  if (r.risks.length > 0) {
    lines.push(`### Risk areas`);
    for (const risk of r.risks) {
      lines.push(`- [${risk.level}] **${risk.area}**: ${risk.detail}`);
    }
    lines.push(``);
  }
  if (r.breakingChanges.length > 0) {
    lines.push(`### Breaking changes`);
    for (const b of r.breakingChanges) {
      lines.push(`- **${b.kind}**: ${b.detail}`);
    }
    lines.push(``);
  }
  if (r.dependencyChanges.length > 0) {
    lines.push(`### Dependency changes`);
    for (const d of r.dependencyChanges) {
      const change = d.type === 'bumped'
        ? `${d.from} -> ${d.to}${d.bump ? ` (${d.bump})` : ''}`
        : d.type === 'added' ? `added ${d.to}` : `removed (was ${d.from})`;
      lines.push(`- \`${d.name}\`: ${change}`);
    }
    lines.push(``);
  }
  if (r.testGaps.length > 0) {
    lines.push(`### Missing tests`);
    for (const g of r.testGaps) {
      lines.push(`- \`${g}\` has no matching test touched`);
    }
    lines.push(``);
  }
  if (r.generatedFiles.length > 0) {
    lines.push(`### Generated files (excluded from risk scoring)`);
    lines.push(r.generatedFiles.map((f) => `\`${f}\``).join(', '));
    lines.push(``);
  }
  if (r.suggestedReviewers.length > 0) {
    lines.push(`### Suggested reviewers`);
    lines.push(formatReviewers(r.suggestedReviewers, r.reviewerFileCounts));
    lines.push(``);
  }
  lines.push(`> Generated by maintainer-kit.`);
  return lines.join('\n');
}
