import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub } from './github.js';
import {
  buildReleaseReadyReport,
  fetchReleaseReady,
  isBlockerLabel,
  releaseReadyToMarkdown,
  type ReleaseReadyInputs,
} from './release-ready.js';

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

function inputs(overrides: Partial<ReleaseReadyInputs> = {}): ReleaseReadyInputs {
  return {
    ciState: 'success',
    branchProtected: true,
    hasChangelog: true,
    blockers: [],
    tagExists: false,
    ...overrides,
  };
}

test('all checks pass means ready', () => {
  const report = buildReleaseReadyReport(inputs(), { repo: 'o/r', version: 'v1.0.0', branch: 'main' });
  assert.equal(report.ready, true);
  assert.equal(report.checks.length, 5);
  assert.ok(report.checks.every((c) => c.status === 'pass'));
});

test('failing CI blocks the release', () => {
  const report = buildReleaseReadyReport(inputs({ ciState: 'failure' }));
  assert.equal(report.ready, false);
  assert.equal(report.checks.find((c) => c.id === 'ci')?.status, 'fail');
});

test('pending or unknown CI warns instead of blocking', () => {
  for (const ciState of ['pending', 'unknown'] as const) {
    const report = buildReleaseReadyReport(inputs({ ciState }));
    assert.equal(report.ready, true);
    assert.equal(report.checks.find((c) => c.id === 'ci')?.status, 'warn');
  }
});

test('unprotected default branch blocks the release', () => {
  const report = buildReleaseReadyReport(inputs({ branchProtected: false }));
  assert.equal(report.ready, false);
  assert.equal(report.checks.find((c) => c.id === 'branch-protection')?.status, 'fail');
  assert.match(report.checks.find((c) => c.id === 'branch-protection')?.detail ?? '', /No branch protection/);
});

test('unreadable branch protection is unknown, not a failure', () => {
  const report = buildReleaseReadyReport(inputs({ branchProtected: null }));
  assert.equal(report.ready, true);
  assert.equal(report.checks.find((c) => c.id === 'branch-protection')?.status, 'unknown');
});

test('a missing CHANGELOG warns instead of blocking', () => {
  const report = buildReleaseReadyReport(inputs({ hasChangelog: false }));
  assert.equal(report.ready, true);
  assert.equal(report.checks.find((c) => c.id === 'changelog')?.status, 'warn');
});

test('open blockers fail and are named in the detail', () => {
  const report = buildReleaseReadyReport(inputs({
    blockers: [
      { number: 3, kind: 'issue', title: 'Crash on startup' },
      { number: 9, kind: 'pr', title: 'Revert the migration' },
    ],
  }));
  assert.equal(report.ready, false);
  const check = report.checks.find((c) => c.id === 'blockers');
  assert.equal(check?.status, 'fail');
  assert.match(check?.detail ?? '', /#3 \(issue\), #9 \(pr\)/);
});

test('an existing version tag fails the tag check', () => {
  const report = buildReleaseReadyReport(inputs({ tagExists: true }), { version: 'v1.0.0' });
  assert.equal(report.ready, false);
  const check = report.checks.find((c) => c.id === 'tag');
  assert.equal(check?.status, 'fail');
  assert.match(check?.detail ?? '', /v1\.0\.0 already exists/);
});

test('without --version there is no tag check', () => {
  const report = buildReleaseReadyReport(inputs({ tagExists: null }));
  assert.equal(report.checks.length, 4);
  assert.equal(report.checks.some((c) => c.id === 'tag'), false);
  assert.equal(report.ready, true);
});

test('markdown shows the verdict and the checks table', () => {
  const report = buildReleaseReadyReport(
    inputs({ ciState: 'failure', hasChangelog: false }),
    { repo: 'o/r', version: 'v1.0.0', branch: 'main' },
  );
  const md = releaseReadyToMarkdown(report);
  assert.match(md, /# Release readiness: o\/r \(v1\.0\.0\)/);
  assert.match(md, /\*\*Verdict: not ready to release\*\* \(default branch: main\)/);
  assert.match(md, /\| CI on default branch \| fail \|/);
  assert.match(md, /\| CHANGELOG present \| warn \|/);
  assert.match(md, /Fix the failing checks above/);
});

test('markdown for a ready repo says so', () => {
  const md = releaseReadyToMarkdown(buildReleaseReadyReport(inputs(), { repo: 'o/r', branch: 'main' }));
  assert.match(md, /\*\*Verdict: ready to release\*\*/);
  assert.match(md, /All blocking checks pass/);
});

test('isBlockerLabel counts blockers but not negations', () => {
  assert.equal(isBlockerLabel('blocker'), true);
  assert.equal(isBlockerLabel('release-blocker'), true);
  assert.equal(isBlockerLabel('Blocker'), true);
  assert.equal(isBlockerLabel('non-blocker'), false);
  assert.equal(isBlockerLabel('unblocker'), false);
  assert.equal(isBlockerLabel('not-blocker'), false);
  assert.equal(isBlockerLabel('bug'), false);
});

// ---------------------------------------------------------------------------
// Live gathering (stubbed fetch)
// ---------------------------------------------------------------------------

/** Stub for fetchReleaseReady: ruleset-protected default branch, CI green, CHANGELOG.txt only. */
function releaseReadyStub() {
  return (url: string): Response => {
    if (url === 'https://api.github.com/repos/o/r') {
      return json({ default_branch: 'main' });
    }
    if (url.includes('/branches/main/protection')) {
      return new Response('{"message":"Not Found"}', { status: 404 });
    }
    if (url.includes('/branches/main')) {
      return json({ name: 'main', commit: { sha: 'abc123' }, protected: true });
    }
    if (url.includes('/commits/abc123/status')) {
      return json({ state: 'success', statuses: [] });
    }
    if (url.endsWith('/contents/')) {
      return json([{ name: 'CHANGELOG.txt', type: 'file' }]);
    }
    if (url.includes('/issues?state=open')) return json([]);
    if (url.includes('/pulls?state=open')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  };
}

test('fetchReleaseReady treats a ruleset-protected branch as protected', async () => {
  stubFetch(releaseReadyStub());
  const gh = new GitHub();
  const report = await fetchReleaseReady(gh, 'o', 'r');
  const protection = report.checks.find((c) => c.id === 'branch-protection');
  assert.equal(protection?.status, 'pass');
  assert.equal(report.ready, true);
});

test('fetchReleaseReady accepts CHANGELOG.txt as a changelog', async () => {
  stubFetch(releaseReadyStub());
  const gh = new GitHub();
  const report = await fetchReleaseReady(gh, 'o', 'r');
  const changelog = report.checks.find((c) => c.id === 'changelog');
  assert.equal(changelog?.status, 'pass');
});

test('fetchReleaseReady fails an unprotected branch and counts a real blocker', async () => {
  stubFetch((url) => {
    if (url.includes('/branches/main/protection')) {
      return new Response('{"message":"Not Found"}', { status: 404 });
    }
    if (url.includes('/branches/main')) {
      return json({ name: 'main', commit: { sha: 'abc123' }, protected: false });
    }
    if (url.includes('/issues?state=open')) {
      return json([
        {
          number: 5, title: 'Crash on launch', body: null, user: { login: 'a' },
          labels: [{ name: 'non-blocker' }], created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z', comments: 0,
        },
        {
          number: 6, title: 'Data loss', body: null, user: { login: 'a' },
          labels: [{ name: 'blocker' }], created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z', comments: 0,
        },
      ]);
    }
    return releaseReadyStub()(url);
  });
  const gh = new GitHub();
  const report = await fetchReleaseReady(gh, 'o', 'r');
  const protection = report.checks.find((c) => c.id === 'branch-protection');
  assert.equal(protection?.status, 'fail');
  const blockers = report.checks.find((c) => c.id === 'blockers');
  assert.equal(blockers?.status, 'fail');
  assert.match(blockers?.detail ?? '', /1 open blocker: #6/);
  assert.equal(report.ready, false);
});
