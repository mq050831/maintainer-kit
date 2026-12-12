// Tests for the shared AI tool layer. Demo paths are offline and
// deterministic, so every assertion below runs with no network and no
// token. The single live test at the end is skipped without a token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MCP_TOOLS, runMaintainerTool } from './ai-tools.js';

type Data = Record<string, unknown>;

function asData(value: unknown): Data {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Data;
}

test('MCP_TOOLS lists exactly 12 tools in order, each with a JSON Schema', () => {
  assert.deepEqual(
    MCP_TOOLS.map((tool) => tool.name),
    [
      'maintainer_health',
      'maintainer_hybrid_pr_review',
      'maintainer_semantic_triage',
      'maintainer_release_notes',
      'maintainer_insights',
      'maintainer_review_queue',
      'maintainer_codeowners',
      'maintainer_response_time',
      'maintainer_release_ready',
      'maintainer_discussions',
      'maintainer_ask',
      'maintainer_demo_overview',
    ],
  );
  for (const tool of MCP_TOOLS) {
    assert.ok(tool.description.length > 0, `${tool.name} needs a description`);
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} schema type`);
    assert.ok(
      tool.inputSchema.properties !== null
        && typeof tool.inputSchema.properties === 'object',
      `${tool.name} schema properties`,
    );
  }
  const ask = MCP_TOOLS.find((tool) => tool.name === 'maintainer_ask');
  assert.deepEqual(ask?.inputSchema.required, ['query']);
  const overview = MCP_TOOLS.find((tool) => tool.name === 'maintainer_demo_overview');
  assert.deepEqual(overview?.inputSchema.properties, {});
});

test('hybrid PR review demo compresses, finds the unowned file, and grounds at 100', async () => {
  const { text, data } = await runMaintainerTool('maintainer_hybrid_pr_review', {
    demo: true,
  });
  const payload = asData(data);
  assert.equal(payload.prNumber, 42);
  assert.ok(
    typeof payload.compressionRatio === 'number' && payload.compressionRatio > 0,
    `compression ratio should be positive, got ${String(payload.compressionRatio)}`,
  );
  assert.ok(
    typeof payload.rawTokens === 'number'
      && typeof payload.compressedTokens === 'number'
      && payload.compressedTokens < payload.rawTokens,
  );
  assert.deepEqual(payload.unownedFiles, ['src/labels.test.ts']);
  const ownersByFile = asData(payload.ownersByFile);
  assert.deepEqual(ownersByFile['src/labels.ts'], ['@alice', '@bob']);
  assert.deepEqual(ownersByFile['src/config.ts'], ['@bob']);
  const grounding = asData(payload.grounding);
  assert.equal(grounding.groundingScore, 100);
  assert.deepEqual(grounding.filteredOut, []);
  assert.match(text, /Compression ratio:/);
  assert.match(text, /Overall risk: \*\*HIGH\*\*/);
  assert.match(text, /Unowned files: src\/labels\.test\.ts/);
  assert.match(text, /Grounding score: 100\/100/);
});

test('hybrid PR review honours an explicit budgetTokens argument', async () => {
  const { text, data } = await runMaintainerTool('maintainer_hybrid_pr_review', {
    demo: true,
    budgetTokens: 900,
  });
  const payload = asData(data);
  const packet = asData(payload.packet);
  assert.equal(packet.budgetTokens, 900);
  assert.match(text, /Token budget: 900/);
});

test('demo overview carries first-response stats for the studio dashboard', async () => {
  const { text, data } = await runMaintainerTool('maintainer_demo_overview', {});
  const payload = asData(data);
  const responseTime = asData(payload.responseTime);
  assert.equal(responseTime.medianHours, 6);
  assert.equal(responseTime.p90Hours, 36.5);
  assert.equal(responseTime.withinSlaPct, 0.8);
  assert.match(text, /## First response/);
});

test('semantic triage demo assigns priorities and clusters the duplicate pair', async () => {
  const { text, data } = await runMaintainerTool('maintainer_semantic_triage', {
    demo: true,
  });
  const payload = asData(data);
  const items = payload.items as Array<Data>;
  assert.equal(items.length, 6);
  const byNumber = new Map(items.map((item) => [item.number, item]));
  assert.equal(byNumber.get(45)?.priority, 'P0');
  assert.equal(byNumber.get(49)?.priority, 'P0');
  assert.equal(byNumber.get(48)?.priority, 'P1');
  assert.ok(items.every((item) => typeof item.priority === 'string'));
  const clusters = payload.clusters as Array<Data>;
  assert.ok(Array.isArray(clusters));
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0]?.ids, ['45', '50']);
  const pairs = clusters[0]?.pairs as Array<Data>;
  assert.ok(typeof pairs[0]?.similarity === 'number' && pairs[0].similarity > 0.5);
  const drafts = payload.drafts as Array<Data>;
  assert.ok(drafts.some((draft) => draft.number === 50
    && String(draft.text).includes('duplicate of #45')));
  assert.ok(drafts.some((draft) => draft.number === 49));
  assert.match(text, /Duplicate clusters/);
  assert.match(text, /similarity 0\.\d+/);
});

test('release-ready demo fails the gate and names blocker #49', async () => {
  const { text, data } = await runMaintainerTool('maintainer_release_ready', {
    demo: true,
  });
  const payload = asData(data);
  assert.equal(payload.ready, false);
  assert.equal(payload.version, 'v0.4.0');
  const checks = payload.checks as Array<Data>;
  const byId = new Map(checks.map((check) => [check.id, check]));
  assert.equal(byId.get('ci')?.status, 'pass');
  assert.equal(byId.get('branch-protection')?.status, 'pass');
  assert.equal(byId.get('changelog')?.status, 'pass');
  assert.equal(byId.get('blockers')?.status, 'fail');
  assert.match(String(byId.get('blockers')?.detail), /#49/);
  assert.match(text, /not ready to release/);
  assert.match(text, /blocker/);
  assert.match(text, /#49/);
});

test('ask demo routes the Chinese release query to release-ready plus codeowners', async () => {
  const { text, data } = await runMaintainerTool('maintainer_ask', {
    query: '能不能发版 v0.4.0？检查阻塞项和 CODEOWNERS',
  });
  const payload = asData(data);
  assert.equal(payload.route, 'release-ready');
  assert.deepEqual(payload.also, ['codeowners']);
  const trace = payload.trace as string[];
  assert.ok(trace.some((line) => line.includes('release-ready')));
  assert.match(text, /Routing trace:/);
  assert.match(text, /routed to release-ready/);
  assert.match(text, /blocker/);
  assert.match(text, /#49/);
  assert.match(text, /CODEOWNERS/);
  assert.match(text, /## Also: codeowners/);
});

test('demo overview combines health, review, triage, and the release gate', async () => {
  const { text, data } = await runMaintainerTool('maintainer_demo_overview', {});
  const payload = asData(data);
  assert.match(text, /## Health/);
  assert.match(text, /Overall score: \d+\/100/);
  assert.match(text, /## Hybrid PR review/);
  assert.match(text, /## Semantic triage/);
  assert.match(text, /## Release gate/);
  assert.match(text, /not ready to release/);
  const health = asData(payload.health);
  assert.ok(typeof health.score === 'number' && health.score >= 0 && health.score <= 100);
  assert.ok(payload.hybridPrReview !== undefined);
  assert.ok(payload.semanticTriage !== undefined);
  const releaseReady = asData(payload.releaseReady);
  assert.equal(releaseReady.ready, false);
});

test('response-time demo computes median 6h, p90 36.5h, and 80 percent within SLA', async () => {
  const { text, data } = await runMaintainerTool('maintainer_response_time', {});
  const payload = asData(data);
  assert.equal(payload.medianHours, 6);
  assert.equal(payload.p90Hours, 36.5);
  assert.equal(payload.withinSlaPct, 0.8);
  assert.equal(payload.answered, 10);
  assert.equal(payload.unanswered, 2);
  assert.match(text, /Median first response: 6h/);
  assert.match(text, /90th percentile: 36\.5h/);
  assert.match(text, /Still waiting for a first response/);
});

test('remaining demo tools return their computed reports', async () => {
  const health = await runMaintainerTool('maintainer_health', { demo: true });
  const healthData = asData(health.data);
  assert.ok(typeof healthData.score === 'number');
  const areas = asData(healthData.areas);
  assert.deepEqual(Object.keys(areas).sort(), [
    'automation',
    'community',
    'documentation',
    'responsiveness',
  ]);
  assert.match(health.text, /Repo health: demo\/maintainer-kit/);

  const notes = await runMaintainerTool('maintainer_release_notes', {});
  const notesData = asData(notes.data);
  assert.equal(notesData.version, 'v0.4.0');
  assert.ok((notesData.features as string[]).some((line) => line.includes('#42')));
  assert.ok((notesData.breaking as string[]).some((line) => line.includes('#39')));
  assert.match(notes.text, /## v0\.4\.0/);

  const insights = await runMaintainerTool('maintainer_insights', { demo: true });
  const insightsData = asData(insights.data);
  assert.equal(insightsData.totalCommits, 12);
  assert.equal(insightsData.busFactor, 1);
  assert.match(insights.text, /Bus factor:/);

  const queue = await runMaintainerTool('maintainer_review_queue', { demo: true });
  const queueData = asData(queue.data);
  const ranked = queueData.queue as Array<Data>;
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0]?.number, 51);
  assert.match(queue.text, /Review queue/);

  const codeowners = await runMaintainerTool('maintainer_codeowners', { demo: true });
  const codeownersData = asData(codeowners.data);
  assert.equal(codeownersData.rules, 7);
  assert.deepEqual(codeownersData.uncoveredFiles, []);
  assert.match(codeowners.text, /CODEOWNERS coverage/);

  const discussions = await runMaintainerTool('maintainer_discussions', {});
  const discussionsData = asData(discussions.data);
  assert.equal(discussionsData.scanned, 5);
  assert.equal((discussionsData.unanswered as unknown[]).length, 2);
  assert.ok(Array.isArray(discussionsData.matches));
  assert.match(discussions.text, /Discussions matched to open issues/);
});

test('unknown tool name throws an error naming the tool', async () => {
  await assert.rejects(
    runMaintainerTool('maintainer_nope', {}),
    /Unknown maintainer tool: maintainer_nope/,
  );
  await assert.rejects(
    runMaintainerTool('maintainer_ask', {}),
    /needs a non-empty query/,
  );
});

test(
  'live health tool',
  { skip: !process.env.GITHUB_TOKEN && !process.env.GH_TOKEN },
  async () => {
    const { text, data } = await runMaintainerTool('maintainer_health', {
      repo: 'mq050831/maintainer-kit',
    });
    const payload = asData(data);
    assert.ok(typeof payload.score === 'number');
    assert.ok(payload.score >= 0 && payload.score <= 100);
    assert.match(text, /Repo health: mq050831\/maintainer-kit/);
  },
);
