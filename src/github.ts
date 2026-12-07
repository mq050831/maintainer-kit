// Thin read-only wrapper around the GitHub REST API (built-in fetch only).
// A token is optional for public data; set GITHUB_TOKEN (or --token) for
// private repos and a higher rate limit.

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
  state: string;
}

export interface GhFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  user: { login: string };
  labels: { name: string }[];
  created_at: string;
  pull_request?: unknown;
}

export interface GhCommit {
  commit: { author: { name: string; date: string } | null };
  author: { login: string } | null;
}

const BASE = 'https://api.github.com';

export class GitHub {
  constructor(private token?: string) {}

  async get<T>(path: string): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'maintainer-kit',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await fetch(`${BASE}${path}`, { headers });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub API ${res.status} for ${path}: ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  async patch<T>(path: string, body: unknown): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'maintainer-kit',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await fetch(`${BASE}${path}`, { method: 'PATCH', headers, body: JSON.stringify(body) });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub API ${res.status} for ${path}: ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  pull(owner: string, repo: string, n: number): Promise<GhPull> {
    return this.get<GhPull>(`/repos/${owner}/${repo}/pulls/${n}`);
  }

  async pullFiles(owner: string, repo: string, n: number): Promise<GhFile[]> {
    const out: GhFile[] = [];
    let page = 1;
    for (;;) {
      const batch = await this.get<GhFile[]>(
        `/repos/${owner}/${repo}/pulls/${n}/files?per_page=100&page=${page}`,
      );
      out.push(...batch);
      if (batch.length < 100) break;
      page += 1;
    }
    return out;
  }

  async openIssues(owner: string, repo: string): Promise<GhIssue[]> {
    const out: GhIssue[] = [];
    let page = 1;
    for (;;) {
      const batch = await this.get<GhIssue[]>(
        `/repos/${owner}/${repo}/issues?state=open&per_page=100&page=${page}`,
      );
      out.push(...batch.filter((i) => !i.pull_request));
      if (batch.length < 100) break;
      page += 1;
    }
    return out;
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
    const out: GhPull[] = [];
    let page = 1;
    for (;;) {
      const batch = await this.get<GhPull[]>(
        `/repos/${owner}/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`,
      );
      for (const pr of batch) {
        if (pr.merged_at && (!since || pr.merged_at > since)) out.push(pr);
      }
      if (batch.length < 100) break;
      page += 1;
      if (page > 5) break; // cap at 500 closed PRs
    }
    return out;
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
}

export function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const m = slug.match(/^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (!m) throw new Error(`Not a repo slug or GitHub URL: ${slug}`);
  return { owner: m[1], repo: m[2] };
}
