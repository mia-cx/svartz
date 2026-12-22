/** The notes an import writes: what's in one, and how a later import knows them again. */
import { articleAddress, readRevisionAddress, type Wiki, type WikiPage } from "./client";
import { frontmatter, ORIGIN_FIELD, readFrontmatter } from "./frontmatter";
import { parseBody, plainText } from "./html";
import type { Note } from "./plan";
import { wikiOrigin } from "./report";

/** What an import puts in a note. */
export interface NoteContent {
  readonly title?: string;
  readonly aliases: readonly string[];
  readonly tags: readonly string[];
  /** The address of the revision it holds. */
  readonly from: string;
  readonly body: string;
}

export const writeNote = ({ title, aliases, tags, from, body }: NoteContent): string =>
  [frontmatter({ title, aliases, tags, [ORIGIN_FIELD]: from }), body].join("\n");

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

/** Reads back a note that nobody changed since {@link writeNote} wrote it. */
export const readNote = (note: string): NoteContent => {
  const { title, aliases, tags, [ORIGIN_FIELD]: from } = readFrontmatter(note);
  return {
    title: typeof title === "string" ? title : undefined, aliases: strings(aliases), tags: strings(tags), from: String(from),
    body: note.replace(/^---\n[\s\S]*?\n---\n\n?/, ""),
  };
};

/** The title a note needs when its file name doesn't already give it. */
export function noteTitle({ page, path }: Note): string | undefined {
  const shown = (page.displayTitle && plainText(parseBody(page.displayTitle))) || page.title;
  return shown === path.split("/").at(-1) ? undefined : shown;
}

/** The endings Svartz reads as notes. */
export const isNoteFile = (file: string): boolean =>
  /\.(?:md|mdx|svx)$/.test(file) && !file.split("/").some((segment) => segment.startsWith(".") || segment === "node_modules");

/** The notes earlier imports of a wiki left in a vault. */
export interface ImportedNotes {
  /** Every file one of them is in, the importer's own notes included. */
  readonly files: readonly string[];
  /** Each article's note, by page number, with the revision it holds. */
  readonly articles: ReadonlyMap<number, { readonly file: string; readonly revision: number }>;
  /** The importer's own notes, by title. */
  readonly own: ReadonlyMap<string, string>;
  readonly fileOf: (page: Pick<WikiPage, "id" | "title">) => string | undefined;
  readonly tags: readonly string[];
}

/** Finds the notes of earlier imports among a vault's files, given with their content. */
export function findImported(wiki: Wiki, notes: Iterable<readonly [file: string, content: string]>): ImportedNotes {
  const files: string[] = [];
  const articles = new Map<number, { file: string; revision: number }>();
  const own = new Map<string, string>();
  const byAddress = new Map<string, string>();
  const tags: string[] = [];
  for (const [file, content] of [...notes].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const properties = readFrontmatter(content);
    const from = properties[ORIGIN_FIELD];
    if (typeof from !== "string") continue;
    const revision = readRevisionAddress(wiki, from);
    if (from === wikiOrigin(wiki)) {
      const title = String(properties.title);
      if (!own.has(title)) own.set(title, file);
    } else if (revision) {
      if (!articles.has(revision.page)) articles.set(revision.page, { file, revision: revision.revision });
    } else byAddress.set(from, file);
    files.push(file);
    tags.push(...strings(properties.tags));
  }
  return {
    files, articles, own, tags,
    // The first imports gave an article's address without its number.
    fileOf: ({ id, title }) => articles.get(id)?.file ?? byAddress.get(articleAddress(wiki, title)),
  };
}

