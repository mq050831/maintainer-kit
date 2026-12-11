// Release readiness checklist: verify a repo is ready to ship a release
// before cutting it. Checks branch protection on the default branch, CI
// status on the default branch head, CHANGELOG presence, open blockers,
// and (with --version) that the tag does not already exist.
//
// buildReleaseReadyReport() is pure (no network) so it is easy to test
// and reuse. fetchReleaseReady() gathers the inputs from the GitHub API,
// read-only: a handful of GETs, no writes. A check that cannot be
// measured (e.g. no CI status exists for the head commit) reports
// `warn` with an explanation instead of failing or passing silently.
//
// Verdict: ready when no check fails. Warnings do not block a release
// but are listed so the maintainer can decide.

import { GitHub } from './github.js';
import type { GhIssue, GhPull } from './github.js';

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'unknown';

export interface ReleaseCheck {
  id: string;
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface ReleaseReadyReport {
  repo: string;
  version: string | null;
  branch: string;
  ready: boolean;
  checks: ReleaseCheck[];
}

export interface ReleaseReadyInputs {
  /** Combined CI status on the default branch head: success, pending, failure, or unknown. */
  ciState: 'success' | 'pending' | 'failure' | 'unknown';
  /** True when branch protection is enabled on the default branch. */
  branchProtected: boolean | null;
  /** True when a CHANGELOG file exists at the repo root. */
  hasChangelog: boolean;
  /** Open issues/PRs labelled as blockers. */
  blockers: { number: number; kind: 'issue' | 'pr'; title: string }[];
  /** True when the --version tag already exists (null when no --version was given). */
  tagExists: boolean | null;
}

export interface BuildReleaseReadyOptions {
  repo?: string;
  version?: string | null;
  branch?: string;
}

/** Build the readiness report from already-gathered inputs. Pure: no network. */
export function buildReleaseReadyReport(
  inputs: ReleaseReadyInputs,
  opts: BuildReleaseReadyOptions = {},
): ReleaseReadyReport {
  const checks: ReleaseCheck[] = [];

  if (inputs.ciState === 'success') {
    checks.push({ id: 'ci', name: 'CI on default branch', status: 'pass', detail: 'Combined status on the default branch head is success.' });
  } else if (inputs.ciState === 'failure') {
    checks.push({ id: 'ci', name: 'CI on default branch', status: 'fail', detail: 'Combined status on the default branch head is failure. Fix CI before releasing.' });
  } else if (inputs.ciState === 'pending') {
    checks.push({ id: 'ci', name: 'CI on default branch', status: 'warn', detail: 'CI is still pending on the default branch head. Wait for it to finish before releasing.' });
  } else {
    checks.push({ id: 'ci', name: 'CI on default branch', status: 'warn', detail: 'No CI status found for the default branch head. The branch may have no checks configured.' });
  }

  if (inputs.branchProtected === true) {
    checks.push({ id: 'branch-protection', name: 'Branch protection', status: 'pass', detail: 'Branch protection is enabled on the default branch.' });
  } else if (inputs.branchProtected === false) {
    checks.push({ id: 'branch-protection', name: 'Branch protection', status: 'fail', detail: 'No branch protection on the default branch. Anyone with write access can push directly to it.' });
  } else {
    checks.push({ id: 'branch-protection', name: 'Branch protection', status: 'unknown', detail: 'Could not read branch protection settings (the token may lack permission). Check the branch settings in the GitHub UI.' });
  }

  if (inputs.hasChangelog) {
    checks.push({ id: 'changelog', name: 'CHANGELOG present', status: 'pass', detail: 'A CHANGELOG file exists at the repo root.' });
  } else {
    checks.push({ id: 'changelog', name: 'CHANGELOG present', status: 'warn', detail: 'No CHANGELOG file at the repo root. Consider running release-notes --write CHANGELOG.md first.' });
  }

  if (inputs.blockers.length === 0) {
    checks.push({ id: 'blockers', name: 'Open blockers', status: 'pass', detail: 'No open issues or PRs labelled as blockers.' });
  } else {
    const list = inputs.blockers.map((b) => `#${b.number} (${b.kind})`).join(', ');
    checks.push({ id: 'blockers', name: 'Open blockers', status: 'fail', detail: `${inputs.blockers.length} open blocker${inputs.blockers.length === 1 ? '' : 's'}: ${list}. Resolve them before releasing.` });
  }

  if (inputs.tagExists === true) {
    checks.push({ id: 'tag', name: 'Version tag free', status: 'fail', detail: `Tag ${opts.version ?? ''} already exists. Pick a different version.` });
  } else if (inputs.tagExists === false) {
    checks.push({ id: 'tag', name: 'Version tag free', status: 'pass', detail: `Tag ${opts.version ?? ''} does not exist yet.` });
  }

  const ready = checks.every((c) => c.status !== 'fail');
  return {
    repo: opts.repo ?? '',
    version: opts.version ?? null,
    branch: opts.branch ?? '',
    ready,
    checks,
  };
}

const STATUS_LABEL: Record<CheckStatus, string> = {
  pass: 'pass',
  fail: 'fail',
  warn: 'warn',
  unknown: 'unknown',
};

export function releaseReadyToMarkdown(report: ReleaseReadyReport): string {
  const lines: string[] = [];
  lines.push(`# Release readiness: ${report.repo}${report.version ? ` (${report.version})` : ''}`);
  lines.push('');
  lines.push(`**Verdict: ${report.ready ? 'ready to release' : 'not ready to release'}** (default branch: ${report.branch})`);
  lines.push('');
  lines.push('| Check | Status | Detail |');
  lines.push('| --- | --- | --- |');
  for (const c of report.checks) {
    lines.push(`| ${c.name} | ${STATUS_LABEL[c.status]} | ${c.detail} |`);
  }
  lines.push('');
  if (report.ready) {
    lines.push('All blocking checks pass. Warnings above are advisory: review them, then cut the release.');
  } else {
    lines.push('Fix the failing checks above before cutting the release.');
  }
  lines.push('');
  lines.push('> Generated by maintainer-kit.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Live gathering (read-only)
// ---------------------------------------------------------------------------

/** Labels that mark an issue or PR as a release blocker. A label is a blocker when it mentions "blocker" without negating it: `non-blocker`, `unblocker`, and `not-blocker` are not blockers. */
export function isBlockerLabel(name: string): boolean {
  return /blocker/i.test(name) && !/non-blocker|unblocker|not[ -]blocker/i.test(name);
}

interface BranchResponse {
  name: string;
  commit: { sha: string };
  /** True when the branch is protected by classic branch protection or a ruleset. */
  protected?: boolean;
}

interface ContentsEntry {
  name: string;
  type: string;
}

/** GET that tolerates 404 as "absent" and rethrows anything else. */
async function tryGet<T>(gh: GitHub, path: string): Promise<T | null> {
  try {
    return await gh.get<T>(path);
  } catch (err) {
    if (err instanceof Error && /GitHub API 404/.test(err.message)) return null;
    throw err;
  }
}

function isBlocker(item: GhIssue | GhPull): boolean {
  return (item.labels ?? []).some((l) => isBlockerLabel(l.name));
}

/**
 * Gather release-readiness inputs from the GitHub API. Read-only: repo
 * metadata, the default branch head and its combined status, branch
 * protection, the root file listing, open issues/PRs, and (with a
 * version) the tag ref. The protection endpoint returns 404 both when
 * the branch is unprotected and when it is protected by a GitHub
 * ruleset instead of classic branch protection, so on a 404 the
 * branch response's own `protected` flag (which covers both
 * mechanisms) decides. Any other error (e.g. 403 for a token without
 * permission) leaves the check `unknown` instead of failing the report.
 */
export async function fetchReleaseReady(
  gh: GitHub,
  owner: string,
  repo: string,
  opts: { version?: string } = {},
): Promise<ReleaseReadyReport> {
  const base = `/repos/${owner}/${repo}`;
  const repoInfo = await gh.getRepo(owner, repo);
  const branch = repoInfo.default_branch;

  const branchInfo = await gh.get<BranchResponse>(`${base}/branches/${encodeURIComponent(branch)}`);
  const headSha = branchInfo.commit.sha;
  const checks = await gh.checkRuns(owner, repo, headSha);
  const ciState: ReleaseReadyInputs['ciState'] =
    checks.state === 'success' || checks.state === 'pending' || checks.state === 'failure'
      ? checks.state
      : 'unknown';

  let branchProtected: boolean | null = null;
  try {
    const protection = await gh.get<unknown>(`${base}/branches/${encodeURIComponent(branch)}/protection`);
    branchProtected = protection !== null;
  } catch (err) {
    if (err instanceof Error && /GitHub API 404/.test(err.message)) {
      // 404 means no classic branch protection — but a ruleset may
      // still protect the branch, and the branch response already
      // fetched above carries a `protected` flag covering both.
      branchProtected = branchInfo.protected === true;
    }
    // Any other error (e.g. 403) leaves it null: unknown, not unprotected.
  }

  const rootContents = await tryGet<ContentsEntry[]>(gh, `${base}/contents/`);
  const rootNames = new Set((rootContents ?? []).map((e) => e.name.toLowerCase()));
  const hasChangelog = ['changelog.md', 'changelog', 'changelog.txt', 'changelog.rst', 'changelog.adoc']
    .some((n) => rootNames.has(n));

  const [issues, pulls] = await Promise.all([gh.openIssues(owner, repo), gh.openPulls(owner, repo)]);
  const blockers = [
    ...issues.filter(isBlocker).map((i) => ({ number: i.number, kind: 'issue' as const, title: i.title })),
    ...pulls.filter(isBlocker).map((p) => ({ number: p.number, kind: 'pr' as const, title: p.title })),
  ].sort((a, b) => a.number - b.number);

  let tagExists: boolean | null = null;
  if (opts.version) {
    const ref = await tryGet<unknown>(gh, `${base}/git/ref/tags/${encodeURIComponent(opts.version)}`);
    tagExists = ref !== null;
  }

  return buildReleaseReadyReport(
    { ciState, branchProtected, hasChangelog, blockers, tagExists },
    { repo: `${owner}/${repo}`, version: opts.version ?? null, branch },
  );
}
