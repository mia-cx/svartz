/**
 * The Page notices panel, at `/-/dashboard/moderation/notices/`, for viewers holding `moderation:reports:read`: each
 * notice a theme lets pages carry, such as theme-wiki's stub and disputed, with how many pages carry it, linked to the
 * list of them. The lists are pages of the site, so the panel only gathers them. It shows only when the theme has any.
 */
import { can, readAccount } from "@svartz/auth/server";
import type { DashboardPanel } from "@svartz/core";
import { escape } from "./html";
import { vaultPath } from "./paths";
import { READ_REPORTS } from "./permissions";

const TITLE = "Page notices";

/** A notice and the page that lists what carries it. */
export interface NoticeList {
  readonly title: string;
  /** The list's URL below the deployment base. */
  readonly href: string;
  /** How many public pages carried it when the site was built. */
  readonly count: number;
}

/** The panel over `lists`, as the build counted them. */
export const noticesPanel = (lists: readonly NoticeList[]): DashboardPanel => ({
  id: "notices",
  title: TITLE,
  permission: READ_REPORTS,
  async render(request, context) {
    if (context.path !== "") return undefined;
    if (!await can(await readAccount(request, context.env), READ_REPORTS, { vault: context.vault.id }, context.env)) return undefined;
    // Page URLs from the build are below the deployment base.
    const site = vaultPath(context).slice(0, vaultPath(context).length - context.vault.mountPath.length);
    const rows = lists.map(({ title, href, count: pages }) =>
      `<li><a href="${escape(`${site}${href}`)}">${escape(title)} <span class="sv-account-muted">${pages} ${pages === 1 ? "page" : "pages"}</span></a></li>`);
    return { title: TITLE, html: `<div class="sv-account sv-dashboard sv-moderation">\n<h1>${TITLE}</h1>\n<ul class="sv-dashboard-panels sv-moderation-notices">${rows.join("")}</ul>\n</div>` };
  },
});
