// Repo-level configuration for maintainer-kit, loaded from an optional
// `.maintainerkit.json` at (or above) the working directory. JSON only,
// zero dependencies. Missing file -> defaults; invalid JSON -> a clear
// error naming the file. Partial configs merge over DEFAULT_CONFIG.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export interface MaintainerKitConfig {
  /** Extra path patterns treated as security-sensitive (whole path-segment match, case-insensitive). */
  riskPaths?: string[];
  /** Issue triage: keyword -> labels to apply. */
  triageLabels?: Record<string, string[]>;
  /** Label definitions kept in sync with the repo (see labels command). */
  labels?: Record<string, LabelSpec>;
  /** Days after which an untouched open issue counts as stale. */
  staleDaysIssue?: number;
  /** Days after which an untouched open PR counts as stale. */
  staleDaysPR?: number;
  /** Labels that exempt an issue/PR from staleness. */
  staleExemptLabels?: string[];
  /** Glob-ish patterns for generated files (excluded from risk scoring). */
  generatedFilePatterns?: string[];
  /** Directories that hold tests (a test for `src/foo.ts` lives under one of these). */
  testDirs?: string[];
}

export const CONFIG_FILENAME = '.maintainerkit.json';

/** A label definition: hex color without '#', optional description. */
export interface LabelSpec {
  color: string;
  description?: string;
}

/** Defaults matching the behaviour hard-coded before config existed. */
export const DEFAULT_CONFIG: Required<MaintainerKitConfig> = {
  riskPaths: [
    'auth', 'security', 'token', 'password', 'secret',
    'credential', 'crypto', 'session', 'permission', 'oauth',
  ],
  triageLabels: {
    security: ['security'],
    bug: ['bug'],
    performance: ['performance'],
    enhancement: ['enhancement'],
    documentation: ['documentation'],
    question: ['question'],
  },
  labels: {
    bug: { color: 'd73a4a', description: "Something isn't working" },
    security: { color: '5319e7', description: 'Security vulnerability or hardening' },
    enhancement: { color: 'a2eeef', description: 'New feature or request' },
    documentation: { color: '0075ca', description: 'Improvements or additions to documentation' },
    question: { color: 'd876e3', description: 'Further information is requested' },
    performance: { color: 'fbca04', description: 'Performance problem or optimisation' },
    'triage-needed': { color: 'f9d0c4', description: 'Needs triage by a maintainer' },
    'good-first-issue': { color: '7057ff', description: 'Good for newcomers' },
    'priority:P0': { color: 'b60205', description: 'Highest priority — drop everything' },
    'priority:P1': { color: 'd93f0b', description: 'High priority' },
    'priority:P2': { color: '0e8a16', description: 'Normal priority' },
    'priority:P3': { color: '006b75', description: 'Low priority' },
  },
  staleDaysIssue: 30,
  staleDaysPR: 14,
  staleExemptLabels: ['pinned', 'wontfix', 'blocked'],
  generatedFilePatterns: [
    'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
    'Gemfile.lock', 'Cargo.lock', 'go.sum',
    '*.min.js', '*.min.css', '*.snap',
    'dist/', 'build/', 'generated/', 'vendor/', '__generated__/',
  ],
  testDirs: ['test', 'tests', '__tests__', 'spec'],
};

/**
 * Load config by searching upward from `startDir` (default: process.cwd())
 * for `.maintainerkit.json`. The first file found wins; values merge over
 * DEFAULT_CONFIG (arrays are replaced wholesale, objects are shallow-merged).
 * No file found -> DEFAULT_CONFIG. Invalid JSON -> throws naming the file.
 */
export function loadConfig(startDir: string = process.cwd()): MaintainerKitConfig {
  const file = findConfigFile(startDir);
  if (!file) return mergeConfig({});
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read config ${file}: ${(err as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (err) {
    throw new Error(`Invalid JSON in ${file}: ${(err as Error).message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid config in ${file}: expected a JSON object at the top level.`);
  }
  return mergeConfig(parsed as Partial<MaintainerKitConfig>);
}

/** Walk up from `startDir` looking for `.maintainerkit.json`; null if none. */
export function findConfigFile(startDir: string): string | null {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, CONFIG_FILENAME);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new Error(`Invalid config: "${field}" must be an array of strings.`);
  }
  return [...value];
}

function assertNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid config: "${field}" must be a non-negative number.`);
  }
  return value;
}

function assertTriageLabels(value: unknown): Record<string, string[]> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid config: "triageLabels" must be an object mapping labels to arrays of keywords.');
  }
  const out: Record<string, string[]> = {};
  for (const [label, keywords] of Object.entries(value as Record<string, unknown>)) {
    out[label] = assertStringArray(keywords, `triageLabels.${label}`);
  }
  return out;
}

const HEX_COLOR = /^[0-9a-fA-F]{6}$/;

/**
 * Validate a `labels` object: label name -> { color, description? }.
 * Colors are 6 hex digits without '#'; they are normalized to lowercase
 * (GitHub treats label colors case-insensitively and stores them lowercase).
 */
function assertLabels(value: unknown): Record<string, LabelSpec> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid config: "labels" must be an object mapping label names to { color, description? }.');
  }
  const out: Record<string, LabelSpec> = {};
  for (const [name, spec] of Object.entries(value as Record<string, unknown>)) {
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new Error(`Invalid config: "labels.${name}" must be an object with a "color" field.`);
    }
    const { color, description } = spec as Record<string, unknown>;
    if (typeof color !== 'string' || !HEX_COLOR.test(color)) {
      throw new Error(
        `Invalid config: "labels.${name}.color" must be a 6-digit hex color without '#', e.g. "d73a4a".`,
      );
    }
    if (description !== undefined && typeof description !== 'string') {
      throw new Error(`Invalid config: "labels.${name}.description" must be a string.`);
    }
    out[name] = {
      color: color.toLowerCase(),
      ...(description !== undefined ? { description } : {}),
    };
  }
  return out;
}

/**
 * Merge a partial (user-supplied) config over the defaults.
 * Arrays are replaced wholesale; triageLabels and labels are
 * shallow-merged key by key. Values of the wrong type throw a clear
 * error instead of silently misbehaving downstream (e.g. a string
 * `riskPaths` would otherwise be spread into single characters).
 * `null` counts as absent, like an omitted key. Every array in the
 * result is a fresh copy, so mutating a returned config can never
 * corrupt DEFAULT_CONFIG.
 */
export function mergeConfig(partial: Partial<MaintainerKitConfig>): MaintainerKitConfig {
  const result: MaintainerKitConfig = {
    riskPaths: [...DEFAULT_CONFIG.riskPaths],
    triageLabels: { ...DEFAULT_CONFIG.triageLabels },
    labels: { ...DEFAULT_CONFIG.labels },
    staleDaysIssue: DEFAULT_CONFIG.staleDaysIssue,
    staleDaysPR: DEFAULT_CONFIG.staleDaysPR,
    staleExemptLabels: [...DEFAULT_CONFIG.staleExemptLabels],
    generatedFilePatterns: [...DEFAULT_CONFIG.generatedFilePatterns],
    testDirs: [...DEFAULT_CONFIG.testDirs],
  };
  if (partial.riskPaths != null) result.riskPaths = assertStringArray(partial.riskPaths, 'riskPaths');
  if (partial.staleExemptLabels != null) {
    result.staleExemptLabels = assertStringArray(partial.staleExemptLabels, 'staleExemptLabels');
  }
  if (partial.generatedFilePatterns != null) {
    result.generatedFilePatterns = assertStringArray(partial.generatedFilePatterns, 'generatedFilePatterns');
  }
  if (partial.testDirs != null) result.testDirs = assertStringArray(partial.testDirs, 'testDirs');
  if (partial.staleDaysIssue != null) {
    result.staleDaysIssue = assertNonNegativeNumber(partial.staleDaysIssue, 'staleDaysIssue');
  }
  if (partial.staleDaysPR != null) {
    result.staleDaysPR = assertNonNegativeNumber(partial.staleDaysPR, 'staleDaysPR');
  }
  if (partial.triageLabels != null) {
    // Shallow-merge the nested object so user keys add to, not replace, defaults.
    result.triageLabels = { ...DEFAULT_CONFIG.triageLabels, ...assertTriageLabels(partial.triageLabels) };
  }
  if (partial.labels != null) {
    // Same shallow merge as triageLabels: user labels add to / override
    // defaults key by key, so defining one custom label keeps the rest.
    result.labels = { ...DEFAULT_CONFIG.labels, ...assertLabels(partial.labels) };
  }
  return result;
}
