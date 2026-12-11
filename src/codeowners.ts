// CODEOWNERS coverage: which changed files in open PRs lack an owner,
// and who owns what.
//
// parseCodeowners() / matchCodeownerPattern() / ownersForPath() are pure
// (no network) so they are easy to test and reuse. fetchCodeowners()
// gathers the data from the GitHub API, read-only, capped at `--limit`
// open PRs (default 30) with one files call per PR, so a repo with
// hundreds of open PRs never triggers an unbounded walk.
//
// Pattern matching follows GitHub's CODEOWNERS rules (gitignore-style):
// a pattern without a slash matches the file name anywhere; a leading
// slash anchors to the repo root; a trailing slash matches everything
// under a directory, never the directory entry itself; `*` matches any
// characters except `/`, `**` matches across directories, `?` matches
// one character except `/`; a backslash escapes the next character, so
// `\*` matches a literal `*`; `[!a]` negates like gitignore (a class
// starting with `!` matches any character except the listed ones).
// The last matching rule wins, as on GitHub. Inline comments (`# ...`)
// and blank lines are ignored. A pattern with no owners (or only a
// comment after the pattern) is skipped, and a file whose owners are
// all invalid (neither `@user`/`@org/team` nor an email address) is
// reported as uncovered. Note: GitHub's own docs say `[ ]` character
// ranges do not work in CODEOWNERS at all; the class support here
// follows the gitignore model the matcher claims, for local use.

import { GitHub, mapWithConcurrency } from './github.js';
import { escapeTableCell } from './format.js';

export interface CodeownerRule {
  pattern: string;
  owners: string[];
  /** Line number in the CODEOWNERS file (1-based), for error messages. */
  line: number;
}

export interface PrCoverage {
  number: number;
  title: string;
  author: string;
  files: string[];
  uncoveredFiles: string[];
  /** Owners of the covered files in this PR (sorted, unique). */
  owners: string[];
}

export interface OwnerCoverage {
  owner: string;
  /** Changed files (across the sampled PRs) owned by this owner. */
  files: number;
}

export interface CodeownersReport {
  repo: string;
  /** Path of the CODEOWNERS file that was found, or null when none exists. */
  file: string | null;
  rules: number;
  prs: PrCoverage[];
  /** Changed files across the sampled PRs. */
  totalFiles: number;
  /** Changed files with no owner (unique, sorted). */
  uncoveredFiles: string[];
  /** Files per owner across the sampled PRs, most files first. */
  ownerCoverage: OwnerCoverage[];
  /** Sampled PRs with at least one uncovered file. */
  uncoveredPrs: number;
}

/** Parse CODEOWNERS text into rules. Blank lines and comments are ignored. */
export function parseCodeowners(text: string): CodeownerRule[] {
  const rules: CodeownerRule[] = [];
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    // A `#` starts a comment only when preceded by whitespace; a `#`
    // inside a pattern (rare) is kept. Split on the first such `#`.
    const hashIndex = line.search(/\s#/);
    const body = (hashIndex === -1 ? line : line.slice(0, hashIndex)).trim();
    const parts = body.split(/\s+/);
    if (parts.length < 2) return; // pattern with no owners: skip
    const pattern = parts[0];
    // GitHub allows `@user`, `@org/team`, and email owners
    // (`*.go docs@example.com`); a bare word is not an owner.
    const owners = parts.slice(1).filter((o) => o.includes('@'));
    if (owners.length === 0) return; // no valid owners: skip
    rules.push({ pattern, owners, line: index + 1 });
  });
  return rules;
}

/** Convert one CODEOWNERS pattern to a RegExp over repo-relative paths. */
function patternToRegExp(pattern: string): RegExp {
  let p = pattern;
  let anchored = false;
  if (p.startsWith('/')) {
    anchored = true;
    p = p.slice(1);
  }
  let dirOnly = false;
  if (p.endsWith('/')) {
    dirOnly = true;
    p = p.slice(0, -1);
  }
  // A pattern with no slash (other than a trailing one) matches the file
  // name anywhere, so it behaves like `**/<pattern>`.
  if (!anchored && !p.includes('/')) {
    p = `**/${p}`;
  }
  let re = '';
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        // `**/` matches zero or more directories; a trailing `**`
        // matches everything below.
        if (p[i + 2] === '/') {
          re += '(?:[^/]+/)*';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '\\') {
      // Backslash escapes the next character: `\*` matches a literal
      // `*`, it does not turn the `*` into a wildcard. A trailing
      // backslash matches a literal backslash.
      const next = p[i + 1];
      if (next === undefined) {
        re += '\\\\';
      } else {
        // The escaped character is literal, including regex specials
        // like `*` and `?` that the wildcard branches handle above.
        re += next.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        i += 1;
      }
    } else if (ch === '[') {
      // Character class, copied verbatim up to the closing bracket —
      // except that gitignore `[!a]` negates, while regex `[!a]` is a
      // class containing `!` and `a`, so a leading `!` becomes `^`.
      const close = p.indexOf(']', i + 1);
      if (close === -1) {
        re += '\\[';
      } else {
        let cls = p.slice(i, close + 1);
        if (cls.startsWith('[!') && cls.length > 3) cls = `[^${cls.slice(2)}`;
        re += cls;
        i = close;
      }
    } else {
      re += ch.replace(/[.+^${}()|\\]/g, '\\$&');
    }
  }
  // A directory-only pattern matches files under the directory, never
  // a file of the same name: `docs/` owns `docs/guide.md`, not `docs`.
  if (dirOnly) re += '/.*';
  return new RegExp(`^${re}$`);
}

/** Whether a CODEOWNERS pattern matches a repo-relative file path. */
export function matchCodeownerPattern(pattern: string, path: string): boolean {
  return patternToRegExp(pattern).test(path);
}

/** Owners of a path: the last matching rule wins, as on GitHub. */
export function ownersForPath(rules: CodeownerRule[], path: string): string[] {
  let owners: string[] = [];
  for (const rule of rules) {
    if (matchCodeownerPattern(rule.pattern, path)) owners = rule.owners;
  }
  return owners;
}

/** Analyse already-gathered PR file lists against parsed rules. Pure: no network. */
export function analyzeCodeowners(
  rules: CodeownerRule[],
  prs: { number: number; title: string; author: string; files: string[] }[],
  opts: { repo?: string; file?: string | null } = {},
): CodeownersReport {
  const coverage: PrCoverage[] = prs.map((pr) => {
    const uncoveredFiles = pr.files.filter((f) => ownersForPath(rules, f).length === 0);
    const owners = [...new Set(
      pr.files.flatMap((f) => ownersForPath(rules, f)),
    )].sort();
    return {
      number: pr.number,
      title: pr.title,
      author: pr.author,
      files: pr.files,
      uncoveredFiles,
      owners,
    };
  });
  const uncoveredSet = new Set<string>();
  const ownerFiles = new Map<string, Set<string>>();
  for (const pr of coverage) {
    for (const f of pr.uncoveredFiles) uncoveredSet.add(f);
    for (const f of pr.files) {
      for (const owner of ownersForPath(rules, f)) {
        const set = ownerFiles.get(owner) ?? new Set<string>();
        set.add(f);
        ownerFiles.set(owner, set);
      }
    }
  }
  const ownerCoverage: OwnerCoverage[] = [...ownerFiles.entries()]
    .map(([owner, files]) => ({ owner, files: files.size }))
    .sort((a, b) => b.files - a.files || a.owner.localeCompare(b.owner));
  return {
    repo: opts.repo ?? '',
    file: opts.file ?? null,
    rules: rules.length,
    prs: coverage,
    totalFiles: coverage.reduce((n, pr) => n + pr.files.length, 0),
    uncoveredFiles: [...uncoveredSet].sort(),
    ownerCoverage,
    uncoveredPrs: coverage.filter((pr) => pr.uncoveredFiles.length > 0).length,
  };
}

export function codeownersToMarkdown(report: CodeownersReport): string {
  const lines: string[] = [];
  lines.push(`# CODEOWNERS coverage: ${report.repo}`);
  lines.push('');
  if (report.file === null) {
    lines.push('No CODEOWNERS file found (checked `.github/CODEOWNERS`, `CODEOWNERS`, and `docs/CODEOWNERS`). Every changed file in every open PR is uncovered.');
    lines.push(`- Open PRs sampled: ${report.prs.length}`);
    lines.push('');
  } else {
    lines.push(`- CODEOWNERS file: \`${report.file}\` (${report.rules} rules)`);
    lines.push(`- Open PRs sampled: ${report.prs.length} (${report.uncoveredPrs} with uncovered files)`);
    lines.push(`- Changed files: ${report.totalFiles} (${report.uncoveredFiles.length} uncovered)`);
    lines.push('');
  }
  if (report.prs.length > 0) {
    lines.push('## Open PRs');
    lines.push('');
    lines.push('| PR | Title | Files | Uncovered | Owners |');
    lines.push('| ---: | --- | ---: | ---: | --- |');
    for (const pr of report.prs) {
      lines.push(`| #${pr.number} | ${escapeTableCell(pr.title)} | ${pr.files.length} | ${pr.uncoveredFiles.length} | ${pr.owners.length > 0 ? pr.owners.join(', ') : 'none'} |`);
    }
    lines.push('');
  }
  if (report.uncoveredFiles.length > 0) {
    lines.push('## Uncovered files');
    lines.push('');
    for (const f of report.uncoveredFiles) lines.push(`- \`${f}\``);
    lines.push('');
  }
  if (report.ownerCoverage.length > 0) {
    lines.push('## Who owns what');
    lines.push('');
    lines.push('| Owner | Changed files owned |');
    lines.push('| --- | ---: |');
    for (const o of report.ownerCoverage) {
      lines.push(`| ${o.owner} | ${o.files} |`);
    }
    lines.push('');
  }
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Live gathering (read-only)
// ---------------------------------------------------------------------------

export const DEFAULT_CODEOWNERS_LIMIT = 30;

/** CODEOWNERS locations, in the order GitHub checks them. */
export const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;

interface ContentsResponse {
  content?: string;
  encoding?: string;
}

/** GET that tolerates 404 as "absent" and rethrows anything else. */
async function tryGet<T>(gh: GitHub, path: string): Promise<T | null> {
  try {
    return await gh.get<T>(path);
  } catch (err) {
    if (err instanceof Error && /GitHub API 404/.test(err.message)) return null;
    throw err;
  }
}

/**
 * Find and parse the repo's CODEOWNERS file. Returns null when no
 * CODEOWNERS file exists in any of the checked locations. The contents
 * endpoint returns the file base64-encoded; a file that is not valid
 * base64 is treated as absent with a warning on stderr rather than
 * failing the whole report. (Buffer.from with 'base64' never throws
 * on invalid input — it silently drops bad characters — so the content
 * is validated against the base64 alphabet first; without that check
 * the error path was dead code.)
 */
export async function fetchCodeownersFile(
  gh: GitHub,
  owner: string,
  repo: string,
): Promise<{ file: string; rules: CodeownerRule[] } | null> {
  for (const file of CODEOWNERS_PATHS) {
    const res = await tryGet<ContentsResponse>(
      gh,
      `/repos/${owner}/${repo}/contents/${file}`,
    );
    if (!res || typeof res.content !== 'string') continue;
    const cleaned = res.content.replace(/[\r\n]/g, '');
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(cleaned)) {
      console.error(`warning: CODEOWNERS file at ${file} is not valid base64. Treating it as absent.`);
      return null;
    }
    try {
      const text = Buffer.from(cleaned, 'base64').toString('utf8');
      return { file, rules: parseCodeowners(text) };
    } catch {
      console.error(`warning: CODEOWNERS file at ${file} could not be decoded. Treating it as absent.`);
      return null;
    }
  }
  return null;
}

/**
 * Gather CODEOWNERS coverage from the GitHub API. Read-only; capped at
 * `limit` open PRs (default 30) with one files call per PR. openPulls
 * returns the oldest-updated first, so the sample is the PRs that have
 * waited longest.
 */
export async function fetchCodeownersCoverage(
  gh: GitHub,
  owner: string,
  repo: string,
  opts: { limit?: number } = {},
): Promise<CodeownersReport> {
  const limit = opts.limit ?? DEFAULT_CODEOWNERS_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`Invalid limit: ${limit}. Expected a positive integer.`);
  }
  const found = await fetchCodeownersFile(gh, owner, repo);
  const rules = found?.rules ?? [];
  const pulls = (await gh.openPulls(owner, repo)).slice(0, limit);
  const prFiles = await mapWithConcurrency(pulls, 5, async (pr) => {
    const files = await gh.pullFiles(owner, repo, pr.number);
    return {
      number: pr.number,
      title: pr.title,
      author: pr.user?.login ?? 'ghost',
      files: files.map((f) => f.filename),
    };
  });
  return analyzeCodeowners(rules, prFiles, { repo: `${owner}/${repo}`, file: found?.file ?? null });
}
