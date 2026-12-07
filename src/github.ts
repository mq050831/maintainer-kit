// Thin read-only wrapper around the GitHub REST API (built-in fetch only).
// A token is optional for public data; set GITHUB_TOKEN (or --token) for
// private repos and a higher rate limit.
//
// Opt-in local cache: set MAINTAINER_KIT_CACHE_DIR to a directory and GET
// responses are cached there as JSON files (one per path hash, TTL 1 hour
// by default, MAINTAINER_KIT_CACHE_TTL_MS overrides). Errors are never
// cached. Cache is off by default, so tests and normal runs are unaffected.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface GhPull {
  number: number;
  title: string;
  body: string | null;
  user: { login: string };
  labels: { name: string }[];
  additions: number;
  deletions: number;
  changed_files: number;
  merged_at: string | null;
  updated_at: string;
  state: string;
}

export interface GhFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  /** Unified diff for this file, when the API returns it (pull files). */
  patch?: string;
}

export interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  user: { login: string };
  labels: { name: string }[];
  created_at: string;
  updated_at: string;
  pull_request?: unknown;
}

export interface GhCommit {
  commit: { author: { name: string; date: string } | null };
  author: { login: string } | null;
}

const BASE = 'https://api.github.com';
const PAGE_SIZE = 100;
const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

/** Token precedence: explicit flag, then GITHUB_TOKEN, then GH_TOKEN. */
export function resolveToken(flagToken?: string): string | undefined {
  return flagToken ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
}

function cacheTtlMs(): number {
  const raw = process.env.MAINTAINER_KIT_CACHE_TTL_MS;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return DEFAULT_CACHE_TTL_MS;
}

function cacheFile(cacheDir: string, key: string): string {
  const hash = createHash('sha256').update(key).digest('hex');
  return path.join(cacheDir, `${hash}.json`);
}

async function readCache<T>(cacheDir: string, key: string): Promise<T | undefined> {
  try {
    const raw = await readFile(cacheFile(cacheDir, key), 'utf8');
    const entry = JSON.parse(raw) as { fetchedAt: number; data: T };
    if (typeof entry.fetchedAt !== 'number' || Date.now() - entry.fetchedAt > cacheTtlMs()) {
      return undefined; // stale or malformed entry: refetch
    }
    return entry.data;
  } catch {
    return undefined; // no cache file, unreadable, or bad JSON: refetch
  }
}

async function writeCache(cacheDir: string, key: string, data: unknown): Promise<void> {
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(
      cacheFile(cacheDir, key),
      JSON.stringify({ fetchedAt: Date.now(), data }),
      'utf8',
    );
  } catch {
    // Cache is best-effort; a failed write must never break the request.
  }
}

/** Build a clear, actionable error for a rate-limited response. */
function rateLimitError(res: Response, path: string): Error {
  const reset = res.headers.get('x-ratelimit-reset');
  const remaining = res.headers.get('x-ratelimit-remaining');
  const retryAfter = res.headers.get('retry-after');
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
  return new Error(parts.join(' '));
}

export class GitHub {
  constructor(private token?: string) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'maintainer-kit',
      'X-GitHub-Api-Version': '2022-11-28',
      ...extra,
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  /** Throw a rate-limit error for 403/429, or a generic API error otherwise. */
  private async throwForError(res: Response, path: string): Promise<never> {
    if ((res.status === 403 || res.status === 429)
      && (res.headers.get('x-ratelimit-remaining') !== null
        || res.headers.get('x-ratelimit-reset') !== null
        || res.headers.get('retry-after') !== null)) {
      // Rate limit: never retry silently — surface the reset time instead.
      throw rateLimitError(res, path);
    }
    const text = await res.text();
    throw new Error(`GitHub API ${res.status} for ${path}: ${text.slice(0, 200)}`);
  }

  async get<T>(path: string): Promise<T> {
    const cacheDir = process.env.MAINTAINER_KIT_CACHE_DIR;
    if (cacheDir) {
      const cached = await readCache<T>(cacheDir, path);
      if (cached !== undefined) return cached;
    }
    const res = await fetch(`${BASE}${path}`, { headers: this.headers() });
    if (!res.ok) await this.throwForError(res, path);
    const data = (await res.json()) as T;
    if (cacheDir) await writeCache(cacheDir, path, data);
    return data;
  }

  async patch<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${BASE}${path}`, {
      method: 'PATCH',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (!res.ok) await this.throwForError(res, path);
    return (await res.json()) as T;
  }

  /**
   * Fetch every page of a list endpoint. `pathWithoutPage` is the path
   * without any page parameter (it may already carry other query params);
   * pages of 100 are followed until a short page. `maxPages` caps the
   * walk (default: unlimited).
   */
  async getAll<T>(pathWithoutPage: string, maxPages?: number): Promise<T[]> {
    const sep = pathWithoutPage.includes('?') ? '&' : '?';
    const out: T[] = [];
    let page = 1;
    for (;;) {
      const batch = await this.get<T[]>(
        `${pathWithoutPage}${sep}per_page=${PAGE_SIZE}&page=${page}`,
      );
      out.push(...batch);
      if (batch.length < PAGE_SIZE) break;
      page += 1;
      if (maxPages !== undefined && page > maxPages) break;
    }
    return out;
  }

  pull(owner: string, repo: string, n: number): Promise<GhPull> {
    return this.get<GhPull>(`/repos/${owner}/${repo}/pulls/${n}`);
  }

  pullFiles(owner: string, repo: string, n: number): Promise<GhFile[]> {
    return this.getAll<GhFile>(`/repos/${owner}/${repo}/pulls/${n}/files`);
  }

  /**
   * Open issues (not PRs). Capped at 10 pages / 1000 items: GitHub's
   * issues endpoint rejects page-based pagination past page 10 for
   * large datasets (422), so triage/stale work on the 1000 most
   * recently updated open issues.
   */
  async openIssues(owner: string, repo: string): Promise<GhIssue[]> {
    const all = await this.getAll<GhIssue>(`/repos/${owner}/${repo}/issues?state=open`, 10);
    return all.filter((i) => !i.pull_request);
  }

  /** Open pull requests, oldest first. Same 10-page / 1000-item cap. */
  async openPulls(owner: string, repo: string): Promise<GhPull[]> {
    return this.getAll<GhPull>(`/repos/${owner}/${repo}/pulls?state=open&sort=updated&direction=asc`, 10);
  }

  /** Merged PRs, newest first. If sinceTag is given, only PRs merged after the tag's date. */
  async mergedPulls(owner: string, repo: string, sinceTag?: string): Promise<GhPull[]> {
    let since: string | null = null;
    if (sinceTag) {
      try {
        const ref = await this.get<{ object: { sha: string } }>(
          `/repos/${owner}/${repo}/git/ref/tags/${encodeURIComponent(sinceTag)}`,
        );
        const commit = await this.get<{ commit: { committer: { date: string } } }>(
          `/repos/${owner}/${repo}/git/commits/${ref.object.sha}`,
        );
        since = commit.commit.committer.date;
      } catch {
        since = null; // unknown tag: fall back to all merged PRs
      }
    }
    // Cap at 500 closed PRs (5 pages).
    const batch = await this.getAll<GhPull>(
      `/repos/${owner}/${repo}/pulls?state=closed&sort=updated&direction=desc`,
      5,
    );
    return batch.filter((pr) => pr.merged_at && (!since || pr.merged_at > since));
  }

  /** Recent committers on a file path, excluding one login. Used to suggest reviewers. */
  async recentCommitters(owner: string, repo: string, path: string, exclude: string): Promise<string[]> {
    try {
      const commits = await this.get<GhCommit[]>(
        `/repos/${owner}/${repo}/commits?path=${encodeURIComponent(path)}&per_page=5`,
      );
      const seen = new Set<string>();
      for (const c of commits) {
        const login = c.author?.login;
        if (login && login !== exclude) seen.add(login);
      }
      return [...seen];
    } catch {
      return [];
    }
  }

  /** Commits on the repo, newest first, capped at 300. `since` is an ISO date. */
  async listCommits(owner: string, repo: string, since?: string): Promise<GhCommit[]> {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    const all = await this.getAll<GhCommit>(`/repos/${owner}/${repo}/commits${query}`, 3);
    return all.slice(0, 300);
  }
}

export function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const m = slug.match(/^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (!m) throw new Error(`Not a repo slug or GitHub URL: ${slug}`);
  return { owner: m[1], repo: m[2] };
}
