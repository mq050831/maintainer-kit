# maintainer-kit documentation

maintainer-kit is a small, dependency-free CLI that automates the four
jobs open-source maintainers repeat every week: reviewing pull requests,
triaging issues, writing release notes, and auditing dependencies. It
also covers stale tracking, contributor summaries, a repo health
scorecard, and good-first-issue ranking. Since v1.2.0 it also carries
a deterministic AI layer (context compression with secret redaction,
bilingual TF-IDF semantics, grounding verification, no model calls)
exposed through 36 commands, a native MCP server with 12 tools, and a
6-tab AI Studio.

- [Command reference](commands.md): every command, flag, and output format.
- [Configuration](configuration.md): the optional `.maintainerkit.json`
  file: risk paths, triage labels, stale thresholds, generated files.
- [Design](design.md): brand palette, logo and icon usage, and the rule
  that the dashboard and README share the same palette.
- [Examples](examples.md): complete walkthroughs with genuine output.
- [Troubleshooting](troubleshooting.md): real error messages and fixes.
- [Roadmap](roadmap.md): what shipped and what is planned.
- [Changelog](../CHANGELOG.md): what each version changed.

## Quick start

```sh
git clone https://github.com/mq050831/maintainer-kit.git
cd maintainer-kit
npm install
npm run build
npm link   # or run: node dist/cli.js <command>
```

Requires Node.js 22 or later. No runtime dependencies.

```sh
maintainer-kit pr-review facebook/react 38547
maintainer-kit triage mq050831/maintainer-kit
maintainer-kit release-notes mq050831/maintainer-kit --version v1.2.0
maintainer-kit audit
maintainer-kit benchmark   # offline AI-layer ablation benchmark
maintainer-kit studio      # local AI Studio on http://127.0.0.1:4173
```

Read-only by default. Only these write, and only when asked: `triage
--apply` (labels) and `triage --close-duplicates --apply` (close
duplicates) write to GitHub, `pr-review --comment` posts a PR comment,
`release --apply` creates a GitHub release, `stale --close --apply`
closes stale items, `labels --apply` creates or updates repo labels,
`config init` writes `.maintainerkit.json`, `ci init` writes
`.github/workflows/maintainer-kit.yml`, `dashboard --out` writes an
HTML file, and `release-notes --write <file>` writes to a local file.
All GitHub writes need a token
(`GITHUB_TOKEN` / `GH_TOKEN` env, or `--token`).

See the [README](../README.md) for the project overview and
[CONTRIBUTING](../CONTRIBUTING.md) if you want to change the code.
