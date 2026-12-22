/**
 * Brings a wiki's articles over edit by edit: one commit for each, by its author, on its date, in the order they were
 * made. What came over is read back from those commits, so an import can stop anywhere and go on.
 */
import { Effect } from "effect";
import { createHash } from "node:crypto";
import { isRevisionFailure, revisionReader, type PageContent } from "./articles";
import { revisionAddress, type History, type Revision, type Wiki, type WikiContents } from "./client";
import { categoryTag, linkCategories, unlinkTags, type Finding } from "./convert";
import { author, commitSummary, importer, mayHoldAddress, quiet } from "./credit";
import { WikiRequestFailed } from "./errors";
import type { Held } from "./held";
import { commitMessage, readLedger, type Ledger, type WrittenNote } from "./ledger";
import type { ResolvedMapping } from "./mapping";
import { findImported, isNoteFile, noteTitle, readNote, tagsOf, writeNote, type ImportedNotes, type NoteContent } from "./notes";
import { LICENCE_NOTE, planVault, type Note, type Plan } from "./plan";
import { wikiOrigin, writeLicence, type HistoryCounts, type LocalChange } from "./report";
import { CommitWriter, dropProgress, findProgress, finish, listFiles, readBlobs, type FileChange, type JobName, type Repository } from "./repository";

/** Part of what names an import's progress. A new number keeps commits of another format from being gone on from. */
const FORMAT = 3;

export interface HistoryJob {
  readonly wiki: Wiki;
  readonly contents: WikiContents;
  readonly mapping: ResolvedMapping;
  readonly history: History;
  readonly held: Held;
  /** Takes addresses out of a title or text. */
  readonly clean: (text: string) => string;
  readonly repository: Repository;
  /** The titles a partial import asks for; empty for the whole wiki. */
  readonly only: readonly string[];
  readonly date: string;
  /** Whether to go ahead with this many edits. */
  readonly accept: (plan: Plan, edits: number) => Effect.Effect<boolean>;
  readonly onEdit?: (title: string, index: number, total: number) => void;
}

/** What an import with history did, for the report. */
export interface HistoryResult {
  readonly plan: Plan;
  readonly counts: HistoryCounts;
  readonly written: readonly Note[];
  readonly updated: readonly Note[];
  readonly existing: readonly Note[];
  readonly nameTaken: readonly Note[];
  readonly changedHere: readonly LocalChange[];
  /** Held articles that an earlier import brought over. */
  readonly heldHere: readonly string[];
  readonly failed: readonly { readonly note: Note; readonly reason: string }[];
  readonly findings: readonly { readonly note: Note; readonly finding: Finding }[];
}

// ---- The vault and the wiki, side by side

/** The vault as a commit has it. */
interface Vault {
  readonly files: ReadonlyMap<string, string>;
  /** The text of every note, by file. */
  readonly texts: ReadonlyMap<string, string>;
  readonly imported: ImportedNotes;
  readonly ledger: Ledger;
}

const readVault = (repository: Repository, wiki: Wiki, commit: string | undefined) =>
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
interface PendingPage {
  readonly note: Note;
  /** They end with the one the page shows now. */
  readonly revisions: readonly Revision[];
  /** Its first edit ever, which created it. */
  readonly created: number;
}

/** What each page of the wiki needs, given what the vault has. */
function comparePages({ history, clean }: HistoryJob, plan: Plan, { files, imported, ledger }: Vault) {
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

// ---- The notes, as the edits go by

/** What the importer's own notes in a vault hold at each edit. It answers with the changes each step makes. */
class NoteBook {
  /** The redirects there are by now. Their names are aliases from the edit that made them on. */
  private readonly redirects: Set<string>;

  constructor(
    private readonly plan: Plan,
    /** Each article's note, by page. Notes that changed here aren't in it, so nothing writes to them. */
    readonly notes: Map<number, { readonly file: string; readonly content: NoteContent }>,
    redirects: Iterable<string>,
  ) {
    this.redirects = new Set(redirects);
  }

  aliasesOf(note: Note): string[] {
    return note.aliases.filter((alias) => alias === note.title || this.redirects.has(alias));
  }

  write(note: Note, content: NoteContent): NoteChange[] {
    this.notes.set(note.page.id, { file: note.file, content });
    return [{ page: note.page.id, file: note.file, content: writeNote(content) }];
  }

  remove(page: number): NoteChange[] {
    const last = this.notes.get(page);
    this.notes.delete(page);
    return last ? [{ page, file: last.file }] : [];
  }

  /** Makes a title a redirect or stops it being one, and moves its name to the note it leads to now. */
  setRedirect(title: string, isRedirect: boolean): NoteChange[] {
    if (isRedirect) this.redirects.add(title);
    else if (!this.redirects.delete(title)) return [];
    const changes: NoteChange[] = [];
    for (const note of this.plan.notes) {
      const last = this.notes.get(note.page.id);
      if (!last) continue;
      const aliases = this.aliasesOf(note);
      // A note's own title is an alias once its file has another name. That alone is no reason to write to it.
      const redirected = (names: readonly string[]) => names.filter((name) => name !== note.title).join("\n");
      if (redirected(aliases) !== redirected(last.content.aliases)) changes.push(...this.write({ ...note, file: last.file }, { ...last.content, aliases }));
    }
    return changes;
  }
}

interface NoteChange extends WrittenNote {
  readonly content?: string;
}
const asFiles = (changes: readonly NoteChange[]): FileChange[] => changes.map(({ file, content }) => ({ file, content }));
/** Only the last change to a file counts, as when a redirect's name reaches a note the same edit wrote. */
const merged = (changes: readonly NoteChange[]): NoteChange[] => [...new Map(changes.map((change) => [change.file, change])).values()];

// ---- The import

/**
 * Imports the edits; undefined when `accept` turned them down. An interrupted import goes on from its progress, unless
 * a page in it can't be brought up to date: then it starts over without that page, so no old text reaches the branch.
 */
export const importHistory = (job: HistoryJob) =>
  Effect.gen(function* () {
    const { wiki, contents, mapping, repository, history } = job;
    const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
    const name: JobName = { vault: digest(repository.prefix), job: digest(FORMAT, wiki.indexUrl, mapping, job.only) };
    const before = yield* readVault(repository, wiki, repository.head);
    const progress = yield* findProgress(repository, name);

    const plan = (vault: Vault) => planVault({ ...job, imported: vault.imported, isPartial: job.only.length > 0 });
    const start = (vault: Vault) => {
      const planned = plan(vault);
      return { vault, plan: planned, ...comparePages(job, planned, vault) };
    };
    let from = progress === undefined || progress === repository.head ? undefined : progress;
    let now = start(from === undefined ? before : yield* readVault(repository, wiki, from));
    let total = [...now.pending.values()].reduce((sum, { revisions }) => sum + revisions.length, 0);
    if (!(yield* job.accept(now.plan, total))) return undefined;
    yield* dropProgress(repository, name, from);

    let step = 0;
    const announce = (title: string) => job.onEdit?.(title, step++, total);
    const orStop = (error: WikiRequestFailed) => Effect.fail(new WikiRequestFailed({
      url: error.url, status: error.status, message: `${error.message} What came over so far is kept, so import again to go on.`,
    }));

    /** Reads what each page shows now. A page that can't be read waits for the next import. */
    const readCurrent = (current: typeof now) =>
      Effect.gen(function* () {
        const read = revisionReader({ ...job, plan: current.plan, hiddenCategories: new Set(contents.hiddenCategories) });
        const shown = new Map<number, PageContent>();
        for (const [page, { note, revisions }] of current.pending) {
          announce(note.title);
          yield* read(note, revisions.at(-1)!.id).pipe(
            Effect.map((content) => shown.set(page, content)),
            Effect.catchAll((error) => {
              if (error instanceof WikiRequestFailed && !isRevisionFailure(error)) return orStop(error);
              // Without it the note would end on an older text and look finished.
              current.failed.push({ note, reason: error.message });
              current.pending.delete(page);
              return Effect.void;
            }),
          );
        }
        return { read, shown };
      });
    let text = yield* readCurrent(now);

    if (from !== undefined) {
      // Every page the progress has more of than the branch has to end up complete.
      const complete = new Set([...now.pending.keys(), ...now.existing.map((note) => note.page.id)]);
      const lastEdits = new Map(history.revisions.filter((revision) => !revision.hidden).map((revision) => [revision.page, revision.id]));
      const isStuck = [...now.vault.ledger.revisions].some(([revision, page]) =>
        !before.ledger.revisions.has(revision) && !complete.has(page) && !now.vault.ledger.revisions.has(lastEdits.get(page) ?? -1));
      if (isStuck) {
        yield* dropProgress(repository, name, undefined);
        from = undefined;
        now = start(before);
        step = 0;
        total = [...now.pending.values()].reduce((sum, { revisions }) => sum + revisions.length, 0);
        text = yield* readCurrent(now);
      }
    }
    const { vault, pending, isTaken } = now;
    const { read, shown } = text;

    /** Tags with a page once the site builds: of the notes this import leaves as they are, and of the texts it ends on. */
    const replaced = new Set([...pending.values()].map(({ note }) => note.file));
    const tags = new Set([
      ...tagsOf([...vault.texts].filter(([file]) => !replaced.has(file))),
      ...[...shown.values()].flatMap((content) => (content === "redirect" ? [] : content.tags)),
    ]);

    const untouched = [...vault.imported.articles].filter(([page, file]) => vault.files.get(file) === vault.ledger.notes.get(page));
    const notes = new Map(untouched.map(([page, file]) => [page, { file, content: readNote(vault.texts.get(file)!) }]));
    const waiting = new Set([...pending.values()].map(({ note }) => note.wikiTitle));
    const book = new NoteBook(now.plan, notes, [
      ...contents.redirects.map((redirect) => redirect.from).filter((title) => !waiting.has(title)),
      ...[...notes.values()].flatMap(({ content }) => content.aliases),
    ]);

    const order = [...pending].flatMap(([page, { note, revisions, created }]) => {
      const last = revisions.at(-1)!;
      const newest = Math.max(...revisions.map(({ at }) => at.getTime()));
      return revisions.map((revision) => ({
        page, note, revision, isFirst: revision.id === created, isLast: revision === last,
        // The text the page shows now has to come last, whatever its date.
        time: revision === last && revision.at.getTime() < newest ? newest + 1 : revision.at.getTime(),
      }));
    }).sort((a, b) => a.time - b.time || a.revision.id - b.revision.id);

    // ---- One commit for each edit

    const host = new URL(wiki.articleUrl).hostname;
    const findings: { note: Note; finding: Finding }[] = [];
    const writer = new CommitWriter(repository, name, from ?? repository.head);
    const commit = (summary: string, revision: Revision | undefined, changes: readonly NoteChange[], others: readonly FileChange[] = []) =>
      writer.add({
        author: revision ? author(revision.user, host) : importer(host), committer: importer(host), at: revision?.at ?? new Date(),
        message: commitMessage(repository, summary, revision ? revisionAddress(wiki, revision.page, revision.id) : wikiOrigin(wiki), changes),
        changes: [...asFiles(changes), ...others],
      });
    const mayNotShow = (summary: string) => mayHoldAddress(summary) || job.held.isNamedIn(summary);
    let unread = 0, withheldSummaries = 0;

    const addAll = Effect.gen(function* () {
      for (const { page, note, revision, isFirst, isLast } of order) {
        const address = revisionAddress(wiki, page, revision.id);
        if (!isLast) announce(note.title);
        const content = isLast ? shown.get(page)! : yield* read(note, revision.id).pipe(Effect.catchAll((error) =>
          (error instanceof WikiRequestFailed && !isRevisionFailure(error) ? orStop(error) : Effect.succeed(undefined))));

        const changes: NoteChange[] = [];
        let verb = isFirst ? `Create ${note.title}` : `Edit ${note.title}`;
        if (content === undefined) {
          // The note stays as it was and still moves on to this revision, so its author is in the article's history.
          unread++;
          const last = book.notes.get(page);
          if (last) changes.push(...book.write(note, { ...last.content, from: address }));
        } else if (content === "redirect") {
          changes.push(...book.remove(page), ...book.setRedirect(note.wikiTitle, true));
          const target = now.plan.find(note.wikiTitle);
          verb = target.kind === "note" ? `Redirect ${note.title} to ${target.note.title}` : `Redirect ${note.title}`;
        } else {
          findings.push(...content.findings.filter(({ kind }) => isLast || kind === "held").map((finding) => ({ note, finding })));
          changes.push(...book.setRedirect(note.wikiTitle, false), ...book.write(note, {
            title: noteTitle(note), aliases: book.aliasesOf(note), tags: content.tags, from: address,
            body: linkCategories(content.markdown, note, wiki, tags),
          }));
        }

        const summary = mayNotShow(revision.summary) ? undefined : commitSummary(revision.summary);
        if (summary === undefined && mayNotShow(revision.summary)) withheldSummaries++;
        yield* commit(summary ?? (job.held.isNamedIn(verb) ? "Edit an article" : quiet(verb)), revision, merged(changes));
      }

      // Notes nobody edited may link to a category that just lost its last article.
      const categories = new Map(contents.categories.map(job.clean).map((category) => [categoryTag(category), category]));
      const relinked = [...book.notes].flatMap(([page, { file, content }]) => {
        const body = unlinkTags(content.body, wiki, tags, categories);
        return body === content.body ? [] : [{ page, file, content: writeNote({ ...content, body }) }];
      });
      const isMissingLicence = book.notes.size > 0 && !vault.imported.own.has(LICENCE_NOTE);
      if (relinked.length > 0) yield* commit("Link categories without articles on the source wiki", undefined, relinked);
      if (isMissingLicence) {
        yield* commit("Credit the source wiki", undefined, [], [{ file: now.plan.freeFile(LICENCE_NOTE, isTaken), content: writeLicence(wiki, job.date, true) }]);
      }
    });
    // Whatever ends the import, git gets to finish what it was given: the next one goes on from there.
    yield* addAll.pipe(Effect.ensuring(Effect.ignore(writer.close())));
    yield* writer.close();
    yield* finish(repository, name);

    // ---- What came of it, counting what an interrupted import had brought over before

    const done = new Set([...vault.ledger.revisions.keys(), ...order.map(({ revision }) => revision.id)]);
    const came = history.revisions.filter(({ id }) => done.has(id) && !before.ledger.revisions.has(id));
    const touched = new Set(came.map(({ page }) => page));
    const arrived = now.plan.notes.filter((note) => touched.has(note.page.id) && book.notes.has(note.page.id));
    const isNew = (note: Note) => !before.imported.articles.has(note.page.id);
    const result: HistoryResult = {
      plan: now.plan, nameTaken: now.nameTaken, changedHere: now.changedHere, heldHere: now.heldHere, failed: now.failed, findings,
      counts: {
        imported: came.length,
        authors: new Set(came.flatMap(({ user }) => (user.name === undefined ? [] : [user.name]))).size,
        anonymous: came.filter(({ user }) => user.name === undefined).length,
        hidden: now.hidden, unread, withheldSummaries,
      },
      written: arrived.filter(isNew),
      updated: arrived.filter((note) => !isNew(note)),
      existing: now.existing.filter((note) => !touched.has(note.page.id)),
    };
    return result;
  });
