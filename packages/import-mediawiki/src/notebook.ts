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
    /** Each article's note, by page. Notes that changed here aren't in it, so nothing writes to them. */
    readonly notes: Map<number, { readonly file: string; readonly content: NoteContent; readonly wikiTitle?: string }>,
    redirects: Iterable<Redirect>,
    /** Takes addresses out of a title. */
    private readonly clean: (title: string) => string,
  ) {
    this.redirects = new Map([...redirects].map((redirect) => [redirect.from, redirect]));
  }

  /** The names of the redirects that lead to each article, by its title. One that quotes an address finds nothing without it. */
  private names(): Map<string, string[]> {
    const names = new Map<string, string[]>();
    const articles = new Set([...this.notes.values()].map(({ wikiTitle }) => wikiTitle));
    for (const from of [...this.redirects.keys()].filter((title) => this.clean(title) === title).sort()) {
      let end = followRedirect(this.redirects, from)?.title;
      // A title with nothing at it yet is one the article had before it was renamed.
      const renamed = end === undefined || articles.has(end) ? undefined : this.plan.find(end);
      if (renamed?.kind === "note") end = renamed.note.wikiTitle;
      if (end !== undefined) names.set(end, [...names.get(end) ?? [], from]);
    }
    return names;
  }

  /** A note's own title is an alias once its file has another name. */
  private aliases(note: Note, names: ReadonlyMap<string, readonly string[]>): string[] {
    return [...note.aliases.filter((alias) => alias === note.title), ...names.get(note.wikiTitle) ?? []];
  }

  aliasesOf(note: Note): string[] {
    return this.aliases(note, this.names());
  }

  write(note: Note, content: NoteContent): NoteChange[] {
    this.notes.set(note.page.id, { file: note.file, content, wikiTitle: note.wikiTitle });
    return [{ page: note.page.id, file: note.file, content: writeNote(content) }];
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
    const names = this.names();
    return this.plan.notes.flatMap((note) => {
      const last = this.notes.get(note.page.id);
      if (!last) return [];
      const aliases = this.aliases(note, names);
      // Its own title alone is no reason to write to a note, nor is another order.
      const redirected = (all: readonly string[]) => all.filter((name) => name !== note.title).sort().join("\n");
      return redirected(aliases) === redirected(last.content.aliases) ? [] : this.write({ ...note, file: last.file }, { ...last.content, aliases });
    });
  }
}
