// Scaffold a GitHub Actions workflow that runs maintainer-kit health
// and release-ready checks on a weekly schedule. The workflow is
// read-only: it asks for the smallest permissions that let those two
// commands read the host repository, and it never writes back.
//
// initCiWorkflow only writes when the user runs `maintainer-kit ci
// init` in their own project, like `config init`. It refuses to
// overwrite an existing workflow unless force is passed.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Where the scaffolded workflow lands, relative to the project root. */
export const CI_WORKFLOW_PATH = '.github/workflows/maintainer-kit.yml';

/**
 * The workflow YAML. Pure: no filesystem access. The host repository
 * is checked out at the root, maintainer-kit is checked out into
 * .maintainer-kit and built there, and the two read-only commands run
 * against the host repository slug with the workflow token.
 */
export function ciWorkflowYaml(): string {
  return [
    '# maintainer-kit health and release readiness checks.',
    '# Read-only: this workflow only reads the repository (health score',
    '# and the release-ready checklist) and prints the reports to the',
    '# job log. It never comments, labels, closes, or pushes anything,',
    '# and the permissions below grant read access only.',
    'name: maintainer-kit',
    '',
    'on:',
    '  workflow_dispatch:',
    '  schedule:',
    '    # Weekly, Mondays at 09:00 UTC.',
    "    - cron: '0 9 * * 1'",
    '',
    'permissions:',
    '  contents: read',
    '  issues: read',
    '  pull-requests: read',
    '',
    'jobs:',
    '  maintainer-kit:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Check out this repository',
    '        uses: actions/checkout@v4',
    '      - name: Check out maintainer-kit',
    '        uses: actions/checkout@v4',
    '        with:',
    '          repository: mq050831/maintainer-kit',
    '          path: .maintainer-kit',
    '      - name: Set up Node.js 22',
    '        uses: actions/setup-node@v4',
    '        with:',
    "          node-version: '22'",
    '      - name: Build maintainer-kit',
    '        working-directory: .maintainer-kit',
    '        run: |',
    '          npm ci',
    '          npm run build',
    '      - name: Repo health',
    '        env:',
    '          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    '        run: node .maintainer-kit/dist/cli.js health ${{ github.repository }}',
    '      - name: Release readiness',
    '        env:',
    '          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    '        run: node .maintainer-kit/dist/cli.js release-ready ${{ github.repository }}',
    '',
  ].join('\n');
}

/**
 * Write the workflow into `dir` (the project root). Creates the
 * .github/workflows directory as needed. Refuses to overwrite an
 * existing file unless `force` is true, naming the file in the error.
 * Returns the written path, whether it was written, and the content.
 */
export function initCiWorkflow(
  dir: string,
  opts: { force?: boolean } = {},
): { path: string; written: boolean; content: string } {
  const path = join(dir, CI_WORKFLOW_PATH);
  if (existsSync(path) && !opts.force) {
    throw new Error(
      `${CI_WORKFLOW_PATH} already exists at ${path}. Use --force to overwrite it (your current file will be replaced).`,
    );
  }
  const content = ciWorkflowYaml();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
  return { path, written: true, content };
}
