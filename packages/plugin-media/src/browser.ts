/**
 * Shows "Video removed" where a page plays a video that was taken down since it was built. The server answers a removed
 * image with a picture that says so, which `<img>` draws by itself; a player only fails, so this gives it that picture
 * and takes its controls away. The page's own nodes stay, as the framework that made them still manages them.
 */
import type { BrowserScriptContext } from "@svartz/core";

/** Settings the script receives. */
export interface BrowserOptions {
  /** The vault's mount path below the deployment base. */
  readonly mountPath: string;
}

const GONE = 410;

export function mount(_pathname: string, { mountPath }: BrowserOptions, { base }: BrowserScriptContext = { base: "" }): () => void {
  const root = `${base}${mountPath}/_svartz/media/`;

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
