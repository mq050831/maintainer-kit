// Repo-level configuration for maintainer-kit, loaded from an optional
// `.maintainerkit.json` at (or above) the working directory. JSON only,
// zero dependencies. Missing file -> defaults; invalid JSON -> a clear
// error naming the file. Partial configs merge over DEFAULT_CONFIG.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export interface MaintainerKitConfig {
  /** Extra path patterns treated as security-sensitive (substring match, case-insensitive). */
  riskPaths?: string[];
  /** Issue triage: keyword -> labels to apply. */
  triageLabels?: Record<string, string[]>;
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
  if (!file) return { ...DEFAULT_CONFIG };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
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

/** Merge a partial (user-supplied) config over the defaults. */
export function mergeConfig(partial: Partial<MaintainerKitConfig>): MaintainerKitConfig {
  return {
    ...DEFAULT_CONFIG,
    ...partial,
    // Shallow-merge the nested object so user keys add to, not replace, defaults.
    triageLabels: { ...DEFAULT_CONFIG.triageLabels, ...(partial.triageLabels ?? {}) },
  };
}
