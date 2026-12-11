// Tests for Discussions triage (src/discussions.ts): the pure
// classification, the Markdown output, and the GraphQL fetch with a
// stubbed network (no real requests).
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import {
  discussionsToMarkdown,
  fetchDiscussions,
  summarizeDiscussions,
  type DiscussionInput,
} from './discussions.js';

const NOW = new Date('2026-12-01T12:00:00Z');

const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
});

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

function discussion(overrides: Partial<DiscussionInput> = {}): DiscussionInput {
  return {
    number: 1,
    title: 'How do I configure stale thresholds?',
    category: 'Q&A',
    answerable: true,
    createdAt: '2026-11-28T10:00:00Z',
    updatedAt: '2026-11-29T10:00:00Z',
    author: 'carol',
    comments: 2,
    answerChosenAt: null,
    ...overrides,
  };
}

test('unanswered means answerable with no chosen answer', () => {
  const report = summarizeDiscussions([
    discussion({ number: 1 }),
    discussion({ number: 2, answerChosenAt: '2026-11-28T10:00:00Z', comments: 3 }),
    discussion({ number: 3, answerable: false, category: 'General' }),
    discussion({ number: 4, answerable: false, category: 'Announcements' }),
  ], 30, NOW, 'o/r');
  assert.equal(report.total, 4);
  assert.equal(report.answerable, 2);
  assert.equal(report.answered, 1);
  assert.deepEqual(report.unanswered.map((d) => d.number), [1]);
  assert.deepEqual(report.stale, []);
});

test('stale means unanswered and untouched for the threshold days', () => {
  const report = summarizeDiscussions([
    discussion({ number: 1, updatedAt: '2026-10-20T10:00:00Z' }),
    discussion({ number: 2, updatedAt: '2026-11-29T10:00:00Z' }),
    discussion({ number: 3, updatedAt: '2026-10-01T10:00:00Z', answerChosenAt: '2026-10-02T10:00:00Z' }),
  ], 30, NOW, 'o/r');
  assert.deepEqual(report.unanswered.map((d) => d.number), [1, 2]);
  assert.deepEqual(report.stale.map((d) => d.number), [1]);
  assert.equal(report.days, 30);
});

test('an unparseable updatedAt is never counted stale', () => {
  const report = summarizeDiscussions([
    discussion({ number: 1, updatedAt: 'not-a-date' }),
  ], 30, NOW, 'o/r');
  assert.deepEqual(report.unanswered.map((d) => d.number), [1]);
  assert.deepEqual(report.stale, []);
});

test('discussionsToMarkdown renders counts and the unanswered table', () => {
  const report = summarizeDiscussions([
    discussion({ number: 1, updatedAt: '2026-10-20T10:00:00Z' }),
    discussion({ number: 2, updatedAt: '2026-11-29T10:00:00Z' }),
  ], 30, NOW, 'o/r', 5);
  const md = discussionsToMarkdown(report);
  assert.match(md, /# Discussions: o\/r/);
  assert.match(md, /Total discussions: 5 \(showing the 2 most recently updated\)/);
  assert.match(md, /Unanswered: 2/);
  assert.match(md, /Stale unanswered \(no update in 30 days\): 1/);
  assert.match(md, /\| 1 \| How do I configure stale thresholds\? \| Q&A \| 2 \| 2026-10-20 \| stale \|/);
  assert.match(md, /\| 2 \| How do I configure stale thresholds\? \| Q&A \| 2 \| 2026-11-29 \| waiting \|/);
});

test('discussionsToMarkdown escapes pipes in titles and categories', () => {
  const report = summarizeDiscussions([
    discussion({ number: 1, title: 'A | B', category: 'Q|A', updatedAt: '2026-10-20T10:00:00Z' }),
  ], 30, NOW, 'o/r', 1);
  const md = discussionsToMarkdown(report);
  assert.ok(md.includes('| 1 | A \\| B | Q\\|A | 2 | 2026-10-20 | stale |'));
});

test('discussionsToMarkdown handles no unanswered discussions and disabled repos', () => {
  const empty = summarizeDiscussions([
    discussion({ number: 1, answerChosenAt: '2026-11-28T10:00:00Z' }),
  ], 30, NOW, 'o/r');
  assert.match(discussionsToMarkdown(empty), /No unanswered discussions\./);
  const disabled = summarizeDiscussions([], 30, NOW, 'o/r', 0, false);
  assert.match(discussionsToMarkdown(disabled), /Discussions are not enabled/);
});

test('fetchDiscussions maps the GraphQL response to DiscussionInput', async () => {
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    assert.match(body.query, /discussions/);
    assert.equal(body.variables.owner, 'o');
    assert.equal(body.variables.name, 'r');
    assert.equal(body.variables.first, 50);
    return json({
      data: {
        repository: {
          hasDiscussionsEnabled: true,
          discussions: {
            totalCount: 2,
            nodes: [
              {
                number: 1, title: 'Q1',
                category: { name: 'Q&A', isAnswerable: true },
                createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-29T10:00:00Z',
                author: { login: 'carol' }, comments: { totalCount: 2 }, answerChosenAt: null,
              },
              {
                number: 2, title: 'A1',
                category: null,
                createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-20T10:00:00Z',
                author: null, comments: null, answerChosenAt: '2026-11-21T10:00:00Z',
              },
            ],
          },
        },
      },
    });
  }) as typeof fetch;
  const gh = new GitHub('tok_test_discussions');
  const result = await fetchDiscussions(gh, 'o', 'r');
  assert.equal(result.discussionsEnabled, true);
  assert.equal(result.total, 2);
  assert.deepEqual(result.discussions[0], {
    number: 1, title: 'Q1', category: 'Q&A', answerable: true,
    createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-29T10:00:00Z',
    author: 'carol', comments: 2, answerChosenAt: null,
  });
  // Missing category/author/comments fall back instead of throwing.
  assert.equal(result.discussions[1].category, 'Uncategorized');
  assert.equal(result.discussions[1].answerable, false);
  assert.equal(result.discussions[1].author, 'ghost');
  assert.equal(result.discussions[1].comments, 0);
});

test('fetchDiscussions returns disabled with an empty list when Discussions are off', async () => {
  globalThis.fetch = (async () => json({
    data: { repository: { hasDiscussionsEnabled: false, discussions: null } },
  })) as typeof fetch;
  const gh = new GitHub('tok_test_discussions');
  const result = await fetchDiscussions(gh, 'o', 'r');
  assert.equal(result.discussionsEnabled, false);
  assert.deepEqual(result.discussions, []);
});

test('fetchDiscussions throws a clear error when the repo is not found', async () => {
  globalThis.fetch = (async () => json({ data: { repository: null } })) as typeof fetch;
  const gh = new GitHub('tok_test_discussions');
  await assert.rejects(
    () => fetchDiscussions(gh, 'o', 'missing'),
    /not found or not accessible: o\/missing/,
  );
});

test('fetchDiscussions without a token fails fast before any request', async () => {
  let fetched = false;
  globalThis.fetch = (async () => {
    fetched = true;
    return json({});
  }) as typeof fetch;
  const gh = new GitHub();
  await assert.rejects(
    () => fetchDiscussions(gh, 'o', 'r'),
    /needs a token/,
  );
  assert.equal(fetched, false, 'no request should be made without a token');
});
