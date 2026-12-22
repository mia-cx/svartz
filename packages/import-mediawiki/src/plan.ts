/** Decides, before any article is read, which note each one becomes, so every link can be written the first time. */
import { pathRoute } from "@svartz/plugins/routes";
import type { Redirect, Wiki, WikiContents, WikiPage } from "./client";
import type { Held } from "./held";
import { parseBody, plainText } from "./html";
import type { ResolvedMapping } from "./mapping";
import type { ImportedNotes } from "./notes";

export const REPORT_NOTE = "Import report";
export const LICENCE_NOTE = "Source licence";
export const FILE_NOTE = "File credits";

const MEDIA_NAMESPACE = -2, SPECIAL_NAMESPACE = -1, FILE_NAMESPACE = 6, CATEGORY_NAMESPACE = 14;

/**
 * An article and the note it becomes. Everything here is fit to write down, except `wikiTitle`: a title can quote the
 * address of someone who edited without an account.
 */
export interface Note {
  readonly page: Omit<WikiPage, "title" | "displayTitle">;
  /** The title as the wiki has it, only for asking the wiki about it. */
  readonly wikiTitle: string;
  readonly title: string;
  /** The title the article shows, when it sets another. */
  readonly shownTitle?: string;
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
  readonly pastNote: (page: Pick<WikiPage, "id" | "title">, isTaken: (file: string) => boolean) => Note;
  /** A file name nothing in this import or the vault has, `name` itself when that's free. */
  readonly freeFile: (name: string, isTaken: (file: string) => boolean) => string;
}

export interface PlanInput {
  readonly wiki: Wiki;
  readonly contents: WikiContents;
  readonly mapping: ResolvedMapping;
  /** What the vault holds already. Those articles keep the file they have. */
  readonly imported: ImportedNotes;
  readonly held: Held;
  /** Whether the contents are only the articles somebody asked for. */
  readonly isPartial: boolean;
  /** Takes addresses out of a title. Every name that gets written down goes through it here, and nowhere else. */
  readonly clean: (title: string) => string;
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

/** The page that `name` in the talk namespace `talk` is about. MediaWiki numbers each talk namespace after its own. */
function subjectTitle(wiki: Wiki, talk: number, name: string): string {
  const namespace = wiki.namespaces.find(({ id }) => id === talk - 1);
  return namespace?.name ? `${namespace.name}:${name}` : name;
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
export function followRedirect(redirects: ReadonlyMap<string, Redirect>, title: string): { title: string; section?: string } | undefined {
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

/** Lays the wiki's articles out as notes, leaving out what the mapping says. */
export function planVault({ wiki, contents, mapping, imported, held: heldOnWiki, isPartial, clean }: PlanInput): Plan {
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
  // The importer's own notes keep their first name free of articles, and any numbered one they have.
  const routes = new Set([`${REPORT_NOTE}.md`, `${LICENCE_NOTE}.md`, `${FILE_NOTE}.md`, "index.md", ...imported.files].map((file) => pathRoute(file)));
  /** Takes the first free path for `wanted`. */
  const claim = (title: string, isTaken: (file: string) => boolean = () => false): string => {
    // A file may stand where a folder has to go, and then no name in that folder is free.
    const wanted = title.split("/").reduce((folder, name) => {
      let free = folder;
      for (let copy = 2; isTaken(`${free}/${name}/.free`); copy++) free = `${folder} (${copy})`;
      return `${free}/${name}`;
    });
    let path = wanted;
    for (let copy = 2; routes.has(pathRoute(`${path}.md`)) || isTaken(`${path}.md`); copy++) path = `${wanted} (${copy})`;
    routes.add(pathRoute(`${path}.md`));
    return path;
  };
  const noteAt = (page: WikiPage, file: string, otherNames: readonly string[]): Note => {
    const { title: wikiTitle, displayTitle, ...rest } = page;
    const title = clean(wikiTitle);
    const path = withoutEnding(file);
    const shownTitle = displayTitle && clean(plainText(parseBody(displayTitle)));
    // An alias finds an old name again. One without its address would find nothing.
    const names = [...(path === title ? [] : [title]), ...otherNames.filter((name) => clean(name) === name)];
    return { page: rest, wikiTitle, title, shownTitle: shownTitle || undefined, path, file, route: pathRoute(file), aliases: names };
  };

  const renamed: Note[] = [];
  // Articles that stay behind get a path too, so one that comes over later moves no other.
  const notes = [...pages.values()].sort((a, b) => (a.title < b.title ? -1 : 1)).map((page): Note => {
    const kept = imported.fileOf(page);
    const isHome = page.title === home;
    const file = kept ?? `${isHome ? "index" : claim(titlePath(wiki, clean(page.title)))}.md`;
    const note = noteAt(page, file, aliases.get(page.title) ?? []);
    if (kept === undefined && !isHome && note.path !== note.title && !leftOut.has(page.title)) renamed.push(note);
    return note;
  }).filter((note) => !leftOut.has(note.wikiTitle));

  const notesByTitle = new Map(notes.map((note) => [note.wikiTitle, note]));
  // MediaWiki tells `la commune` from `La Commune`; readers and Svartz don't, so a link in another casing works here.
  const titlesInAnyCase = new Map([...redirects.keys(), ...pages.keys()].map((title) => [title.toLowerCase(), title]));
  const find = (raw: string): TitleTarget => {
    const title = canonicalTitle(wiki, raw);
    const { namespace, name } = splitNamespace(wiki, title);
    if (namespace?.id === CATEGORY_NAMESPACE) return { kind: "category", name };
    const full = namespace ? `${namespace.name}:${name}` : title;
    const heldOut = (name: string | undefined): TitleTarget | undefined =>
      (name === undefined ? undefined : { kind: "left-out", title: name, held: true });
    // The wiki's own titles tell `Secret case` from `Secret Case`. Only one it doesn't list may be a held one misspelt.
    const isListed = pages.has(full) || redirects.has(full);
    const heldTitle = heldOut(heldOnWiki.page(full) ?? (isListed ? undefined : heldOnWiki.pageInAnySpelling(full)));
    if (heldTitle) return heldTitle;
    if (namespace?.id === FILE_NAMESPACE || namespace?.id === MEDIA_NAMESPACE) {
      const file = heldOut(heldOnWiki.file(name));
      if (file) return file;
    }
    // A page about a held one gives its title away: its talk page, or `Special:History/Secret case`.
    const subject = namespace === undefined ? undefined
      : namespace.id === SPECIAL_NAMESPACE ? /\/(.+)$/.exec(name)?.[1]
      : namespace.id > 0 && namespace.id % 2 === 1 ? subjectTitle(wiki, namespace.id, name) : undefined;
    const about = subject === undefined ? undefined : find(subject);
    if (about?.kind === "left-out" && about.held) return about;
    const known = pages.has(full) || redirects.has(full) ? full : titlesInAnyCase.get(full.toLowerCase());
    if (known === undefined) {
      return namespace && !namespace.content ? { kind: "other", title: full } : { kind: "unwritten", title: full };
    }
    const end = followRedirect(redirects, known);
    const note = end && notesByTitle.get(end.title);
    if (note) return { kind: "note", note, section: end.section };
    return end && pages.has(end.title) ? { kind: "left-out", title: end.title, held: false } : { kind: "other", title: known };
  };

  return {
    notes, renamed, find,
    skipped: skipped.map(clean),
    held: [...held, ...(isPartial ? [] : mapping.heldFiles.map((name) => `File:${name}`))].map(clean),
    deadRedirects: deadRedirects.map((redirect) => ({ ...redirect, from: clean(redirect.from), to: clean(redirect.to) })),
    pastNote: (page, isTaken) => noteAt(
      { ...page, revision: 0, empty: false, contentModel: "wikitext" },
      `${claim(titlePath(wiki, clean(page.title)), isTaken)}.md`, [],
    ),
    freeFile: (name, isTaken) => {
      const isReserved = imported.files.includes(`${name}.md`) || isTaken(`${name}.md`);
      return `${isReserved ? claim(name, isTaken) : name}.md`;
    },
  };
}
