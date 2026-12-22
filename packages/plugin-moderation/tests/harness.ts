/**
 * The moderation plugin behind Svartz's real server router, beside the real `auth` and `annotations` plugins, on a real
 * D1 from Miniflare. Node only: the server tests use it directly, and the browser tests reach it through the Vite
 * middleware and commands in vitest.config.ts.
 */
import type { Identity } from "@svartz/auth";
import { createServer, type PageResult, type PermissionDeclaration } from "@svartz/core";
import { storeUpload, type Bucket } from "@svartz/plugin-media/server";
import { isVaultSubmission } from "@svartz/plugin-submissions/server";
import { Miniflare } from "miniflare";
import { createHash } from "node:crypto";
import { DEFAULT_REPORTS_PER_HOUR } from "../src/index";
import { PERMISSIONS } from "../src/permissions";
import type { BuildData, ModerationServerOptions } from "../src/server";
import { ORIGIN, PAGES } from "./data";

export { ADA, ALAN, GRACE, ORIGIN, PAGES } from "./data";

const AUTH = "/notes/_svartz/auth";
const SECRET = "test-secret-0123456789-abcdefghijklmnop";

/** What annotations and submissions declare, as auth collects it when they're on the vault. */
const OTHERS: PermissionDeclaration[] = [
  { slug: "annotations:comments:write", name: "Comment", description: "Post comments.", defaults: { "signed-in": "allow" } },
  { slug: "annotations:comments:delete", name: "Delete any comment", description: "Delete anyone's comments." },
  { slug: "submissions:reviews:write", name: "Review submissions", description: "Comment on, review, merge and close submissions." },
];

export interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<Array<{ results: unknown[] }>>;
}
interface Statement {
  bind(...values: unknown[]): Statement;
  all<Row = Record<string, unknown>>(): Promise<{ results: Row[] }>;
  run(): Promise<unknown>;
}

/** A fresh, empty D1 database, and an empty R2 bucket for uploads, or with `name` another vault's. */
export async function createDatabase() {
  const miniflare = new Miniflare({ modules: true, script: "export default {}", d1Databases: ["DB"], r2Buckets: ["MEDIA", "OTHER_MEDIA"] });
  const db = await miniflare.getD1Database("DB") as unknown as Database;
  return { db, bucket: async (name: "MEDIA" | "OTHER_MEDIA" = "MEDIA") => await miniflare.getR2Bucket(name) as unknown as Bucket, dispose: () => miniflare.dispose() };
}

export interface SiteOptions {
  /** The vault's id. */
  readonly vault?: string;
  /** Leave annotations or submissions off the vault. */
  readonly annotations?: boolean;
  readonly submissions?: boolean;
  readonly reportsPerHour?: number;
  /** Bind no `SVARTZ_DB`, so nobody has an account. */
  readonly accounts?: boolean;
  /** The binding annotations keeps comments in. Default `SVARTZ_DB`. */
  readonly comments?: string;
  /** The pages the build published. Default {@link PAGES}. */
  readonly pages?: BuildData["pages"];
  /** The lists of the theme's notices. */
  readonly notices?: BuildData["notices"];
  /** Identity ids config names admins. */
  readonly admins?: readonly string[];
  /** Put the history plugin on the vault, with `garden.md` and `users/grace.md` as its Markdown pages. */
  readonly history?: boolean;
  /** Have the vault hold user pages, so `users/<handle>` is that account's own. */
  readonly userPages?: boolean;
  /** Put the media plugin on the vault, keeping files in this bucket, with the published pages that name each; `shared` when another vault has it too. */
  readonly media?: { readonly bucket: Bucket; readonly shared?: boolean; readonly uses?: Readonly<Record<string, readonly string[]>> };
}

/** What media declares, as auth collects it when media is on the vault. */
const MEDIA_PERMISSIONS: PermissionDeclaration[] = [
  { slug: "media:uploads:delete", name: "Remove uploaded files", description: "Remove uploaded files.", administrative: true },
];

/** What history declares, as auth collects it when history is on the vault. */
const HISTORY_PERMISSIONS: PermissionDeclaration[] = [
  { slug: "history:reverts:write", name: "Revert pages", description: "Revert a page.", administrative: true },
];

/**
 * One vault at /notes with `auth`, `annotations` (comments in `SVARTZ_DB`) and `moderation`, all on `db`, answering
 * like the deployed Worker. The build published {@link PAGES}, and the vault has submissions on `wikiplace/wikiplace.live`.
 */
export function createSite(db: Database, {
  vault = "notes", annotations = true, submissions = true, reportsPerHour = DEFAULT_REPORTS_PER_HOUR, accounts = true, comments = "SVARTZ_DB", pages = PAGES,
  admins = [], history = false, notices, media, userPages = false,
}: SiteOptions = {}) {
  const data: BuildData = {
    pages,
    ...annotations && { annotations: { database: comments } },
    ...submissions && { submissions: { repo: SUBMISSIONS.repo, records: { database: "DB", root: SUBMISSIONS.root } } },
    ...history && { history: { paths: { "garden.md": "garden", "users/grace.md": "users/grace" } } },
    ...notices && { notices },
    ...media && { media: true as const },
    ...media?.shared && { sharesMedia: true as const },
  };
  const options: ModerationServerOptions = { limits: { reportsPerHour } };
  const server = createServer({
    basePath: "/notes",
    vault: { id: vault, mountPath: "/notes", site: { title: "Notes" } },
    servers: [
      {
        id: "auth", eager: true, pages: ["account", "dashboard"], load: () => import("@svartz/auth/server"),
        options: {
          providers: { github: { clientId: "fake-client-id", clientSecret: { env: "PRIVATE_GITHUB_SECRET" } } },
          permissions: [...PERMISSIONS, ...OTHERS, ...history ? HISTORY_PERMISSIONS : [], ...media ? MEDIA_PERMISSIONS : []],
          admins,
          ...userPages && { userPageVault: vault },
        },
        data: { permissions: [], paths: [] },
      },
      ...annotations ? [{ id: "annotations", load: () => import("@svartz/plugin-annotations/server"), options: { database: { env: comments }, reactions: [], moderators: [], limits: { writesPerHour: 30 } } }] : [],
      ...media ? [{ id: "media", load: () => import("@svartz/plugin-media/server"), options: { bucket: { env: "MEDIA" }, buckets: ["MEDIA"], limits: {}, uploadsPerHour: 1 }, data: { uses: media.uses ?? {} } }] : [],
      { id: "moderation", load: () => import("../src/server"), options, data },
    ],
  }, {
    privateEnv: {
      PRIVATE_SVARTZ_SESSION_SECRET: SECRET, PRIVATE_GITHUB_SECRET: "fake-client-secret", DB: db, ...accounts && { SVARTZ_DB: db }, ...media && { MEDIA: media.bucket },
    },
    building: false,
    dev: false,
  });
  const event = (url: string, init: RequestInit = {}) => {
    const request = new Request(new URL(url, ORIGIN), init);
    return { request, url: new URL(request.url), getClientAddress: () => "203.0.113.7" };
  };
  return {
    /** Answer a request to the vault's plugin routes; a full URL, from the browser tests' middleware, names its own origin. */
    fetch: (path: string, init?: RequestInit) => server.handle({ event: event(path, init), resolve: async () => new Response(null, { status: 404 }) }),
    /** The plugin page at `path` as the holder of `cookie` sees it, or `undefined` for the 404. */
    page: async (path: string, cookie = ""): Promise<PageResult | undefined> => server.page(event(path, { headers: { cookie } })),
  };
}

export type Site = ReturnType<typeof createSite>;

/**
 * Sign `person` up with GitHub through auth's real routes, choosing their GitHub handle, and answer the `name=value`
 * session cookie a browser would send back.
 */
export async function signIn(site: Site, person: Identity): Promise<string> {
  const start = await site.fetch(`${AUTH}/start/github/?returnTo=%2Fnotes%2F`);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const cookies = (response: Response) => response.headers.getSetCookie().map((header) => header.split(";")[0]!).filter((pair) => !pair.endsWith("="));
  const user = { id: Number(person.id.split(":")[1]), login: person.handle, name: person.name };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "fake-access-token", token_type: "Bearer" });
    if (url === "https://api.github.com/user") return Response.json(user);
    return realFetch(input, init);
  };
  try {
    const back = await site.fetch(`${AUTH}/callback/github/?code=issued-code&state=${state}`, { headers: { cookie: cookies(start).join("; ") } });
    const pending = cookies(back).find((pair) => pair.startsWith("__Host-svartz-pending="));
    const chosen = pending
      ? await site.fetch(`${AUTH}/handle/`, { method: "POST", headers: { cookie: pending, origin: ORIGIN }, body: new URLSearchParams({ handle: person.handle! }) })
      : back;
    const session = cookies(chosen).find((pair) => pair.startsWith("__Host-svartz-session="));
    if (!session) throw new Error(`sign-in answered ${chosen.status}`);
    return session;
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** Where the vault's submissions go, and where sync records its saves: the repository, and the vault's folder in it. */
export const SUBMISSIONS = { repo: "wikiplace/wikiplace.live", root: "content" } as const;

/**
 * Record that the site saved an edit for a vault at `root`, as submissions' sync does on a save: pull request `number`,
 * or with `commit` a direct commit with that SHA; `owner` is the account id that saved it, or none for a guest.
 */
export async function seedSubmission(db: Database, number: number, root: string = SUBMISSIONS.root, { owner, commit }: { owner?: string; commit?: string } = {}): Promise<void> {
  // Asking migrates submissions' schema.
  await isVaultSubmission({ DB: db }, { database: "DB", repo: SUBMISSIONS.repo, root }, number);
  await db.prepare(`INSERT INTO submissions_edits (id, scope, owner, kind, page, path, commit_sha, pull_number, url, saved_at)
    VALUES (?, ?, ?, ?, '/notes/garden/', 'content/garden.md', ?, ?, ?, '2026-11-02T00:00:00.000Z')`)
    .bind(
      crypto.randomUUID(), `${SUBMISSIONS.repo}:${root}`, owner === undefined ? null : `account:${owner}`, commit ? "commit" : "pull-request",
      commit ?? null, commit ? null : number, `https://github.com/${SUBMISSIONS.repo}/${commit ? `commit/${commit}` : `pull/${number}`}`,
    ).run();
}

/**
 * Mirror pull request `number`, as submissions' sync records GitHub's deliveries: into `base`, the repository's default
 * branch being `main`, and with `mergeCommit`, merged as that commit.
 */
export async function seedPull(db: Database, number: number, { state = "open", base = "main", mergeCommit }: { state?: string; base?: string; mergeCommit?: string } = {}): Promise<void> {
  const scope = `${SUBMISSIONS.repo}:${SUBMISSIONS.root}`;
  const at = "2026-11-03T00:00:00.000Z";
  await isVaultSubmission({ DB: db }, { database: "DB", repo: SUBMISSIONS.repo, root: SUBMISSIONS.root }, number);
  await db.batch([
    db.prepare("INSERT INTO submissions_sync (scope, branch) VALUES (?, 'main') ON CONFLICT DO NOTHING").bind(scope),
    db.prepare(`INSERT OR REPLACE INTO submissions_pulls (scope, number, state, title, head_ref, head_sha, base_ref, url, created_at, updated_at, merged_at, merge_commit)
      VALUES (?, ?, ?, 'Edit', 'svartz/submission/edit/garden', ?, ?, ?, ?, ?, ?, ?)`)
      .bind(scope, number, mergeCommit ? "closed" : state, "f".repeat(40), base, `https://github.com/${SUBMISSIONS.repo}/pull/${number}`, at, at, mergeCommit ? at : null, mergeCommit ?? null),
  ]);
}

/** Mirror commit `sha` on the content branch, changing `files` (paths in the vault), as submissions' sync records it. */
export async function seedCommit(db: Database, sha: string, files: readonly string[]): Promise<void> {
  await isVaultSubmission({ DB: db }, { database: "DB", repo: SUBMISSIONS.repo, root: SUBMISSIONS.root }, 1);
  await db.prepare(`INSERT INTO submissions_commits (scope, sha, message, author_name, author_email, committer_email, committed_at, url, files)
    VALUES (?, ?, 'Edit', 'Grace Hopper', 'grace@example.com', 'noreply@github.com', '2026-11-02T00:00:00Z', ?, ?)`)
    .bind(`${SUBMISSIONS.repo}:${SUBMISSIONS.root}`, sha, `https://github.com/${SUBMISSIONS.repo}/commit/${sha}`, JSON.stringify(files.map((file) => `${SUBMISSIONS.root}/${file}`)))
    .run();
}

/** Files as media stores them, each told apart by `seed`: the start of a PNG, which is all it reads, or a PDF. Answers its name. */
export async function seedUpload(db: Database, bucket: Bucket, uploader: string, seed: number, extension: "png" | "pdf" = "png"): Promise<string> {
  const start = extension === "pdf" ? "%PDF-1.7\n" : "\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x28\0\0\0\x1e";
  const bytes = Buffer.from(`${start}${seed}`, "latin1");
  const hash = createHash("sha256").update(bytes).digest("hex");
  await storeUpload({ database: db, bucket }, { hash, bytes: bytes.byteLength, body: new Blob([bytes]).stream(), uploader, limits: { image: 1, file: 1 } });
  return `${hash}.${extension}`;
}

/** The id of `handle`'s account, as plugins' records name it. */
export async function accountId(db: Database, handle: string): Promise<string> {
  const { results: [row] } = await db.prepare("SELECT id FROM auth_accounts WHERE handle = ?").bind(handle).all<{ id: string }>();
  return row!.id;
}

/**
 * `db` counting its calls in `calls.count` as a Worker invocation's D1 limit does: each query one, and a whole batch
 * one. Hand `database` to the site.
 */
export function counting(db: Database) {
  const calls = { count: 0 };
  const real = new WeakMap<object, Statement>();
  const count = <T>(result: T) => (calls.count++, result);
  const statement = (prepared: Statement): Statement => {
    const wrapped: Statement = {
      bind: (...values) => statement(prepared.bind(...values)),
      all: () => count(prepared.all()),
      run: () => count(prepared.run()),
    };
    real.set(wrapped, prepared);
    return wrapped;
  };
  const database: Database = {
    prepare: (query) => statement(db.prepare(query)),
    batch: (statements) => count(db.batch(statements.map((each) => real.get(each)!))),
  };
  return { database, calls };
}

/** Grant `permission` on the vault to `handle`'s account, as an admin would on the dashboard. */
export async function grant(db: Database, handle: string, permission: string, object = "vault:notes", value = "allow"): Promise<void> {
  await db.prepare(`INSERT INTO auth_grants (actor_type, actor_id, object, permission, value, updated_at)
    SELECT 'account', id, ?, ?, ?, '2026-11-19T00:00:00.000Z' FROM auth_accounts WHERE handle = ?`).bind(object, permission, value, handle).run();
}

/** Store Grace's comment `c1` on garden, through annotations' own schema, for reports about it. */
export async function seedComment(site: Site, db: Database, grace: Identity, id = "c1"): Promise<void> {
  // Any request to annotations migrates its schema.
  await site.fetch("/notes/_svartz/annotations/?page=garden");
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO identities (id, provider, name, handle, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(grace.id, grace.provider, grace.name, grace.handle ?? null, "2026-11-01T00:00:00.000Z"),
    db.prepare(`INSERT INTO annotations (id, vault, page, kind, body, exact, prefix, suffix, start, "end", author_id, created_at)
      VALUES (?, 'notes', 'garden', 'comment', ?, 'roses', '', '', 0, 5, ?, '2026-11-02T00:00:00.000Z')`)
      .bind(id, "Cheap pills at <a href=x>spam</a>", grace.id),
  ]);
}
