// Tests for the repo comparison (src/compare.ts): pure table rendering
// and the live gather with stubbed fetch (no network).
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import { scoreHealth, type HealthInputs } from './health.js';
import {
  compareRepos,
  compareToMarkdown,
  fetchCompareSide,
  type CompareReport,
  type CompareSide,
} from './compare.js';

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

function baseInputs(overrides: Partial<HealthInputs> = {}): HealthInputs {
  return {
    hasReadme: false,
    hasLicense: false,
    licenseSpdx: null,
    hasContributing: false,
    hasCodeOfConduct: false,
    ciWorkflows: [],
    hasIssueTemplates: false,
    hasPrTemplate: false,
    openIssues: 0,
    closedIssues: 0,
    openPRs: 0,
    closedPRs: 0,
    staleIssues: 0,
    stalePRs: 0,
    contributorCommitCounts: [],
    medianFirstResponseHours: null,
    ...overrides,
  };
}

/** A CompareSide built from pure inputs, for rendering tests. */
function side(repo: string, overrides: Partial<HealthInputs> = {}): CompareSide {
  const inputs = baseInputs(overrides);
  return {
    repo,
    health: scoreHealth(inputs),
    openIssues: inputs.openIssues,
    openPRs: inputs.openPRs,
    stale: {
      issues: Array.from({ length: inputs.staleIssues }, (_, i) => ({
        number: 100 + i, title: `stale ${i}`, daysStale: 40,
      })),
      prs: Array.from({ length: inputs.stalePRs }, (_, i) => ({
        number: 200 + i, title: `stale pr ${i}`, daysStale: 20,
      })),
      daysIssue: 30,
      daysPR: 14,
    },
    topContributors: [
      { login: 'alice', commits: 10, firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-12-01T00:00:00Z' },
      { login: 'bob', commits: 5, firstSeen: '2026-02-01T00:00:00Z', lastSeen: '2026-11-01T00:00:00Z' },
    ],
    audit: {
      note: 'Dependency audit needs a local checkout. Run `maintainer-kit audit` in each repo\'s checkout for the full npm audit.',
      licenseSpdx: inputs.licenseSpdx,
      hasReadme: inputs.hasReadme,
      ciWorkflows: inputs.ciWorkflows,
    },
  };
}

// ---------------------------------------------------------------------------
// Pure rendering
// ---------------------------------------------------------------------------

test('compareToMarkdown renders a side-by-side table and names the winner', () => {
  const a = side('octo/alpha', {
    hasReadme: true,
    hasLicense: true,
    licenseSpdx: 'MIT',
    ciWorkflows: ['ci.yml'],
    openIssues: 3,
    closedIssues: 27,
    openPRs: 1,
    closedPRs: 9,
    contributorCommitCounts: [10, 5],
    medianFirstResponseHours: 4,
  });
  const b = side('octo/beta', {
    openIssues: 20,
    closedIssues: 5,
    openPRs: 8,
    closedPRs: 2,
    staleIssues: 4,
    stalePRs: 2,
    contributorCommitCounts: [40, 1],
    medianFirstResponseHours: 200,
  });
  const report: CompareReport = {
    repos: [a, b],
    higherHealth: a.health.score > b.health.score ? a.repo : b.repo,
  };
  assert.ok(a.health.score > b.health.score, `alpha ${a.health.score} should beat beta ${b.health.score}`);
  const md = compareToMarkdown(report);
  assert.match(md, /# Repo comparison: octo\/alpha vs octo\/beta/);
  assert.match(md, new RegExp(`\\| Health score \\| ${a.health.score}/100 \\| ${b.health.score}/100 \\|`));
  assert.match(md, /\| Open issues \| 3 \| 20 \|/);
  assert.match(md, /\| Open PRs \| 1 \| 8 \|/);
  assert.match(md, /\| Stale issues \(30d\) \| 0 \| 4 \|/);
  assert.match(md, /\| Stale PRs \(14d\) \| 0 \| 2 \|/);
  assert.match(md, /\| Top contributor \| @alice \(10 commits\) \| @alice \(10 commits\) \|/);
  assert.match(md, /\| License \| MIT \| none \|/);
  assert.match(md, /\| CI workflows \| 1 \| 0 \|/);
  assert.match(md, /\| Median first response \| 4h \| 200h \|/);
  assert.match(md, /Higher health score: \*\*octo\/alpha\*\*/);
  assert.match(md, /## Audit summary/);
  assert.match(md, /Dependency audit needs a local checkout/);
  assert.doesNotMatch(md, /lower bounds/);
});

test('compareToMarkdown reports a tie and flags approximate counts', () => {
  const a = side('o/a', { countsApproximate: true, openIssues: 200 });
  const b = side('o/b', { countsApproximate: true, openIssues: 200 });
  const report: CompareReport = { repos: [a, b], higherHealth: null };
  const md = compareToMarkdown(report);
  assert.match(md, new RegExp(`Both repos score ${a.health.score}/100, a tie`));
  assert.match(md, /lower bound/);
});

test('compareToMarkdown handles missing contributors and response times', () => {
  const a = side('o/a');
  const b = side('o/b');
  a.topContributors = [];
  b.topContributors = [];
  const md = compareToMarkdown({ repos: [a, b], higherHealth: null });
  assert.match(md, /\| Top contributor \| - \| - \|/);
  assert.match(md, /\| Top contributor share \| unknown \| unknown \|/);
  assert.match(md, /\| Median first response \| unknown \| unknown \|/);
});

test('the report is JSON-serializable', () => {
  const report: CompareReport = { repos: [side('o/a'), side('o/b')], higherHealth: null };
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});

// ---------------------------------------------------------------------------
// Live gathering (stubbed fetch)
// ---------------------------------------------------------------------------

/**
 * Stub answering every endpoint fetchCompareSide needs (via
 * fetchHealthInputs, openIssues, openPulls, listCommits). Repo "beta"
 * has no license, so its health score is lower — the winner test below
 * relies on that. Pass `sameLicense` to make both repos identical.
 */
function healthStub(sameLicense = false) {
  return (url: string): Response => {
    if (url.includes('/license')) {
      if (!sameLicense && url.includes('/beta/')) return new Response('Not Found', { status: 404 });
      return json({ license: { spdx_id: 'MIT' } });
    }
    if (url.includes('/readme')) return json({ name: 'README.md' });
    if (url.endsWith('/contents/')) {
      return json([
        { name: 'README.md', type: 'file' },
        { name: 'CONTRIBUTING.md', type: 'file' },
      ]);
    }
    if (url.includes('/contents/.github/workflows')) {
      return json([{ name: 'ci.yml', type: 'file' }]);
    }
    if (url.includes('/contents/.github')) {
      return json([{ name: 'PULL_REQUEST_TEMPLATE.md', type: 'file' }]);
    }
    if (url.includes('/search/issues')) {
      const q = new URL(url).searchParams.get('q') ?? '';
      if (q.includes('type:issue state:open')) return json({ total_count: 5 });
      if (q.includes('type:issue state:closed')) return json({ total_count: 45 });
      if (q.includes('type:pr state:open')) return json({ total_count: 2 });
      if (q.includes('type:pr state:closed')) return json({ total_count: 18 });
      return json({ total_count: 0 });
    }
    if (url.includes('/issues?state=open')) {
      const page = new URL(url).searchParams.get('page');
      if (page !== '1') return json([]);
      return json([
        {
          number: 10, title: 'recent', body: null, user: { login: 'a' },
          labels: [], created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-07T00:00:00Z',
        },
        {
          number: 9, title: 'older', body: null, user: { login: 'a' },
          labels: [], created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z',
        },
      ]);
    }
    if (url.includes('/pulls?state=open')) return json([]);
    if (url.includes('/issues/10/comments')) return json([{ created_at: '2026-12-01T02:00:00Z' }]);
    if (url.includes('/issues/9/comments')) return json([{ created_at: '2026-11-20T06:00:00Z' }]);
    if (url.includes('/commits')) {
      const page = new URL(url).searchParams.get('page');
      if (page !== '1') return json([]);
      return json([
        { author: { login: 'alice' }, commit: { author: { name: 'Alice', date: '2026-12-01T00:00:00Z' } } },
        { author: { login: 'alice' }, commit: { author: { name: 'Alice', date: '2026-12-02T00:00:00Z' } } },
        { author: { login: 'bob' }, commit: { author: { name: 'Bob', date: '2026-12-03T00:00:00Z' } } },
        { author: null, commit: { author: { name: 'Ghost', date: '2026-12-04T00:00:00Z' } } },
      ]);
    }
    throw new Error(`unexpected URL: ${url}`);
  };
}

test('fetchCompareSide reuses health, stale, and contributors logic', async () => {
  stubFetch(healthStub(true));
  const gh = new GitHub();
  const s = await fetchCompareSide(gh, 'octo', 'alpha');
  assert.equal(s.repo, 'octo/alpha');
  // Docs 22 (README + MIT + CONTRIBUTING) + automation 14 (1 CI + PR
  // template) + responsiveness 25 (4h median, nothing stale) + community
  // 21 (90% closed, top share 50%) = 82.
  assert.equal(s.health.score, 82);
  assert.equal(s.openIssues, 5);
  assert.equal(s.openPRs, 2);
  assert.equal(s.stale.issues.length, 0);
  assert.equal(s.stale.prs.length, 0);
  assert.deepEqual(s.topContributors.map((c) => [c.login, c.commits]), [['alice', 2], ['bob', 1], ['Ghost', 1]]);
  assert.equal(s.audit.licenseSpdx, 'MIT');
  assert.equal(s.audit.hasReadme, true);
  assert.deepEqual(s.audit.ciWorkflows, ['ci.yml']);
  assert.match(s.audit.note, /local checkout/);
});

test('compareRepos fetches both sides concurrently and names the higher health score', async () => {
  stubFetch(healthStub());
  const gh = new GitHub();
  const report = await compareRepos(gh, { owner: 'octo', repo: 'alpha' }, { owner: 'octo', repo: 'beta' });
  assert.equal(report.repos[0].health.score, 82);
  assert.equal(report.repos[1].health.score, 74, 'beta loses the 8 license points');
  assert.equal(report.higherHealth, 'octo/alpha');
  assert.match(compareToMarkdown(report), /Higher health score: \*\*octo\/alpha\*\* \(82 vs 74\)/);
});

test('compareRepos reports a tie when both sides score the same', async () => {
  stubFetch(healthStub(true));
  const gh = new GitHub();
  const report = await compareRepos(gh, { owner: 'octo', repo: 'alpha' }, { owner: 'octo', repo: 'beta' });
  assert.equal(report.repos[0].health.score, report.repos[1].health.score);
  assert.equal(report.higherHealth, null);
  assert.match(compareToMarkdown(report), /a tie/);
});

test('fetchCompareSide propagates API errors instead of returning a partial side', async () => {
  stubFetch(() => new Response('{"message":"Not Found"}', { status: 404 }));
  const gh = new GitHub();
  await assert.rejects(() => fetchCompareSide(gh, 'o', 'r'), /GitHub API 404/);
});

test('fetchCompareSide uses the 1000-item list for open counts when search is unavailable', async () => {
  // Health's own fetch is capped at 2 pages (200 items), so its
  // approximate fallback would say 200 open issues; compare's own
  // list walk (10 pages) sees 205. The table must report 205, so the
  // stale count (205, from the same list) never exceeds the open count.
  const oldIssue = (n: number) => ({
    number: n, title: `old ${n}`, body: null, user: { login: 'a' },
    labels: [], created_at: '2020-01-01T00:00:00Z', updated_at: '2020-01-01T00:00:00Z',
    comments: 0,
  });
  stubFetch((url) => {
    if (url.includes('/search/issues')) {
      return new Response('{"message":"Validation Failed"}', { status: 422 });
    }
    if (url.includes('/issues?state=open')) {
      const page = Number(new URL(url).searchParams.get('page'));
      if (page === 1 || page === 2) return json(Array.from({ length: 100 }, (_, i) => oldIssue((page - 1) * 100 + i)));
      if (page === 3) return json(Array.from({ length: 5 }, (_, i) => oldIssue(200 + i)));
      return json([]);
    }
    if (url.includes('/pulls?state=open')) return json([]);
    if (url.includes('/commits')) return json([]);
    if (url.includes('/comments')) return json([]);
    if (url.includes('/readme') || url.includes('/license')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/contents/')) return new Response('Not Found', { status: 404 });
    throw new Error(`unexpected URL: ${url}`);
  });
  const gh = new GitHub();
  const s = await fetchCompareSide(gh, 'o', 'r');
  assert.equal(s.health.inputs.countsApproximate, true);
  assert.equal(s.health.inputs.openIssues, 200, 'health fallback from its 2-page fetch');
  assert.equal(s.openIssues, 205);
  assert.equal(s.stale.issues.length, 205);
  assert.ok(s.stale.issues.length <= s.openIssues, 'stale never exceeds open in the table');
});

test('fetchCompareSide keeps an exact open total when only the closed search fails', async () => {
  // The open-issues search succeeds with 5,000, but the closed-issues
  // search 422s. The table must show 5,000 open issues, not the 2-item
  // list length: a failed closed bucket must not discard an exact open
  // total.
  const base = healthStub(true);
  stubFetch((url) => {
    if (url.includes('/search/issues')) {
      const q = new URL(url).searchParams.get('q') ?? '';
      if (q.includes('type:issue state:open')) return json({ total_count: 5000 });
      if (q.includes('type:issue state:closed')) {
        return new Response('{"message":"Validation Failed"}', { status: 422 });
      }
      if (q.includes('type:pr state:open')) return json({ total_count: 2 });
      if (q.includes('type:pr state:closed')) return json({ total_count: 18 });
      return json({ total_count: 0 });
    }
    return base(url);
  });
  const gh = new GitHub();
  const s = await fetchCompareSide(gh, 'octo', 'alpha');
  assert.equal(s.health.inputs.countsApproximate, true, 'one bucket failed, so the report is approximate');
  assert.equal(s.health.inputs.openIssuesApproximate, undefined, 'the open-issues bucket succeeded');
  assert.equal(s.health.inputs.openIssues, 5000);
  assert.equal(s.openIssues, 5000);
  assert.equal(s.openPRs, 2);
});

test('fetchCompareSide honors exempt labels for stale counts', async () => {
  const base = healthStub(true);
  stubFetch((url) => {
    if (url.includes('/issues?state=open')) {
      const page = new URL(url).searchParams.get('page');
      if (page !== '1') return json([]);
      return json([
        {
          number: 9, title: 'older', body: null, user: { login: 'a' },
          labels: [{ name: 'pinned' }], created_at: '2020-11-20T00:00:00Z', updated_at: '2020-11-20T00:00:00Z', comments: 0,
        },
      ]);
    }
    return base(url);
  });
  const gh = new GitHub();
  const plain = await fetchCompareSide(gh, 'octo', 'alpha');
  assert.equal(plain.stale.issues.length, 1, 'pinned issue is stale without an exemption');
  const exempt = await fetchCompareSide(gh, 'octo', 'alpha', { exemptLabels: ['pinned'] });
  assert.equal(exempt.stale.issues.length, 0, 'the stale command exempts pinned issues, so compare must too');
});
