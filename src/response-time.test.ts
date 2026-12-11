import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub } from './github.js';
import {
  analyzeResponseTime,
  fetchResponseTime,
  responseTimeToMarkdown,
  DEFAULT_SLA_HOURS,
  type ResponseTimeItem,
} from './response-time.js';

const originalFetch = globalThis.fetch;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    return handler(String(input), init);
  }) as typeof fetch;
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

function item(overrides: Partial<ResponseTimeItem> = {}): ResponseTimeItem {
  return {
    number: 1,
    kind: 'issue',
    title: 'Something broke',
    author: 'alice',
    labels: [],
    createdAt: '2026-12-01T00:00:00Z',
    firstResponseHours: null,
    firstResponder: null,
    ...overrides,
  };
}

const NOW = new Date('2026-12-10T00:00:00Z');

test('median, p90, and SLA share come from answered items only', () => {
  const report = analyzeResponseTime(
    [
      item({ number: 1, firstResponseHours: 2, firstResponder: 'bob' }),
      item({ number: 2, firstResponseHours: 10, firstResponder: 'bob' }),
      item({ number: 3, firstResponseHours: 30, firstResponder: 'carol' }),
      item({ number: 4, firstResponseHours: 100, firstResponder: 'carol' }),
      item({ number: 5 }), // unanswered: excluded from median/p90/SLA
    ],
    { repo: 'o/r', now: NOW },
  );
  assert.equal(report.sampled, 5);
  assert.equal(report.answered, 4);
  assert.equal(report.unanswered, 1);
  assert.equal(report.medianHours, 20); // (10 + 30) / 2
  assert.equal(report.p90Hours, 100);
  assert.equal(report.withinSla, 2); // 2h and 10h are within 24h
  assert.equal(report.withinSlaPct, 0.5);
  assert.equal(report.slaHours, DEFAULT_SLA_HOURS);
});

test('empty sample reports null stats instead of zeroes', () => {
  const report = analyzeResponseTime([], { repo: 'o/r', now: NOW });
  assert.equal(report.sampled, 0);
  assert.equal(report.medianHours, null);
  assert.equal(report.p90Hours, null);
  assert.equal(report.withinSlaPct, null);
  assert.deepEqual(report.byLabel, []);
  assert.deepEqual(report.unansweredItems, []);
});

test('a custom SLA target changes the within-SLA count', () => {
  const report = analyzeResponseTime(
    [item({ firstResponseHours: 5 }), item({ firstResponseHours: 30 })],
    { slaHours: 4, now: NOW },
  );
  assert.equal(report.withinSla, 0);
  assert.equal(report.withinSlaPct, 0);
});

test('per-label breakdown counts an item under each of its labels', () => {
  const report = analyzeResponseTime(
    [
      item({ number: 1, labels: ['bug', 'urgent'], firstResponseHours: 2 }),
      item({ number: 2, labels: ['bug'], firstResponseHours: 30 }),
      item({ number: 3, labels: ['docs'] }), // unanswered docs item
    ],
    { now: NOW },
  );
  const byLabel = new Map(report.byLabel.map((l) => [l.label, l]));
  assert.equal(byLabel.get('bug')?.count, 2);
  assert.equal(byLabel.get('bug')?.answered, 2);
  assert.equal(byLabel.get('bug')?.medianHours, 16);
  assert.equal(byLabel.get('bug')?.withinSla, 0.5);
  assert.equal(byLabel.get('urgent')?.count, 1);
  assert.equal(byLabel.get('urgent')?.medianHours, 2);
  assert.equal(byLabel.get('docs')?.count, 1);
  assert.equal(byLabel.get('docs')?.answered, 0);
  assert.equal(byLabel.get('docs')?.medianHours, null);
  assert.equal(byLabel.get('docs')?.withinSla, null);
});

test('unanswered items list the oldest wait first with ages in hours', () => {
  const report = analyzeResponseTime(
    [
      item({ number: 1, createdAt: '2026-12-09T00:00:00Z' }), // 24h old
      item({ number: 2, createdAt: '2026-12-07T12:00:00Z' }), // 60h old
      item({ number: 3, firstResponseHours: 1 }), // answered: not listed
    ],
    { now: NOW },
  );
  assert.deepEqual(
    report.unansweredItems.map((u) => u.number),
    [2, 1],
  );
  assert.equal(report.unansweredItems[0].ageHours, 60);
  assert.equal(report.unansweredItems[1].ageHours, 24);
});

test('PRs and issues share the same report', () => {
  const report = analyzeResponseTime(
    [
      item({ number: 1, kind: 'pr', title: 'Fix the bug', firstResponseHours: 4 }),
      item({ number: 2, kind: 'issue', firstResponseHours: 8 }),
    ],
    { now: NOW },
  );
  assert.equal(report.sampled, 2);
  assert.equal(report.medianHours, 6);
  assert.equal(report.items[0].kind, 'pr');
});

test('markdown renders the summary, label table, and waiting list', () => {
  const report = analyzeResponseTime(
    [
      item({ number: 1, labels: ['bug'], firstResponseHours: 2, firstResponder: 'bob' }),
      item({ number: 2, labels: ['bug'], createdAt: '2026-12-09T00:00:00Z' }),
    ],
    { repo: 'o/r', now: NOW },
  );
  const md = responseTimeToMarkdown(report);
  assert.match(md, /Median first response: 2h/);
  assert.match(md, /Within SLA \(24h\): 1 of 1 answered \(100%\)/);
  assert.match(md, /\| bug \| 2 \| 1 \| 2h \| 100% \|/);
  assert.match(md, /\| #2 \| issue \| Something broke \| 24h \|/);
  assert.match(md, /Generated by maintainer-kit/);
});

test('markdown with no answers says so instead of showing zeroes', () => {
  const md = responseTimeToMarkdown(analyzeResponseTime([], { repo: 'o/r', now: NOW }));
  assert.match(md, /Sampled: 0 items \(0 answered, 0 unanswered\)/);
  assert.match(md, /Median first response: n\/a/);
  assert.doesNotMatch(md, /## By label/);
  assert.doesNotMatch(md, /## Still waiting/);
});

test('an unparseable created date reports an unknown age, not NaNh', () => {
  const report = analyzeResponseTime(
    [item({ number: 1, createdAt: 'not-a-date' })],
    { repo: 'o/r', now: NOW },
  );
  assert.equal(report.unansweredItems[0].ageHours, null);
  const md = responseTimeToMarkdown(report);
  assert.ok(md.includes('| #1 | issue | Something broke | unknown |'));
  assert.doesNotMatch(md, /NaN/);
});

test('markdown escapes pipes in titles and labels', () => {
  const report = analyzeResponseTime(
    [
      item({ number: 1, title: 'a | b', labels: ['x|y'], firstResponseHours: 2, firstResponder: 'bob' }),
      item({ number: 2, title: 'Fix | break', labels: [] }),
    ],
    { repo: 'o/r', now: NOW },
  );
  const md = responseTimeToMarkdown(report);
  assert.ok(md.includes('| x\\|y | 1 | 1 | 2h | 100% |'));
  assert.ok(md.includes('| #2 | issue | Fix \\| break |'));
});

// ---------------------------------------------------------------------------
// Live gathering (stubbed fetch)
// ---------------------------------------------------------------------------

test('fetchResponseTime skips an invalid early comment and still finds the later valid response', async () => {
  const nowMs = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  stubFetch((url) => {
    if (url.includes('/issues?state=all')) {
      return json([{
        number: 1, title: 'Skewed thread', body: null, user: { login: 'alice' },
        labels: [], created_at: iso(nowMs - 2 * 3600e3), updated_at: iso(nowMs - 3600e3), comments: 2,
      }]);
    }
    if (url.includes('/issues/1/comments')) {
      return json([
        { user: { login: 'bob' }, created_at: iso(nowMs - 3 * 3600e3) }, // 1h before creation: clock skew
        { user: { login: 'carol' }, created_at: iso(nowMs - 3600e3) }, // 1h after creation: the response
      ]);
    }
    throw new Error(`unexpected URL: ${url}`);
  });
  const gh = new GitHub();
  const items = await fetchResponseTime(gh, 'o', 'r');
  assert.equal(items.length, 1);
  assert.equal(items[0].firstResponseHours, 1);
  assert.equal(items[0].firstResponder, 'carol');
});

test('fetchResponseTime sees a PR answered only by a review, and ignores draft reviews', async () => {
  const nowMs = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  stubFetch((url) => {
    if (url.includes('/issues?state=all')) {
      return json([{
        number: 2, title: 'Reviewed PR', body: null, user: { login: 'alice' },
        labels: [], created_at: iso(nowMs - 2 * 3600e3), updated_at: iso(nowMs - 3600e3),
        comments: 0, pull_request: {},
      }]);
    }
    if (url.includes('/issues/2/comments')) return json([]);
    if (url.includes('/pulls/2/reviews')) {
      return json([
        { user: { login: 'erin' }, state: 'PENDING', submitted_at: iso(nowMs - 1.5 * 3600e3) },
        { user: { login: 'dave' }, state: 'APPROVED', submitted_at: iso(nowMs - 0.5 * 3600e3) },
      ]);
    }
    throw new Error(`unexpected URL: ${url}`);
  });
  const gh = new GitHub();
  const items = await fetchResponseTime(gh, 'o', 'r');
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'pr');
  assert.equal(items[0].firstResponseHours, 1.5);
  assert.equal(items[0].firstResponder, 'dave');
});

test('fetchResponseTime rejects a non-positive limit or window', async () => {
  const gh = new GitHub();
  await assert.rejects(() => fetchResponseTime(gh, 'o', 'r', { limit: 0 }), /Invalid limit: 0/);
  await assert.rejects(() => fetchResponseTime(gh, 'o', 'r', { limit: -1 }), /Invalid limit: -1/);
  await assert.rejects(() => fetchResponseTime(gh, 'o', 'r', { windowDays: -1 }), /Invalid windowDays: -1/);
});
