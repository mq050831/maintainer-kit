// Tests for the CLI-facing AI command wrappers. Demo paths and the
// benchmark are offline and deterministic: no network, no token.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runAiReview,
  runAsk,
  runBenchmarkCommand,
  runSemanticTriage,
} from './ai-commands.js';

type Data = Record<string, unknown>;

function asData(value: unknown): Data {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Data;
}

test('benchmark command text names every compression scenario', () => {
  const { text, data } = runBenchmarkCommand();
  assert.equal(data.compression.length, 4);
  for (const row of data.compression) {
    assert.ok(text.includes(row.scenario), `benchmark text should name ${row.scenario}`);
  }
  assert.match(text, /# Offline ablation benchmark/);
  assert.match(text, /Context compression/);
});

test('ask demo routes the Chinese release query to release-ready', async () => {
  const { text, data } = await runAsk({
    query: '能不能发版 v0.4.0？检查阻塞项和 CODEOWNERS',
    demo: true,
  });
  const payload = asData(data);
  assert.equal(payload.route, 'release-ready');
  assert.equal(payload.demo, true);
  assert.match(text, /routed to release-ready/);
  assert.match(text, /#49/);
});

test('ai-review demo grounds its findings and reports compression', async () => {
  const { text, data } = await runAiReview({ demo: true });
  const payload = asData(data);
  assert.equal(payload.prNumber, 42);
  const grounding = asData(payload.grounding);
  assert.equal(grounding.groundingScore, 100);
  assert.deepEqual(grounding.filteredOut, []);
  assert.match(text, /Compression ratio:/);
  assert.match(text, /Grounding score: 100\/100/);
});

test('semantic triage demo clusters the duplicate pair', async () => {
  const { text, data } = await runSemanticTriage({ demo: true });
  const payload = asData(data);
  const clusters = payload.clusters as Array<Data>;
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0]?.ids, ['45', '50']);
  assert.match(text, /Duplicate clusters/);
});
