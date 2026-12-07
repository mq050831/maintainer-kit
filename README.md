# maintainer-kit

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node-%3E%3D%2022-brightgreen.svg)](https://nodejs.org/)

A small, dependency-free CLI that automates the jobs open-source
maintainers repeat every week: reviewing pull requests, triaging issues,
writing release notes, auditing dependencies, spotting stale work, and
thanking contributors.

## Why this exists

Maintaining a popular open-source project is mostly triage, not coding.
Every morning there is a queue: new PRs to review, issues to label and
prioritize, a release to write up, dependencies to audit, stale threads
to close, and contributors to recognize. Each job is small; together
they eat the day — and the longer they wait, the more the project feels
abandoned to its users.

maintainer-kit turns that queue into a few commands. It is deliberately
boring: rule-based, transparent, and read-only by default. Every
decision it makes can be explained in one line ("this PR touches an
auth path", "this issue mentions data loss, so it's P0"), and nothing
is written back to GitHub unless you ask with `--apply`. It is the
kind of tool a maintainer runs before coffee, trusts because it shows
its work, and hands to a new co-maintainer on day one.

It was built for maintainers who review PRs, triage issues, and ship
releases on widely used projects — the same workflow OpenAI's
[Codex for Open Source](https://developers.openai.com/community/codex-for-oss)
program is designed to support: giving maintainers leverage so they can
spend their time on the decisions only a human can make, instead of the
bookkeeping around them.

## What it does

| Command | What it does |
| --- | --- |
| `pr-review <owner/repo> <n>` | Summarizes a PR diff: files changed, risk areas (security-sensitive files, migrations, lockfiles, large diffs, CI changes), test gaps, and suggested reviewers from recent committers on the touched files. |
| `triage <owner/repo> [--apply] [--dry-run]` | Labels and prioritizes open issues from title/body keywords (security → P0, crash/data loss → P0, bug → P1, performance → P1, feature → P2, docs/question → P3), flags near-duplicates, and honors custom label rules from `.maintainerkit.json`. `--dry-run` (default) previews; `--apply` writes the labels back to GitHub. |
| `release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog]` | Groups merged PRs since a tag into Features / Bug fixes / Documentation / Other, with a breaking-changes section, a contributors list with first-time callouts, and a compare link. `--changelog` renders a Keep-a-Changelog-style section for `CHANGELOG.md`. |
| `audit [--dir <path>]` | Runs `npm audit` and `npm outdated` and summarizes vulnerabilities by severity with CVE-level detail (advisory title, URL, affected range, fix available), fix suggestions, major/minor updates, and a license summary from `node_modules`. |
| `stale <owner/repo> [--days-issue <n>] [--days-pr <n>]` | Lists open issues and PRs gone quiet past the configured thresholds (defaults: 30 days for issues, 14 for PRs), skipping exempt labels. Read-only. |
| `contributors <owner/repo> [--since <date>]` | Ranks contributors from commit history: commit counts and first/last seen dates. |

Read-only by default. Only `triage --apply` writes anything, and it needs
a token. See [docs/commands.md](docs/commands.md) for the full command
reference and [docs/configuration.md](docs/configuration.md) for the
optional `.maintainerkit.json` config file.

## Install

Requires Node.js 22 or later.

```sh
git clone https://github.com/mq050831/maintainer-kit.git
cd maintainer-kit
npm install
npm run build
npm link   # or run: node dist/cli.js <command>
```

## Usage

```sh
# Review a pull request (public repos need no token)
maintainer-kit pr-review facebook/react 32700

# Triage open issues (dry run)
maintainer-kit triage mq050831/maintainer-kit

# Apply labels (needs a token with repo scope)
GITHUB_TOKEN=ghp_... maintainer-kit triage mq050831/maintainer-kit --apply

# Release notes since the last tag
maintainer-kit release-notes mq050831/maintainer-kit --since v0.1.0 --version v0.2.0

# CHANGELOG.md section instead of release-notes Markdown
maintainer-kit release-notes mq050831/maintainer-kit --since v0.1.0 --version v0.2.0 --changelog

# Dependency audit of the current project
maintainer-kit audit

# Stale issues/PRs and contributor ranking
maintainer-kit stale mq050831/maintainer-kit
maintainer-kit contributors mq050831/maintainer-kit --since 2026-01-01

# Machine-readable output for any command
maintainer-kit pr-review owner/repo 12 --json
```

## Example output

A real run against a public repo (2026-12-08, no token):

```sh
$ maintainer-kit pr-review microsoft/vscode 352415
```

```text
## Maintainer review — PR #352415: sessions: reuse notification for inbox priorities hint

- Author: @meganrogge
- Change: 15 files, +746/-249
- Overall risk: **HIGH**

### Risk areas
- [high] **security-sensitive** — Touches auth/security surface: src/vs/sessions/contrib/sessions/test/browser/sessionsList.test.ts, src/vs/workbench/contrib/sessions/browser/media/sessionsList.css, src/vs/workbench/contrib/sessions/browser/sessionInboxPrioritiesActions.ts

### Suggested reviewers
@chryw, @lszomoru, @benibenj, @sandy081, @gcgarriga

> Generated by maintainer-kit.
```

## How the rules work

- **PR risk** is rule-based and transparent: security-sensitive paths
  (`auth`, `token`, `crypto`, …), migrations, lockfiles, CI workflows,
  diff size, missing tests, and missing PR descriptions are each flagged
  with a level (`low`/`medium`/`high`). No heuristics are hidden.
- **Triage** matches keywords in order of severity — security first,
  then data loss/crash, then bug, performance, feature, docs, question.
  Anything unmatched gets `triage-needed` at P2 for a human to look at.
  Custom keyword → label rules from `.maintainerkit.json` are added on
  top and never change the priority.
- **Suggested reviewers** come from the last five committers on each
  touched file (up to five files), excluding the PR author.
- **Release notes** group by PR label (`enhancement`/`feature`,
  `bug`/`fix`, `documentation`/`docs`); unlabelled PRs go under Other.
  Breaking changes are detected from the `breaking-change` label, a
  `feat!`/`fix!` marker, or a `BREAKING CHANGE` note, and stay in their
  normal group too.
- **Audit** parses `npm audit --json` (including each advisory's title,
  URL, affected range, and `fixAvailable`) and `npm outdated --json`,
  plus a license scan of `node_modules`. Everything is local — no
  network calls.

## Use it in CI

`.github/workflows/maintainer.yml` runs `pr-review` on every pull request
and posts the summary as a comment, triages newly opened issues, and runs
a weekly dependency audit. Copy that file into any repo to get the same
workflow.

## Tests

```sh
npm test   # 78 tests, node:test, no network
```

## Roadmap

- [x] Changelog file output (`--changelog`) for `release-notes`
- [x] `npm audit` fix suggestions with breaking-change warnings
- [x] Stale issue/PR detection (`stale`)
- [x] Contributor ranking (`contributors`)
- [x] Repo config file (`.maintainerkit.json`)
- [ ] Suggested-reviewer scoring by lines touched, not just recency
- [ ] `triage --apply` also posts a first-response comment per priority
- [ ] Support for GitLab-hosted projects

## License

MIT. See [LICENSE](LICENSE).
