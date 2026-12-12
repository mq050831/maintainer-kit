// Stage 1 deterministic context compression and secret redaction
// (Maintainer-Kit AI design, Algorithm 1). Pure functions over PR data:
// no network, no model calls, zero dependencies. The output packet is a
// compact, redacted text summary of a pull request that fits a fixed
// token budget, so a later stage can hand it to a model without paying
// for lockfiles, diff context lines, or leaked secrets.
//
// Pipeline: drop generated files, rank the rest by risk score, keep only
// the changed lines of each patch, redact secrets, and trim each file
// delta to the remaining budget. Everything is deterministic: the same
// input always produces the same packet.

import type { GhFile, GhPull } from './github.js';
import { isGeneratedFile, isRiskPath, type PrReview } from './pr-review.js';
import { DEFAULT_CONFIG } from './config.js';

/** Default packet budget in estimated tokens. */
export const DEFAULT_TOKEN_BUDGET = 1800;

/**
 * Bilingual token estimate: latin text costs about one token per four
 * characters, CJK text about 1.5 tokens per character (CJK characters
 * carry more information each and tokenizers split them finely).
 * Formula: max(1, ceil(N_latin / 4 + 1.5 * N_CJK)), where N_CJK counts
 * characters in U+4E00 to U+9FFF and N_latin counts everything else.
 * The minimum of 1 keeps empty strings from looking free.
 */
export function estimateTokens(text: string): number {
  let latin = 0;
  let cjk = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
    else latin += 1;
  }
  return Math.max(1, Math.ceil(latin / 4 + 1.5 * cjk));
}

/** The seven secret categories the redactor recognises. */
export type RedactionCategory =
  | 'github-token'
  | 'aws-key'
  | 'api-key'
  | 'private-key'
  | 'bearer-token'
  | 'password'
  | 'email';

export interface RedactionResult {
  text: string;
  /** Total replacements across all categories. */
  count: number;
  byCategory: Record<RedactionCategory, number>;
}

function emptyRedactions(): Record<RedactionCategory, number> {
  return {
    'github-token': 0,
    'aws-key': 0,
    'api-key': 0,
    'private-key': 0,
    'bearer-token': 0,
    password: 0,
    email: 0,
  };
}

// Redaction patterns. Applied in the order listed in redactSensitiveText:
// private key blocks first (they can contain anything), then the specific
// token shapes, then bearer and password assignments, then email last.
// The bearer and password value classes exclude "[" so an already
// redacted placeholder such as [REDACTED:github-token] is never matched
// again and double counted.
const PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const GITHUB_TOKEN_PATTERN =
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}/g;
const AWS_KEY_PATTERN = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g;
// Covers plain sk- keys plus the sk-proj- and sk-ant- prefixed forms,
// since "-" is part of the value class.
const API_KEY_PATTERN = /\bsk-[A-Za-z0-9_-]{16,}/g;
const BEARER_TOKEN_PATTERN = /\b(Bearer)(\s+)([A-Za-z0-9._~+/=-]{10,})/gi;
// The lookbehind allows DB_PASSWORD style names (underscore before the
// key) while rejecting longer words that merely end in "password".
// The key and separator are kept, only the value is replaced. Quotes
// around the key or value (JSON style) are preserved.
const PASSWORD_PATTERN =
  /(?<![A-Za-z])(password|passwd|pwd)(["']?\s*[:=]\s*["']?)([^\s"',;\[\]]+)/gi;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Replace secrets in text with [REDACTED:<category>] placeholders.
 * Bearer keeps the word "Bearer" and password assignments keep the key,
 * so the surrounding text stays readable. Returns the cleaned text plus
 * per-category replacement counts.
 */
export function redactSensitiveText(text: string): RedactionResult {
  const byCategory = emptyRedactions();
  let out = text;
  const apply = (
    category: RedactionCategory,
    pattern: RegExp,
    replace: (match: string, ...groups: string[]) => string,
  ): void => {
    out = out.replace(pattern, (match: string, ...rest: unknown[]) => {
      byCategory[category] += 1;
      // The callback receives capture groups, then offset and string.
      const groups = rest.slice(0, -2) as string[];
      return replace(match, ...groups);
    });
  };
  apply('private-key', PRIVATE_KEY_PATTERN, () => '[REDACTED:private-key]');
  apply('github-token', GITHUB_TOKEN_PATTERN, () => '[REDACTED:github-token]');
  apply('aws-key', AWS_KEY_PATTERN, () => '[REDACTED:aws-key]');
  apply('api-key', API_KEY_PATTERN, () => '[REDACTED:api-key]');
  apply(
    'bearer-token',
    BEARER_TOKEN_PATTERN,
    (_match, word, space) => `${word}${space}[REDACTED:bearer-token]`,
  );
  apply(
    'password',
    PASSWORD_PATTERN,
    (_match, key, separator) => `${key}${separator}[REDACTED:password]`,
  );
  apply('email', EMAIL_PATTERN, () => '[REDACTED:email]');
  const count = Object.values(byCategory).reduce((n, v) => n + v, 0);
  return { text: out, count, byCategory };
}

/**
 * Compact a unified diff to its signal: hunk headers (@@ lines) and the
 * added/removed lines. Context lines, "diff --git" and "index" lines,
 * and the +++ / --- file headers are dropped.
 */
export function compactUnifiedPatch(patch: string): string {
  const kept: string[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) {
      kept.push(line);
    } else if (
      (line.startsWith('+') || line.startsWith('-'))
      && !/^(\+\+\+|---)(\s|$)/.test(line)
    ) {
      kept.push(line);
    }
  }
  return kept.join('\n');
}

/** Longest prefix of text (plus suffix) that fits the token budget. */
function charCut(text: string, budgetTokens: number, suffix: string): string {
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(chars.slice(0, mid).join('') + suffix) <= budgetTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return chars.slice(0, lo).join('') + suffix;
}

/**
 * Cut text so estimateTokens(result) <= budgetTokens. Text that already
 * fits is returned unchanged. When cut, whole lines are kept while they
 * fit and the result ends with a "[truncated]" line; if even the first
 * line busts the budget, the cut falls inside that line. A non-positive
 * budget returns an empty string. Budgets under 3 tokens cannot hold
 * the "[truncated]" marker itself, so those get a plain character cut
 * with no marker: the budget is the hard constraint.
 */
export function trimToTokenBudget(text: string, budgetTokens: number): string {
  if (budgetTokens <= 0) return '';
  if (estimateTokens(text) <= budgetTokens) return text;
  const marker = '[truncated]';
  if (estimateTokens(marker) > budgetTokens) {
    return charCut(text, budgetTokens, '');
  }
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const candidate = [...kept, line].join('\n');
    if (estimateTokens(`${candidate}\n${marker}`) > budgetTokens) break;
    kept.push(line);
  }
  if (kept.length === 0) {
    return charCut(text, budgetTokens, `\n${marker}`);
  }
  return `${kept.join('\n')}\n${marker}`;
}

const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs',
  'java', 'c', 'cpp', 'h', 'cs', 'rb', 'php',
]);
const MIGRATION_SEGMENTS = new Set(['migration', 'migrations', 'migrate', 'migrates']);
const WORKFLOW_PATH = /(^|\/)\.github\/workflows\//;

/**
 * Risk score used to rank files for the packet. Weights add up:
 * security-sensitive path segment +100, migration or schema path +80,
 * CI workflow file +70, source code file +30. Higher scores are kept
 * first when the budget runs short.
 */
export function riskScoreFile(filename: string, riskPaths?: string[]): number {
  let score = 0;
  if (isRiskPath(filename, riskPaths ?? DEFAULT_CONFIG.riskPaths)) score += 100;
  const segments = filename.toLowerCase().split(/[/._-]+/).filter(Boolean);
  if (
    segments.some((seg) => MIGRATION_SEGMENTS.has(seg))
    || filename.toLowerCase().includes('schema')
  ) {
    score += 80;
  }
  if (WORKFLOW_PATH.test(filename)) score += 70;
  const base = filename.split('/').pop() ?? filename;
  const dot = base.lastIndexOf('.');
  if (dot > 0 && CODE_EXTENSIONS.has(base.slice(dot + 1).toLowerCase())) score += 30;
  return score;
}

/** Per-file outcome of a compression run. */
export interface CompressedFile {
  filename: string;
  kept: boolean;
  reason: 'kept' | 'generated' | 'budget-dropped';
  riskScore: number;
  /** Estimated tokens of filename plus full patch, before compression. */
  rawTokens: number;
  /** Estimated tokens this file contributed to the packet (0 if dropped). */
  keptTokens: number;
}

export interface ContextPacket {
  packet: string;
  rawTokens: number;
  compressedTokens: number;
  /** Percent of raw tokens saved, 0-100, one decimal place. */
  compressionRatio: number;
  redactedCount: number;
  redactionsByCategory: Record<RedactionCategory, number>;
  /** Estimated input cost saved, in USD, rounded to 6 decimals. */
  estimatedCostDeltaUsd: number;
  budgetTokens: number;
  /**
   * Per-file outcomes in consideration order: non-generated files ranked
   * by risk score (the packet order), then generated files by filename.
   */
  files: CompressedFile[];
}

export interface CompressOptions {
  budgetTokens?: number;
  riskPaths?: string[];
  generatedFilePatterns?: string[];
  pricePerMillionTokensUsd?: number;
}

const DEFAULT_PRICE_PER_MILLION_TOKENS_USD = 3;
/** Files are dropped once this many or fewer budget tokens remain. */
const MIN_REMAINING_TOKENS = 60;
/** Headroom reserved per file for its "File:" line and separators. */
const FILE_LINE_HEADROOM_TOKENS = 10;

function rawParts(pull: GhPull, files: GhFile[]): string {
  const parts = [pull.title, pull.body ?? ''];
  for (const file of files) {
    parts.push(file.filename, file.patch ?? '');
  }
  return parts.join('\n');
}

/**
 * Tokens of the uncompressed context: PR title and body plus, for every
 * file, its filename and full patch.
 */
export function rawContextTokens(pull: GhPull, files: GhFile[]): number {
  return estimateTokens(rawParts(pull, files));
}

/**
 * Baseline for comparison: the raw context with generated files (mostly
 * lockfiles) excluded entirely, but no other compression. Shows how much
 * of the saving comes from dropping generated files alone.
 */
export function lockfileBaselineTokens(
  pull: GhPull,
  files: GhFile[],
  generatedFilePatterns?: string[],
): number {
  const patterns = generatedFilePatterns ?? DEFAULT_CONFIG.generatedFilePatterns;
  const kept = files.filter((f) => !isGeneratedFile(f.filename, patterns));
  return estimateTokens(rawParts(pull, kept));
}

/** Redacted packet header built from the PR review summary. */
function buildHeader(pull: GhPull, review: PrReview): RedactionResult {
  const areas = review.risks.length > 0
    ? review.risks.map((r) => r.area).join(', ')
    : 'none';
  const breaking = review.breakingChanges.length > 0
    ? review.breakingChanges.map((b) => `${b.kind}: ${b.detail}`).join('; ')
    : 'none';
  const header = [
    `PR #${pull.number}: ${pull.title}`,
    `Author: ${review.author}`,
    `Risk: ${review.risk}`,
    `Risk areas: ${areas}`,
    `Breaking changes: ${breaking}`,
    `Test gap: ${review.testGap ? 'yes' : 'no'}`,
  ].join('\n');
  return redactSensitiveText(header);
}

/**
 * Compress a pull request into a budgeted, redacted context packet
 * (Algorithm 1). Generated files are dropped, the rest are ranked by
 * risk score descending (filename ascending on ties), and each file
 * contributes its compacted, redacted patch delta trimmed to the
 * remaining budget. Once 60 or fewer tokens remain, further files are
 * recorded as budget-dropped. Redaction counts cover the header and
 * every file delta that was considered for keeping.
 */
export function compressPullContext(
  pull: GhPull,
  files: GhFile[],
  review: PrReview,
  opts: CompressOptions = {},
): ContextPacket {
  const budgetTokens = opts.budgetTokens ?? DEFAULT_TOKEN_BUDGET;
  const patterns = opts.generatedFilePatterns ?? DEFAULT_CONFIG.generatedFilePatterns;
  const price = opts.pricePerMillionTokensUsd ?? DEFAULT_PRICE_PER_MILLION_TOKENS_USD;
  const rawTokens = rawContextTokens(pull, files);

  const redactionsByCategory = emptyRedactions();
  const addRedactions = (result: RedactionResult): void => {
    for (const category of Object.keys(redactionsByCategory) as RedactionCategory[]) {
      redactionsByCategory[category] += result.byCategory[category];
    }
  };

  const header = buildHeader(pull, review);
  addRedactions(header);
  let packet = header.text;

  const scored = files.map((file) => ({
    file,
    generated: isGeneratedFile(file.filename, patterns),
    riskScore: riskScoreFile(file.filename, opts.riskPaths),
    rawTokens: estimateTokens(`${file.filename}\n${file.patch ?? ''}`),
  }));
  const candidates = scored
    .filter((s) => !s.generated)
    .sort((a, b) => b.riskScore - a.riskScore
      || (a.file.filename < b.file.filename ? -1 : a.file.filename > b.file.filename ? 1 : 0));
  const generated = scored
    .filter((s) => s.generated)
    .sort((a, b) => (a.file.filename < b.file.filename ? -1 : a.file.filename > b.file.filename ? 1 : 0));

  const results: CompressedFile[] = [];
  for (const candidate of candidates) {
    const { file } = candidate;
    const remaining = budgetTokens - estimateTokens(packet);
    if (remaining <= MIN_REMAINING_TOKENS) {
      results.push({
        filename: file.filename,
        kept: false,
        reason: 'budget-dropped',
        riskScore: candidate.riskScore,
        rawTokens: candidate.rawTokens,
        keptTokens: 0,
      });
      continue;
    }
    const delta = compactUnifiedPatch(file.patch ?? '');
    const clean = redactSensitiveText(delta);
    addRedactions(clean);
    const trimmed = trimToTokenBudget(clean.text, remaining - FILE_LINE_HEADROOM_TOKENS);
    const chunk = `File: ${file.filename}\n${trimmed}`;
    packet += `\n\n${chunk}`;
    results.push({
      filename: file.filename,
      kept: true,
      reason: 'kept',
      riskScore: candidate.riskScore,
      rawTokens: candidate.rawTokens,
      keptTokens: estimateTokens(chunk),
    });
  }
  for (const entry of generated) {
    results.push({
      filename: entry.file.filename,
      kept: false,
      reason: 'generated',
      riskScore: entry.riskScore,
      rawTokens: entry.rawTokens,
      keptTokens: 0,
    });
  }

  const compressedTokens = estimateTokens(packet);
  const compressionRatio = rawTokens > 0
    ? Math.min(100, Math.max(0, Math.round((1 - compressedTokens / rawTokens) * 1000) / 10))
    : 0;
  const savedTokens = Math.max(0, rawTokens - compressedTokens);
  const estimatedCostDeltaUsd = Math.round((savedTokens / 1e6) * price * 1e6) / 1e6;
  const redactedCount = Object.values(redactionsByCategory).reduce((n, v) => n + v, 0);

  return {
    packet,
    rawTokens,
    compressedTokens,
    compressionRatio,
    redactedCount,
    redactionsByCategory,
    estimatedCostDeltaUsd,
    budgetTokens,
    files: results,
  };
}
