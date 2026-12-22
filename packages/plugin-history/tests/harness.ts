/**
 * A wiki at /wiki with the real `auth`, `submissions` (a GitHub App syncing into D1) and `history` server plugins
 * behind Svartz's server router, on a real D1 from Miniflare. The mirror fills through the webhook route, with
 * deliveries signed as GitHub signs them; GitHub's REST answers are replayed with the submissions plugin's exchanges.
 */
import { createHmac } from "node:crypto";
import type { Identity } from "@svartz/auth";
import { postReputation } from "@svartz/auth/server";
import { createServer, type PluginPage } from "@svartz/core";
import type { BuildData, ServerOptions } from "@svartz/plugin-submissions/server";
import { Miniflare } from "miniflare";
import { vi } from "vitest";
import type { HistoryData } from "../src/api";
import { PERMISSIONS } from "../src/permissions";
import { createRole } from "../../auth/src/people";
import { setThreshold } from "../../auth/src/reputation";
import { migrate, recordEdit, scopeOf, type Database as MirrorDatabase } from "../../plugin-submissions/src/mirror";
import { permissions } from "../../plugin-submissions/src/permissions";
import { counting } from "../../plugin-submissions/tests/edits-harness";
import {
  API,
  APP_BOT,
  APP_ID,
  APP_KEY,
  blobExchange,
  branchFor,
  commitExchanges,
  committerExchanges,
  DIRECT_COMMIT,
  editExchanges,
  GUIDE_SHA,
  HEAD_COMMIT,
  INSTALLATION_ID,
  INSTALLATION_TOKEN,
  headExchange,
  REPO,
  replayGitHub,
  SUBMISSION_ID,
  tokenExchange,
  type Exchange,
} from "../../plugin-submissions/tests/github-exchanges";

export { replayGitHub } from "../../plugin-submissions/tests/github-exchanges";
export { API, DIRECT_COMMIT, INSTALLATION_TOKEN, REPO, type Exchange };

const ORIGIN = "https://wiki.example";
const AUTH = "/wiki/_svartz/auth";
const SUBMISSIONS_ROUTES = "/wiki/_svartz/submissions";
const WEBHOOK = `${SUBMISSIONS_ROUTES}/github/webhook/`;
const SECRET = "whsec-0123456789abcdef";

/** An admin, so her saves commit straight to `main`. */
export const ADA: Identity = { id: "github:583231", provider: "github", name: "Ada Lovelace", handle: "ada" };
/** A signed-in reader, so her saves open pull request #42. */
export const GRACE: Identity = { id: "github:2", provider: "github", name: "Grace Hopper", handle: "grace" };
/** The note both save with, and the guide as they save it. */
export const NOTE = "Added the time it takes.";
const MARKDOWN = "---\ntitle: Guide\n---\n\n# Guide\n\nSet up the wiki in five minutes.\n";
/** The repository, as every delivery names it. */
const REPOSITORY = { id: 712_345, name: "wikiplace.live", full_name: REPO, owner: { login: "wikiplace" }, default_branch: "main" };

/** The published Markdown page every test reads the history of. The vault also holds `secret.md`, which it hides. */
export const GUIDE = { slug: "guide", path: "guide.md", href: "/wiki/guide/", title: "Guide" };
/** A second published page, `setup.md`. */
export const SETUP = { slug: "setup", path: "setup.md", href: "/wiki/setup/", title: "Setup" };
/** Ada's user page, in the vault's `users/` folder. */
export const ADA_PAGE = { slug: "users/ada", path: "users/ada.md", href: "/wiki/users/ada/", title: "Ada Lovelace" };
/** Grace's user page, written as SVX: published, with no revision history of its own. */
export const GRACE_PAGE = { slug: "users/grace", path: "users/grace.svx", href: "/wiki/users/grace/", title: "Grace Hopper" };
/** A reader who isn't an admin, with a user page in Markdown. */
export const ALAN: Identity = { id: "github:3", provider: "github", name: "Alan Turing", handle: "alan" };
export const ALAN_PAGE = { slug: "users/alan", path: "users/alan.md", href: "/wiki/users/alan/", title: "Alan Turing" };

/** The routes the build allocated: the guide's, and a hidden note's. */
const ROUTES = { guide: { slug: "guide", href: "/wiki/guide/" }, secret: { slug: "secret", href: null } };

const HISTORY: HistoryData = {
  source: {
    repo: REPO,
    branch: "main",
    root: "content",
    credentials: { app: { id: APP_ID, privateKey: { env: "SVARTZ_GITHUB_APP_KEY" }, installation: INSTALLATION_ID } },
    database: { env: "SVARTZ_DB" },
    rateLimit: { limit: 100, period: 60 },
  },
  claims: { routes: ROUTES, aliases: {}, aliasesField: "aliases" },
  notes: [GUIDE, SETUP, ADA_PAGE, GRACE_PAGE, ALAN_PAGE],
  preview: { linkResolution: "shallowest", mountPath: "/wiki", tagsRoute: "tags", attachments: [], sharedNames: [] },
};

const SUBMISSIONS: ServerOptions = {
  repo: REPO,
  branch: "main",
  labels: [],
  app: { id: APP_ID, privateKey: { env: "SVARTZ_GITHUB_APP_KEY" }, installation: INSTALLATION_ID },
  guard: { rateLimit: { limit: 100, period: 60 } },
  mode: "permission",
  sync: { database: { env: "SVARTZ_DB" }, webhookSecret: { env: "SVARTZ_GITHUB_WEBHOOK_SECRET" }, live: { workflow: "deploy.yml" } },
};

const SUBMISSIONS_BUILD: BuildData = {
  commit: "7638417db6d59f3c431d3e1f261cc637155684cd",
  pages: { "/wiki/guide/": "content/guide.md" },
  routes: ROUTES,
  aliases: {},
  aliasesField: "aliases",
  passwordGroups: [],
  vaultRoot: "content",
  folders: [""],
  links: [{ ...GUIDE, link: "Guide" }],
  preview: HISTORY.preview,
};

/** A save's commit message as the site writes it: what it changed, the editor's `note`, and the account's trailer. */
export const siteMessage = (note: string, account: string, path = "content/guide.md") =>
  `Edit ${path}\n\n${note}\n\nSvartz-Account: ${account}`;

/** A commit, as a test describes it; `at` is minutes past 10:00 on 19 November 2026, UTC. */
export interface TestCommit {
  readonly sha: string;
  readonly message: string;
  readonly at: number;
  readonly author: { readonly name: string; readonly email: string; readonly login?: string };
  /** The App's bot by default, as on a save the site committed. */
  readonly committer?: { readonly name: string; readonly email: string };
  /** Repository paths it changed. */
  readonly files: readonly string[];
}

export const GITHUB_WEB = { name: "GitHub", email: "noreply@github.com" };
const time = (minutes: number) => new Date(Date.UTC(2026, 10, 19, 10, minutes)).toISOString().replace(/\.000Z$/, "Z");

/** `commit` as a `push` delivery lists it. */
const pushed = (commit: TestCommit) => ({
  id: commit.sha,
  tree_id: "0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e",
  distinct: true,
  message: commit.message,
  timestamp: time(commit.at),
  url: `https://github.com/${REPO}/commit/${commit.sha}`,
  author: { name: commit.author.name, email: commit.author.email, ...(commit.author.login ? { username: commit.author.login } : {}) },
  committer: commit.committer ?? APP_BOT,
  added: [],
  removed: [],
  modified: commit.files,
});

/** `commit` as GitHub's REST API lists it, with its files as `GET /commits/<sha>` answers. */
export const listed = (commit: TestCommit) => ({
  sha: commit.sha,
  html_url: `https://github.com/${REPO}/commit/${commit.sha}`,
  commit: {
    message: commit.message,
    author: { name: commit.author.name, email: commit.author.email, date: time(commit.at) },
    committer: { ...(commit.committer ?? APP_BOT), date: time(commit.at) },
  },
  author: commit.author.login ? { login: commit.author.login, id: 7, type: "User" } : null,
  files: commit.files.map((filename) => ({ filename, status: "modified" })),
});

/** GitHub listing the commits that changed `path`, from `from` back, page `page` of `perPage`. */
export const historyExchange = (path: string, commits: readonly TestCommit[], { from = "main", page = 1, perPage = 100, headers = {} as Record<string, string>, ifNoneMatch = undefined as string | undefined } = {}): Exchange => ({
  request: { method: "GET", url: `${API}/commits?${new URLSearchParams({ sha: from, path, per_page: String(perPage), page: String(page) })}`, ...ifNoneMatch !== undefined && { ifNoneMatch } },
  authorization: `Bearer ${INSTALLATION_TOKEN}`,
  response: { status: 200, json: commits.map(listed), headers },
});

/** GitHub saying the list {@link historyExchange} answered with `etag` hasn't changed. */
export const unchangedExchange = (path: string, etag: string): Exchange => {
  const { request, authorization } = historyExchange(path, [], { ifNoneMatch: etag });
  return { request, authorization, response: { status: 304, headers: { etag } } };
};

/** GitHub answering `GET /commits/<sha>` for `commit`, with its files, or their first page when `headers` link the next. */
export const commitExchange = (commit: TestCommit, headers: Record<string, string> = {}): Exchange => ({
  request: { method: "GET", url: `${API}/commits/${commit.sha}` },
  authorization: `Bearer ${INSTALLATION_TOKEN}`,
  response: { status: 200, json: listed(commit), headers },
});

/** GitHub's `Link` header on the first page of a commit's files, when it has more than one. */
export const moreFiles = (sha: string) => ({
  link: `<${API}/commits/${sha}?page=2>; rel="next", <${API}/commits/${sha}?page=2>; rel="last"`,
});

/** GitHub saying whether `main` holds commit `sha`: `ahead` (or `identical`) when it does. */
export const compareExchange = (sha: string, status = "ahead"): Exchange => ({
  request: { method: "GET", url: `${API}/compare/${sha}...main?per_page=1` },
  authorization: `Bearer ${INSTALLATION_TOKEN}`,
  response: { status: 200, json: { status, ahead_by: 1, behind_by: 0, total_commits: 1, commits: [], files: [] } },
});

/** GitHub answering `path` at commit `sha` with `markdown`. */
export const contentExchange = (path: string, sha: string, markdown: string): Exchange => ({
  request: { method: "GET", url: `${API}/contents/${path}?ref=${sha}` },
  authorization: `Bearer ${INSTALLATION_TOKEN}`,
  response: { status: 200, raw: markdown },
});

/** The history reader's first GitHub request in a worker: its installation token. */
export const firstToken = tokenExchange("2099-01-01T00:00:00Z");

/** The reconcile poll's first run, which backfills: every list, `commits` answering the vault's latest commits. */
export function backfill(commits: readonly TestCommit[]): Exchange[] {
  const list = (url: string, json: unknown): Exchange => ({
    request: { method: "GET", url: `${API}${url}` },
    authorization: `Bearer ${INSTALLATION_TOKEN}`,
    response: { status: 200, json, headers: { etag: `W/"${url}"` } },
  });
  return [
    list("/actions/runs?branch=main&per_page=100", { total_count: 0, workflow_runs: [] }),
    list("/deployments?per_page=100", []),
    list("/pulls?state=all&base=main&sort=updated&direction=desc&per_page=100", []),
    list("/commits?sha=main&path=content&per_page=100", commits.map(listed)),
    list("/issues/comments?sort=updated&direction=desc&per_page=100", []),
    list("/pulls/comments?sort=updated&direction=desc&per_page=100", []),
  ];
}

interface Database {
  prepare(query: string): { bind(...values: unknown[]): { all(): Promise<{ results: Record<string, unknown>[] }> } };
}

const disposers: Array<() => Promise<void>> = [];

/** End every site a test made: its background work first, then its database. */
export async function disposeSites(): Promise<void> {
  for (const dispose of disposers.splice(0)) await dispose();
}

/**
 * A wiki whose content branch is `main`, or with `defaultBranch`, the repository's default branch, unnamed in config.
 * An account reverts at most `revertsPerMinute` times a minute.
 */
export async function createSite({ defaultBranch = false, revertsPerMinute = 100, aliases = {} as HistoryData["claims"]["aliases"] } = {}) {
  const unnamed = <T extends { branch?: string }>({ branch: _, ...rest }: T) => rest;
  const source = { ...HISTORY.source, rateLimit: { limit: revertsPerMinute, period: 60 } };
  const history: HistoryData = { ...HISTORY, claims: { ...HISTORY.claims, aliases }, source: defaultBranch ? unnamed(source) : source };
  const submissions = defaultBranch ? unnamed(SUBMISSIONS) : SUBMISSIONS;
  const miniflare = new Miniflare({ modules: true, script: "export default {}", d1Databases: ["SVARTZ_DB"] });
  disposers.push(() => miniflare.dispose());
  const { database: counted, calls: d1 } = counting(await miniflare.getD1Database("SVARTZ_DB"));
  const db = counted as unknown as Database & MirrorDatabase;
  /**
   * The user pages the last build found, by handle. Auth reads this same object on every request, so a test adds a
   * page once its account exists, as a rebuild would: a page that exists first would take the handle.
   */
  const userPages: Record<string, string | null> = {};
  const server = createServer({
    basePath: "/wiki",
    vault: { id: "wiki", mountPath: "/wiki", site: { title: "Wiki" } },
    servers: [
      {
        id: "auth",
        eager: true,
        pages: ["account", "dashboard", "groups"],
        load: () => import("@svartz/auth/server"),
        options: {
          providers: { github: { clientId: "fake-client-id", clientSecret: { env: "PRIVATE_GITHUB_SECRET" } } },
          admins: [ADA.id],
          permissions: [...permissions(false), ...PERMISSIONS],
          userPages: "users",
          userPageVault: "wiki",
        },
        data: { permissions: [], paths: [], userPages },
      },
      { id: "submissions", load: () => import("@svartz/plugin-submissions/server"), options: submissions, data: SUBMISSIONS_BUILD },
      { id: "history", pages: ["history", "changes", "contributions"], load: () => import("../src/server"), data: history },
    ],
  }, {
    privateEnv: {
      PRIVATE_SVARTZ_SESSION_SECRET: "test-secret-0123456789-abcdefghijklmnop",
      PRIVATE_GITHUB_SECRET: "fake-client-secret",
      SVARTZ_GITHUB_APP_KEY: APP_KEY.pkcs1,
      SVARTZ_GITHUB_WEBHOOK_SECRET: SECRET,
      SVARTZ_DB: db,
    },
    building: false,
    dev: false,
  });
  /** Work the server kept alive after answering, as a Worker's `waitUntil` does. */
  const background: Promise<unknown>[] = [];
  const event = (path: string, init: RequestInit = {}) => {
    const request = new Request(`${ORIGIN}${path}`, init);
    return { request, url: new URL(request.url), getClientAddress: () => "203.0.113.7", platform: { ctx: { waitUntil: (promise: Promise<unknown>) => background.push(promise) } } };
  };
  const request = (path: string, init: RequestInit = {}) => server.handle({ event: event(path, init), resolve: async () => new Response("page") });
  /** Wait for the work kept alive after every answer so far. */
  const settle = async () => {
    while (background.length > 0) await Promise.all(background.splice(0));
  };
  disposers.unshift(settle);

  /** The plugin page at `path`, as the reader `init` sends, or `undefined` for the theme's 404. */
  async function page(path: string, init: RequestInit = {}): Promise<PluginPage | undefined> {
    const result = await server.page(event(path, init));
    if (result && "redirect" in result) throw new Error(`unexpected redirect to ${result.redirect}`);
    return result;
  }

  /** Where the plugin page at `path` redirects, or `undefined` when it doesn't. */
  async function redirectOf(path: string): Promise<string | undefined> {
    const result = await server.page(event(path));
    return result && "redirect" in result ? result.redirect : undefined;
  }

  /**
   * Record that the site committed each of `shas` for the account `account`, as the submissions plugin records a
   * direct commit from its save route: many saves without replaying GitHub for each. Push each with a message of
   * {@link siteMessage}'s form, as the site writes it.
   */
  async function recordCommits(account: string, shas: readonly string[]): Promise<void> {
    const mirror = { db, scope: scopeOf(REPO, "content") };
    await migrate(db);
    for (const [index, sha] of shas.entries()) {
      await recordEdit(mirror, {
        id: sha.slice(-32),
        owner: `account:${account}`,
        kind: "commit",
        page: GUIDE.href,
        path: "content/guide.md",
        commit: sha,
        pull: null,
        url: `https://github.com/${REPO}/commit/${sha}`,
        savedAt: new Date(Date.UTC(2026, 10, 19, 9, 0, index)).toISOString(),
        newPage: false,
      });
    }
  }

  /** Publish `handle`'s user page at `users/<handle>`, as the next build would find it. */
  const addUserPage = (handle: string, href: string) => {
    userPages[handle] = href;
  };

  /** Give the account `account` a new page's points, through auth's reputation API. */
  const earnPage = (account: string, ref: string) => postReputation({ SVARTZ_DB: db }, { kind: "page", to: { account }, ref });

  /** Allow the account `handle` `permission` on `object`, such as `page:wiki/guide`, as an admin would on the dashboard. */
  async function grant(handle: string, permission: string, object: string): Promise<void> {
    await db.prepare(`INSERT INTO auth_grants (actor_type, actor_id, object, permission, value, updated_at)
      SELECT 'account', id, ?, ?, 'allow', '2026-11-19T00:00:00.000Z' FROM auth_accounts WHERE handle = ?`).bind(object, permission, handle).all();
  }

  /** Make the role `role`, given at `score` points, as an admin would on the dashboard. */
  async function threshold(role: string, score: number): Promise<void> {
    const admin = { id: "test", handle: "test" };
    await createRole(db as never, admin, role);
    await setThreshold(db as never, admin, { role, score });
  }

  /** Deliver GitHub's event `event` with `payload`, signed with the webhook secret. */
  async function deliver(event: string, payload: Record<string, unknown>): Promise<void> {
    const body = JSON.stringify({ ...payload, repository: REPOSITORY, sender: { login: "ada", id: 583_231 } });
    const response = await request(WEBHOOK, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
      },
    });
    if (response.status !== 204) throw new Error(`the ${event} delivery answered ${response.status}`);
  }

  /** Deliver a push of `commits` to `main`. */
  const push = (commits: readonly TestCommit[]) =>
    deliver("push", { ref: "refs/heads/main", commits: commits.map(pushed), head_commit: pushed(commits.at(-1)!) });

  /** Deliver pull request #42's merge into `main` as `mergeCommit`. */
  const merged = (mergeCommit: string) => deliver("pull_request", {
    action: "closed",
    number: 42,
    pull_request: {
      number: 42,
      state: "closed",
      title: "Edit content/guide.md",
      user: { login: APP_BOT.name, id: 41_898_282, type: "Bot" },
      html_url: `https://github.com/${REPO}/pull/42`,
      head: { ref: branchFor("wiki-guide"), sha: "4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f" },
      base: { ref: "main", sha: HEAD_COMMIT },
      created_at: "2026-11-19T11:00:00Z",
      updated_at: "2026-11-19T11:40:00Z",
      closed_at: "2026-11-19T11:40:00Z",
      merged_at: "2026-11-19T11:40:00Z",
      merge_commit_sha: mergeCommit,
    },
  });

  /** Save the guide from the site as `cookie`'s account, through the submissions plugin's edit route. */
  async function save(cookie: string, exchanges: readonly Exchange[], answer: Record<string, unknown>): Promise<void> {
    const replay = replayGitHub(exchanges, INSTALLATION_TOKEN);
    const response = await request(`${SUBMISSIONS_ROUTES}/edit/`, {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: JSON.stringify({ submissionId: SUBMISSION_ID, page: GUIDE.href, markdown: MARKDOWN, note: NOTE, sha: GUIDE_SHA }),
    });
    const body = await response.json() as Record<string, unknown>;
    if (response.status !== 201 || replay.pending.length > 0) throw new Error(`the save answered ${response.status}: ${JSON.stringify(body)}`);
    for (const [key, value] of Object.entries(answer)) if (body[key] !== value) throw new Error(`the save answered ${JSON.stringify(body)}`);
    vi.unstubAllGlobals();
  }

  /** Ada, an admin, saves the guide from the site: the site commits {@link DIRECT_COMMIT} to `main` and records it. */
  const adaCommits = (ada: { id: string; cookie: string }) => save(ada.cookie, [
    tokenExchange("2099-01-01T00:00:00Z"),
    ...committerExchanges,
    headExchange(),
    blobExchange("content/guide.md", HEAD_COMMIT, GUIDE_SHA),
    ...commitExchanges({
      path: "content/guide.md",
      markdown: MARKDOWN,
      message: `Edit content/guide.md\n\n${NOTE}\n\nCo-authored-by: Ada Lovelace <583231+ada@users.noreply.github.com>\nSvartz-Account: ${ada.id}`,
      author: { name: "Ada Lovelace", email: "ada@users.noreply.wiki.example" },
    }),
  ], { kind: "commit", sha: DIRECT_COMMIT });

  /** Grace saves the guide from the site: the site opens pull request #42 and records it. */
  const graceOpensPullRequest = (grace: { cookie: string }) => save(grace.cookie, [
    tokenExchange("2099-01-01T00:00:00Z"),
    ...editExchanges({
      markdown: MARKDOWN,
      note: NOTE,
      pageUrl: `${ORIGIN}${GUIDE.href}`,
      branch: branchFor("wiki-guide"),
      author: { name: "Grace Hopper", email: "2+grace@users.noreply.github.com" },
      credit: "by [Grace Hopper](<https://github.com/grace>) (signed in with GitHub)",
      // `main` is configured, so nothing asks for the default branch, and nothing labels.
    }).filter(({ request }) => request.url !== API && !request.url.endsWith("/labels")),
  ], { kind: "pull-request", number: 42 });

  /** Give `person` an account through auth's real sign-in; answer its id and session cookie. */
  async function signUp(person: Identity): Promise<{ id: string; cookie: string }> {
    const user = { id: Number(person.id.split(":")[1]), login: person.handle, name: person.name };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "fake-access-token", token_type: "Bearer" });
      if (url === "https://api.github.com/user") return Response.json(user);
      return new Response(null, { status: 404 });
    });
    const cookies = (response: Response) => response.headers.getSetCookie().map((header) => header.split(";")[0]!).filter((pair) => !pair.endsWith("="));
    const start = await request(`${AUTH}/start/github/`);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const callback = await request(`${AUTH}/callback/github/?code=issued-code&state=${state}`, { headers: { cookie: cookies(start).join("; ") } });
    const chosen = await request(`${AUTH}/handle/`, {
      method: "POST",
      headers: { cookie: cookies(callback).join("; "), origin: ORIGIN },
      body: new URLSearchParams({ handle: person.handle! }),
    });
    vi.unstubAllGlobals();
    const { results: [row] } = await db.prepare("SELECT id FROM auth_accounts WHERE handle = ?").bind(person.handle).all();
    return { id: row!.id as string, cookie: cookies(chosen).find((pair) => pair.startsWith("__Host-svartz-session="))! };
  }

  return {
    page, redirectOf, request, push, merged, signUp, adaCommits, graceOpensPullRequest, settle, recordCommits, addUserPage, earnPage,
    threshold, grant, db, d1,
  };
}

/** A page's HTML as the text a reader sees: tags dropped, character references decoded, white space collapsed. */
export const text = (html: string) =>
  html.replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code))).replace(/\s+/g, " ").trim();

/** The rows a history or changes page lists, as text, in order. */
export const rows = (page: PluginPage | undefined) =>
  (page?.html.split('<li class="sv-history-row">').slice(1) ?? []).map((row) => text(row.split("</li>")[0]!));
