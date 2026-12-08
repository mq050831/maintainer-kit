// Scaffold a commented .maintainerkit.json in the current directory.
//
// The template is DEFAULT_CONFIG plus a "_comment" field explaining each
// key briefly. Unknown keys are ignored by loadConfig, so a scaffolded
// file loads exactly like the defaults — the comments are documentation
// only, not behaviour. Refuses to overwrite an existing file unless
// --force is passed.

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILENAME, DEFAULT_CONFIG } from './config.js';

const KEY_COMMENTS: Record<string, string> = {
  riskPaths: 'Whole path-segment matches (case-insensitive) for security-sensitive paths in pr-review: "auth" matches src/auth/session.ts but not author.ts.',
  triageLabels: 'Keyword -> labels: when a keyword appears in an issue title/body, triage adds those labels.',
  staleDaysIssue: 'Days without an update after which an open issue counts as stale.',
  staleDaysPR: 'Days without an update after which an open pull request counts as stale.',
  staleExemptLabels: 'Labels that exempt an issue or PR from staleness.',
  generatedFilePatterns: 'Glob-ish patterns for generated files, excluded from pr-review risk scoring.',
  testDirs: 'Directories that hold tests, used to spot missing test coverage in pr-review.',
  labels: 'Label definitions synced to the repo by `labels sync`: name -> { color (6 hex digits, no #), description? }.',
};

/**
 * The scaffolded file contents: DEFAULT_CONFIG values plus a "_comment"
 * field explaining each key. Pure — no filesystem access.
 */
export function buildConfigTemplate(): string {
  const doc: Record<string, unknown> = { _comment: KEY_COMMENTS, ...DEFAULT_CONFIG };
  return JSON.stringify(doc, null, 2) + '\n';
}

/**
 * Write .maintainerkit.json into `dir` (default: the working directory).
 * Refuses to overwrite an existing file unless `force` is true. Returns
 * the created path.
 */
export function initConfigFile(dir: string = process.cwd(), force = false): { path: string } {
  const path = join(dir, CONFIG_FILENAME);
  if (existsSync(path) && !force) {
    throw new Error(
      `.maintainerkit.json already exists at ${path} — use --force to overwrite it (your current file will be replaced).`,
    );
  }
  writeFileSync(path, buildConfigTemplate(), 'utf8');
  return { path };
}
