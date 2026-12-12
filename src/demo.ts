// Demo mode: realistic fixture data for a fictional repo, so every
// read-only command can run with NO network and NO token. The CLI's
// `demo <subcommand>` dispatches to the same pure functions the live
// commands use, fed with these fixtures instead of GitHub API data.
//
// The fixtures are deterministic (fixed dates anchored at DEMO_DATE,
// fresh objects on every call) and internally consistent: the health
// inputs count the fixture issues/PRs/commits, the release notes group
// the fixture PRs, and the labels plan compares the default config
// labels against the fixture's existing labels.

import type { GhCommit, GhFile, GhIssue, GhPull } from './github.js';
import type { HealthInputs } from './health.js';
import type { AuditSummary, LicenseSummary, OutdatedSummary } from './audit.js';
import type { ExistingLabel } from './labels.js';
import type { DiscussionInput } from './discussions.js';

/** The fictional repo the demo pretends to work on. */
export const DEMO_REPO = 'demo/maintainer-kit';

/** Reference instant the fixtures are anchored to (fixed, so demo
 *  output is deterministic). Stale/first-issue scoring in the CLI
 *  should pass this as `now` for reproducible demo output. */
export const DEMO_DATE = '2026-12-01T12:00:00Z';

/** Version the merged fixture PRs belong to. */
export const DEMO_VERSION = 'v0.4.0';

/** Tag the release notes cover changes since. */
export const DEMO_SINCE_TAG = 'v0.3.0';

/** PR reviewed by `demo pr-review` when no number is given. */
export const DEMO_PR_NUMBER = 42;

export interface DemoData {
  /** "owner/repo" slug — always DEMO_REPO. */
  repo: string;
  /** Release version the merged PRs belong to. */
  version: string;
  /** Tag the notes cover changes since. */
  sinceTag: string;
  /** Merged PRs, newest first — the release-notes input. */
  pulls: GhPull[];
  /** Open PRs, oldest first. */
  openPulls: GhPull[];
  /** Open issues (not PRs). */
  openIssues: GhIssue[];
  /** Commits, newest first — the contributors input. */
  commits: GhCommit[];
  /** Changed files per PR number — the pr-review input. */
  prFiles: Record<number, GhFile[]>;
  /** Health inputs that count the fixtures above. */
  healthInputs: HealthInputs;
  /** Audit fixture (vulnerabilities, outdated, licenses). */
  audit: AuditSummary;
  outdated: OutdatedSummary;
  licenses: LicenseSummary;
  /** Labels already on the fixture repo — the labels-sync input. */
  existingLabels: ExistingLabel[];
  /** Discussions, newest first — the discussions input. One unanswered
   *  and stale (#4), one unanswered and fresh (#1), one answered (#5),
   *  and two non-answerable (#2, #3). */
  discussions: DiscussionInput[];
  /** Logins who contributed before sinceTag (carol is the first-timer). */
  previousContributors: string[];
}

function pull(
  number: number,
  title: string,
  body: string | null,
  login: string,
  labels: string[],
  opts: {
    additions: number;
    deletions: number;
    changedFiles: number;
    mergedAt: string | null;
    updatedAt: string;
    state: 'open' | 'closed';
  },
): GhPull {
  return {
    number,
    title,
    body,
    user: { login },
    labels: labels.map((name) => ({ name })),
    additions: opts.additions,
    deletions: opts.deletions,
    changed_files: opts.changedFiles,
    merged_at: opts.mergedAt,
    updated_at: opts.updatedAt,
    state: opts.state,
  };
}

function issue(
  number: number,
  title: string,
  body: string | null,
  login: string,
  labels: string[],
  createdAt: string,
  updatedAt: string,
  comments: number,
): GhIssue {
  return {
    number,
    title,
    body,
    user: { login },
    labels: labels.map((name) => ({ name })),
    created_at: createdAt,
    updated_at: updatedAt,
    comments,
  };
}

function commit(login: string, date: string): GhCommit {
  return {
    commit: { author: { name: login, date } },
    author: { login },
  };
}

function file(
  filename: string,
  status: string,
  additions: number,
  deletions: number,
  patch?: string,
): GhFile {
  return {
    filename,
    status,
    additions,
    deletions,
    ...(patch !== undefined ? { patch } : {}),
  };
}

/**
 * Build the demo fixtures. Returns fresh objects on every call, so
 * callers can mutate the result without affecting later calls, and
 * two calls return deep-equal data.
 */
export function demoData(): DemoData {
  const pulls: GhPull[] = [
    pull(42, 'Add labels sync command', 'Syncs the labels in .maintainerkit.json with the repo, dry-run by default.', 'alice', ['enhancement'], {
      additions: 180, deletions: 12, changedFiles: 3,
      mergedAt: '2026-11-28T15:04:00Z', updatedAt: '2026-11-28T15:04:00Z', state: 'closed',
    }),
    pull(41, 'Fix stale day count on boundary dates', 'findStale counted a partial day as a whole day; floor the difference instead.', 'bob', ['bug'], {
      additions: 24, deletions: 9, changedFiles: 2,
      mergedAt: '2026-11-27T10:22:00Z', updatedAt: '2026-11-27T10:22:00Z', state: 'closed',
    }),
    pull(40, 'Document demo mode in the quick start', 'Adds `maintainer-kit demo` to the README so newcomers can try every command offline.', 'carol', ['documentation'], {
      additions: 38, deletions: 2, changedFiles: 2,
      mergedAt: '2026-11-26T09:11:00Z', updatedAt: '2026-11-26T09:11:00Z', state: 'closed',
    }),
    pull(39, 'Drop Node 18 support', 'BREAKING CHANGE: the minimum Node version is now 20. Bumps undici to v6.', 'alice', ['enhancement', 'breaking-change'], {
      additions: 15, deletions: 31, changedFiles: 2,
      mergedAt: '2026-11-25T17:40:00Z', updatedAt: '2026-11-25T17:40:00Z', state: 'closed',
    }),
    pull(38, 'Handle null author in release notes', 'PRs from deleted accounts crashed groupPulls; fall back to @ghost.', 'dave', ['bug'], {
      additions: 11, deletions: 4, changedFiles: 1,
      mergedAt: '2026-11-24T13:55:00Z', updatedAt: '2026-11-24T13:55:00Z', state: 'closed',
    }),
  ];

  const openPulls: GhPull[] = [
    pull(50, 'Add demo fixtures for offline runs', 'Fictional repo data so every command works with no token.', 'carol', ['enhancement'], {
      additions: 320, deletions: 0, changedFiles: 2,
      mergedAt: null, updatedAt: '2026-11-30T09:00:00Z', state: 'open',
    }),
    pull(51, 'Refactor audit output', 'Split the vulnerability table from the license summary.', 'bob', ['enhancement'], {
      additions: 64, deletions: 48, changedFiles: 3,
      mergedAt: null, updatedAt: '2026-11-10T14:30:00Z', state: 'open',
    }),
  ];

  const openIssues: GhIssue[] = [
    issue(45, 'Crash on startup when .maintainerkit.json is empty', 'Running any command with an empty config file crashes on startup instead of using defaults.', 'bob', ['bug'], '2026-11-29T08:12:00Z', '2026-11-30T10:00:00Z', 2),
    issue(46, 'How do I run the demo offline?', 'Is there a way to try the commands without a GitHub token?', 'carol', ['question'], '2026-11-28T16:40:00Z', '2026-11-29T09:00:00Z', 0),
    issue(47, 'Typo in README quick start', 'The quick-start example shows `maintainer-kit health` with the repo and flags swapped.', 'dave', ['documentation', 'good-first-issue'], '2026-11-27T11:20:00Z', '2026-11-28T08:00:00Z', 1),
    issue(48, 'Slow triage on large repos', 'Triage takes minutes on repos with 1000 open issues.', 'alice', ['performance'], '2026-09-10T10:00:00Z', '2026-09-15T10:00:00Z', 12),
    issue(49, 'CVE-2026-12345 in bundled dependency', 'The bundled lodash version is affected by a prototype pollution CVE.', 'bob', ['security'], '2026-11-30T07:30:00Z', '2026-11-30T07:30:00Z', 3),
    // Near-duplicate of #45 (same tokens minus 'when'): the demo for
    // `triage --close-duplicates` needs a pair above the 0.8 threshold.
    issue(50, 'Crash on startup: empty .maintainerkit.json', 'Same crash as reported before: the app crashes at startup when the config file is empty.', 'dave', ['bug'], '2026-11-30T09:15:00Z', '2026-11-30T10:00:00Z', 0),
  ];

  // 12 commits: alice 6, bob 3, carol 2, dave 1 — matching
  // healthInputs.contributorCommitCounts below. Carol's commits are
  // all after the v0.3.0 tag date (2026-11-20), so she is the
  // first-timer in the release notes.
  const commits: GhCommit[] = [
    commit('alice', '2026-11-28T15:00:00Z'),
    commit('carol', '2026-11-28T09:00:00Z'),
    commit('bob', '2026-11-27T10:15:00Z'),
    commit('alice', '2026-11-26T18:30:00Z'),
    commit('carol', '2026-11-26T09:05:00Z'),
    commit('alice', '2026-11-25T17:35:00Z'),
    commit('bob', '2026-11-24T13:50:00Z'),
    commit('dave', '2026-11-24T13:40:00Z'),
    commit('alice', '2026-11-22T11:00:00Z'),
    commit('alice', '2026-11-21T16:20:00Z'),
    commit('bob', '2026-11-19T09:45:00Z'),
    commit('alice', '2026-11-18T14:10:00Z'),
  ];

  const prFiles: Record<number, GhFile[]> = {
    42: [
      file('src/labels.ts', 'added', 120, 0, '+export function planLabelSync(\n+  desired: Record<string, LabelSpec>,\n+  existing: ExistingLabel[],\n+): LabelChange[] {'),
      file('src/labels.test.ts', 'added', 150, 0),
      file('src/config.ts', 'modified', 40, 5),
    ],
    41: [
      file('src/stale.ts', 'modified', 12, 6),
      file('src/stale.test.ts', 'modified', 12, 3),
    ],
    40: [
      file('README.md', 'modified', 30, 2),
      file('docs/index.md', 'modified', 8, 0),
    ],
    39: [
      file(
        'package.json',
        'modified',
        2,
        2,
        '@@ -10,7 +10,7 @@\n   "dependencies": {\n-    "undici": "^5.0.0",\n+    "undici": "^6.0.0",\n     "typescript": "^5.6.0"\n   }',
      ),
      file('package-lock.json', 'modified', 13, 29),
    ],
    38: [
      file('src/release-notes.ts', 'modified', 11, 4),
    ],
    50: [
      file('src/demo.ts', 'added', 240, 0),
      file('src/demo.test.ts', 'added', 80, 0),
    ],
  };

  // Counts match the fixtures: 6 open issues (1 stale at 30 days:
  // #48, last updated 2026-09-15), 2 open PRs (1 stale at 14 days:
  // #51, last updated 2026-11-10), 12 commits split 6/3/2/1.
  const healthInputs: HealthInputs = {
    hasReadme: true,
    hasLicense: true,
    licenseSpdx: 'MIT',
    hasContributing: true,
    hasCodeOfConduct: true,
    ciWorkflows: ['ci.yml', 'release.yml'],
    hasIssueTemplates: true,
    hasPrTemplate: true,
    openIssues: 6,
    closedIssues: 38,
    openPRs: 2,
    closedPRs: 41,
    staleIssues: 1,
    stalePRs: 1,
    contributorCommitCounts: [6, 3, 2, 1],
    medianFirstResponseHours: 6,
  };

  const audit: AuditSummary = {
    total: 3,
    critical: 0,
    high: 1,
    moderate: 1,
    low: 1,
    info: 0,
    top: [
      { name: 'lodash', severity: 'high', title: 'Prototype Pollution in lodash' },
      { name: 'minimist', severity: 'moderate', title: 'Prototype Pollution in minimist' },
      { name: 'debug', severity: 'low', title: 'Regular Expression Denial of Service in debug' },
    ],
    details: [
      {
        name: 'lodash',
        severity: 'high',
        title: 'Prototype Pollution in lodash',
        url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm',
        range: '<4.17.21',
        fixAvailable: { name: 'lodash', version: '4.17.21', isSemVerMajor: false },
        fixSuggestion: 'update lodash to >=4.17.21',
      },
      {
        name: 'minimist',
        severity: 'moderate',
        title: 'Prototype Pollution in minimist',
        url: 'https://github.com/advisories/GHSA-xvch-5gv4-984h',
        range: '<1.2.6',
        fixAvailable: { name: 'minimist', version: '1.2.6', isSemVerMajor: false },
        fixSuggestion: 'update minimist to >=1.2.6',
      },
      {
        name: 'debug',
        severity: 'low',
        title: 'Regular Expression Denial of Service in debug',
        url: 'https://github.com/advisories/GHSA-9vvw-cc9w-3rf7',
        range: '<2.6.9',
        fixAvailable: false,
      },
    ],
  };

  const outdated: OutdatedSummary = {
    count: 2,
    major: [{ name: 'undici', current: '5.28.0', wanted: '5.28.4', latest: '6.19.0' }],
    minor: [{ name: 'typescript', current: '5.6.2', wanted: '5.6.3', latest: '5.7.2' }],
  };

  const licenses: LicenseSummary = {
    available: true,
    total: 4,
    counts: { MIT: 3, 'Apache-2.0': 1 },
    nonPermissive: [],
  };

  // Against DEFAULT_CONFIG.labels: bug and security already match
  // (noops), enhancement has the wrong color (update), and the other
  // nine default labels are missing (creates).
  const existingLabels: ExistingLabel[] = [
    { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
    { name: 'security', color: '5319e7', description: 'Security vulnerability or hardening' },
    { name: 'enhancement', color: '000000', description: 'New feature or request' },
  ];

  // Newest first (the live query orders by updatedAt desc): #1
  // unanswered and fresh, #5 answered, #3 and #2 non-answerable, #4
  // unanswered and stale (last updated 2026-10-20, over 30 days before
  // DEMO_DATE).
  const discussions: DiscussionInput[] = [
    { number: 1, title: 'How do I configure stale thresholds?', category: 'Q&A', answerable: true, createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-29T10:00:00Z', author: 'carol', comments: 2, answerChosenAt: null },
    { number: 5, title: 'How do I add a new command?', category: 'Q&A', answerable: true, createdAt: '2026-11-15T10:00:00Z', updatedAt: '2026-11-28T10:00:00Z', author: 'carol', comments: 3, answerChosenAt: '2026-11-28T10:00:00Z' },
    { number: 3, title: 'Release v0.4.0 is out', category: 'Announcements', answerable: false, createdAt: '2026-11-26T10:00:00Z', updatedAt: '2026-11-26T10:00:00Z', author: 'bob', comments: 0, answerChosenAt: null },
    { number: 2, title: 'Roadmap for v0.5?', category: 'General', answerable: false, createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-25T10:00:00Z', author: 'alice', comments: 5, answerChosenAt: null },
    { number: 4, title: 'Why does triage ignore my custom labels?', category: 'Q&A', answerable: true, createdAt: '2026-10-15T10:00:00Z', updatedAt: '2026-10-20T10:00:00Z', author: 'dave', comments: 1, answerChosenAt: null },
  ];

  return {
    repo: DEMO_REPO,
    version: DEMO_VERSION,
    sinceTag: DEMO_SINCE_TAG,
    pulls,
    openPulls,
    openIssues,
    commits,
    prFiles,
    healthInputs,
    audit,
    outdated,
    licenses,
    existingLabels,
    discussions,
    previousContributors: ['alice', 'bob', 'dave'],
  };
}

/** CLI invocations the README quick-start shows for demo mode. */
export const DEMO_COMMANDS: string[] = [
  'maintainer-kit demo pr-review',
  'maintainer-kit demo triage',
  'maintainer-kit demo release-notes',
  'maintainer-kit demo stale',
  'maintainer-kit demo contributors',
  'maintainer-kit demo health',
  'maintainer-kit demo first-issue',
  'maintainer-kit demo audit',
  'maintainer-kit demo weekly',
  'maintainer-kit demo labels',
  'maintainer-kit demo achievements',
  'maintainer-kit demo leaderboard',
  'maintainer-kit demo discussions',
  'maintainer-kit demo dashboard',
  'maintainer-kit demo release-ready',
  'maintainer-kit demo ask "<query>"',
  'maintainer-kit demo ai-review',
  'maintainer-kit demo semantic-triage',
  'maintainer-kit demo codeowners',
  'maintainer-kit demo response-time',
  'maintainer-kit demo review-queue',
  'maintainer-kit demo insights',
];

/** Short help text describing what demo mode does. */
export function demoHelp(): string {
  return [
    'Demo mode. Try every read-only command with no network and no token.',
    '',
    `Runs against a fictional repo (${DEMO_REPO}) with built-in fixture`,
    'data: merged and open PRs, open issues, commits, health signals,',
    'an audit report, and existing labels. Output is the same shape as',
    'the live commands produce, so it is safe to paste into docs or',
    'compare against a real run.',
    '',
    'Usage: maintainer-kit demo <subcommand>',
    '',
    ...DEMO_COMMANDS.map((c) => `  ${c}`),
    '',
    'Notes:',
    '- demo pr-review reviews PR #42 by default; pass a number to review another fixture PR.',
    '- demo labels shows the label-sync plan (dry run) for the default config labels.',
    '- demo stale --close shows the close plan (dry run); demo triage --close-duplicates shows what would close.',
    '- demo ask takes a question in English or Chinese and routes it to the matching tool, for example: maintainer-kit demo ask "can we release v0.4.0?"',
    '- demo ai-review reviews PR #42 by default; pass a number to review another fixture PR.',
    '- demo never writes anything and never contacts GitHub.',
  ].join('\n');
}

// `demo` with no subcommand prints demoHelp(); the CLI lists
// DEMO_COMMANDS in the README quick-start.
