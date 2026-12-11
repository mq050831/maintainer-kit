// Close stale issues / PRs, as previewed by `stale --close`.
//
// This is only the safe primitive plus the close plan. The caller (the
// CLI) is responsible for the policy: --close on its own is a dry run
// that lists exactly what would be closed and why; only --close
// --apply actually closes, and only with a token. Closing is a write,
// so a token is required; without one the call fails fast with a clear
// error and does nothing. The token is never included in any error
// message.
//
// Like closeDuplicate, closing posts a short comment first (so the
// closure is explained on the thread) and then PATCHes state=closed.
// PRs share the issues endpoint, so the same call closes a stale PR.

import { GitHub } from './github.js';
import { postIssueComment, resolveWriteToken } from './pr-comment.js';
import type { StaleItem, StaleReport } from './stale.js';
import { formatCount, plural } from './format.js';

/** One stale item selected for closing, with its kind and threshold. */
export interface StaleCloseTarget extends StaleItem {
  kind: 'issue' | 'pr';
  /** The staleness threshold (days) this item crossed. */
  thresholdDays: number;
}

export interface StaleCloseResult {
  number: number;
  kind: 'issue' | 'pr';
  title: string;
  daysStale: number;
  commentId: number;
  commentUrl: string;
  closed: boolean;
}

/**
 * The close plan for a stale report: every stale issue (most-stale
 * first), then every stale PR (most-stale first). Pure — planning
 * never touches the network, so a dry run closes nothing by
 * construction.
 */
export function planStaleClose(report: StaleReport): StaleCloseTarget[] {
  const issues = report.issues.map((i) => ({ ...i, kind: 'issue' as const, thresholdDays: report.daysIssue }));
  const prs = report.prs.map((p) => ({ ...p, kind: 'pr' as const, thresholdDays: report.daysPR }));
  return [...issues, ...prs];
}

function closeReason(target: StaleCloseTarget): string {
  const kind = target.kind === 'issue' ? 'issue' : 'pull request';
  return `Closing as stale: this ${kind} has had no update in ${target.daysStale} days (threshold: ${target.thresholdDays} days).`;
}

/**
 * Post the stale reason on `target`, then close it. Throws when no
 * token is available (checked before any network call).
 */
export async function closeStaleItem(
  gh: GitHub,
  owner: string,
  repo: string,
  target: StaleCloseTarget,
  token?: string,
): Promise<StaleCloseResult> {
  const resolved = resolveWriteToken(gh, token);
  if (!resolved) {
    throw new Error(
      'Closing stale items requires a GitHub token. '
      + 'Pass --token or set GITHUB_TOKEN (closing is a write).',
    );
  }
  const comment = await postIssueComment(
    gh,
    owner,
    repo,
    target.number,
    closeReason(target),
    resolved,
  );
  await gh.patch<{ state: string }>(`/repos/${owner}/${repo}/issues/${target.number}`, {
    state: 'closed',
  }, resolved);
  return {
    number: target.number,
    kind: target.kind,
    title: target.title,
    daysStale: target.daysStale,
    commentId: comment.id,
    commentUrl: comment.html_url,
    closed: true,
  };
}

/**
 * Close every planned item, in plan order, one at a time. Throws when
 * no token is available — checked before the first close, so a
 * token-less --apply closes nothing. If a later close fails, the items
 * already closed stay closed and the error surfaces.
 */
export async function closeStaleItems(
  gh: GitHub,
  owner: string,
  repo: string,
  targets: StaleCloseTarget[],
  token?: string,
): Promise<StaleCloseResult[]> {
  if (targets.length > 0 && !resolveWriteToken(gh, token)) {
    throw new Error(
      'Closing stale items requires a GitHub token. '
      + 'Pass --token or set GITHUB_TOKEN (closing is a write).',
    );
  }
  const closed: StaleCloseResult[] = [];
  for (const target of targets) {
    closed.push(await closeStaleItem(gh, owner, repo, target, token));
  }
  return closed;
}

function closeSection(
  title: string,
  items: { number: number; title: string; daysStale: number; kind: 'issue' | 'pr' }[],
  applied: boolean,
): string[] {
  const lines = [`## ${title} (${formatCount(items.length)})`, ``];
  if (items.length === 0) {
    lines.push(`No stale items to close.`, ``);
    return lines;
  }
  lines.push(
    applied
      ? `Closed:`
      : `Would close (dry run: add --apply to close these):`,
    ``,
  );
  for (const item of items) {
    const kind = item.kind === 'issue' ? 'issue' : 'PR';
    lines.push(`- #${item.number}: ${item.title} (${kind}, ${item.daysStale}d stale)`);
  }
  lines.push(``);
  return lines;
}

/** Markdown for a close plan: dry-run preview or applied result. An
 *  optional `note` (e.g. a demo-mode read-only warning) is printed
 *  before the footer. */
export function staleCloseToMarkdown(
  targets: StaleCloseTarget[],
  applied: boolean,
  note?: string,
): string {
  const lines = [
    `# Stale close ${applied ? '(applied)' : '(dry run)'}`,
    ``,
    ...closeSection(applied ? 'Closed' : 'Would close', targets, applied),
    applied
      ? `Closed ${formatCount(targets.length)} ${plural(targets.length, 'item')}.`
      : `Dry run. Nothing was closed. Add --apply to close these items.`,
    ``,
  ];
  if (note) lines.push(note, ``);
  lines.push(`> Generated by maintainer-kit.`);
  return lines.join('\n');
}
