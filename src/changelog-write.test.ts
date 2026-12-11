// Tests for CHANGELOG prepending (src/changelog-write.ts): creation,
// insertion under the header, idempotency, and version refusal.
// All pure string operations — no filesystem, no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hasChangelogVersion, prependChangelog } from './changelog-write.js';

const SECTION = '- Added the health scorecard.\n- Fixed stale-count edge case.';

test('null existing content creates a new CHANGELOG with a header', () => {
  const result = prependChangelog(null, SECTION, '0.2.0');
  assert.equal(result.changed, true);
  assert.match(result.content, /^# Changelog\n/);
  assert.match(result.content, /^## \[0\.2\.0\] - \d{4}-\d{2}-\d{2}$/m);
  assert.match(result.content, /Added the health scorecard/);
  assert.match(result.reason, /Created new CHANGELOG/);
});

test('empty existing content also creates a new CHANGELOG', () => {
  const result = prependChangelog('  \n', SECTION, '0.2.0');
  assert.equal(result.changed, true);
  assert.match(result.content, /^# Changelog\n/);
});

test('a new section is inserted under the header, above older sections', () => {
  const existing = [
    '# Changelog',
    '',
    '## [0.1.0] - 2026-12-01',
    '',
    '- First release.',
    '',
  ].join('\n');
  const result = prependChangelog(existing, SECTION, '0.2.0');
  assert.equal(result.changed, true);
  const newIdx = result.content.indexOf('## [0.2.0]');
  const oldIdx = result.content.indexOf('## [0.1.0]');
  assert.ok(newIdx > 0 && newIdx < oldIdx, 'new section precedes the old one');
  assert.match(result.content, /First release\./, 'old content preserved');
  assert.match(result.content, /^# Changelog\n/, 'header preserved');
});

test('running twice is idempotent: the second run refuses and changes nothing', () => {
  const first = prependChangelog(null, SECTION, '0.2.0');
  assert.equal(first.changed, true);
  const second = prependChangelog(first.content, SECTION, '0.2.0');
  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);
  assert.match(second.reason, /already present/);
});

test('a version already present in an existing file is refused unchanged', () => {
  const existing = [
    '# Changelog',
    '',
    '## [0.2.0] - 2026-12-08',
    '',
    '- Something already released.',
    '',
    '## [0.1.0] - 2026-12-01',
    '',
    '- First release.',
    '',
  ].join('\n');
  const result = prependChangelog(existing, '- Different notes.', '0.2.0');
  assert.equal(result.changed, false);
  assert.equal(result.content, existing);
});

test('version detection does not false-match a longer version', () => {
  const content = '# Changelog\n\n## [1.0.0] - 2026-12-01\n\n- Release.\n';
  assert.equal(hasChangelogVersion(content, '1.0.0'), true);
  assert.equal(hasChangelogVersion(content, '1.0'), false, '"1.0" must not match "1.0.0"');
  assert.equal(hasChangelogVersion(content, '2.0.0'), false);
  // Unbracketed headings and headings without a date also count.
  assert.equal(hasChangelogVersion('## 1.0.0\n', '1.0.0'), true);
  assert.equal(hasChangelogVersion('## [1.0.0]\n', '1.0.0'), true);
});

test('a file without an H1 header gets the section at the top', () => {
  const existing = '## [0.1.0] - 2026-12-01\n\n- First release.\n';
  const result = prependChangelog(existing, SECTION, '0.2.0');
  assert.equal(result.changed, true);
  assert.ok(result.content.startsWith('## [0.2.0]'), 'new section is first');
  assert.match(result.content, /First release\./);
});

test('a different version is accepted after a refused one', () => {
  const first = prependChangelog(null, SECTION, '0.2.0');
  const refused = prependChangelog(first.content, SECTION, '0.2.0');
  assert.equal(refused.changed, false);
  const third = prependChangelog(refused.content, '- More work.', '0.3.0');
  assert.equal(third.changed, true);
  assert.match(third.content, /## \[0\.3\.0\]/);
  assert.match(third.content, /## \[0\.2\.0\]/);
  assert.equal((third.content.match(/## \[0\.2\.0\]/g) ?? []).length, 1, 'no duplication');
});

test('a prerelease heading does not block the release version', () => {
  assert.equal(hasChangelogVersion('## [v0.2.0-beta] - 2026-01-01\n', 'v0.2.0'), false);
  assert.equal(hasChangelogVersion('## [v0.2.0] - 2026-01-01\n', 'v0.2.0'), true);
  assert.equal(hasChangelogVersion('## v0.2.0 - 2026-01-01\n', 'v0.2.0'), true);
  assert.equal(
    prependChangelog('## [v0.2.0-beta] - 2026-01-01\n', SECTION, 'v0.2.0').changed,
    true,
    'the release version can still be added alongside the prerelease',
  );
});

test('an unbracketed prerelease heading does not block the release version', () => {
  assert.equal(hasChangelogVersion('## 1.0.0-beta - 2026-01-01\n', '1.0.0'), false);
  assert.equal(hasChangelogVersion('## v0.2.0-beta - 2026-01-01\n', 'v0.2.0'), false);
  assert.equal(hasChangelogVersion('## 1.0.0 - 2026-01-01\n', '1.0.0'), true);
  assert.equal(hasChangelogVersion('## 1.0.0\n', '1.0.0'), true);
  assert.equal(
    prependChangelog('## 1.0.0-beta - 2026-01-01\n', SECTION, '1.0.0').changed,
    true,
    'the release version can still be added alongside the prerelease',
  );
});
