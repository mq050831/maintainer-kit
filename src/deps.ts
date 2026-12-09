// Dependency freshness report for the local project: direct dependencies
// from package.json, current versions from package-lock.json (or
// node_modules), wanted/latest from the npm registry. Pure parsing +
// a thin registry fetcher so the parsing is testable offline.
//
// When the registry is unreachable, the report warns clearly and says it
// is incomplete — it never reports "all up to date" on missing data
// (same rule as auditDirectory in audit.ts). Only direct dependencies
// and devDependencies are listed; transitive ones are out of scope.
//
// Registry base URL: MAINTAINER_KIT_NPM_REGISTRY, default
// https://registry.npmjs.org. A dead local registry (e.g.
// http://127.0.0.1:9/) is how tests force the unreachable path.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mapWithConcurrency } from './github.js';
import { formatCount } from './format.js';

export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';
const FETCH_TIMEOUT_MS = 30_000;

/** One direct dependency and where it stands. */
export interface DepEntry {
  name: string;
  kind: 'dependencies' | 'devDependencies';
  /** The version range declared in package.json. */
  range: string;
  /** Installed version (lock file, else node_modules), null when unknown. */
  current: string | null;
  /** Highest published version satisfying the range, null when unknown. */
  wanted: string | null;
  /** Highest published version, null when unknown. */
  latest: string | null;
  status: 'up-to-date' | 'minor' | 'major' | 'unknown';
}

export interface DepsReport {
  dir: string;
  total: number;
  upToDate: number;
  minor: number;
  major: number;
  unknown: number;
  /** 0-100 freshness score over deps whose status is known
   *  (up to date 100, minor 60, major 20); null when nothing is known
   *  (e.g. the registry was unreachable) or there are no dependencies. */
  score: number | null;
  registryReachable: boolean;
  /** Non-empty when the registry could not be reached: the latest /
   *  wanted versions in this report are incomplete, not zero. */
  warnings: string[];
  dependencies: DepEntry[];
}

/** What a registry lookup returns for one package. */
export interface PackumentResult {
  /** All published versions, as strings. */
  versions: string[];
  /** The dist-tags.latest version. */
  latest: string;
}

export interface DepsOptions {
  /** Override the registry fetcher (tests pass a stub). Returning null
   *  means "package not found on the registry" — that dep is unknown,
   *  not a registry outage. Throwing means the registry is unreachable. */
  fetchPackument?: (name: string) => Promise<PackumentResult | null>;
  /** Registry base URL. Defaults to MAINTAINER_KIT_NPM_REGISTRY or
   *  https://registry.npmjs.org. */
  registry?: string;
}

// ---------------------------------------------------------------------------
// Minimal semver: parse, compare, and range satisfaction for the range
// shapes npm users actually write (^, ~, exact, comparators, *, x).
// Prereleases sort below the same release version; build metadata is
// ignored. Anything unparseable is treated as "does not satisfy".
// ---------------------------------------------------------------------------

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

/** Parse "1.2.3", "v1.2.3", "1.2", "1" (missing parts default to 0). */
export function parseVersion(raw: string): SemVer | null {
  const m = raw.trim().replace(/^v/, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: m[2] === undefined ? 0 : Number(m[2]),
    patch: m[3] === undefined ? 0 : Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

/** Compare two parsed versions: negative when a < b, 0 when equal. */
export function compareVersions(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  // A version without a prerelease outranks the same version with one.
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1;
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return -1;
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i += 1) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = Number(x);
    const ny = Number(y);
    if (Number.isInteger(nx) && Number.isInteger(ny)) return nx - ny;
    return x < y ? -1 : 1;
  }
  return 0;
}

function compareVersionStrings(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
  return compareVersions(pa, pb);
}

/** True when `version` satisfies one comparator set ("1.2.3", "^1.2.3",
 *  "~1.2", ">=1.0.0 <2.0.0", "1.x", "*"). A comparator set is a list of
 *  space-separated comparators, all of which must hold. */
function satisfiesSet(version: SemVer, set: string): boolean {
  const parts = set.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return true;
  for (const part of parts) {
    if (part === '*' || part === 'x' || part === 'X' || part === 'latest') continue;
    // Wildcards: "1.x", "1.2.x" — match the pinned prefix.
    const wild = part.match(/^v?(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/);
    if (wild && /[xX*]/.test(part)) {
      if (version.major !== Number(wild[1])) return false;
      if (wild[2] !== undefined && !/[xX*]/.test(wild[2]) && version.minor !== Number(wild[2])) return false;
      if (wild[3] !== undefined && !/[xX*]/.test(wild[3]) && version.patch !== Number(wild[3])) return false;
      continue;
    }
    const m = part.match(/^(>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/);
    if (!m) return false; // unparseable comparator: do not claim a match
    const op = m[1] ?? '';
    const base: SemVer = {
      major: Number(m[2]),
      minor: m[3] === undefined ? 0 : Number(m[3]),
      patch: m[4] === undefined ? 0 : Number(m[4]),
      prerelease: m[5] ? m[5].split('.') : [],
    };
    const cmp = compareVersions(version, base);
    if (op === '' || op === '=') {
      // A bare "1.2" pins major.minor and allows any patch; "1.2.3" is exact.
      if (m[3] === undefined) { if (version.major !== base.major) return false; }
      else if (m[4] === undefined) { if (version.major !== base.major || version.minor !== base.minor) return false; }
      else if (cmp !== 0) return false;
    } else if (op === '>=') { if (cmp < 0) return false; }
    else if (op === '<=') { if (cmp > 0) return false; }
    else if (op === '>') { if (cmp <= 0) return false; }
    else if (op === '<') { if (cmp >= 0) return false; }
    else if (op === '^') {
      // ^1.2.3 := >=1.2.3 <2.0.0; ^0.2.3 := >=0.2.3 <0.3.0;
      // ^0.0.3 := >=0.0.3 <0.0.4; ^1 := >=1.0.0 <2.0.0; ^0 := <1.0.0.
      if (cmp < 0) return false;
      if (m[3] === undefined) { if (version.major !== base.major) return false; }
      else if (base.major > 0) { if (version.major !== base.major) return false; }
      else if (base.minor > 0 || m[4] === undefined) {
        if (version.major !== 0 || version.minor !== base.minor) return false;
      } else if (version.major !== 0 || version.minor !== 0 || version.patch !== base.patch) return false;
    } else if (op === '~') {
      // ~1.2.3 := >=1.2.3 <1.3.0; ~1.2 := >=1.2.0 <1.3.0; ~1 := >=1.0.0 <2.0.0.
      if (cmp < 0) return false;
      if (m[3] === undefined) { if (version.major !== base.major) return false; }
      else if (version.major !== base.major || version.minor !== base.minor) return false;
    }
  }
  return true;
}

/** True when `version` satisfies `range` ("||" splits alternatives). */
export function satisfiesRange(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (!v) return false;
  const trimmed = range.trim();
  if (trimmed === '' || trimmed === '*' || trimmed === 'latest') return true;
  return trimmed.split('||').some((set) => satisfiesSet(v, set));
}

/** Highest version in `versions` satisfying `range`, or null. */
export function maxSatisfying(versions: string[], range: string): string | null {
  let best: string | null = null;
  for (const v of versions) {
    if (!satisfiesRange(v, range)) continue;
    if (best === null || compareVersionStrings(v, best) > 0) best = v;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Local project files
// ---------------------------------------------------------------------------

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** Installed version of a package: package-lock.json first, then the
 *  installed package.json in node_modules, else null. */
function installedVersion(dir: string, name: string): string | null {
  const lockPath = join(dir, 'package-lock.json');
  if (existsSync(lockPath)) {
    try {
      const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as {
        packages?: Record<string, { version?: string }>;
        dependencies?: Record<string, { version?: string }>;
      };
      // Lockfile v2/v3: packages["node_modules/<name>"].version.
      const fromPackages = lock.packages?.[`node_modules/${name}`]?.version;
      if (typeof fromPackages === 'string') return fromPackages;
      // Lockfile v1: dependencies[name].version.
      const fromDeps = lock.dependencies?.[name]?.version;
      if (typeof fromDeps === 'string') return fromDeps;
    } catch {
      // Unreadable lock file: fall through to node_modules.
    }
  }
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')) as { version?: string };
    if (typeof pkg.version === 'string') return pkg.version;
  } catch {
    // Not installed.
  }
  return null;
}

function registryBase(opts: DepsOptions): string {
  return opts.registry
    ?? process.env.MAINTAINER_KIT_NPM_REGISTRY
    ?? DEFAULT_NPM_REGISTRY;
}

/** Default registry lookup: GET <registry>/<name>, expecting the
 *  abbreviated packument (versions + dist-tags). Throws on any network
 *  failure or non-200 (except 404, which means "no such package"). */
async function defaultFetchPackument(registry: string, name: string): Promise<PackumentResult | null> {
  const url = `${registry.replace(/\/$/, '')}/${name.split('/').map(encodeURIComponent).join('/')}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/vnd.npm.install-v1+json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`deps: could not reach the npm registry (${registry}): ${(err as Error).message}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`deps: npm registry returned ${res.status} for ${name} (${registry})`);
  }
  const doc = (await res.json()) as { versions?: Record<string, unknown>; 'dist-tags'?: { latest?: string } };
  const versions = Object.keys(doc.versions ?? {});
  const latest = doc['dist-tags']?.latest ?? versions.sort(compareVersionStrings).at(-1) ?? null;
  if (!latest) return null;
  return { versions, latest };
}

function classify(current: string | null, latest: string | null): DepEntry['status'] {
  if (!current || !latest) return 'unknown';
  const cur = parseVersion(current);
  const lat = parseVersion(latest);
  if (!cur || !lat) return 'unknown';
  // At or ahead of the latest published version there is nothing to
  // update to: a newer-than-latest install (e.g. a prerelease, or a
  // version rolled back on the registry) is up to date, not outdated.
  if (compareVersions(cur, lat) >= 0) return 'up-to-date';
  return cur.major === lat.major ? 'minor' : 'major';
}

/** Freshness score 0-100 over deps with a known status (up to date 100,
 *  minor 60, major 20); null when nothing is known or there are no deps. */
export function freshnessScore(entries: DepEntry[]): number | null {
  const weights: Record<DepEntry['status'], number | null> = {
    'up-to-date': 100,
    minor: 60,
    major: 20,
    unknown: null,
  };
  let sum = 0;
  let count = 0;
  for (const e of entries) {
    const w = weights[e.status];
    if (w === null) continue;
    sum += w;
    count += 1;
  }
  if (count === 0) return null;
  return Math.round(sum / count);
}

/**
 * Build the freshness report for the project in `dir`. Reads
 * package.json (required) and package-lock.json when present, then
 * queries the registry for each direct dependency (up to 5 at once).
 * A registry failure marks the report incomplete instead of clean.
 */
export async function auditDeps(dir: string, opts: DepsOptions = {}): Promise<DepsReport> {
  const resolved = resolve(dir);
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    throw new Error(`deps: directory not found: ${dir} (resolved to ${resolved}). Pass an existing directory with --dir <path>, e.g. --dir .`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`deps: not a directory: ${dir}. --dir must point to a directory, not a file.`);
  }
  const pkgPath = join(resolved, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(`deps: no package.json in ${resolved}. --dir must point to a Node project directory.`);
  }
  let pkg: PackageJson;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as PackageJson;
  } catch (err) {
    throw new Error(`deps: invalid package.json in ${resolved}: ${(err as Error).message}. Fix the JSON and try again.`);
  }
  const declared: { name: string; kind: DepEntry['kind']; range: string }[] = [];
  for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
    if (typeof range === 'string') declared.push({ name, kind: 'dependencies', range });
  }
  for (const [name, range] of Object.entries(pkg.devDependencies ?? {})) {
    if (typeof range === 'string') declared.push({ name, kind: 'devDependencies', range });
  }

  const registry = registryBase(opts);
  const fetchPackument = opts.fetchPackument ?? ((name: string) => defaultFetchPackument(registry, name));
  let registryReachable = true;
  const entries = await mapWithConcurrency(declared, 5, async (dep): Promise<DepEntry> => {
    const current = installedVersion(resolved, dep.name);
    let latest: string | null = null;
    let wanted: string | null = null;
    try {
      const doc = await fetchPackument(dep.name);
      if (doc) {
        latest = doc.latest;
        // wanted = highest version satisfying the declared range; when
        // the range is unparseable, the latest is the honest fallback.
        wanted = maxSatisfying(doc.versions, dep.range) ?? latest;
      }
    } catch {
      // One failed lookup poisons the whole registry verdict: the report
      // is incomplete, and the per-dep status stays unknown.
      registryReachable = false;
    }
    return { name: dep.name, kind: dep.kind, range: dep.range, current, wanted, latest, status: classify(current, latest) };
  });

  const report: DepsReport = {
    dir: resolved,
    total: entries.length,
    upToDate: entries.filter((e) => e.status === 'up-to-date').length,
    minor: entries.filter((e) => e.status === 'minor').length,
    major: entries.filter((e) => e.status === 'major').length,
    unknown: entries.filter((e) => e.status === 'unknown').length,
    score: freshnessScore(entries),
    registryReachable,
    warnings: [],
    dependencies: entries,
  };
  if (!registryReachable) {
    report.warnings.push('npm registry unreachable. Latest/wanted versions are unknown, so this report is incomplete, not a clean bill of health. Check your network and try again.');
  }
  if (entries.some((e) => e.latest === null) && registryReachable) {
    report.warnings.push('Some packages were not found on the npm registry. Their latest versions are unknown.');
  }
  return report;
}

export function depsToMarkdown(report: DepsReport): string {
  const lines = [
    `# Dependency freshness: ${report.dir}`,
    ``,
  ];
  if (report.total === 0) {
    lines.push(`No direct dependencies declared in package.json.`, ``);
  } else {
    const score = report.score === null ? 'n/a' : `${report.score}/100`;
    lines.push(`- Freshness score: ${score} (${formatCount(report.total)} direct dependencies: ${formatCount(report.upToDate)} up to date, ${formatCount(report.minor)} minor, ${formatCount(report.major)} major, ${formatCount(report.unknown)} unknown)`, ``);
  }
  if (report.warnings.length > 0) {
    for (const w of report.warnings) lines.push(`> ${w}`, ``);
  }
  const outdated = report.dependencies.filter((e) => e.status === 'minor' || e.status === 'major');
  if (outdated.length > 0) {
    lines.push(`### Outdated dependencies`, ``);
    lines.push(`| Package | Current | Wanted | Latest | Update |`);
    lines.push(`|---|---|---|---|---|`);
    for (const d of outdated) {
      lines.push(`| **${d.name}** | ${d.current ?? '?'} | ${d.wanted ?? '?'} | ${d.latest ?? '?'} | ${d.status} |`);
    }
    lines.push(``);
  }
  const unknown = report.dependencies.filter((e) => e.status === 'unknown');
  if (unknown.length > 0) {
    lines.push(`### Unknown status`);
    for (const d of unknown) {
      lines.push(`- **${d.name}** (${d.kind}, ${d.range}): current ${d.current ?? 'not installed'}, latest ${d.latest ?? 'unknown'}`);
    }
    lines.push(``);
  }
  if (report.total > 0 && outdated.length === 0 && unknown.length === 0) {
    lines.push(`_All direct dependencies are up to date._`, ``);
  }
  lines.push(`> Generated by maintainer-kit.`);
  return lines.join('\n');
}
