/**
 * Serving a stored file. The page's own origin answers with a stranger's bytes, so a file is only ever what its
 * extension says: its type is one of the few the site stores, `nosniff` holds the browser to it, and the policy lets a
 * file opened by itself run no scripts.
 *
 * A file's content never changes, but whether the site still shows it can. So a browser may keep the bytes and must ask
 * before each use (`no-cache`), and no shared cache may keep them (`private`): SvelteKit's Cloudflare adapter would
 * otherwise put them in the edge cache, where a takedown can't reach. Asking costs one D1 read and answers 304.
 */
import { MEDIA_TYPES, parseMediaName, type MediaKind } from "@svartz/plugins/media";
import { bucketId, type MediaStorage } from "./upload";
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

/** The media type a request wants most, by the browser element that sent it. Older browsers leave `Sec-Fetch-Dest` out. */
const wantsPicture = ({ headers }: Request): boolean => headers.get("sec-fetch-dest") === "image" || /^image\//.test(headers.get("accept") ?? "");
const wantsPage = ({ headers }: Request): boolean => headers.get("accept")?.includes("text/html") === true;

const REMOVED = { image: "Image removed", video: "Video removed", file: "File removed" } as const satisfies Record<MediaKind, string>;

/**
 * A picture that says the file is gone, which a browser shows in the image's place, since it draws whatever image an
 * answer holds whatever its status. It has no size of its own, so it takes the space the page kept. Its greys read on
 * light and dark alike, because it can't know which the page is.
 */
const removedPicture = (kind: MediaKind): string => `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><rect width="100%" height="100%" fill="#808080" fill-opacity=".14"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" font-family="system-ui, sans-serif" font-size="19" font-weight="700" fill="#7d7d7d">${REMOVED[kind]}</text></svg>`;

/** The 410 for a file that was taken down: a picture where a page shows it, words where a reader opens it, else JSON. */
function removed(request: Request, kind: MediaKind, failure: Failure): Response {
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" };
  if (wantsPicture(request)) return new Response(removedPicture(kind), { status: 410, headers: { ...headers, "content-type": "image/svg+xml" } });
  const message = "This file was removed from the site.";
  if (wantsPage(request)) return new Response(message, { status: 410, headers: { ...headers, "content-type": "text/plain;charset=utf-8" } });
  return failure(410, "removed", message);
}

type Failure = (status: number, error: string, message: string) => Response;

/** The answer to a GET or HEAD of the file `name`, `<hash>.<extension>`: 404 for one the site never had, 410 for one taken down. */
export async function serveFile(request: Request, { database, bucket }: MediaStorage, name: string, failure: Failure): Promise<Response> {
  const missing = () => failure(404, "not_found", "The site has no such file.");
  const asked = parseMediaName(name);
  const file = asked && await findFile(database, asked.hash);
  if (!file || file.extension !== asked.extension) return missing();
  const { type, kind } = MEDIA_TYPES[file.extension];
  if (file.removed) return removed(request, kind, failure);
  // Another vault's bucket may have it. Settled here, so a HEAD and a browser asking about its cached copy hear it too.
  const key = file.copies.get(await bucketId(bucket));
  if (!key) return missing();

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

  const object = await bucket.get(key, { ...range && { range } });
  if (!object) {
    console.error(`[media] R2 has no ${name}, though the database lists it`);
    return missing();
  }
  return new Response(object.body, { status, headers });
}
