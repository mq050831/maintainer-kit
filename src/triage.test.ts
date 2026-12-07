import assert from 'node:assert/strict';
import test from 'node:test';
import { findDuplicates, triageIssue, triageToMarkdown } from './triage.js';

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

test('custom labels are added on top of built-in rules', () => {
  const r = triageIssue('Crash in the CLI parser', 'It fails on bad input.', {
    triageLabels: { cli: ['cli', 'parser'], area: ['parser'] },
  });
  assert.deepEqual(r.labels, ['bug', 'cli', 'area']);
  assert.equal(r.priority, 'P1');
});

test('custom labels apply when no built-in rule matches', () => {
  const r = triageIssue('CLI parser edge case', 'Odd behaviour in the parser.', {
    triageLabels: { cli: ['cli', 'parser'] },
  });
  assert.deepEqual(r.labels, ['cli']);
  assert.equal(r.priority, 'P2');
  assert.match(r.reason, /custom label/);
});

test('custom labels are case-insensitive and do not change priority', () => {
  const r = triageIssue('CVE-2026-9999 in CLI', 'Review the CLI surface.', {
    triageLabels: { cli: ['CLI'] },
  });
  assert.deepEqual(r.labels, ['security', 'cli']);
  assert.equal(r.priority, 'P0');
});

test('no config means no custom labels', () => {
  const r = triageIssue('CLI parser edge case', 'Odd behaviour in the parser.');
  assert.deepEqual(r.labels, ['triage-needed']);
});

test('changes describe labels and priority for a dry run', () => {
  const r = triageIssue('App crashes on startup', 'It throws an error on launch.');
  assert.ok(r.changes.includes("add label 'bug'"));
  assert.ok(r.changes.includes("add label 'priority:P1'"));
  assert.ok(r.changes.includes('set priority P1'));
});

test('triageToMarkdown renders the would-add-labels line', () => {
  const r = triageIssue('App crashes on startup', 'It throws an error on launch.');
  const md = triageToMarkdown({ number: 42, title: 'App crashes on startup' }, r);
  assert.match(md, /would add labels: `bug`, `priority:P1`/i);
  assert.match(md, /Would change:/);
  assert.match(md, /issue #42/);
});

test('findDuplicates finds near-identical titles', () => {
  const matches = findDuplicates(
    { title: 'App crashes on startup' },
    [
      { number: 1, title: 'App crashes at startup' },
      { number: 2, title: 'Dark mode request' },
      { number: 3, title: 'App crashes on startup every time' },
    ],
  );
  // #1 scores 3/4 = 0.75, #3 scores 3/5 = 0.6 — both above threshold.
  assert.equal(matches[0].number, 1);
  assert.equal(matches[0].score, 0.75);
  assert.equal(matches[1].number, 3);
  assert.equal(matches[1].score, 0.6);
  assert.ok(matches.every((m) => m.score >= 0.5));
  assert.ok(!matches.some((m) => m.number === 2));
});

test('findDuplicates ignores stopwords and is case-insensitive', () => {
  const matches = findDuplicates(
    { title: 'The bug in the login flow' },
    [{ number: 7, title: 'BUG IN LOGIN FLOW' }],
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].score, 1);
});

test('findDuplicates returns at most 3, sorted by score desc', () => {
  const others = [1, 2, 3, 4, 5].map((n) => ({
    number: n,
    title: `Login page crashes on load variant ${n} login`,
  }));
  const matches = findDuplicates({ title: 'Login page crashes on load' }, others);
  assert.equal(matches.length, 3);
  for (let i = 1; i < matches.length; i += 1) {
    assert.ok(matches[i - 1].score >= matches[i].score);
  }
});

test('findDuplicates returns nothing below the 0.5 threshold', () => {
  const matches = findDuplicates(
    { title: 'Add dark mode support' },
    [{ number: 9, title: 'Fix memory leak in cache' }],
  );
  assert.deepEqual(matches, []);
});

test('findDuplicates returns nothing for a title of only stopwords', () => {
  assert.deepEqual(findDuplicates({ title: 'the bug' }, [{ number: 1, title: 'the bug' }]), []);
});

test('keywords must start at a word boundary, not inside another word', () => {
  // "debug" contains "bug", "enforce"/"source" contain "rce",
  // "room" contains "oom", "terrorism" contains "error" — none of
  // these used to be misclassified only by luck of rule order.
  assert.deepEqual(triageIssue('Debugging the login flow', 'See the attached log.').labels, ['triage-needed']);
  assert.deepEqual(triageIssue('Enforce password policy', 'Require strong passwords.').labels, ['triage-needed']);
  assert.deepEqual(triageIssue('Chat room feature', 'Add a chat room.').labels, ['triage-needed']);
  assert.deepEqual(triageIssue('Terrorism content filter', 'Filter extremist content.').labels, ['triage-needed']);
});

test('word-initial keywords still match their suffixed forms', () => {
  assert.deepEqual(triageIssue('App crashes on load', null).labels, ['bug']);
  assert.deepEqual(triageIssue('Bugs in the parser', null).labels, ['bug']);
  assert.deepEqual(triageIssue('RCE via upload', null).labels, ['security']);
  assert.deepEqual(triageIssue('OOM killer fired', null).labels, ['performance']);
});

test('custom keywords must also start at a word boundary', () => {
  const r = triageIssue('Sparse matrix support', 'Handle sparse matrices.', {
    triageLabels: { parser: ['parse'] },
  });
  assert.deepEqual(r.labels, ['triage-needed'], '"parse" must not match inside "sparse"');
});
