// Tests for the bilingual TF-IDF semantic engine (src/ai-semantic.ts):
// stemming, English and Chinese tokenization, TF-IDF similarity, duplicate
// clustering, the naive title Jaccard baseline, Discussions matching, and
// bilingual intent routing.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INTENT_ROUTES,
  buildTfidfIndex,
  clusterDuplicates,
  cosineSimilarity,
  matchDiscussionsToIssues,
  routeIntent,
  similarityBetween,
  stemEnglish,
  titleJaccard,
  tokenize,
  type IntentRoute,
  type SemanticDoc,
} from './ai-semantic.js';

test('stemEnglish folds common inflections and leaves short words alone', () => {
  assert.equal(stemEnglish('crashing'), 'crash');
  assert.equal(stemEnglish('crashed'), 'crash');
  assert.equal(stemEnglish('crashes'), 'crash');
  assert.equal(stemEnglish('issues'), 'issue');
  assert.equal(stemEnglish('studies'), 'study');
  assert.equal(stemEnglish('running'), 'run');
  assert.equal(stemEnglish('stopped'), 'stop');
  assert.equal(stemEnglish('making'), 'make');
  assert.equal(stemEnglish('quickly'), 'quick');
  assert.equal(stemEnglish('deployment'), 'deploy');
  assert.equal(stemEnglish('classes'), 'class');
  assert.equal(stemEnglish('class'), 'class');
  assert.equal(stemEnglish('fix'), 'fix');
  assert.equal(stemEnglish('bug'), 'bug');
  assert.notEqual(stemEnglish('ing'), '');
});

test('tokenize stems English and drops English stopwords', () => {
  assert.deepEqual(tokenize('The login page crashes when users submit'), [
    'login',
    'page',
    'crash',
    'user',
    'submit',
  ]);
  assert.deepEqual(tokenize('This is not a bug'), ['bug']);
  assert.deepEqual(tokenize('v0.4.0 release'), ['v0', '4', '0', 'release']);
});

test('tokenize emits Chinese unigrams and bigrams and drops stopwords', () => {
  const tokens = tokenize('登录崩溃');
  for (const expected of ['登', '录', '崩', '溃', '登录', '录崩', '崩溃']) {
    assert.ok(tokens.includes(expected), `missing token ${expected}`);
  }
  const withStopwords = tokenize('我们的问题');
  assert.ok(withStopwords.includes('问题'));
  assert.ok(!withStopwords.includes('我们'));
  assert.ok(!withStopwords.includes('我'));
  assert.ok(!withStopwords.includes('的'));
});

test('tokenize handles mixed text and keeps duplicates for term frequency', () => {
  const tokens = tokenize('login 登录 crash crash');
  assert.equal(tokens[0], 'login');
  assert.ok(tokens.includes('登录'));
  assert.equal(tokens.filter((token) => token === 'crash').length, 2);
  assert.ok(tokens.indexOf('login') < tokens.indexOf('crash'));
});

test('TF-IDF similarity is near 1 for identical docs and 0 for unrelated docs', () => {
  const docs: SemanticDoc[] = [
    { id: 'a', title: 'Login page crashes on submit', body: 'Users cannot sign in' },
    { id: 'b', title: 'Login page crashes on submit', body: 'Users cannot sign in' },
    { id: 'c', title: 'Add dark mode theme', body: 'A toggle for night colors' },
  ];
  const index = buildTfidfIndex(docs);
  assert.ok(similarityBetween(index, 0, 1) > 0.999);
  assert.equal(similarityBetween(index, 0, 2), 0);
  assert.equal(cosineSimilarity(new Map(), new Map([['x', 1]])), 0);
  // idf formula: a term in 1 of 3 docs has idf ln(4 / 2) + 1.
  const rare = index.idf.get('dark') as number;
  assert.ok(Math.abs(rare - (Math.log(2) + 1)) < 1e-9);
});

test('title tokens count twice in the TF-IDF vector', () => {
  const index = buildTfidfIndex([
    { id: 'a', title: 'crash', body: 'login' },
    { id: 'b', title: 'login', body: 'crash' },
  ]);
  const titleWeight = index.vectors[0]?.get('crash') as number;
  const bodyWeight = index.vectors[1]?.get('crash') as number;
  assert.ok(Math.abs(titleWeight / bodyWeight - 2) < 1e-9);
});

test('clusterDuplicates groups an English duplicate pair only', () => {
  const clusters = clusterDuplicates([
    {
      id: 'issue-1',
      title: 'Login page crashes on submit',
      body: 'The login form crashes when users submit credentials',
    },
    {
      id: 'issue-2',
      title: 'Login crashes when submitting the form',
      body: 'Users see a crash on the login page after submit',
    },
    {
      id: 'issue-3',
      title: 'Add dark mode theme',
      body: 'Please add a toggle for night colors',
    },
  ]);
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0]?.ids, ['issue-1', 'issue-2']);
  assert.equal(clusters[0]?.pairs.length, 1);
  assert.ok((clusters[0]?.pairs[0]?.similarity as number) >= 0.5);
});

test('clusterDuplicates groups a Chinese duplicate pair only', () => {
  const clusters = clusterDuplicates([
    {
      id: 'zh-1',
      title: '登录页面提交时崩溃',
      body: '用户输入密码后点击登录按钮应用崩溃',
    },
    {
      id: 'zh-2',
      title: '登录提交后应用崩溃',
      body: '输入密码点击登录页面就崩溃',
    },
    {
      id: 'zh-3',
      title: '希望增加深色模式',
      body: '晚上使用时希望有深色主题切换',
    },
  ]);
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0]?.ids, ['zh-1', 'zh-2']);
  assert.ok((clusters[0]?.pairs[0]?.similarity as number) >= 0.5);
});

test('clusterDuplicates groups a cross language pair sharing terms', () => {
  const clusters = clusterDuplicates([
    {
      id: 'mix-1',
      title: 'Login crash 登录崩溃',
      body: 'login page crash after submit 登录页面崩溃',
    },
    {
      id: 'mix-2',
      title: 'Crash on login 登录时崩溃',
      body: 'submit login crash 登录提交崩溃',
    },
    {
      id: 'mix-3',
      title: 'Export report to CSV 导出报表',
      body: 'download the monthly report as a spreadsheet',
    },
  ]);
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0]?.ids, ['mix-1', 'mix-2']);
});

test('titleJaccard is weak on Chinese titles where TF-IDF still matches', () => {
  const a = '登录时崩溃';
  const b = '登录崩溃了';
  // No spaces, so each title is one whitespace token and Jaccard is 0.
  assert.equal(titleJaccard(a, b), 0);
  assert.equal(titleJaccard('login crash', 'login crash again'), 2 / 3);
  const index = buildTfidfIndex([
    { id: 'a', title: a },
    { id: 'b', title: b },
  ]);
  assert.ok(similarityBetween(index, 0, 1) > 0.3);
});

test('matchDiscussionsToIssues picks the best issue per discussion', () => {
  const matches = matchDiscussionsToIssues(
    [
      {
        id: 'disc-1',
        title: 'How to fix the login crash',
        body: 'The login page crashes when I submit the form',
      },
      { id: 'disc-2', title: 'Dark mode request', body: 'Any plans for a night theme' },
    ],
    [
      { id: 'issue-1', title: 'Login page crash on submit', body: 'Form crashes after login' },
      { id: 'issue-2', title: 'Add export to CSV', body: 'Download reports as spreadsheets' },
    ],
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.discussionId, 'disc-1');
  assert.equal(matches[0]?.issueId, 'issue-1');
  assert.ok((matches[0]?.similarity as number) >= 0.35);
  assert.deepEqual(matchDiscussionsToIssues([], [{ id: 'x', title: 'y' }]), []);
});

test('routeIntent routes English queries to the right intent', () => {
  const cases: Array<[string, IntentRoute]> = [
    ['check the repo health score', 'health'],
    ['review this pull request', 'pr-review'],
    ['triage the open issues', 'triage'],
    ['draft the release notes', 'release-notes'],
    ['who owns these files', 'codeowners'],
    ['first response time SLA', 'response-time'],
    ['unanswered discussions', 'discussions'],
    ['run the benchmark', 'benchmark'],
    ['stale issues', 'stale'],
    ['good first issues for newcomers', 'first-issue'],
    ['weekly digest', 'weekly'],
    ['bus factor risk', 'insights'],
    ['which PRs to review first', 'review-queue'],
  ];
  for (const [query, route] of cases) {
    assert.equal(routeIntent(query).route, route, query);
  }
  assert.equal(INTENT_ROUTES.length, 16);
});

test('routeIntent routes Chinese queries and explains the release decision', () => {
  const cases: Array<[string, IntentRoute]> = [
    ['仓库健康度怎么样', 'health'],
    ['审查这个 PR', 'pr-review'],
    ['给 issue 分类去重', 'triage'],
    ['写发版说明', 'release-notes'],
    ['代码归属覆盖', 'codeowners'],
    ['首响时长', 'response-time'],
    ['未回答的讨论', 'discussions'],
    ['跑消融基准', 'benchmark'],
    ['过期 issue', 'stale'],
    ['新手任务', 'first-issue'],
    ['本周周报', 'weekly'],
    ['巴士因子', 'insights'],
    ['评审队列', 'review-queue'],
  ];
  for (const [query, route] of cases) {
    assert.equal(routeIntent(query).route, route, query);
  }

  const release = routeIntent('能不能发版 v0.4.0？检查阻塞项和 CODEOWNERS');
  assert.equal(release.route, 'release-ready');
  assert.ok(release.also.includes('codeowners'));
  assert.ok(release.matched.includes('能不能发版'));
  assert.ok(release.confidence > 0.5 && release.confidence < 1);
  assert.ok(release.trace.some((line) => line.startsWith('matched release-ready:')));
  assert.ok(
    release.trace.some((line) => line.startsWith('routed to release-ready')),
  );

  const fallback = routeIntent('hello there');
  assert.equal(fallback.route, 'demo-overview');
  assert.equal(fallback.confidence, 0);
  assert.deepEqual(fallback.matched, []);
});
