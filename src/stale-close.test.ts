// Tests for stale --close (src/stale-close.ts): the close plan, the
// comment-then-close order, and token-missing errors. All network
// traffic is stubbed by replacing global fetch.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import {
  closeStaleItem,
  closeStaleItems,
  planStaleClose,
  staleCloseToMarkdown,
  type StaleCloseTarget,
} from './stale-close.js';

const FAKE_TOKEN = 'tok_test_stale_close_12345';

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

const REPORT = {
  issues: [
    { number: 2, title: 'Old bug', daysStale: 90 },
    { number: 7, title: 'Forgotten request', daysStale: 45 },
  ],
  prs: [{ number: 5, title: 'Stale PR', daysStale: 60 }],
  daysIssue: 30,
  daysPR: 14,
};

test('planStaleClose lists stale issues then PRs, most-stale first, with thresholds', () => {
  const plan = planStaleClose(REPORT);
  assert.deepEqual(
    plan.map((p) => [p.number, p.kind, p.thresholdDays]),
    [[2, 'issue', 30], [7, 'issue', 30], [5, 'pr', 14]],
  );
  assert.deepEqual(plan.map((p) => p.daysStale), [90, 45, 60]);
});

test('planStaleClose is pure: planning makes no network calls', () => {
  stubFetch(() => { throw new Error('plan must not fetch'); });
  const plan = planStaleClose(REPORT);
  assert.equal(plan.length, 3);
  assert.equal(calls.length, 0, 'a dry-run plan closes nothing');
});

test('planStaleClose of an empty report is empty', () => {
  assert.deepEqual(planStaleClose({ issues: [], prs: [], daysIssue: 30, daysPR: 14 }), []);
});

test('staleCloseToMarkdown dry run lists each item with kind and staleness', () => {
  const md = staleCloseToMarkdown(planStaleClose(REPORT), false);
  assert.match(md, /Would close \(dry run/);
  assert.match(md, /#2: Old bug \(issue, 90d stale\)/);
  assert.match(md, /#5: Stale PR \(PR, 60d stale\)/);
  assert.match(md, /Dry run\. Nothing was closed\. Add --apply to close these items\./);
});

test('staleCloseToMarkdown applied run reports what was closed', () => {
  const md = staleCloseToMarkdown(planStaleClose(REPORT), true);
  assert.match(md, /Closed \(3\)/);
  assert.match(md, /Closed 3 items\./);
  assert.doesNotMatch(md, /Dry run/);
});

test('staleCloseToMarkdown handles an empty plan', () => {
  const md = staleCloseToMarkdown([], false);
  assert.match(md, /No stale items to close\./);
});

test('closeStaleItem posts the stale reason first, then PATCHes state closed', async () => {
  stubFetch((_url, init) => {
    if (init?.method === 'POST') {
      return json({ id: 77, html_url: 'https://example.invalid/c/77', body: 'stale' });
    }
    if (init?.method === 'PATCH') return json({ state: 'closed' });
    throw new Error(`unexpected method ${init?.method}`);
  });
  const gh = new GitHub(FAKE_TOKEN);
  const target: StaleCloseTarget = { number: 2, title: 'Old bug', daysStale: 90, kind: 'issue', thresholdDays: 30 };
  const result = await closeStaleItem(gh, 'o', 'r', target);
  assert.deepEqual(result, {
    number: 2,
    kind: 'issue',
    title: 'Old bug',
    daysStale: 90,
    commentId: 77,
    commentUrl: 'https://example.invalid/c/77',
    closed: true,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.github.com/repos/o/r/issues/2/comments');
  assert.equal(calls[0].init?.method, 'POST');
  const commentBody = JSON.parse(String(calls[0].init?.body)) as { body: string };
  assert.match(commentBody.body, /Closing as stale/);
  assert.match(commentBody.body, /90 days/);
  assert.match(commentBody.body, /threshold: 30 days/);
  assert.equal(calls[1].url, 'https://api.github.com/repos/o/r/issues/2');
  assert.equal(calls[1].init?.method, 'PATCH');
  const patchBody = JSON.parse(String(calls[1].init?.body)) as { state: string };
  assert.equal(patchBody.state, 'closed');
});

test('closeStaleItem closes a stale PR through the same issues endpoint', async () => {
  stubFetch((_url, init) => {
    if (init?.method === 'POST') return json({ id: 1, html_url: 'https://example.invalid/c/1', body: 'stale' });
    if (init?.method === 'PATCH') return json({ state: 'closed' });
    throw new Error(`unexpected method ${init?.method}`);
  });
  const gh = new GitHub(FAKE_TOKEN);
  const result = await closeStaleItem(gh, 'o', 'r', { number: 5, title: 'Stale PR', daysStale: 60, kind: 'pr', thresholdDays: 14 });
  assert.equal(result.kind, 'pr');
  assert.equal(calls[1].url, 'https://api.github.com/repos/o/r/issues/5');
  const commentBody = JSON.parse(String(calls[0].init?.body)) as { body: string };
  assert.match(commentBody.body, /pull request/);
});

test('closeStaleItems closes exactly the planned items, in plan order', async () => {
  stubFetch((_url, init) => {
    if (init?.method === 'POST') return json({ id: 1, html_url: 'https://example.invalid/c/1', body: 'stale' });
    if (init?.method === 'PATCH') return json({ state: 'closed' });
    throw new Error(`unexpected method ${init?.method}`);
  });
  const gh = new GitHub(FAKE_TOKEN);
  const plan = planStaleClose(REPORT);
  const results = await closeStaleItems(gh, 'o', 'r', plan);
  assert.deepEqual(results.map((r) => r.number), [2, 7, 5]);
  assert.ok(results.every((r) => r.closed));
  const patches = calls.filter((c) => c.init?.method === 'PATCH');
  assert.deepEqual(
    patches.map((c) => c.url),
    [
      'https://api.github.com/repos/o/r/issues/2',
      'https://api.github.com/repos/o/r/issues/7',
      'https://api.github.com/repos/o/r/issues/5',
    ],
  );
  assert.equal(calls.length, 6, 'one comment + one close per item, nothing else');
});

test('closeStaleItems with no token refuses before any request', async () => {
  await withoutEnvTokens(async () => {
    stubFetch(() => json({}));
    const gh = new GitHub();
    await assert.rejects(
      () => closeStaleItems(gh, 'o', 'r', planStaleClose(REPORT)),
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

test('closeStaleItem with no token throws before any request', async () => {
  await withoutEnvTokens(async () => {
    stubFetch(() => json({}));
    const gh = new GitHub();
    await assert.rejects(
      () => closeStaleItem(gh, 'o', 'r', { number: 2, title: 'Old bug', daysStale: 90, kind: 'issue', thresholdDays: 30 }),
      /requires a GitHub token/,
    );
    assert.equal(calls.length, 0);
  });
});

test('when the comment post fails, the item is not closed', async () => {
  stubFetch(() => new Response('Validation Failed', { status: 422 }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => closeStaleItem(gh, 'o', 'r', { number: 2, title: 'Old bug', daysStale: 90, kind: 'issue', thresholdDays: 30 }),
    /GitHub API 422/,
  );
  assert.equal(calls.length, 1, 'only the comment POST was attempted');
  assert.equal(calls[0].init?.method, 'POST');
});

test('closeStaleItem with an explicit token sends it on both calls (no instance token)', async () => {
  await withoutEnvTokens(async () => {
    stubFetch((_url, init) => {
      if (init?.method === 'POST') {
        return json({ id: 77, html_url: 'https://example.invalid/c/77', body: 'stale' });
      }
      if (init?.method === 'PATCH') return json({ state: 'closed' });
      throw new Error(`unexpected method ${init?.method}`);
    });
    const gh = new GitHub(); // no instance token
    const target: StaleCloseTarget = { number: 2, title: 'Old bug', daysStale: 90, kind: 'issue', thresholdDays: 30 };
    await closeStaleItem(gh, 'o', 'r', target, 'tok_explicit_stale');
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(
        (c.init?.headers as Record<string, string>).Authorization,
        'Bearer tok_explicit_stale',
      );
    }
  });
});
