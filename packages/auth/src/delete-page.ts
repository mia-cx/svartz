/**
 * The page that asks before a dashboard panel deletes something others depend on: what goes with it, then the form that
 * deletes it and a link back. A panel renders it in its own place for `?delete=<name>`, so it works before any script
 * loads and always lists what is there now.
 */
import type { PluginPage } from "@svartz/core";
import type { HeldGrant } from "./groups";
import { escape } from "./html";
import { describeObject } from "./objects";

/** Names spelled out in one line; the rest are counted. */
const NAMED = 10;

/** `@ada, @alan and 3 more`. */
export function handleList(handles: readonly string[]): string {
  const rest = handles.length - NAMED;
  const named = handles.slice(0, NAMED).map((handle) => `@${handle}`).join(", ");
  return rest > 0 ? `${named} and ${rest} more` : named;
}

/** `1 member`, `3 members`. */
export const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One thing that goes: what it is, and which. */
export interface Loss {
  readonly what: string;
  readonly which: string;
}

/** Grants that go, each naming its permission with `nameOf`. */
export const grantLosses = (grants: readonly HeldGrant[], nameOf: (slug: string) => string): Loss[] =>
  grants.map(({ object, permission, value }) => ({ what: `Grant: ${value} ${nameOf(permission)}`, which: `On ${describeObject(object)}` }));

export interface DeletePage {
  /** The question, such as `Delete role editors?`. */
  readonly title: string;
  readonly losses: readonly Loss[];
  /** Where the form posts, with `fields`, and its button's label. */
  readonly action: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly label: string;
  /** Where Cancel goes back to. */
  readonly cancel: string;
}

export function deletePage({ title, losses, action, fields, label, cancel }: DeletePage): PluginPage {
  const rows = losses.map(({ what, which }) =>
    `<li class="sv-account-row"><span class="sv-account-what"><span class="sv-account-name">${escape(what)}</span><span class="sv-account-muted">${escape(which)}</span></span></li>`);
  const inputs = Object.entries(fields).map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join("");
  return {
    title,
    html: `<div class="sv-account sv-dashboard">
<h1>${escape(title)}</h1>
${rows.length ? `<section class="sv-account-section" aria-labelledby="sv-dashboard-losses">
<h2 id="sv-dashboard-losses">Deleted with it</h2>
<ul class="sv-account-list">${rows.join("")}</ul>
</section>` : ""}
<div class="sv-account-actions">
<form method="post" action="${escape(action)}">${inputs}<button class="sv-account-button" data-primary type="submit">${escape(label)}</button></form>
<a class="sv-account-button" href="${escape(cancel)}">Cancel</a>
</div>
</div>`,
  };
}
