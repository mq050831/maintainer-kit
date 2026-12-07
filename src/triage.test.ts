import assert from 'node:assert/strict';
import test from 'node:test';
import { triageIssue } from './triage.js';

test('security keywords are P0', () => {
  const r = triageIssue('Remote code execution via upload', 'An attacker can run code.');
  assert.deepEqual(r.labels, ['security']);
  assert.equal(r.priority, 'P0');
});

test('CVE mention is security', () => {
  const r = triageIssue('CVE-2026-1234 in dependency', null);
  assert.deepEqual(r.labels, ['security']);
});

test('crash is a P1 bug', () => {
  const r = triageIssue('App crashes on startup', 'It throws an error on launch.');
  assert.deepEqual(r.labels, ['bug']);
  assert.equal(r.priority, 'P1');
});

test('data loss is P0', () => {
  const r = triageIssue('Saving loses data', 'My file was corrupted after save.');
  assert.equal(r.priority, 'P0');
});

test('feature request is P2 enhancement', () => {
  const r = triageIssue('Feature request: dark mode', 'Please add dark mode support.');
  assert.deepEqual(r.labels, ['enhancement']);
  assert.equal(r.priority, 'P2');
});

test('docs typo is P3 documentation', () => {
  const r = triageIssue('Typo in README', 'Fix a typo in the docs.');
  assert.deepEqual(r.labels, ['documentation']);
  assert.equal(r.priority, 'P3');
});

test('question is P3', () => {
  const r = triageIssue('How do I configure this?', 'How to set the port?');
  assert.deepEqual(r.labels, ['question']);
});

test('unmatched issue needs human triage', () => {
  const r = triageIssue('Weird behaviour on Tuesdays', 'Something odd happens sometimes.');
  assert.deepEqual(r.labels, ['triage-needed']);
  assert.equal(r.priority, 'P2');
});
