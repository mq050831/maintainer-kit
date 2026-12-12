// Tests for the ci init workflow scaffolder. Everything runs in temp
// directories: no workflow is ever written into this repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CI_WORKFLOW_PATH, ciWorkflowYaml, initCiWorkflow } from './ci-init.js';

test('workflow YAML asks for minimal read-only permissions and no write access', () => {
  const yaml = ciWorkflowYaml();
  assert.match(yaml, /^name: maintainer-kit$/m);
  assert.match(yaml, /workflow_dispatch:/);
  assert.match(yaml, /schedule:/);
  assert.match(yaml, /contents: read/);
  assert.match(yaml, /issues: read/);
  assert.match(yaml, /pull-requests: read/);
  assert.ok(!/: write/.test(yaml), 'workflow must not request any write permission');
  assert.ok(!/write-all/.test(yaml), 'workflow must not request write-all');
  assert.match(yaml, /repository: mq050831\/maintainer-kit/);
  assert.match(yaml, /path: \.maintainer-kit/);
  assert.match(yaml, /node-version: '22'/);
  assert.match(yaml, /npm ci/);
  assert.match(yaml, /npm run build/);
  assert.match(yaml, /health \$\{\{ github\.repository \}\}/);
  assert.match(yaml, /release-ready \$\{\{ github\.repository \}\}/);
  assert.match(yaml, /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(yaml, /Read-only/);
});

test('initCiWorkflow writes the workflow file in a temp dir, creating directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-ci-init-'));
  try {
    const result = initCiWorkflow(dir);
    assert.equal(result.written, true);
    assert.equal(result.path, join(dir, CI_WORKFLOW_PATH));
    assert.equal(result.content, ciWorkflowYaml());
    assert.equal(readFileSync(result.path, 'utf8'), ciWorkflowYaml());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('initCiWorkflow refuses to overwrite without force and leaves the file alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-ci-init-refuse-'));
  try {
    const first = initCiWorkflow(dir);
    writeFileSync(first.path, 'custom workflow\n', 'utf8');
    assert.throws(
      () => initCiWorkflow(dir),
      /maintainer-kit\.yml already exists.*--force/s,
    );
    assert.equal(readFileSync(first.path, 'utf8'), 'custom workflow\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('initCiWorkflow with force overwrites an existing workflow', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-ci-init-force-'));
  try {
    const first = initCiWorkflow(dir);
    writeFileSync(first.path, 'custom workflow\n', 'utf8');
    const result = initCiWorkflow(dir, { force: true });
    assert.equal(result.written, true);
    assert.equal(readFileSync(result.path, 'utf8'), ciWorkflowYaml());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
