/**
 * The `media` server plugin. Routes, under `<mount>/_svartz/media/`:
 * - `PUT <sha-256>/`, with the file as the body, stores it for a signed-in account and answers `{ media }`: 201, or 200
 *   when the site already had it. It takes `media:uploads:write` on the vault, a session from `@svartz/auth`, an `Origin`
 *   header naming this site and a `Content-Length`, and each attempt spends one of the account's `uploadsPerHour`.
 *   Naming the hash up front means a file the site has, or took down, is answered without reading it, and R2 checks
 *   the bytes against it as they stream past.
 * - `GET <sha-256>.<extension>/` serves a file to anyone, whole or by range; see `serve.ts` for its headers.
 *
 * A script stores files without a browser session: call {@link storeUpload} with the site's bindings.
 */
import { ACCOUNTS_DATABASE_ENV, can, readSignIn } from "@svartz/auth/server";
import type { EnvReference, ServerContext, ServerModuleFactory } from "@svartz/core";
import { limitsFor, type RoleLimits } from "./limits";
import { WRITE_UPLOADS } from "./permissions";
import { serveFile } from "./serve";
import { migrate, spendUpload, type Database } from "./store";
import { storeUpload, type Bucket, type MediaStorage, type UploadRefusal } from "./upload";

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
export type MediaServerOptions = Required<MediaOptions>;

const MINUTE_SECONDS = 60;
const SHA_256 = /^[0-9a-f]{64}$/;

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

async function upload(request: Request, context: ServerContext, options: MediaServerOptions, hash: string): Promise<Response> {
  // Browsers name the page's origin on every PUT, so a missing or foreign one is another site, or no browser at all.
  if (request.headers.get("origin") !== new URL(request.url).origin) return failure(403, "cross_origin", "Upload from this site.");
  const { account } = await readSignIn(request, context.env);
  const storage = await storageFor(context, options);
  if (storage instanceof Response) return storage;
  if (!account) return failure(401, "signed_out", "Sign in to upload files.");
  if (!await can(account, WRITE_UPLOADS, { vault: context.vault.id }, context.env)) return failure(403, "forbidden", "Your account can't upload files here.");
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

/** `/<name>/`, below the plugin's base. */
const FILE_PATH = /^\/([^/]+)\/$/;

/** The `media` server module: `server: { module, options }` with {@link MediaServerOptions}. */
const mediaServer: ServerModuleFactory<MediaServerOptions> = (options) => async (request, context) => {
  const name = FILE_PATH.exec(new URL(request.url).pathname.slice(context.base.length))?.[1];
  if (name === undefined) return undefined;
  if (SHA_256.test(name)) {
    if (request.method !== "PUT") return failure(405, "method_not_allowed", "Use PUT.", { allow: "PUT" });
    return upload(request, context, options, name);
  }
  if (request.method !== "GET" && request.method !== "HEAD") return failure(405, "method_not_allowed", "Use GET.", { allow: "GET, HEAD" });
  const storage = await storageFor(context, options);
  return storage instanceof Response ? storage : serveFile(request, storage, name, failure);
};

export default mediaServer;
