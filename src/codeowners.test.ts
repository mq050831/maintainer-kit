import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub } from './github.js';
import {
  parseCodeowners,
  matchCodeownerPattern,
  ownersForPath,
  analyzeCodeowners,
  codeownersToMarkdown,
  fetchCodeownersFile,
  fetchCodeownersCoverage,
} from './codeowners.js';

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    return handler(String(input), init);
  }) as typeof fetch;
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
});

const SAMPLE = `# Team owners
*.js @js-team
/docs/ @docs-team
/src/auth/ @security @backend
**/*.test.ts @qa-team
package.json @js-team @lead
`;

test('parseCodeowners skips comments and blank lines, keeps line numbers', () => {
  const rules = parseCodeowners(SAMPLE);
  assert.equal(rules.length, 5);
  assert.deepEqual(rules[0], { pattern: '*.js', owners: ['@js-team'], line: 2 });
  assert.deepEqual(rules[2], { pattern: '/src/auth/', owners: ['@security', '@backend'], line: 4 });
});

test('parseCodeowners skips patterns with no valid owners', () => {
  const rules = parseCodeowners('*.js\nREADME.md not-an-owner\nsrc/ @team # trailing comment\n');
  assert.deepEqual(rules.map((r) => r.pattern), ['src/']);
  assert.deepEqual(rules[0].owners, ['@team']);
});

test('a bare pattern matches the file name anywhere', () => {
  assert.equal(matchCodeownerPattern('*.js', 'app.js'), true);
  assert.equal(matchCodeownerPattern('*.js', 'src/deep/app.js'), true);
  assert.equal(matchCodeownerPattern('*.js', 'src/app.ts'), false);
  assert.equal(matchCodeownerPattern('package.json', 'packages/a/package.json'), true);
});

test('a leading slash anchors to the repo root', () => {
  assert.equal(matchCodeownerPattern('/docs/', 'docs/guide.md'), true);
  assert.equal(matchCodeownerPattern('/docs/', 'other/docs/guide.md'), false);
  assert.equal(matchCodeownerPattern('/README.md', 'README.md'), true);
  assert.equal(matchCodeownerPattern('/README.md', 'docs/README.md'), false);
});

test('a trailing slash matches everything under the directory', () => {
  assert.equal(matchCodeownerPattern('src/auth/', 'src/auth/login.ts'), true);
  assert.equal(matchCodeownerPattern('src/auth/', 'src/auth/deep/token.ts'), true);
  assert.equal(matchCodeownerPattern('src/auth/', 'src/other/x.ts'), false);
});

test('glob wildcards follow gitignore rules', () => {
  assert.equal(matchCodeownerPattern('**/*.test.ts', 'a.test.ts'), true);
  assert.equal(matchCodeownerPattern('**/*.test.ts', 'src/deep/a.test.ts'), true);
  assert.equal(matchCodeownerPattern('src/*.ts', 'src/a.ts'), true);
  assert.equal(matchCodeownerPattern('src/*.ts', 'src/deep/a.ts'), false);
  assert.equal(matchCodeownerPattern('src/?.ts', 'src/a.ts'), true);
  assert.equal(matchCodeownerPattern('src/?.ts', 'src/ab.ts'), false);
  assert.equal(matchCodeownerPattern('src/[ab].ts', 'src/a.ts'), true);
  assert.equal(matchCodeownerPattern('src/[ab].ts', 'src/c.ts'), false);
});

test('the last matching rule wins', () => {
  const rules = parseCodeowners('*.js @js-team\nsrc/*.js @src-team\n');
  assert.deepEqual(ownersForPath(rules, 'src/a.js'), ['@src-team']);
  assert.deepEqual(ownersForPath(rules, 'lib/a.js'), ['@js-team']);
  assert.deepEqual(ownersForPath(rules, 'a.ts'), []);
});

test('analyzeCodeowners reports uncovered files and per-owner counts', () => {
  const rules = parseCodeowners(SAMPLE);
  const report = analyzeCodeowners(
    rules,
    [
      { number: 10, title: 'Fix auth', author: 'alice', files: ['src/auth/login.ts', 'src/auth/login.test.ts', 'notes.txt'] },
      { number: 11, title: 'Docs', author: 'bob', files: ['docs/guide.md'] },
    ],
    { repo: 'o/r', file: '.github/CODEOWNERS' },
  );
  assert.equal(report.totalFiles, 4);
  assert.deepEqual(report.uncoveredFiles, ['notes.txt']);
  assert.equal(report.uncoveredPrs, 1);
  // login.test.ts matches the later **/*.test.ts rule, not /src/auth/.
  assert.deepEqual(report.prs[0].owners, ['@backend', '@qa-team', '@security']);
  assert.deepEqual(report.prs[1].owners, ['@docs-team']);
  const coverage = new Map(report.ownerCoverage.map((o) => [o.owner, o.files]));
  assert.equal(coverage.get('@security'), 1);
  assert.equal(coverage.get('@qa-team'), 1);
  assert.equal(coverage.get('@docs-team'), 1);
  assert.equal(coverage.get('@backend'), 1);
});

test('analyzeCodeowners with no rules marks everything uncovered', () => {
  const report = analyzeCodeowners(
    [],
    [{ number: 1, title: 'Change', author: 'alice', files: ['a.ts', 'b.ts'] }],
    { repo: 'o/r', file: null },
  );
  assert.deepEqual(report.uncoveredFiles, ['a.ts', 'b.ts']);
  assert.equal(report.uncoveredPrs, 1);
  assert.deepEqual(report.ownerCoverage, []);
});

test('markdown names the missing file case and lists uncovered files', () => {
  const report = analyzeCodeowners(
    [],
    [{ number: 1, title: 'Change', author: 'alice', files: ['a.ts'] }],
    { repo: 'o/r', file: null },
  );
  const md = codeownersToMarkdown(report);
  assert.match(md, /No CODEOWNERS file found/);
  assert.match(md, /- `a\.ts`/);
});

test('markdown with a file shows the PR table and owner table', () => {
  const rules = parseCodeowners('*.js @js-team\n');
  const report = analyzeCodeowners(
    rules,
    [{ number: 7, title: 'JS fix', author: 'alice', files: ['app.js', 'README.md'] }],
    { repo: 'o/r', file: 'CODEOWNERS' },
  );
  const md = codeownersToMarkdown(report);
  assert.match(md, /CODEOWNERS file: `CODEOWNERS` \(1 rules\)/);
  assert.match(md, /\| #7 \| JS fix \| 2 \| 1 \| @js-team \|/);
  assert.match(md, /\| @js-team \| 1 \|/);
  assert.match(md, /- `README\.md`/);
});

test('parseCodeowners keeps email owners and still drops bare words', () => {
  const rules = parseCodeowners('*.go docs@example.com\n*.js not-an-owner\nsrc/ @team docs@example.com\n');
  assert.deepEqual(rules.map((r) => r.pattern), ['*.go', 'src/']);
  assert.deepEqual(rules[0].owners, ['docs@example.com']);
  assert.deepEqual(rules[1].owners, ['@team', 'docs@example.com']);
  assert.deepEqual(ownersForPath(rules, 'main.go'), ['docs@example.com']);
});

test('a directory-only pattern does not match a file of the same name', () => {
  assert.equal(matchCodeownerPattern('docs/', 'docs/guide.md'), true);
  assert.equal(matchCodeownerPattern('docs/', 'docs'), false);
  assert.equal(matchCodeownerPattern('docs/', 'src/docs'), false);
  assert.equal(matchCodeownerPattern('src/auth/', 'src/auth'), false);
});

test('a backslash escapes the next character instead of wildcarding it', () => {
  assert.equal(matchCodeownerPattern('\\*.ts', '*.ts'), true);
  assert.equal(matchCodeownerPattern('\\*.ts', 'a.ts'), false);
  assert.equal(matchCodeownerPattern('src/\\?.ts', 'src/?.ts'), true);
  assert.equal(matchCodeownerPattern('src/\\?.ts', 'src/a.ts'), false);
});

test('a negated character class follows gitignore, not regex', () => {
  assert.equal(matchCodeownerPattern('src/[!a].ts', 'src/b.ts'), true);
  assert.equal(matchCodeownerPattern('src/[!a].ts', 'src/a.ts'), false);
  // `[!a]` means "any character except a", so `!` matches too.
  assert.equal(matchCodeownerPattern('src/[!a].ts', 'src/!.ts'), true);
});

test('markdown escapes pipes in PR titles', () => {
  const rules = parseCodeowners('*.js @js-team\n');
  const report = analyzeCodeowners(
    rules,
    [{ number: 7, title: 'Fix | break', author: 'alice', files: ['app.js'] }],
    { repo: 'o/r', file: 'CODEOWNERS' },
  );
  const md = codeownersToMarkdown(report);
  assert.ok(md.includes('| #7 | Fix \\| break | 1 | 0 | @js-team |'));
});

test('fetchCodeownersFile treats non-base64 content as absent with a warning', async () => {
  stubFetch((url) => {
    if (url.includes('/contents/.github/CODEOWNERS')) {
      return json({ content: '%%%', encoding: 'base64' });
    }
    throw new Error(`unexpected URL: ${url}`);
  });
  const warnings: string[] = [];
  console.error = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };
  const gh = new GitHub();
  const found = await fetchCodeownersFile(gh, 'o', 'r');
  assert.equal(found, null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /not valid base64/);
});

test('fetchCodeownersCoverage rejects a non-positive limit', async () => {
  const gh = new GitHub();
  await assert.rejects(() => fetchCodeownersCoverage(gh, 'o', 'r', { limit: 0 }), /Invalid limit: 0/);
});
