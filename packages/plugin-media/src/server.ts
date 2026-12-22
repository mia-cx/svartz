/**
 * The `media` server plugin. Routes, under `<mount>/_svartz/media/`:
 * - `GET` of the base itself answers `{ limits }`: the largest file of each kind the reader may upload, in megabytes, and
 *   none for a guest or an account without `media:uploads:write`. The editor offers uploads by it.
 * - `PUT <sha-256>/`, with the file as the body, stores it for a signed-in account and answers `{ media }`: 201, or 200
 *   when the site already had it. It takes `media:uploads:write` on the vault, a session from `@svartz/auth`, an `Origin`
 *   header naming this site and a `Content-Length`, and each attempt spends one of the account's `uploadsPerHour`.
 *   Naming the hash up front means a file the site has, or took down, is answered without reading it, and R2 checks
 *   the bytes against it as they stream past.
 * - `GET <sha-256>.<extension>/` serves a file to anyone, whole or by range; see `serve.ts` for its headers.
 * - `POST <sha-256>.<extension>/remove/`, a form post from the dashboard, takes the file down everywhere for an account
 *   holding `media:uploads:delete` on the vault, and redirects to the form's `returnTo`, or to its `pendingTo` when the
 *   bytes couldn't be deleted yet. `POST …/allow/` lets a file that was taken down be uploaded again.
 * - `POST remove/` does the same as one file's `remove/` for every file its form names as `file`, all in one transaction.
 *
 * A script stores files without a browser session: call {@link storeUpload} with the site's bindings.
 */
import { ACCOUNTS_DATABASE_ENV, can, readSignIn, type Account } from "@svartz/auth/server";
import { sameSitePath, type EnvReference, type ServerContext, type ServerModuleFactory } from "@svartz/core";
import { MEDIA_TYPES, parseMediaName, type MediaKind } from "@svartz/plugins/media";
import { limitsFor, type KindLimits, type RoleLimits } from "./limits";
import { DELETE_UPLOADS, WRITE_UPLOADS } from "./permissions";
import { serveFile } from "./serve";
import { filesBy, findFiles, migrate, spendUpload, type Database, type FileDetails } from "./store";
import { allow, MOST_AT_ONCE, sweep, takeDown } from "./takedown";
import { bucketId, fileName, storeUpload, type Bucket, type MediaStorage, type UploadRefusal } from "./upload";

export { importStorage, type ImportStorage } from "./importing";
export type { KindLimits, RoleLimits } from "./limits";
export type { Database, Statement } from "./store";
export { storeUpload, type Bucket, type Media, type MediaStorage, type Upload, type UploadRefusal, type UploadResult } from "./upload";

/** The `media` plugin's options. */
export interface MediaOptions {
  /** The R2 bucket binding files are stored in, such as `{ env: "MEDIA" }`. */
  readonly bucket: EnvReference;
  /**
   * The largest file of each kind an account may upload, in megabytes, by the roles it holds: `signed-in` is every
   * account. A role named here replaces that role's default.
   * Default: `{ "signed-in": { image: 10 }, editors: { video: 50, file: 20 } }`.
   */
  readonly limits?: RoleLimits;
  /** Uploads each account may send per clock hour, refused ones included. Default: `60`. */
  readonly uploadsPerHour?: number;
}

/** What the server module receives: the options with every default filled in. */
export interface MediaServerOptions extends Required<MediaOptions> {
  /** The bindings of every bucket the vaults of this app keep uploads in, which a takedown clears together. */
  readonly buckets: readonly string[];
}

/** What the build tells the server: the slugs of the pages that show each file, unpublished and protected ones left out. */
export interface MediaData {
  readonly uses: Readonly<Record<string, readonly string[]>>;
}

/** An uploaded file, as the plugin tells the vault's other plugins. */
export interface UploadedFile {
  readonly kind: MediaKind;
  /** The id of the account that uploaded it. */
  readonly uploader: string;
  /** When the site first got it, as an ISO time. */
  readonly uploadedAt: string;
  readonly removed: boolean;
  /** Whether it was removed but a bucket still holds its bytes. */
  readonly pending: boolean;
  /** The slugs of the published pages that show it. */
  readonly pages: readonly string[];
}

/** One of an account's uploads. */
export interface AccountUpload extends UploadedFile {
  /** Whether only other vaults' buckets hold it, so its address here answers 404. */
  readonly elsewhere: boolean;
}

/** What `context.provided("media")` answers the vault's other plugins. */
export interface MediaProvides {
  /** The files with these names (`<sha-256>.<extension>`) that the site knows, by name, in one database call. */
  files(context: ServerContext, names: readonly string[]): Promise<ReadonlyMap<string, UploadedFile>>;
  /**
   * The first `limit` files, by name, that the account with id `uploader` was the first to upload, removed ones included,
   * newest first, in one database call. `next` is there when older ones follow: pass it as `after` for those. Answers
   * `undefined` for an `after` it never gave.
   */
  uploadsOf(context: ServerContext, uploader: string, limit: number, after?: string): Promise<{ readonly files: ReadonlyMap<string, AccountUpload>; readonly next?: string } | undefined>;
}

const MINUTE_SECONDS = 60;
/** How often one Worker looks for bytes that are due to be deleted. */
const SWEEP_INTERVAL_MS = 60_000;
/** Most bytes of a form post taken: a few paths fit many times over. */
const MAX_FORM_BYTES = 16 * 1024;
const SHA_256 = /^[0-9a-f]{64}$/;
/** The time and SHA-256 of the last file of a list, which the next one starts after. */
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_([0-9a-f]{64})$/;

const STATUSES = {
  unsupported_type: 415, type_not_allowed: 403, too_large: 413, wrong_hash: 400, removed: 410,
} as const satisfies Record<UploadRefusal, number>;

const failure = (status: number, error: string, message: string, headers: Record<string, string> = {}): Response =>
  Response.json({ error, message }, { status, headers: { "cache-control": "no-store", ...headers } });

/** The site's bindings, or the 503 that says which is missing. */
async function storageFor({ env }: ServerContext, { bucket: { env: name } }: MediaServerOptions): Promise<MediaStorage | Response> {
  const database = env[ACCOUNTS_DATABASE_ENV] as Database | undefined;
  if (!database) return failure(503, "misconfigured", `Bind a D1 database as ${ACCOUNTS_DATABASE_ENV}.`);
  const bucket = env[name] as Bucket | undefined;
  if (!bucket) return failure(503, "misconfigured", `Bind an R2 bucket as ${name}.`);
  await migrate(database);
  return { database, bucket };
}

/** The buckets this app's vaults keep uploads in, as far as they're bound. */
const bucketsOf = ({ env }: ServerContext, { buckets }: MediaServerOptions): Bucket[] => buckets.flatMap((name) => (env[name] as Bucket | undefined) ?? []);

/** The signed-in account behind a write from this site that holds `permission` on the vault, or the refusal. `act` ends "can't …". */
async function writer(request: Request, context: ServerContext, options: MediaServerOptions, permission: typeof WRITE_UPLOADS | typeof DELETE_UPLOADS, act: string): Promise<{ account: Account; storage: MediaStorage } | Response> {
  // Browsers name the page's origin on every PUT and POST, so a missing or foreign one is another site, or no browser at all.
  if (request.headers.get("origin") !== new URL(request.url).origin) return failure(403, "cross_origin", "Send this from the site itself.");
  const { account } = await readSignIn(request, context.env);
  const storage = await storageFor(context, options);
  if (storage instanceof Response) return storage;
  if (!account) return failure(401, "signed_out", `Sign in to ${act} files.`);
  if (!await can(account, permission, { vault: context.vault.id }, context.env)) return failure(403, "forbidden", `Your account can't ${act} files here.`);
  return { account, storage };
}

/** What the reader may upload to the vault. */
async function readerLimits(request: Request, context: ServerContext, options: MediaServerOptions): Promise<KindLimits> {
  const { account } = await readSignIn(request, context.env);
  return account && await can(account, WRITE_UPLOADS, { vault: context.vault.id }, context.env) ? limitsFor(account.roles, options.limits) : {};
}

async function upload(request: Request, context: ServerContext, options: MediaServerOptions, hash: string): Promise<Response> {
  const write = await writer(request, context, options, WRITE_UPLOADS, "upload");
  if (write instanceof Response) return write;
  const { account, storage } = write;
  const retryAfter = await spendUpload(storage.database, account.id, options.uploadsPerHour);
  if (retryAfter !== undefined) {
    const minutes = Math.ceil(retryAfter / MINUTE_SECONDS);
    return failure(429, "rate_limited", `You've uploaded a lot of files. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`, { "retry-after": String(retryAfter) });
  }
  const bytes = Number(request.headers.get("content-length") ?? NaN);
  if (!Number.isSafeInteger(bytes)) return failure(411, "length_required", "Send the file's size as Content-Length.");
  if (!request.body || bytes === 0) return failure(400, "empty", "Send the file as the request's body.");

  const result = await storeUpload(storage, { hash, bytes, body: request.body, uploader: account.id, limits: limitsFor(account.roles, options.limits) });
  if (result.refused) return failure(STATUSES[result.refused], result.refused, result.message);
  return Response.json({ media: result.media }, { status: result.created ? 201 : 200, headers: { "cache-control": "no-store" } });
}

/** Take the file `name` down, or allow it again, for a moderator, and go back to where the form says. Without a `name`, the files the form names. */
async function moderate(request: Request, context: ServerContext, options: MediaServerOptions, name: string | undefined, verb: "remove" | "allow"): Promise<Response> {
  const write = await writer(request, context, options, DELETE_UPLOADS, "remove");
  if (write instanceof Response) return write;
  const { account, storage } = write;
  if (Number(request.headers.get("content-length")) > MAX_FORM_BYTES) return failure(413, "too_large", "This form is too long.");
  const form = await request.formData().catch(() => undefined);
  const url = new URL(request.url);
  const to = (field: string) => sameSitePath(String(form?.get(field) ?? ""), url);
  const named = name === undefined ? form?.getAll("file") ?? [] : [name];
  const hashes = [...new Set(named.flatMap((each) => parseMediaName(String(each))?.hash ?? []))];
  if (hashes.length > MOST_AT_ONCE) return failure(400, "too_many", `Remove up to ${MOST_AT_ONCE} files at a time.`);
  const [first] = hashes;
  const result = first === undefined ? "missing" : await (verb === "remove"
    ? takeDown(storage.database, bucketsOf(context, options), context.vault.id, hashes, account)
    : allow(storage.database, context.vault.id, first, account));
  if (result === "missing") return failure(404, "not_found", "The site has no such file.");
  const home = `${context.base.slice(0, -"/_svartz/media".length)}/`;
  const location = (result === "pending" ? to("pendingTo") : undefined) ?? to("returnTo") ?? home;
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

/** `/<name>/`, and `/<name>/remove/` or `/<name>/allow/`, below the plugin's base. */
const FILE_PATH = /^\/([^/]+)\/(?:(remove|allow)\/)?$/;

/** The `media` server module: `server: { module, options }` with {@link MediaServerOptions} and the build's {@link MediaData}. */
const mediaServer: ServerModuleFactory<MediaServerOptions, MediaData | undefined> = (options, data) => {
  let lastSweep = 0;
  /** Delete what takedowns and failed uploads left behind, after the answer: at most once a minute, or `now`. */
  const sweepLater = (context: ServerContext, storage: MediaStorage, now = false) => {
    if (!now && Date.now() - lastSweep < SWEEP_INTERVAL_MS) return;
    lastSweep = Date.now();
    context.waitUntil(sweep(storage.database, bucketsOf(context, options)));
  };

  /** The bindings, for the vault's other plugins. */
  const storageOf = async (context: ServerContext): Promise<MediaStorage> => {
    const storage = await storageFor(context, options);
    if (storage instanceof Response) throw new Error("[svartz:media] a binding is missing");
    return storage;
  };
  /** `file`, called `name`, as the vault's other plugins are told of it. */
  const told = (name: string, kind: MediaKind, { uploader, uploadedAt, removed, pending }: FileDetails): UploadedFile =>
    ({ kind, uploader, uploadedAt, removed, pending, pages: data && Object.hasOwn(data.uses, name) ? data.uses[name]! : [] });

  const provides: MediaProvides = {
    async files(context, names) {
      const asked = names.flatMap((name) => parseMediaName(name) ?? []);
      const known = await findFiles((await storageOf(context)).database, asked.map(({ hash }) => hash));
      return new Map(asked.flatMap(({ name, hash, extension, kind }) => {
        const file = known.get(hash);
        return file?.extension === extension ? [[name, told(name, kind, file)] as const] : [];
      }));
    },
    async uploadsOf(context, uploader, limit, after) {
      const [, uploadedAt, hash] = CURSOR.exec(after ?? "") ?? [];
      if (after !== undefined && hash === undefined) return undefined;
      const { database, bucket } = await storageOf(context);
      const here = await bucketId(bucket);
      // One more than asked for says whether older ones follow.
      const found = await filesBy(database, uploader, limit + 1, hash === undefined ? undefined : { uploadedAt: uploadedAt!, hash });
      const files = found.slice(0, limit);
      const last = files.at(-1);
      return {
        files: new Map(files.map((file) => {
          const name = fileName(file);
          return [name, { ...told(name, MEDIA_TYPES[file.extension].kind, file), elsewhere: file.buckets.length > 0 && !file.buckets.includes(here) }];
        })),
        ...last && found.length > limit && { next: `${last.uploadedAt}_${last.hash}` },
      };
    },
  };

  return {
    provides,
    async handle(request, context) {
      const path = new URL(request.url).pathname.slice(context.base.length);
      if (path === "/") {
        if (request.method !== "GET") return failure(405, "method_not_allowed", "Use GET.", { allow: "GET" });
        return Response.json({ limits: await readerLimits(request, context, options) }, { headers: { "cache-control": "no-store" } });
      }
      if (path === "/remove/") {
        return request.method === "POST" ? moderate(request, context, options, undefined, "remove") : failure(405, "method_not_allowed", "Use POST.", { allow: "POST" });
      }
      const [, name, verb] = FILE_PATH.exec(path) ?? [];
      if (name === undefined) return undefined;
      if (verb) {
        if (request.method !== "POST") return failure(405, "method_not_allowed", "Use POST.", { allow: "POST" });
        return moderate(request, context, options, name, verb as "remove" | "allow");
      }
      if (SHA_256.test(name)) {
        if (request.method !== "PUT") return failure(405, "method_not_allowed", "Use PUT.", { allow: "PUT" });
        return upload(request, context, options, name);
      }
      if (request.method !== "GET" && request.method !== "HEAD") return failure(405, "method_not_allowed", "Use GET.", { allow: "GET, HEAD" });
      const storage = await storageFor(context, options);
      if (storage instanceof Response) return storage;
      const answer = await serveFile(request, storage, name, failure);
      // A removed file still being asked for is the one most worth being sure of.
      sweepLater(context, storage, answer.status === 410);
      return answer;
    },
  };
};

export default mediaServer;
