/**
 * What the panels say of uploaded files, and the uploads of one account, which its page in the Suspensions panel ends
 * with for viewers holding `media:uploads:delete`: newest first, a page at a time (`?after=<cursor>`), each with the
 * pages that show it. A picture shows only once a moderator asks, at `?look=<name>`. Files are ticked with `?pick=<name>`,
 * which every form here carries, and `?remove=picked` asks before the ticked ones go, in the panel's place. All of it
 * works without scripts. Removing them, and allowing one again, are the media plugin's own routes.
 */
import { can, findProfilesByHandle, userPageLocation, type Account } from "@svartz/auth/server";
import type { PageContext, PluginPage } from "@svartz/core";
import { escape } from "./html";
import { vaultPath } from "./paths";
import { accountUploads, publishedPage, uploadedFiles, type AccountUpload, type BuildData, type UploadedFile } from "./targets";

/** The media plugin's permission to remove files, and to allow removed ones again. */
export const REMOVE_FILES = "media:uploads:delete";

/** What an uploaded file is called, at the start of a sentence and inside one. */
export const FILE_LABELS = { image: ["Image", "image"], video: ["Video", "video"], file: ["File", "file"] } as const;

/** What the removing routes' answers tell the moderator, by the `status` they come back with. */
export const FILE_STATUSES = [
  ["file-removed", { text: "File removed from the site." }],
  ["file-pending", { text: "File removed from the site. Its stored copy couldn't be deleted yet, so the site will keep trying." }],
  ["file-allowed", { text: "This file can be uploaded again." }],
] as const;

/** Those, and what only an account's list says. A Map: `status` comes from the URL. */
const STATUSES: ReadonlyMap<string, { readonly text: string; readonly error?: true }> = new Map<string, { text: string; error?: true }>([
  ...FILE_STATUSES,
  ["files-removed", { text: "Files removed from the site." }],
  ["files-pending", { text: "Files removed from the site. Some stored copies couldn't be deleted yet, so the site will keep trying." }],
  ["files-gone", { text: "The files you selected are already gone.", error: true }],
  ["nothing-picked", { text: "Select the files to remove first.", error: true }],
]);

/** Uploads one view lists, which is also the most it removes at once. */
const SHOWN = 20;
/** The section, for links and forms to come back to. */
const SECTION = "sv-moderation-uploads";
const FORM = `${SECTION}-form`;

const MOMENT = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** What a removed file is tagged with. */
export const removedTag = (file: UploadedFile): string =>
  file.removed ? ` <span class="sv-account-tag">${file.pending ? "Removed, stored copy still being deleted" : "Removed"}</span>` : "";

/** Links to the published pages that show `file`, or `""` when none does. Pages gone since the media plugin's build are left out. */
export const usedOn = (data: BuildData, file: UploadedFile, link: (slug: string) => string): string =>
  file.pages.filter((slug) => publishedPage(data, slug)).map(link).join(", ");

/** An uploaded picture or video at `url`, which screen readers call `label`. */
export const fileView = (kind: "image" | "video", url: string, label: string): string => kind === "image"
  ? `<img src="${escape(url)}" alt="${label}">`
  : `<video src="${escape(url)}" controls playsinline preload="metadata" aria-label="${label}"></video>`;

/** The page a list of uploads is part of: whose they are, and that page's own address, which the list adds to. */
interface Place {
  readonly context: PageContext;
  readonly data: BuildData;
  readonly query: URLSearchParams;
  readonly subject: { readonly id: string; readonly handle: string };
  readonly path: string;
}

/** Whether `viewer` may see and remove uploads on this vault. */
export const removesUploads = async (context: PageContext, data: BuildData, viewer: Account): Promise<boolean> =>
  data.media === true && await can(viewer, REMOVE_FILES, { vault: context.vault.id }, context.env);

/** `path` with `extra` parameters, at the list or at one of its rows. */
function at(path: string, extra: Readonly<Record<string, string | readonly string[] | undefined>>, anchor = SECTION): string {
  const [base, search] = path.split("?");
  const query = new URLSearchParams(search);
  for (const [name, value] of Object.entries(extra)) for (const each of typeof value === "string" ? [value] : value ?? []) query.append(name, each);
  return `${base}?${query}#${anchor}`;
}

/** The hidden fields that make a form of `method="get"` go to `path`, whose own query such a form drops. */
const queryFields = (path: string, after: string | undefined): string => {
  const fields = [...new URLSearchParams(path.split("?")[1]), ...after === undefined ? [] : [["after", after]]];
  return fields.map(([name, value]) => `<input type="hidden" name="${escape(name!)}" value="${escape(value!)}">`).join("");
};

const linkTo = ({ context, data }: Place) => {
  const root = vaultPath(context);
  // Page URLs from the build are below the deployment base.
  const site = root.slice(0, root.length - context.vault.mountPath.length);
  return (slug: string) => {
    const page = publishedPage(data, slug)!;
    return `<a href="${escape(`${site}${page.href}`)}">${escape(page.title)}</a>`;
  };
};

const uploaded = ({ kind, uploadedAt }: UploadedFile) =>
  `${FILE_LABELS[kind][0]} <span class="sv-account-muted sv-moderation-when">uploaded <time datetime="${escape(uploadedAt)}">${escape(MOMENT.format(new Date(uploadedAt)))} UTC</time></span>`;

/** One upload: a box to tick it, the pages that show it, and a way to look at it, or for a removed one to allow it again. */
function uploadItem(place: Place, name: string, file: AccountUpload, picked: boolean, after: string | undefined): string {
  const { context, data, path, query } = place;
  const [, noun] = FILE_LABELS[file.kind];
  const id = `upload-${name}`;
  const url = `${vaultPath(context)}/_svartz/media/${name}/`;
  const pages = usedOn(data, file, linkTo(place));
  const uses = pages ? `<p class="sv-moderation-uses">Used on ${pages}</p>` : "";
  if (file.removed) {
    return `<li class="sv-moderation-report" id="${id}">
<p class="sv-moderation-target" id="${id}-what">${uploaded(file)}${removedTag(file)}</p>
${uses}
<form method="post" action="${escape(`${url}allow/`)}"><input type="hidden" name="returnTo" value="${escape(at(path, { after, status: "file-allowed" }))}"><button class="sv-account-button" type="submit" aria-describedby="${id}-what">Allow ${noun} again</button></form>
</li>`;
  }
  const looking = file.kind !== "file" && !file.elsewhere && query.get("look") === name;
  // A button of the list's form, so what is ticked stays ticked.
  const look = file.elsewhere ? `<p class="sv-account-muted">Stored on another vault.</p>` : file.kind === "file"
    ? `<a class="sv-account-button" href="${escape(url)}" download aria-describedby="${id}-what">Download file</a>`
    : `<button class="sv-account-button" type="submit" form="${FORM}" formaction="${escape(`${path.split("?")[0]}#${id}`)}" name="look" value="${looking ? "" : name}" aria-describedby="${id}-what">${looking ? "Hide" : "Show"} ${noun}</button>`;
  return `<li class="sv-moderation-report" id="${id}">
<div class="sv-moderation-choice sv-moderation-target"><input type="checkbox" form="${FORM}" name="pick" value="${name}" id="${id}-pick"${picked ? " checked" : ""}><label for="${id}-pick"><span id="${id}-what">${uploaded(file)}</span></label></div>
${uses}
<div class="sv-moderation-look">${look}${looking ? fileView(file.kind as "image" | "video", url, `The uploaded ${noun}`) : ""}</div>
</li>`;
}

/** The account's uploads, for a viewer who may remove them; `undefined` when `?after` names no place in the list. */
export async function uploadsSection(place: Place): Promise<string | undefined> {
  const { context, query, subject, path } = place;
  const after = query.get("after") ?? undefined;
  const heading = `<h2 id="${SECTION}-title">Uploads</h2>`;
  const section = (inner: string) => `<section class="sv-moderation-uploads" id="${SECTION}" aria-labelledby="${SECTION}-title">\n${heading}\n${inner}\n</section>`;
  let listed: Awaited<ReturnType<typeof accountUploads>>;
  try {
    listed = await accountUploads(context, subject.id, SHOWN, after);
  } catch (cause) {
    // Suspending works without them.
    console.error("[svartz:moderation] couldn't read an account's uploads", cause);
    return section(`<p class="sv-account-muted">Couldn't show this account's uploads.</p>`);
  }
  if (!listed) return undefined;
  const { files, next } = listed;
  const picked = new Set(query.getAll("pick"));
  const status = STATUSES.get(query.get("remove") === "picked" ? picked.size ? "files-gone" : "nothing-picked" : query.get("status") ?? "");
  const message = status
    ? `<p class="sv-account-status" role="${status.error ? "alert" : "status"}"${status.error ? " data-error" : ""}>${escape(status.text)}</p>`
    : "";
  if (files.size === 0) return section(`${message}<p class="sv-account-muted">${after === undefined ? "No uploads." : "No older uploads."}</p>`);
  const items = [...files].map(([name, file]) => uploadItem(place, name, file, picked.has(name), after));
  const pages = [
    ...after === undefined ? [] : [`<a href="${escape(at(path, {}))}">Newest uploads</a>`],
    ...next === undefined ? [] : [`<a href="${escape(at(path, { after: next }))}">Older uploads</a>`],
  ];
  const removable = [...files.values()].some(({ removed }) => !removed);
  return section(`${message}
<ol class="sv-moderation-reports">${items.join("\n")}</ol>
${removable ? `<form id="${FORM}" method="get" action="${escape(`${path.split("?")[0]}#${SECTION}`)}">${queryFields(path, after)}<button class="sv-account-button" type="submit" name="remove" value="picked">Remove selected files</button></form>` : ""}
${pages.length ? `<nav class="sv-moderation-pages" aria-label="Uploads pages">${pages.join("")}</nav>` : ""}`);
}

/** The slugs among `files`' pages that are the account's own user pages. Every other page is someone else's, or shared. */
async function ownPages({ context, subject }: Place, files: Iterable<UploadedFile>): Promise<ReadonlySet<string>> {
  const { vault, folder } = userPageLocation();
  if (vault !== context.vault.id) return new Set();
  // A user page stays under the handle it was made with, and is its account's under any handle it has held.
  const handles = new Map([...files].flatMap(({ pages }) => pages).filter((slug) => slug.startsWith(`${folder}/`)).map((slug) => [slug.slice(folder.length + 1), slug]));
  const owners = await findProfilesByHandle([...handles.keys()], context.env);
  return new Set([...handles].flatMap(([handle, slug]) => owners.get(handle)?.handle === subject.handle ? [slug] : []));
}

/**
 * The page that asks before the ticked files are removed, in the panel's place for `?remove=picked`: removing them
 * deletes them for good. It says which of them pages that aren't the account's own show. `undefined` when nothing
 * ticked is a file of this account that is still up.
 */
export async function removeUploadsPage(place: Place): Promise<PluginPage | undefined> {
  const { context, data, query, subject, path } = place;
  if (query.get("remove") !== "picked") return undefined;
  const names = [...new Set(query.getAll("pick"))].slice(0, SHOWN);
  const files = [...await uploadedFiles(context, names)].filter(([, file]) => file.uploader === subject.id && !file.removed);
  const [first] = files;
  if (!first) return undefined;
  const one = files.length === 1;
  const noun = one ? FILE_LABELS[first[1].kind][1] : `${files.length} files`;
  const title = one ? `Remove this ${noun}?` : `Remove ${noun}?`;
  const own = await ownPages(place, files.map(([, file]) => file));
  const link = linkTo(place);
  const items = files.map(([, file]) => {
    const others = usedOn(data, { ...file, pages: file.pages.filter((slug) => !own.has(slug)) }, link);
    const theirs = usedOn(data, { ...file, pages: file.pages.filter((slug) => own.has(slug)) }, link);
    return `<li class="sv-moderation-report">
<p class="sv-moderation-target">${uploaded(file)}</p>
${theirs ? `<p class="sv-moderation-uses">Used on ${theirs}</p>` : ""}
${others ? `<p class="sv-moderation-uses">Used on pages that aren't @${escape(subject.handle)}'s: ${others}</p>` : ""}
</li>`;
  });
  const after = query.get("after") ?? undefined;
  const back = (status: string) => at(path, { after, status: `${one ? "file" : "files"}-${status}` });
  const fields = files.map(([name]) => `<input type="hidden" name="file" value="${escape(name)}">`).join("");
  return {
    title,
    html: `<div class="sv-account sv-dashboard sv-moderation">
<h1>${title}</h1>
<p>${one ? "It's" : "They're"} deleted from the whole site for good, and can't be uploaded again unless a moderator allows it.${data.sharesMedia ? ` Other vaults of this site may show ${one ? "it" : "them"} too.` : ""}</p>
<ol class="sv-moderation-reports">${items.join("\n")}</ol>
<div class="sv-moderation-actions">
<form method="post" action="${escape(`${vaultPath(context)}/_svartz/media/remove/`)}">${fields}<input type="hidden" name="returnTo" value="${escape(back("removed"))}"><input type="hidden" name="pendingTo" value="${escape(back("pending"))}"><button class="sv-account-button" type="submit" data-primary>Remove ${noun}</button></form>
<a class="sv-account-button" href="${escape(at(path, { after, pick: files.map(([name]) => name) }))}">Cancel</a>
</div>
</div>`,
  };
}
