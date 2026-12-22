/**
 * Storing an upload: check what the file is, hand its bytes to R2 under their own hash, then record it in D1. The
 * upload route and scripts, such as a wiki importer, both store files with {@link storeUpload}.
 */
import { MEDIA_TYPES, mediaReference, type MediaKind } from "@svartz/plugins/media";
import { identify } from "./identify";
import { MEGABYTE, type KindLimits } from "./limits";
import { findFile, forgetPurges, migrate, nextGeneration, recordFile, type Database, type StoredFile } from "./store";

/** The slice of Cloudflare's `R2Bucket` the plugin uses. */
export interface Bucket {
  put(key: string, value: ReadableStream | Uint8Array, options: { readonly sha256: string; readonly httpMetadata: { readonly contentType: string } }): Promise<unknown>;
  get(key: string, options: { readonly range?: { readonly offset: number; readonly length: number } }): Promise<{ readonly body: ReadableStream } | null>;
  /** The object without its bytes, or `null` when there is none. */
  head(key: string): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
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
  /** Not a type the site stores, or an image whose header can't be read. */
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

/** How much of a file is read before any is stored: past the camera data and colour profile ahead of a photo's size. */
const HEAD_BYTES = 512 * 1024;

const PLURALS = { image: "images", video: "videos", file: "PDFs" } as const satisfies Record<MediaKind, string>;

export const fileName = ({ hash, extension }: Pick<StoredFile, "hash" | "extension">): string => `${hash}.${extension}`;

/**
 * Where a file's bytes are in R2: its name, and once it has been taken down, how many times. A copy that a slow or
 * failed deletion left behind is then never the one a later upload is served from, nor the other way round.
 */
export const objectKey = ({ generation, ...file }: Pick<StoredFile, "hash" | "extension" | "generation">): string =>
  `${fileName(file)}${generation > 0 ? `.${generation}` : ""}`;

function mediaOf(file: StoredFile): Media {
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
 * bytes go to R2 before the row goes to D1, so a failure between the two leaves an object nothing serves, and a retry
 * completes it.
 */
export async function storeUpload({ database, bucket }: MediaStorage, upload: Upload): Promise<UploadResult> {
  await migrate(database);
  const { hash, bytes, limits } = upload;
  const takenDown = () => refuse("removed", "This file was removed from the site and can't be uploaded again.");
  const reader = upload.body.getReader();
  try {
    const known = await findFile(database, hash);
    if (known?.removed) return takenDown();
    // A file has one row for the whole site, but vaults may keep separate buckets, and a bucket can lose an object.
    // Where this one lacks it, store it as if it were new.
    if (known && await bucket.head(objectKey(known))) return { media: mediaOf(known), created: false };

    // Node, under `svartz dev` or in a script, can't stream to R2, so there the whole file is read, and a byte more
    // would show it's longer than it claims.
    const { FixedLengthStream } = globalThis as { FixedLengthStream?: FixedLength };
    const { bytes: head, ended } = await readUpTo(reader, FixedLengthStream ? HEAD_BYTES : bytes + 1);
    const identified = identify(head);
    if (!identified) return refuse("unsupported_type", "Upload a PNG, JPEG, GIF, WebP or AVIF image, an MP4 or WebM video, or a PDF.");
    const { type, kind } = MEDIA_TYPES[identified.extension];
    const limit = limits[kind];
    if (!limit) return refuse("type_not_allowed", `Your account can't upload ${PLURALS[kind]}.`);
    if (bytes > limit * MEGABYTE) return refuse("too_large", `Your account can upload ${PLURALS[kind]} of up to ${limit} MB.`);
    const mismatch = () => refuse("wrong_hash", "The file didn't arrive as it was sent. Try again.");
    // Set when more of the file is still to come, which only a Worker leaves unread.
    const Streaming = ended ? undefined : FixedLengthStream;
    if (!Streaming && head.byteLength !== bytes) return mismatch();

    const file = { hash, bytes, ...identified, generation: known?.generation ?? await nextGeneration(database, hash) };
    const put = (body: ReadableStream | Uint8Array) => bucket.put(objectKey(file), body, { sha256: hash, httpMetadata: { contentType: type } });
    try {
      await (Streaming ? putStream(Streaming, put, head, reader, bytes) : put(head));
    } catch (error) {
      if (error instanceof Error && /checksum/i.test(error.message)) return mismatch();
      throw error;
    }

    const created = await recordFile(database, file, upload.uploader);
    const current = created ? undefined : await findFile(database, hash);
    if (!created && (!current || current.removed || current.generation !== file.generation)) {
      // Taken down while these bytes were on their way, so the put above brought them back. If deleting them fails
      // here, a sweep does it, now that nothing says the bucket is clear.
      await forgetPurges(database, file);
      await bucket.delete(objectKey(file));
      return takenDown();
    }
    return { media: mediaOf({ ...file, removed: false }), created };
  } finally {
    // Tells the sender to stop when the file was settled before its end.
    await reader.cancel().catch(() => undefined);
  }
}
