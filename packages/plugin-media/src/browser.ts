/**
 * Sends files for the site's other scripts, which ask for {@link MediaUploads} with `context.provided("media")`, and
 * shows "Video removed" where a page plays a video that was taken down since it was built. The server answers a removed
 * image with a picture that says so, which `<img>` draws by itself; a player only fails, so this gives it that picture
 * and takes its controls away. The page's own nodes stay, as the framework that made them still manages them.
 */
import type { BrowserScriptContext } from "@svartz/core";
import { MEDIA_TYPES, type MediaExtension, type MediaKind } from "@svartz/plugins/media";
import type { KindLimits } from "./limits";
import { limitedAs } from "./refusals";
import type { Media } from "./upload";
import type { SendOptions } from "./uploader";

export type { SendOptions, UploadError } from "./uploader";
export type { Media } from "./upload";

/** Settings the script receives. */
export interface BrowserOptions {
  /** The vault's mount path below the deployment base. */
  readonly mountPath: string;
}

/** What the reader may upload, and how. */
export interface Uploads {
  /** The types they may upload, each as its `Content-Type`, by kind. A kind they may not upload is absent. */
  readonly types: { readonly [Kind in MediaKind]?: readonly string[] };
  /**
   * Take location and camera details out of `file`, send it, and answer the stored file. A file the reader may not
   * upload rejects before anything is sent, with an {@link UploadError} as every failure does.
   */
  send(file: File, options?: SendOptions): Promise<Media>;
}

/** What `context.provided("media")` answers the site's other scripts. */
export interface MediaUploads {
  /** {@link Uploads} as the site allows this reader, or `undefined` for one who may upload nothing. */
  uploads(): Promise<Uploads | undefined>;
}

/** Longest a page waits to hear what the reader may upload before it goes on without uploads. */
const LIMITS_TIMEOUT_MS = 5000;

const rootOf = ({ mountPath }: BrowserOptions, { base }: BrowserScriptContext) => `${base}${mountPath}/_svartz/media/`;

export function provides(options: BrowserOptions, context: BrowserScriptContext): MediaUploads {
  const root = rootOf(options, context);
  return {
    async uploads() {
      // Browsers hash only on HTTPS and localhost, and an upload needs its hash.
      if (!crypto.subtle) return undefined;
      const answer = await fetch(root, { signal: AbortSignal.timeout(LIMITS_TIMEOUT_MS) });
      if (!answer.ok) return undefined;
      const { limits } = await answer.json() as { limits: KindLimits };
      const types: Record<string, string[]> = {};
      for (const [extension, { type, kind }] of Object.entries(MEDIA_TYPES)) {
        if (limits[limitedAs(extension as MediaExtension)]) (types[kind] ??= []).push(type);
      }
      if (Object.keys(types).length === 0) return undefined;
      return { types, send: async (file, sending) => (await import("./uploader")).send(root, limits, file, sending) };
    },
  };
}

const GONE = 410;

export function mount(_pathname: string, options: BrowserOptions, context: BrowserScriptContext = { base: "" }): () => void {
  const root = rootOf(options, context);

  async function check(video: HTMLVideoElement): Promise<void> {
    const src = video.getAttribute("src");
    if (!src?.startsWith(root)) return;
    // A player fails for many reasons; only the server knows this one.
    const status = await fetch(src, { method: "HEAD" }).then((answer) => answer.status, () => undefined);
    if (status !== GONE || video.getAttribute("src") !== src) return;
    video.poster = src;
    video.controls = false;
    video.removeAttribute("src");
    video.load();
    video.setAttribute("role", "img");
    video.setAttribute("aria-label", "Video removed");
  }

  // Media errors don't bubble. The document hears them on their way down, from the editor's previews too.
  const onError = ({ target }: Event) => {
    if (target instanceof HTMLVideoElement) void check(target);
  };
  document.addEventListener("error", onError, true);
  // One that failed before this script ran.
  for (const video of document.querySelectorAll("video")) {
    if (video.error || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) void check(video);
  }
  return () => document.removeEventListener("error", onError, true);
}
