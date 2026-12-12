import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStudioData, renderStudioHtml, startStudio } from './studio.js';

const TAB_LABELS = [
  'PR Review',
  'Semantic Triage',
  'Assistant',
  'Dashboard',
  'MCP Tools',
  'Benchmark',
];

test('buildStudioData returns 12 tools and a benchmark with 4 compression rows', async () => {
  const data = await buildStudioData();
  assert.equal(data.tools.length, 12);
  assert.equal(data.benchmark.compression.length, 4);
  assert.ok(data.benchmark.compressionTotals.rawTokens > 0);
  const review = data.review as { prNumber: number; groundingScore: number };
  assert.equal(review.prNumber, 42);
  assert.ok(review.groundingScore >= 0 && review.groundingScore <= 100);
  const triage = data.triage as { items: unknown[]; clusters: unknown[] };
  assert.ok(triage.items.length > 0);
  const health = data.health as { score: number };
  assert.ok(health.score >= 0 && health.score <= 100);
});

test('renderStudioHtml contains all six tabs and no external references', async () => {
  const html = renderStudioHtml(await buildStudioData());
  for (const label of TAB_LABELS) {
    assert.ok(html.includes(label), `missing tab label ${label}`);
  }
  assert.ok(!html.includes('<svg'), 'page must not contain SVG');
  assert.ok(!html.includes('http://'), 'page must not contain http references');
  assert.ok(!html.includes('https://'), 'page must not contain https references');
  assert.ok(html.includes('<canvas'), 'health gauge is drawn on canvas');
  assert.ok(html.includes('id="studio-data"'), 'embedded JSON data block');
  assert.ok(html.includes('maintainer_health'), 'tool directory lists the tools');
});

test('GET / serves the studio page with tab labels', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  assert.ok(studio.port > 0);
  const res = await fetch(`${studio.url}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  const html = await res.text();
  for (const label of TAB_LABELS) {
    assert.ok(html.includes(label), `missing tab label ${label}`);
  }
});

test('GET /api/benchmark and /api/tools return measured data', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  const res = await fetch(`${studio.url}/api/benchmark`);
  assert.equal(res.status, 200);
  const report = (await res.json()) as {
    compression: unknown[];
    compressionTotals: { rawTokens: number; hybridTokens: number };
  };
  assert.equal(report.compression.length, 4);
  assert.ok(report.compressionTotals.rawTokens > 0);
  assert.ok(report.compressionTotals.hybridTokens < report.compressionTotals.rawTokens);

  const toolsRes = await fetch(`${studio.url}/api/tools`);
  assert.equal(toolsRes.status, 200);
  const toolsBody = (await toolsRes.json()) as { tools: Array<{ name: string }> };
  assert.equal(toolsBody.tools.length, 12);
  assert.ok(toolsBody.tools.some((tool) => tool.name === 'maintainer_ask'));
});

test('POST /api/mcp tools/list returns 12 tools', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  const res = await fetch(`${studio.url}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { result: { tools: unknown[] } };
  assert.equal(body.result.tools.length, 12);
});

test('POST /api/mcp notification returns 204 with no body', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  const res = await fetch(`${studio.url}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(res.status, 204);
  assert.equal(await res.text(), '');
});

test('POST /api/ask routes the Chinese release query to release-ready', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  const res = await fetch(`${studio.url}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '现在能不能发版？还有阻塞项吗' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { text: string; data: { route: string } };
  assert.ok(body.text.includes('release-ready'), 'answer mentions the release-ready route');
  assert.equal(body.data.route, 'release-ready');
});

test('POST /api/ask without a query returns 400', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  const res = await fetch(`${studio.url}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
});

test('POST /api/guardrail redacts a planted GitHub token', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  const token = 'ghp_9f8e7d6c5b4a3210fedcba9876543210abcd';
  const res = await fetch(`${studio.url}/api/guardrail`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: `CI token is ${token} please rotate` }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    text: string;
    count: number;
    byCategory: Record<string, number>;
  };
  assert.ok(body.count >= 1);
  assert.ok(body.byCategory['github-token'] >= 1);
  assert.ok(!body.text.includes(token), 'redacted text must not contain the token');
  assert.ok(body.text.includes('[REDACTED:github-token]'));
});

test('unknown routes return 404 JSON and oversized bodies return 413', async (t) => {
  const studio = await startStudio({ port: 0 });
  t.after(async () => { await studio.close(); });
  const missing = await fetch(`${studio.url}/api/nope`);
  assert.equal(missing.status, 404);
  const missingBody = (await missing.json()) as { error: string };
  assert.ok(missingBody.error.includes('/api/nope'));

  const oversized = await fetch(`${studio.url}/api/guardrail`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'x'.repeat(70 * 1024) }),
  });
  assert.equal(oversized.status, 413);
});
