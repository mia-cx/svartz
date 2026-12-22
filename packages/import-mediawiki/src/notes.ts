/** The notes an import writes: what's in one, and how a later import knows them again. */
import { pageAccess } from "@svartz/plugins/routes";
import { Effect } from "effect";
import { articleAddress, readRevisionAddress, type Wiki, type WikiPage } from "./client";
import type { Fields } from "./fields";
import { frontmatter, ORIGIN_FIELD, readFrontmatter } from "./frontmatter";
import type { Note } from "./plan";
import { wikiOrigin } from "./report";

/** What a note says of its article. */
export interface NoteWords {
  /** Its page type and that type's fields. */
  readonly fields: Fields;
  readonly body: string;
}

/** What an import puts in a note. */
export interface NoteContent extends NoteWords {
  readonly title?: string;
  readonly aliases: readonly string[];
  readonly tags: readonly string[];
  /** The address of the revision it holds. */
  readonly from: string;
}

/** All of it as one text, to look for something in. */
export const wordsOf = ({ fields, body }: NoteWords): string => [...Object.values(fields).flat().map(String), body].join("\n");

/** Puts the text and each value of a field through `change`, which also gets the field's name. */
export const changeWords = <E>({ fields, body }: NoteWords, change: (text: string, field?: string) => Effect.Effect<string, E>): Effect.Effect<NoteWords, E> =>
  Effect.gen(function* () {
    const changed: Record<string, Fields[string]> = {};
    for (const [name, value] of Object.entries(fields)) {
      changed[name] = typeof value === "string" ? yield* change(value, name) : typeof value === "number" ? value : yield* Effect.forEach(value, (each) => change(each, name));
    }
    return { fields: changed, body: yield* change(body) };
  });

export const writeNote = ({ title, fields, aliases, tags, from, body }: NoteContent): string =>
  [frontmatter({ title, ...fields, aliases, tags, [ORIGIN_FIELD]: from }), body].join("\n");

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

/** Reads back a note that nobody changed since {@link writeNote} wrote it. */
export const readNote = (note: string): NoteContent => {
  const { title, aliases, tags, [ORIGIN_FIELD]: from, ...fields } = readFrontmatter(note);
  return {
    title: typeof title === "string" ? title : undefined, fields: fields as Fields, aliases: strings(aliases), tags: strings(tags), from: String(from),
    body: note.replace(/^---\n[\s\S]*?\n---\n\n?/, ""),
  };
};

/** The title a note needs when its file name doesn't already give it. */
export function noteTitle({ title, shownTitle = title, path }: Note): string | undefined {
  return shownTitle === path.split("/").at(-1) ? undefined : shownTitle;
}

/** The endings Svartz reads as notes. */
export const isNoteFile = (file: string): boolean =>
  /\.(?:md|mdx|svx)$/.test(file) && !file.split("/").some((segment) => segment.startsWith(".") || segment === "node_modules");

/** The notes earlier imports of a wiki left in a vault. */
export interface ImportedNotes {
  /** Every file one of them is in, the importer's own notes included. */
  readonly files: readonly string[];
  /** The file of each article's note, by page number. */
  readonly articles: ReadonlyMap<number, string>;
  /** The files of the importer's own notes, by title. */
  readonly own: ReadonlyMap<string, readonly string[]>;
  readonly fileOf: (page: Pick<WikiPage, "id" | "title">) => string | undefined;
}

/** Finds the notes of earlier imports among a vault's notes, given with their content. */
export function findImported(wiki: Wiki, notes: Iterable<readonly [file: string, content: string]>): ImportedNotes {
  const files: string[] = [];
  const articles = new Map<number, string>();
  const own = new Map<string, string[]>();
  const byAddress = new Map<string, string>();
  for (const [file, content] of [...notes].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { title, [ORIGIN_FIELD]: from } = readFrontmatter(content);
    if (typeof from !== "string") continue;
    const revision = readRevisionAddress(wiki, from);
    if (from === wikiOrigin(wiki)) own.set(String(title), [...own.get(String(title)) ?? [], file]);
    else if (!revision) byAddress.set(from, file);
    else if (!articles.has(revision.page)) articles.set(revision.page, file);
    files.push(file);
  }
  return {
    files, articles, own,
    // The first imports gave an article's address without its number.
    fileOf: ({ id, title }) => articles.get(id) ?? byAddress.get(articleAddress(wiki, title)),
  };
}

/**
 * The tags among a vault's notes that surely have a page once the site builds. Only published notes give a tag its
 * page, and what a site leaves out is up to its settings, so somebody's own notes don't count. Nor do another wiki's:
 * an import of that one can take the tag away again without this one's links following.
 */
export const tagsOf = (wiki: Wiki, notes: Iterable<readonly [file: string, content: string]>): Set<string> =>
  new Set([...notes].map(([, content]) => readFrontmatter(content))
    .filter((note) => {
      const access = pageAccess(note);
      return readRevisionAddress(wiki, String(note[ORIGIN_FIELD])) !== undefined && !access.private && !access.draft && !access.protected;
    })
    .flatMap(({ tags }) => strings(tags)).map((tag) => tag.trim().replace(/^#/, "").toLowerCase()));
