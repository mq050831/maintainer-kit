// Tests for the GitHub API wrapper (src/github.ts): error formatting,
// pagination caps, repo-slug parsing, token precedence, and — critically —
// that a token is never echoed into an error message. All network traffic
// is stubbed by replacing global fetch; no test here touches the network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_CONCURRENCY, GitHub, isRateLimitError, mapWithConcurrency, parseRepoSlug, resolveToken } from './github.js';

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
      return json({ committer: { date: '2026-11-01T00:00:00Z' } });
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
      return json({ committer: { date: '2026-11-01T00:00:00Z' } });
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

// ---------------------------------------------------------------------------
// Request timeout (local HTTP server on 127.0.0.1; no external network)
// ---------------------------------------------------------------------------

/** A server that answers every request with `data` after `delayMs`. */
function startDelayedServer(delayMs: number, data: unknown = { ok: true }): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = createServer((_req: IncomingMessage, res: ServerResponse) => {
    // A timed-out client may have gone away before the delay elapses.
    res.on('error', () => { /* ignore: client disconnect after abort */ });
    setTimeout(() => {
      if (res.writableEnded) return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    }, delayMs);
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolvePromise({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}

test('timeoutMs resolves: option beats env, env beats default, bad values fall through', () => {
  const saved = process.env.MAINTAINER_KIT_TIMEOUT_MS;
  try {
    delete process.env.MAINTAINER_KIT_TIMEOUT_MS;
    assert.equal(new GitHub().timeoutMs, 30_000, 'default is 30s');

    process.env.MAINTAINER_KIT_TIMEOUT_MS = '5000';
    assert.equal(new GitHub().timeoutMs, 5000, 'env var is honoured');
    assert.equal(
      new GitHub(undefined, { timeoutMs: 1234 }).timeoutMs,
      1234,
      'constructor option wins over env',
    );
    assert.equal(
      new GitHub(undefined, { timeoutMs: 0 }).timeoutMs,
      5000,
      'non-positive option falls through to env',
    );
    assert.equal(
      new GitHub(undefined, { timeoutMs: Number.NaN }).timeoutMs,
      5000,
      'non-finite option falls through to env',
    );

    for (const bad of ['abc', '0', '-5', '', 'NaN', 'Infinity']) {
      process.env.MAINTAINER_KIT_TIMEOUT_MS = bad;
      assert.equal(new GitHub().timeoutMs, 30_000, `env ${JSON.stringify(bad)} falls back to default`);
    }
  } finally {
    if (saved === undefined) delete process.env.MAINTAINER_KIT_TIMEOUT_MS;
    else process.env.MAINTAINER_KIT_TIMEOUT_MS = saved;
  }
});

test('GET times out with a clear error naming the path and the env var', async () => {
  const { baseUrl, close } = await startDelayedServer(300);
  try {
    const gh = new GitHub(undefined, { baseUrl, timeoutMs: 50 });
    await assert.rejects(
      () => gh.get('/slow'),
      (err: unknown) => {
        assert.match(
          (err as Error).message,
          /GitHub API request timed out after 50ms for \/slow \(set MAINTAINER_KIT_TIMEOUT_MS to change it\)/,
        );
        return true;
      },
    );
  } finally {
    await close();
  }
});

test('PATCH and POST time out the same way', async () => {
  const { baseUrl, close } = await startDelayedServer(300);
  try {
    const gh = new GitHub(undefined, { baseUrl, timeoutMs: 50 });
    await assert.rejects(
      () => gh.patch('/slow-patch', { labels: ['bug'] }),
      /GitHub API request timed out after 50ms for \/slow-patch \(set MAINTAINER_KIT_TIMEOUT_MS to change it\)/,
    );
    await assert.rejects(
      () => gh.post('/slow-post', { body: 'hi' }),
      /GitHub API request timed out after 50ms for \/slow-post \(set MAINTAINER_KIT_TIMEOUT_MS to change it\)/,
    );
  } finally {
    await close();
  }
});

test('a fast response succeeds within the timeout (GET, PATCH, POST)', async () => {
  const { baseUrl, close } = await startDelayedServer(10, { ok: true });
  try {
    const gh = new GitHub(undefined, { baseUrl, timeoutMs: 5000 });
    assert.deepEqual(await gh.get('/fast'), { ok: true });
    assert.deepEqual(await gh.patch('/fast', { a: 1 }), { ok: true });
    assert.deepEqual(await gh.post('/fast', { b: 2 }), { ok: true });
  } finally {
    await close();
  }
});

test('MAINTAINER_KIT_TIMEOUT_MS controls the timeout when no option is given', async () => {
  const saved = process.env.MAINTAINER_KIT_TIMEOUT_MS;
  const { baseUrl, close } = await startDelayedServer(300);
  try {
    process.env.MAINTAINER_KIT_TIMEOUT_MS = '50';
    const gh = new GitHub(undefined, { baseUrl });
    assert.equal(gh.timeoutMs, 50);
    await assert.rejects(() => gh.get('/slow'), /timed out after 50ms for \/slow/);
  } finally {
    await close();
    if (saved === undefined) delete process.env.MAINTAINER_KIT_TIMEOUT_MS;
    else process.env.MAINTAINER_KIT_TIMEOUT_MS = saved;
  }
});

test('a timeout error with a token set never includes the token', async () => {
  const { baseUrl, close } = await startDelayedServer(300);
  try {
    const gh = new GitHub(FAKE_TOKEN, { baseUrl, timeoutMs: 50 });
    await assert.rejects(
      () => gh.get('/slow'),
      (err: unknown) => {
        const msg = (err as Error).message;
        assert.ok(!msg.includes(FAKE_TOKEN), `timeout error leaked the token: ${msg}`);
        assert.match(msg, /timed out after 50ms/);
        return true;
      },
    );
  } finally {
    await close();
  }
});

// ---------------------------------------------------------------------------
// mapWithConcurrency
// ---------------------------------------------------------------------------

test('mapWithConcurrency preserves input order with out-of-order completion', async () => {
  const delays = [30, 10, 20, 0, 25];
  const seenIndexes: number[] = [];
  const out = await mapWithConcurrency([0, 1, 2, 3, 4], 5, async (item, index) => {
    seenIndexes.push(index);
    await new Promise((r) => setTimeout(r, delays[item]));
    return item * 10;
  });
  assert.deepEqual(out, [0, 10, 20, 30, 40]);
  assert.deepEqual([...seenIndexes].sort((a, b) => a - b), [0, 1, 2, 3, 4]);
});

test('mapWithConcurrency never exceeds the limit', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const out = await mapWithConcurrency(Array.from({ length: 10 }, (_, i) => i), 2, async (i) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 10));
    inFlight -= 1;
    return i;
  });
  assert.deepEqual(out, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(maxInFlight, 2, 'both slots used but never exceeded');
});

test('mapWithConcurrency defaults to 5 concurrent tasks', async () => {
  assert.equal(DEFAULT_CONCURRENCY, 5);
  let inFlight = 0;
  let maxInFlight = 0;
  await mapWithConcurrency(Array.from({ length: 12 }, (_, i) => i), undefined, async (i) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 10));
    inFlight -= 1;
    return i;
  });
  assert.ok(maxInFlight <= 5, `max in flight was ${maxInFlight}, expected <= 5`);
  assert.equal(maxInFlight, 5, 'all 5 default slots used');
});

test('mapWithConcurrency treats a non-positive limit as 1', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const out = await mapWithConcurrency([1, 2, 3], 0, async (i) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    return i * 2;
  });
  assert.deepEqual(out, [2, 4, 6]);
  assert.equal(maxInFlight, 1, 'limit 0 runs serially');
});

test('mapWithConcurrency propagates the first error and starts no new work after it', async () => {
  const started: number[] = [];
  await assert.rejects(
    () => mapWithConcurrency([1, 2, 3, 4], 2, async (i) => {
      started.push(i);
      if (i === 2) throw new Error('boom-2');
      await new Promise((r) => setTimeout(r, 5));
      return i;
    }),
    /boom-2/,
  );
  // Item 2 fails immediately, so neither 3 nor 4 may start: item 1 was
  // already in flight and is left to finish.
  assert.deepEqual(started, [1, 2]);
});

test('mapWithConcurrency returns [] for empty input without calling fn', async () => {
  let calls = 0;
  assert.deepEqual(
    await mapWithConcurrency([], 3, async () => { calls += 1; return 1; }),
    [],
  );
  assert.equal(calls, 0);
});

// ---------------------------------------------------------------------------
// POST (used by `release --apply`)
// ---------------------------------------------------------------------------

test('post sends a JSON body with the token and parses the response', async () => {
  stubFetch((url, init) => {
    assert.equal(init?.method, 'POST');
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer tok_test_12345');
    assert.equal(headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(String(init?.body)), { tag_name: 'v0.2.0', draft: false });
    return json({ id: 7, tag_name: 'v0.2.0' }, 201);
  });
  const gh = new GitHub(FAKE_TOKEN);
  const res = await gh.post<{ id: number; tag_name: string }>('/repos/o/r/releases', {
    tag_name: 'v0.2.0',
    draft: false,
  });
  assert.deepEqual(res, { id: 7, tag_name: 'v0.2.0' });
  assert.equal(calls[0]?.url, 'https://api.github.com/repos/o/r/releases');
});

test('post surfaces API errors like get does', async () => {
  stubFetch(() => new Response('Validation Failed', { status: 422 }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => gh.post('/repos/o/r/releases', { tag_name: 'v0.2.0' }),
    /GitHub API 422 for \/repos\/o\/r\/releases/,
  );
});

// ---------------------------------------------------------------------------
// tagCommitDate — annotated tags must be dereferenced
// ---------------------------------------------------------------------------

test('tagCommitDate resolves a lightweight tag straight to its commit', async () => {
  stubFetch((url) => {
    if (url.includes('/git/ref/tags/v1.0.0')) {
      return json({ object: { sha: 'abc123', type: 'commit' } });
    }
    if (url.includes('/git/commits/abc123')) {
      return json({ committer: { date: '2026-01-15T10:00:00Z' } });
    }
    throw new Error(`unexpected URL ${url}`);
  });
  const gh = new GitHub();
  assert.equal(await gh.tagCommitDate('o', 'r', 'v1.0.0'), '2026-01-15T10:00:00Z');
});

test('tagCommitDate dereferences an annotated tag via /git/tags', async () => {
  stubFetch((url) => {
    if (url.includes('/git/ref/tags/v2.0.0')) {
      return json({ object: { sha: 'tagsha', type: 'tag' } });
    }
    if (url.includes('/git/tags/tagsha')) {
      return json({ object: { sha: 'commitsha', type: 'commit' } });
    }
    if (url.includes('/git/commits/commitsha')) {
      return json({ committer: { date: '2026-02-20T12:00:00Z' } });
    }
    throw new Error(`unexpected URL ${url}`);
  });
  const gh = new GitHub();
  assert.equal(await gh.tagCommitDate('o', 'r', 'v2.0.0'), '2026-02-20T12:00:00Z');
});

test('tagCommitDate returns null for an unknown tag', async () => {
  stubFetch(() => new Response('Not Found', { status: 404 }));
  const gh = new GitHub();
  assert.equal(await gh.tagCommitDate('o', 'r', 'nope'), null);
});

// ---------------------------------------------------------------------------
// listReviews / checkRuns (review queue), listMilestones, labels, getRepo
// ---------------------------------------------------------------------------

test('listReviews fetches reviews for the PR, oldest first', async () => {
  stubFetch((url) => {
    assert.match(url, /\/repos\/o\/r\/pulls\/7\/reviews\?per_page=100&page=1$/);
    return json([
      { state: 'COMMENTED', user: { login: 'alice' } },
      { state: 'APPROVED', user: { login: 'bob' } },
    ]);
  });
  const gh = new GitHub();
  assert.deepEqual(await gh.listReviews('o', 'r', 7), [
    { state: 'COMMENTED', user: { login: 'alice' } },
    { state: 'APPROVED', user: { login: 'bob' } },
  ]);
});

test('checkRuns maps combined status state and counts statuses', async () => {
  const cases: [string, string][] = [
    ['success', 'success'],
    ['pending', 'pending'],
    ['failure', 'failure'],
    ['error', 'failure'],
    ['weird', 'unknown'],
  ];
  for (const [apiState, expected] of cases) {
    stubFetch((url) => {
      assert.match(url, /\/repos\/o\/r\/commits\/abc123\/status$/);
      return json({ state: apiState, statuses: [{ id: 1 }, { id: 2 }] });
    });
    const gh = new GitHub();
    assert.deepEqual(await gh.checkRuns('o', 'r', 'abc123'), { state: expected, total: 2 });
  }
});

test('checkRuns returns unknown/0 on 404 and 422 instead of throwing', async () => {
  for (const status of [404, 422]) {
    stubFetch(() => new Response('Not Found', { status }));
    const gh = new GitHub();
    assert.deepEqual(await gh.checkRuns('o', 'r', 'abc123'), { state: 'unknown', total: 0 });
  }
});

test('checkRuns rethrows non-404/422 errors', async () => {
  stubFetch(() => new Response('Server Error', { status: 500 }));
  const gh = new GitHub();
  await assert.rejects(() => gh.checkRuns('o', 'r', 'abc123'), /GitHub API 500/);
});

test('listMilestones fetches open milestones', async () => {
  stubFetch((url) => {
    assert.match(url, /\/repos\/o\/r\/milestones\?state=open&per_page=100&page=1$/);
    return json([
      { title: 'v1.0', due_on: '2026-12-15T00:00:00Z', open_issues: 2, closed_issues: 8 },
    ]);
  });
  const gh = new GitHub();
  assert.deepEqual(await gh.listMilestones('o', 'r'), [
    { title: 'v1.0', due_on: '2026-12-15T00:00:00Z', open_issues: 2, closed_issues: 8 },
  ]);
});

test('listLabels walks pages until a short page', async () => {
  stubFetch((url) => {
    const page = Number(new URL(url).searchParams.get('page') ?? '1');
    if (page === 1) return json(pageOf(100, (i) => ({ name: `l${i}`, color: 'ffffff', description: null })));
    return json([{ name: 'last', color: '000000', description: 'the last one' }]);
  });
  const gh = new GitHub();
  const labels = await gh.listLabels('o', 'r');
  assert.equal(labels.length, 101);
  assert.equal(labels[100].name, 'last');
  assert.equal(calls.length, 2);
});

test('createLabel POSTs the label and returns it', async () => {
  stubFetch((url, init) => {
    assert.equal(url, 'https://api.github.com/repos/o/r/labels');
    assert.equal(init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(init?.body)), { name: 'bug', color: 'd73a4a', description: 'Something is broken' });
    return json({ name: 'bug', color: 'd73a4a', description: 'Something is broken' }, 201);
  });
  const gh = new GitHub(FAKE_TOKEN);
  assert.deepEqual(
    await gh.createLabel('o', 'r', { name: 'bug', color: 'd73a4a', description: 'Something is broken' }),
    { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
  );
});

test('updateLabel PATCHes the URL-encoded current name', async () => {
  stubFetch((url, init) => {
    assert.equal(url, 'https://api.github.com/repos/o/r/labels/old%20name');
    assert.equal(init?.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init?.body)), { name: 'new name', color: 'aabbcc' });
    return json({ name: 'new name', color: 'aabbcc', description: null });
  });
  const gh = new GitHub(FAKE_TOKEN);
  assert.deepEqual(
    await gh.updateLabel('o', 'r', 'old name', { name: 'new name', color: 'aabbcc' }),
    { name: 'new name', color: 'aabbcc', description: null },
  );
});

test('getRepo returns repo metadata for dashboard headers', async () => {
  stubFetch((url) => {
    assert.equal(url, 'https://api.github.com/repos/o/r');
    return json({
      name: 'r',
      full_name: 'o/r',
      description: 'A repo',
      default_branch: 'main',
      open_issues_count: 7,
    });
  });
  const gh = new GitHub();
  assert.deepEqual(await gh.getRepo('o', 'r'), {
    name: 'r',
    full_name: 'o/r',
    description: 'A repo',
    default_branch: 'main',
    open_issues_count: 7,
  });
});

// ---------------------------------------------------------------------------
// Non-JSON success responses and unreachable API
// ---------------------------------------------------------------------------

test('a 200 with an HTML body rejects with a clear error naming the path (GET)', async () => {
  stubFetch(() => new Response('<html><body>error page</body></html>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(
        msg,
        /GitHub API returned a non-JSON response for \/repos\/o\/r \(status 200, content-type text\/html\)/,
      );
      assert.match(msg, /error page/);
      assert.doesNotMatch(msg, /Unexpected token/, 'no bare SyntaxError leaks through');
      return true;
    },
  );
});

test('a 200 with an empty body rejects with a clear error without a content-type', async () => {
  stubFetch(() => new Response('', { status: 200 }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    /GitHub API returned a non-JSON response for \/repos\/o\/r \(status 200/,
  );
});

test('a 200 with an HTML body rejects the same way for PATCH and POST', async () => {
  stubFetch(() => new Response('<html>proxy error</html>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  }));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.patch('/repos/o/r/issues/1', { labels: ['bug'] }),
    /GitHub API returned a non-JSON response for \/repos\/o\/r\/issues\/1 \(status 200/,
  );
  await assert.rejects(
    () => gh.post('/repos/o/r/releases', { tag_name: 'v0.2.0' }),
    /GitHub API returned a non-JSON response for \/repos\/o\/r\/releases \(status 200/,
  );
});

test('an unreachable API rejects with the path and a hint, keeping the cause', async () => {
  const { baseUrl, close } = await startDelayedServer(0);
  await close(); // nothing listens any more: connecting is refused
  const gh = new GitHub(undefined, { baseUrl, timeoutMs: 5000 });
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API request failed for \/repos\/o\/r: /);
      assert.match(msg, /Check your network connection and that the GitHub API is reachable/);
      assert.doesNotMatch(msg, /^fetch failed$/, 'no bare fetch failed leaks through');
      assert.ok((err as Error).cause instanceof Error, 'original error kept as cause');
      return true;
    },
  );
});

test('a wrapped fetch failure with a token set never includes the token', async () => {
  const { baseUrl, close } = await startDelayedServer(0);
  await close();
  const gh = new GitHub(FAKE_TOKEN, { baseUrl, timeoutMs: 5000 });
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    (err: unknown) => {
      assert.ok(!(err as Error).message.includes(FAKE_TOKEN), 'error leaked the token');
      assert.match((err as Error).message, /GitHub API request failed for \/repos\/o\/r/);
      return true;
    },
  );
});

test('a stubbed fetch throw is wrapped with the path', async () => {
  stubFetch(() => {
    throw new TypeError('fetch failed');
  });
  const gh = new GitHub();
  await assert.rejects(
    () => gh.get('/repos/o/r'),
    /GitHub API request failed for \/repos\/o\/r: fetch failed/,
  );
});

// ---------------------------------------------------------------------------
// Cache keyed by base URL as well as token
// ---------------------------------------------------------------------------

test('cache is keyed by base URL: a second host never serves the first host entry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cache-baseurl-'));
  const savedDir = process.env.MAINTAINER_KIT_CACHE_DIR;
  process.env.MAINTAINER_KIT_CACHE_DIR = dir;
  const a = await startDelayedServer(0, { from: 'server-a' });
  const b = await startDelayedServer(0, { from: 'server-b' });
  try {
    const ghA = new GitHub(undefined, { baseUrl: a.baseUrl });
    const ghB = new GitHub(undefined, { baseUrl: b.baseUrl });
    assert.deepEqual(await ghA.get('/repos/o/r'), { from: 'server-a' });
    assert.deepEqual(await ghB.get('/repos/o/r'), { from: 'server-b' });
    // Each host still reuses its own entry.
    assert.deepEqual(await ghA.get('/repos/o/r'), { from: 'server-a' });
    assert.deepEqual(await ghB.get('/repos/o/r'), { from: 'server-b' });
  } finally {
    await a.close();
    await b.close();
    if (savedDir === undefined) delete process.env.MAINTAINER_KIT_CACHE_DIR;
    else process.env.MAINTAINER_KIT_CACHE_DIR = savedDir;
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// isRateLimitError
// ---------------------------------------------------------------------------

test('isRateLimitError recognises only rate-limit errors', () => {
  assert.equal(isRateLimitError(new Error('GitHub API rate limit hit (403) for /x.')), true);
  assert.equal(isRateLimitError(new Error('GitHub API rate limit hit (429) for /x.')), true);
  assert.equal(isRateLimitError(new Error('GitHub API 403 for /x: Forbidden')), false);
  assert.equal(isRateLimitError(new Error('GitHub API request failed for /x: fetch failed.')), false);
  assert.equal(isRateLimitError(new TypeError('fetch failed')), false);
  assert.equal(isRateLimitError('GitHub API rate limit hit (403)'), false, 'a string is not an error');
  assert.equal(isRateLimitError(null), false);
  assert.equal(isRateLimitError(undefined), false);
});

// ---------------------------------------------------------------------------
// Per-call token override on post/patch, and the GraphQL call
// ---------------------------------------------------------------------------

test('post and patch send a per-call token override instead of the instance token', async () => {
  stubFetch(() => json({}));
  const gh = new GitHub(); // no instance token at all
  await gh.post('/repos/o/r/releases', { tag_name: 'v1' }, 'tok_explicit_override');
  assert.equal(
    (calls[0].init?.headers as Record<string, string>).Authorization,
    'Bearer tok_explicit_override',
  );
  await gh.patch('/repos/o/r/issues/1', { state: 'closed' }, 'tok_explicit_override');
  assert.equal(
    (calls[1].init?.headers as Record<string, string>).Authorization,
    'Bearer tok_explicit_override',
  );
});

test('without an override, post and patch use the instance token', async () => {
  stubFetch(() => json({}));
  const gh = new GitHub(FAKE_TOKEN);
  await gh.post('/repos/o/r/releases', { tag_name: 'v1' });
  assert.equal(
    (calls[0].init?.headers as Record<string, string>).Authorization,
    `Bearer ${FAKE_TOKEN}`,
  );
});

test('graphql posts the query with the instance token and returns data', async () => {
  stubFetch((url, init) => {
    assert.equal(url, 'https://api.github.com/graphql');
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    assert.match(body.query, /repository/);
    assert.equal(body.variables.owner, 'o');
    return json({ data: { repository: { name: 'hello-world' } } });
  });
  const gh = new GitHub(FAKE_TOKEN);
  const data = await gh.graphql<{ repository: { name: string } }>(
    'query($owner: String!) { repository(owner: $owner, name: "r") { name } }',
    { owner: 'o' },
  );
  assert.deepEqual(data, { repository: { name: 'hello-world' } });
  assert.equal(
    (calls[0].init?.headers as Record<string, string>).Authorization,
    `Bearer ${FAKE_TOKEN}`,
  );
});

test('graphql without a token fails fast before any request', async () => {
  stubFetch(() => json({}));
  const gh = new GitHub();
  await assert.rejects(
    () => gh.graphql('query { viewer { login } }', {}),
    /needs a token/,
  );
  assert.equal(calls.length, 0, 'no request was attempted');
});

test('graphql surfaces a 200 errors array as an error', async () => {
  stubFetch(() => json({ data: null, errors: [{ message: 'Could not resolve to a Repository' }] }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => gh.graphql('query { repository { name } }', {}),
    /GitHub GraphQL error.*Could not resolve to a Repository/,
  );
});

test('graphql rate-limit errors read like rate limits', async () => {
  stubFetch(() => json({ data: null, errors: [{ message: 'API rate limit exceeded for user' }] }));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => gh.graphql('query { viewer { login } }', {}),
    /rate limit/i,
  );
});

test('graphql rejects a response with no data and no errors', async () => {
  stubFetch(() => json({}));
  const gh = new GitHub(FAKE_TOKEN);
  await assert.rejects(
    () => gh.graphql('query { viewer { login } }', {}),
    /returned no data/,
  );
});
