/**
 * `@svartz/plugin-submissions/commits`: what the GitHub mirror knows about the content branch's commits, for other
 * plugins to read without touching the mirror's tables or holding GitHub credentials of their own. Page history and
 * Recent changes (`@svartz/plugin-history`) read it.
 *
 * At build time, {@link mirrorsCommits} says whether a vault's submissions plugin keeps the mirror (`sync` set), and
 * {@link commitSource} hands over what reading it takes, for the reader's own server data. At runtime,
 * {@link commitReader} reads the mirror and asks GitHub for what it can't answer: a file's history in the branch's
 * order, commits it doesn't hold, and file content at a commit. Every GitHub request goes through the submissions
 * plugin's credentials and honours the pause it shares with the reconcile poll, so reads never spend the requests the
 * poll keeps for saves; each reader makes at most {@link MAX_GITHUB_READS} of them, unless its maker allows another
 * number. A page's list of changes is kept with GitHub's ETag, so reading one that hasn't changed costs a 304, which
 * GitHub doesn't count against the hourly allowance.
 *
 * Paths are vault paths, such as `guides/setup.md`; the mirror's repository paths stay inside this module. Text from
 * a commit (messages, names) is as GitHub sent it, for whoever shows it to escape.
 */
import {
  getCompilerContributions,
  type NormalizedSvartzPlugin,
  type PluginContext,
  type ServerContext,
  type SvartzPlugin,
} from "@svartz/core";
import { MAX_MARKDOWN_BYTES, PLUGIN_ID } from "./api";
import { appTokens } from "./app";
import { misconfigured } from "./errors";
import { requestGitHub } from "./github";
import { isDatabase, migrate, readBranch, scopeOf, type Mirror } from "./mirror";
import { hasNextPage, pause, readPause, reconcile, resumeAt } from "./reconcile";
import { inVault, list, listedCommit, object, text, type CommitRecord } from "./records";
import type { RouteClaims } from "./claims";
import type { RateLimitOptions } from "./guard";
import type { BuildData, Credentials, ServerOptions } from "./server";

/** What reading a vault's commits takes: JSON, for the reader's server data. Holds no secret, only where they are. */
export interface CommitSource {
  /** `owner/name`. */
  readonly repo: string;
  /** The content branch; the repository's default branch when unset. */
  readonly branch?: string;
  /** The vault's folder in the repository, `""` at its root. */
  readonly root: string;
  readonly credentials: Credentials;
  /** The D1 binding the mirror lives in. */
  readonly database: { readonly env: string };
  /** The deployment environment that means live, which the reconcile poll lists deployments of. */
  readonly environment?: string;
  /** How many saves, and apart from them reverts, one account may make in each period. */
  readonly rateLimit: RateLimitOptions;
}

/** A commit on the content branch. */
export interface Commit {
  readonly sha: string;
  /** The commit on GitHub. */
  readonly url: string;
  /** ISO 8601. */
  readonly committedAt: string;
  /**
   * What it says it changed: for a save the site committed, the note its editor wrote, empty when they wrote none;
   * otherwise the message's first line.
   */
  readonly summary: string;
  /** Its git author, and their GitHub login when GitHub linked the commit to an account. */
  readonly author: { readonly name: string; readonly login: string | null };
  /**
   * The site account behind it, only when the site's own record says so: a save the site committed as this commit,
   * or a submission the site opened as a pull request that this commit merged. Git metadata (the author, the
   * committer, a `Svartz-Account` trailer) is whatever its maker wrote, so it never names an account.
   */
  readonly account: { readonly id: string } | null;
  /** The vault files it changed, as vault paths; `null` while unknown, as for commits read from GitHub's lists. */
  readonly files: readonly string[] | null;
  /**
   * Whether `files` holds every vault file it changed. GitHub lists a commit's files in pages past 300 and stops at
   * 3,000, and only the first page is read, so a larger commit's `files` are a part of them.
   */
  readonly allFiles: boolean;
}

/** The content at a commit, or why there is none to show. */
export type FileAt =
  | { readonly kind: "file"; readonly markdown: string }
  /** Nothing at that path in that commit, as before a page was added. */
  | { readonly kind: "missing" }
  /** Larger than {@link MAX_FILE_BYTES}. */
  | { readonly kind: "too-large" };

/** Where a revision is among a page's changes, as {@link CommitReader.since} finds it. */
export type Since =
  /** `newer` are the SHAs of the page's changes after it, newest first: none when it is the latest. */
  | { readonly kind: "found"; readonly committedAt: string; readonly newer: readonly string[] }
  /** The page's latest change isn't the one asked for. */
  | { readonly kind: "moved" }
  /** GitHub listed every change to the page, and it isn't one. */
  | { readonly kind: "absent" }
  /** Not among the changes searched, and there are older ones. */
  | { readonly kind: "older" };

/** GitHub can't be asked right now: the shared pause holds, this reader's requests are spent, or GitHub failed. */
export class CommitsUnavailable extends Error {
  constructor(message = "GitHub can't be asked right now") {
    super(message);
    this.name = "CommitsUnavailable";
  }
}

/** Reads one request's worth of commits. Make one per request with {@link commitReader}. */
export interface CommitReader {
  /**
   * The commits that changed `path`, a page of {@link GITHUB_PAGE_SIZE} at a time counting from 1, in the branch's
   * order: GitHub's list for the file, which walks the branch's ancestry, with what the mirror knows of each. The mirror can't order
   * them itself: commit times tie and can be backdated, and push deliveries don't name a commit's parents. `more` says
   * whether GitHub may hold older ones. Renames aren't followed: the history of a moved file starts at the move.
   */
  history(path: string, page: number): Promise<{ readonly commits: readonly Commit[]; readonly more: boolean }>;
  /**
   * The changes to `path` since `revision`, searching the newest `pages` pages of its history, one request each.
   * `head`, when given, must still be its latest change. Pages after the first are listed from that latest change, so
   * an edit landing meanwhile can't shift them. Throws {@link CommitsUnavailable} rather than answer from a part.
   */
  since(path: string, revision: string, options: { readonly pages: number; readonly head?: string }): Promise<Since>;
  /**
   * The commits that changed a vault file, newest commit time first, from the mirror only: those whose files it
   * knows. `before` is the sha of the last commit of the previous page; `next` is this page's, when there may be more.
   */
  recent(before?: string): Promise<{ readonly commits: readonly Commit[]; readonly next?: string }>;
  /**
   * The commits the site's records say the account `account` (its id) made, from the mirror only, as
   * {@link recent} pages them: `limit` at a time (default {@link RECENT_PAGE_SIZE}), newest commit time first,
   * `before` the last sha of the previous page. Only those whose files the mirror knows. `files` is every vault file
   * any of its commits changed, most recently changed first, whichever page is asked for. One D1 batch, then one query.
   */
  madeBy(account: string, options?: { readonly before?: string; readonly limit?: number }): Promise<{
    readonly commits: readonly Commit[];
    readonly next?: string;
    readonly files: readonly string[];
  }>;
  /** Whether `sha` is a commit on the content branch of the repository, never one of a fork's. */
  onBranch(sha: string): Promise<boolean>;
  /** The commit `sha`, when it is on the content branch. */
  commit(sha: string): Promise<Commit | undefined>;
  /**
   * The commit that changed `path` before `sha` did, by `sha`'s ancestry as GitHub's list for the file walks it;
   * `undefined` too when `sha` isn't on the content branch.
   */
  previous(path: string, sha: string): Promise<Commit | undefined>;
  /** `path`'s content at commit `sha`; `missing` too when `sha` isn't on the content branch. */
  file(path: string, sha: string): Promise<FileAt>;
  /**
   * `path`'s content at `sha`, the head commit GitHub just named for one of this repository's open pull requests,
   * which needn't be on the content branch. The caller vouches for `sha`: never pass one a reader sent.
   */
  headFile(path: string, sha: string): Promise<FileAt>;
  /**
   * {@link headFile} for each of `paths`, by path, in one request however many there are, plus one for each file
   * GitHub gives only in part that way. Paths GitHub couldn't be asked for right now are absent.
   */
  headFiles(paths: readonly string[], sha: string): Promise<ReadonlyMap<string, FileAt>>;
  /** Have the reconcile poll read GitHub after the answer, when the mirror is stale; it backfills on its first run. */
  refresh(): void;
}

/**
 * GitHub requests one reader may make: what the costliest page, a diff of two revisions the mirror doesn't hold,
 * needs. That is the default branch's name, when neither config nor the mirror knows it, then for each revision the
 * check that the branch holds it, the commit, and the page's file at it.
 */
export const MAX_GITHUB_READS = 7;
/** Commits per page of GitHub's list, its most. */
export const GITHUB_PAGE_SIZE = 100;
/** Commits per page of {@link CommitReader.recent}. */
export const RECENT_PAGE_SIZE = 50;
/** File content larger than this isn't read; a note the editor accepts is far smaller. */
export const MAX_FILE_BYTES = MAX_MARKDOWN_BYTES * 2;
/** File contents a worker keeps: a commit's file never changes. */
const CACHED_FILES = 64;
/** Commits a worker remembers as on the content branch. */
const CACHED_BRANCH_COMMITS = 1024;
/** Git's modes for a file that is one, executable or not: a symlink's is another. */
const REGULAR_FILE_MODES: ReadonlySet<unknown> = new Set([0o100644, 0o100755]);
/** Files one GraphQL request reads. */
const FILES_PER_REQUEST = 20;
/** The longest list of a page's changes kept, in characters: D1 takes no value over 2 MB. */
const MAX_STORED_LIST = 500_000;
const SHA = /^[0-9a-f]{40}$/;

/** The submissions plugin among `plugins` that keeps the mirror: enabled, with a server, and `sync` set. */
function syncing(plugins: readonly unknown[]): ServerOptions | undefined {
  const plugin = (plugins as readonly (SvartzPlugin | NormalizedSvartzPlugin)[]).find(({ id }) => id === PLUGIN_ID);
  const options = plugin?.server?.options as ServerOptions | undefined;
  return plugin && !plugin.disabled && options?.sync ? options : undefined;
}

/** Whether one of a vault's `plugins` is a submissions plugin keeping the GitHub mirror. For a plugin's `forVault`. */
export const mirrorsCommits = (plugins: readonly unknown[]): boolean => syncing(plugins) !== undefined;

/**
 * What reading the vault's commits takes, or `undefined` when no submissions plugin keeps its mirror. Call it from
 * `emitArtifacts` with `enforce: "post"`: the vault's folder in the repository is what the submissions plugin's own
 * `emitArtifacts` read from git.
 */
export function commitSource(ctx: PluginContext): CommitSource | undefined {
  const options = syncing(ctx.plugins ?? ctx.config.plugins ?? []);
  const data = getCompilerContributions(ctx).serverData.get(PLUGIN_ID) as BuildData | undefined;
  if (!options?.sync || !data) return undefined;
  const credentials: Credentials = options.app ? { app: options.app } : { token: options.token! };
  const { environment } = options.sync.live;
  return {
    repo: options.repo,
    ...(options.branch ? { branch: options.branch } : {}),
    root: data.vaultRoot,
    credentials,
    database: options.sync.database,
    ...(environment ? { environment } : {}),
    rateLimit: options.guard.rateLimit,
  };
}

/**
 * The routes the vault's pages hold, hidden and protected ones included, which a page's frontmatter can claim: what
 * `@svartz/plugin-submissions/restore` checks a restored revision against. From `emitArtifacts` with `enforce: "post"`,
 * as {@link commitSource}; `undefined` without the submissions plugin.
 */
export function routeClaimsOf(ctx: PluginContext): RouteClaims | undefined {
  const data = getCompilerContributions(ctx).serverData.get(PLUGIN_ID) as BuildData | undefined;
  return data && { routes: data.routes, aliases: data.aliases, aliasesField: data.aliasesField };
}

interface CommitRow {
  sha: string;
  message: string;
  author_name: string;
  author_login: string | null;
  committed_at: string;
  url: string;
  files: string | null;
  files_complete: number;
}

const COMMIT_COLUMNS = "c.sha, c.message, c.author_name, c.author_login, c.committed_at, c.url, c.files, c.files_complete";

/** The site's record of making a commit: who saved it (`account:<id>`, `identity:<id>` or `null`), and how. */
interface Made {
  owner: string | null;
  kind: "commit" | "pull-request";
}

/**
 * The saves the site recorded as each of the commits `?2` (a JSON array): a direct commit by its sha, a submission by
 * its pull request's merge commit, as the mirror knows it from GitHub's signed deliveries. Earliest save first.
 */
const MADE_BY_SITE = `SELECT sha, owner, kind FROM (
    SELECT e.commit_sha AS sha, e.owner, e.kind, e.saved_at, e.id FROM submissions_edits e
      WHERE e.scope = ?1 AND e.kind = 'commit' AND e.commit_sha IN (SELECT value FROM json_each(?2))
    UNION ALL
    SELECT p.merge_commit AS sha, e.owner, e.kind, e.saved_at, e.id FROM submissions_edits e
      JOIN submissions_pulls p ON p.scope = e.scope AND p.number = e.pull_number
      WHERE e.scope = ?1 AND e.kind = 'pull-request' AND p.merged_at IS NOT NULL
        AND p.merge_commit IN (SELECT value FROM json_each(?2))
  ) ORDER BY saved_at, id`;

/**
 * The commits {@link MADE_BY_SITE} credits to `?2` (`account:<id>`): its direct commits, and the merge commits of the
 * pull requests whose first recorded save is its own. Its parameters are `?1`, the scope, and `?2`.
 */
const MADE_BY_ACCOUNT = `SELECT e.commit_sha FROM submissions_edits e
    WHERE e.scope = ?1 AND e.owner = ?2 AND e.kind = 'commit' AND e.commit_sha IS NOT NULL
  UNION
  SELECT p.merge_commit FROM submissions_edits e JOIN submissions_pulls p ON p.scope = e.scope AND p.number = e.pull_number
    WHERE e.scope = ?1 AND e.owner = ?2 AND e.kind = 'pull-request' AND p.merged_at IS NOT NULL AND p.merge_commit IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM submissions_edits o WHERE o.scope = ?1 AND o.kind = 'pull-request'
        AND o.pull_number = e.pull_number AND (o.saved_at, o.id) < (e.saved_at, e.id))`;

/** The note a saved edit's message carries between its title and its trailers. */
function savedNote(message: string): string {
  const paragraphs = message.trimEnd().split(/\n\s*\n/);
  return paragraphs.slice(1, -1).join("\n\n").trim();
}

/** The token `source`'s credentials authenticate with: the configured one, or the App's installation token, kept. */
export function sourceToken({ repo, credentials }: CommitSource): (env: ServerContext["env"]) => Promise<string> {
  return credentials.app ? appTokens(repo, credentials.app) : async (env) => {
    const value = env[credentials.token.env];
    if (typeof value !== "string" || !value) throw misconfigured(`its server has no ${credentials.token.env} set`);
    return value;
  };
}

/**
 * Reads commits for one vault. The answer makes a {@link CommitReader} per request; installation tokens and file
 * contents are kept across requests in this worker. Pass `token` to share one {@link sourceToken} with a writer. `reads`
 * is how many GitHub requests that reader may make, {@link MAX_GITHUB_READS} by default.
 */
export function commitReader(source: CommitSource, token = sourceToken(source)): (context: ServerContext, reads?: number) => CommitReader {
  const { repo, root } = source;
  const files = new Map<string, FileAt>();
  /** Commits known to be on the content branch. One that is stays on it; one that isn't may land, so it is asked again. */
  const held = new Set<string>();
  const hold = (sha: string) => {
    held.add(sha);
    if (held.size > CACHED_BRANCH_COMMITS) held.delete(held.values().next().value!);
  };
  const repoPath = (path: string) => (root ? `${root}/${path}` : path);
  const vaultPath = (path: string) => (root ? path.slice(root.length + 1) : path);
  const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

  return (context, allowed = MAX_GITHUB_READS) => {
    let reads = 0;
    let mirror: Promise<Mirror> | undefined;
    let branchName: Promise<string> | undefined;

    function mirrorFor(): Promise<Mirror> {
      mirror ??= (async () => {
        const db = context.env[source.database.env];
        if (!isDatabase(db)) throw new CommitsUnavailable(`no D1 database is bound as ${source.database.env}`);
        await migrate(db);
        return { db, scope: scopeOf(repo, root) };
      })();
      return mirror;
    }

    /** Spend one of this reader's requests, unless they're spent or the scope is paused. */
    async function spend(): Promise<void> {
      if (reads >= allowed || await readPause(await mirrorFor()) > Date.now()) throw new CommitsUnavailable();
      reads++;
    }

    /** One request to GitHub's API, as the poll makes them: an answer that says to wait pauses the poll too. */
    async function ask(...request: [method: string, path: string, body?: unknown, accept?: string, headers?: Readonly<Record<string, string>>]): Promise<Response> {
      await spend();
      let response: Response;
      try {
        response = await requestGitHub(await token(context.env), ...request);
      } catch (cause) {
        throw new CommitsUnavailable(cause instanceof Error ? cause.message : String(cause));
      }
      const resume = await resumeAt(response, Date.now());
      if (resume) await pause(await mirrorFor(), resume);
      if (!response.ok && response.status !== 404 && response.status !== 304) throw new CommitsUnavailable(`GitHub answered ${response.status}`);
      return response;
    }

    /** GET `path` below the repository; with `etag`, a 304 when it hasn't changed since. */
    const get = (path: string, accept?: string, etag?: string) =>
      ask("GET", `/repos/${repo}${path}`, undefined, accept, etag ? { "if-none-match": etag } : {});

    /** The content branch: configured, or the default branch's name as the mirror or, once per reader, GitHub says. */
    function branch(): Promise<string> {
      branchName ??= (async () => {
        if (source.branch) return source.branch;
        const known = await readBranch(await mirrorFor());
        if (known) return known;
        const name = text(object(await (await get("")).json().catch(() => undefined))?.default_branch);
        if (!name) throw new CommitsUnavailable("GitHub named no default branch");
        return name;
      })();
      return branchName;
    }

    /** `rows` as commits, each with the account the site's records say made it. */
    async function toCommits(rows: readonly CommitRow[]): Promise<Commit[]> {
      if (rows.length === 0) return [];
      const { db, scope } = await mirrorFor();
      const made = new Map<string, Made>();
      const { results } = await db.prepare(MADE_BY_SITE).bind(scope, JSON.stringify(rows.map(({ sha }) => sha))).all<Made & { sha: string }>();
      for (const { sha, ...record } of results) if (!made.has(sha)) made.set(sha, record);
      return rows.map((row) => {
        const record = made.get(row.sha);
        const account = record?.owner?.startsWith("account:") ? { id: record.owner.slice("account:".length) } : null;
        return {
          sha: row.sha,
          url: row.url,
          committedAt: row.committed_at,
          // A save's message is the site's own, with the editor's note; a merge commit's is whatever GitHub or its merger wrote.
          summary: account && record?.kind === "commit" ? savedNote(row.message) : row.message.split("\n", 1)[0]!.trim(),
          author: { name: row.author_name, login: row.author_login },
          account,
          files: row.files === null ? null : (JSON.parse(row.files) as string[]).map(vaultPath),
          allFiles: row.files !== null && row.files_complete === 1,
        };
      });
    }

    async function rows(where: string, ...values: unknown[]): Promise<CommitRow[]> {
      const { db, scope } = await mirrorFor();
      return (await db.prepare(`SELECT ${COMMIT_COLUMNS} FROM submissions_commits c WHERE c.scope = ? AND ${where}`)
        .bind(scope, ...values).all<CommitRow>()).results;
    }

    /** Commits GitHub listed, with what the mirror knows of each: its files, and the site's record of it. */
    async function listed(records: readonly CommitRecord[]): Promise<Commit[]> {
      if (records.length === 0) return [];
      const known = new Map((await rows("c.sha IN (SELECT value FROM json_each(?))", JSON.stringify(records.map(({ sha }) => sha))))
        .map((row) => [row.sha, row]));
      return toCommits(records.map((record) => known.get(record.sha) ?? {
        sha: record.sha,
        message: record.message,
        author_name: record.authorName,
        author_login: record.authorLogin,
        committed_at: record.committedAt,
        url: record.url,
        files: null,
        files_complete: 0,
      }));
    }

    const newestFirst = "ORDER BY c.committed_at DESC, c.sha DESC";

    /** A page of GitHub's list of a file's commits; `full` when it holds as many as were asked for, so there may be more. */
    interface PathList {
      readonly commits: readonly CommitRecord[];
      readonly full: boolean;
    }

    /**
     * A page of GitHub's list of the commits that changed `path`, from `from` back: the branch, or a commit known to
     * be on it. Every commit listed is an ancestor of `from`, so on the branch too. With `keep`, the list is stored
     * with its ETag, in one row so that a 304 always means the list beside it.
     */
    async function pathList(path: string, from: string, page: number, { size = GITHUB_PAGE_SIZE, keep = false } = {}): Promise<PathList> {
      const request = `/commits?${new URLSearchParams({ sha: from, path: repoPath(path), per_page: String(size), page: String(page) })}`;
      const { db, scope } = await mirrorFor();
      const stored = keep
        ? (await db.prepare("SELECT etag, list FROM submissions_lists WHERE scope = ? AND path = ?").bind(scope, request).all<{ etag: string; list: string }>()).results[0]
        : undefined;
      const response = await get(request, undefined, stored?.etag);
      let answer: PathList;
      if (stored && response.status === 304) {
        answer = JSON.parse(stored.list) as PathList;
      } else {
        const values = response.ok ? list(await response.json()) : [];
        answer = { commits: values.flatMap((value) => listedCommit(value) ?? []), full: values.length === size };
        const etag = response.headers.get("etag");
        const text = JSON.stringify(answer);
        if (keep && response.ok && etag && text.length <= MAX_STORED_LIST) {
          await db.prepare(`INSERT INTO submissions_lists (scope, path, etag, list) VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT (scope, path) DO UPDATE SET etag = excluded.etag, list = excluded.list`).bind(scope, request, etag, text).run();
        }
      }
      for (const { sha } of answer.commits) hold(sha);
      return answer;
    }

    /** Keep `answer` as `path`'s content at `sha`, which never changes. */
    function keepFile(path: string, sha: string, answer: FileAt): FileAt {
      files.set(`${sha}:${path}`, answer);
      // Oldest out first: a Map iterates in insertion order.
      if (files.size > CACHED_FILES) files.delete(files.keys().next().value!);
      return answer;
    }

    /**
     * `paths` at commit `sha` through GitHub's GraphQL API, which reads many files in one request. Absent, for REST to
     * read: a file it gives no whole text of, being too long for it or not UTF-8; one that isn't there; and a symlink,
     * whose text here is the path it points to, while the build and REST read the file at that path.
     */
    async function readTogether(paths: readonly string[], sha: string): Promise<Map<string, FileAt>> {
      const [owner, name] = repo.split("/");
      const variables = Object.fromEntries(paths.map((path, index) => [`f${index}`, repoPath(path)]));
      const names = Object.keys(variables);
      const query = `query($owner: String!, $name: String!, $sha: String!, ${names.map((key) => `$${key}: String!`).join(", ")}) {
        repository(owner: $owner, name: $name) {
          object(expression: $sha) {
            ... on Commit {
              ${names.map((key) => `${key}: file(path: $${key}) { mode object { ... on Blob { text byteSize isTruncated } } }`).join("\n")}
            }
          }
        }
      }`;
      const answer = object(await (await ask("POST", "/graphql", { query, variables: { owner, name, sha, ...variables } })).json().catch(() => undefined));
      const entries = object(object(object(answer?.data)?.repository)?.object);
      // A file that isn't there is an error of its own; any other says GitHub couldn't answer.
      if (!entries || list(answer?.errors).some((error) => object(error)?.type !== "NOT_FOUND")) throw new CommitsUnavailable("GitHub couldn't read the files");
      return new Map(paths.flatMap((path, index): [string, FileAt][] => {
        const entry = object(entries[`f${index}`]);
        const blob = object(entry?.object);
        if (!blob || !REGULAR_FILE_MODES.has(entry?.mode)) return [];
        if (Number(blob.byteSize) > MAX_FILE_BYTES) return [[path, { kind: "too-large" }]];
        const markdown = text(blob.text);
        return markdown === undefined || blob.isTruncated !== false ? [] : [[path, { kind: "file", markdown }]];
      }));
    }

    const reader: CommitReader = {
      async history(path, page) {
        const { commits, full } = await pathList(path, await branch(), page, { keep: true });
        return { commits: await listed(commits), more: full };
      },

      async since(path, revision, { pages, head: expected }) {
        const newer: string[] = [];
        let head: string | undefined;
        for (let page = 1; page <= pages; page++) {
          const { commits, full } = await pathList(path, head ?? await branch(), page, { keep: page === 1 });
          head ??= commits[0]?.sha;
          if (expected !== undefined && head !== expected) return { kind: "moved" };
          const at = commits.findIndex(({ sha }) => sha === revision);
          if (at >= 0) return { kind: "found", committedAt: commits[at]!.committedAt, newer: [...newer, ...commits.slice(0, at).map(({ sha }) => sha)] };
          if (!full) return { kind: "absent" };
          newer.push(...commits.map(({ sha }) => sha));
        }
        return { kind: "older" };
      },

      async recent(before) {
        const cursor = before === undefined ? undefined : (await rows("c.sha = ?", before))[0];
        if (before !== undefined && !cursor) return { commits: [] };
        const page = cursor
          ? await rows(`c.files IS NOT NULL AND (c.committed_at, c.sha) < (?, ?) ${newestFirst} LIMIT ?`, cursor.committed_at, cursor.sha, RECENT_PAGE_SIZE)
          : await rows(`c.files IS NOT NULL ${newestFirst} LIMIT ?`, RECENT_PAGE_SIZE);
        const commits = await toCommits(page);
        return { commits, ...(page.length === RECENT_PAGE_SIZE ? { next: page.at(-1)!.sha } : {}) };
      },

      async madeBy(account, { before, limit = RECENT_PAGE_SIZE } = {}) {
        const { db, scope } = await mirrorFor();
        const owner = `account:${account}`;
        // A `before` the mirror doesn't hold compares with NULL, so it answers no commits.
        const [page, changed] = await db.batch([
          db.prepare(`SELECT ${COMMIT_COLUMNS} FROM submissions_commits c WHERE c.scope = ?1 AND c.files IS NOT NULL
              AND c.sha IN (${MADE_BY_ACCOUNT})
              AND (?3 IS NULL OR (c.committed_at, c.sha) < (SELECT committed_at, sha FROM submissions_commits WHERE scope = ?1 AND sha = ?3))
            ${newestFirst} LIMIT ?4`).bind(scope, owner, before ?? null, limit),
          db.prepare(`SELECT j.value AS path FROM submissions_commits c, json_each(c.files) j
            WHERE c.scope = ?1 AND c.files IS NOT NULL AND c.sha IN (${MADE_BY_ACCOUNT})
            GROUP BY j.value ORDER BY MAX(c.committed_at) DESC, j.value`).bind(scope, owner),
        ]) as [{ results: CommitRow[] }, { results: { path: string }[] }];
        const commits = await toCommits(page.results);
        return {
          commits,
          ...(page.results.length === limit ? { next: page.results.at(-1)!.sha } : {}),
          files: changed.results.map(({ path }) => vaultPath(path)),
        };
      },

      async onBranch(sha) {
        if (!SHA.test(sha)) return false;
        if (held.has(sha)) return true;
        // The mirror holds only commits on the content branch.
        if ((await rows("c.sha = ?", sha)).length > 0) return true;
        const response = await get(`/compare/${sha}...${encodeURIComponent(await branch())}?per_page=1`);
        const status = response.ok ? text(object(await response.json())?.status) : undefined;
        // The branch is at or ahead of the commit: it holds it. A fork's commit, or a stranger, is never behind it.
        const holds = status === "ahead" || status === "identical";
        if (holds) hold(sha);
        return holds;
      },

      async commit(sha) {
        if (!await reader.onBranch(sha)) return undefined;
        const [row] = await rows("c.sha = ?", sha);
        if (row) return (await toCommits([row]))[0];
        const response = await get(`/commits/${sha}`);
        if (!response.ok) return undefined;
        const body = await response.json();
        const record = listedCommit(body);
        const [commit] = record ? await listed([record]) : [];
        if (!commit) return undefined;
        // A rename changed its old path too, as the mirror records it.
        const changed = list(object(body)?.files).flatMap((file) =>
          [text(object(file)?.filename), text(object(file)?.previous_filename)]
            .flatMap((name) => (name !== undefined && inVault(name, root) ? [vaultPath(name)] : [])));
        return { ...commit, files: changed.sort(), allFiles: !hasNextPage(response) };
      },

      async previous(path, sha) {
        if (!await reader.onBranch(sha)) return undefined;
        // GitHub lists `sha` itself first when it changed the file, then the one before.
        const [first, second] = await listed((await pathList(path, sha, 1, { size: 2 })).commits);
        return first?.sha === sha ? second : first;
      },

      async file(path, sha) {
        if (!await reader.onBranch(sha)) return { kind: "missing" };
        return reader.headFile(path, sha);
      },

      async headFile(path, sha) {
        const cached = files.get(`${sha}:${path}`);
        if (cached) return cached;
        const response = await get(`/contents/${encodePath(repoPath(path))}?ref=${sha}`, "application/vnd.github.raw");
        if (response.status === 404) return keepFile(path, sha, { kind: "missing" });
        const bytes = new Uint8Array(await response.arrayBuffer());
        return keepFile(path, sha, bytes.byteLength > MAX_FILE_BYTES
          ? { kind: "too-large" }
          : { kind: "file", markdown: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) });
      },

      async headFiles(paths, sha) {
        const found = new Map<string, FileAt>();
        const wanted = [...new Set(paths)].filter((path) => {
          const cached = files.get(`${sha}:${path}`);
          if (cached) found.set(path, cached);
          return !cached;
        });
        try {
          // One file costs a request either way, and REST gives it whole.
          for (let from = 0; wanted.length > 1 && from < wanted.length; from += FILES_PER_REQUEST) {
            for (const [path, answer] of await readTogether(wanted.slice(from, from + FILES_PER_REQUEST), sha)) found.set(path, keepFile(path, sha, answer));
          }
          for (const path of wanted) if (!found.has(path)) found.set(path, await reader.headFile(path, sha));
        } catch (error) {
          if (!(error instanceof CommitsUnavailable)) throw error;
        }
        return found;
      },

      refresh() {
        context.waitUntil(mirrorFor().then((target) => reconcile({
          mirror: target,
          repo,
          root,
          ...(source.branch ? { branch: source.branch } : {}),
          ...(source.environment ? { environment: source.environment } : {}),
        }, () => token(context.env))).catch((error: unknown) => {
          console.warn(`[submissions] couldn't refresh the GitHub mirror: ${error instanceof Error ? error.message : String(error)}`);
        }));
      },
    };
    return reader;
  };
}
