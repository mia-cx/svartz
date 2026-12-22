/** Decides, before any article is read, which note each one becomes, so every link can be written the first time. */
import { pathRoute } from "@svartz/plugins/routes";
import type { Redirect, Wiki, WikiContents, WikiPage } from "./client";
import type { Held } from "./held";
import type { ResolvedMapping } from "./mapping";
import type { ImportedNotes } from "./notes";

export const REPORT_NOTE = "Import report";
export const LICENCE_NOTE = "Source licence";

const CATEGORY_NAMESPACE = 14;

export interface Note {
  readonly page: WikiPage;
  /** Its path in the vault, without `.md`. */
  readonly path: string;
  /** The file it's in: its path, with an ending that somebody may have changed. */
  readonly file: string;
  /** Where Svartz serves it, without slashes around it: `index` for the vault's home. */
  readonly route: string;
  readonly aliases: readonly string[];
}

/** What a title names, once redirects are followed. */
export type TitleTarget =
  | { readonly kind: "note"; readonly note: Note; readonly section?: string }
  /** An article the wiki has and the vault won't. */
  | { readonly kind: "left-out"; readonly title: string; readonly held: boolean }
  /** An article nobody wrote. */
  | { readonly kind: "unwritten"; readonly title: string }
  | { readonly kind: "category"; readonly name: string }
  /** A page of another kind: a file, a user, a talk page. */
  | { readonly kind: "other"; readonly title: string };

export interface Plan {
  readonly notes: readonly Note[];
  readonly skipped: readonly string[];
  readonly held: readonly string[];
  /** Notes whose name was taken, or can't be a file name, by article title. */
  readonly renamed: readonly Note[];
  /** Redirects that lead to no imported article. */
  readonly deadRedirects: readonly Redirect[];
  readonly find: (title: string) => TitleTarget;
  /** A note for an article that is a redirect by now, clear of every other note's name. */
  readonly pastNote: (page: WikiPage, isTaken: (file: string) => boolean) => Note;
}

/** A title the way MediaWiki stores it. */
function canonicalTitle(wiki: Wiki, title: string): string {
  const spaced = title.normalize("NFC").replaceAll("_", " ").replace(/\s+/g, " ").trim().replace(/^:\s*/, "");
  return wiki.capitalLinks ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : spaced;
}

/** The namespace a title's prefix names, and the rest of the title; the main namespace when it names none. */
function splitNamespace(wiki: Wiki, title: string) {
  const prefix = /^([^:]+):\s*(.+)$/.exec(title);
  const namespace = prefix && wiki.namespaces.find(({ name, otherNames }) =>
    [name, ...otherNames].some((candidate) => candidate && candidate.toLowerCase() === prefix[1]!.trim().toLowerCase()));
  return namespace ? { namespace, name: canonicalTitle(wiki, prefix![2]!) } : { namespace: undefined, name: title };
}

/** Characters that Obsidian or a file system refuses in a name. */
const REFUSED = /[\\:*?"<>|#^[\]\u0000-\u001f]+/g;

/** A title as a path: `Guide:Combat/Bows` in the Guide namespace becomes `Guide/Combat/Bows`. */
function titlePath(wiki: Wiki, title: string): string {
  const { namespace, name } = splitNamespace(wiki, title);
  const segments = [...(namespace ? [namespace.name] : []), ...name.split("/")]
    // Discovery ignores names that start with a dot, and Windows drops a dot at the end.
    .map((segment) => segment.replace(REFUSED, "-").replace(/^[\s.]+|[\s.]+$/g, ""))
    .filter(Boolean)
    // Another article's file may have the folder's name: `Guide.md/Start` beside `Guide`.
    .map((segment, index, all) => (index < all.length - 1 ? segment.replace(/\.md$/i, "-md") : segment));
  const path = segments.join("/") || "Untitled";
  // `index` names a folder's home, not an article.
  return /(?:^|\/)_?index$/i.test(path) ? `${path} (article)` : path;
}

const withoutEnding = (file: string) => file.replace(/\.[^./]+$/, "");

/** Follows a redirect through any others to where it ends; undefined when they go round in circles. */
function followRedirect(redirects: ReadonlyMap<string, Redirect>, title: string): { title: string; section?: string } | undefined {
  const seen = new Set<string>();
  let section: string | undefined;
  let current = title;
  for (let redirect = redirects.get(current); redirect; redirect = redirects.get(current)) {
    if (seen.has(current)) return undefined;
    seen.add(current);
    current = redirect.to;
    section = redirect.section;
  }
  return { title: current, section };
}

/**
 * Lays the wiki's articles out as notes, leaving out what the mapping says. Articles the vault holds already, `imported`,
 * keep the file they have. `isPartial` says the contents are only the articles somebody asked for.
 */
export function planVault(
  wiki: Wiki, contents: WikiContents, mapping: ResolvedMapping, imported: ImportedNotes, heldOnWiki: Held, isPartial: boolean,
): Plan {
  const pages = new Map(contents.pages.map((page) => [page.title, page]));
  const redirects = new Map(contents.redirects.map((redirect) => [redirect.from, redirect]));
  // A partial import leaves most of the wiki out already, so only the articles it asked for count.
  const held = mapping.hold.filter((title) => pages.has(title));
  const skipped = mapping.skip.filter((title) => pages.has(title) && !held.includes(title));
  const leftOut = new Set([...held, ...skipped]);

  const aliases = new Map<string, string[]>();
  const deadRedirects: Redirect[] = [];
  for (const redirect of contents.redirects) {
    const end = followRedirect(redirects, redirect.from)?.title;
    if (end === undefined || !pages.has(end)) deadRedirects.push(redirect);
    else aliases.set(end, [...aliases.get(end) ?? [], redirect.from]);
  }

  const home = followRedirect(redirects, canonicalTitle(wiki, wiki.mainPage))?.title;
  const taken = [`${REPORT_NOTE}.md`, `${LICENCE_NOTE}.md`, "index.md", ...imported.files];
  const routes = new Set(taken.map((file) => pathRoute(file)));
  const renamed: Note[] = [];
  // Articles that stay behind get a path too, so one that comes over later moves no other.
  const notes = [...pages.values()].sort((a, b) => (a.title < b.title ? -1 : 1)).map((page): Note => {
    const kept = imported.fileOf(page);
    const wanted = page.title === home ? "index" : titlePath(wiki, page.title);
    let path = kept === undefined ? wanted : withoutEnding(kept);
    if (kept === undefined && page.title !== home) {
      for (let copy = 2; routes.has(pathRoute(`${path}.md`)); copy++) path = `${wanted} (${copy})`;
    }
    const route = pathRoute(`${path}.md`);
    routes.add(route);
    const names = [...(path === page.title ? [] : [page.title]), ...aliases.get(page.title) ?? []];
    const note = { page, path, file: kept ?? `${path}.md`, route, aliases: names };
    if (kept === undefined && page.title !== home && path !== page.title && !leftOut.has(page.title)) renamed.push(note);
    return note;
  }).filter((note) => !leftOut.has(note.page.title));

  const notesByTitle = new Map(notes.map((note) => [note.page.title, note]));
  // MediaWiki tells `la commune` from `La Commune`; readers and Svartz don't, so a link in another casing works here.
  const titlesInAnyCase = new Map([...redirects.keys(), ...pages.keys()].map((title) => [title.toLowerCase(), title]));
  const find = (raw: string): TitleTarget => {
    const title = canonicalTitle(wiki, raw);
    const { namespace, name } = splitNamespace(wiki, title);
    if (namespace?.id === CATEGORY_NAMESPACE) return { kind: "category", name };
    const full = namespace ? `${namespace.name}:${name}` : title;
    // Held whether or not this import lists the article: a partial one doesn't.
    const heldTitle = pages.has(full) && !leftOut.has(full) ? undefined : heldOnWiki.article(full);
    if (heldTitle !== undefined) return { kind: "left-out", title: heldTitle, held: true };
    const known = pages.has(full) || redirects.has(full) ? full : titlesInAnyCase.get(full.toLowerCase());
    if (known === undefined) {
      return namespace && !namespace.content ? { kind: "other", title: full } : { kind: "unwritten", title: full };
    }
    const end = followRedirect(redirects, known);
    const note = end && notesByTitle.get(end.title);
    if (note) return { kind: "note", note, section: end.section };
    return end && pages.has(end.title) ? { kind: "left-out", title: end.title, held: false } : { kind: "other", title: known };
  };

  const pastNote = (page: WikiPage, isTaken: (file: string) => boolean): Note => {
    const wanted = titlePath(wiki, page.title);
    let path = wanted;
    for (let copy = 2; routes.has(pathRoute(`${path}.md`)) || isTaken(`${path}.md`); copy++) path = `${wanted} (${copy})`;
    const route = pathRoute(`${path}.md`);
    routes.add(route);
    return { page, path, file: `${path}.md`, route, aliases: path === page.title ? [] : [page.title] };
  };

  return { notes, skipped, held: [...held, ...(isPartial ? [] : mapping.heldFiles.map((name) => `File:${name}`))], renamed, deadRedirects, find, pastNote };
}
