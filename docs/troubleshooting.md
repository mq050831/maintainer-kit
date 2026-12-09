# Troubleshooting

Error messages in this guide are quoted from real runs on 2026-12-09
unless marked otherwise. Run `maintainer-kit doctor` first for most
setup problems. It checks the token, the config file, Node/npm, and
the cache directory, with a fix hint per item.

| Problem | Symptom | Fix |
| --- | --- | --- |
| No token, and a command needs one | Writes refuse to run: `--apply needs a GitHub token`. | Set `GITHUB_TOKEN` with repo scope. Reads of public repos work without a token. |
| Token rejected (401) | `doctor` reports `GitHub API 401 for /rate_limit: Bad credentials`. | Generate a new token; check for a copy-paste error. |
| Token works for reads but a write fails (403) | `GitHub API 403` with requests remaining. | The token needs repo scope for writes. A plain 403 is a scope problem, not a rate limit. |
| Rate limit hit | The error names the endpoint and the reset time. | Wait for the reset time, or set a token. Set `MAINTAINER_KIT_CACHE_DIR` to cache GET responses. |
| Repo not found / private repo (404) | `GitHub API 404` for the repo. | Check the slug spelling; set a token with access if the repo is private. |
| Large repos: the 1,000-item cap | `triage` and `stale` cover only the 1,000 most recently updated items. | No fix: a GitHub API limit, not a tool setting. |
| `audit` and the npm registry | The report warns the counts are incomplete instead of reporting zero. | None needed: the warning is the correct behavior. Check the registry is reachable. |
| Invalid JSON in config | `doctor` fails the config check; commands that load it are blocked. | Fix or delete the file, or run from a directory without one. Check parent directories too. |
| `config init` refuses to overwrite | `config init` reports the file already exists. | Use `config init --force` only when you mean to replace the file. |
| `--since` names a tag that doesn't exist | Warning on stderr; all merged PRs are covered instead. | Check the tag name (`git tag -l`) or drop `--since`. |
| Requests timing out | `GitHub API request timed out after 30000ms`. | Raise `MAINTAINER_KIT_TIMEOUT_MS`; retrying usually works. |
| `demo` refuses `--apply` | `demo triage is read-only: --apply does nothing in demo mode`. | Run the real command (with a token) to apply changes. |

Details and quoted error output for each problem follow below.

## Token problems

### No token, and a command needs one

Writes refuse to run without a token, before doing any work:

```text
$ maintainer-kit triage mq050831/maintainer-kit --apply
maintainer-kit: --apply needs a GitHub token: pass --token <token> or set GITHUB_TOKEN (or GH_TOKEN). Without a token, triage runs as a dry run and changes nothing.
Pass --token <token> or set GITHUB_TOKEN (or GH_TOKEN). The token needs write access to the repo for comments, labels, and closing issues.
```

Fix: set `GITHUB_TOKEN` (preferred: a `--token` value can show up in
shell history and process listings) with repo scope. Reads of public
repos work without a token at 60 requests/hour; a token raises that to
5,000/hour.

### Token rejected (401)

`doctor` calls the rate-limit endpoint with your token and reports the
rejection verbatim:

```text
$ GITHUB_TOKEN=ghp_invalidtoken1234567890 maintainer-kit doctor
- [FAIL] **GitHub token**: Token check failed: GitHub API 401 for /rate_limit: {
  "message": "Bad credentials",
  "documentation_url": "https://docs.github.com/rest",
  "status": "401"
}
  Fix: Check --token / GITHUB_TOKEN / GH_TOKEN. The token may be expired, revoked, or mistyped.
```

Fix: the token is expired, revoked, or mistyped. Generate a new one
(GitHub > Settings > Developer settings > Personal access tokens) and
re-check with `doctor`. If the token came from `--token`, check for a
copy-paste error. Note that a token-shaped string pasted as a repo
slug is redacted from error output, so the tool will never echo your
token back at you.

### Token works for reads but a write fails (403)

A 403 with requests remaining is *not* a rate limit. It usually means
insufficient scope. The tool distinguishes the two (see below): a
scope problem surfaces as `GitHub API 403 for <path>: …`. Fix: the
token needs repo scope for `triage --apply`, `pr-review --comment`,
`labels --apply`, `release --apply`, and closing duplicates.

## Rate limits

When the limit really is hit, the error names the endpoint and the
reset time (message format verified from `src/github.ts`; a live
rate-limit was not triggered while writing this guide):

```text
GitHub API rate limit hit (403) for /repos/<owner>/<repo>/issues?…. Rate limit resets at 2026-12-08T10:00:00.000Z. No requests remaining in this window. Set a GitHub token via --token or GITHUB_TOKEN to raise the limit.
```

Only a 429, a 403 with zero requests remaining, or a 403/429 with a
`retry-after` header counts as rate-limited. A plain 403 is treated
as a scope/permission error instead. The tool never retries silently;
wait for the reset time, or set a token. To reduce calls on repeat
runs, set `MAINTAINER_KIT_CACHE_DIR` to cache GET responses for an
hour (entries are keyed per token, so cached data never leaks across
auth contexts). Commands that fan out (notably `dashboard` on a large
repo) can take ~30 s of API calls; `review-queue` ranks only the
`--limit` oldest-waiting PRs (default 30) for the same reason.

## Repo not found / private repo (404)

A missing repo and a private repo you can't see produce the same
error. GitHub deliberately doesn't distinguish them:

```text
$ maintainer-kit health thisownerdoesnotexist12345/nonexistentrepo123
maintainer-kit: GitHub API 404 for /repos/thisownerdoesnotexist12345/nonexistentrepo123/issues?state=open&per_page=100&page=1: {"message":"Not Found","documentation_url":"https://docs.github.com/rest/issues/issues#list-repository-issues","status":"404"}
Check the owner/repo slug (owner/repo or a https://github.com/owner/repo URL). If the repo is private, set a token with access via --token or GITHUB_TOKEN.
```

Fix: check the slug spelling (a full `https://github.com/owner/repo`
URL is also accepted). If the repo is private, set a token whose
account has access. If the slug is right and the token has access,
check the token isn't expired (see the 401 case above).

## Large repos: the 1,000-item cap

Issue and PR list fetches stop at 10 pages × 100 items = 1,000 items:
GitHub returns 422 past page 10 on large datasets, so `triage`,
`stale`, and friends work on the 1,000 most recently updated items
(`src/github.ts`). Consequences:

- `triage` on a repo with >1,000 open issues triages the 1,000 most
  recently updated ones. There is no flag to page further. This is a
  GitHub API limit, not a tool setting.
- `health` counts come from the search API where possible; when search
  refuses a repo (it returns 422 for some large public repos, e.g.
  `facebook/react`), counts fall back to the capped list fetch and the
  report says so instead of pretending the numbers are exact.
- `release-notes` considers at most the 500 most recently updated
  closed PRs.

## `audit` and the npm registry

`audit` shells out to `npm audit` and `npm outdated`, which query the
npm registry; only the license scan of `node_modules` is fully local.
With the registry unreachable (verified live with a dead registry
URL), the report warns instead of reporting zero:

```text
> npm audit produced no result (registry unreachable?). Vulnerability counts are incomplete, not necessarily zero.

> npm outdated produced no result (registry unreachable?). Outdated counts are incomplete.
```

A clean-looking audit on a dead network is never mistaken for a clean
bill of health. If `--dir` doesn't exist or has no `package.json`, the
command fails with a clear error instead of reporting a false clean
audit. If `node_modules` is absent, the report says "licenses
unavailable (run npm install)". If you only need the offline part,
`demo audit` runs the audit on fixture data with no network at all.

## Config file problems

### Invalid JSON

A broken `.maintainerkit.json` (searched upward from the working
directory) fails `doctor`'s config check and blocks commands that
load it:

```text
$ maintainer-kit doctor
- [FAIL] **Config file**: Invalid config in /tmp/mk-trouble/.maintainerkit.json: Invalid JSON in /tmp/mk-trouble/.maintainerkit.json: Expected property name or '}' in JSON at position 1 (line 1 column 2)
  Fix: Fix or remove the file, or run from a directory without one.
```

Fix: fix the JSON, delete the file, or run from a directory without
one. Note that a config file in a parent directory is picked up too.
If a command behaves unexpectedly (e.g. stale thresholds of 60/30
instead of the 30/14 defaults), check for a `.maintainerkit.json`
above your working directory.

### `config init` refuses to overwrite

```text
$ maintainer-kit config init
maintainer-kit: .maintainerkit.json already exists at /tmp/mk-trouble/.maintainerkit.json. Use --force to overwrite it (your current file will be replaced).
```

This is deliberate: a hand-tuned config is never clobbered by
accident. Use `config init --force` only when you mean to replace it.

## `--since` names a tag that doesn't exist

`release-notes` and `release` warn on stderr and cover all merged PRs
instead of failing:

```text
$ maintainer-kit release-notes mq050831/maintainer-kit --since v9.9.9 --version v0.2.0
warning: could not resolve tag "v9.9.9" in mq050831/maintainer-kit. Showing all merged pull requests instead. Check the tag name (git tag -l) or drop --since.
```

Fix: check the tag name (`git tag -l` in the repo) or drop `--since`.
Note the compare link in the output still uses the name you passed,
so don't paste it into a release until the tag is right. Annotated
tags are dereferenced correctly. A tag object is resolved to its
commit before the range is computed.

## Requests timing out

Each GitHub API request has a 30 s timeout (verified from
`src/github.ts`):

```text
GitHub API request timed out after 30000ms for <path> (set MAINTAINER_KIT_TIMEOUT_MS to change it)
```

Fix: raise it with `MAINTAINER_KIT_TIMEOUT_MS` (milliseconds), e.g.
`MAINTAINER_KIT_TIMEOUT_MS=60000`. A timeout is a network problem, not
a rate limit. Retrying immediately usually works.

## `demo` refuses `--apply`

```text
$ maintainer-kit demo triage --apply
maintainer-kit: demo triage is read-only: --apply does nothing in demo mode. Run the real triage command against a repo to apply changes.
```

Demo mode is read-only by design and never contacts GitHub. Run the
real command (with a token) to apply changes.

## Still stuck?

- `maintainer-kit doctor --json` gives the same checks as JSON for
  scripting.
- `maintainer-kit --help` (or `<command> --help`) prints the usage
  for every command and flag.
- Reproduce with `demo <command>` to tell a tool bug apart from a
  repo/network problem: if the demo works and the live command
  doesn't, the problem is the repo, the token, or the network, not
  the tool.
