import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyFindings, groundingToMarkdown, type AiFinding, type VerifyContext } from './ai-verify.js';

const CTX: VerifyContext = {
  validFiles: ['src/index.ts', 'src/auth.ts'],
  validLabels: ['bug', 'enhancement'],
  validOwners: ['@alice', 'bob'],
  ruleRisk: 'medium',
};

function finding(overrides: Partial<AiFinding> = {}): AiFinding {
  return {
    file: 'src/index.ts',
    severity: 'medium',
    message: 'Something worth a look.',
    ...overrides,
  };
}

test('a finding citing a changed file with known label and owner passes', () => {
  const result = verifyFindings(
    [finding({ labels: ['bug'], owners: ['@alice'] })],
    CTX,
  );
  assert.equal(result.verified.length, 1);
  assert.equal(result.filteredOut.length, 0);
  assert.equal(result.verified[0].grounded, true);
  assert.deepEqual(result.verified[0].issues, []);
  assert.equal(result.groundingScore, 100);
});

test('a finding citing a hallucinated file is filtered out', () => {
  const result = verifyFindings([finding({ file: 'src/ghost.ts' })], CTX);
  assert.equal(result.verified.length, 0);
  assert.equal(result.filteredOut.length, 1);
  assert.equal(result.filteredOut[0].grounded, false);
  assert.deepEqual(result.filteredOut[0].issues, ['unknown file: src/ghost.ts']);
});

test('PR-wide and general findings pass the membership check', () => {
  const result = verifyFindings(
    [finding({ file: 'PR-wide' }), finding({ file: 'general' })],
    CTX,
  );
  assert.equal(result.verified.length, 2);
  assert.equal(result.filteredOut.length, 0);
  // Formula (4) counts PR-wide in the numerator but not general, so one
  // of two findings counts and the score is 50.
  assert.equal(result.groundingScore, 50);
});

test('a finding proposing an unknown label is filtered out', () => {
  const result = verifyFindings(
    [finding({ labels: ['bug', 'urgent'] })],
    CTX,
  );
  assert.equal(result.verified.length, 0);
  assert.deepEqual(result.filteredOut[0].issues, ['unknown label: urgent']);
});

test('label and owner checks are skipped when the valid sets are omitted', () => {
  const result = verifyFindings(
    [finding({ labels: ['anything'], owners: ['@anyone'] })],
    { validFiles: CTX.validFiles, ruleRisk: 'medium' },
  );
  assert.equal(result.verified.length, 1);
  assert.equal(result.filteredOut.length, 0);
});

test('an unknown owner is filtered out with or without a leading @', () => {
  const result = verifyFindings(
    [finding({ owners: ['@nobody'] }), finding({ owners: ['ghost'] })],
    CTX,
  );
  assert.equal(result.verified.length, 0);
  assert.deepEqual(result.filteredOut[0].issues, ['unknown owner: @nobody']);
  assert.deepEqual(result.filteredOut[1].issues, ['unknown owner: @ghost']);
});

test('owner matching ignores a leading @ and letter case', () => {
  const result = verifyFindings(
    [finding({ owners: ['ALICE', '@Bob'] })],
    CTX,
  );
  assert.equal(result.verified.length, 1);
  assert.equal(result.filteredOut.length, 0);
});

test('high severity is clamped to medium only when rule risk is low', () => {
  const low = verifyFindings([finding({ severity: 'high' })], { ...CTX, ruleRisk: 'low' });
  assert.equal(low.verified.length, 1);
  assert.equal(low.verified[0].severity, 'medium');
  assert.deepEqual(low.verified[0].issues, [
    'severity clamped from high to medium (rule risk is low)',
  ]);

  const medium = verifyFindings([finding({ severity: 'high' })], { ...CTX, ruleRisk: 'medium' });
  assert.equal(medium.verified[0].severity, 'high');
  assert.deepEqual(medium.verified[0].issues, []);

  const high = verifyFindings([finding({ severity: 'high' })], { ...CTX, ruleRisk: 'high' });
  assert.equal(high.verified[0].severity, 'high');
});

test('grounding score math: all valid is 100, half valid is 50, empty is 100', () => {
  const all = verifyFindings(
    [finding(), finding({ file: 'src/auth.ts' }), finding({ file: 'PR-wide' })],
    CTX,
  );
  assert.equal(all.groundingScore, 100);

  const half = verifyFindings(
    [finding(), finding({ file: 'src/ghost.ts' })],
    CTX,
  );
  assert.equal(half.groundingScore, 50);

  const empty = verifyFindings([], CTX);
  assert.equal(empty.groundingScore, 100);
  assert.deepEqual(empty.verified, []);
  assert.deepEqual(empty.filteredOut, []);
});

test('every failed check is recorded on one finding, not just the first', () => {
  const result = verifyFindings(
    [finding({ file: 'src/ghost.ts', labels: ['urgent'], owners: ['@nobody'] })],
    CTX,
  );
  assert.equal(result.filteredOut.length, 1);
  assert.deepEqual(result.filteredOut[0].issues, [
    'unknown file: src/ghost.ts',
    'unknown label: urgent',
    'unknown owner: @nobody',
  ]);
});

test('input findings are not mutated, including when severity is clamped', () => {
  const input: AiFinding[] = [
    finding({ severity: 'high', labels: ['bug'], owners: ['@alice'] }),
    finding({ file: 'src/ghost.ts', labels: ['urgent'] }),
  ];
  const snapshot = JSON.parse(JSON.stringify(input)) as AiFinding[];
  const result = verifyFindings(input, { ...CTX, ruleRisk: 'low' });
  assert.deepEqual(input, snapshot);
  assert.equal(result.verified[0].severity, 'medium');
  // Returned arrays are copies, so editing them cannot reach the input.
  result.verified[0].labels?.push('enhancement');
  assert.deepEqual(input[0].labels, ['bug']);
});

test('groundingToMarkdown reports the score, counts, and filtered issues', () => {
  const result = verifyFindings(
    [finding(), finding({ file: 'src/ghost.ts', labels: ['urgent'] })],
    CTX,
  );
  const md = groundingToMarkdown(result);
  assert.match(md, /Grounding score: 50\/100/);
  assert.match(md, /Verified findings: 1/);
  assert.match(md, /Filtered findings: 1/);
  assert.match(md, /unknown file: src\/ghost\.ts/);
  assert.match(md, /unknown label: urgent/);
});
