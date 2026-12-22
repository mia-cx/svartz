/** The vault side by side with the wiki: what each page of the wiki needs, given what earlier imports and people left. */
import { Effect } from "effect";
import type { Revision, Wiki } from "./client";
import type { HistoryJob } from "./history";
import { readLedger, type Ledger } from "./ledger";
import { findImported, isNoteFile, type ImportedNotes } from "./notes";
import type { Note, Plan } from "./plan";
import type { LocalChange } from "./report";
import { listFiles, readBlobs, type Repository } from "./repository";

/** The vault as a commit has it. */
export interface Vault {
  readonly files: ReadonlyMap<string, string>;
  /** The text of every note, by file. */
  readonly texts: ReadonlyMap<string, string>;
  readonly imported: ImportedNotes;
  readonly ledger: Ledger;
}

export const readVault = (repository: Repository, wiki: Wiki, commit: string | undefined) =>
  Effect.gen(function* () {
    const files = yield* listFiles(repository, commit);
    const names = [...files.keys()].filter(isNoteFile);
    const contents = yield* readBlobs(repository, names.map((file) => files.get(file)!));
    const texts = new Map(names.map((file, index) => [file, contents[index]!]));
    const vault: Vault = { files, texts, imported: findImported(wiki, texts), ledger: yield* readLedger(repository, wiki, commit) };
    return vault;
  });

/** Whether a file or folder stands in the way of a new file. Some systems don't tell `Paris.md` from `paris.md`. */
function occupancy(files: Iterable<string>): (file: string) => boolean {
  const parents = (file: string) => file.split("/").slice(0, -1).map((_, index, all) => all.slice(0, index + 1).join("/"));
  const taken = new Set([...files].map((file) => file.toLowerCase()));
  const folders = new Set([...taken].flatMap(parents));
  return (file) => {
    const name = file.toLowerCase();
    return taken.has(name) || folders.has(name) || parents(name).some((folder) => taken.has(folder));
  };
}

/**
 * A page's edits in order, ending with the one it showed when the wiki listed its articles. An edit both newer and
 * numbered higher came in since. One that's only numbered higher is an older edit that was moved from another wiki.
 */
function inOrder(revisions: readonly Revision[], latest: number | undefined): readonly Revision[] {
  const last = revisions.find(({ id }) => id === latest);
  if (!last) return revisions;
  return [...revisions.filter(({ id, at }) => id !== last.id && !(id > last.id && at >= last.at)), last];
}

/** A page with edits to bring over. */
export interface PendingPage {
  readonly note: Note;
  /** They end with the one the page shows now. */
  readonly revisions: readonly Revision[];
  /** Its first edit ever, which created it. */
  readonly created: number;
}

/** What each page of the wiki needs, given what the vault has. */
export function comparePages({ history, clean }: Pick<HistoryJob, "history" | "clean">, plan: Plan, { files, imported, ledger }: Vault) {
  const isTaken = occupancy(files.keys());
  const articles = new Map(plan.notes.map((note) => [note.page.id, note]));
  const pages = new Map<number, Revision[]>();
  for (const revision of history.revisions) {
    const own = pages.get(revision.page);
    if (own) own.push(revision);
    else pages.set(revision.page, [revision]);
  }

  const pending = new Map<number, PendingPage>();
  const existing: Note[] = [], nameTaken: Note[] = [];
  const changedHere: LocalChange[] = [];
  const heldHere: string[] = [];
  const failed: { note: Note; reason: string }[] = [];
  let hidden = 0;
  for (const [id, all] of pages) {
    const { title } = all[0]!;
    // An article that became a redirect to a held one may have been an earlier version of it.
    const named = plan.find(title);
    if (named.kind === "left-out") {
      if (named.held && ledger.notes.has(id)) heldHere.push(clean(title));
      continue;
    }
    const article = articles.get(id);
    const revisions = inOrder(all, article?.page.revision);
    hidden += revisions.filter((revision) => revision.hidden).length;
    const fresh = revisions.slice(revisions.findLastIndex((revision) => ledger.revisions.has(revision.id)) + 1);
    const shown = fresh.filter((revision) => !revision.hidden);

    const file = imported.fileOf({ id, title });
    // The last import's own words are the only ones to write over. Any others are somebody's work, a deletion included.
    const lastBlob = ledger.notes.get(id);
    if (file === undefined ? lastBlob !== undefined : files.get(file) !== lastBlob) {
      changedHere.push({ title: clean(title), isDeleted: file === undefined, withheld: shown.length });
      continue;
    }
    if (shown.length === 0) {
      if (article && file !== undefined) existing.push(article);
      continue;
    }
    if (article && file === undefined && isTaken(article.file)) {
      nameTaken.push(article);
      continue;
    }
    const past = article ?? plan.pastNote({ id, title }, isTaken);
    const note = file === undefined ? past : { ...past, file };
    if (note.page.contentModel !== "wikitext") failed.push({ note, reason: `it holds ${note.page.contentModel}, not an article` });
    else if (fresh.at(-1)!.hidden) failed.push({ note, reason: "the wiki hides its current text" });
    else pending.set(id, { note, revisions: shown, created: revisions[0]!.id });
  }
  return { pending, existing, nameTaken, changedHere, heldHere, failed, hidden, isTaken };
}
