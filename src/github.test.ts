// Tests for the GitHub API wrapper (src/github.ts): error formatting,
// pagination caps, repo-slug parsing, token precedence, and — critically —
// that a token is never echoed into an error message. All network traffic
// is stubbed by replacing global fetch; no test here touches the network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GitHub, parseRepoSlug, resolveToken } from './github.js';

const FAKE_TOKEN = 'tok_test_12345';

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

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers });
}

function pageOf(count: number, make: (i: number) => unknown): unknown[] {
  return Array.from({ length: count }, (_, i) => make(i));
}

/** A fetch stub that serves full 100-item pages forever (unless capped). */
function endlessPages(item: (page: number, i: number) => unknown): (url: string) => Response {
  return (url: string) => {
    const page = Number(new URL(url).searchParams.get('page') ?? '1');
    return json(pageOf(100, (i) => item(page, i)));
  };
}

// ---------------------------------------------------------------------------
// Rate-limit error formatting
// ---------------------------------------------------------------------------

test('403 with x-ratelimit-reset and remaining 0 names the reset time', async () => {
  stubFetch(() => new Response('Forbidden', {
    status: 403,
    headers: { 'x-ratelimit-reset': '1790000000', 'x-ratelimit-remaining': '0' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API rate limit hit \(403\) for \/repos\/o\/r/);
      assert.ok(msg.includes(new Date(1790000000 * 1000).toISOString()), 'reset time present');
      assert.match(msg, /No requests remaining in this window/);
      assert.match(msg, /Set a GitHub token via --token or GITHUB_TOKEN/);
      return true;
    },
  );
});

test('429 with retry-after only suggests retrying after that delay', async () => {
  stubFetch(() => new Response('Too Many Requests', {
    status: 429,
    headers: { 'retry-after': '120' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r/issues'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API rate limit hit \(429\)/);
      assert.match(msg, /Retry after 120s/);
      assert.doesNotMatch(msg, /resets at/);
      return true;
    },
  );
});

test('403 with requests remaining is not a rate limit (generic error)', async () => {
  // GitHub sends x-ratelimit-* headers on every response, so a 403
  // that still has requests remaining is something else (e.g. token
  // scope) — it must surface the real error body, not a rate-limit
  // message with a reset time.
  stubFetch(() => new Response('{"message":"Resource not accessible by integration"}', {
    status: 403,
    headers: { 'x-ratelimit-reset': '1790000000', 'x-ratelimit-remaining': '5' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API 403 for \/repos\/o\/r/);
      assert.doesNotMatch(msg, /rate limit hit/);
      assert.match(msg, /Resource not accessible by integration/);
      return true;
    },
  );
});

test('403 with remaining 0 but no reset header still reports the empty window', async () => {
  stubFetch(() => new Response('Forbidden', {
    status: 403,
    headers: { 'x-ratelimit-remaining': '0' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /rate limit hit/);
      assert.match(msg, /No requests remaining in this window/);
      assert.doesNotMatch(msg, /resets at/);
      return true;
    },
  );
});

test('an unparseable x-ratelimit-reset is ignored, not rendered', async () => {
  stubFetch(() => new Response('Forbidden', {
    status: 403,
    headers: { 'x-ratelimit-reset': 'not-a-number', 'x-ratelimit-remaining': '0' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /rate limit hit/);
      assert.doesNotMatch(msg, /resets at/);
      assert.doesNotMatch(msg, /Invalid Date/);
      return true;
    },
  );
});

test('a 429 with only a rate-limit-remaining header is still a rate-limit error', async () => {
  stubFetch(() => new Response('Too Many Requests', {
    status: 429,
    headers: { 'x-ratelimit-remaining': '0' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      assert.match((err as Error).message, /rate limit hit \(429\)/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// Generic API errors
// ---------------------------------------------------------------------------

test('403 without any rate-limit header is a generic API error', async () => {
  stubFetch(() => new Response('{"message":"Forbidden"}', { status: 403 }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      assert.match((err as Error).message, /GitHub API 403 for \/repos\/o\/r: \{"message":"Forbidden"\}/);
      return true;
    },
  );
});

test('404 error body is included and truncated to 200 chars', async () => {
  const longBody = `{"message":"${'x'.repeat(500)}"}`;
  stubFetch(() => new Response(longBody, { status: 404 }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r/pulls/1'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.ok(msg.startsWith('GitHub API 404 for /repos/o/r/pulls/1: '));
      const bodyPart = msg.slice('GitHub API 404 for /repos/o/r/pulls/1: '.length);
      assert.equal(bodyPart.length, 200);
      assert.equal(bodyPart, longBody.slice(0, 200));
      return true;
    },
  );
});

test('a successful GET returns parsed JSON', async () => {
  stubFetch(() => json({ login: 'octocat' }));
  const gh = new GitHub();
  assert.deepEqual(await gh.get('/users/octocat'), { login: 'octocat' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/users/octocat');
});

// ---------------------------------------------------------------------------
// Token handling: sent as a header, never echoed into errors
// ---------------------------------------------------------------------------

test('token is sent as a Bearer Authorization header', async () => {
  let seenAuth: string | undefined;
  stubFetch((_url, init) => {
    seenAuth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    return json({});
  });
  const gh = new GitHub(FAKE_TOKEN);
  await gh.get('/repos/o/r');
  assert.equal(seenAuth, `Bearer ${FAKE_TOKEN}`);
});

test('no Authorization header is sent without a token', async () => {
  let seenAuth: string | undefined = 'unset';
  stubFetch((_url, init) => {
    seenAuth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    return json({});
  });
  const gh = new GitHub();
  await gh.get('/repos/o/r');
  assert.equal(seenAuth, undefined);
});

test('an error path with a token set never includes the token in the message', async () => {
  stubFetch(() => new Response('Internal Server Error', { status: 500 }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.ok(!msg.includes(FAKE_TOKEN), `error leaked the token: ${msg}`);
      assert.match(msg, /GitHub API 500/);
      return true;
    },
  );
});

test('a rate-limit error with a token set never includes the token in the message', async () => {
  stubFetch(() => new Response('Forbidden', {
    status: 403,
    headers: { 'x-ratelimit-reset': '1790000000', 'x-ratelimit-remaining': '0' },
  }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.ok(!msg.includes(FAKE_TOKEN), `error leaked the token: ${msg}`);
      assert.match(msg, /rate limit hit/);
      return true;
    },
  );
});

test('a PATCH error with a token set never includes the token in the message', async () => {
  stubFetch(() => new Response('Validation Failed', { status: 422 }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => gh.patch('/repos/o/r/issues/1', { labels: ['bug'] }),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.ok(!msg.includes(FAKE_TOKEN), `error leaked the token: ${msg}`);
      assert.match(msg, /GitHub API 422/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

test('getAll stops at a short page', async () => {
  stubFetch((url) => {
    const page = Number(new URL(url).searchParams.get('page') ?? '1');
    const count = page < 3 ? 100 : 3;
    return json(pageOf(count, (i) => ({ page, i })));
  });
  const gh = new GitHub();
  const items = await gh.getAll('/repos/o/r/issues');
  assert.equal(items.length, 203);
  assert.equal(calls.length, 3);
  assert.ok(calls[2].url.includes('page=3'));
});

test('getAll returns [] after a single empty page', async () => {
  stubFetch(() => json([]));
  const gh = new GitHub();
  assert.deepEqual(await gh.getAll('/repos/o/r/issues'), []);
  assert.equal(calls.length, 1);
});

test('getAll honours maxPages even when every page is full', async () => {
  stubFetch(endlessPages((page, i) => ({ page, i })));
  const gh = new GitHub();
  const items = await gh.getAll('/repos/o/r/issues', 2);
  assert.equal(items.length, 200);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes('page=1'));
  assert.ok(calls[1].url.includes('page=2'));
});

test('getAll with maxPages 1 makes exactly one request', async () => {
  stubFetch(endlessPages((page, i) => ({ page, i })));
  const gh = new GitHub();
  const items = await gh.getAll('/repos/o/r/issues', 1);
  assert.equal(items.length, 100);
  assert.equal(calls.length, 1);
});

test('openIssues stops at 10 pages and filters out pull requests', async () => {
  stubFetch(endlessPages((page, i) => ({
    number: page * 100 + i,
    title: `issue ${page}-${i}`,
    // Every 10th item is actually a PR and must be dropped.
    ...(i % 10 === 0 ? { pull_request: {} } : {}),
  })));
  const gh = new GitHub();
  const issues = await gh.openIssues('o', 'r');
  assert.equal(calls.length, 10, 'only 10 pages requested despite an 11th existing');
  assert.ok(calls.every((c) => c.url.includes('/repos/o/r/issues?state=open')));
  assert.equal(issues.length, 900, '100 PR items filtered from 1000 fetched');
  assert.ok(issues.every((i) => !('pull_request' in i)));
});

test('openPulls stops at 10 pages', async () => {
  stubFetch(endlessPages((page, i) => ({ number: page * 100 + i })));
  const gh = new GitHub();
  const pulls = await gh.openPulls('o', 'r');
  assert.equal(calls.length, 10);
  assert.equal(pulls.length, 1000);
  assert.ok(calls[9].url.includes('page=10'));
  assert.ok(!calls.some((c) => c.url.includes('page=11')));
});

test('mergedPulls caps at 5 pages', async () => {
  stubFetch(endlessPages((page, i) => ({
    number: page * 100 + i,
    merged_at: '2026-12-01T00:00:00Z',
  })));
  const gh = new GitHub();
  const pulls = await gh.mergedPulls('o', 'r');
  assert.equal(calls.length, 5);
  assert.equal(pulls.length, 500);
});

test('mergedPulls with an unknown tag falls back to all merged PRs', async () => {
  stubFetch((url) => {
    if (url.includes('/git/ref/tags/')) return new Response('Not Found', { status: 404 });
    return json([
      { number: 1, merged_at: '2026-12-01T00:00:00Z' },
      { number: 2, merged_at: null },
    ]);
  });
  const gh = new GitHub();
  const pulls = await gh.mergedPulls('o', 'r', 'v9.9.9');
  assert.deepEqual(pulls.map((p) => p.number), [1], 'unmerged PR dropped, tag failure ignored');
});

test('mergedPulls with a known tag keeps only PRs merged after it', async () => {
  stubFetch((url) => {
    if (url.includes('/git/ref/tags/v1.0')) return json({ object: { sha: 'abc123' } });
    if (url.includes('/git/commits/abc123')) {
      return json({ commit: { committer: { date: '2026-11-01T00:00:00Z' } } });
    }
    return json([
      { number: 1, merged_at: '2026-10-15T00:00:00Z' },
      { number: 2, merged_at: '2026-11-15T00:00:00Z' },
      { number: 3, merged_at: null },
    ]);
  });
  const gh = new GitHub();
  const pulls = await gh.mergedPulls('o', 'r', 'v1.0');
  assert.deepEqual(pulls.map((p) => p.number), [2]);
});

test('recentCommitters dedupes, excludes the PR author, and returns [] on error', async () => {
  stubFetch(() => json([
    { author: { login: 'alice' }, commit: { author: null } },
    { author: { login: 'bob' }, commit: { author: null } },
    { author: { login: 'alice' }, commit: { author: null } },
    { author: { login: 'carol' }, commit: { author: null } },
    { author: null, commit: { author: null } },
  ]));
  const gh = new GitHub();
  assert.deepEqual(await gh.recentCommitters('o', 'r', 'src/x.ts', 'carol'), ['alice', 'bob']);

  stubFetch(() => new Response('boom', { status: 500 }));
  assert.deepEqual(await gh.recentCommitters('o', 'r', 'src/x.ts', 'carol'), []);
});

test('listCommits caps at 3 pages / 300 commits and passes since through', async () => {
  stubFetch(endlessPages((page, i) => ({ page, i })));
  const gh = new GitHub();
  const commits = await gh.listCommits('o', 'r', '2026-11-01T00:00:00Z');
  assert.equal(calls.length, 3);
  assert.equal(commits.length, 300);
  assert.ok(calls[0].url.includes('since=2026-11-01T00%3A00%3A00Z'));
});

test('listCommits without since omits the query param', async () => {
  stubFetch(() => json([]));
  const gh = new GitHub();
  await gh.listCommits('o', 'r');
  assert.equal(calls[0].url, 'https://api.github.com/repos/o/r/commits?per_page=100&page=1');
});

// ---------------------------------------------------------------------------
// parseRepoSlug
// ---------------------------------------------------------------------------

test('parseRepoSlug accepts owner/repo, URLs, and .git suffixes', () => {
  assert.deepEqual(parseRepoSlug('octocat/hello-world'), { owner: 'octocat', repo: 'hello-world' });
  assert.deepEqual(parseRepoSlug('https://github.com/octocat/hello-world'), { owner: 'octocat', repo: 'hello-world' });
  assert.deepEqual(parseRepoSlug('https://github.com/octocat/hello-world.git'), { owner: 'octocat', repo: 'hello-world' });
  assert.deepEqual(parseRepoSlug('octocat/hello-world.git'), { owner: 'octocat', repo: 'hello-world' });
  assert.deepEqual(parseRepoSlug('my-org/my.repo-name_2'), { owner: 'my-org', repo: 'my.repo-name_2' });
});

test('parseRepoSlug rejects malformed slugs', () => {
  for (const bad of [
    'norepo',
    'a/b/c',
    '',
    'owner/',
    '/repo',
    'owner repo',
    'owner/repo/extra',
    'https://gitlab.com/owner/repo',
    'http://github.com/owner/repo',
  ]) {
    assert.throws(() => parseRepoSlug(bad), /Not a repo slug or GitHub URL/, bad);
  }
});

// ---------------------------------------------------------------------------
// resolveToken
// ---------------------------------------------------------------------------

test('resolveToken precedence: flag, then GITHUB_TOKEN, then GH_TOKEN', () => {
  const savedGh = process.env.GITHUB_TOKEN;
  const savedGhToken = process.env.GH_TOKEN;
  try {
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    assert.equal(resolveToken(undefined), undefined);

    process.env.GITHUB_TOKEN = 'env-gh';
    assert.equal(resolveToken(undefined), 'env-gh');

    process.env.GH_TOKEN = 'env-gh-token';
    assert.equal(resolveToken(undefined), 'env-gh', 'GITHUB_TOKEN wins over GH_TOKEN');

    delete process.env.GITHUB_TOKEN;
    assert.equal(resolveToken(undefined), 'env-gh-token');

    assert.equal(resolveToken('flag-token'), 'flag-token', 'flag wins over env');
  } finally {
    if (savedGh === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = savedGh;
    if (savedGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = savedGhToken;
  }
});

test('resolveToken: an empty flag or env value falls through to the next source', () => {
  const savedGh = process.env.GITHUB_TOKEN;
  const savedGhToken = process.env.GH_TOKEN;
  try {
    process.env.GITHUB_TOKEN = 'env-gh';
    process.env.GH_TOKEN = 'env-gh-token';
    assert.equal(resolveToken(''), 'env-gh', 'empty flag falls through to GITHUB_TOKEN');
    delete process.env.GITHUB_TOKEN;
    assert.equal(resolveToken(''), 'env-gh-token', 'empty flag falls through to GH_TOKEN');
    process.env.GITHUB_TOKEN = '';
    assert.equal(resolveToken(undefined), 'env-gh-token', 'empty GITHUB_TOKEN falls through to GH_TOKEN');
    delete process.env.GH_TOKEN;
    assert.equal(resolveToken(''), undefined, 'all empty means no token');
  } finally {
    if (savedGh === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = savedGh;
    if (savedGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = savedGhToken;
  }
});

// ---------------------------------------------------------------------------
// Cache correctness
// ---------------------------------------------------------------------------

test('cache is keyed by token: a cached response is never served to a different token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cache-'));
  const savedDir = process.env.MAINTAINER_KIT_CACHE_DIR;
  process.env.MAINTAINER_KIT_CACHE_DIR = dir;
  try {
    stubFetch(() => json({ v: 1 }));
    const ghA = new GitHub('token-a');
    const ghB = new GitHub('token-b');
    const ghAnon = new GitHub();
    assert.deepEqual(await ghA.get('/repos/o/r'), { v: 1 });
    assert.deepEqual(await ghB.get('/repos/o/r'), { v: 1 });
    assert.deepEqual(await ghAnon.get('/repos/o/r'), { v: 1 });
    assert.equal(calls.length, 3, 'each token context fetched once; anon did not reuse token-a cache');
    // Same token reuses its own cache entry.
    assert.deepEqual(await ghA.get('/repos/o/r'), { v: 1 });
    assert.equal(calls.length, 3);
  } finally {
    if (savedDir === undefined) delete process.env.MAINTAINER_KIT_CACHE_DIR;
    else process.env.MAINTAINER_KIT_CACHE_DIR = savedDir;
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cache never stores errors and honours TTL expiry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cache-ttl-'));
  const savedDir = process.env.MAINTAINER_KIT_CACHE_DIR;
  const savedTtl = process.env.MAINTAINER_KIT_CACHE_TTL_MS;
  process.env.MAINTAINER_KIT_CACHE_DIR = dir;
  // Generous TTL and sleep: the TTL-expiry check is timing-sensitive, and
  // a 5ms TTL with a 10ms sleep flaked under load (the "still cached"
  // read could land after expiry). 1000ms / 1100ms leaves real margin.
  process.env.MAINTAINER_KIT_CACHE_TTL_MS = '1000';
  try {
    let attempt = 0;
    stubFetch(() => {
      attempt += 1;
      return attempt === 1 ? new Response('boom', { status: 500 }) : json({ ok: true });
    });
    const gh = new GitHub();
    await assert.rejects(() => gh.get('/repos/o/r'), /GitHub API 500/);
    // The 500 was not cached: the next call refetches and succeeds.
    assert.deepEqual(await gh.get('/repos/o/r'), { ok: true });
    assert.equal(attempt, 2);
    // Success is cached within the TTL...
    assert.deepEqual(await gh.get('/repos/o/r'), { ok: true });
    assert.equal(attempt, 2);
    // ...and refetched once the TTL expires.
    await new Promise((r) => setTimeout(r, 1100));
    assert.deepEqual(await gh.get('/repos/o/r'), { ok: true });
    assert.equal(attempt, 3);
  } finally {
    if (savedDir === undefined) delete process.env.MAINTAINER_KIT_CACHE_DIR;
    else process.env.MAINTAINER_KIT_CACHE_DIR = savedDir;
    if (savedTtl === undefined) delete process.env.MAINTAINER_KIT_CACHE_TTL_MS;
    else process.env.MAINTAINER_KIT_CACHE_TTL_MS = savedTtl;
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mergedPulls compares merged_at as instants, not strings', async () => {
  stubFetch((url) => {
    if (url.includes('/git/ref/tags/v1.0')) return json({ object: { sha: 'abc123' } });
    if (url.includes('/git/commits/abc123')) {
      return json({ commit: { committer: { date: '2026-11-01T00:00:00Z' } } });
    }
    return json([
      // Same instant as the tag, different precision: string compare
      // would rank "...00.000Z" below "...00Z" and wrongly include it.
      { number: 1, merged_at: '2026-11-01T00:00:00.000Z' },
      // One millisecond after the tag: included.
      { number: 2, merged_at: '2026-11-01T00:00:00.001Z' },
      // Clearly after: included.
      { number: 3, merged_at: '2026-11-02T00:00:00Z' },
    ]);
  });
  const gh = new GitHub();
  const pulls = await gh.mergedPulls('o', 'r', 'v1.0');
  assert.deepEqual(pulls.map((p) => p.number), [2, 3]);
});
