# maintainer-kit documentation

maintainer-kit is a small, dependency-free CLI that automates the four
jobs open-source maintainers repeat every week: reviewing pull requests,
triaging issues, writing release notes, and auditing dependencies — plus
stale tracking and contributor summaries.

- [Command reference](commands.md) — every command, flag, and output format.
- [Configuration](configuration.md) — the optional `.maintainerkit.json`
  file: risk paths, triage labels, stale thresholds, generated files.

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
maintainer-kit release-notes mq050831/maintainer-kit --since v0.1.0 --version v0.2.0
maintainer-kit audit
```

Read-only by default. Only `triage --apply` writes anything to GitHub,
and it needs a token (`GITHUB_TOKEN` / `GH_TOKEN` env, or `--token`).

See the [README](../README.md) for the project overview and
[CONTRIBUTING](../CONTRIBUTING.md) if you want to change the code.
