// Close an issue as a duplicate of an older issue: post a comment
// linking the original, then close via PATCH state=closed.
//
// This is only the safe primitive. The caller (the CLI) is responsible
// for the policy: only call it when the duplicate score is >= 0.8 AND
// the user passed --close-duplicates. Closing is a write, so a token is
// required; without one the call fails fast with a clear error and does
// nothing. The token is never included in any error message.

import { GitHub } from './github.js';
import { postIssueComment, resolveWriteToken } from './pr-comment.js';

export interface DuplicateCloseResult {
  issueNumber: number;
  duplicateOf: number;
  /** Jaccard similarity score the caller based the decision on. */
  score: number;
  commentId: number;
  commentUrl: string;
  closed: boolean;
}

/**
 * Post "Closing as a duplicate of #N" on `issueNumber`, then close it.
 * Throws when no token is available (checked before any network call).
 */
export async function closeDuplicate(
  gh: GitHub,
  owner: string,
  repo: string,
  issueNumber: number,
  duplicateOfNumber: number,
  score: number,
  token?: string,
): Promise<DuplicateCloseResult> {
  const resolved = resolveWriteToken(gh, token);
  if (!resolved) {
    throw new Error(
      'Closing an issue as a duplicate requires a GitHub token. '
      + 'Pass --token or set GITHUB_TOKEN (closing is a write).',
    );
  }
  const comment = await postIssueComment(
    gh,
    owner,
    repo,
    issueNumber,
    `Closing as a duplicate of #${duplicateOfNumber} (similarity ${score.toFixed(2)}).`,
    resolved,
  );
  await gh.patch<{ state: string }>(`/repos/${owner}/${repo}/issues/${issueNumber}`, {
    state: 'closed',
    // Record the closure as a duplicate, not "completed": without
    // state_reason GitHub shows the issue as completed and the link to
    // the original is only in the comment.
    state_reason: 'duplicate',
  }, resolved);
  return {
    issueNumber,
    duplicateOf: duplicateOfNumber,
    score,
    commentId: comment.id,
    commentUrl: comment.html_url,
    closed: true,
  };
}
