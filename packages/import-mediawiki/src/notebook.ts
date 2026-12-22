/** What the importer's own notes in a vault hold at each edit. */
import type { Redirect } from "./client";
import type { WrittenNote } from "./ledger";
import { writeNote, type NoteContent } from "./notes";
import { followRedirect, type Note, type Plan } from "./plan";
import type { FileChange } from "./repository";

export interface NoteChange extends WrittenNote {
  readonly content?: string;
}
export const asFiles = (changes: readonly NoteChange[]): FileChange[] => changes.map(({ file, content }) => ({ file, content }));
/** Only the last change to a file counts, as when a redirect's name reaches a note the same edit wrote. */
export const merged = (changes: readonly NoteChange[]): NoteChange[] => [...new Map(changes.map((change) => [change.file, change])).values()];

/** Follows the notes and redirects through the edits. It answers with the changes each step makes. */
export class NoteBook {
  /** Where each redirect leads by now, by its title. Its name is an alias of the note at the end. */
  private readonly redirects: Map<string, Redirect>;

  constructor(
    private readonly plan: Plan,
    /**
     * What each article's note holds, by page. Notes that changed here aren't in it, so nothing writes to them. One that
     * this import doesn't know the article of has no `note`.
     */
    readonly notes: Map<number, { readonly file: string; readonly content: NoteContent; readonly note?: Note }>,
    redirects: Iterable<Redirect>,
    /** Takes addresses out of a title. */
    private readonly clean: (title: string) => string,
  ) {
    this.redirects = new Map([...redirects].map((redirect) => [redirect.from, redirect]));
  }

  /** The articles there are by now, by title. Some are redirects on the wiki today. */
  private articles(): Map<string, Note> {
    return new Map([...this.notes.values()].flatMap(({ note }) => (note ? [[note.wikiTitle, note]] : [])));
  }

  /** The article a title leads to by now. */
  find(title: string, articles = this.articles()): Note | undefined {
    const end = followRedirect(this.redirects, title)?.title;
    if (end === undefined) return undefined;
    const target = this.plan.find(end);
    // A title with nothing at it yet is one the article had before it was renamed.
    return articles.get(end) ?? (target.kind === "note" ? target.note : undefined);
  }

  /** The names of the redirects that lead to each article, by its page. One that quotes an address finds nothing without it. */
  private names(): Map<number, string[]> {
    const names = new Map<number, string[]>();
    const articles = this.articles();
    for (const from of [...this.redirects.keys()].filter((title) => this.clean(title) === title).sort()) {
      const page = this.find(from, articles)?.page.id;
      if (page !== undefined) names.set(page, [...names.get(page) ?? [], from]);
    }
    return names;
  }

  /** A note's own title is an alias once its file has another name. */
  private aliases(note: Note, names: ReadonlyMap<number, readonly string[]>): string[] {
    return [...note.aliases.filter((alias) => alias === note.title), ...names.get(note.page.id) ?? []];
  }

  write(note: Note, content: NoteContent): NoteChange[] {
    this.notes.set(note.page.id, { file: note.file, content, note });
    return [{ page: note.page.id, file: note.file, content: writeNote(content) }];
  }

  /** Gives a note other words, whether or not this import knows its article. */
  update(page: number, content: NoteContent): NoteChange[] {
    const last = this.notes.get(page);
    if (!last) return [];
    this.notes.set(page, { ...last, content });
    return [{ page, file: last.file, content: writeNote(content) }];
  }

  /** Writes an article's text. Its title is no redirect from then on, and names of others that were waiting for it move to it. */
  writeArticle(note: Note, content: Omit<NoteContent, "aliases">): NoteChange[] {
    this.redirects.delete(note.wikiTitle);
    // It has to be there for a redirect to lead to it.
    this.write(note, { ...content, aliases: [] });
    return [...this.write(note, { ...content, aliases: this.aliases(note, this.names()) }), ...this.moveNames()];
  }

  remove(page: number): NoteChange[] {
    const last = this.notes.get(page);
    this.notes.delete(page);
    return last ? [{ page, file: last.file }] : [];
  }

  /** Makes a title lead to another, or nowhere any more, and moves its name to the note it leads to now. */
  setRedirect(from: string, to: string | undefined): NoteChange[] {
    if (this.redirects.get(from)?.to === to) return [];
    if (to === undefined) this.redirects.delete(from);
    else this.redirects.set(from, { from, to });
    return this.moveNames();
  }

  /** Writes the notes whose names are others by now. */
  private moveNames(): NoteChange[] {
    const names = this.names();
    return [...this.notes.values()].flatMap(({ file, content, note }) => {
      if (!note) return [];
      const aliases = this.aliases(note, names);
      // Its own title alone is no reason to write to a note, nor is another order.
      const redirected = (all: readonly string[]) => all.filter((name) => name !== note.title).sort().join("\n");
      return redirected(aliases) === redirected(content.aliases) ? [] : this.write({ ...note, file }, { ...content, aliases });
    });
  }
}
