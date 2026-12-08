import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// The project uses PNG-only brand assets (see docs/design.md, "No-SVG rule").
// These tests guard the README and the asset folder against SVG creep:
// the user explicitly rejects SVG in the README, dashboard, logo, and icons.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const readmePath = join(repoRoot, 'README.md');
const assetsDir = join(repoRoot, 'docs', 'assets');

function localImagePaths(markdown: string): string[] {
  const paths: string[] = [];
  // <img src="..."> tags
  for (const match of markdown.matchAll(/<img[^>]+src="([^"]+)"/g)) {
    paths.push(match[1]);
  }
  // Markdown images ![alt](path)
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
    paths.push(match[1]);
  }
  return paths.filter((p) => !/^https?:\/\//.test(p));
}

function svgFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...svgFiles(full));
    else if (entry.name.toLowerCase().endsWith('.svg')) found.push(full);
  }
  return found;
}

test('README contains no SVG references', () => {
  const readme = readFileSync(readmePath, 'utf8');
  assert.ok(!readme.includes('.svg'), 'README.md must not reference .svg files');
  assert.ok(!readme.includes('<svg'), 'README.md must not contain inline <svg> markup');
});

test('every local image referenced in README exists in the repo', () => {
  const readme = readFileSync(readmePath, 'utf8');
  const paths = localImagePaths(readme);
  assert.ok(paths.length > 0, 'README should reference at least one local image');
  const missing = paths.filter((p) => !existsSync(join(repoRoot, p)));
  assert.deepEqual(missing, [], `missing images referenced by README.md: ${missing.join(', ')}`);
});

test('README references the expected PNG brand assets', () => {
  const readme = readFileSync(readmePath, 'utf8');
  const expected = [
    'docs/assets/logo.png',
    'docs/assets/banner.png',
    'docs/assets/banner-glass.png',
    'docs/assets/features-strip.png',
    'docs/assets/icons/review.png',
    'docs/assets/icons/triage.png',
    'docs/assets/icons/release.png',
    'docs/assets/icons/health.png',
    'docs/assets/icons/achievements.png',
    'docs/assets/icons/dashboard.png',
    'docs/assets/dashboard-screenshot-light.png',
    'docs/assets/dashboard-screenshot-dark.png',
  ];
  for (const asset of expected) {
    assert.ok(readme.includes(asset), `README.md should reference ${asset}`);
    assert.ok(existsSync(join(repoRoot, asset)), `${asset} must exist in the repo`);
  }
});

test('docs/assets contains no SVG files', () => {
  const found = svgFiles(assetsDir);
  assert.deepEqual(found, [], `docs/assets must not contain .svg files: ${found.join(', ')}`);
});
