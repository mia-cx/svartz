/**
 * The media plugin as deployed: bundled into a real Worker in Miniflare, with a real D1 and R2, and GitHub stubbed for
 * signing in. Uploads stream only in a Worker, so tests go through one.
 */
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, Response as WorkerResponse } from "miniflare";
import sharp from "sharp";
import type { Bucket, Database } from "../src/server";

export const ORIGIN = "https://wiki.test";
export const MEDIA = "/wiki/_svartz/media";
/** The other vault's uploads, in a bucket of its own. */
export const BLOG_MEDIA = "/blog/_svartz/media";
const AUTH = "/wiki/_svartz/auth";

export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A PNG no other call makes, `width` by `height`: each test stores its own file. */
let made = 0;
export const png = (width = 8, height = 6): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: ++made % 256, g: (made >> 8) % 256, b: 90 } } }).png().toBuffer();

export async function startSite() {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./worker.ts", import.meta.url))], bundle: true, write: false, format: "esm", platform: "browser",
    conditions: ["worker"], logLevel: "error",
  });
  /** Who GitHub says is signing in. */
  let person = { id: 0, login: "" };
  const miniflare = new Miniflare({
    // The same Worker deployed twice, as two sites that share accounts are. Both call their own bucket MEDIA.
    workers: (["first", "second"] as const).map((name) => ({
      name, modules: true, script: bundle.outputFiles[0]!.text, compatibilityDate: "2026-01-01",
      d1Databases: { SVARTZ_DB: "accounts" }, r2Buckets: name === "first" ? { MEDIA: "media", BLOG_MEDIA: "blog-media" } : { MEDIA: "second-media" },
      bindings: { PRIVATE_SVARTZ_SESSION_SECRET: "test-secret-0123456789-abcdefghijklmnop", PRIVATE_GITHUB_SECRET: "fake-client-secret" },
      outboundService: (request: { url: string }) => new URL(request.url).hostname === "api.github.com"
        ? WorkerResponse.json({ ...person, name: person.login })
        : WorkerResponse.json({ access_token: "fake-access-token", token_type: "Bearer" }),
    })),
  });
  const db = await miniflare.getD1Database("SVARTZ_DB") as unknown as Database;
  const bucket = await miniflare.getR2Bucket("MEDIA");
  const fetch = (path: string, init: { method?: string; headers?: Record<string, string>; body?: Uint8Array | string } = {}) =>
    miniflare.dispatchFetch(`${ORIGIN}${path}`, { redirect: "manual", ...init });
  /** The same request to the second Worker, which shares only the accounts database. */
  const second = await miniflare.getWorker("second");
  const fetchSecond: typeof fetch = (path, init = {}) => second.fetch(`${ORIGIN}${path}`, { redirect: "manual", ...init } as never) as unknown as ReturnType<typeof fetch>;

  /** Sign `login` up through auth's real routes, with `roles` stored for the account, and answer its session cookie. */
  async function signIn(login: string, roles: readonly string[] = []): Promise<string> {
    person = { id: 1000 + [...login].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7) % 1e9, login };
    type Answer = Awaited<ReturnType<typeof fetch>>;
    const cookies = (response: Answer) => response.headers.getSetCookie().map((header) => header.split(";")[0]!).filter((pair) => !pair.endsWith("="));
    const start = await fetch(`${AUTH}/start/github/?returnTo=%2Fwiki%2F`);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const back = await fetch(`${AUTH}/callback/github/?code=issued-code&state=${state}`, { headers: { cookie: cookies(start).join("; ") } });
    const chosen = await fetch(`${AUTH}/handle/`, {
      method: "POST", headers: { cookie: cookies(back).join("; "), origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body: `handle=${login}`,
    });
    const session = cookies(chosen).find((pair) => pair.startsWith("__Host-svartz-session="));
    if (!session) throw new Error(`sign-in answered ${chosen.status}: ${await chosen.text()}`);
    for (const role of roles) {
      await db.prepare("INSERT OR IGNORE INTO auth_roles (name, created_at) VALUES (?, '2026-12-01T00:00:00.000Z')").bind(role).run();
      await db.prepare(`INSERT INTO auth_role_members (role, account_id, added_at)
        SELECT ?, id, '2026-12-01T00:00:00.000Z' FROM auth_accounts WHERE handle = ?`).bind(role, login).run();
    }
    return session;
  }

  /** Upload `bytes` as `cookie`'s account, naming their own hash unless told otherwise. */
  const upload = (bytes: Uint8Array, cookie: string, { hash = sha256(bytes), headers = {} as Record<string, string>, media = MEDIA, to = fetch } = {}) =>
    to(`${media}/${hash}/`, { method: "PUT", headers: { cookie, origin: ORIGIN, "content-length": String(bytes.byteLength), ...headers }, body: bytes });

  /** The names of the files a bucket holds, one for each copy: a key is a file's name and the copy's own id. */
  const stored = async (among = bucket) => (await among.list()).objects.filter(({ key }) => key.includes("/")).map(({ key }) => key.split("/")[0]!);
  /** The keys of `name`'s copies in the wiki's bucket. */
  const keys = async (name: string) => (await bucket.list({ prefix: name })).objects.map(({ key }) => key);
  const blogBucket = await miniflare.getR2Bucket("BLOG_MEDIA");
  const secondBucket = await miniflare.getR2Bucket("MEDIA", "second");

  /** Let `login`'s account hold `permission` on the wiki, or deny it, as an admin does on the dashboard. */
  const grant = (login: string, permission: string, value: "allow" | "deny" = "allow") => db.prepare(`INSERT INTO auth_grants (actor_type, actor_id, object, permission, value, updated_at)
    SELECT 'account', id, 'vault:wiki', ?, ?, '2026-12-01T00:00:00.000Z' FROM auth_accounts WHERE handle = ?`).bind(permission, value, login).run();

  /** Send the panel's form to `path` below the wiki's uploads as `cookie`'s account. */
  const post = (path: string, cookie: string, form: Record<string, string> = {}, origin = ORIGIN) =>
    fetch(`${MEDIA}/${path}/`, { method: "POST", headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });

  /** The audit log's entries about uploads, oldest first. */
  const audited = async () => (await db.prepare("SELECT actor_handle AS by, action, target FROM auth_audit WHERE action LIKE 'media:%' ORDER BY id").all()).results;

  return { fetch, fetchSecond, secondBucket, signIn, upload, stored, keys, grant, post, audited, blogBucket, db, bucket: bucket as unknown as Bucket, dispose: () => miniflare.dispose() };
}

/** A sideways photo as a phone writes it, with where and with what it was taken. */
export const photo = (format: "jpeg" | "png" | "webp" | "avif" | "gif" = "jpeg", orientation = 6): Promise<Buffer> =>
  sharp({ create: { width: 400, height: 300, channels: 3, background: { r: orientation, g: 90, b: 90 } } }).toFormat(format)
    .withExif({ IFD0: { Make: "PhoneCorp" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" } }).withMetadata({ orientation }).toBuffer();
