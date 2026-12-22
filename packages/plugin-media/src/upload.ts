/**
 * Storing an upload: check what the file is, hand its bytes to R2 under their own hash, then record it in D1. The
 * upload route and scripts, such as a wiki importer, both store files with {@link storeUpload}.
 */
import { MEDIA_TYPES, mediaReference, type MediaKind } from "@svartz/plugins/media";
import { identify } from "./identify";
import { MEGABYTE, type KindLimits } from "./limits";
import { abandonCopy, claimCopy, findFile, forgetDeletions, migrate, reserveCopy, type Copy, type Database, type StoredFile } from "./store";

/** The slice of Cloudflare's `R2Bucket` the plugin uses. */
export interface Bucket {
  put(key: string, value: ReadableStream | Uint8Array | string, options: {
    readonly sha256?: string;
    readonly httpMetadata?: { readonly contentType: string };
    readonly onlyIf?: { readonly etagDoesNotMatch: string };
  }): Promise<unknown>;
  get(key: string, options: { readonly range?: { readonly offset: number; readonly length: number } }): Promise<{ readonly body: ReadableStream } | null>;
  /** The object without its bytes, or `null` when there is none. */
  head(key: string): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

/** The object that holds a bucket's id. No file's key can be this: they start with a hash. */
const ID_KEY = "svartz-bucket-id";

const ids = new WeakMap<Bucket, Promise<string>>();

/**
 * What the database calls `bucket`: a random id the bucket holds itself, written the first time anyone asks and read
 * once per isolate. A binding's name won't do, since Workers that share the database may each bind their own bucket as
 * `MEDIA`, and a name in the config could be copied from one site to another without anyone noticing.
 */
export function bucketId(bucket: Bucket): Promise<string> {
  let id = ids.get(bucket);
  if (!id) {
    id = readId(bucket);
    id.catch(() => ids.delete(bucket));
    ids.set(bucket, id);
  }
  return id;
}

/** The id `bucket` holds, or `undefined` when nobody asked for one yet. Only reads. */
export async function knownBucketId(bucket: Bucket): Promise<string | undefined> {
  const object = await bucket.get(ID_KEY, {});
  return object ? new Response(object.body).text() : undefined;
}

async function readId(bucket: Bucket): Promise<string> {
  const known = await knownBucketId(bucket);
  if (known) return known;
  // Only the first of several Workers doing this at once gets to write; all of them then read what it wrote.
  await bucket.put(ID_KEY, crypto.randomUUID(), { onlyIf: { etagDoesNotMatch: "*" } });
  const id = await knownBucketId(bucket);
  if (!id) throw new Error(`[media] the bucket doesn't keep its ${ID_KEY} object`);
  return id;
}

/** Where files go: the accounts database and the R2 bucket, as a Worker's bindings or Wrangler's `getPlatformProxy()` give them. */
export interface MediaStorage {
  readonly database: Database;
  readonly bucket: Bucket;
}

/** A file to store. */
export interface Upload {
  /** The SHA-256 of `body`, as 64 lowercase hex digits. R2 checks the bytes against it, so a wrong one stores nothing. */
  readonly hash: string;
  /** How many bytes `body` holds. */
  readonly bytes: number;
  readonly body: ReadableStream<Uint8Array>;
  /** The id of the account the file belongs to. */
  readonly uploader: string;
  /** What this upload may be. */
  readonly limits: KindLimits;
}

/** A stored file, as the upload route answers it. */
export interface Media {
  /** What pages write to show the file: `media:<hash>.<extension>`, with an image's size after it. */
  readonly reference: string;
  /** `<hash>.<extension>`, its name in its URL. */
  readonly name: string;
  /** Its `Content-Type`. */
  readonly type: string;
  readonly bytes: number;
  /** An image's size in pixels. */
  readonly width?: number;
  readonly height?: number;
}

export type UploadRefusal =
  /** Not a type the site stores, or an image whose size can't be found. */
  | "unsupported_type"
  /** A type these limits don't allow. */
  | "type_not_allowed"
  | "too_large"
  /** The bytes aren't those `hash` and `bytes` describe. */
  | "wrong_hash"
  /** A moderator took this file down. */
  | "removed";

export type UploadResult =
  /** `created` is false when the site already knew the file, even if this bucket lacked its bytes until now. */
  | { readonly media: Media; readonly created: boolean; readonly refused?: undefined }
  | { readonly refused: UploadRefusal; readonly message: string };

const refuse = (refused: UploadRefusal, message: string): UploadResult => ({ refused, message });

/** How much of a file is read to tell what it is: past the camera data and colour profile ahead of most photos' sizes. */
const HEAD_BYTES = 512 * 1024;
/** How much of an image the account may upload is read to find its size, when that isn't in {@link HEAD_BYTES}. */
const MEASURED_BYTES = 16 * MEGABYTE;

const PLURALS = { image: "images", video: "videos", file: "PDFs" } as const satisfies Record<MediaKind, string>;

export const fileName = ({ hash, extension }: Pick<StoredFile, "hash" | "extension">): string => `${hash}.${extension}`;

function mediaOf(file: Omit<StoredFile, "removed" | "copies">): Media {
  const name = fileName(file);
  return { reference: mediaReference({ name, size: file.size }), name, type: MEDIA_TYPES[file.extension].type, bytes: file.bytes, ...file.size };
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(chunks.reduce((sum, { byteLength }) => sum + byteLength, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return all;
}

/** Chunks from `reader` until they hold at least `enough` bytes, or the stream ends. */
async function readUpTo(reader: ReadableStreamDefaultReader<Uint8Array>, enough: number): Promise<{ bytes: Uint8Array; ended: boolean }> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (length < enough) {
    const { done, value } = await reader.read();
    if (done) return { bytes: concat(chunks), ended: true };
    chunks.push(value);
    length += value.byteLength;
  }
  return { bytes: concat(chunks), ended: false };
}

/**
 * Workers' identity stream of a stated length, the only kind of stream R2 takes besides a request's own body. It fails
 * when it gets more or fewer bytes.
 */
type FixedLength = new (bytes: number) => TransformStream<Uint8Array, Uint8Array>;

/** Put a file whose first bytes are `head` and whose rest is still in `reader`, without holding it all in memory. */
async function putStream(FixedLengthStream: FixedLength, put: (body: ReadableStream) => Promise<unknown>, head: Uint8Array, reader: ReadableStreamDefaultReader<Uint8Array>, bytes: number): Promise<void> {
  const { readable, writable } = new FixedLengthStream(bytes);
  const writer = writable.getWriter();
  const pump = async () => {
    await writer.write(head);
    for (let read = await reader.read(); !read.done; read = await reader.read()) await writer.write(read.value);
    await writer.close();
  };
  // Either side failing ends the other: a broken upload aborts the put, and a refused put cancels the stream.
  const pumped = pump().catch((error: unknown) => writer.abort(error));
  try {
    await put(readable);
  } finally {
    await pumped.catch(() => undefined);
  }
}

/**
 * Store `upload` in `storage`, once per bucket however often it's sent. Everything is checked against the bytes: the
 * type is read from them, and R2 refuses any that don't hash to `upload.hash`. Permission is the caller's to check. The
 * bytes go to R2 under a key of this upload's own, queued for deletion until D1 says the file is served from it, so one
 * that fails, dies or loses to a takedown or another upload leaves nothing behind and touches nobody else's.
 */
export async function storeUpload({ database, bucket }: MediaStorage, upload: Upload): Promise<UploadResult> {
  await migrate(database);
  const { hash, bytes, limits } = upload;
  const takenDown = () => refuse("removed", "This file was removed from the site and can't be uploaded again.");
  const reader = upload.body.getReader();
  try {
    const known = await findFile(database, hash);
    if (known?.removed) return takenDown();
    const id = await bucketId(bucket);
    const held = known?.copies.get(id);
    // Another bucket's copy isn't this one's, and a bucket can lose an object: then store it as if it were new.
    if (known && held && await bucket.head(held)) return { media: mediaOf(known), created: false };

    let { bytes: head, ended } = await readUpTo(reader, HEAD_BYTES);
    let identified = identify(head);
    const unsupported = () => refuse("unsupported_type", "Upload a PNG, JPEG, GIF, WebP or AVIF image, an MP4 or WebM video, or a PDF.");
    if (!identified) return unsupported();
    const { type, kind } = MEDIA_TYPES[identified.extension];
    const limit = limits[kind];
    if (!limit) return refuse("type_not_allowed", `Your account can't upload ${PLURALS[kind]}.`);
    if (bytes > limit * MEGABYTE) return refuse("too_large", `Your account can upload ${PLURALS[kind]} of up to ${limit} MB.`);
    if (kind === "image" && !identified.size && !ended) {
      const more = await readUpTo(reader, Math.min(bytes, MEASURED_BYTES) - head.byteLength);
      head = concat([head, more.bytes]);
      ended = more.ended;
      identified = identify(head);
    }
    if (!identified || (kind === "image" && !identified.size)) return unsupported();
    const mismatch = () => refuse("wrong_hash", "The file didn't arrive as it was sent. Try again.");
    const { FixedLengthStream } = globalThis as { FixedLengthStream?: FixedLength };
    // Node, under `svartz dev` or in a script, can't stream to R2, so there the rest is read now that the file is
    // allowed, and a byte past its length would show it's longer than it claims.
    const rest = ended || FixedLengthStream ? undefined : await readUpTo(reader, bytes - head.byteLength + 1);
    const whole = ended ? head : rest && concat([head, rest.bytes]);
    if (whole && whole.byteLength !== bytes) return mismatch();

    const file = { hash, bytes, ...identified };
    const copy: Copy = { key: `${fileName(file)}/${crypto.randomUUID()}`, bucket: id, hash };
    const put = (body: ReadableStream | Uint8Array) => bucket.put(copy.key, body, { sha256: hash, httpMetadata: { contentType: type } });
    /** Delete what this upload wrote. When that fails, its place in the queue sees to it. */
    const discard = async () => {
      await abandonCopy(database, copy);
      await bucket.delete(copy.key).then(() => forgetDeletions(database, [copy.key]), (error: unknown) => console.error(`[media] couldn't delete ${copy.key} yet`, error));
    };
    await reserveCopy(database, copy);
    try {
      await (whole ? put(whole) : putStream(FixedLengthStream!, put, head, reader, bytes));
    } catch (error) {
      await discard();
      if (error instanceof Error && /checksum/i.test(error.message)) return mismatch();
      throw error;
    }

    const claimed = await claimCopy(database, copy, file, upload.uploader, held);
    if (claimed) return { media: mediaOf(file), created: claimed.created };
    // Taken down, or stored by someone else, while these bytes were on their way.
    await discard();
    return (await findFile(database, hash))?.copies.has(id) ? { media: mediaOf(file), created: false } : takenDown();
  } finally {
    // Tells the sender to stop when the file was settled before its end.
    await reader.cancel().catch(() => undefined);
  }
}
