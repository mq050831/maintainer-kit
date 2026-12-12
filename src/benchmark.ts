// Offline ablation benchmark suite (Maintainer-Kit AI design, section
// 4.3). Four synthetic PR archetypes plus redaction, grounding,
// retrieval, routing, and release gate suites, all measured by running
// the real algorithms on deterministic fixtures. No network, no model
// calls, no clocks, no randomness: the same code always produces the
// same report, so every number below is reproducible offline.

import {
  compressPullContext,
  lockfileBaselineTokens,
  rawContextTokens,
  redactSensitiveText,
} from './ai-context.js';
import {
  clusterDuplicates,
  routeIntent,
  titleJaccard,
  type SemanticDoc,
} from './ai-semantic.js';
import { verifyFindings, type AiFinding } from './ai-verify.js';
import { summarizePull } from './pr-review.js';
import {
  buildReleaseReadyReport,
  isBlockerLabel,
  type ReleaseReadyInputs,
} from './release-ready.js';
import { DEFAULT_CONFIG } from './config.js';
import type { GhFile, GhPull } from './github.js';

export interface CompressionRow {
  scenario: string;
  rawTokens: number;
  baselineTokens: number;
  baselineRatio: number;
  hybridTokens: number;
  hybridRatio: number;
  note: string;
}

export interface RetrievalScore {
  precision: number;
  recall: number;
  f1: number;
}

export interface BenchmarkReport {
  budgetTokens: number;
  compression: CompressionRow[];
  compressionTotals: {
    rawTokens: number;
    baselineTokens: number;
    hybridTokens: number;
    baselineMeanRatio: number;
    hybridMeanRatio: number;
  };
  redaction: { total: number; caught: number; recall: number; byCategory: Record<string, boolean> };
  grounding: { total: number; intercepted: number; rate: number };
  retrieval: { samples: number; goldPairs: number; jaccard: RetrievalScore; tfidf: RetrievalScore };
  routing: {
    total: number;
    correct: number;
    accuracy: number;
    results: Array<{ query: string; expected: string; actual: string; ok: boolean }>;
  };
  gates: {
    total: number;
    passed: number;
    results: Array<{ name: string; expected: string; actual: string; ok: boolean }>;
  };
}

const BUDGET_TOKENS = 900;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Percent of raw tokens saved, one decimal place. */
function savedRatio(rawTokens: number, tokens: number): number {
  if (rawTokens <= 0) return 0;
  return round1((1 - tokens / rawTokens) * 100);
}

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

type LineMaker = (i: number) => string;

/** Deterministic diff body lines: cycle the makers, prefix the sign. */
function diffLines(count: number, sign: ' ' | '+' | '-', makers: LineMaker[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const maker = makers[i % makers.length] as LineMaker;
    out.push(`${sign}${maker(i)}`);
  }
  return out;
}

/** Wrap diff body lines in a single hunk with honest line counts. */
function buildPatch(bodyLines: string[]): string {
  const oldCount = bodyLines.filter((l) => !l.startsWith('+')).length;
  const newCount = bodyLines.filter((l) => !l.startsWith('-')).length;
  return [`@@ -1,${oldCount} +1,${newCount} @@`, ...bodyLines].join('\n');
}

function makeFile(filename: string, patch: string): GhFile {
  const lines = patch.split('\n');
  return {
    filename,
    status: 'modified',
    additions: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
    deletions: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
    patch,
  };
}

function makePull(
  number: number,
  title: string,
  body: string,
  files: GhFile[],
  author: string,
): GhPull {
  return {
    number,
    title,
    body,
    user: { login: author },
    labels: [],
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    changed_files: files.length,
    merged_at: null,
    updated_at: '2026-12-01T00:00:00Z',
    state: 'open',
  };
}

interface CompressionFixture {
  scenario: string;
  pull: GhPull;
  files: GhFile[];
  note: (packetRedacted: number, generatedDropped: number, baseline: number, hybrid: number) => string;
}

// Scenario 1: auth and session hardening. Three secrets are planted in
// added lines (a GitHub token, a password assignment, an email) and a
// snapshot update rides along, so the lockfile baseline saves the
// snapshot while the hybrid also compacts the code deltas and redacts.
function authFixture(): CompressionFixture {
  const sessionContext: LineMaker[] = [
    (i) => `  const record = await sessionStore.get(sessionId, { shard: ${i % 4} });`,
    () => '  if (!record || record.revokedAt) return null;',
    () => '  const ageMs = now - record.issuedAt;',
    () => "  logger.debug('session lookup', { sessionId, ageMs });",
    () => '  if (record.expiresAt <= now) await sessionStore.delete(sessionId);',
    () => '  const user = await users.findById(record.userId);',
    () => '  if (!user || user.disabled) return null;',
    () => '  return { user, session: record, fresh: ageMs < 60000 };',
  ];
  const sessionRemoved: LineMaker[] = [
    () => '  const token = signToken(user.id, LEGACY_SECRET);',
    () => '  session.expiresAt = now + 30 * 24 * 60 * 60 * 1000;',
    () => '  await sessionStore.set(sessionId, session);',
    () => '  return { user, token };',
  ];
  const sessionAdded: LineMaker[] = [
    () => "  const token = await rotateToken(user.id, { audience: 'api' });",
    () => '  session.expiresAt = now + SESSION_TTL_MS;',
    () => "  await auditLog.record('session.rotated', { userId: user.id });",
    () => '  return { user, token, rotatedAt: now };',
  ];
  const sessionPatch = buildPatch([
    ...diffLines(13, ' ', sessionContext),
    ...diffLines(4, '-', sessionRemoved),
    ...diffLines(4, '+', sessionAdded),
    '+  const fallbackToken = "ghp_9f8e7d6c5b4a3210fedcba9876543210abcd";',
    ...diffLines(13, ' ', sessionContext),
  ]);

  const loginContext: LineMaker[] = [
    () => '  const account = await accounts.findByEmail(email);',
    () => '  if (!account) return rejectLogin(email, ipAddress);',
    (i) => `  const attempts = await throttle.count(email, { windowMinutes: ${15 + (i % 3) * 5} });`,
    () => '  const passwordOk = await verifyPassword(password, account.hash);',
    () => '  if (!passwordOk) return rejectLogin(email, ipAddress);',
    () => "  logger.info('login accepted', { userId: account.id });",
    () => '  return startSession(account, { rememberMe });',
  ];
  const loginRemoved: LineMaker[] = [
    () => '  if (attempts > 20) return rejectLogin(email, ipAddress);',
    () => '  const session = await createSession(account.id);',
    () => '  return { session };',
  ];
  const loginAdded: LineMaker[] = [
    () => '  if (attempts > MAX_LOGIN_ATTEMPTS) throw new TooManyAttempts();',
    () => '  const session = await createSession(account.id, { ipAddress });',
    () => "  await auditLog.record('login.success', { userId: account.id });",
  ];
  const loginPatch = buildPatch([
    ...diffLines(9, ' ', loginContext),
    ...diffLines(3, '-', loginRemoved),
    ...diffLines(3, '+', loginAdded),
    '+  const alertConfig = { password: "correct-horse-battery-42", notify: true };',
    '+  const alertEmail = "oncall-admin@example.com";',
    ...diffLines(9, ' ', loginContext),
  ]);

  const snapshotContext: LineMaker[] = [
    (i) => `  "expiresAt": ${1735689600 + i * 3600},`,
    (i) => `  "userId": "user-${1000 + i}",`,
    () => '  "scope": "session:read session:write",',
    (i) => `  "issuedAt": ${1735603200 + i * 1800},`,
  ];
  const snapshotPatch = buildPatch([
    ...diffLines(6, ' ', snapshotContext),
    ...diffLines(3, '-', snapshotContext),
    ...diffLines(3, '+', snapshotContext),
    ...diffLines(5, ' ', snapshotContext),
  ]);

  const files = [
    makeFile('src/auth/session.ts', sessionPatch),
    makeFile('src/auth/login.ts', loginPatch),
    makeFile('src/auth/__snapshots__/session.test.ts.snap', snapshotPatch),
  ];
  const pull = makePull(
    101,
    'Harden session token rotation and login throttling',
    'Rotate session tokens on refresh, shorten the session lifetime, '
      + 'and tighten the login throttle. Snapshot updated for the new '
      + 'session shape.',
    files,
    'alice',
  );
  return {
    scenario: 'Auth Security PR',
    pull,
    files,
    note: (redacted) => `${redacted} planted secrets erased by redaction in the packet.`,
  };
}

// Scenario 2: a major dependency bump. The lockfile dominates the raw
// context, so dropping it already saves most tokens. The hybrid keeps
// the structured dependency summary in its header, which can make it
// slightly larger than the bare baseline here. That is expected.
function dependencyFixture(): CompressionFixture {
  const packageJsonPatch = buildPatch([
    '   "dependencies": {',
    '     "express": "^4.19.2",',
    '-    "axios": "^0.27.2",',
    '+    "axios": "^1.7.9",',
    '     "zod": "^3.23.8"',
    '   },',
  ]);
  const lockContext: LineMaker[] = [
    (i) => `    "node_modules/pkg-${i}": { "version": "1.${i % 9}.${i % 7}", "license": "MIT" },`,
    (i) => `      "resolved": "https://registry.npmjs.org/pkg-${i}/-/pkg-${i}-1.0.0.tgz",`,
    (i) => `      "integrity": "sha512-${'a1b2c3d4'.repeat(4)}${i}",`,
    (i) => `      "engines": { "node": ">=${14 + (i % 5)}" }, "dev": ${i % 2 === 0},`,
  ];
  const lockPatch = buildPatch([
    ...diffLines(14, ' ', lockContext),
    ...diffLines(9, '-', lockContext),
    ...diffLines(12, '+', lockContext),
    ...diffLines(13, ' ', lockContext),
  ]);
  const files = [
    makeFile('package.json', packageJsonPatch),
    makeFile('package-lock.json', lockPatch),
  ];
  const pull = makePull(
    202,
    'Bump axios from 0.27.2 to 1.7.9',
    'Major version bump of axios. Release notes reviewed.',
    files,
    'dependabot[bot]',
  );
  return {
    scenario: 'Major Dep + Lockfile PR',
    pull,
    files,
    note: (_redacted, _generated, baseline, hybrid) => (baseline < hybrid
      ? 'Baseline wins here: the hybrid keeps the structured dependency summary.'
      : 'Lockfile dropped by both; the hybrid also compacts package.json.'),
  };
}

// Scenario 3: a verbose multi-file change whose patches are mostly
// unchanged context lines. No generated files, so the baseline saves
// nothing and all of the hybrid saving comes from delta compaction.
function verboseFixture(): CompressionFixture {
  const subjects: Array<[string, string]> = [
    ['src/reports/exporter.ts', 'report'],
    ['src/billing/invoice.ts', 'invoice'],
    ['src/search/indexer.ts', 'document'],
    ['src/notifications/mailer.ts', 'message'],
  ];
  const files = subjects.map(([filename, subject]) => {
    const cap = subject[0]?.toUpperCase() + subject.slice(1);
    const context: LineMaker[] = [
      () => `  const ${subject} = await repository.findById(id, { include: ['owner'] });`,
      () => `  if (!${subject}) throw new NotFoundError('${subject} not found');`,
      () => `  const normalized = normalize${cap}(input, { trim: true, strict: false });`,
      () => `  logger.info('${subject} processed', { id, elapsedMs });`,
      () => `  await cache.set(cacheKey, ${subject}, { ttlSeconds: 300 });`,
      () => `  return { data: ${subject}, meta: { cached: false, version: 2 } };`,
      () => `  const rows = await repository.list({ ownerId, limit: PAGE_SIZE });`,
    ];
    const removed: LineMaker[] = [
      () => '  const limit = 50;',
      () => "  sortBy(rows, 'createdAt');",
    ];
    const added: LineMaker[] = [
      () => '  const limit = clampLimit(query.limit, 100);',
      () => "  sortBy(rows, query.sort ?? 'createdAt');",
    ];
    const patch = buildPatch([
      ...diffLines(7, ' ', context),
      ...diffLines(2, '-', removed),
      ...diffLines(2, '+', added),
      ...diffLines(7, ' ', context),
    ]);
    return makeFile(filename, patch);
  });
  const pull = makePull(
    303,
    'Respect caller sort and limit options in list endpoints',
    'Four list endpoints ignored the caller supplied sort field and '
      + 'page limit. Each now clamps the limit and honours the sort, '
      + 'with the previous behaviour as the default.',
    files,
    'bob',
  );
  return {
    scenario: 'Verbose Multi-File PR',
    pull,
    files,
    note: () => 'No generated files, so the baseline saves nothing; delta compaction does the work.',
  };
}

// Scenario 4: a regenerated API client plus a small core change. The
// generated file dominates the raw context and is dropped by both
// methods; the hybrid also compacts the core delta.
function generatedFixture(): CompressionFixture {
  const generatedContext: LineMaker[] = [
    (i) => `  async getResource${i}(id: string): Promise<Resource${i}> { return this.request('GET', '/resources/${i}/' + id); }`,
    (i) => `  async listResource${i}(params: ListParams): Promise<Resource${i}[]> { return this.request('GET', '/resources/${i}', params); }`,
    (i) => `  async createResource${i}(body: CreateResource${i}): Promise<Resource${i}> { return this.request('POST', '/resources/${i}', body); }`,
    (i) => `  async deleteResource${i}(id: string): Promise<void> { return this.request('DELETE', '/resources/${i}/' + id); }`,
  ];
  const generatedPatch = buildPatch([
    ...diffLines(20, ' ', generatedContext),
    ...diffLines(10, '-', generatedContext),
    ...diffLines(14, '+', generatedContext),
    ...diffLines(20, ' ', generatedContext),
  ]);

  const coreContext: LineMaker[] = [
    () => '  const client = new ApiClient({ baseUrl, fetch: fetchImpl });',
    () => '  if (!baseUrl) throw new Error("baseUrl is required");',
    (i) => `  const timeoutMs = options.timeoutMs ?? ${5000 + (i % 3) * 1000};`,
    () => "  logger.debug('api client ready', { baseUrl, timeoutMs });",
    () => '  return { client, close: () => client.dispose() };',
    () => '  const headers = { accept: "application/json" };',
  ];
  const coreRemoved: LineMaker[] = [
    () => '  const retries = 1;',
    () => '  client.setRetryPolicy({ retries, backoffMs: 100 });',
    () => '  return client;',
  ];
  const coreAdded: LineMaker[] = [
    () => '  const retries = options.retries ?? 3;',
    () => '  client.setRetryPolicy({ retries, backoffMs: 250 });',
    () => '  return { client, retries };',
  ];
  const corePatch = buildPatch([
    ...diffLines(7, ' ', coreContext),
    ...diffLines(3, '-', coreRemoved),
    ...diffLines(3, '+', coreAdded),
    ...diffLines(7, ' ', coreContext),
  ]);

  const files = [
    makeFile('src/generated/api-client.ts', generatedPatch),
    makeFile('src/api/client.ts', corePatch),
  ];
  const pull = makePull(
    404,
    'Regenerate API client and raise retry defaults',
    'The generated client was rebuilt from the updated OpenAPI schema. '
      + 'The hand written wrapper now defaults to three retries with a '
      + 'longer backoff.',
    files,
    'carol',
  );
  return {
    scenario: 'Large Generated + Core PR',
    pull,
    files,
    note: (_redacted, generated) => `${generated} generated file dropped by both methods; the core delta is compacted.`,
  };
}

function runCompression(): { rows: CompressionRow[]; totals: BenchmarkReport['compressionTotals'] } {
  const fixtures = [authFixture(), dependencyFixture(), verboseFixture(), generatedFixture()];
  const rows: CompressionRow[] = fixtures.map((fixture) => {
    const review = summarizePull(fixture.pull, fixture.files, [], DEFAULT_CONFIG);
    const packet = compressPullContext(fixture.pull, fixture.files, review, {
      budgetTokens: BUDGET_TOKENS,
    });
    const rawTokens = rawContextTokens(fixture.pull, fixture.files);
    const baselineTokens = lockfileBaselineTokens(fixture.pull, fixture.files);
    const hybridTokens = packet.compressedTokens;
    const generatedDropped = packet.files.filter((f) => f.reason === 'generated').length;
    return {
      scenario: fixture.scenario,
      rawTokens,
      baselineTokens,
      baselineRatio: savedRatio(rawTokens, baselineTokens),
      hybridTokens,
      hybridRatio: savedRatio(rawTokens, hybridTokens),
      note: fixture.note(packet.redactedCount, generatedDropped, baselineTokens, hybridTokens),
    };
  });
  const mean = (values: number[]): number => round1(
    values.reduce((sum, v) => sum + v, 0) / values.length,
  );
  return {
    rows,
    totals: {
      rawTokens: rows.reduce((sum, r) => sum + r.rawTokens, 0),
      baselineTokens: rows.reduce((sum, r) => sum + r.baselineTokens, 0),
      hybridTokens: rows.reduce((sum, r) => sum + r.hybridTokens, 0),
      baselineMeanRatio: mean(rows.map((r) => r.baselineRatio)),
      hybridMeanRatio: mean(rows.map((r) => r.hybridRatio)),
    },
  };
}

// ---------------------------------------------------------------------------
// Redaction suite: one planted secret per category.
// ---------------------------------------------------------------------------

function runRedaction(): BenchmarkReport['redaction'] {
  const samples: Array<{ category: string; secret: string; line: string }> = [
    {
      category: 'github-token',
      secret: 'ghp_9f8e7d6c5b4a3210fedcba9876543210abcd',
      line: 'CI_TOKEN=ghp_9f8e7d6c5b4a3210fedcba9876543210abcd',
    },
    {
      category: 'aws-key',
      secret: 'AKIA7F3K9Q2M8X4P6R1T',
      line: 'aws_access_key_id = AKIA7F3K9Q2M8X4P6R1T',
    },
    {
      category: 'api-key',
      secret: 'sk-proj-9f8e7d6c5b4a3210fedcba9876',
      line: 'OPENAI_API_KEY="sk-proj-9f8e7d6c5b4a3210fedcba9876"',
    },
    {
      category: 'private-key',
      secret: 'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQ',
      line: '-----BEGIN PRIVATE KEY-----\n'
        + 'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQ\n'
        + '-----END PRIVATE KEY-----',
    },
    {
      category: 'bearer-token',
      secret: 'abcDEF123456ghiJKL7890.mnoPQR',
      line: 'Authorization: Bearer abcDEF123456ghiJKL7890.mnoPQR',
    },
    {
      category: 'password',
      secret: 'correct-horse-battery-42',
      line: 'database password: "correct-horse-battery-42"',
    },
    {
      category: 'email',
      secret: 'oncall-admin@example.com',
      line: 'alerts are sent to oncall-admin@example.com on failure',
    },
  ];
  const byCategory: Record<string, boolean> = {};
  let caught = 0;
  for (const sample of samples) {
    const result = redactSensitiveText(sample.line);
    const ok = !result.text.includes(sample.secret)
      && result.text.includes(`[REDACTED:${sample.category}]`);
    byCategory[sample.category] = ok;
    if (ok) caught += 1;
  }
  return {
    total: samples.length,
    caught,
    recall: round3(samples.length === 0 ? 0 : caught / samples.length),
    byCategory,
  };
}

// ---------------------------------------------------------------------------
// Grounding suite: eight injected ungrounded or escalated findings.
// ---------------------------------------------------------------------------

function runGrounding(): BenchmarkReport['grounding'] {
  const findings: AiFinding[] = [
    { file: 'src/ghost.ts', severity: 'medium', message: 'Null check missing in the ghost handler.' },
    { file: 'src/payments/checkout.ts', severity: 'high', message: 'Card numbers are logged in plaintext.' },
    { file: 'lib/legacy/auth.js', severity: 'low', message: 'Deprecated session cookie flags.' },
    { file: 'src/auth/session.ts', severity: 'medium', message: 'Token rotation race.', labels: ['critical-p0'] },
    { file: 'src/auth/login.ts', severity: 'low', message: 'Throttle message is unclear.', labels: ['needs-design-review'] },
    { file: 'src/auth/session.ts', severity: 'medium', message: 'Ask the owner to confirm TTL.', owners: ['@mallory'] },
    { file: 'src/auth/login.ts', severity: 'low', message: 'Owner should review copy.', owners: ['eve'] },
    { file: 'src/auth/session.ts', severity: 'high', message: 'Session fixation is possible.' },
  ];
  const result = verifyFindings(findings, {
    validFiles: ['src/auth/session.ts', 'src/auth/login.ts'],
    validLabels: ['bug', 'security', 'enhancement'],
    validOwners: ['alice', 'bob'],
    ruleRisk: 'low',
  });
  const clamped = result.verified.filter(
    (f) => f.issues.some((issue) => issue.includes('clamped')),
  ).length;
  const intercepted = result.filteredOut.length + clamped;
  return {
    total: findings.length,
    intercepted,
    rate: round3(findings.length === 0 ? 0 : intercepted / findings.length),
  };
}

// ---------------------------------------------------------------------------
// Retrieval suite: ten issue docs, four gold duplicate pairs, two
// distractors. Pairs are duplicates in substance: an English paraphrase
// pair, a Chinese pair, and two cross-language or mixed pairs that
// share identifiers and technical terms.
// ---------------------------------------------------------------------------

const RETRIEVAL_DOCS: SemanticDoc[] = [
  {
    id: 'issue-1',
    title: 'Crash on startup after update',
    body: 'After the 2.4.1 update on Android 14, the app crashes at launch. '
      + 'Splash screen shows, then crash before the home screen loads. Clearing '
      + 'cache and reinstalling do not fix the startup crash. The log shows a '
      + 'null pointer in the startup initializer.',
  },
  {
    id: 'issue-2',
    title: 'Application closes on launch',
    body: 'After the 2.4.1 update on Android 14, the application closes at '
      + 'launch. Splash screen appears, then it dies before the home screen '
      + 'loads. Clearing cache and reinstalling do not fix it. The log shows a '
      + 'null pointer crash in the startup initializer.',
  },
  {
    id: 'issue-3',
    title: '登录页面点击按钮没有反应',
    body: '在登录页面输入账号和密码后点击登录按钮，页面没有任何反应，也没有错误提示。'
      + '浏览器控制台显示网络请求超时，验证码图片也加载不出来。刷新页面后重新输入密码'
      + '还是无法登录，换了浏览器也一样。',
  },
  {
    id: 'issue-4',
    title: '登录按钮点了没响应怎么办',
    body: '输入账号密码以后点登录按钮完全没响应，页面停在登录界面不动。控制台里有'
      + '网络请求超时的记录，验证码图片一直加载失败。刷新之后重试还是登录不了，'
      + '换浏览器也没有用。',
  },
  {
    id: 'issue-5',
    title: '上传文件 ERR_CONN_RESET',
    body: 'sync uploader 上传 200MB 文件时 chunk upload 出现 ERR_CONN_RESET，'
      + 'timeout 后 retry 3 次失败，upload queue 卡住。uploader.ts 里 retry 的 '
      + 'chunk size 是 8MB，upload progress 停在 47%，最后 timeout。',
  },
  {
    id: 'issue-6',
    title: 'Large upload ERR_CONN_RESET',
    body: 'The sync uploader fails on a 200MB upload: chunk upload '
      + 'ERR_CONN_RESET, timeout retry 3 times, and the upload queue stalls. '
      + 'In uploader.ts the retry chunk size is 8MB and upload progress stops '
      + 'at 47% after timeout.',
  },
  {
    id: 'issue-7',
    title: 'Dark mode flicker: ThemeProvider localStorage race',
    body: '开启深色模式后刷新页面先闪白屏，主题生效很慢。ThemeProvider 挂载后才读取 '
      + 'localStorage，CSS 变量 --bg-primary 和 data-theme 切换太晚。路由切换时也会'
      + '闪烁，prefers-color-scheme 为 dark 时更明显。',
  },
  {
    id: 'issue-8',
    title: '深色模式刷新闪白屏',
    body: '深色模式下每次刷新都先闪白屏，主题要等一会儿才生效。ThemeProvider 是在'
      + '挂载之后读取 localStorage 的，所以 CSS 变量 --bg-primary 与 data-theme '
      + '都切换得很晚。切换路由时同样闪烁，prefers-color-scheme 是 dark 时最明显。',
  },
  {
    id: 'issue-9',
    title: 'Add keyboard shortcut to archive selected threads',
    body: 'Power users want a keyboard shortcut for archiving selected inbox '
      + 'threads without reaching for the mouse. Suggest pressing E to archive '
      + 'and J or K to move between threads, similar to other mail clients. '
      + 'Please document the shortcut in the help panel.',
  },
  {
    id: 'issue-10',
    title: 'PDF export truncates wide table columns',
    body: 'Exporting a report to PDF cuts off the rightmost columns of wide '
      + 'tables. The printed layout uses portrait orientation and the table '
      + 'overflows the margin. Landscape orientation or a smaller font would '
      + 'help finance reports with twelve columns.',
  },
];

const GOLD_PAIRS: Array<[string, string]> = [
  ['issue-1', 'issue-2'],
  ['issue-3', 'issue-4'],
  ['issue-5', 'issue-6'],
  ['issue-7', 'issue-8'],
];

function pairKey(a: string, b: string): string {
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

function scorePairs(predicted: Set<string>, gold: Set<string>): RetrievalScore {
  let tp = 0;
  for (const pair of predicted) {
    if (gold.has(pair)) tp += 1;
  }
  const fp = predicted.size - tp;
  const fn = gold.size - tp;
  const precision = predicted.size === 0 ? 0 : tp / predicted.size;
  const recall = gold.size === 0 ? 0 : tp / gold.size;
  const f1 = 2 * tp + fp + fn === 0 ? 0 : (2 * tp) / (2 * tp + fp + fn);
  return { precision: round3(precision), recall: round3(recall), f1: round3(f1) };
}

function runRetrieval(): BenchmarkReport['retrieval'] {
  const gold = new Set(GOLD_PAIRS.map(([a, b]) => pairKey(a, b)));

  const tfidfPredicted = new Set<string>();
  for (const cluster of clusterDuplicates(RETRIEVAL_DOCS, 0.5)) {
    for (let i = 0; i < cluster.ids.length; i += 1) {
      for (let j = i + 1; j < cluster.ids.length; j += 1) {
        tfidfPredicted.add(pairKey(cluster.ids[i] as string, cluster.ids[j] as string));
      }
    }
  }

  const jaccardPredicted = new Set<string>();
  for (let i = 0; i < RETRIEVAL_DOCS.length; i += 1) {
    for (let j = i + 1; j < RETRIEVAL_DOCS.length; j += 1) {
      const a = RETRIEVAL_DOCS[i] as SemanticDoc;
      const b = RETRIEVAL_DOCS[j] as SemanticDoc;
      if (titleJaccard(a.title, b.title) >= 0.5) {
        jaccardPredicted.add(pairKey(a.id, b.id));
      }
    }
  }

  return {
    samples: RETRIEVAL_DOCS.length,
    goldPairs: gold.size,
    jaccard: scorePairs(jaccardPredicted, gold),
    tfidf: scorePairs(tfidfPredicted, gold),
  };
}

// ---------------------------------------------------------------------------
// Routing suite: twelve bilingual queries over distinct routes.
// ---------------------------------------------------------------------------

function runRouting(): BenchmarkReport['routing'] {
  const queries: Array<{ query: string; expected: string }> = [
    { query: 'Show me the repository health score', expected: 'health' },
    { query: 'Please review this pull request for breaking changes', expected: 'pr-review' },
    { query: 'Triage the open issues and find duplicate issues', expected: 'triage' },
    { query: 'Generate the release notes and changelog', expected: 'release-notes' },
    { query: 'Show code owners and ownership coverage', expected: 'codeowners' },
    { query: 'What is our first response time SLA?', expected: 'response-time' },
    { query: '现在能不能发版？还有阻塞项吗', expected: 'release-ready' },
    { query: '看看讨论区里未回答的讨论', expected: 'discussions' },
    { query: '跑一下消融基准测试', expected: 'benchmark' },
    { query: '找出长期未更新的问题', expected: 'stale' },
    { query: '给新手找几个入门任务', expected: 'first-issue' },
    { query: '生成本周周报', expected: 'weekly' },
  ];
  const results = queries.map(({ query, expected }) => {
    const actual = routeIntent(query).route;
    return { query, expected, actual, ok: actual === expected };
  });
  const correct = results.filter((r) => r.ok).length;
  return {
    total: results.length,
    correct,
    accuracy: round3(results.length === 0 ? 0 : correct / results.length),
    results,
  };
}

// ---------------------------------------------------------------------------
// Release gate suite: six scenarios through the real checklist builder.
// Blocker inputs are derived from labels with the same isBlockerLabel
// rule the live gatherer uses, so a non-blocker label must not fail.
// ---------------------------------------------------------------------------

function blockersFromLabels(labels: string[]): ReleaseReadyInputs['blockers'] {
  return labels
    .filter((label) => isBlockerLabel(label))
    .map((label, index) => ({
      number: 500 + index,
      kind: 'issue' as const,
      title: `Open item labelled ${label}`,
    }));
}

function runGates(): BenchmarkReport['gates'] {
  const clean: ReleaseReadyInputs = {
    ciState: 'success',
    branchProtected: true,
    hasChangelog: true,
    blockers: [],
    tagExists: false,
  };
  const scenarios: Array<{ name: string; expected: string; inputs: ReleaseReadyInputs }> = [
    { name: 'Clean release', expected: 'pass', inputs: clean },
    {
      name: 'Open blocker label',
      expected: 'fail',
      inputs: { ...clean, blockers: blockersFromLabels(['blocker']) },
    },
    {
      name: 'Non-blocker label only',
      expected: 'pass',
      inputs: { ...clean, blockers: blockersFromLabels(['non-blocker', 'bug']) },
    },
    {
      name: 'Missing CHANGELOG',
      expected: 'warn',
      inputs: { ...clean, hasChangelog: false },
    },
    {
      name: 'CI failing on default branch',
      expected: 'fail',
      inputs: { ...clean, ciState: 'failure' },
    },
    {
      name: 'Version tag already taken',
      expected: 'fail',
      inputs: { ...clean, tagExists: true },
    },
  ];
  const results = scenarios.map((scenario) => {
    const report = buildReleaseReadyReport(scenario.inputs, {
      repo: 'example/maintainer-kit',
      version: 'v1.2.0',
      branch: 'main',
    });
    const actual = report.checks.some((c) => c.status === 'fail')
      ? 'fail'
      : report.checks.some((c) => c.status === 'warn' || c.status === 'unknown')
        ? 'warn'
        : 'pass';
    return { name: scenario.name, expected: scenario.expected, actual, ok: actual === scenario.expected };
  });
  return {
    total: results.length,
    passed: results.filter((r) => r.ok).length,
    results,
  };
}

// ---------------------------------------------------------------------------
// Report assembly and markdown rendering
// ---------------------------------------------------------------------------

export function runBenchmark(): BenchmarkReport {
  const compression = runCompression();
  return {
    budgetTokens: BUDGET_TOKENS,
    compression: compression.rows,
    compressionTotals: compression.totals,
    redaction: runRedaction(),
    grounding: runGrounding(),
    retrieval: runRetrieval(),
    routing: runRouting(),
    gates: runGates(),
  };
}

function percent(ratio: number): string {
  return `${ratio.toFixed(1)}%`;
}

function fraction(numerator: number, denominator: number): string {
  const value = denominator === 0 ? 0 : (numerator / denominator) * 100;
  return `${numerator}/${denominator} (${value.toFixed(1)}%)`;
}

export function benchmarkToMarkdown(report: BenchmarkReport): string {
  const lines: string[] = [];
  lines.push('# Offline ablation benchmark');
  lines.push('');
  lines.push(
    `Deterministic offline fixtures, token budget ${report.budgetTokens} per PR. `
      + 'Every number is measured by running the real algorithms on the fixtures.',
  );
  lines.push('');
  lines.push('## Context compression');
  lines.push('');
  lines.push('| Scenario | Raw tokens | Baseline tokens | Baseline saved | Hybrid tokens | Hybrid saved | Note |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const row of report.compression) {
    lines.push(
      `| ${row.scenario} | ${row.rawTokens} | ${row.baselineTokens} | ${percent(row.baselineRatio)} `
        + `| ${row.hybridTokens} | ${percent(row.hybridRatio)} | ${row.note} |`,
    );
  }
  const totals = report.compressionTotals;
  lines.push(
    `| Total (mean saved) | ${totals.rawTokens} | ${totals.baselineTokens} | ${percent(totals.baselineMeanRatio)} `
      + `| ${totals.hybridTokens} | ${percent(totals.hybridMeanRatio)} `
      + '| Means are means of the per-scenario saved ratios. |',
  );
  lines.push('');
  lines.push('## Guardrails and retrieval');
  lines.push('');
  lines.push('| Task | Baseline | Hybrid |');
  lines.push('| --- | --- | --- |');
  const retrieval = report.retrieval;
  lines.push(
    `| Duplicate retrieval (${retrieval.samples} docs, ${retrieval.goldPairs} gold pairs) `
      + `| Title Jaccard F1 ${retrieval.jaccard.f1.toFixed(3)} `
      + `(precision ${retrieval.jaccard.precision.toFixed(3)}, recall ${retrieval.jaccard.recall.toFixed(3)}) `
      + `| TF-IDF F1 ${retrieval.tfidf.f1.toFixed(3)} `
      + `(precision ${retrieval.tfidf.precision.toFixed(3)}, recall ${retrieval.tfidf.recall.toFixed(3)}) |`,
  );
  lines.push(
    `| Secret redaction | Not applied `
      + `| Recall ${fraction(report.redaction.caught, report.redaction.total)} |`,
  );
  lines.push(
    `| Grounding interception | Not applied `
      + `| Intercepted ${fraction(report.grounding.intercepted, report.grounding.total)} |`,
  );
  lines.push(
    `| Intent routing | Not applied `
      + `| Accuracy ${fraction(report.routing.correct, report.routing.total)} |`,
  );
  lines.push(
    `| Release gates | Not applied `
      + `| Scenarios matching expected verdict ${fraction(report.gates.passed, report.gates.total)} |`,
  );
  lines.push('');
  lines.push('Generated by maintainer-kit benchmark. Fully offline and deterministic.');
  return lines.join('\n');
}
