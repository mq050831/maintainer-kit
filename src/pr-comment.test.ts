// Tests for posting PR/issue comments (src/pr-comment.ts): happy path,
// token resolution, token-missing errors, and rate-limit handling.
// All network traffic is stubbed by replacing global fetch.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import { postIssueComment, postReviewComment, resolveWriteToken } from './pr-comment.js';

const FAKE_TOKEN = 'tok_test_pr_comment_12345';

const originalFetch = globalThis.fetch;

type Call = { url: string; init?: RequestInit };

let calls: Call[] = [];

function stubFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): void {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

/** Run `fn` with GITHUB_TOKEN/GH_TOKEN removed; restore afterwards. */
async function withoutEnvTokens(fn: () => Promise<void>): Promise<void> {
  const savedGh = process.env.GITHUB_TOKEN;
  const savedGhToken = process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
  try {
    await fn();
  } finally {
    if (savedGh === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = savedGh;
    if (savedGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = savedGhToken;
  }
}

test('postReviewComment POSTs to the issue-comments endpoint with a Bearer token', async () => {
  stubFetch(() => json({ id: 99, html_url: 'https://github.com/o/r/pull/7#issuecomment-99', body: 'LGTM' }));
  const gh = new GitHub(FAKE_TOKEN);
  const comment = await postReviewComment(gh, 'o', 'r', 7, 'LGTM');
  assert.equal(comment.id, 99);
  assert.equal(comment.html_url, 'https://github.com/o/r/pull/7#issuecomment-99');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/o/r/issues/7/comments');
  assert.equal(calls[0].init?.method, 'POST');
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { body: 'LGTM' });
});

test('postIssueComment uses the same endpoint for plain issues', async () => {
  stubFetch(() => json({ id: 5, html_url: 'https://example.invalid/c/5', body: 'hi' }));
  const gh = new GitHub(FAKE_TOKEN);
  const comment = await postIssueComment(gh, 'o', 'r', 12, 'hi');
  assert.equal(comment.id, 5);
  assert.equal(calls[0].url, 'https://api.github.com/repos/o/r/issues/12/comments');
});

test('an explicit token argument wins when the GitHub instance has none', async () => {
  stubFetch(() => json({ id: 1, html_url: 'https://example.invalid/c/1', body: 'x' }));
  const gh = new GitHub();
  await postReviewComment(gh, 'o', 'r', 3, 'x', FAKE_TOKEN);
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${FAKE_TOKEN}`);
});

test('resolveWriteToken precedence: explicit, then instance, then env', async () => {
  await withoutEnvTokens(async () => {
    const ghWith = new GitHub(FAKE_TOKEN);
    assert.equal(resolveWriteToken(ghWith, 'explicit'), 'explicit');
    assert.equal(resolveWriteToken(ghWith), FAKE_TOKEN);
    assert.equal(resolveWriteToken(new GitHub()), undefined);

    process.env.GITHUB_TOKEN = 'env-token';
    assert.equal(resolveWriteToken(new GitHub()), 'env-token');
  });
});

test('posting without any token throws a clear error and makes no request', async () => {
  await withoutEnvTokens(async () => {
    stubFetch(() => json({}));
    const gh = new GitHub();
    await assert.rejects(
      () => postReviewComment(gh, 'o', 'r', 7, 'LGTM'),
      (err: unknown) => {
        const msg = (err as Error).message;
        assert.match(msg, /requires a GitHub token/);
        assert.match(msg, /GITHUB_TOKEN/);
        assert.ok(!msg.includes(FAKE_TOKEN), 'error must never contain a token');
        return true;
      },
    );
    assert.equal(calls.length, 0, 'no request was attempted');
  });
});

test('a rate-limit 403 surfaces the reset time and never leaks the token', async () => {
  stubFetch(() => new Response('Forbidden', {
    status: 403,
    headers: { 'x-ratelimit-reset': '1790000000', 'x-ratelimit-remaining': '0' },
  }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => postReviewComment(gh, 'o', 'r', 7, 'LGTM'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /rate limit hit \(403\)/);
      assert.ok(msg.includes(new Date(1790000000 * 1000).toISOString()));
      assert.ok(!msg.includes(FAKE_TOKEN), `error leaked the token: ${msg}`);
      return true;
    },
  );
});

test('a 403 with requests remaining is a generic error, not a rate-limit error', async () => {
  stubFetch(() => new Response('Forbidden', {
    status: 403,
    headers: { 'x-ratelimit-reset': '1790000000', 'x-ratelimit-remaining': '5' },
  }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => postReviewComment(gh, 'o', 'r', 7, 'LGTM'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API 403 for \/repos\/o\/r\/issues\/7\/comments: Forbidden/);
      assert.doesNotMatch(msg, /rate limit hit/);
      assert.ok(!msg.includes(FAKE_TOKEN));
      return true;
    },
  );
});

test('a 422 error is a generic API error without the token', async () => {
  stubFetch(() => new Response('{"message":"Validation Failed"}', { status: 422 }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => postReviewComment(gh, 'o', 'r', 7, 'LGTM'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API 422 for \/repos\/o\/r\/issues\/7\/comments/);
      assert.ok(!msg.includes(FAKE_TOKEN));
      return true;
    },
  );
});


test('postIssueComment uses the GitHub instance base URL when overridden', async () => {
  stubFetch(() => json({ id: 1, html_url: 'https://example.invalid/c/1', body: 'x' }));
  const gh = new GitHub(FAKE_TOKEN, { baseUrl: 'http://127.0.0.1:9' });
  await postIssueComment(gh, 'o', 'r', 3, 'x');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:9/repos/o/r/issues/3/comments');
});


test('a 200 with a non-JSON body rejects with a clear error naming the path', async () => {
  stubFetch(() => new Response('<html>proxy error</html>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => postReviewComment(gh, 'o', 'r', 7, 'LGTM'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /non-JSON response for \/repos\/o\/r\/issues\/7\/comments \(status 200/);
      assert.doesNotMatch(msg, /Unexpected token/, 'no bare SyntaxError leaks through');
      assert.ok(!msg.includes(FAKE_TOKEN), `error leaked the token: ${msg}`);
      return true;
    },
  );
});

test('a fetch failure is wrapped with the path instead of a bare fetch failed', async () => {
  stubFetch(() => {
    throw new TypeError('fetch failed');
  });
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => postReviewComment(gh, 'o', 'r', 7, 'LGTM'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API request failed for \/repos\/o\/r\/issues\/7\/comments: fetch failed/);
      assert.ok(!msg.includes(FAKE_TOKEN), `error leaked the token: ${msg}`);
      return true;
    },
  );
});
