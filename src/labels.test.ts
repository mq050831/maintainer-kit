import assert from 'node:assert/strict';
import test from 'node:test';
import { labelSyncToMarkdown, planLabelSync } from './labels.js';

const DESIRED = {
  bug: { color: 'd73a4a', description: "Something isn't working" },
  enhancement: { color: 'a2eeef', description: 'New feature or request' },
  question: { color: 'd876e3' },
};

test('missing labels become creates', () => {
  const changes = planLabelSync(DESIRED, []);
  assert.deepEqual(
    changes.map((c) => c.action),
    ['create', 'create', 'create'],
  );
  assert.deepEqual(
    changes.map((c) => c.name),
    ['bug', 'enhancement', 'question'],
  );
  const bug = changes[0];
  assert.equal(bug.color, 'd73a4a');
  assert.equal(bug.description, "Something isn't working");
  assert.match(bug.reason, /does not exist/);
});

test('identical labels are noops', () => {
  const changes = planLabelSync(DESIRED, [
    { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
    { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
    { name: 'question', color: 'd876e3', description: null },
  ]);
  assert.deepEqual(
    changes.map((c) => c.action),
    ['noop', 'noop', 'noop'],
  );
  assert.equal(changes[0].color, undefined);
  assert.equal(changes[0].reason, 'Already in sync.');
});

test('a color difference becomes an update', () => {
  const changes = planLabelSync(DESIRED, [
    { name: 'bug', color: '000000', description: "Something isn't working" },
    { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
    { name: 'question', color: 'd876e3', description: null },
  ]);
  assert.deepEqual(
    changes.map((c) => [c.name, c.action]),
    [
      ['bug', 'update'],
      ['enhancement', 'noop'],
      ['question', 'noop'],
    ],
  );
  assert.equal(changes[0].color, 'd73a4a');
  assert.match(changes[0].reason, /color 000000 to d73a4a/);
});

test('color comparison is case-insensitive', () => {
  const changes = planLabelSync(DESIRED, [
    { name: 'bug', color: 'D73A4A', description: "Something isn't working" },
    { name: 'enhancement', color: 'A2EEEF', description: 'New feature or request' },
    { name: 'question', color: 'D876E3', description: null },
  ]);
  assert.ok(changes.every((c) => c.action === 'noop'));
});

test('a description-only difference becomes an update', () => {
  const changes = planLabelSync(DESIRED, [
    { name: 'bug', color: 'd73a4a', description: 'Old wording' },
    { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
    { name: 'question', color: 'd876e3', description: null },
  ]);
  assert.deepEqual(
    changes.map((c) => [c.name, c.action]),
    [
      ['bug', 'update'],
      ['enhancement', 'noop'],
      ['question', 'noop'],
    ],
  );
  assert.match(changes[0].reason, /description differs/);
});

test('a missing description on the repo side is an update, not a noop', () => {
  const changes = planLabelSync(
    { bug: { color: 'd73a4a', description: "Something isn't working" } },
    [{ name: 'bug', color: 'd73a4a', description: null }],
  );
  assert.equal(changes.length, 1);
  assert.equal(changes[0].action, 'update');
  assert.match(changes[0].reason, /description to be set/);
});

test('a desired label with no description matches an undescribed existing label', () => {
  const changes = planLabelSync({ question: { color: 'd876e3' } }, [
    { name: 'question', color: 'd876e3', description: null },
  ]);
  assert.equal(changes[0].action, 'noop');
});

test('empty desired yields no changes', () => {
  assert.deepEqual(
    planLabelSync({}, [
      { name: 'bug', color: 'd73a4a', description: null },
    ]),
    [],
  );
});

test('empty existing yields only creates', () => {
  const changes = planLabelSync(DESIRED, []);
  assert.ok(changes.length === 3 && changes.every((c) => c.action === 'create'));
});

test('extra labels already on the repo are left alone', () => {
  const changes = planLabelSync(
    { bug: { color: 'd73a4a', description: "Something isn't working" } },
    [
      { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
      { name: 'wontfix', color: 'ffffff', description: null },
    ],
  );
  assert.deepEqual(changes, [{ action: 'noop', name: 'bug', reason: 'Already in sync.' }]);
});

test('changes are sorted creates, then updates, then noops, alphabetical within each group', () => {
  const changes = planLabelSync(
    {
      zebra: { color: '111111' },
      apple: { color: '222222' },
      mango: { color: '333333' },
    },
    [
      { name: 'mango', color: '999999', description: null },
      { name: 'apple', color: '222222', description: null },
    ],
  );
  assert.deepEqual(
    changes.map((c) => [c.action, c.name]),
    [
      ['create', 'zebra'],
      ['update', 'mango'],
      ['noop', 'apple'],
    ],
  );
});

test('markdown shows a table, counts, and a dry-run note by default', () => {
  const changes = planLabelSync(DESIRED, [
    { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
  ]);
  const md = labelSyncToMarkdown(changes);
  assert.match(md, /# Label sync/);
  assert.match(md, /To create: 2/);
  assert.match(md, /To update: 0/);
  assert.match(md, /Already in sync: 1/);
  assert.match(md, /\| Action \| Label \| Color \| Description \| Reason \|/);
  assert.match(md, /\| create \| `enhancement` \| `#a2eeef` \|/);
  assert.match(md, /\| noop \| `bug` \| - \| - \| Already in sync\. \|/);
  assert.match(md, /Dry run\. No labels were changed/);
  assert.match(md, /--apply/);
});

test('markdown without dry-run omits the dry-run note and states what was applied', () => {
  const md = labelSyncToMarkdown(
    [{ action: 'create', name: 'bug', color: 'd73a4a', reason: "Label 'bug' does not exist yet." }],
    false,
  );
  assert.doesNotMatch(md, /Dry run/);
  assert.match(md, /Created: 1/);
  assert.match(md, /Updated: 0/);
  assert.match(md, /\| create \| `bug` \| `#d73a4a` \|/);
});

test('markdown for an empty plan says nothing to sync', () => {
  const md = labelSyncToMarkdown([]);
  assert.match(md, /No labels configured\. Nothing to sync\./);
  assert.match(md, /To create: 0/);
});
