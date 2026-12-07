# Contributing to maintainer-kit

Thanks for helping out. maintainer-kit is deliberately small: a
dependency-free TypeScript CLI that a maintainer can read in one sitting.
Keep it that way.

## Develop

Requires Node.js 22 or later.

```sh
git clone https://github.com/mq050831/maintainer-kit.git
cd maintainer-kit
npm install
npm run build   # tsc, outputs to dist/
npm test        # node:test, no network — 245 tests
```

Run the CLI from source with `node dist/cli.js <command>` (or
`npm start -- <command>`), or `npm link` for a global `maintainer-kit`.

## Code style

- **Zero runtime dependencies.** Only Node's built-ins (`node:fs`,
  `node:child_process`, built-in `fetch`) and the `typescript` dev
  dependency. If a feature seems to need a library, it probably needs a
  smaller design instead.
- **ESM TypeScript**, strict mode. `import … from './foo.js'` — note the
  `.js` extension on relative imports, even though the source is `.ts`.
- **Pure functions where possible.** The GitHub API wrapper
  (`src/github.ts`) is the only place that talks to the network; the
  audit runner (`src/audit.ts`) is the only place that shells out.
  Everything else — grouping, risk rules, triage, stale detection —
  is a pure function with an offline unit test.
- **No stubs, no placeholders.** If a behaviour can't be implemented
  yet, leave it out and say so in the PR; don't ship a function that
  pretends to work.
- **Read-only by default.** A command that writes to GitHub must be
  gated behind an explicit flag (`--apply`), print what it would do
  under `--dry-run`, and need a token.

## How to add a command

1. Add the pure logic in a new `src/<command>.ts` (or extend an existing
   module) with an exported `…ToMarkdown` renderer.
2. Add offline tests in `src/<command>.test.ts` (or the nearest existing
   test file) using fixtures, not the network.
3. Wire it in `src/cli.ts`: parse flags in `parseFlags`, add a
   `cmd<Command>` handler, and update the `USAGE` string. Keep `--json`
   output working — every command prints Markdown by default and JSON
   with `--json`.
4. Document it in `docs/commands.md` and update the README's command
   table.
5. Run `npm run build && npm test` and make sure both are green before
   opening the PR.

## Live read-only checks

The unit tests never touch the network, but before a release it's worth
running the real commands against a public repo (no token needed):

```sh
node dist/cli.js pr-review microsoft/vscode 352415
node dist/cli.js release-notes facebook/react --since v19.2.0 --version v19.2.1
node dist/cli.js audit --dir .
```

These are read-only. Never run `--apply` against a repo you don't own,
and never paste a token into a command line in a shared terminal.

## Release process

1. Bump `version` in `package.json`.
2. Create or update `CHANGELOG.md` — generate the section with
   `node dist/cli.js release-notes mq050831/maintainer-kit --since <prev-tag> --version v<X.Y.Z> --changelog`
   and paste it at the top. (There is no `CHANGELOG.md` in the repo yet;
   the first release creates it.)
3. Commit, tag `v<X.Y.Z>`, and push the tag:
   `git tag v0.2.0 && git push origin v0.2.0`.
4. Verify the tag build passes in CI (`.github/workflows/maintainer.yml`
   runs the tool against its own PRs and issues).
