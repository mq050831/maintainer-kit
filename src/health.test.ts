// Tests for the repo health scorecard (src/health.ts): pure scoring
// boundaries, bus-factor flags, null median handling, Markdown output,
// and the live-gathering path with stubbed fetch (no network).
import assert from 'node:assert/strict';
import test from 'node:test';
import { GitHub } from './github.js';
import {
  fetchHealthInputs,
  healthToMarkdown,
  scoreHealth,
  type HealthInputs,
} from './health.js';

const originalFetch = globalThis.fetch;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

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

// ---------------------------------------------------------------------------
// Pure scoring
// ---------------------------------------------------------------------------

test('a perfect repo scores 100', () => {
  const report = scoreHealth(baseInputs({
    hasReadme: true,
    hasLicense: true,
    licenseSpdx: 'MIT',
    hasContributing: true,
    hasCodeOfConduct: true,
    ciWorkflows: ['ci.yml', 'release.yml'],
    hasIssueTemplates: true,
    hasPrTemplate: true,
    openIssues: 2,
    closedIssues: 18,
    openPRs: 1,
    closedPRs: 9,
    staleIssues: 0,
    stalePRs: 0,
    contributorCommitCounts: [5, 5, 5, 5],
    medianFirstResponseHours: 2,
  }));
  assert.equal(report.score, 100);
  assert.deepEqual(
    Object.values(report.areas).map((a) => a.score),
    [25, 25, 25, 25],
  );
  assert.equal(report.busFactorRisk, false);
  assert.equal(report.topContributorShare, 0.25);
});

test('an empty repo scores low', () => {
  const report = scoreHealth(baseInputs());
  assert.ok(report.score <= 20, `empty repo scored ${report.score}`);
  assert.equal(report.areas.documentation.score, 0);
  assert.equal(report.areas.automation.score, 0);
  assert.equal(report.areas.community.score, 0);
  assert.equal(report.topContributorShare, null);
  assert.equal(report.busFactorRisk, false);
});

test('bus factor risk flags when the top contributor share exceeds 50%', () => {
  const risky = scoreHealth(baseInputs({ contributorCommitCounts: [51, 49] }));
  assert.equal(risky.topContributorShare, 0.51);
  assert.equal(risky.busFactorRisk, true);

  const exactlyHalf = scoreHealth(baseInputs({ contributorCommitCounts: [50, 50] }));
  assert.equal(exactlyHalf.topContributorShare, 0.5);
  assert.equal(exactlyHalf.busFactorRisk, false, 'exactly 50% is not a risk');

  const healthy = scoreHealth(baseInputs({ contributorCommitCounts: [20, 30, 25, 25] }));
  assert.equal(healthy.topContributorShare, 0.3);
  assert.equal(healthy.busFactorRisk, false);
});

test('median first-response null is handled, not treated as instant', () => {
  const report = scoreHealth(baseInputs({ medianFirstResponseHours: null }));
  // Unknown response time earns partial credit (5 of 15), not full marks.
  assert.equal(report.areas.responsiveness.score, 15); // 5 + 10 (nothing open/stale)
  assert.match(
    report.areas.responsiveness.notes.join(' '),
    /unknown/,
  );
});

test('median first-response tiers reward fast replies', () => {
  const fast = scoreHealth(baseInputs({ medianFirstResponseHours: 3 }));
  const day = scoreHealth(baseInputs({ medianFirstResponseHours: 20 }));
  const week = scoreHealth(baseInputs({ medianFirstResponseHours: 100 }));
  const slow = scoreHealth(baseInputs({ medianFirstResponseHours: 300 }));
  assert.ok(fast.areas.responsiveness.score > day.areas.responsiveness.score);
  assert.ok(day.areas.responsiveness.score > week.areas.responsiveness.score);
  assert.ok(week.areas.responsiveness.score > slow.areas.responsiveness.score);
  assert.equal(slow.areas.responsiveness.score, 11); // 1 + 10 (nothing stale)
});

test('stale items drag the responsiveness score down', () => {
  const report = scoreHealth(baseInputs({
    openIssues: 10,
    closedIssues: 10,
    staleIssues: 8,
    medianFirstResponseHours: 2,
  }));
  // 15 (fast response) + 0 (80% stale) = 15.
  assert.equal(report.areas.responsiveness.score, 15);
});

test('closure rate drives the community score', () => {
  const high = scoreHealth(baseInputs({ openIssues: 1, closedIssues: 9 }));
  const low = scoreHealth(baseInputs({ openIssues: 9, closedIssues: 1 }));
  assert.ok(high.areas.community.score > low.areas.community.score);
});

test('the report is JSON-serializable', () => {
  const report = scoreHealth(baseInputs({ hasReadme: true }));
  const roundTripped = JSON.parse(JSON.stringify(report)) as typeof report;
  assert.deepEqual(roundTripped, report);
});

test('healthToMarkdown renders the score, areas, and bus-factor warning', () => {
  const risky = scoreHealth(baseInputs({
    hasReadme: true,
    contributorCommitCounts: [90, 10],
    medianFirstResponseHours: null,
  }));
  const md = healthToMarkdown(risky, 'octocat/hello-world');
  assert.match(md, /octocat\/hello-world/);
  assert.match(md, new RegExp(`Overall score: ${risky.score}/100`));
  assert.match(md, /Bus factor risk/);
  assert.match(md, /90% of counted commits/);
  assert.match(md, /Median first response: unknown/);

  const fine = scoreHealth(baseInputs());
  assert.doesNotMatch(healthToMarkdown(fine), /Bus factor risk/);
});

test('approximate counts score the closure rate neutrally instead of 0%', () => {
  const report = scoreHealth(baseInputs({
    openIssues: 200,
    closedIssues: 0,
    countsApproximate: true,
  }));
  // Closure part is a neutral +6 (not 0 for "0% closed"); community has
  // no commits either, so 6 total in that area.
  assert.equal(report.areas.community.score, 6);
  assert.match(report.areas.community.notes.join(' '), /Closure rate unknown/);
  const md = healthToMarkdown(report, 'o/r');
  assert.match(md, /lower bounds/);
});

test('a perfect repo with approximate counts still scores high', () => {
  const report = scoreHealth(baseInputs({
    hasReadme: true,
    hasLicense: true,
    licenseSpdx: 'MIT',
    hasContributing: true,
    hasCodeOfConduct: true,
    ciWorkflows: ['ci.yml', 'release.yml'],
    hasIssueTemplates: true,
    hasPrTemplate: true,
    openIssues: 200,
    closedIssues: 0,
    openPRs: 50,
    closedPRs: 0,
    staleIssues: 0,
    stalePRs: 0,
    contributorCommitCounts: [5, 5, 5, 5],
    medianFirstResponseHours: 2,
    countsApproximate: true,
  }));
  // 25 + 25 + 25 + (6 neutral closure + 13 bus factor) = 94.
  assert.equal(report.score, 94);
});

// ---------------------------------------------------------------------------
// Live gathering (stubbed fetch)
// ---------------------------------------------------------------------------

function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    return handler(String(input), init);
  }) as typeof fetch;
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('fetchHealthInputs gathers metadata, counts, stale, response, and commits', async () => {
  const calls: string[] = [];
  stubFetch((url) => {
    calls.push(url);
    if (url.includes('/readme')) return new Response('Not Found', { status: 404 });
    if (url.includes('/license')) return json({ license: { spdx_id: 'MIT' } });
    if (url.endsWith('/contents/')) {
      return json([
        { name: 'README.md', type: 'file' },
        { name: 'CONTRIBUTING.md', type: 'file' },
      ]);
    }
    if (url.endsWith('/contents/.github')) {
      return json([
        { name: 'PULL_REQUEST_TEMPLATE.md', type: 'file' },
        { name: 'ISSUE_TEMPLATE', type: 'dir' },
      ]);
    }
    if (url.includes('/contents/.github/workflows')) {
      return json([
        { name: 'ci.yml', type: 'file' },
        { name: 'release.yml', type: 'file' },
        { name: 'notes.txt', type: 'file' },
      ]);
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
          labels: [], created_at: '2026-11-20T00:00:00Z', updated_at: '2020-01-01T00:00:00Z',
        },
        {
          number: 8, title: 'a pr', body: null, user: { login: 'a' },
          labels: [], created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z',
          pull_request: {},
        },
      ]);
    }
    if (url.includes('/pulls?state=open')) return json([]);
    if (url.includes('/issues/10/comments')) {
      return json([{ created_at: '2026-12-01T02:00:00Z' }]); // +2h
    }
    if (url.includes('/issues/9/comments')) {
      return json([{ created_at: '2026-11-20T06:00:00Z' }]); // +6h
    }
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
  });

  const gh = new GitHub();
  const inputs = await fetchHealthInputs(gh, 'o', 'r');
  assert.equal(inputs.hasReadme, false, 'readme 404 means absent');
  assert.equal(inputs.hasLicense, true);
  assert.equal(inputs.licenseSpdx, 'MIT');
  assert.equal(inputs.hasContributing, true);
  assert.equal(inputs.hasCodeOfConduct, false);
  assert.deepEqual(inputs.ciWorkflows, ['ci.yml', 'release.yml']);
  assert.equal(inputs.hasIssueTemplates, true);
  assert.equal(inputs.hasPrTemplate, true);
  assert.equal(inputs.openIssues, 5);
  assert.equal(inputs.closedIssues, 45);
  assert.equal(inputs.openPRs, 2);
  assert.equal(inputs.closedPRs, 18);
  assert.equal(inputs.staleIssues, 1, 'only the 2020 issue is stale');
  assert.equal(inputs.stalePRs, 0);
  assert.equal(inputs.medianFirstResponseHours, 4, 'median of 2h and 6h');
  assert.deepEqual(inputs.contributorCommitCounts, [2, 1, 1]);

  // No unbounded walk: at most 2 pages of issues and 2 of PRs.
  const issuePages = calls.filter((c) => c.includes('/issues?state=open'));
  assert.ok(issuePages.length <= 2);
  assert.ok(!calls.some((c) => c.includes('page=3')));
});

test('fetchHealthInputs falls back to list counts when search returns 422', async () => {
  stubFetch((url) => {
    if (url.includes('/readme') || url.includes('/license')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/contents/')) return new Response('Not Found', { status: 404 });
    if (url.includes('/search/issues')) {
      // GitHub refuses some public repos (e.g. facebook/react) with 422.
      return new Response('{"message":"Validation Failed"}', { status: 422 });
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
    if (url.includes('/comments')) return json([]); // no comments at all
    if (url.includes('/commits')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  });

  const gh = new GitHub();
  const inputs = await fetchHealthInputs(gh, 'facebook', 'react');
  assert.equal(inputs.countsApproximate, true);
  assert.equal(inputs.openIssues, 2, 'falls back to the fetched list length');
  assert.equal(inputs.closedIssues, 0, 'closed counts unknown without search');
  assert.equal(inputs.openPRs, 0);
  assert.equal(inputs.medianFirstResponseHours, null);

  // The scorecard still works instead of throwing.
  const report = scoreHealth(inputs);
  assert.ok(report.score >= 0 && report.score <= 100);
  assert.match(healthToMarkdown(report, 'facebook/react'), /lower bounds/);
});

test('fetchHealthInputs tolerates missing files and reports null median when nothing replies', async () => {
  stubFetch((url) => {
    if (url.includes('/readme') || url.includes('/license')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/contents/')) return new Response('Not Found', { status: 404 });
    if (url.includes('/search/issues')) return json({ total_count: 0 });
    if (url.includes('/issues?state=open')) {
      return json([{
        number: 1, title: 'silent', body: null, user: { login: 'a' },
        labels: [], created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
      }]);
    }
    if (url.includes('/pulls?state=open')) return json([]);
    if (url.includes('/comments')) return json([]); // no comments at all
    if (url.includes('/commits')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  });

  const gh = new GitHub();
  const inputs = await fetchHealthInputs(gh, 'o', 'r');
  assert.equal(inputs.hasReadme, false);
  assert.equal(inputs.hasLicense, false);
  assert.equal(inputs.licenseSpdx, null);
  assert.deepEqual(inputs.ciWorkflows, []);
  assert.equal(inputs.medianFirstResponseHours, null);
  assert.deepEqual(inputs.contributorCommitCounts, []);

  const report = scoreHealth(inputs);
  assert.ok(report.score < 30, `all-absent repo scored ${report.score}`);
});

test('first-response sample orders mixed-precision ISO timestamps as instants', async () => {
  // 12 open issues; the sample takes the 10 newest. The issue created
  // at 00:00:10.500Z is newer than the one at 00:00:10Z, but as a
  // string "...10.500Z" sorts before "...10Z" ('.' < 'Z'), so a string
  // sort drops the wrong issue from the sample and the median changes.
  const hours: Record<number, number> = {};
  const issues: { number: number; created_at: string }[] = [];
  const mkIssue = (n: number, created: string, h: number) => {
    hours[n] = h;
    issues.push({
      number: n,
      title: `issue ${n}`,
      body: null,
      user: { login: 'a' },
      labels: [],
      created_at: created,
      updated_at: created,
      comments: 1,
    } as unknown as { number: number; created_at: string });
  };
  // 9 genuinely newer issues (seconds 11..19), response times 2..18h.
  for (let s = 11; s <= 19; s += 1) {
    mkIssue(s, `2026-12-01T00:00:${String(s).padStart(2, '0')}Z`, (s - 10) * 2);
  }
  // Boundary pair: 10.500Z is newer than 10Z.
  mkIssue(105, '2026-12-01T00:00:10.500Z', 100);
  mkIssue(10, '2026-12-01T00:00:10Z', 4);
  mkIssue(9, '2026-12-01T00:00:09Z', 6);
  stubFetch((url) => {
    if (url.includes('/readme') || url.includes('/license')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/contents/')) return new Response('Not Found', { status: 404 });
    if (url.includes('/search/issues')) return json({ total_count: 0 });
    if (url.includes('/issues?state=open')) {
      const page = new URL(url).searchParams.get('page');
      if (page !== '1') return json([]);
      return json(issues);
    }
    if (url.includes('/pulls?state=open')) return json([]);
    const commentMatch = /\/issues\/(\d+)\/comments/.exec(url);
    if (commentMatch) {
      const n = Number(commentMatch[1]);
      const issue = issues.find((i) => i.number === n) as { created_at: string };
      const first = new Date(new Date(issue.created_at).getTime() + hours[n] * 60 * 60 * 1000).toISOString();
      return json([{ created_at: first }]);
    }
    if (url.includes('/commits')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  });
  const gh = new GitHub();
  const inputs = await fetchHealthInputs(gh, 'o', 'r', { responseSampleSize: 10 });
  // Correct sample: 2,4,6,8,10,12,14,16,18,100 -> median (10+12)/2 = 11.
  // String-sorted sample swaps the 100h issue for the 4h one -> median 9.
  assert.equal(inputs.medianFirstResponseHours, 11);
});


test('fetchHealthInputs surfaces a search rate limit instead of silently degrading', async () => {
  stubFetch((url) => {
    if (url.includes('/readme') || url.includes('/license')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/contents/')) return new Response('Not Found', { status: 404 });
    if (url.includes('/search/issues')) {
      return new Response('Forbidden', {
        status: 403,
        headers: { 'x-ratelimit-reset': '1790000000', 'x-ratelimit-remaining': '0' },
      });
    }
    if (url.includes('/issues?state=open')) return json([]);
    if (url.includes('/pulls?state=open')) return json([]);
    if (url.includes('/comments')) return json([]);
    if (url.includes('/commits')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  });

  const gh = new GitHub();
  await assert.rejects(
    () => fetchHealthInputs(gh, 'o', 'r'),
    (err: unknown) => {
      const msg = (err as Error).message;
      assert.match(msg, /GitHub API rate limit hit \(403\)/);
      assert.ok(msg.includes(new Date(1790000000 * 1000).toISOString()), 'reset time present');
      return true;
    },
  );
});

test('fetchHealthInputs fetches first-response comments concurrently, not one at a time', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/comments')) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 30));
        return json([{ created_at: '2026-12-01T02:00:00Z' }]); // +2h
      } finally {
        inFlight -= 1;
      }
    }
    if (url.includes('/readme') || url.includes('/license')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/contents/')) return new Response('Not Found', { status: 404 });
    if (url.includes('/search/issues')) return json({ total_count: 0 });
    if (url.includes('/issues?state=open')) {
      return json([
        {
          number: 10, title: 'a', body: null, user: { login: 'a' },
          labels: [], created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
        },
        {
          number: 9, title: 'b', body: null, user: { login: 'a' },
          labels: [], created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
        },
      ]);
    }
    if (url.includes('/pulls?state=open')) return json([]);
    if (url.includes('/commits')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  }) as typeof fetch;

  const gh = new GitHub();
  const inputs = await fetchHealthInputs(gh, 'o', 'r');
  assert.equal(maxInFlight, 2, 'both comment fetches overlapped');
  assert.equal(inputs.medianFirstResponseHours, 2, 'median still computed from both samples');
});

test('a capped stale sample earns half the "0 stale" credit', () => {
  const capped = scoreHealth(baseInputs({
    openIssues: 5000,
    closedIssues: 5000,
    staleIssues: 0,
    stalePRs: 0,
    medianFirstResponseHours: 2,
    staleSampleCapped: true,
  }));
  const full = scoreHealth(baseInputs({
    openIssues: 5000,
    closedIssues: 5000,
    staleIssues: 0,
    stalePRs: 0,
    medianFirstResponseHours: 2,
  }));
  // 15 (fast response) + 5 (capped sample) = 20, vs 15 + 10 = 25 uncapped.
  assert.equal(capped.areas.responsiveness.score, 20);
  assert.equal(full.areas.responsiveness.score, 25);
  assert.match(capped.areas.responsiveness.notes.join(' '), /newest 200 open items/);
});

test('a capped stale sample notes the stale share is a lower bound', () => {
  const report = scoreHealth(baseInputs({
    openIssues: 5000,
    closedIssues: 5000,
    staleIssues: 10,
    medianFirstResponseHours: 2,
    staleSampleCapped: true,
  }));
  assert.match(report.areas.responsiveness.notes.join(' '), /lower bound/);
});

test('fetchHealthInputs flags a capped stale sample', async () => {
  stubFetch((url) => {
    if (url.includes('/readme') || url.includes('/license')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/contents/')) return new Response('Not Found', { status: 404 });
    if (url.includes('/search/issues')) {
      const q = new URL(url).searchParams.get('q') ?? '';
      if (q.includes('type:issue state:open')) return json({ total_count: 5000 });
      if (q.includes('type:issue state:closed')) return json({ total_count: 4000 });
      if (q.includes('type:pr state:open')) return json({ total_count: 300 });
      if (q.includes('type:pr state:closed')) return json({ total_count: 200 });
      return json({ total_count: 0 });
    }
    if (url.includes('/issues?state=open')) {
      // Two full 100-item pages: the fetch cap is hit, so the sample is
      // capped even though search says 5000 are open.
      return json(Array.from({ length: 100 }, (_, i) => ({
        number: i + 1, title: `issue ${i + 1}`, body: null, user: { login: 'a' },
        labels: [], created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-07T00:00:00Z',
      })));
    }
    if (url.includes('/pulls?state=open')) return json([]);
    if (url.includes('/comments')) return json([]);
    if (url.includes('/commits')) return json([]);
    throw new Error(`unexpected URL: ${url}`);
  });

  const gh = new GitHub();
  const inputs = await fetchHealthInputs(gh, 'o', 'r');
  assert.equal(inputs.staleSampleCapped, true);
  assert.equal(inputs.staleIssues, 0, 'the newest 200 are all fresh');
  assert.equal(inputs.openIssues, 5000, 'exact total still comes from search');
  const report = scoreHealth(inputs);
  assert.match(report.areas.responsiveness.notes.join(' '), /newest 200 open items/);
});
