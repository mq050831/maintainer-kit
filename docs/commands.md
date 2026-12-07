# Command reference

All commands print Markdown by default. Pass `--json` to any command for
machine-readable JSON instead. Public repos need no token; set
`GITHUB_TOKEN` (or `--token <token>`) for private repos and a higher
rate limit.

Global flags:

| Flag | Meaning |
| --- | --- |
| `--token <token>` | GitHub token (or `GITHUB_TOKEN` env). Read-only unless `--apply`. |
| `--json` | Print machine-readable JSON instead of Markdown. |
| `--help`, `-h` | Show usage. |

## `pr-review <owner/repo> <pr-number>`

Summarize a pull request diff: files changed, risk areas, test gaps, and
suggested reviewers from recent committers on the touched files.

```sh
maintainer-kit pr-review microsoft/vscode 352415
maintainer-kit pr-review facebook/react 32700 --json
```

Risk is rule-based and transparent: security-sensitive paths (`auth`,
`token`, `crypto`, … — see `riskPaths` in
[configuration](configuration.md)), migrations, lockfiles, CI workflows,
diff size, missing tests, and missing PR descriptions are each flagged
with a level (`low`/`medium`/`high`). Suggested reviewers come from the
last five committers on each touched file (up to five files), excluding
the PR author. Generated files (see `generatedFilePatterns`) are excluded
from risk scoring.

## `triage <owner/repo> [--apply] [--dry-run]`

Label and prioritize open issues from title/body keywords, in severity
order: security → P0, crash/data loss → P0, bug → P1, performance → P1,
feature → P2, docs/question → P3. Anything unmatched gets
`triage-needed` at P2 for a human to look at. Custom keyword → label
rules from `.maintainerkit.json` (`triageLabels`) are added on top of the
built-in rules. Near-duplicate titles are flagged so you can close dupes
instead of triaging them twice.

```sh
maintainer-kit triage mq050831/maintainer-kit            # dry run: shows what would change
maintainer-kit triage mq050831/maintainer-kit --dry-run  # same, explicit
maintainer-kit triage mq050831/maintainer-kit --apply    # writes labels back to GitHub
```

`--dry-run` (the default behaviour) prints the labels and priority each
issue *would* get, without touching GitHub. `--apply` writes the labels
(including `priority:P0`…`P3`) via the GitHub API and needs a token with
repo scope. `--apply --dry-run` previews the exact changes `--apply`
would make.

## `release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog]`

Group merged PRs since a tag into Features / Bug fixes / Documentation /
Other, ready to paste into a GitHub release.

```sh
maintainer-kit release-notes facebook/react --since v19.2.0 --version v19.2.1
maintainer-kit release-notes mq050831/maintainer-kit --since v0.1.0 --version v0.2.0 --changelog
```

Grouping is by PR label (`enhancement`/`feature`, `bug`/`fix`,
`documentation`/`docs`); unlabelled PRs go under Other. The output also
includes:

- **Breaking changes** — PRs with the `breaking-change` label, a
  conventional-commit `!` marker (`feat!: …`, `fix!: …`), or a
  `BREAKING CHANGE` note in the title or body. They stay in their normal
  group as well.
- **Contributors** — every unique PR author, in order of first
  appearance. Authors who have never contributed before are called out
  as first-time contributors (the CLI fetches the previous-contributor
  set from the GitHub API; without it, no one is marked first-time).
- **Compare link** — `https://github.com/<owner>/<repo>/compare/<since>...<version>`
  when `--since` is given and `--version` is a real version (not the
  `Unreleased` / `Since <tag>` placeholder).

`--changelog` renders a Keep-a-Changelog-style section instead of release
notes Markdown: `## [vX.Y.Z] - YYYY-MM-DD` with breaking changes first,
then `Added` / `Fixed` / `Changed` subsections and a contributors list.
Paste it at the top of `CHANGELOG.md` (under the `## [Unreleased]`
section, if you keep one).

## `audit [--dir <path>]`

Run `npm audit` and `npm outdated` in `--dir` (default: current
directory) and summarize. Fully offline — all data comes from local npm
commands and local files.

```sh
maintainer-kit audit
maintainer-kit audit --dir ../some-other-project --json
```

The report includes:

- Vulnerability counts by severity (critical / high / moderate / low).
- **CVE-level detail** for each vulnerability: advisory title and URL,
  affected version range, and whether a fix is available. Transitive
  vulnerabilities (where `npm audit` only names the package) are marked
  as such.
- **Fix suggestions** — e.g. `update lodash to >=4.17.21`. Major-version
  bumps are flagged so you can check for breaking changes first. When no
  fix exists, the report says so.
- Major vs. minor updates from `npm outdated`.
- **License summary** — counts by license read from
  `node_modules/*/package.json` (no network), with non-permissive
  licenses (GPL/AGPL/LGPL/SSPL, …) flagged as a warning. If
  `node_modules` is absent, the report says
  "licenses unavailable (run npm install)".

## `stale <owner/repo> [--days-issue <n>] [--days-pr <n>] [--json]`

Find open issues and PRs that have gone quiet: no update for
`staleDaysIssue` days (issues) or `staleDaysPR` days (PRs), from
`.maintainerkit.json` (defaults: 30 / 14). Items carrying an exempt label
(defaults: `pinned`, `wontfix`, `blocked`) are skipped. Results are
sorted most-stale first.

```sh
maintainer-kit stale mq050831/maintainer-kit
maintainer-kit stale mq050831/maintainer-kit --json
maintainer-kit stale mq050831/maintainer-kit --days-issue 90 --days-pr 30
```

Read-only: it prints a report and never writes to the repo.

## `contributors <owner/repo> [--since <date>]`

Summarize contributors from commit history: who committed, how many
commits each, and the date range of their activity. Commits from an email
not linked to a GitHub account fall back to the commit author name.

```sh
maintainer-kit contributors mq050831/maintainer-kit
maintainer-kit contributors facebook/react --since 2026-01-01
maintainer-kit contributors mq050831/maintainer-kit --json
```

`--since` takes an ISO date (`YYYY-MM-DD`); only commits on or after
that date count. Output is a ranked table (most commits first).
