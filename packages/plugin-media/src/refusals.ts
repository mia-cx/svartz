/** Why a file is refused, in the words the server answers and the browser shows before it sends anything. */
import type { MediaKind } from "@svartz/plugins/media";

/** A megabyte as limits count it. */
export const MEGABYTE = 1024 * 1024;

const PLURALS = { image: "images", video: "videos", file: "PDFs" } as const satisfies Record<MediaKind, string>;

export const UNSUPPORTED = "Upload a PNG, JPEG, GIF, WebP or AVIF image, an MP4 or WebM video, or a PDF.";
export const notAllowed = (kind: MediaKind): string => `Your account can't upload ${PLURALS[kind]}.`;
export const tooLarge = (kind: MediaKind, limit: number): string => `Your account can upload ${PLURALS[kind]} of up to ${limit} MB.`;
