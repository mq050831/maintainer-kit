// Issue triage: labels + priority from title/body keywords.
// Pure function so the rules are testable without the GitHub API.
//
import type { MaintainerKitConfig } from './config.js';

export type { MaintainerKitConfig };

export type Priority = 'P0' | 'P1' | 'P2' | 'P3';

export interface TriageResult {
  labels: string[];
  priority: Priority;
  reason: string;
  /** Human-readable description of what applying this result would change
   *  (labels to add, priority to set), so a dry run can show it exactly. */
  changes: string[];
}

interface Rule {
  labels: string[];
  priority: Priority;
  reason: string;
  test: (text: string) => boolean;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A keyword as a regex: it must start at a word boundary, so short
 * keywords cannot match inside a longer word — "bug" in "debug",
 * "rce" in "force"/"source", "oom" in "room", "error" in "terror"
 * all used to misclassify issues. The end is intentionally unbounded
 * so plurals and suffixed forms still match ("bugs", "crashes",
 * "exploited"). Keywords starting with a non-word character skip the
 * boundary (there is no word boundary before one).
 */
function keywordRe(keyword: string): RegExp {
  const prefix = /^\w/.test(keyword) ? '\\b' : '';
  return new RegExp(`${prefix}${escapeRegExp(keyword)}`);
}

const has = (...words: string[]) => {
  const res = words.map(keywordRe);
  return (text: string) => res.some((re) => re.test(text));
};

const RULES: Rule[] = [
  {
    labels: ['security'],
    priority: 'P0',
    reason: 'Security-related keywords (vulnerability, CVE, exploit, injection, XSS, RCE, auth bypass).',
    test: has('vulnerab', 'cve-', 'cve ', 'exploit', 'injection', 'xss', 'rce', 'remote code execution', 'auth bypass', 'privilege escalation', 'csrf', 'ssrf'),
  },
  {
    labels: ['bug'],
    priority: 'P0',
    reason: 'Data loss, corruption, or crash on startup.',
    test: has('data loss', 'data corruption', 'loses data', 'crash on start', 'cannot start', 'won\'t start', 'fails to start'),
  },
  {
    labels: ['bug'],
    priority: 'P1',
    reason: 'Bug report keywords (crash, error, fails, broken, regression).',
    test: has('crash', 'error', 'exception', 'fails', 'failing', 'broken', 'regression', 'bug', 'panic', 'segfault'),
  },
  {
    labels: ['performance'],
    priority: 'P1',
    reason: 'Performance keywords (slow, hang, memory leak, OOM, timeout).',
    test: has('slow', 'hangs', 'memory leak', 'oom', 'out of memory', 'timeout', 'performance'),
  },
  {
    labels: ['enhancement'],
    priority: 'P2',
    reason: 'Feature request keywords.',
    test: has('feature request', 'add support', 'please add', 'would be nice', 'proposal', 'enhancement', 'feature:'),
  },
  {
    labels: ['documentation'],
    priority: 'P3',
    reason: 'Documentation keywords (docs, README, typo).',
    test: has('docs', 'documentation', 'readme', 'typo', 'doc:'),
  },
  {
    labels: ['question'],
    priority: 'P3',
    reason: 'Question keywords (how do I, how to, question).',
    test: has('how do i', 'how to', 'question', 'is it possible', 'can i '),
  },
];

/**
 * Custom keyword -> label rules from config.triageLabels.
 * Shape: { labelName: [keyword, ...], ... }. A label matches when any of
 * its keywords appears (case-insensitive substring) in the title/body.
 * Custom labels are added on top of the built-in priority rules; they never
 * change the priority, only extend the label set.
 */
function customLabelsFor(text: string, triageLabels?: Record<string, string[]>): string[] {
  if (!triageLabels) return [];
  const matched: string[] = [];
  for (const [label, keywords] of Object.entries(triageLabels)) {
    // Same word-boundary matching as the built-in rules: a custom
    // keyword "parse" must not match "sparse".
    if (keywords.some((kw) => kw && keywordRe(kw.toLowerCase()).test(text))) {
      matched.push(label);
    }
  }
  return matched;
}

function buildChanges(labels: string[], priority: Priority): string[] {
  const changes = labels.map((l) => `add label '${l}'`);
  changes.push(`add label 'priority:${priority}'`);
  changes.push(`set priority ${priority}`);
  return changes;
}

export function triageIssue(
  title: string,
  body: string | null,
  config?: MaintainerKitConfig,
): TriageResult {
  const text = `${title}\n${body ?? ''}`.toLowerCase();
  const custom = customLabelsFor(text, config?.triageLabels);

  for (const rule of RULES) {
    if (rule.test(text)) {
      const labels = [...new Set([...rule.labels, ...custom])];
      const reason = custom.length > 0
        ? `${rule.reason} Custom labels matched: ${custom.join(', ')}.`
        : rule.reason;
      return { labels, priority: rule.priority, reason, changes: buildChanges(labels, rule.priority) };
    }
  }

  // No built-in rule matched. Custom labels (if any) replace the generic
  // 'triage-needed' marker — a custom match means the issue was classified.
  const labels = custom.length > 0 ? custom : ['triage-needed'];
  const reason = custom.length > 0
    ? `No built-in rule matched, but custom label rule(s) matched: ${custom.join(', ')}.`
    : 'No keyword rule matched — needs a human look.';
  return { labels, priority: 'P2', reason, changes: buildChanges(labels, 'P2') };
}

export function triageToMarkdown(
  issue: { number: number; title: string },
  result: TriageResult,
): string {
  return [
    `## Triage — issue #${issue.number}: ${issue.title}`,
    ``,
    `- Labels: ${result.labels.map((l) => '`' + l + '`').join(', ')}`,
    `- Priority: **${result.priority}**`,
    `- Reason: ${result.reason}`,
    `- Would add labels: ${[...result.labels, `priority:${result.priority}`].map((l) => '`' + l + '`').join(', ')}`,
    `- Would change: ${result.changes.join('; ')}`,
    ``,
    `> Generated by maintainer-kit.`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Duplicate detection (pure, no network)
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'to', 'and', 'is', 'bug',
]);

function tokenizeTitle(title: string): Set<string> {
  const tokens = title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
  return new Set(tokens);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) if (b.has(t)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface DuplicateMatch {
  number: number;
  title: string;
  /** Jaccard similarity of the tokenized titles, 0..1, rounded to 3 decimals. */
  score: number;
}

/**
 * Find likely duplicate issues by title similarity.
 * Tokenizes titles (lowercase, split on non-alphanumerics, stopwords dropped)
 * and scores pairs with Jaccard similarity. Returns matches with score >= 0.5,
 * most similar first, at most 3.
 */
export function findDuplicates(
  issue: { title: string },
  others: { number: number; title: string }[],
): DuplicateMatch[] {
  const base = tokenizeTitle(issue.title);
  if (base.size === 0) return [];
  const scored: DuplicateMatch[] = [];
  for (const other of others) {
    const score = jaccard(base, tokenizeTitle(other.title));
    if (score >= 0.5) {
      scored.push({ number: other.number, title: other.title, score: Math.round(score * 1000) / 1000 });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.number - b.number);
  return scored.slice(0, 3);
}
