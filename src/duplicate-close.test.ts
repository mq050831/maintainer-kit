// Tests for closing an issue as a duplicate (src/duplicate-close.ts):
// comment-then-close order, token-missing errors, and failure safety.
// All network traffic is stubbed by replacing global fetch.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import { closeDuplicate } from './duplicate-close.js';

const FAKE_TOKEN = 'tok_test_dup_close_67890';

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

test('closeDuplicate posts the duplicate comment first, then PATCHes state closed', async () => {
  stubFetch((_url, init) => {
    if (init?.method === 'POST') {
      return json({ id: 42, html_url: 'https://example.invalid/c/42', body: 'dup' });
    }
    if (init?.method === 'PATCH') return json({ state: 'closed' });
    throw new Error(`unexpected method ${init?.method}`);
  });
  const gh = new GitHub(FAKE_TOKEN);
  const result = await closeDuplicate(gh, 'o', 'r', 15, 9, 0.92);
  assert.deepEqual(result, {
    issueNumber: 15,
    duplicateOf: 9,
    score: 0.92,
    commentId: 42,
    commentUrl: 'https://example.invalid/c/42',
    closed: true,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.github.com/repos/o/r/issues/15/comments');
  assert.equal(calls[0].init?.method, 'POST');
  const commentBody = JSON.parse(String(calls[0].init?.body)) as { body: string };
  assert.match(commentBody.body, /duplicate of #9/);
  assert.match(commentBody.body, /0\.92/);
  assert.equal(calls[1].url, 'https://api.github.com/repos/o/r/issues/15');
  assert.equal(calls[1].init?.method, 'PATCH');
});

test('closeDuplicate without any token throws before any request and never leaks the token', async () => {
  await withoutEnvTokens(async () => {
    stubFetch(() => json({}));
    const gh = new GitHub();
    await assert.rejects(
      () => closeDuplicate(gh, 'o', 'r', 15, 9, 0.92),
      (err: unknown) => {
        const msg = (err as Error).message;
        assert.match(msg, /requires a GitHub token/);
        assert.ok(!msg.includes(FAKE_TOKEN), 'error must never contain a token');
        return true;
      },
    );
    assert.equal(calls.length, 0, 'no request was attempted');
  });
});

test('when the comment post fails, the issue is not closed', async () => {
  stubFetch(() => new Response('Validation Failed', { status: 422 }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => closeDuplicate(gh, 'o', 'r', 15, 9, 0.92),
    /GitHub API 422/,
  );
  assert.equal(calls.length, 1, 'only the comment POST was attempted');
  assert.equal(calls[0].init?.method, 'POST');
});

test('when the close PATCH fails, the error surfaces without the token', async () => {
  stubFetch((_url, init) => {
    if (init?.method === 'POST') {
      return json({ id: 1, html_url: 'https://example.invalid/c/1', body: 'dup' });
    }
    return new Response('Forbidden', { status: 403 });
  });
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => closeDuplicate(gh, 'o', 'r', 15, 9, 0.92),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API 403/);
      assert.ok(!msg.includes(FAKE_TOKEN), `error leaked the token: ${msg}`);
      return true;
    },
  );
  assert.equal(calls.length, 2);
});

test('closeDuplicate PATCH records state_reason duplicate, not just closed', async () => {
  stubFetch((_url, init) => {
    if (init?.method === 'POST') {
      return json({ id: 42, html_url: 'https://example.invalid/c/42', body: 'dup' });
    }
    if (init?.method === 'PATCH') return json({ state: 'closed' });
    throw new Error(`unexpected method ${init?.method}`);
  });
  const gh = new GitHub(FAKE_TOKEN);
  await closeDuplicate(gh, 'o', 'r', 15, 9, 0.92);
  const patchBody = JSON.parse(String(calls[1].init?.body)) as { state: string; state_reason?: string };
  assert.equal(patchBody.state, 'closed');
  assert.equal(patchBody.state_reason, 'duplicate');
});

test('closeDuplicate with an explicit token sends it on both calls (no instance token)', async () => {
  await withoutEnvTokens(async () => {
    stubFetch((_url, init) => {
      if (init?.method === 'POST') {
        return json({ id: 42, html_url: 'https://example.invalid/c/42', body: 'dup' });
      }
      if (init?.method === 'PATCH') return json({ state: 'closed' });
      throw new Error(`unexpected method ${init?.method}`);
    });
    const gh = new GitHub(); // no instance token
    await closeDuplicate(gh, 'o', 'r', 15, 9, 0.92, 'tok_explicit_dup');
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(
        (c.init?.headers as Record<string, string>).Authorization,
        'Bearer tok_explicit_dup',
      );
    }
  });
});
