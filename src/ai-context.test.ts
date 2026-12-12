import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_TOKEN_BUDGET,
  compactUnifiedPatch,
  compressPullContext,
  estimateTokens,
  lockfileBaselineTokens,
  rawContextTokens,
  redactSensitiveText,
  riskScoreFile,
  trimToTokenBudget,
} from './ai-context.js';
import type { GhFile, GhPull } from './github.js';
import type { PrReview } from './pr-review.js';

function pull(over: Partial<GhPull> = {}): GhPull {
  return {
    number: 42,
    title: 'Add session login',
    body: 'Adds session login with tests.',
    user: { login: 'alice' },
    labels: [],
    additions: 10,
    deletions: 2,
    changed_files: 1,
    merged_at: null,
    updated_at: '2026-12-01T00:00:00Z',
    state: 'open',
    ...over,
  };
}

function review(over: Partial<PrReview> = {}): PrReview {
  return {
    number: 42,
    title: 'Add session login',
    author: 'alice',
    files: 3,
    additions: 10,
    deletions: 2,
    risk: 'high',
    risks: [{ area: 'security-sensitive', level: 'high', detail: 'Touches auth surface' }],
    testGap: true,
    suggestedReviewers: [],
    summary: 'PR 42 summary',
    breakingChanges: [],
    dependencyChanges: [],
    generatedFiles: [],
    testGaps: ['src/auth/session.ts'],
    verdict: 'needs-work',
    verdictReasons: ['high-risk area: security-sensitive'],
    ...over,
  };
}

function file(filename: string, patch?: string): GhFile {
  return { filename, status: 'modified', additions: 5, deletions: 1, patch };
}

// Fake secrets, built by concatenation so no literal credential shape
// sits in the repo. Each one matches its redaction pattern.
const FAKE_GITHUB_TOKEN = 'ghp_' + 'a1'.repeat(18);
const FAKE_GITHUB_PAT = 'github_pat_' + 'Ab_1'.repeat(6);
const FAKE_AWS_KEY = 'AKIA' + 'A1B2C3D4E5F6G7H8';
const FAKE_API_KEY = 'sk-proj-' + 'x'.repeat(24);

test('estimateTokens counts latin text at four chars per token', () => {
  assert.equal(estimateTokens(''), 1);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens('hello world'), 3);
  assert.equal(estimateTokens('a'.repeat(100)), 25);
});

test('estimateTokens weights CJK characters at 1.5 tokens each', () => {
  assert.equal(estimateTokens('你'), 2);
  assert.equal(estimateTokens('你好世界'), 6);
  // Mixed: 2 latin chars (0.5) plus 2 CJK chars (3) rounds up to 4.
  assert.equal(estimateTokens('ab你好'), 4);
  // Mixed: 6 latin chars (1.5) plus 2 CJK chars (3) rounds up to 5.
  assert.equal(estimateTokens('hello 世界'), 5);
  assert.ok(estimateTokens('你好世界') > estimateTokens('abcd'));
});

test('redactSensitiveText removes GitHub tokens and AWS keys', () => {
  const gh = redactSensitiveText(`token is ${FAKE_GITHUB_TOKEN} ok`);
  assert.equal(gh.text, 'token is [REDACTED:github-token] ok');
  assert.equal(gh.count, 1);
  assert.equal(gh.byCategory['github-token'], 1);

  const pat = redactSensitiveText(`fine grained ${FAKE_GITHUB_PAT} here`);
  assert.equal(pat.text, 'fine grained [REDACTED:github-token] here');
  assert.equal(pat.byCategory['github-token'], 1);

  const aws = redactSensitiveText(`key ${FAKE_AWS_KEY} end`);
  assert.equal(aws.text, 'key [REDACTED:aws-key] end');
  assert.equal(aws.byCategory['aws-key'], 1);

  const sts = redactSensitiveText('ASIA' + 'Z9Y8X7W6V5U4T3S2');
  assert.equal(sts.text, '[REDACTED:aws-key]');
});

test('redactSensitiveText removes API keys and bearer tokens', () => {
  const api = redactSensitiveText(`openai ${FAKE_API_KEY} done`);
  assert.equal(api.text, 'openai [REDACTED:api-key] done');
  assert.equal(api.byCategory['api-key'], 1);

  const anthropic = redactSensitiveText('sk-ant-api03-' + 'y'.repeat(20));
  assert.equal(anthropic.text, '[REDACTED:api-key]');

  const bearer = redactSensitiveText('Authorization: Bearer abcdefghij1234567890');
  assert.equal(bearer.text, 'Authorization: Bearer [REDACTED:bearer-token]');
  assert.equal(bearer.byCategory['bearer-token'], 1);

  // The word Bearer keeps its original casing.
  const lower = redactSensitiveText('bearer abcdefghij1234');
  assert.equal(lower.text, 'bearer [REDACTED:bearer-token]');
});

test('redactSensitiveText removes whole private key blocks', () => {
  const block = [
    '-----BEGIN RSA ' + 'PRIVATE KEY-----',
    'ZmFrZSBmYWtlIGZha2U=',
    '-----END RSA ' + 'PRIVATE KEY-----',
  ].join('\n');
  const result = redactSensitiveText(`before\n${block}\nafter`);
  assert.equal(result.text, 'before\n[REDACTED:private-key]\nafter');
  assert.equal(result.count, 1);
  assert.equal(result.byCategory['private-key'], 1);
  assert.ok(!result.text.includes('ZmFrZSBmYWtlIGZha2U='));

  const plain = redactSensitiveText(
    '-----BEGIN ' + 'PRIVATE KEY-----\nZmFrZQ==\n-----END ' + 'PRIVATE KEY-----',
  );
  assert.equal(plain.text, '[REDACTED:private-key]');
});

test('redactSensitiveText removes password values and emails', () => {
  const plain = redactSensitiveText('password=hunter2secret');
  assert.equal(plain.text, 'password=[REDACTED:password]');
  assert.equal(plain.byCategory.password, 1);

  const envStyle = redactSensitiveText('DB_PASSWORD: hunter2secret');
  assert.equal(envStyle.text, 'DB_PASSWORD: [REDACTED:password]');

  const json = redactSensitiveText('"password": "hunter2secret"');
  assert.equal(json.text, '"password": "[REDACTED:password]"');

  const email = redactSensitiveText('ping alice.smith+dev@example.co.uk please');
  assert.equal(email.text, 'ping [REDACTED:email] please');
  assert.equal(email.byCategory.email, 1);
});

test('redactSensitiveText never double counts one secret', () => {
  // A GitHub token sent as a bearer token counts once, as github-token.
  const bearer = redactSensitiveText(`Bearer ${FAKE_GITHUB_TOKEN}`);
  assert.equal(bearer.text, 'Bearer [REDACTED:github-token]');
  assert.equal(bearer.count, 1);
  assert.equal(bearer.byCategory['bearer-token'], 0);

  // An API key assigned to password counts once, as api-key.
  const assigned = redactSensitiveText(`password=${FAKE_API_KEY}`);
  assert.equal(assigned.text, 'password=[REDACTED:api-key]');
  assert.equal(assigned.count, 1);
  assert.equal(assigned.byCategory.password, 0);

  const clean = redactSensitiveText('nothing secret in this line');
  assert.equal(clean.text, 'nothing secret in this line');
  assert.equal(clean.count, 0);
  assert.ok(Object.values(clean.byCategory).every((n) => n === 0));
});

test('compactUnifiedPatch keeps hunk headers and changed lines only', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1234567..89abcde 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,5 +1,5 @@',
    ' const keep = 1;',
    '-const old = 2;',
    '+const fresh = 3;',
    ' const tail = 4;',
  ].join('\n');
  assert.equal(
    compactUnifiedPatch(patch),
    '@@ -1,5 +1,5 @@\n-const old = 2;\n+const fresh = 3;',
  );
  assert.equal(compactUnifiedPatch(''), '');
  assert.equal(compactUnifiedPatch(' const only context = true;'), '');
});

test('trimToTokenBudget cuts at line boundaries and respects the budget', () => {
  assert.equal(trimToTokenBudget('short', 100), 'short');
  assert.equal(trimToTokenBudget('anything', 0), '');
  assert.equal(trimToTokenBudget('anything', -5), '');

  const line = 'x'.repeat(40);
  const text = Array.from({ length: 10 }, () => line).join('\n');
  const trimmed = trimToTokenBudget(text, 50);
  // Four 40-char lines plus the marker fit in 50 tokens, five do not.
  assert.equal(trimmed, [line, line, line, line, '[truncated]'].join('\n'));
  assert.ok(estimateTokens(trimmed) <= 50);

  // A single line longer than the budget is cut inside the line.
  const longLine = trimToTokenBudget('y'.repeat(1000), 25);
  assert.ok(longLine.endsWith('[truncated]'));
  assert.ok(estimateTokens(longLine) <= 25);
});

test('riskScoreFile applies the documented weights', () => {
  assert.equal(riskScoreFile('src/auth/session.ts'), 130);
  assert.equal(riskScoreFile('src/util.ts'), 30);
  assert.equal(riskScoreFile('README.md'), 0);
  assert.equal(riskScoreFile('.github/workflows/ci.yml'), 70);
  assert.equal(riskScoreFile('.github/workflows/auth.yml'), 170);
  assert.equal(riskScoreFile('db/migrate/001_create_users.sql'), 80);
  assert.equal(riskScoreFile('src/db/migrations/002_add_index.sql'), 80);
  assert.equal(riskScoreFile('src/schema.ts'), 110);
  // Segment match, not substring: author is not auth.
  assert.equal(riskScoreFile('src/author/bio.ts'), 30);
  // Custom risk paths replace the defaults.
  assert.equal(riskScoreFile('src/billing/charge.ts', ['billing']), 130);
  assert.equal(riskScoreFile('src/auth/session.ts', []), 30);
});

const AUTH_PATCH = [
  '@@ -1,6 +1,7 @@',
  " import { db } from './db.js';",
  `+const fallbackToken = '${FAKE_GITHUB_TOKEN}';`,
  ' export function login() {',
  '-  return oldLogin();',
  '+  return newLogin();',
  ' }',
].join('\n');

const UTIL_PATCH = [
  '@@ -1,4 +1,4 @@',
  ' const unchangedContext = true;',
  '-export const version = 1;',
  '+export const version = 2;',
].join('\n');

const LOCKFILE_PATCH = Array.from(
  { length: 60 },
  (_, i) => `+    "resolved": "https://registry.example.com/pkg-${i}.tgz",`,
).join('\n');

function sampleFiles(): GhFile[] {
  return [
    file('src/util.ts', UTIL_PATCH),
    file('src/auth/session.ts', AUTH_PATCH),
    file('package-lock.json', LOCKFILE_PATCH),
  ];
}

test('compressPullContext drops generated files, ranks by risk, redacts', () => {
  const pr = pull({ body: 'This change adds session login. '.repeat(20) });
  const result = compressPullContext(pr, sampleFiles(), review());

  assert.equal(result.budgetTokens, DEFAULT_TOKEN_BUDGET);
  assert.ok(result.packet.startsWith('PR #42: Add session login'));
  assert.ok(result.packet.includes('Author: alice'));
  assert.ok(result.packet.includes('Risk: high'));
  assert.ok(result.packet.includes('Risk areas: security-sensitive'));
  assert.ok(result.packet.includes('Test gap: yes'));

  // Auth file ranks ahead of the util file despite input order.
  const authAt = result.packet.indexOf('File: src/auth/session.ts');
  const utilAt = result.packet.indexOf('File: src/util.ts');
  assert.ok(authAt >= 0 && utilAt > authAt);

  // Generated lockfile is dropped, context lines are gone, secret is redacted.
  assert.ok(!result.packet.includes('package-lock'));
  assert.ok(!result.packet.includes('unchangedContext'));
  assert.ok(!result.packet.includes(FAKE_GITHUB_TOKEN));
  assert.ok(result.packet.includes('[REDACTED:github-token]'));
  assert.equal(result.redactedCount, 1);
  assert.equal(result.redactionsByCategory['github-token'], 1);

  assert.deepEqual(
    result.files.map((f) => [f.filename, f.reason]),
    [
      ['src/auth/session.ts', 'kept'],
      ['src/util.ts', 'kept'],
      ['package-lock.json', 'generated'],
    ],
  );
  assert.ok(result.files.every((f) => f.rawTokens > 0));
  assert.equal(result.files[2].keptTokens, 0);

  assert.equal(result.compressedTokens, estimateTokens(result.packet));
  assert.ok(result.compressedTokens <= result.budgetTokens);
  assert.ok(result.rawTokens > result.compressedTokens);
  assert.ok(result.compressionRatio > 0 && result.compressionRatio <= 100);
  assert.equal(Math.round(result.compressionRatio * 10) / 10, result.compressionRatio);
});

test('compressPullContext drops files when the budget runs out', () => {
  const pr = pull({ title: 'Fix login, ping alice@example.com' });
  const result = compressPullContext(pr, [file('src/util.ts', UTIL_PATCH)], review(), {
    budgetTokens: 70,
  });
  // The header alone leaves 60 or fewer tokens, so the file is dropped.
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].reason, 'budget-dropped');
  assert.equal(result.files[0].kept, false);
  assert.equal(result.files[0].keptTokens, 0);
  assert.ok(!result.packet.includes('File: src/util.ts'));
  assert.ok(result.compressedTokens <= 70);

  // Header secrets are redacted and counted.
  assert.ok(result.packet.includes('[REDACTED:email]'));
  assert.ok(!result.packet.includes('alice@example.com'));
  assert.equal(result.redactionsByCategory.email, 1);
  assert.equal(result.redactedCount, 1);
});

test('raw and lockfile baseline tokens, and deterministic output', () => {
  const pr = pull();
  const files = sampleFiles();
  const raw = rawContextTokens(pr, files);
  const baseline = lockfileBaselineTokens(pr, files);
  assert.ok(baseline < raw);
  // The baseline is exactly the raw context without generated files.
  assert.equal(baseline, rawContextTokens(pr, files.slice(0, 2)));
  // With no generated files the baseline equals the raw count.
  assert.equal(lockfileBaselineTokens(pr, files.slice(0, 2)), rawContextTokens(pr, files.slice(0, 2)));

  const first = compressPullContext(pr, files, review());
  const second = compressPullContext(pr, files, review());
  assert.deepEqual(first, second);
  assert.equal(first.rawTokens, raw);
});

test('estimatedCostDeltaUsd follows the price and never goes negative', () => {
  const pr = pull({ body: 'This change adds session login. '.repeat(20) });
  const result = compressPullContext(pr, sampleFiles(), review());
  const expected = Math.round(
    (Math.max(0, result.rawTokens - result.compressedTokens) / 1e6) * 3 * 1e6,
  ) / 1e6;
  assert.equal(result.estimatedCostDeltaUsd, expected);
  assert.ok(result.estimatedCostDeltaUsd > 0);

  const pricier = compressPullContext(pr, sampleFiles(), review(), {
    pricePerMillionTokensUsd: 6,
  });
  assert.ok(pricier.estimatedCostDeltaUsd > result.estimatedCostDeltaUsd);

  // A tiny PR where the header costs more than the raw context saves
  // nothing: ratio and cost clamp at zero instead of going negative.
  const tiny = compressPullContext(
    pull({ title: 'x', body: '' }),
    [file('a.ts', '+x')],
    review({ risk: 'low', risks: [], testGap: false }),
  );
  assert.equal(tiny.compressionRatio, 0);
  assert.equal(tiny.estimatedCostDeltaUsd, 0);
});
