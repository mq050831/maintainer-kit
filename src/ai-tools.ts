// Shared AI tool layer for maintainer-kit.
//
// One implementation of the 12 maintainer tools, reused by the native
// MCP server (mcp-server.ts), the CLI, and the AI Studio. Every tool
// returns Markdown text for humans plus a structured data payload for
// machines. The tools are thin compositions of the existing pure
// modules (health, pr-review, triage, and so on) plus the AI layer
// stages: context compression (ai-context.ts), bilingual TF-IDF
// semantics and intent routing (ai-semantic.ts), and grounding
// verification (ai-verify.ts). No model calls and no new dependencies:
// every number in the output is computed by deterministic code.
//
// Data source rule: when demo is true, or when no repo is given, the
// tool runs offline on the demoData() fixtures anchored at DEMO_DATE.
// When a repo is given and demo is not true, the tool goes live through
// the GitHub class with resolveToken() (GITHUB_TOKEN or GH_TOKEN). The
// one live path that cannot work without a token, Discussions over
// GraphQL, returns an honest error result instead of invented data.

import {
  GitHub,
  mapWithConcurrency,
  parseRepoSlug,
  resolveToken,
  type GhFile,
  type GhIssue,
  type GhPull,
} from './github.js';
import {
  demoData,
  DEMO_DATE,
  DEMO_PR_NUMBER,
  DEMO_REPO,
  DEMO_SINCE_TAG,
  DEMO_VERSION,
} from './demo.js';
import { fetchHealthInputs, healthToMarkdown, scoreHealth } from './health.js';
import { reviewToMarkdown, summarizePull, type PrReview } from './pr-review.js';
import {
  compressPullContext,
  rawContextTokens,
  DEFAULT_TOKEN_BUDGET,
  type ContextPacket,
} from './ai-context.js';
import {
  clusterDuplicates,
  matchDiscussionsToIssues,
  routeIntent,
  type IntentRoute,
  type SemanticDoc,
} from './ai-semantic.js';
import { groundingToMarkdown, verifyFindings, type AiFinding } from './ai-verify.js';
import {
  analyzeCodeowners,
  codeownersToMarkdown,
  fetchCodeownersCoverage,
  fetchCodeownersFile,
  ownersForPath,
  parseCodeowners,
  DEFAULT_CODEOWNERS_LIMIT,
  type CodeownerRule,
} from './codeowners.js';
import { DEFAULT_CONFIG, loadConfig, type MaintainerKitConfig } from './config.js';
import { triageIssue } from './triage.js';
import {
  groupPulls,
  notesToMarkdown,
  previousContributorsFromCommits,
} from './release-notes.js';
import { analyzeInsights, insightsToMarkdown } from './insights.js';
import {
  rankReviewQueue,
  reviewQueueToMarkdown,
  type ReviewQueueInput,
} from './review-queue.js';
import {
  analyzeResponseTime,
  fetchResponseTime,
  responseTimeToMarkdown,
  DEFAULT_RESPONSE_LIMIT,
  DEFAULT_RESPONSE_WINDOW_DAYS,
  DEFAULT_SLA_HOURS,
  type ResponseTimeItem,
} from './response-time.js';
import {
  buildReleaseReadyReport,
  fetchReleaseReady,
  isBlockerLabel,
  releaseReadyToMarkdown,
  type ReleaseReadyInputs,
} from './release-ready.js';
import {
  discussionsToMarkdown,
  fetchDiscussions,
  summarizeDiscussions,
  DEFAULT_DISCUSSIONS_DAYS,
  DEFAULT_DISCUSSIONS_LIMIT,
  type DiscussionInput,
} from './discussions.js';
import { findStale, staleToMarkdown, type StaleReport } from './stale.js';
import { contributorsToMarkdown, summarizeContributors } from './contributors.js';
import { firstIssuesToMarkdown, rankFirstIssues } from './first-issue.js';
import { weeklyToMarkdown, type WeeklyDigest } from './weekly.js';
import { escapeTableCell, formatCount, plural } from './format.js';

export interface ToolResult {
  text: string;
  data: unknown;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Tool definitions (exactly 12, in this order)
// ---------------------------------------------------------------------------

function repoProperty(withDemo: boolean): Record<string, unknown> {
  return {
    type: 'string',
    description: withDemo
      ? 'Repository slug in owner/repo form. Omit it, or set demo to true, to use offline demo data.'
      : 'Repository slug in owner/repo form. Omit it to use offline demo data.',
  };
}

function demoProperty(): Record<string, unknown> {
  return {
    type: 'boolean',
    description: 'Use offline demo data instead of the GitHub API.',
  };
}

function schema(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'maintainer_health',
    description:
      'Repo health score from 0 to 100 across documentation, automation, responsiveness, and community.',
    inputSchema: schema({ repo: repoProperty(true), demo: demoProperty() }),
  },
  {
    name: 'maintainer_hybrid_pr_review',
    description:
      'Hybrid PR review: context compression with secret redaction, CODEOWNERS match, rule-based review, and grounding verification of the findings.',
    inputSchema: schema({
      repo: repoProperty(true),
      prNumber: {
        type: 'integer',
        minimum: 1,
        description: 'Pull request number. Required for a live repo; demo defaults to PR 42.',
      },
      budgetTokens: {
        type: 'integer',
        minimum: 1,
        description: 'Context packet token budget. Defaults to an adaptive cap at 80 percent of the raw context, at most 1800.',
      },
      demo: demoProperty(),
    }),
  },
  {
    name: 'maintainer_semantic_triage',
    description:
      'Bilingual TF-IDF semantic triage of open issues: priorities, duplicate clusters with similarities, and reply drafts.',
    inputSchema: schema({ repo: repoProperty(true), demo: demoProperty() }),
  },
  {
    name: 'maintainer_release_notes',
    description:
      'Grouped release notes from merged pull requests, with breaking changes and first-time contributors.',
    inputSchema: schema({
      repo: repoProperty(false),
      since: {
        type: 'string',
        description: 'Tag the notes cover changes since, for example v0.3.0.',
      },
      version: {
        type: 'string',
        description: 'Release version the notes belong to, for example v0.4.0.',
      },
    }),
  },
  {
    name: 'maintainer_insights',
    description:
      'Maintainer insights: bus factor, contributor concentration, and single-maintainer risk.',
    inputSchema: schema({
      repo: repoProperty(true),
      since: {
        type: 'string',
        description: 'ISO date the first-time and returning split is measured from.',
      },
      demo: demoProperty(),
    }),
  },
  {
    name: 'maintainer_review_queue',
    description: 'Open pull requests ranked by review urgency, with the reasons for each score.',
    inputSchema: schema({
      repo: repoProperty(true),
      limit: {
        type: 'integer',
        minimum: 1,
        description: 'Maximum pull requests to rank (default 30).',
      },
      demo: demoProperty(),
    }),
  },
  {
    name: 'maintainer_codeowners',
    description: 'CODEOWNERS coverage gaps on open pull requests: uncovered files and who owns what.',
    inputSchema: schema({
      repo: repoProperty(true),
      limit: {
        type: 'integer',
        minimum: 1,
        description: 'Maximum open pull requests to sample (default 30).',
      },
      demo: demoProperty(),
    }),
  },
  {
    name: 'maintainer_response_time',
    description:
      'First-response time: median, 90th percentile, share within the SLA target, and the waiting list.',
    inputSchema: schema({
      repo: repoProperty(false),
      days: {
        type: 'integer',
        minimum: 1,
        description: 'Window in days for sampled items (default 30).',
      },
      slaHours: {
        type: 'number',
        minimum: 0,
        description: 'First-response SLA target in hours (default 24).',
      },
    }),
  },
  {
    name: 'maintainer_release_ready',
    description:
      'Release gate: CI status, branch protection, CHANGELOG presence, open blockers, and whether the version tag is free.',
    inputSchema: schema({
      repo: repoProperty(true),
      version: {
        type: 'string',
        description: 'Version to check the tag for, for example v0.4.0.',
      },
      demo: demoProperty(),
    }),
  },
  {
    name: 'maintainer_discussions',
    description:
      'Unanswered Q&A discussions, stale ones flagged, matched to related open issues by TF-IDF similarity. Live use needs a GitHub token.',
    inputSchema: schema({
      repo: repoProperty(false),
      days: {
        type: 'integer',
        minimum: 1,
        description: 'Days of inactivity after which an unanswered discussion counts as stale (default 30).',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        description: 'Maximum discussions to scan, newest first (default 50).',
      },
    }),
  },
  {
    name: 'maintainer_ask',
    description:
      'Bilingual natural-language assistant over 16 intent routes. Routes the query, runs the matching tool or tools, and shows the routing trace.',
    inputSchema: schema(
      {
        query: {
          type: 'string',
          description: 'Question in English or Chinese, for example a release readiness or health question.',
        },
        repo: repoProperty(false),
      },
      ['query'],
    ),
  },
  {
    name: 'maintainer_demo_overview',
    description:
      'Zero-network demo snapshot: repo health, hybrid PR review, semantic triage, and the release gate.',
    inputSchema: schema({}),
  },
];

// ---------------------------------------------------------------------------
// Argument parsing and data source selection
// ---------------------------------------------------------------------------

type Source =
  | { demo: true; repo: string }
  | { demo: false; repo: string; owner: string; name: string; gh: GitHub };

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`Invalid argument "${key}": expected a string.`);
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function booleanArg(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid argument "${key}": expected a boolean.`);
  }
  return value;
}

function positiveIntArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid argument "${key}": expected a positive integer.`);
  }
  return value;
}

function nonNegativeNumberArg(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid argument "${key}": expected a non-negative number.`);
  }
  return value;
}

/**
 * Pick the data source for a tool call. Demo wins when demo is true or
 * no repo is given; otherwise the repo slug is parsed and a live GitHub
 * client is built with the environment token.
 */
function sourceFor(args: Record<string, unknown>): Source {
  const repo = stringArg(args, 'repo');
  const demo = booleanArg(args, 'demo');
  if (demo === true || repo === undefined) {
    return { demo: true, repo: DEMO_REPO };
  }
  const { owner, repo: name } = parseRepoSlug(repo);
  return {
    demo: false,
    repo: `${owner}/${name}`,
    owner,
    name,
    gh: new GitHub(resolveToken()),
  };
}

/**
 * Demo runs always use the default config so fixture output is
 * deterministic whatever directory the server was started from. Live
 * runs respect the maintainer local .maintainerkit.json, like the CLI.
 */
function configFor(source: Source): MaintainerKitConfig {
  return source.demo ? DEFAULT_CONFIG : loadConfig();
}

/** Remove the trailing generated-by footer so sections can be joined. */
function stripFooter(markdown: string): string {
  return markdown
    .replace(/\n> Generated by maintainer-kit\.$/, '')
    .replace(/\n+$/, '');
}

/** Append a note section to a rendered report, keeping one footer. */
function appendNote(markdown: string, note: string): string {
  return `${stripFooter(markdown)}\n\n${note}\n\n> Generated by maintainer-kit.`;
}

// ---------------------------------------------------------------------------
// Demo fixtures defined by this layer
// ---------------------------------------------------------------------------

/**
 * Demo CODEOWNERS fixture: exactly 7 rules. It covers PR 42 files
 * src/labels.ts and src/config.ts, and deliberately leaves
 * src/labels.test.ts without an owner so the hybrid review has a real
 * coverage gap to report. The open demo PR files are covered.
 */
const DEMO_CODEOWNERS_TEXT = [
  '# Demo CODEOWNERS fixture for maintainer-kit AI tools.',
  'src/labels.ts @alice @bob',
  'src/config.ts @bob',
  'src/demo.ts @carol',
  'src/demo.test.ts @carol @dave',
  'docs/ @carol',
  '.github/workflows/ @alice',
  'package.json @bob',
].join('\n');

function demoCodeownerRules(): CodeownerRule[] {
  return parseCodeowners(DEMO_CODEOWNERS_TEXT);
}

/** ISO timestamp the given number of hours before DEMO_DATE. */
function hoursBeforeDemo(hours: number): string {
  return new Date(new Date(DEMO_DATE).getTime() - hours * 60 * 60 * 1000).toISOString();
}

/**
 * Demo first-response fixture items, anchored at DEMO_DATE. The ten
 * answered items have first-response hours 1, 2, 3, 4, 5, 7, 10, 20,
 * 36.5, and 48, so analyzeResponseTime computes a median of 6h, a 90th
 * percentile of 36.5h, and 80 percent within a 24h SLA. Two more items
 * are still waiting. The numbers are computed from these items, not
 * written into the report by hand.
 */
function demoResponseItems(): ResponseTimeItem[] {
  const rows: Array<{
    number: number;
    kind: 'issue' | 'pr';
    title: string;
    author: string;
    labels: string[];
    createdHoursAgo: number;
    firstResponseHours: number | null;
    firstResponder: string | null;
  }> = [
    { number: 21, kind: 'issue', title: 'Config file is not loaded on Windows', author: 'carol', labels: ['bug'], createdHoursAgo: 216, firstResponseHours: 1, firstResponder: 'alice' },
    { number: 22, kind: 'issue', title: 'How do I pin the stale threshold?', author: 'dave', labels: ['question'], createdHoursAgo: 204, firstResponseHours: 2, firstResponder: 'bob' },
    { number: 23, kind: 'pr', title: 'Add labels sync command', author: 'alice', labels: ['enhancement'], createdHoursAgo: 192, firstResponseHours: 3, firstResponder: 'bob' },
    { number: 24, kind: 'issue', title: 'Typo in the quick start example', author: 'dave', labels: ['documentation'], createdHoursAgo: 180, firstResponseHours: 4, firstResponder: 'carol' },
    { number: 25, kind: 'issue', title: 'Crash when the config file is empty', author: 'bob', labels: ['bug'], createdHoursAgo: 168, firstResponseHours: 5, firstResponder: 'alice' },
    { number: 26, kind: 'pr', title: 'Fix stale day count on boundary dates', author: 'bob', labels: ['bug'], createdHoursAgo: 156, firstResponseHours: 7, firstResponder: 'alice' },
    { number: 27, kind: 'issue', title: 'Slow triage on large repos', author: 'alice', labels: ['performance'], createdHoursAgo: 144, firstResponseHours: 10, firstResponder: 'bob' },
    { number: 28, kind: 'issue', title: 'Document demo mode in the quick start', author: 'carol', labels: ['documentation'], createdHoursAgo: 132, firstResponseHours: 20, firstResponder: 'alice' },
    { number: 29, kind: 'issue', title: 'CVE in a bundled dependency', author: 'bob', labels: ['security'], createdHoursAgo: 120, firstResponseHours: 36.5, firstResponder: 'alice' },
    { number: 30, kind: 'pr', title: 'Drop Node 18 support', author: 'alice', labels: ['enhancement'], createdHoursAgo: 108, firstResponseHours: 48, firstResponder: 'carol' },
    { number: 31, kind: 'issue', title: 'Question about custom triage labels', author: 'dave', labels: ['question'], createdHoursAgo: 30, firstResponseHours: null, firstResponder: null },
    { number: 32, kind: 'issue', title: 'Request: weekly digest by email', author: 'carol', labels: ['enhancement'], createdHoursAgo: 120, firstResponseHours: null, firstResponder: null },
  ];
  return rows.map((row) => ({
    number: row.number,
    kind: row.kind,
    title: row.title,
    author: row.author,
    labels: row.labels,
    createdAt: hoursBeforeDemo(row.createdHoursAgo),
    firstResponseHours: row.firstResponseHours,
    firstResponder: row.firstResponder,
  }));
}

/**
 * Demo release-gate inputs: CI passing, branch protected, and a
 * CHANGELOG present, but open issue #49 carries a blocker label in the
 * fixture, so the gate fails and names the blocker. The blocker list is
 * derived from the demo issues with the same isBlockerLabel rule the
 * live fetch uses.
 */
function demoReleaseReadyInputs(): ReleaseReadyInputs {
  const d = demoData();
  const fixtureIssues = d.openIssues.map((issue) =>
    issue.number === 49
      ? { ...issue, labels: [...issue.labels, { name: 'blocker' }] }
      : issue,
  );
  const blockers = fixtureIssues
    .filter((issue) => issue.labels.some((label) => isBlockerLabel(label.name)))
    .map((issue) => ({ number: issue.number, kind: 'issue' as const, title: issue.title }));
  return {
    ciState: 'success',
    branchProtected: true,
    hasChangelog: true,
    blockers,
    tagExists: false,
  };
}

// ---------------------------------------------------------------------------
// maintainer_health
// ---------------------------------------------------------------------------

async function healthTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const inputs = source.demo
    ? demoData().healthInputs
    : await fetchHealthInputs(source.gh, source.owner, source.name);
  const report = scoreHealth(inputs);
  return { text: healthToMarkdown(report, source.repo), data: report };
}

// ---------------------------------------------------------------------------
// maintainer_hybrid_pr_review
// ---------------------------------------------------------------------------

/** First changed file a risk area points at, or PR-wide when none does. */
function fileForRisk(
  area: string,
  detail: string,
  review: PrReview,
  files: GhFile[],
): string {
  const names = files.map((f) => f.filename);
  const mentioned = names.find((name) => detail.includes(name));
  if (area === 'test-gap') return review.testGaps[0] ?? mentioned ?? 'PR-wide';
  if (mentioned) return mentioned;
  if (area === 'ci-workflow') {
    return names.find((name) => name.startsWith('.github/workflows/')) ?? 'PR-wide';
  }
  if (area === 'dependencies') {
    return (
      names.find((name) => /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|package\.json)$/.test(name))
      ?? 'PR-wide'
    );
  }
  if (area === 'docs-only') {
    return names.find((name) => name.endsWith('.md')) ?? 'PR-wide';
  }
  return 'PR-wide';
}

/**
 * Rule-based findings from the review risks and test gap. Each finding
 * cites a real changed file or PR-wide, carries a priority label that
 * exists in the default config, and mentions only owners from the
 * CODEOWNERS rules, so grounding verification can check all three.
 */
function findingsForReview(
  review: PrReview,
  files: GhFile[],
  ownersByFile: Record<string, string[]>,
): AiFinding[] {
  const priorityLabel = { high: 'priority:P1', medium: 'priority:P2', low: 'priority:P3' } as const;
  const allOwners = [...new Set(Object.values(ownersByFile).flat())].sort();
  const findings: AiFinding[] = review.risks.map((risk) => {
    const file = fileForRisk(risk.area, risk.detail, review, files);
    const owners = file === 'PR-wide' ? allOwners : (ownersByFile[file] ?? []);
    return {
      file,
      severity: risk.level,
      message: `${risk.area}: ${risk.detail}`,
      labels: [priorityLabel[risk.level]],
      ...(owners.length > 0 ? { owners } : {}),
    };
  });
  if (review.testGap && !review.risks.some((risk) => risk.area === 'test-gap')) {
    const file = review.testGaps[0] ?? 'PR-wide';
    const owners = file === 'PR-wide' ? allOwners : (ownersByFile[file] ?? []);
    findings.push({
      file,
      severity: 'medium',
      message: `test-gap: no test touched for ${review.testGaps.join(', ')}`,
      labels: [priorityLabel.medium],
      ...(owners.length > 0 ? { owners } : {}),
    });
  }
  if (findings.length === 0) {
    findings.push({
      file: 'PR-wide',
      severity: 'low',
      message: 'No risk areas flagged by the rule engine.',
      labels: [priorityLabel.low],
      ...(allOwners.length > 0 ? { owners: allOwners } : {}),
    });
  }
  return findings;
}

async function hybridPrReviewTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const prNumber = positiveIntArg(args, 'prNumber');
  const config = configFor(source);

  let pull: GhPull;
  let files: GhFile[];
  let rules: CodeownerRule[];
  let codeownersFile: string | null;
  if (source.demo) {
    const d = demoData();
    const n = prNumber ?? DEMO_PR_NUMBER;
    const found = [...d.pulls, ...d.openPulls].find((p) => p.number === n);
    if (!found) {
      throw new Error(`No demo PR #${n}. Try ${DEMO_PR_NUMBER}.`);
    }
    pull = found;
    files = d.prFiles[n] ?? [];
    rules = demoCodeownerRules();
    codeownersFile = '.github/CODEOWNERS (demo fixture)';
  } else {
    if (prNumber === undefined) {
      throw new Error(
        'maintainer_hybrid_pr_review needs prNumber when a repo is given. '
        + 'Pass prNumber, or omit repo to review demo PR 42 offline.',
      );
    }
    const [fetchedPull, fetchedFiles, found] = await Promise.all([
      source.gh.pull(source.owner, source.name, prNumber),
      source.gh.pullFiles(source.owner, source.name, prNumber),
      fetchCodeownersFile(source.gh, source.owner, source.name),
    ]);
    pull = fetchedPull;
    files = fetchedFiles;
    rules = found?.rules ?? [];
    codeownersFile = found?.file ?? null;
  }

  const ownersByFile: Record<string, string[]> = {};
  for (const file of files) {
    ownersByFile[file.filename] = ownersForPath(rules, file.filename);
  }
  const unownedFiles = files
    .map((f) => f.filename)
    .filter((name) => (ownersByFile[name] ?? []).length === 0);

  // Suggested reviewers come from the CODEOWNERS match: plain user
  // handles only (teams and email owners are not reviewer logins),
  // excluding the PR author.
  const author = pull.user?.login ?? 'ghost';
  const suggestedReviewers = [
    ...new Set(
      Object.values(ownersByFile)
        .flat()
        .map((owner) => (owner.startsWith('@') ? owner.slice(1) : owner))
        .filter((login) => /^[A-Za-z0-9-]+$/.test(login) && login !== author),
    ),
  ].slice(0, 5);

  const review = summarizePull(pull, files, suggestedReviewers, config);

  // Packet budget: an explicit budgetTokens argument wins. Otherwise
  // the budget is capped at the default budget, and never above 80
  // percent of the raw context, with a floor of 64 tokens so the packet
  // header fits. A fixed 1800 token budget would let the header expand
  // a small PR instead of compressing it (demo PR 42 has a raw context
  // of 67 tokens and an unbudgeted packet of 92). File deltas that do
  // not fit are recorded as budget-dropped in the packet file list and
  // named in the text below, never silently lost.
  const rawTokens = rawContextTokens(pull, files);
  const requestedBudget =
    typeof args.budgetTokens === 'number' && args.budgetTokens > 0
      ? Math.floor(args.budgetTokens)
      : undefined;
  const budgetTokens =
    requestedBudget ??
    Math.min(DEFAULT_TOKEN_BUDGET, Math.max(64, Math.floor(rawTokens * 0.8)));
  const packet: ContextPacket = compressPullContext(pull, files, review, {
    budgetTokens,
    riskPaths: config.riskPaths,
    generatedFilePatterns: config.generatedFilePatterns,
  });

  const findings = findingsForReview(review, files, ownersByFile);
  const grounding = verifyFindings(findings, {
    validFiles: files.map((f) => f.filename),
    validLabels: Object.keys(DEFAULT_CONFIG.labels),
    validOwners: [...new Set(rules.flatMap((rule) => rule.owners))],
    ruleRisk: review.risk,
  });

  const keptFiles = packet.files.filter((f) => f.kept).map((f) => f.filename);
  const droppedFiles = packet.files.filter((f) => !f.kept);
  const lines: string[] = [
    stripFooter(reviewToMarkdown(review)),
    '',
    '### Context compression',
    '',
    `- Raw context: ${formatCount(packet.rawTokens)} estimated tokens`,
    `- Compressed packet: ${formatCount(packet.compressedTokens)} estimated tokens`,
    `- Compression ratio: ${packet.compressionRatio}% saved`,
    `- Token budget: ${formatCount(packet.budgetTokens)}`,
    `- Redactions: ${formatCount(packet.redactedCount)}`,
    `- Files kept in packet: ${keptFiles.length > 0 ? keptFiles.join(', ') : 'none'}`,
  ];
  if (droppedFiles.length > 0) {
    lines.push(
      `- Files not in packet: ${droppedFiles.map((f) => `${f.filename} (${f.reason})`).join(', ')}`,
    );
  }
  lines.push(
    '',
    '### CODEOWNERS match',
    '',
    codeownersFile === null
      ? '- No CODEOWNERS file found in the repo. Every changed file is unowned.'
      : `- CODEOWNERS file: \`${codeownersFile}\` (${rules.length} ${plural(rules.length, 'rule')})`,
    '',
    '| File | Owners |',
    '| --- | --- |',
  );
  for (const file of files) {
    const owners = ownersByFile[file.filename] ?? [];
    lines.push(
      `| ${escapeTableCell(file.filename)} | ${owners.length > 0 ? owners.join(', ') : 'none'} |`,
    );
  }
  lines.push(
    '',
    `- Unowned files: ${unownedFiles.length > 0 ? unownedFiles.join(', ') : 'none'}`,
    '',
    '### Findings',
    '',
  );
  for (const finding of grounding.verified) {
    lines.push(`- [${finding.severity}] ${finding.file}: ${finding.message}`);
  }
  for (const finding of grounding.filteredOut) {
    lines.push(
      `- [filtered] ${finding.file}: ${finding.message} (${finding.issues.join('; ')})`,
    );
  }
  lines.push('', groundingToMarkdown(grounding), '', '> Generated by maintainer-kit.');

  return {
    text: lines.join('\n'),
    data: {
      repo: source.repo,
      demo: source.demo,
      prNumber: pull.number,
      review,
      packet,
      packetText: packet.packet,
      rawTokens: packet.rawTokens,
      compressedTokens: packet.compressedTokens,
      compressionRatio: packet.compressionRatio,
      redactedCount: packet.redactedCount,
      ownersByFile,
      unownedFiles,
      grounding,
      groundingScore: grounding.groundingScore,
    },
  };
}

// ---------------------------------------------------------------------------
// maintainer_semantic_triage
// ---------------------------------------------------------------------------

async function semanticTriageTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const config = configFor(source);
  const issues: GhIssue[] = source.demo
    ? demoData().openIssues
    : await source.gh.openIssues(source.owner, source.name);

  const items = issues.map((issue) => {
    const result = triageIssue(issue.title, issue.body, config);
    return {
      number: issue.number,
      title: issue.title,
      priority: result.priority,
      labels: result.labels,
      reason: result.reason,
    };
  });

  const docs: SemanticDoc[] = issues.map((issue) => ({
    id: String(issue.number),
    title: issue.title,
    body: issue.body ?? '',
  }));
  const clusters = clusterDuplicates(docs);

  // Reply drafts for clustered issues and P0/P1 issues. Drafts cite
  // only real issue numbers from the input and labels that exist in
  // the default config, so a draft can be posted as written.
  const clusterByNumber = new Map<number, number[]>();
  for (const cluster of clusters) {
    const numbers = cluster.ids.map((id) => Number(id));
    for (const n of numbers) clusterByNumber.set(n, numbers);
  }
  const existingLabels = new Set(Object.keys(DEFAULT_CONFIG.labels));
  const drafts: Array<{ number: number; text: string }> = [];
  for (const item of items) {
    const cluster = clusterByNumber.get(item.number);
    if (!cluster && item.priority !== 'P0' && item.priority !== 'P1') continue;
    const labels = [...item.labels, `priority:${item.priority}`].filter((label) =>
      existingLabels.has(label),
    );
    const labelText = labels.length > 0 ? ` Labels: ${labels.join(', ')}.` : '';
    let text: string;
    if (cluster && item.number !== Math.min(...cluster)) {
      text =
        `Thanks for reporting. This looks like a duplicate of #${Math.min(...cluster)}, `
        + `so we will track it there and update that thread.${labelText}`;
    } else if (cluster) {
      text =
        `Thanks for reporting. This is the tracked report for the duplicate cluster `
        + `(${cluster.map((n) => `#${n}`).join(', ')}). We will update here as we `
        + `investigate.${labelText}`;
    } else {
      text =
        `Thanks for reporting #${item.number}. We have marked it ${item.priority} and `
        + `will investigate first. Please add any reproduction details you have.${labelText}`;
    }
    drafts.push({ number: item.number, text });
  }

  const lines: string[] = [
    `# Semantic triage: ${source.repo}`,
    '',
    `- Open issues: ${formatCount(items.length)}`,
    `- Duplicate clusters: ${formatCount(clusters.length)}`,
    `- Reply drafts: ${formatCount(drafts.length)}`,
    '',
    '| Issue | Title | Priority | Labels |',
    '| ---: | --- | --- | --- |',
  ];
  for (const item of items) {
    lines.push(
      `| #${item.number} | ${escapeTableCell(item.title)} | ${item.priority} | ${item.labels.join(', ')} |`,
    );
  }
  lines.push('', '## Duplicate clusters', '');
  if (clusters.length === 0) {
    lines.push('No duplicate clusters found at the 0.5 similarity threshold.');
  } else {
    for (const cluster of clusters) {
      const pairs = cluster.pairs
        .map((pair) => `#${pair.a} and #${pair.b} similarity ${pair.similarity.toFixed(3)}`)
        .join('; ');
      lines.push(`- Cluster ${cluster.ids.map((id) => `#${id}`).join(', ')}: ${pairs}`);
    }
  }
  lines.push('', '## Reply drafts', '');
  if (drafts.length === 0) {
    lines.push('No reply drafts. No clustered, P0, or P1 issues.');
  } else {
    for (const draft of drafts) {
      lines.push(`- #${draft.number}: ${draft.text}`);
    }
  }
  lines.push('', '> Generated by maintainer-kit.');

  return {
    text: lines.join('\n'),
    data: { repo: source.repo, demo: source.demo, items, clusters, drafts },
  };
}

// ---------------------------------------------------------------------------
// maintainer_release_notes
// ---------------------------------------------------------------------------

async function releaseNotesTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const since = stringArg(args, 'since');
  const version = stringArg(args, 'version');

  if (source.demo) {
    const d = demoData();
    const notes = groupPulls(
      version ?? DEMO_VERSION,
      d.pulls,
      new Set(d.previousContributors),
      { since: since ?? DEMO_SINCE_TAG, repoSlug: DEMO_REPO },
    );
    return { text: notesToMarkdown(notes), data: notes };
  }

  const [pulls, sinceDate] = since
    ? await Promise.all([
        source.gh.mergedPulls(source.owner, source.name, since),
        source.gh.tagCommitDate(source.owner, source.name, since),
      ])
    : [await source.gh.mergedPulls(source.owner, source.name), null];
  const resolvedVersion = version ?? (since ? `Since ${since}` : 'Unreleased');

  let previous: Set<string> | undefined;
  let warning: string | undefined;
  if (since) {
    if (sinceDate) {
      // Previous contributors from merged PRs and commit history, the
      // same two sources the CLI uses, so a contributor beyond the
      // merged-PR cap is not misread as a first-timer.
      const sinceMs = Date.parse(sinceDate);
      const [all, commits] = await Promise.all([
        source.gh.mergedPulls(source.owner, source.name),
        source.gh.listCommits(source.owner, source.name),
      ]);
      previous = new Set(
        all
          .filter((pr) => pr.merged_at && Date.parse(pr.merged_at) <= sinceMs)
          .map((pr) => pr.user?.login ?? 'ghost'),
      );
      for (const login of previousContributorsFromCommits(commits, sinceDate)) {
        previous.add(login);
      }
    } else {
      warning =
        `Note: could not resolve tag "${since}" in ${source.repo}. `
        + 'Showing all merged pull requests instead. Check the tag name or drop the since argument.';
    }
  }
  const notes = groupPulls(resolvedVersion, pulls, previous, {
    since,
    repoSlug: source.repo,
  });
  return {
    text: warning ? `${notesToMarkdown(notes)}\n${warning}\n` : notesToMarkdown(notes),
    data: warning ? { ...notes, warning } : notes,
  };
}

// ---------------------------------------------------------------------------
// maintainer_insights
// ---------------------------------------------------------------------------

async function insightsTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const since = stringArg(args, 'since');

  let report;
  let context: { openIssues: number | null; openPulls: number; mergedPulls: number };
  if (source.demo) {
    const d = demoData();
    report = analyzeInsights(d.commits, {
      repo: DEMO_REPO,
      since,
      now: new Date(DEMO_DATE),
    });
    context = {
      openIssues: d.openIssues.length,
      openPulls: d.openPulls.length,
      mergedPulls: d.pulls.length,
    };
  } else {
    const [commits, merged, open] = await Promise.all([
      source.gh.listCommits(source.owner, source.name),
      source.gh.mergedPulls(source.owner, source.name),
      source.gh.openPulls(source.owner, source.name),
    ]);
    report = analyzeInsights(commits, { repo: source.repo, since });
    context = { openIssues: null, openPulls: open.length, mergedPulls: merged.length };
  }

  const contextLines = [
    '### Repository context',
    '',
    ...(context.openIssues !== null
      ? [`- Open issues: ${formatCount(context.openIssues)}`]
      : []),
    `- Open pull requests: ${formatCount(context.openPulls)}`,
    `- Merged pull requests counted: ${formatCount(context.mergedPulls)}`,
  ].join('\n');
  return {
    text: appendNote(insightsToMarkdown(report), contextLines),
    data: { ...report, context },
  };
}

// ---------------------------------------------------------------------------
// maintainer_review_queue
// ---------------------------------------------------------------------------

async function reviewQueueTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const limit = positiveIntArg(args, 'limit') ?? 30;

  let ranked;
  if (source.demo) {
    const inputs: ReviewQueueInput[] = demoData().openPulls.map((pr) => ({
      number: pr.number,
      title: pr.title,
      author: pr.user?.login ?? 'ghost',
      createdAt: pr.created_at ?? pr.updated_at,
      updatedAt: pr.updated_at,
      additions: pr.additions,
      deletions: pr.deletions,
      changedFiles: pr.changed_files,
      reviews: [],
      checks: { state: 'unknown', total: 0 },
    }));
    ranked = rankReviewQueue(inputs, new Date(DEMO_DATE));
  } else {
    // Same enrichment as the CLI review-queue command: per-PR detail,
    // reviews, and check status for the oldest-waiting open PRs.
    const pulls = (await source.gh.openPulls(source.owner, source.name)).slice(0, limit);
    const inputs = await mapWithConcurrency(pulls, 5, async (pr): Promise<ReviewQueueInput> => {
      const [detail, reviews] = await Promise.all([
        source.gh.pull(source.owner, source.name, pr.number),
        source.gh.listReviews(source.owner, source.name, pr.number),
      ]);
      const sha = detail.head?.sha ?? pr.head?.sha;
      const checks = sha
        ? await source.gh.checkRuns(source.owner, source.name, sha)
        : { state: 'unknown', total: 0 };
      const checkState =
        checks.state === 'success' || checks.state === 'pending' || checks.state === 'failure'
          ? checks.state
          : 'unknown';
      return {
        number: pr.number,
        title: pr.title,
        author: pr.user?.login ?? 'ghost',
        createdAt: detail.created_at ?? pr.created_at ?? pr.updated_at,
        updatedAt: pr.updated_at,
        additions: detail.additions,
        deletions: detail.deletions,
        changedFiles: detail.changed_files,
        reviews: reviews.map((r) => ({ state: r.state })),
        checks: { state: checkState, total: checks.total },
      };
    });
    ranked = rankReviewQueue(inputs);
  }

  const top = ranked.slice(0, limit);
  const note =
    ranked.length > top.length
      ? `Showing the ${top.length} highest-urgency of ${ranked.length} open pull requests.`
      : undefined;
  return {
    text: reviewQueueToMarkdown(top, note),
    data: { repo: source.repo, demo: source.demo, limit, queue: top },
  };
}

// ---------------------------------------------------------------------------
// maintainer_codeowners
// ---------------------------------------------------------------------------

async function codeownersTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const limit = positiveIntArg(args, 'limit') ?? DEFAULT_CODEOWNERS_LIMIT;

  if (source.demo) {
    const d = demoData();
    const sampled = d.openPulls.slice(0, limit);
    const report = analyzeCodeowners(
      demoCodeownerRules(),
      sampled.map((pr) => ({
        number: pr.number,
        title: pr.title,
        author: pr.user?.login ?? 'ghost',
        files: (d.prFiles[pr.number] ?? []).map((f) => f.filename),
      })),
      { repo: DEMO_REPO, file: '.github/CODEOWNERS (demo fixture)' },
    );
    const missing = sampled.filter((pr) => d.prFiles[pr.number] === undefined);
    const note =
      'Demo fixture CODEOWNERS rules (7 rules) over the demo open pull requests.'
      + (missing.length > 0
        ? ` No fixture file list for ${missing.map((pr) => `PR #${pr.number}`).join(', ')}, so those pull requests contribute no files.`
        : '');
    return { text: appendNote(codeownersToMarkdown(report), note), data: report };
  }

  const report = await fetchCodeownersCoverage(source.gh, source.owner, source.name, { limit });
  return { text: codeownersToMarkdown(report), data: report };
}

// ---------------------------------------------------------------------------
// maintainer_response_time
// ---------------------------------------------------------------------------

async function responseTimeTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const days = positiveIntArg(args, 'days') ?? DEFAULT_RESPONSE_WINDOW_DAYS;
  const slaHours = nonNegativeNumberArg(args, 'slaHours') ?? DEFAULT_SLA_HOURS;

  if (source.demo) {
    const cutoffMs = new Date(DEMO_DATE).getTime() - days * 24 * 60 * 60 * 1000;
    const items = demoResponseItems().filter(
      (item) => new Date(item.createdAt).getTime() >= cutoffMs,
    );
    const report = analyzeResponseTime(items, {
      repo: DEMO_REPO,
      windowDays: days,
      slaHours,
      now: new Date(DEMO_DATE),
    });
    return {
      text: appendNote(
        responseTimeToMarkdown(report),
        `Demo fixture items anchored at ${DEMO_DATE}. Median, 90th percentile, and SLA share are computed from the fixture items.`,
      ),
      data: report,
    };
  }

  const items = await fetchResponseTime(source.gh, source.owner, source.name, {
    windowDays: days,
    limit: DEFAULT_RESPONSE_LIMIT,
  });
  const report = analyzeResponseTime(items, {
    repo: source.repo,
    windowDays: days,
    slaHours,
  });
  return { text: responseTimeToMarkdown(report), data: report };
}

// ---------------------------------------------------------------------------
// maintainer_release_ready
// ---------------------------------------------------------------------------

async function releaseReadyTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const version = stringArg(args, 'version');

  if (source.demo) {
    const report = buildReleaseReadyReport(demoReleaseReadyInputs(), {
      repo: DEMO_REPO,
      version: version ?? DEMO_VERSION,
      branch: 'main',
    });
    return {
      text: appendNote(
        releaseReadyToMarkdown(report),
        'Demo fixture: CI passing, branch protected, CHANGELOG present, and open issue #49 carries a blocker label in the fixture, so the gate fails on the blocker.',
      ),
      data: report,
    };
  }

  const report = await fetchReleaseReady(source.gh, source.owner, source.name, { version });
  return { text: releaseReadyToMarkdown(report), data: report };
}

// ---------------------------------------------------------------------------
// maintainer_discussions
// ---------------------------------------------------------------------------

function discussionMatches(
  discussions: DiscussionInput[],
  issues: GhIssue[],
): ReturnType<typeof matchDiscussionsToIssues> {
  return matchDiscussionsToIssues(
    discussions.map((d) => ({ id: String(d.number), title: d.title })),
    issues.map((issue) => ({
      id: String(issue.number),
      title: issue.title,
      body: issue.body ?? '',
    })),
  );
}

async function discussionsTool(args: Record<string, unknown>): Promise<ToolResult> {
  const source = sourceFor(args);
  const days = positiveIntArg(args, 'days') ?? DEFAULT_DISCUSSIONS_DAYS;
  const limit = positiveIntArg(args, 'limit') ?? DEFAULT_DISCUSSIONS_LIMIT;

  if (source.demo) {
    const d = demoData();
    const sampled = d.discussions.slice(0, limit);
    const report = summarizeDiscussions(
      sampled,
      days,
      new Date(DEMO_DATE),
      DEMO_REPO,
      d.discussions.length,
      true,
    );
    const matches = discussionMatches(sampled, d.openIssues);
    return {
      text: discussionsText(report, matches),
      data: { ...report, demo: true, matches },
    };
  }

  if (!resolveToken()) {
    const message =
      'Live discussions need a GitHub token: Discussions are GraphQL-only and the '
      + 'GraphQL API does not accept unauthenticated requests. Set GITHUB_TOKEN or '
      + 'GH_TOKEN in the server environment, or omit repo to use demo data.';
    return {
      text: `# Discussions: ${source.repo}\n\n${message}`,
      data: { repo: source.repo, demo: false, error: message, matches: [] },
    };
  }

  const [{ discussionsEnabled, total, discussions }, issues] = await Promise.all([
    fetchDiscussions(source.gh, source.owner, source.name, limit),
    source.gh.openIssues(source.owner, source.name),
  ]);
  const report = summarizeDiscussions(
    discussions,
    days,
    new Date(),
    source.repo,
    total,
    discussionsEnabled,
  );
  const matches = discussionMatches(discussions, issues);
  return {
    text: discussionsText(report, matches),
    data: { ...report, demo: false, matches },
  };
}

function discussionsText(
  report: ReturnType<typeof summarizeDiscussions>,
  matches: ReturnType<typeof matchDiscussionsToIssues>,
): string {
  const lines = ['## Discussions matched to open issues', ''];
  if (matches.length === 0) {
    lines.push('No discussion matched an open issue at the 0.35 similarity threshold.');
  } else {
    for (const match of matches) {
      lines.push(
        `- Discussion #${match.discussionId} matches issue #${match.issueId} (similarity ${match.similarity.toFixed(3)})`,
      );
    }
  }
  return appendNote(discussionsToMarkdown(report), lines.join('\n'));
}

// ---------------------------------------------------------------------------
// Routes without a dedicated tool (used by maintainer_ask)
// ---------------------------------------------------------------------------

async function staleRoute(repo: string | undefined): Promise<ToolResult> {
  const source = sourceFor(repo ? { repo } : {});
  const config = configFor(source);
  const daysIssue = config.staleDaysIssue ?? DEFAULT_CONFIG.staleDaysIssue;
  const daysPR = config.staleDaysPR ?? DEFAULT_CONFIG.staleDaysPR;
  const exempt = config.staleExemptLabels ?? [];
  let report: StaleReport;
  if (source.demo) {
    const d = demoData();
    report = {
      issues: findStale(d.openIssues, daysIssue, new Date(DEMO_DATE), exempt),
      prs: findStale(d.openPulls, daysPR, new Date(DEMO_DATE), exempt),
      daysIssue,
      daysPR,
    };
  } else {
    const [issues, pulls] = await Promise.all([
      source.gh.openIssues(source.owner, source.name),
      source.gh.openPulls(source.owner, source.name),
    ]);
    report = {
      issues: findStale(issues, daysIssue, new Date(), exempt),
      prs: findStale(pulls, daysPR, new Date(), exempt),
      daysIssue,
      daysPR,
    };
  }
  return { text: staleToMarkdown(report, source.repo), data: report };
}

async function contributorsRoute(repo: string | undefined): Promise<ToolResult> {
  const source = sourceFor(repo ? { repo } : {});
  if (source.demo) {
    const summary = summarizeContributors(demoData().commits);
    return {
      text: contributorsToMarkdown(summary, 'demo window', DEMO_REPO),
      data: { repo: DEMO_REPO, demo: true, contributors: summary },
    };
  }
  const commits = await source.gh.listCommits(source.owner, source.name);
  const summary = summarizeContributors(commits);
  const windowLabel = 'all time (latest 300 commits)';
  return {
    text: contributorsToMarkdown(summary, windowLabel, source.repo),
    data: { repo: source.repo, demo: false, window: windowLabel, contributors: summary },
  };
}

async function firstIssueRoute(repo: string | undefined): Promise<ToolResult> {
  const source = sourceFor(repo ? { repo } : {});
  const limit = 10;
  if (source.demo) {
    const top = rankFirstIssues(demoData().openIssues, new Date(DEMO_DATE)).slice(0, limit);
    return {
      text: firstIssuesToMarkdown(top),
      data: { repo: DEMO_REPO, demo: true, limit, issues: top },
    };
  }
  const issues = await source.gh.openIssues(source.owner, source.name);
  const top = rankFirstIssues(
    issues.map((issue) => ({
      number: issue.number,
      title: issue.title,
      body: issue.body,
      labels: issue.labels,
      comments: issue.comments ?? 0,
      created_at: issue.created_at,
    })),
  ).slice(0, limit);
  return {
    text: firstIssuesToMarkdown(top),
    data: { repo: source.repo, demo: false, limit, issues: top },
  };
}

async function weeklyRoute(repo: string | undefined): Promise<ToolResult> {
  const source = sourceFor(repo ? { repo } : {});
  const config = configFor(source);
  const daysIssue = config.staleDaysIssue ?? DEFAULT_CONFIG.staleDaysIssue;
  const daysPR = config.staleDaysPR ?? DEFAULT_CONFIG.staleDaysPR;
  const exempt = config.staleExemptLabels ?? [];
  let digest: WeeklyDigest;
  if (source.demo) {
    const d = demoData();
    digest = {
      repo: DEMO_REPO,
      health: scoreHealth(d.healthInputs),
      stale: {
        issues: findStale(d.openIssues, daysIssue, new Date(DEMO_DATE), exempt),
        prs: findStale(d.openPulls, daysPR, new Date(DEMO_DATE), exempt),
        daysIssue,
        daysPR,
      },
      contributors: summarizeContributors(d.commits),
      contributorsWindow: 'demo window',
    };
  } else {
    const [inputs, issues, pulls, commits] = await Promise.all([
      fetchHealthInputs(source.gh, source.owner, source.name),
      source.gh.openIssues(source.owner, source.name),
      source.gh.openPulls(source.owner, source.name),
      source.gh.listCommits(source.owner, source.name),
    ]);
    digest = {
      repo: source.repo,
      health: scoreHealth(inputs),
      stale: {
        issues: findStale(issues, daysIssue, new Date(), exempt),
        prs: findStale(pulls, daysPR, new Date(), exempt),
        daysIssue,
        daysPR,
      },
      contributors: summarizeContributors(commits),
      contributorsWindow: 'all time (latest 300 commits)',
    };
  }
  return { text: weeklyToMarkdown(digest), data: digest };
}

// ---------------------------------------------------------------------------
// maintainer_demo_overview
// ---------------------------------------------------------------------------

/**
 * Embed a rendered report under a section heading: drop its own title
 * line, demote its headings one level, and drop its footer.
 */
function embedReport(markdown: string): string {
  const lines = stripFooter(markdown).split('\n');
  if (lines[0]?.startsWith('# ')) lines.shift();
  while (lines.length > 0 && lines[0] === '') lines.shift();
  const out = lines.map((line) => (/^#{1,5} /.test(line) ? `#${line}` : line));
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

async function demoOverviewTool(): Promise<ToolResult> {
  const health = await healthTool({ demo: true });
  const hybrid = await hybridPrReviewTool({ demo: true, prNumber: DEMO_PR_NUMBER });
  const triage = await semanticTriageTool({ demo: true });
  const releaseReady = await releaseReadyTool({ demo: true, version: DEMO_VERSION });
  const responseTime = await responseTimeTool({ demo: true });
  const text = [
    `# Demo overview: ${DEMO_REPO}`,
    '',
    'Zero-network snapshot from the built-in demo fixtures. No GitHub API calls were made.',
    '',
    '## Health',
    '',
    embedReport(health.text),
    '',
    '## Hybrid PR review',
    '',
    embedReport(hybrid.text),
    '',
    '## Semantic triage',
    '',
    embedReport(triage.text),
    '',
    '## Release gate',
    '',
    embedReport(releaseReady.text),
    '',
    '## First response',
    '',
    embedReport(responseTime.text),
    '',
    '> Generated by maintainer-kit.',
  ].join('\n');
  return {
    text,
    data: {
      repo: DEMO_REPO,
      demo: true,
      health: health.data,
      hybridPrReview: hybrid.data,
      semanticTriage: triage.data,
      releaseReady: releaseReady.data,
      responseTime: responseTime.data,
    },
  };
}

// ---------------------------------------------------------------------------
// maintainer_ask
// ---------------------------------------------------------------------------

const ROUTE_TOOLS: Partial<Record<IntentRoute, string>> = {
  health: 'maintainer_health',
  'pr-review': 'maintainer_hybrid_pr_review',
  triage: 'maintainer_semantic_triage',
  'release-notes': 'maintainer_release_notes',
  insights: 'maintainer_insights',
  'review-queue': 'maintainer_review_queue',
  codeowners: 'maintainer_codeowners',
  'response-time': 'maintainer_response_time',
  'release-ready': 'maintainer_release_ready',
  discussions: 'maintainer_discussions',
  'demo-overview': 'maintainer_demo_overview',
};

/** Version named in the query, for example v0.4.0, when present. */
function versionInQuery(query: string): string | undefined {
  const match = query.match(/\bv?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\b/);
  return match ? match[0] : undefined;
}

/** PR number named in the query (#42, PR 42, pull request 42). */
function prNumberInQuery(query: string): number | undefined {
  const match =
    query.match(/#(\d+)/)
    ?? query.match(/\bPR\s*#?(\d+)\b/i)
    ?? query.match(/pull request\s*#?(\d+)/i);
  if (!match) return undefined;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

async function runRoute(
  route: IntentRoute,
  query: string,
  repo: string | undefined,
): Promise<{ tool: string; result: ToolResult }> {
  if (route === 'benchmark') {
    return {
      tool: 'benchmark',
      result: {
        text: [
          'The ablation benchmark is a local measurement, not a repo query, so it is not run through the assistant.',
          '',
          'Run the benchmark command instead:',
          '',
          '`maintainer-kit benchmark`',
          '',
          'It measures context compression, duplicate detection, redaction, grounding, and intent routing against their baselines and reports the measured numbers.',
        ].join('\n'),
        data: { route: 'benchmark' },
      },
    };
  }
  if (route === 'stale') return { tool: 'stale', result: await staleRoute(repo) };
  if (route === 'contributors') {
    return { tool: 'contributors', result: await contributorsRoute(repo) };
  }
  if (route === 'first-issue') {
    return { tool: 'first-issue', result: await firstIssueRoute(repo) };
  }
  if (route === 'weekly') return { tool: 'weekly', result: await weeklyRoute(repo) };

  const tool = ROUTE_TOOLS[route];
  if (!tool) throw new Error(`No tool mapped for route: ${route}`);
  const args: Record<string, unknown> = repo ? { repo } : { demo: true };
  if (route === 'demo-overview') {
    return { tool, result: await runMaintainerTool(tool, {}) };
  }
  if (route === 'pr-review') {
    const prNumber = prNumberInQuery(query);
    if (prNumber !== undefined) args.prNumber = prNumber;
  }
  if (route === 'release-ready') {
    const version = versionInQuery(query);
    if (version !== undefined) args.version = version;
  }
  if (route === 'release-notes') {
    // A version after since/from names the starting tag, not the
    // release version, so it goes to the since argument instead.
    const sinceMatch = query.match(
      /(?:since|from)\s+(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i,
    );
    if (sinceMatch) args.since = sinceMatch[1];
    const version = versionInQuery(query);
    if (version !== undefined && version !== args.since) args.version = version;
  }
  return { tool, result: await runMaintainerTool(tool, args) };
}

async function askTool(args: Record<string, unknown>): Promise<ToolResult> {
  const query = stringArg(args, 'query');
  if (!query) {
    throw new Error('maintainer_ask needs a non-empty query argument.');
  }
  const repo = stringArg(args, 'repo');
  const routed = routeIntent(query);
  const routes: IntentRoute[] = [routed.route, ...routed.also];

  const sections: string[] = [
    '# Maintainer assistant',
    '',
    'Routing trace:',
    ...routed.trace.map((line) => `- ${line}`),
  ];
  const results: Array<{ route: IntentRoute; tool: string; data: unknown }> = [];

  for (const [index, route] of routes.entries()) {
    sections.push('', index === 0 ? `## Result: ${route}` : `## Also: ${route}`, '');
    try {
      const { tool, result } = await runRoute(route, query, repo);
      sections.push(result.text);
      results.push({ route, tool, data: result.data });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sections.push(`Could not run the ${route} route: ${message}`);
      results.push({ route, tool: ROUTE_TOOLS[route] ?? route, data: { route, error: message } });
    }
  }

  return {
    text: sections.join('\n'),
    data: {
      route: routed.route,
      confidence: routed.confidence,
      matched: routed.matched,
      also: routed.also,
      trace: routed.trace,
      repo: repo ?? DEMO_REPO,
      demo: repo === undefined,
      results,
    },
  };
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

export async function runMaintainerTool(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`Invalid arguments for tool ${name}: expected an object.`);
  }
  switch (name) {
    case 'maintainer_health':
      return healthTool(args);
    case 'maintainer_hybrid_pr_review':
      return hybridPrReviewTool(args);
    case 'maintainer_semantic_triage':
      return semanticTriageTool(args);
    case 'maintainer_release_notes':
      return releaseNotesTool(args);
    case 'maintainer_insights':
      return insightsTool(args);
    case 'maintainer_review_queue':
      return reviewQueueTool(args);
    case 'maintainer_codeowners':
      return codeownersTool(args);
    case 'maintainer_response_time':
      return responseTimeTool(args);
    case 'maintainer_release_ready':
      return releaseReadyTool(args);
    case 'maintainer_discussions':
      return discussionsTool(args);
    case 'maintainer_ask':
      return askTool(args);
    case 'maintainer_demo_overview':
      return demoOverviewTool();
    default:
      throw new Error(
        `Unknown maintainer tool: ${name}. Available tools: ${MCP_TOOLS.map((t) => t.name).join(', ')}.`,
      );
  }
}
