# maintainer-kit

A small, dependency-free CLI that automates the four jobs open-source
maintainers repeat every week: reviewing pull requests, triaging issues,
writing release notes, and auditing dependencies.

It was built for maintainers who review PRs, triage issues, and ship
releases on widely used projects — the same workflow OpenAI's
[Codex for Open Source](https://developers.openai.com/community/codex-for-oss)
program is designed to support.

## What it does

| Command | What it does |
| --- | --- |
| `pr-review <owner/repo> <n>` | Summarizes a PR diff: files changed, risk areas (security-sensitive files, migrations, lockfiles, large diffs, CI changes), test gaps, and suggested reviewers from recent committers on the touched files. |
| `triage <owner/repo> [--apply]` | Labels and prioritizes open issues from title/body keywords (security → P0, crash/data loss → P0, bug → P1, performance → P1, feature → P2, docs/question → P3). `--apply` writes the labels back to GitHub. |
| `release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>]` | Groups merged PRs since a tag into Features / Bug fixes / Documentation / Other, ready to paste into a GitHub release. |
| `audit [--dir <path>]` | Runs `npm audit` and `npm outdated` and summarizes vulnerabilities by severity and major/minor updates. |

Read-only by default. Only `triage --apply` writes anything, and it needs
a token.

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

# Dependency audit of the current project
maintainer-kit audit

# Machine-readable output for any command
maintainer-kit pr-review owner/repo 12 --json
```

## How the rules work

- **PR risk** is rule-based and transparent: security-sensitive paths
  (`auth`, `token`, `crypto`, …), migrations, lockfiles, CI workflows,
  diff size, missing tests, and missing PR descriptions are each flagged
  with a level (`low`/`medium`/`high`). No heuristics are hidden.
- **Triage** matches keywords in order of severity — security first,
  then data loss/crash, then bug, performance, feature, docs, question.
  Anything unmatched gets `triage-needed` at P2 for a human to look at.
- **Suggested reviewers** come from the last five committers on each
  touched file (up to five files), excluding the PR author.
- **Release notes** group by PR label (`enhancement`/`feature`,
  `bug`/`fix`, `documentation`/`docs`); unlabelled PRs go under Other.

## Use it in CI

`.github/workflows/maintainer.yml` runs `pr-review` on every pull request
and posts the summary as a comment, triages newly opened issues, and runs
a weekly dependency audit. Copy that file into any repo to get the same
workflow.

## Tests

```sh
npm test   # 21 tests, node:test, no network
```

## Roadmap

- [ ] Suggested-reviewer scoring by lines touched, not just recency
- [ ] `triage --apply` also posts a first-response comment per priority
- [ ] Changelog file output (`--out CHANGELOG.md`) for `release-notes`
- [ ] `npm audit fix` dry-run report with breaking-change warnings
- [ ] Support for GitLab-hosted projects

## License

MIT. See [LICENSE](LICENSE).
