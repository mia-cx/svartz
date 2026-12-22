/**
 * Serving a stored file. The page's own origin answers with a stranger's bytes, so a file is only ever what its
 * extension says: its type is one of the few the site stores, `nosniff` holds the browser to it, and the policy lets a
 * file opened by itself run no scripts.
 *
 * A file's content never changes, but whether the site still shows it can. So a browser may keep the bytes and must ask
 * before each use (`no-cache`), and no shared cache may keep them (`private`): SvelteKit's Cloudflare adapter would
 * otherwise put them in the edge cache, where a takedown can't reach. Asking costs one D1 read and answers 304.
 */
import { MEDIA_TYPES, parseMediaName } from "@svartz/plugins/media";
import { fileName, type MediaStorage } from "./upload";
import { findFile } from "./store";

const CACHE_CONTROL = "private, no-cache";
/**
 * For a file opened by itself: no scripts, by the sandbox and by `default-src` both. The rest lets a browser's own image
 * and video pages show it; without `allow-same-origin` a video's page may not load the video.
 */
const CONTENT_SECURITY_POLICY = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox allow-same-origin";

/** Whether an `If-None-Match` header names `etag`, or anything. */
const matches = (header: string | null, etag: string): boolean =>
  header?.split(",").some((each) => ["*", etag].includes(each.trim().replace(/^W\//, ""))) === true;

/** The one byte range a `Range` header asks for, `undefined` to send the whole file, or `null` when it starts past the end. */
function rangeOf(header: string | null, bytes: number): { offset: number; length: number } | undefined | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (!match[1] && !match[2])) return undefined;
  const from = match[1] ? Number(match[1]) : Math.max(bytes - Number(match[2]), 0);
  const to = match[1] && match[2] ? Math.min(Number(match[2]), bytes - 1) : bytes - 1;
  if (match[1] && match[2] && Number(match[2]) < from) return undefined;
  return from > to ? null : { offset: from, length: to - from + 1 };
}

/** The answer to a GET or HEAD of the file `name`, `<hash>.<extension>`: 404 for one the site never had, 410 for one taken down. */
export async function serveFile(request: Request, { database, bucket }: MediaStorage, name: string, failure: (status: number, error: string, message: string) => Response): Promise<Response> {
  const missing = () => failure(404, "not_found", "The site has no such file.");
  const asked = parseMediaName(name);
  const file = asked && await findFile(database, asked.hash);
  if (!file || file.extension !== asked.extension) return missing();
  if (file.removed) return failure(410, "removed", "This file was removed.");

  const { type, kind } = MEDIA_TYPES[file.extension];
  const etag = `"${file.hash}"`;
  const headers = new Headers({ "cache-control": CACHE_CONTROL, etag });
  if (matches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });

  headers.set("content-type", type);
  headers.set("content-disposition", `${kind === "file" ? "attachment" : "inline"}; filename="${name}"`);
  headers.set("content-security-policy", CONTENT_SECURITY_POLICY);
  headers.set("x-content-type-options", "nosniff");
  headers.set("accept-ranges", "bytes");
  // A range of a file that changed since would be nonsense, but this one can't have: only another file's tag differs.
  const ifRange = request.headers.get("if-range");
  const range = !ifRange || ifRange === etag ? rangeOf(request.headers.get("range"), file.bytes) : undefined;
  if (range === null) {
    headers.set("content-range", `bytes */${file.bytes}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${file.bytes}`);
  headers.set("content-length", String(range?.length ?? file.bytes));
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });

  const object = await bucket.get(fileName(file), { ...range && { range } });
  if (!object) {
    console.error(`[media] R2 has no ${name}, though the database lists it`);
    return missing();
  }
  return new Response(object.body, { status, headers });
}
