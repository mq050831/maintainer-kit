// Tests for release (src/release.ts): the release plan is pure, the
// preview prints the exact tag/title/body, and creating a release
// refuses without a token. The POST itself is covered by stubbing
// global fetch (same pattern as github.test.ts); no test touches the
// network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import { groupPulls, type ReleaseNotes } from './release-notes.js';
import {
  buildReleasePlan,
  createRelease,
  releasePreviewToMarkdown,
  type ReleasePlan,
} from './release.js';

const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
});

function sampleNotes(): ReleaseNotes {
  const pulls = [
    {
      number: 12,
      title: 'Add dark mode',
      body: null,
      user: { login: 'alice' },
      labels: [{ name: 'enhancement' }],
      additions: 10,
      deletions: 2,
      changed_files: 1,
      merged_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      state: 'closed',
    },
    {
      number: 13,
      title: 'Fix crash on startup',
      body: null,
      user: { login: 'bob' },
      labels: [{ name: 'bug' }],
      additions: 3,
      deletions: 1,
      changed_files: 1,
      merged_at: '2026-12-02T00:00:00Z',
      updated_at: '2026-12-02T00:00:00Z',
      state: 'closed',
    },
  ];
  return groupPulls('v0.2.0', pulls, new Set(['alice']), {
    since: 'v0.1.0',
    repoSlug: 'octocat/hello-world',
  });
}

test('buildReleasePlan uses the version as tag and title, notes as body', () => {
  const plan = buildReleasePlan('v0.2.0', sampleNotes());
  assert.equal(plan.tag, 'v0.2.0');
  assert.equal(plan.name, 'v0.2.0');
  assert.match(plan.body, /## v0\.2\.0/);
  assert.match(plan.body, /Add dark mode \(#12\) by @alice/);
  assert.match(plan.body, /Fix crash on startup \(#13\) by @bob/);
  assert.match(plan.body, /bob.*first contribution/);
  assert.match(plan.body, /compare\/v0\.1\.0\.\.\.v0\.2\.0/);
});

test('the dry-run preview prints the exact tag, title, and body', () => {
  const plan = buildReleasePlan('v0.2.0', sampleNotes());
  const md = releasePreviewToMarkdown(plan, 'octocat/hello-world');
  assert.match(md, /^# Release preview: octocat\/hello-world$/m);
  assert.match(md, /^\*\*Tag:\*\* v0\.2\.0$/m);
  assert.match(md, /^\*\*Title:\*\* v0\.2\.0$/m);
  assert.match(md, /## Body/);
  assert.match(md, /Add dark mode \(#12\) by @alice/);
  assert.match(md, /Dry run\. Nothing created\. Add --apply to create the release\./);
});

test('the preview with a created URL confirms instead of saying dry run', () => {
  const plan: ReleasePlan = { tag: 'v0.2.0', name: 'v0.2.0', body: '## v0.2.0\n' };
  const md = releasePreviewToMarkdown(plan, 'octocat/hello-world', 'https://github.com/octocat/hello-world/releases/tag/v0.2.0');
  assert.match(md, /Created release: https:\/\/github\.com\/octocat\/hello-world\/releases\/tag\/v0\.2\.0/);
  assert.ok(!md.includes('Dry run'), 'created preview must not claim a dry run');
});

test('createRelease refuses without a token, before any network call', async () => {
  const plan: ReleasePlan = { tag: 'v0.2.0', name: 'v0.2.0', body: '## v0.2.0\n' };
  let fetched = false;
  globalThis.fetch = (async () => {
    fetched = true;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  await assert.rejects(
    () => createRelease(new GitHub(), 'octocat', 'hello-world', plan),
    (err: unknown) => {
      assert.match((err as Error).message, /--apply needs a GitHub token/);
      return true;
    },
  );
  assert.equal(fetched, false, 'no request should be made without a token');
});

test('createRelease POSTs tag_name, name, body, draft false, prerelease false', async () => {
  const plan: ReleasePlan = { tag: 'v0.2.0', name: 'v0.2.0', body: '## v0.2.0\n\n- Add dark mode (#12) by @alice\n' };
  const seen: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init });
    return new Response(JSON.stringify({
      id: 42,
      tag_name: 'v0.2.0',
      name: 'v0.2.0',
      html_url: 'https://github.com/octocat/hello-world/releases/tag/v0.2.0',
      draft: false,
      prerelease: false,
    }), { status: 201 });
  }) as typeof fetch;
  const created = await createRelease(new GitHub('tok_test_12345'), 'octocat', 'hello-world', plan);
  assert.equal(created.id, 42);
  assert.equal(created.tag_name, 'v0.2.0');
  assert.equal(created.html_url, 'https://github.com/octocat/hello-world/releases/tag/v0.2.0');
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.url, 'https://api.github.com/repos/octocat/hello-world/releases');
  assert.equal(seen[0]?.init?.method, 'POST');
  const body = JSON.parse(String(seen[0]?.init?.body)) as Record<string, unknown>;
  assert.equal(body.tag_name, 'v0.2.0');
  assert.equal(body.name, 'v0.2.0');
  assert.equal(body.body, plan.body);
  assert.equal(body.draft, false);
  assert.equal(body.prerelease, false);
  const auth = (seen[0]?.init?.headers as Record<string, string>).Authorization;
  assert.equal(auth, 'Bearer tok_test_12345');
});

test('createRelease surfaces an API error without leaking the token', async () => {
  const plan: ReleasePlan = { tag: 'v0.2.0', name: 'v0.2.0', body: '## v0.2.0\n' };
  globalThis.fetch = (async () => new Response('Validation Failed', { status: 422 })) as typeof fetch;
  await assert.rejects(
    () => createRelease(new GitHub('tok_test_12345'), 'octocat', 'hello-world', plan),
    (err: unknown) => {
      assert.match((err as Error).message, /GitHub API 422 for \/repos\/octocat\/hello-world\/releases/);
      assert.ok(!(err as Error).message.includes('tok_test_12345'), 'token must not leak into the error');
      return true;
    },
  );
});

test('createRelease with an explicit token sends it on the POST (no instance token)', async () => {
  const plan: ReleasePlan = { tag: 'v0.2.0', name: 'v0.2.0', body: '## v0.2.0\n' };
  const seen: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init });
    return new Response(JSON.stringify({
      id: 42,
      tag_name: 'v0.2.0',
      name: 'v0.2.0',
      html_url: 'https://github.com/octocat/hello-world/releases/tag/v0.2.0',
      draft: false,
      prerelease: false,
    }), { status: 201 });
  }) as typeof fetch;
  // The GitHub instance has no token: the explicit token must be the
  // one on the request. The old code checked it but posted without it.
  const created = await createRelease(new GitHub(), 'octocat', 'hello-world', plan, 'tok_explicit_release');
  assert.equal(created.id, 42);
  assert.equal(seen.length, 1);
  const auth = (seen[0]?.init?.headers as Record<string, string>).Authorization;
  assert.equal(auth, 'Bearer tok_explicit_release');
});
