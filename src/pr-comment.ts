// Post a comment on a PR (or issue) via the GitHub REST API.
//
// The GitHub class in github.ts exposes only GET and PATCH, so the POST
// lives here, built with the same headers and the same rate-limit error
// style (reset time, retry-after, "set a token" hint). Posting is a write
// and always requires a token: without one the call fails fast with a
// clear error. The token is never included in any error message.

import { GitHub, parseJsonResponse, resolveToken, wrapFetchError } from './github.js';

const BASE = 'https://api.github.com';

export interface PostedComment {
  id: number;
  html_url: string;
  body: string;
}

/**
 * Resolve the token for a write. Precedence: explicit argument, then the
 * token the GitHub instance was constructed with, then GITHUB_TOKEN /
 * GH_TOKEN from the environment. The GitHub class stores its token in a
 * TypeScript-private field, which is still a plain property at runtime,
 * so it can be read back here without changing github.ts.
 */
export function resolveWriteToken(gh: GitHub, explicit?: string): string | undefined {
  if (explicit) return explicit;
  const fromInstance = (gh as unknown as { token?: unknown }).token;
  if (typeof fromInstance === 'string' && fromInstance.length > 0) return fromInstance;
  return resolveToken();
}

/** Rate-limit aware error, mirroring github.ts. Never includes the token.
 * GitHub sends x-ratelimit-* headers on every response, so a 403 alone
 * (or with requests still remaining) is not a rate limit — e.g.
 * insufficient token scope is also a 403. Only a 429, a 403 with no
 * requests remaining, or a 403/429 with a retry-after counts. */
function throwForPostError(res: Response, path: string, statusText: string): never {
  const reset = res.headers.get('x-ratelimit-reset');
  const remaining = res.headers.get('x-ratelimit-remaining');
  const retryAfter = res.headers.get('retry-after');
  const rateLimited = res.status === 429
    || (res.status === 403 && (remaining === '0' || retryAfter !== null));
  if (rateLimited) {
    const parts = [`GitHub API rate limit hit (${res.status}) for ${path}.`];
    if (reset) {
      const resetDate = new Date(Number(reset) * 1000);
      if (!Number.isNaN(resetDate.getTime())) {
        parts.push(`Rate limit resets at ${resetDate.toISOString()}.`);
      }
    } else if (retryAfter) {
      parts.push(`Retry after ${retryAfter}s.`);
    }
    if (remaining === '0') parts.push('No requests remaining in this window.');
    parts.push('Set a GitHub token via --token or GITHUB_TOKEN to raise the limit.');
    throw new Error(parts.join(' '));
  }
  throw new Error(`GitHub API ${res.status} for ${path}: ${statusText.slice(0, 200)}`);
}

/** Per-request timeout, same default/env as the GitHub client. */
function timeoutMs(): number {
  const raw = process.env.MAINTAINER_KIT_TIMEOUT_MS;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 30_000;
}

async function postJson<T>(path: string, token: string, body: unknown, baseUrl: string = BASE): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'maintainer-kit',
        'X-GitHub-Api-Version': '2022-11-28',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs()),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new Error(`GitHub API request timed out after ${timeoutMs()}ms for ${path} (set MAINTAINER_KIT_TIMEOUT_MS to change it)`);
    }
    throw wrapFetchError(err, path);
  }
  if (!res.ok) throwForPostError(res, path, await res.text());
  return parseJsonResponse<T>(res, path);
}

/**
 * Post a comment on an issue. Throws when no token is available — the
 * token is never part of the error message.
 */
export async function postIssueComment(
  gh: GitHub,
  owner: string,
  repo: string,
  issueNumber: number,
  body: string,
  token?: string,
): Promise<PostedComment> {
  const resolved = resolveWriteToken(gh, token);
  if (!resolved) {
    throw new Error(
      'Posting a comment requires a GitHub token. '
      + 'Pass --token or set GITHUB_TOKEN (a token is needed because commenting is a write).',
    );
  }
  return postJson<PostedComment>(
    `/repos/${owner}/${repo}/issues/${issueNumber}/comments`,
    resolved,
    { body },
    gh.apiBaseUrl,
  );
}

/**
 * Post a review comment on a pull request. PRs share the issue-comments
 * endpoint, so this is postIssueComment on the PR number. Throws when no
 * token is available; the token is never part of the error message.
 */
export async function postReviewComment(
  gh: GitHub,
  owner: string,
  repo: string,
  prNumber: number,
  body: string,
  token?: string,
): Promise<PostedComment> {
  return postIssueComment(gh, owner, repo, prNumber, body, token);
}
