import { test } from 'node:test';
import assert from 'node:assert/strict';
import { benchmarkToMarkdown, runBenchmark } from './benchmark.js';

test('runBenchmark is deterministic across runs', () => {
  assert.deepEqual(runBenchmark(), runBenchmark());
});

test('compression covers four scenarios and hybrid beats raw in total', () => {
  const report = runBenchmark();
  assert.equal(report.budgetTokens, 900);
  assert.equal(report.compression.length, 4);
  assert.ok(report.compressionTotals.hybridTokens < report.compressionTotals.rawTokens);
  assert.ok(report.compressionTotals.baselineTokens <= report.compressionTotals.rawTokens);
  for (const row of report.compression) {
    assert.ok(row.rawTokens > 0, row.scenario);
    assert.ok(row.hybridTokens > 0, row.scenario);
    assert.ok(row.hybridTokens < row.rawTokens, row.scenario);
    assert.ok(row.note.length > 0, row.scenario);
  }
});

test('compression totals and mean ratios match the rows', () => {
  const report = runBenchmark();
  const sum = (pick: (row: (typeof report.compression)[number]) => number): number => report
    .compression.reduce((total, row) => total + pick(row), 0);
  assert.equal(report.compressionTotals.rawTokens, sum((row) => row.rawTokens));
  assert.equal(report.compressionTotals.baselineTokens, sum((row) => row.baselineTokens));
  assert.equal(report.compressionTotals.hybridTokens, sum((row) => row.hybridTokens));
  const mean = (pick: (row: (typeof report.compression)[number]) => number): number => sum(pick)
    / report.compression.length;
  assert.ok(Math.abs(report.compressionTotals.baselineMeanRatio - mean((row) => row.baselineRatio)) < 0.06);
  assert.ok(Math.abs(report.compressionTotals.hybridMeanRatio - mean((row) => row.hybridRatio)) < 0.06);
});

test('redaction recall is computed from the planted samples', () => {
  const report = runBenchmark();
  assert.equal(report.redaction.total, 7);
  assert.equal(Object.keys(report.redaction.byCategory).length, 7);
  const caught = Object.values(report.redaction.byCategory).filter(Boolean).length;
  assert.equal(report.redaction.caught, caught);
  assert.ok(Math.abs(report.redaction.recall - caught / report.redaction.total) < 0.001);
});

test('grounding intercepted count stays within the injected findings', () => {
  const report = runBenchmark();
  assert.equal(report.grounding.total, 8);
  assert.ok(report.grounding.intercepted >= 0);
  assert.ok(report.grounding.intercepted <= report.grounding.total);
  assert.ok(
    Math.abs(report.grounding.rate - report.grounding.intercepted / report.grounding.total) < 0.001,
  );
});

test('retrieval scores are in range and TF-IDF is at least the Jaccard baseline', () => {
  const report = runBenchmark();
  assert.equal(report.retrieval.samples, 10);
  assert.equal(report.retrieval.goldPairs, 4);
  for (const score of [report.retrieval.jaccard, report.retrieval.tfidf]) {
    for (const value of [score.precision, score.recall, score.f1]) {
      assert.ok(value >= 0 && value <= 1, `score out of range: ${value}`);
    }
  }
  assert.ok(report.retrieval.tfidf.f1 >= report.retrieval.jaccard.f1);
});

test('routing reports twelve queries and a consistent accuracy', () => {
  const report = runBenchmark();
  assert.equal(report.routing.total, 12);
  assert.equal(report.routing.results.length, 12);
  const correct = report.routing.results.filter((result) => result.ok).length;
  assert.equal(report.routing.correct, correct);
  assert.ok(Math.abs(report.routing.accuracy - correct / report.routing.total) < 0.001);
  for (const result of report.routing.results) {
    assert.equal(result.ok, result.actual === result.expected);
  }
});

test('release gates report six scenarios with consistent pass count', () => {
  const report = runBenchmark();
  assert.equal(report.gates.total, 6);
  assert.equal(report.gates.results.length, 6);
  const passed = report.gates.results.filter((result) => result.ok).length;
  assert.equal(report.gates.passed, passed);
  for (const result of report.gates.results) {
    assert.equal(result.ok, result.actual === result.expected);
  }
});

test('markdown contains every scenario name and a totals row', () => {
  const report = runBenchmark();
  const markdown = benchmarkToMarkdown(report);
  for (const row of report.compression) {
    assert.ok(markdown.includes(row.scenario), row.scenario);
  }
  assert.ok(markdown.includes('Total (mean saved)'));
  assert.ok(markdown.includes(String(report.compressionTotals.rawTokens)));
  assert.ok(markdown.includes(String(report.compressionTotals.hybridTokens)));
});

test('report JSON-serializes and round-trips', () => {
  const report = runBenchmark();
  const parsed = JSON.parse(JSON.stringify(report)) as typeof report;
  assert.deepEqual(parsed, report);
});
