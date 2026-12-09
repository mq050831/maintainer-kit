import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReleaseReadyReport,
  releaseReadyToMarkdown,
  type ReleaseReadyInputs,
} from './release-ready.js';

function inputs(overrides: Partial<ReleaseReadyInputs> = {}): ReleaseReadyInputs {
  return {
    ciState: 'success',
    branchProtected: true,
    hasChangelog: true,
    blockers: [],
    tagExists: false,
    ...overrides,
  };
}

test('all checks pass means ready', () => {
  const report = buildReleaseReadyReport(inputs(), { repo: 'o/r', version: 'v1.0.0', branch: 'main' });
  assert.equal(report.ready, true);
  assert.equal(report.checks.length, 5);
  assert.ok(report.checks.every((c) => c.status === 'pass'));
});

test('failing CI blocks the release', () => {
  const report = buildReleaseReadyReport(inputs({ ciState: 'failure' }));
  assert.equal(report.ready, false);
  assert.equal(report.checks.find((c) => c.id === 'ci')?.status, 'fail');
});

test('pending or unknown CI warns instead of blocking', () => {
  for (const ciState of ['pending', 'unknown'] as const) {
    const report = buildReleaseReadyReport(inputs({ ciState }));
    assert.equal(report.ready, true);
    assert.equal(report.checks.find((c) => c.id === 'ci')?.status, 'warn');
  }
});

test('unprotected default branch blocks the release', () => {
  const report = buildReleaseReadyReport(inputs({ branchProtected: false }));
  assert.equal(report.ready, false);
  assert.equal(report.checks.find((c) => c.id === 'branch-protection')?.status, 'fail');
  assert.match(report.checks.find((c) => c.id === 'branch-protection')?.detail ?? '', /No branch protection/);
});

test('unreadable branch protection is unknown, not a failure', () => {
  const report = buildReleaseReadyReport(inputs({ branchProtected: null }));
  assert.equal(report.ready, true);
  assert.equal(report.checks.find((c) => c.id === 'branch-protection')?.status, 'unknown');
});

test('a missing CHANGELOG warns instead of blocking', () => {
  const report = buildReleaseReadyReport(inputs({ hasChangelog: false }));
  assert.equal(report.ready, true);
  assert.equal(report.checks.find((c) => c.id === 'changelog')?.status, 'warn');
});

test('open blockers fail and are named in the detail', () => {
  const report = buildReleaseReadyReport(inputs({
    blockers: [
      { number: 3, kind: 'issue', title: 'Crash on startup' },
      { number: 9, kind: 'pr', title: 'Revert the migration' },
    ],
  }));
  assert.equal(report.ready, false);
  const check = report.checks.find((c) => c.id === 'blockers');
  assert.equal(check?.status, 'fail');
  assert.match(check?.detail ?? '', /#3 \(issue\), #9 \(pr\)/);
});

test('an existing version tag fails the tag check', () => {
  const report = buildReleaseReadyReport(inputs({ tagExists: true }), { version: 'v1.0.0' });
  assert.equal(report.ready, false);
  const check = report.checks.find((c) => c.id === 'tag');
  assert.equal(check?.status, 'fail');
  assert.match(check?.detail ?? '', /v1\.0\.0 already exists/);
});

test('without --version there is no tag check', () => {
  const report = buildReleaseReadyReport(inputs({ tagExists: null }));
  assert.equal(report.checks.length, 4);
  assert.equal(report.checks.some((c) => c.id === 'tag'), false);
  assert.equal(report.ready, true);
});

test('markdown shows the verdict and the checks table', () => {
  const report = buildReleaseReadyReport(
    inputs({ ciState: 'failure', hasChangelog: false }),
    { repo: 'o/r', version: 'v1.0.0', branch: 'main' },
  );
  const md = releaseReadyToMarkdown(report);
  assert.match(md, /# Release readiness: o\/r \(v1\.0\.0\)/);
  assert.match(md, /\*\*Verdict: not ready to release\*\* \(default branch: main\)/);
  assert.match(md, /\| CI on default branch \| fail \|/);
  assert.match(md, /\| CHANGELOG present \| warn \|/);
  assert.match(md, /Fix the failing checks above/);
});

test('markdown for a ready repo says so', () => {
  const md = releaseReadyToMarkdown(buildReleaseReadyReport(inputs(), { repo: 'o/r', branch: 'main' }));
  assert.match(md, /\*\*Verdict: ready to release\*\*/);
  assert.match(md, /All blocking checks pass/);
});
