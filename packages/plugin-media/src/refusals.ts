/** Why a file is refused, in the words the server answers and the browser shows before it sends anything. */
import { MEDIA_TYPES, type MediaExtension, type MediaKind } from "@svartz/plugins/media";

/** A megabyte as limits count it. */
export const MEGABYTE = 1024 * 1024;

/** What a limit is for: a kind, and WebM apart from the other videos, since the editor sends it with its details in it. */
export type Limited = MediaKind | "webm";
export const limitedAs = (extension: MediaExtension): Limited => (extension === "webm" ? extension : MEDIA_TYPES[extension].kind);

const PLURALS = { image: "images", video: "videos", webm: "WebM videos", file: "PDFs" } as const satisfies Record<Limited, string>;

export const UNSUPPORTED = "Upload a PNG, JPEG, GIF, WebP or AVIF image, an MP4 or WebM video, or a PDF.";
export const notAllowed = (what: Limited): string => `Your account can't upload ${PLURALS[what]}.`;
export const tooLarge = (what: Limited, limit: number): string => `Your account can upload ${PLURALS[what]} of up to ${limit} MB.`;
