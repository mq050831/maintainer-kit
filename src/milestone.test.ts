import assert from 'node:assert/strict';
import test from 'node:test';
import { milestoneToMarkdown, summarizeMilestone, type MilestoneInput } from './milestone.js';

const NOW = new Date('2026-12-08T12:00:00Z');

function milestone(overrides: Partial<MilestoneInput> = {}): MilestoneInput {
  return {
    title: 'v1.0',
    dueOn: null,
    openIssues: 2,
    closedIssues: 8,
    ...overrides,
  };
}

test('percent math: 8 of 10 closed is 80%', () => {
  const r = summarizeMilestone(milestone(), NOW);
  assert.equal(r.percentComplete, 80);
  assert.equal(r.openCount, 2);
  assert.equal(r.closedCount, 8);
});

test('0/0 (nothing tracked) reports 0%, not NaN', () => {
  const r = summarizeMilestone(milestone({ openIssues: 0, closedIssues: 0 }), NOW);
  assert.equal(r.percentComplete, 0);
  assert.equal(r.openCount, 0);
  assert.equal(r.closedCount, 0);
});

test('percent rounds to the nearest whole percent', () => {
  const r = summarizeMilestone(milestone({ openIssues: 1, closedIssues: 2 }), NOW);
  assert.equal(r.percentComplete, 67);
});

test('all closed is 100%, none closed is 0%', () => {
  assert.equal(summarizeMilestone(milestone({ openIssues: 0, closedIssues: 5 }), NOW).percentComplete, 100);
  assert.equal(summarizeMilestone(milestone({ openIssues: 5, closedIssues: 0 }), NOW).percentComplete, 0);
});

test('open/closed PRs count alongside issues', () => {
  const r = summarizeMilestone(
    milestone({ openIssues: 1, closedIssues: 1, openPRs: 1, closedPRs: 1 }),
    NOW,
  );
  assert.equal(r.openCount, 2);
  assert.equal(r.closedCount, 2);
  assert.equal(r.percentComplete, 50);
});

test('no due date reports no-due-date with null daysToDue', () => {
  const r = summarizeMilestone(milestone({ dueOn: null }), NOW);
  assert.equal(r.dueStatus, 'no-due-date');
  assert.equal(r.daysToDue, null);
});

test('due in exactly 7 days is due-soon (boundary)', () => {
  const r = summarizeMilestone(milestone({ dueOn: '2026-12-15T12:00:00Z' }), NOW);
  assert.equal(r.daysToDue, 7);
  assert.equal(r.dueStatus, 'due-soon');
});

test('due in 8 days is on-track (boundary)', () => {
  const r = summarizeMilestone(milestone({ dueOn: '2026-12-16T12:00:00Z' }), NOW);
  assert.equal(r.daysToDue, 8);
  assert.equal(r.dueStatus, 'on-track');
});

test('due today is due-soon with 0 days to go', () => {
  const r = summarizeMilestone(milestone({ dueOn: '2026-12-08T12:00:00Z' }), NOW);
  assert.equal(r.daysToDue, 0);
  assert.equal(r.dueStatus, 'due-soon');
});

test('past due is overdue with negative daysToDue', () => {
  const r = summarizeMilestone(milestone({ dueOn: '2026-12-01T12:00:00Z' }), NOW);
  assert.equal(r.daysToDue, -7);
  assert.equal(r.dueStatus, 'overdue');
});

test('an unparseable due date is treated as no due date', () => {
  const r = summarizeMilestone(milestone({ dueOn: 'not-a-date' }), NOW);
  assert.equal(r.dueStatus, 'no-due-date');
  assert.equal(r.daysToDue, null);
});

test('milestoneToMarkdown renders progress bar, counts, and due status', () => {
  const md = milestoneToMarkdown(summarizeMilestone(
    milestone({ dueOn: '2026-12-15T12:00:00Z' }),
    NOW,
  ));
  assert.match(md, /# Milestone: v1\.0/);
  assert.match(md, /80% complete \(8 closed \/ 2 open\)/);
  assert.match(md, /Due status: due-soon/);
  assert.match(md, /Due in 7 days\. Due soon/);
});

test('milestoneToMarkdown renders an overdue milestone', () => {
  const md = milestoneToMarkdown(summarizeMilestone(
    milestone({ dueOn: '2026-12-01T12:00:00Z' }),
    NOW,
  ));
  assert.match(md, /Overdue by 7 days/);
});

test('milestoneToMarkdown renders a milestone with no due date', () => {
  const md = milestoneToMarkdown(summarizeMilestone(milestone(), NOW));
  assert.match(md, /No due date\./);
});

test('overdue by less than a day does not say "Overdue by 1 day"', () => {
  const r = summarizeMilestone(milestone({ dueOn: '2026-12-08T11:00:00Z' }), NOW);
  assert.equal(r.dueStatus, 'overdue');
  assert.equal(r.daysToDue, 0);
  assert.match(milestoneToMarkdown(r), /Overdue by less than a day\./);
});

test('overdue by 25 hours is 1 day, not 2', () => {
  const r = summarizeMilestone(milestone({ dueOn: '2026-12-07T11:00:00Z' }), NOW);
  assert.equal(r.daysToDue, -1);
  assert.match(milestoneToMarkdown(r), /Overdue by 1 day\./);
});
