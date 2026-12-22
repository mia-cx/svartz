/**
 * Sends a person's file from the browser: what it is and how large it may be are checked first, location and camera
 * details come out of it ({@link clean}), and it goes up under its own hash. The server checks everything again.
 */
import { MEDIA_TYPES, type MediaKind } from "@svartz/plugins/media";
import { clean, UncleanError } from "./clean";
import { identify } from "./identify";
import type { KindLimits } from "./limits";
import { limitedAs, MEGABYTE, notAllowed, tooLarge, UNSUPPORTED } from "./refusals";
import type { Media } from "./upload";

/** Why a file didn't go up, in words for the person who chose it. */
export class UploadError extends Error {
  /** `retry` is whether the same file may go up on another try. */
  constructor(message: string, readonly retry: boolean) {
    super(message);
  }
}

export interface SendOptions {
  /** Take only this kind. */
  readonly only?: MediaKind;
  /** Called with how much of the file has been sent, from 0 to 1. */
  readonly onprogress?: (sent: number) => void;
  /** Stops the upload, which then rejects with an `AbortError`. */
  readonly signal?: AbortSignal;
}

/** Enough to tell a type by. */
const HEAD_BYTES = 512 * 1024;
/** An image may shrink below its limit when its details come out, such as the video in a motion photo. A larger one isn't read. */
const SHRINKS = 4;
/** Refusals that stay the same however often the file is sent. */
const FINAL: ReadonlySet<number> = new Set([403, 404, 410, 413, 415]);

const megabytes = (bytes: number) => Math.ceil((bytes / MEGABYTE) * 10) / 10;

async function read(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    // A phone may hand over a file it can't read later, or one that is gone.
    throw new UploadError("This file can't be read. Choose it again.", false);
  }
}

const isHeic = (head: Uint8Array) => /^ftyp(?:hei|hev|mif|msf)/.test(String.fromCharCode(...head.subarray(4, 12)));

/** `file` as it goes up, or the {@link UploadError} that says why it can't. */
async function prepare(file: Blob, limits: KindLimits, only?: MediaKind): Promise<Uint8Array<ArrayBuffer>> {
  const head = await read(file.slice(0, HEAD_BYTES));
  const found = identify(head);
  if (!found) throw new UploadError(isHeic(head) ? "HEIC photos can't be shown on the web. Save it as a JPEG, then upload that." : UNSUPPORTED, false);
  const { kind } = MEDIA_TYPES[found.extension];
  if (only && kind !== only) throw new UploadError(only === "image" ? "This isn't an image." : UNSUPPORTED, false);
  const what = limitedAs(found.extension);
  const limit = limits[what];
  if (!limit) throw new UploadError(notAllowed(what), false);
  const check = (bytes: number, most = limit) => {
    if (bytes > most * MEGABYTE) throw new UploadError(`${tooLarge(what, limit)} This one is ${megabytes(bytes)} MB.`, false);
  };
  check(file.size, kind === "image" ? limit * SHRINKS : limit);
  try {
    const bytes = clean(await read(file));
    check(bytes.byteLength);
    // The server takes no image whose size it can't read.
    if (kind === "image" && !identify(bytes)?.size) throw new UploadError(UNSUPPORTED, false);
    return bytes;
  } catch (error) {
    if (!(error instanceof UncleanError)) throw error;
    throw new UploadError("Its location and camera details can't be removed. Save it as a new JPEG or PNG, then upload that.", false);
  }
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** `fetch` can't say how much of a body is sent; this can. */
function put(url: string, bytes: Uint8Array<ArrayBuffer>, { onprogress, signal }: SendOptions): Promise<Media> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal?.addEventListener("abort", abort);
    request.upload.addEventListener("progress", ({ loaded }) => onprogress?.(Math.min(loaded / bytes.byteLength, 1)));
    request.addEventListener("load", () => {
      const answer = request.response as { media?: Media; message?: string } | null;
      if (request.status < 300 && answer?.media) return resolve(answer.media);
      reject(new UploadError(answer?.message ?? `The site answered ${request.status}. Try again in a moment.`, !FINAL.has(request.status)));
    });
    request.addEventListener("error", () => reject(new UploadError("Couldn't reach the site. Check your connection and try again.", true)));
    request.addEventListener("abort", () => reject(new DOMException("The upload was cancelled.", "AbortError")));
    request.addEventListener("loadend", () => signal?.removeEventListener("abort", abort));
    request.open("PUT", url);
    request.responseType = "json";
    request.send(new Blob([bytes]));
  });
}

/** Send `file` to the uploads at `root`, and answer the stored file. A file the site already has counts as sent. */
export async function send(root: string, limits: KindLimits, file: Blob, options: SendOptions = {}): Promise<Media> {
  const bytes = await prepare(file, limits, options.only);
  const hash = hex(await crypto.subtle.digest("SHA-256", bytes));
  options.signal?.throwIfAborted();
  return put(`${root}${hash}/`, bytes, options);
}
