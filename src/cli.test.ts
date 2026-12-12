// CLI-level smoke tests: spawn the built CLI (node dist/cli.js) and assert
// exit codes and key output text. No network is involved: every command
// exercised here either prints usage or fails argument validation before
// any API call; the one command that does run (`audit`) is pointed at a
// temp dir with a dead local registry so npm fails fast without leaving
// the machine.
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'cli.js');

// One shared throwaway cwd (no .maintainerkit.json anywhere above it),
// so spawned CLIs never pick up a real repo config.
const SHARED_CWD = mkdtempSync(join(tmpdir(), 'mk-cli-cwd-'));
test.after(() => rmSync(SHARED_CWD, { recursive: true, force: true }));

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GITHUB_TOKEN;
  delete env.GH_TOKEN;
  delete env.MAINTAINER_KIT_CACHE_DIR;
  return { ...env, ...extra };
}

function runCli(
  args: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    cwd: opts.cwd ?? SHARED_CWD,
    env: cleanEnv(opts.env),
  });
}

test('--help exits 0 and lists all commands', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0, r.stderr);
  for (const cmd of ['pr-review', 'triage', 'release-notes', 'audit', 'stale', 'discussions', 'contributors', 'health', 'first-issue', 'doctor', 'config', 'weekly', 'release', 'dashboard', 'review-queue', 'milestone', 'labels', 'achievements', 'leaderboard', 'trends', 'compare', 'response-time', 'codeowners', 'release-ready', 'demo', 'motivate']) {
    assert.ok(r.stdout.includes(cmd), `--help should list ${cmd}`);
  }
  assert.match(r.stdout, /--token/);
  assert.match(r.stdout, /--json/);
  assert.match(r.stdout, /--close/);
});

test('-h is the same as --help', () => {
  const r = runCli(['-h']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('maintainer-kit'));
});

test('no arguments prints usage and exits 0', () => {
  const r = runCli([]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('Usage:'));
});

test('unknown command exits non-zero with a clear message and usage', () => {
  const r = runCli(['frobnicate', 'owner/repo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Unknown command: frobnicate/);
  assert.match(r.stderr, /maintainer-kit pr-review/);
});

test('unknown flag exits non-zero with a clear message', () => {
  const r = runCli(['triage', 'owner/repo', '--bogus']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Unknown flag: --bogus/);
});

test('--help / -h after a command also prints usage and exits 0', () => {
  for (const args of [['audit', '--help'], ['stale', 'owner/repo', '-h'], ['triage', '--help']]) {
    const r = runCli(args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.ok(r.stdout.includes('Usage:'), args.join(' '));
  }
});

test('missing required args fail with a clear message, before any network use', () => {
  const cases: [string[], RegExp][] = [
    [['pr-review'], /pr-review needs <owner\/repo> and <pr-number>/],
    [['pr-review', 'owner/repo'], /pr-review needs <owner\/repo> and <pr-number>/],
    [['triage'], /triage needs <owner\/repo>/],
    [['release-notes'], /release-notes needs <owner\/repo>/],
    [['stale'], /stale needs <owner\/repo>/],
    [['contributors'], /contributors needs <owner\/repo>/],
    [['trends'], /trends needs <owner\/repo>/],
    [['trends', 'owner/repo', 'extra'], /trends takes exactly <owner\/repo>/],
    [['compare'], /compare needs two repos/],
    [['compare', 'owner/repo'], /compare needs two repos/],
    [['compare', 'owner/repo', 'owner/other', 'extra'], /compare takes exactly two/],
    [['response-time'], /response-time needs <owner\/repo>/],
    [['response-time', 'owner/repo', 'extra'], /response-time takes exactly <owner\/repo>/],
    [['codeowners'], /codeowners needs <owner\/repo>/],
    [['codeowners', 'owner/repo', 'extra'], /codeowners takes exactly <owner\/repo>/],
    [['release-ready'], /release-ready needs <owner\/repo>/],
    [['release-ready', 'owner/repo', 'extra'], /release-ready takes exactly <owner\/repo>/],
  ];
  for (const [args, pattern] of cases) {
    const r = runCli(args);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.match(r.stderr, pattern, args.join(' '));
  }
});

test('invalid repo slug fails with a clear message', () => {
  for (const slug of ['not-a-slug', 'a/b/c', '']) {
    const r = runCli(['triage', slug]);
    assert.notEqual(r.status, 0, `slug ${JSON.stringify(slug)} should fail`);
    assert.match(r.stderr, /Not a repo slug or GitHub URL/, slug);
  }
});

test('compare validates both repo slugs and rejects the same repo twice', () => {
  const bad = runCli(['compare', 'not-a-slug', 'owner/repo']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Not a repo slug or GitHub URL/);

  const badSecond = runCli(['compare', 'owner/repo', 'also/bad/extra']);
  assert.notEqual(badSecond.status, 0);
  assert.match(badSecond.stderr, /Not a repo slug or GitHub URL/);

  const same = runCli(['compare', 'owner/repo', 'owner/repo']);
  assert.notEqual(same.status, 0);
  assert.match(same.stderr, /compare needs two different repos/);

  // The same repo as a slug and as a URL is still the same repo.
  const sameUrl = runCli(['compare', 'owner/repo', 'https://github.com/owner/repo']);
  assert.notEqual(sameUrl.status, 0);
  assert.match(sameUrl.stderr, /compare needs two different repos/);
});

test('an invalid --weeks value fails with a clear message', () => {
  for (const value of ['abc', '0', '-1', '1.5']) {
    const r = runCli(['trends', 'owner/repo', '--weeks', value]);
    assert.notEqual(r.status, 0, `--weeks ${value} should fail`);
    assert.match(r.stderr, /Invalid value for --weeks/, value);
  }
  const tooBig = runCli(['trends', 'owner/repo', '--weeks', '53']);
  assert.notEqual(tooBig.status, 0);
  assert.match(tooBig.stderr, /Invalid value for --weeks: "53". Expected 1-52/);
});

test('invalid --days and --sla-hours values fail with a clear message', () => {
  for (const [flag, value] of [['--days', 'abc'], ['--days', '0'], ['--sla-hours', 'abc'], ['--sla-hours', '0']] as const) {
    const r = runCli(['response-time', 'owner/repo', flag, value]);
    assert.notEqual(r.status, 0, `${flag} ${value} should fail`);
    assert.match(r.stderr, new RegExp(`Invalid value for ${flag}`), `${flag} ${value}`);
  }
});

test('invalid PR number fails with a clear message', () => {
  const r = runCli(['pr-review', 'owner/repo', 'not-a-number']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Not a PR number: not-a-number/);

  const float = runCli(['pr-review', 'owner/repo', '1.5']);
  assert.notEqual(float.status, 0);
  assert.match(float.stderr, /Not a PR number: 1\.5/);

  for (const bad of ['0', '-1']) {
    const n = runCli(['pr-review', 'owner/repo', bad]);
    assert.notEqual(n.status, 0, `PR number ${bad} should fail`);
    assert.match(n.stderr, new RegExp(`Not a PR number: ${bad.replace('-', '\\-')}`), bad);
  }
});

test('extra positional arguments are rejected', () => {
  const cases: [string[], RegExp][] = [
    [['triage', 'owner/repo', 'extra'], /triage takes exactly <owner\/repo>/],
    [['stale', 'owner/repo', 'extra'], /stale takes exactly <owner\/repo>/],
    [['contributors', 'owner/repo', 'extra'], /contributors takes exactly <owner\/repo>/],
    [['release-notes', 'owner/repo', 'extra'], /release-notes takes exactly <owner\/repo>/],
    [['pr-review', 'owner/repo', '1', 'extra'], /pr-review takes exactly <owner\/repo> and <pr-number>/],
    [['audit', 'extra'], /audit takes no positional arguments/],
  ];
  for (const [args, pattern] of cases) {
    const r = runCli(args);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.match(r.stderr, pattern, args.join(' '));
  }
});

test('a flag without a value fails instead of swallowing the next flag', () => {
  for (const args of [
    ['triage', 'owner/repo', '--token'],
    ['triage', 'owner/repo', '--token', '--json'],
    ['release-notes', 'owner/repo', '--since'],
    ['audit', '--dir'],
  ]) {
    const r = runCli(args);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.match(r.stderr, /Missing value for --(token|since|dir)/, args.join(' '));
  }
});

test('an invalid --days value fails with a clear message', () => {
  for (const value of ['abc', '-1', '1.5']) {
    const r = runCli(['stale', 'owner/repo', '--days-issue', value]);
    assert.notEqual(r.status, 0, `--days-issue ${value} should fail`);
    assert.match(r.stderr, new RegExp(`Invalid value for --days-issue: "${value.replace('.', '\\.')}"`), value);
  }
});

test('an invalid --seed value fails with a clear message', () => {
  for (const value of ['abc', '-1', '1.5']) {
    const r = runCli(['motivate', '--seed', value]);
    assert.notEqual(r.status, 0, `--seed ${value} should fail`);
    assert.match(r.stderr, new RegExp(`Invalid value for --seed: "${value.replace('.', '\\.')}"`), value);
  }
  const ok = runCli(['motivate', '--seed', '0']);
  assert.equal(ok.status, 0, ok.stderr);
});

test('triage --apply without a token fails fast, before any API work', () => {
  const r = runCli(['triage', 'owner/repo', '--apply']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--apply needs a GitHub token/);
});

test('stale --close --apply without a token fails fast, before any API work', () => {
  const r = runCli(['stale', 'owner/repo', '--close', '--apply']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /stale --close --apply needs a GitHub token/);
});

test('an invalid --since date for contributors fails before any API work', () => {
  const r = runCli(['contributors', 'owner/repo', '--since', 'not-a-date']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Invalid --since date: "not-a-date"/);
});

test('a token pasted as an argument is redacted from the error output', () => {
  // A classic PAT quoted back by the slug error must not leak.
  const fakeClassic = `ghp_${'A'.repeat(36)}`;
  const r = runCli(['triage', fakeClassic]);
  assert.notEqual(r.status, 0);
  assert.ok(!r.stderr.includes(fakeClassic), 'classic token leaked into stderr');
  assert.match(r.stderr, /\[REDACTED\]/);

  const fakeFineGrained = `github_pat_${'B'.repeat(40)}`;
  const r2 = runCli(['triage', fakeFineGrained]);
  assert.notEqual(r2.status, 0);
  assert.ok(!r2.stderr.includes(fakeFineGrained), 'fine-grained token leaked into stderr');
  assert.match(r2.stderr, /\[REDACTED\]/);
});

test('unknown flag and unknown command errors carry a hint to --help', () => {
  const flag = runCli(['triage', 'owner/repo', '--bogus']);
  assert.match(flag.stderr, /Unknown flag: --bogus/);
  assert.match(flag.stderr, /Run maintainer-kit --help/);

  const cmd = runCli(['frobnicate']);
  assert.match(cmd.stderr, /Unknown command: frobnicate/);
  assert.match(cmd.stderr, /Run maintainer-kit --help/);
});

test('audit --dir validation fails clearly for a missing dir, a file, or no package.json', () => {
  const missing = runCli(['audit', '--dir', '/nonexistent-dir-xyz']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /audit: directory not found/);

  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-audit-val-'));
  try {
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, 'x');
    const notDir = runCli(['audit', '--dir', file]);
    assert.notEqual(notDir.status, 0);
    assert.match(notDir.stderr, /audit: not a directory/);

    const noPkg = runCli(['audit', '--dir', dir]);
    assert.notEqual(noPkg.status, 0);
    assert.match(noPkg.stderr, /audit: no package\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('audit on a temp dir exits 0 with a Markdown summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-audit-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 't', version: '1.0.0' }));
    // Dead local registry: npm fails fast (connection refused) instead of
    // reaching the real registry; auditDirectory treats that as empty data.
    const r = runCli(['audit', '--dir', dir], {
      cwd: dir,
      env: { npm_config_registry: 'http://127.0.0.1:9/' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Dependency audit/);
    assert.match(r.stdout, /Vulnerabilities: 0 total/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('audit --json prints parseable JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-audit-json-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 't', version: '1.0.0' }));
    const r = runCli(['audit', '--dir', dir, '--json'], {
      cwd: dir,
      env: { npm_config_registry: 'http://127.0.0.1:9/' },
    });
    assert.equal(r.status, 0, r.stderr);
    const parsed = JSON.parse(r.stdout) as { dir: string; audit: { total: number } };
    assert.equal(parsed.dir, dir);
    assert.equal(parsed.audit.total, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('audit on a dir without node_modules reports licenses unavailable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-audit-nolic-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 't', version: '1.0.0' }));
    const r = runCli(['audit', '--dir', dir], {
      cwd: dir,
      env: { npm_config_registry: 'http://127.0.0.1:9/' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Licenses unavailable \(run npm install\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--help lists the new health and first-issue commands', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /health <owner\/repo>/);
  assert.match(r.stdout, /first-issue <owner\/repo>/);
  assert.match(r.stdout, /--comment/);
  assert.match(r.stdout, /--close-duplicates/);
  assert.match(r.stdout, /--write <file>/);
  assert.match(r.stdout, /MAINTAINER_KIT_CACHE_TTL_MS/);
});

test('--dry-run wins over --apply: a dry run never writes', async () => {
  // Unit-level (no network): the write decision is a pure function of the
  // two flags. The CLI test below used to assert this over the live API
  // and flaked on GitHub rate limits; the subprocess path is covered by
  // the --apply-without-token test instead.
  const { resolveWriteMode } = await import('./cli.js');
  assert.equal(resolveWriteMode(false, false), false);
  assert.equal(resolveWriteMode(true, false), true);
  assert.equal(resolveWriteMode(false, true), false);
  assert.equal(resolveWriteMode(true, true), false);
});

test('pr-review --comment without a token fails fast with a clear error', () => {
  const r = runCli(['pr-review', 'mq050831/maintainer-kit', '1', '--comment']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--comment requires a GitHub token/);
});

test('release-notes --write without --version fails before any network call', () => {
  const r = runCli(['release-notes', 'mq050831/maintainer-kit', '--write', 'CHANGELOG.md']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--write needs --version/);
});

test('first-issue --limit rejects non-positive values', () => {
  const r = runCli(['first-issue', 'mq050831/maintainer-kit', '--limit', '0']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Invalid value for --limit/);
});

test('audit warns instead of silently reporting zero when the registry is unreachable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-audit-warn-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 't', version: '1.0.0' }));
    const r = runCli(['audit', '--dir', dir], {
      cwd: dir,
      env: { npm_config_registry: 'http://127.0.0.1:9/' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /registry unreachable/);
    assert.doesNotMatch(r.stdout, /Clean: no vulnerabilities/, 'a failed audit must not claim to be clean');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--help lists the new doctor, config init, weekly, and release commands', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /doctor \[--json\]/);
  assert.match(r.stdout, /config init \[--force\]/);
  assert.match(r.stdout, /weekly <owner\/repo>/);
  assert.match(r.stdout, /release <owner\/repo>/);
  assert.match(r.stdout, /--force/);
  assert.match(r.stdout, /--dry-run/);
});

test('doctor exits 0 with a checklist (no token, no config in the temp cwd)', () => {
  const r = runCli(['doctor']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /# Doctor: setup check/);
  assert.match(r.stdout, /no token \(public data only, 60 req\/h\)/);
  assert.match(r.stdout, /no config file, using defaults/);
  assert.match(r.stdout, /Node v\d+\.\d+\.\d+/);
  assert.match(r.stdout, /Generated by maintainer-kit/);
});

test('doctor --json prints parseable JSON with four checks', () => {
  const r = runCli(['doctor', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as { ok: boolean; checks: { name: string; status: string }[] };
  assert.equal(parsed.checks.length, 4);
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.checks.map((c) => c.name),
    ['GitHub token', 'Config file', 'Node.js and npm', 'Cache directory'],
  );
});

test('doctor rejects extra positional arguments', () => {
  const r = runCli(['doctor', 'extra']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /doctor takes no positional arguments/);
});

test('config init creates a commented .maintainerkit.json in the cwd', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-config-init-'));
  try {
    const r = runCli(['config', 'init'], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Created .*\.maintainerkit\.json/);
    const content = readFileSync(join(dir, '.maintainerkit.json'), 'utf8');
    const parsed = JSON.parse(content) as { staleDaysIssue: number; _comment: Record<string, string> };
    assert.equal(parsed.staleDaysIssue, 30);
    assert.equal(typeof parsed._comment.staleDaysIssue, 'string');

    // A second init refuses without --force and leaves the file alone.
    const again = runCli(['config', 'init'], { cwd: dir });
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /already exists/);
    assert.match(again.stderr, /--force/);
    assert.equal(readFileSync(join(dir, '.maintainerkit.json'), 'utf8'), content);

    // --force overwrites.
    const forced = runCli(['config', 'init', '--force'], { cwd: dir });
    assert.equal(forced.status, 0, forced.stderr);
    assert.match(forced.stdout, /Created .*\.maintainerkit\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config init --json prints the created path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-config-init-json-'));
  try {
    const r = runCli(['config', 'init', '--json'], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    const parsed = JSON.parse(r.stdout) as { path: string; created: boolean };
    assert.equal(parsed.created, true);
    assert.equal(parsed.path, join(dir, '.maintainerkit.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config without a subcommand, or with an unknown one, fails clearly', () => {
  const bare = runCli(['config']);
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /config needs a subcommand/);

  const bogus = runCli(['config', 'frobnicate']);
  assert.notEqual(bogus.status, 0);
  assert.match(bogus.stderr, /Unknown config subcommand: frobnicate/);

  const extra = runCli(['config', 'init', 'extra']);
  assert.notEqual(extra.status, 0);
  assert.match(extra.stderr, /config init takes no positional arguments/);
});

test('weekly and release validate arguments before any network use', () => {
  const cases: [string[], RegExp][] = [
    [['weekly'], /weekly needs <owner\/repo>/],
    [['weekly', 'owner/repo', 'extra'], /weekly takes exactly <owner\/repo>/],
    [['release'], /release needs <owner\/repo>/],
    [['release', 'owner/repo', 'extra'], /release takes exactly <owner\/repo>/],
  ];
  for (const [args, pattern] of cases) {
    const r = runCli(args);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.match(r.stderr, pattern, args.join(' '));
  }
});

test('release without --version fails before any network call', () => {
  const r = runCli(['release', 'owner/repo']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /release needs --version <vX\.Y\.Z>/);
});

test('release --apply without a token fails fast, before any API work', () => {
  const r = runCli(['release', 'owner/repo', '--version', 'v0.2.0', '--apply']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--apply needs a GitHub token/);
});

test('--version exits 0 and prints the version plus a tip', () => {
  const r = runCli(['--version']);
  assert.equal(r.status, 0, r.stderr);
  const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')) as { version: string };
  assert.match(r.stdout, new RegExp(`maintainer-kit ${pkg.version.replace(/\./g, '\\.')}`));
  assert.match(r.stdout, /Tip: .+/);
});

test('motivate exits 0 with one line; --seed is deterministic', () => {
  const a = runCli(['motivate']);
  assert.equal(a.status, 0, a.stderr);
  assert.ok(a.stdout.trim().length > 10);
  const b = runCli(['motivate', '--seed', '42']);
  const c = runCli(['motivate', '--seed', '42']);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(b.stdout, c.stdout);
  assert.ok(b.stdout.trim().length > 10);
});

test('motivate --seed rejects a non-numeric value instead of silently using seed 0', () => {
  const r = runCli(['motivate', '--seed', 'abc']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Invalid value for --seed: "abc"/);
});

test('demo runs offline: bare demo prints help, subcommands render fixture output', () => {
  const help = runCli(['demo']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Demo mode/);
  for (const [args, pattern] of [
    [['demo', 'health'], /Repo health/],
    [['demo', 'triage'], /Triage/],
    [['demo', 'release-notes'], /v0\.4\.0/],
    [['demo', 'stale'], /Stale/],
    [['demo', 'contributors'], /Contributors/],
    [['demo', 'first-issue'], /first-issue|No first-issue/],
    [['demo', 'audit'], /Dependency audit/],
    [['demo', 'weekly'], /Weekly digest/],
    [['demo', 'labels'], /Label/],
    [['demo', 'achievements'], /Achievements|No achievements/],
    [['demo', 'leaderboard'], /Leaderboard|No activity/],
    [['demo', 'pr-review'], /Maintainer review/],
  ] as const) {
    const r = runCli([...args]);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stdout, pattern, args.join(' '));
  }
});

test('demo --json matches the live commands JSON shape', () => {
  for (const [args, keys] of [
    [['demo', 'contributors', '--json'], ['repo', 'since', 'window', 'contributors']],
    [['demo', 'achievements', '--json'], ['repo', 'since', 'achievements']],
    [['demo', 'leaderboard', '--json'], ['repo', 'since', 'window', 'leaderboard']],
  ] as const) {
    const r = runCli([...args]);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    const parsed = JSON.parse(r.stdout) as Record<string, unknown>;
    for (const key of keys) assert.ok(key in parsed, `${args.join(' ')} JSON is missing ${key}`);
  }
});

test('demo triage --json carries closedAsDuplicate like the live command', () => {
  const r = runCli(['demo', 'triage', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as { results: Record<string, unknown>[] };
  assert.ok(parsed.results.length > 0);
  for (const item of parsed.results) assert.ok('closedAsDuplicate' in item);
});

test('demo dashboard --out writes a self-contained HTML file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-demo-dash-'));
  try {
    const outFile = join(dir, 'sub', 'dashboard.html');
    const r = runCli(['demo', 'dashboard', '--out', outFile]);
    assert.equal(r.status, 0, r.stderr);
    const html = readFileSync(outFile, 'utf8');
    assert.match(html, /<!DOCTYPE html>/);
    assert.match(html, /demo\/maintainer-kit/);
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(html.replace(/http:\/\/www\.w3\.org/g, '')), 'dashboard must not load external resources');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('demo unknown subcommand and demo pr-review for a missing PR fail clearly', () => {
  const r = runCli(['demo', 'nonsense']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Unknown demo command/);
  const r2 = runCli(['demo', 'pr-review', '999']);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /No demo PR #999/);
});

test('demo --apply is refused for write-capable subcommands', () => {
  const r = runCli(['demo', 'labels', '--apply']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /read-only/);
});

test('new commands fail fast on bad arguments, before any network use', () => {
  const cases: [string[], RegExp][] = [
    [['dashboard'], /dashboard needs <owner\/repo>/],
    [['dashboard', 'not-a-slug'], /Not a repo slug/],
    [['review-queue'], /review-queue needs <owner\/repo>/],
    [['milestone'], /milestone needs <owner\/repo>/],
    [['labels'], /labels needs <owner\/repo>/],
    [['achievements'], /achievements needs <owner\/repo>/],
    [['leaderboard'], /leaderboard needs <owner\/repo>/],
    [['discussions'], /discussions needs <owner\/repo>/],
    [['discussions', 'a/b', 'extra'], /discussions takes exactly/],
    [['labels', 'owner/repo', '--apply'], /--apply needs a GitHub token/],
  ];
  for (const [args, pattern] of cases) {
    const r = runCli(args);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.match(r.stderr, pattern, args.join(' '));
  }
});

test('--help lists the new deps and insights commands', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /deps \[--dir <path>\]/);
  assert.match(r.stdout, /insights <owner\/repo>/);
  assert.match(r.stdout, /--dir <path>/);
  assert.match(r.stdout, /--since <value>/);
});

test('deps and insights validate arguments before any network use', () => {
  const cases: [string[], RegExp][] = [
    [['deps', 'extra'], /deps takes no positional arguments/],
    [['insights'], /insights needs <owner\/repo>/],
    [['insights', 'owner/repo', 'extra'], /insights takes exactly <owner\/repo>/],
    [['insights', 'not-a-slug'], /Not a repo slug/],
    [['insights', 'owner/repo', '--since', 'not-a-date'], /Invalid --since date: "not-a-date"/],
  ];
  for (const [args, pattern] of cases) {
    const r = runCli(args);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.match(r.stderr, pattern, args.join(' '));
  }
});

test('deps fails clearly in a directory without a package.json', () => {
  // SHARED_CWD has no package.json.
  const r = runCli(['deps']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /deps: no package\.json/);
});

test('deps on a temp dir with a dead registry exits 0 and warns it is incomplete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-deps-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 't',
      version: '1.0.0',
      dependencies: { leftpad: '^1.0.0' },
    }));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({
      packages: { '': {}, 'node_modules/leftpad': { version: '1.3.0' } },
    }));
    const r = runCli(['deps', '--dir', dir], {
      cwd: dir,
      env: { MAINTAINER_KIT_NPM_REGISTRY: 'http://127.0.0.1:9/' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Dependency freshness/);
    assert.match(r.stdout, /leftpad/);
    assert.match(r.stdout, /registry unreachable/);
    assert.match(r.stdout, /incomplete, not a clean bill of health/);
    assert.match(r.stdout, /Freshness score: n\/a/);
    assert.doesNotMatch(r.stdout, /All direct dependencies are up to date/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deps --json prints parseable JSON with the report fields', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-deps-json-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 't',
      version: '1.0.0',
      dependencies: { leftpad: '^1.0.0' },
    }));
    const r = runCli(['deps', '--dir', dir, '--json'], {
      cwd: dir,
      env: { MAINTAINER_KIT_NPM_REGISTRY: 'http://127.0.0.1:9/' },
    });
    assert.equal(r.status, 0, r.stderr);
    const parsed = JSON.parse(r.stdout) as {
      dir: string; total: number; registryReachable: boolean; score: number | null;
      dependencies: { name: string; status: string }[];
    };
    assert.equal(parsed.dir, dir);
    assert.equal(parsed.total, 1);
    assert.equal(parsed.registryReachable, false);
    assert.equal(parsed.score, null);
    assert.equal(parsed.dependencies[0].name, 'leftpad');
    assert.equal(parsed.dependencies[0].status, 'unknown');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('demo triage --close-duplicates shows what would close (read-only)', () => {
  const plain = runCli(['demo', 'triage']);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!plain.stdout.includes('Would close as a duplicate'), 'plain demo triage shows no close line');
  const r = runCli(['demo', 'triage', '--close-duplicates']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Would close as a duplicate of #45/);
  assert.match(r.stdout, /demo is read-only: nothing was closed/);
});

test('demo stale --close shows the close plan as a dry run', () => {
  const r = runCli(['demo', 'stale', '--close']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Stale close \(dry run\)/);
  assert.match(r.stdout, /Would close/);
  assert.match(r.stdout, /#48/);
  assert.match(r.stdout, /Demo is read-only/);
  const plain = runCli(['demo', 'stale']);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!plain.stdout.includes('Stale close (dry run)'), 'plain demo stale shows the report, not the close plan');
});

test('demo refuses write flags with the read-only error', () => {
  for (const [args, pattern] of [
    [['demo', 'stale', '--apply'], /demo stale is read-only/],
    [['demo', 'stale', '--close', '--apply'], /demo stale is read-only/],
    [['demo', 'pr-review', '--comment'], /demo pr-review is read-only/],
    [['demo', 'release-notes', '--write', 'CHANGELOG.md'], /demo release-notes is read-only/],
  ] as const) {
    const r = runCli([...args]);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, pattern, args.join(' '));
  }
});

test('demo discussions renders the fixture classification', () => {
  const r = runCli(['demo', 'discussions']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /# Discussions: demo\/maintainer-kit/);
  assert.match(r.stdout, /Total discussions: 5/);
  assert.match(r.stdout, /Answerable: 3/);
  assert.match(r.stdout, /Answered: 1/);
  assert.match(r.stdout, /Unanswered: 2/);
  assert.match(r.stdout, /Stale unanswered \(no update in 30 days\): 1/);
  assert.match(r.stdout, /\| 4 \| Why does triage ignore my custom labels\? \| Q&A \| 1 \| 2026-10-20 \| stale \|/);
  assert.match(r.stdout, /\| 1 \| How do I configure stale thresholds\? \| Q&A \| 2 \| 2026-11-29 \| waiting \|/);
  const limited = runCli(['demo', 'discussions', '--limit', '1']);
  assert.equal(limited.status, 0, limited.stderr);
  assert.match(limited.stdout, /showing the 1 most recently updated/);
  const json = runCli(['demo', 'discussions', '--json']);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout) as { total: number; unanswered: unknown[]; stale: unknown[] };
  assert.equal(parsed.total, 5);
  assert.equal(parsed.unanswered.length, 2);
  assert.equal(parsed.stale.length, 1);
});

test('--help lists the seven AI commands', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0, r.stderr);
  for (const cmd of ['ai-review', 'ask', 'benchmark', 'ci init', 'mcp', 'semantic-triage', 'studio']) {
    assert.ok(r.stdout.includes(`maintainer-kit ${cmd}`), `--help should list ${cmd}`);
  }
  assert.match(r.stdout, /--budget <n>/);
  assert.match(r.stdout, /--port <n>/);
});

test('benchmark runs offline and --json has four compression rows', () => {
  const text = runCli(['benchmark']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /# Offline ablation benchmark/);
  const r = runCli(['benchmark', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout) as {
    compression: { scenario: string }[];
    redaction: { total: number };
    routing: { total: number };
  };
  assert.equal(parsed.compression.length, 4);
  for (const row of parsed.compression) {
    assert.ok(text.stdout.includes(row.scenario), `benchmark text should name ${row.scenario}`);
  }
});

test('demo release-ready names blocker 49 offline', () => {
  const r = runCli(['demo', 'release-ready']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /not ready to release/);
  assert.match(r.stdout, /#49/);
});

test('demo ask routes the Chinese release query to release-ready', () => {
  const r = runCli(['demo', 'ask', '能不能发版 v0.4.0？检查阻塞项和 CODEOWNERS']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /release-ready/);
  assert.match(r.stdout, /#49/);
  const empty = runCli(['demo', 'ask']);
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr, /demo ask needs a query/);
});

test('ci init writes the read-only workflow in the cwd and refuses a second run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-cli-ci-init-'));
  try {
    const r = runCli(['ci', 'init'], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    const workflow = join(dir, '.github', 'workflows', 'maintainer-kit.yml');
    const content = readFileSync(workflow, 'utf8');
    assert.match(content, /name: maintainer-kit/);
    assert.match(content, /contents: read/);
    assert.ok(!/: write/.test(content), 'workflow must not request write permissions');
    const again = runCli(['ci', 'init'], { cwd: dir });
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /already exists/);
    const forced = runCli(['ci', 'init', '--force', '--json'], { cwd: dir });
    assert.equal(forced.status, 0, forced.stderr);
    const parsed = JSON.parse(forced.stdout) as { path: string; written: boolean };
    assert.equal(parsed.path, workflow);
    assert.equal(parsed.written, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
