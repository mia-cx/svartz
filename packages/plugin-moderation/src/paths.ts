/** Where the plugin's pages and routes are, from a context of this plugin, and what a form may send a moderator back to. */
import type { PageContext } from "@svartz/core";
import { PLUGIN_ID } from "./api";

/** `<base><mount>` from a context of this plugin. */
export const vaultPath = (context: Pick<PageContext, "base">) => context.base.slice(0, -`/_svartz/${PLUGIN_ID}`.length);

/** The path of this plugin's dashboard panel `panel`. */
export const panelPath = (context: Pick<PageContext, "base">, panel: string) => `${vaultPath(context)}/-/dashboard/${PLUGIN_ID}/${panel}/`;

/** Same-site `path` with its `status` query set to `status`, keeping its other parameters and fragment. */
export function withStatus(path: string, status: string, url: URL): string {
  const target = new URL(path, url.origin);
  target.searchParams.set("status", status);
  return `${target.pathname}${target.search}${target.hash}`;
}
