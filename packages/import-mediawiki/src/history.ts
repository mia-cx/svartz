/**
 * Brings a wiki's articles over edit by edit: one commit for each, by its author, on its date, in the order they were
 * made. Every commit names its revision, which is all a later import needs to know where this one stopped.
 */
import { Effect } from "effect";
import { createHash } from "node:crypto";
import { isRevisionFailure, revisionReader, spellings, type PageContent } from "./articles";
import {
  readHistory, readRevisionAddress, revisionAddress, type Revision, type Wiki, type WikiContents,
} from "./client";
import { linkCategories, type Finding } from "./convert";
import { author, commitSummary, importer } from "./credit";
import { WikiRequestFailed } from "./errors";
import type { ResolvedMapping } from "./mapping";
import { findImported, isNoteFile, noteTitle, readNote, writeNote, type NoteContent } from "./notes";
import { LICENCE_NOTE, planVault, type Note, type Plan } from "./plan";
import { writeLicence, type HistoryCounts } from "./report";
import {
  CommitWriter, findProgress, finish, listFiles, listImportCommits, readBlobs, REVISION_TRAILER, type FileChange, type Repository,
} from "./repository";

/** Part of what names an import's progress. A new number keeps commits of an older importer from being gone on from. */
const FORMAT = 1;

export interface HistoryJob {
  readonly wiki: Wiki;
  readonly contents: WikiContents;
  readonly mapping: ResolvedMapping;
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
  readonly changedHere: readonly string[];
  /** Held articles that an earlier import brought over. */
  readonly heldHere: readonly string[];
  readonly failed: readonly { readonly note: Note; readonly reason: string }[];
  readonly findings: readonly { readonly note: Note; readonly finding: Finding }[];
}

/** A page with edits to bring over. */
interface PendingPage {
  readonly note: Note;
  readonly revisions: readonly Revision[];
  /** Its first edit ever, which created it. */
  readonly created: number;
  /** The revision an article shows now, which decides what the vault ends up with. */
  readonly latest?: number;
}

/** The vault as a commit has it: its files, and the notes imports left there. */
const readVault = (repository: Repository, wiki: Wiki, commit: string | undefined) =>
  Effect.gen(function* () {
    const files = yield* listFiles(repository, commit);
    const names = [...files.keys()].filter(isNoteFile);
    const texts = yield* readBlobs(repository, names.map((file) => files.get(file)!));
    const contents = new Map(names.map((file, index) => [file, texts[index]!]));
    return { files, contents, imported: findImported(wiki, contents) };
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

/** Imports the edits; undefined when `accept` turned them down. */
export const importHistory = (job: HistoryJob) =>
  Effect.gen(function* () {
    const { wiki, contents, mapping, repository } = job;
    const history = yield* readHistory(wiki, contents, job.only.length > 0);

    // ---- What's here already

    const key = createHash("sha256").update(JSON.stringify([FORMAT, wiki.indexUrl, repository.prefix, mapping, job.only])).digest("hex").slice(0, 16);
    const base = (yield* findProgress(repository, key)) ?? repository.head;
    const vault = yield* readVault(repository, wiki, base);
    const before = base === repository.head ? vault.imported : (yield* readVault(repository, wiki, repository.head)).imported;
    const commits = yield* listImportCommits(repository, base);
    const { imported } = vault;
    const plan = planVault(wiki, contents, mapping, imported);

    /** Each page's newest commit, and which revisions came over. */
    const lastCommits = new Map<number, (typeof commits)[number]>();
    const done = new Set<number>();
    /** What the imports last wrote to each file. A note that differs from it changed here. */
    const lastWrites = new Map<string, string | undefined>();
    for (const commit of commits) {
      const revision = readRevisionAddress(wiki, commit.from);
      if (!revision) continue;
      done.add(revision.revision);
      if (!lastCommits.has(revision.page)) lastCommits.set(revision.page, commit);
      for (const [file, blob] of commit.wrote) if (!lastWrites.has(file)) lastWrites.set(file, blob);
    }
    const lastBlobs = new Set(lastWrites.values());
    const isUntouched = (file: string) => lastBlobs.has(vault.files.get(file));

    /** Whether the last import left a note of this page that's gone now. */
    const wasDeletedHere = (page: number) =>
      Effect.gen(function* () {
        const blobs = [...lastCommits.get(page)?.wrote.values() ?? []].filter((blob) => blob !== undefined);
        const notes = yield* readBlobs(repository, blobs);
        return notes.some((note) => readRevisionAddress(wiki, readNote(note).from)?.page === page);
      });

    // ---- What there is to bring over

    const pages = new Map<number, Revision[]>();
    for (const revision of history.revisions) {
      const own = pages.get(revision.page);
      if (own) own.push(revision);
      else pages.set(revision.page, [revision]);
    }
    const notesByPage = new Map(plan.notes.map((note) => [note.page.id, note]));
    const isTaken = occupancy(vault.files.keys());

    const pending = new Map<number, PendingPage>();
    const existing: Note[] = [];
    const nameTaken: Note[] = [];
    const changedHere: string[] = [];
    const heldHere: string[] = [];
    const failed: { note: Note; reason: string }[] = [];
    let hidden = 0;
    for (const [page, all] of pages) {
      const { title } = all[0]!;
      // An article that became a redirect to a held one may have been an earlier version of it.
      const named = plan.find(title);
      if (named.kind === "left-out") {
        if (named.held && lastCommits.has(page)) heldHere.push(title);
        continue;
      }
      const article = notesByPage.get(page);
      const revisions = inOrder(all, article?.page.revision);
      const fresh = revisions.slice(revisions.findLastIndex(({ id }) => done.has(id)) + 1);
      const shown = fresh.filter((revision) => !revision.hidden);
      hidden += revisions.filter((revision) => revision.hidden).length;
      const file = imported.fileOf({ id: page, title });
      if (shown.length === 0) {
        if (article && file !== undefined) existing.push(article);
        continue;
      }
      if (file === undefined ? yield* wasDeletedHere(page) : !isUntouched(file)) {
        changedHere.push(title);
        continue;
      }
      if (article && file === undefined && isTaken(article.file)) {
        nameTaken.push(article);
        continue;
      }
      if (article && article.page.contentModel !== "wikitext") {
        failed.push({ note: article, reason: `it holds ${article.page.contentModel}, not an article` });
        continue;
      }
      const past = { id: page, title, revision: 0, empty: false, contentModel: "wikitext" };
      const note = article ?? (file === undefined ? plan.pastNote(past, isTaken) : { ...plan.pastNote(past, isTaken), file });
      pending.set(page, { note, revisions: shown, created: revisions[0]!.id, latest: shown.find(({ id }) => id === article?.page.revision)?.id });
    }

    const total = [...pending.values()].reduce((sum, { revisions }) => sum + revisions.length, 0);
    if (!(yield* job.accept(plan, total))) return undefined;

    // ---- The current text, whose tags decide which categories have a page

    const read = revisionReader({
      wiki, plan, hiddenCategories: new Set(contents.hiddenCategories), heldFiles: new Set(mapping.heldFiles), addresses: history.addresses,
    });
    const findings: { note: Note; finding: Finding }[] = [];
    const current = new Map<number, PageContent>();
    let step = 0;
    const announce = (title: string) => job.onEdit?.(title, step++, total);
    const kept = Effect.mapError((error: WikiRequestFailed) => new WikiRequestFailed({
      url: error.url, status: error.status, message: `${error.message} What came over so far is kept, so import again to go on.`,
    }));
    for (const [page, { note, latest }] of pending) {
      if (latest === undefined) continue;
      announce(note.page.title);
      yield* read(note, latest).pipe(
        Effect.map((content) => {
          current.set(page, content);
          if (content !== "redirect") findings.push(...content.findings.map((finding) => ({ note, finding })));
        }),
        Effect.catchAll((error) => {
          if (error instanceof WikiRequestFailed && !isRevisionFailure(error)) return kept(Effect.fail(error));
          // Without it the note would end on an older text and look finished, so the page waits for the next import.
          failed.push({ note, reason: error.message });
          pending.delete(page);
          return Effect.void;
        }),
      );
    }
    const tags = new Set([...imported.tags, ...[...current.values()].flatMap((content) => (content === "redirect" ? [] : content.tags))]);

    // ---- One commit for each edit

    const host = new URL(wiki.articleUrl).hostname;
    const heldNames = spellings([
      ...mapping.hold, ...mapping.heldFiles,
      ...contents.redirects.map(({ from }) => from).filter((title) => {
        const target = plan.find(title);
        return target.kind === "left-out" && target.held;
      }),
    ]);
    const namesHeld = (text: string) => heldNames !== undefined && text.search(heldNames) >= 0;

    /** What each article's note holds as the edits go by, except those that changed here. */
    const notes = new Map<number, NoteContent>();
    for (const [page, { file }] of imported.articles) if (isUntouched(file)) notes.set(page, readNote(vault.contents.get(file)!));
    /** The redirects there are by now, by title. Their names are aliases from the edit that made them on. */
    const waiting = new Set([...pending.values()].map(({ note }) => note.page.title));
    const redirects = new Set([
      ...contents.redirects.map(({ from }) => from).filter((title) => !waiting.has(title)),
      ...[...notes.values()].flatMap(({ aliases }) => aliases),
    ]);
    const aliasesNow = (note: Note) => note.aliases.filter((alias) => alias === note.page.title || redirects.has(alias));

    /** The change to the note a redirect leads to, which carries the redirect's name. */
    const renameTarget = (title: string): FileChange[] => {
      const target = plan.find(title);
      const content = target.kind === "note" ? notes.get(target.note.page.id) : undefined;
      if (target.kind !== "note" || !content) return [];
      const next = { ...content, aliases: aliasesNow(target.note) };
      notes.set(target.note.page.id, next);
      return writeNote(next) === writeNote(content) ? [] : [{ file: target.note.file, content: writeNote(next) }];
    };

    const order = [...pending].flatMap(([page, { note, revisions, created, latest }]) => {
      const newest = Math.max(...revisions.map(({ at }) => at.getTime()));
      return revisions.map((revision) => ({
        page, note, revision, isFirst: revision.id === created,
        // The text the page shows now has to come last, whatever its date.
        time: revision.id === latest && revision.at.getTime() < newest ? newest + 1 : revision.at.getTime(),
      }));
    }).sort((a, b) => a.time - b.time || a.revision.id - b.revision.id);

    const writer = new CommitWriter(repository, key, base);
    let unread = 0;
    const addAll = Effect.gen(function* () {
      for (const { page, note, revision, isFirst } of order) {
        const { title } = note.page;
        const from = revisionAddress(wiki, page, revision.id);
        const known = revision.id === note.page.revision ? current.get(page) : undefined;
        if (!known) announce(title);
        const content = known ?? (yield* read(note, revision.id).pipe(Effect.catchAll((error) =>
          (error instanceof WikiRequestFailed && !isRevisionFailure(error) ? kept(Effect.fail(error)) : Effect.succeed(undefined)))));

        const changes: FileChange[] = [];
        let verb = isFirst ? `Create ${title}` : `Edit ${title}`;
        if (content === undefined) {
          // The note stays as it was and still moves on to this revision, so its author is in the article's history.
          unread++;
          const last = notes.get(page);
          if (last) {
            notes.set(page, { ...last, from });
            changes.push({ file: note.file, content: writeNote({ ...last, from }) });
          }
        } else if (content === "redirect") {
          redirects.add(title);
          if (notes.delete(page)) changes.push({ file: note.file });
          changes.push(...renameTarget(title));
          const target = plan.find(title);
          verb = target.kind === "note" ? `Redirect ${title} to ${target.note.page.title}` : `Redirect ${title}`;
        } else {
          if (redirects.delete(title)) changes.push(...renameTarget(title));
          for (const finding of content.findings) {
            if (finding.kind === "held") findings.push({ note, finding });
          }
          const next: NoteContent = {
            title: noteTitle(note), aliases: aliasesNow(note), tags: content.tags, from,
            body: linkCategories(content.markdown, note, wiki, tags),
          };
          notes.set(page, next);
          changes.push({ file: note.file, content: writeNote(next) });
        }

        const summary = commitSummary(revision.summary, namesHeld) ?? commitSummary(verb, namesHeld) ?? "Edit an article";
        yield* writer.add({
          author: author(revision.user, host), committer: importer(host), at: revision.at, changes,
          message: `${summary}\n\n${REVISION_TRAILER}: ${from}\n`,
        });
        done.add(revision.id);
      }
      if (notes.size > 0 && !imported.own.has(LICENCE_NOTE)) {
        let file = `${LICENCE_NOTE}.md`;
        for (let copy = 2; isTaken(file); copy++) file = `${LICENCE_NOTE} (${copy}).md`;
        yield* writer.add({
          author: importer(host), committer: importer(host), at: new Date(), message: "Credit the source wiki\n",
          changes: [{ file, content: writeLicence(wiki, job.date, true) }],
        });
      }
    });
    // Whatever ends the import, git gets to finish what it was given: the next one goes on from there.
    yield* addAll.pipe(Effect.ensuring(Effect.ignore(writer.close())));
    yield* writer.close();
    yield* finish(repository, key);

    // ---- What came of it, counting what an interrupted import had brought over before

    const earlier = new Set((base === repository.head ? commits : yield* listImportCommits(repository, repository.head))
      .map(({ from }) => readRevisionAddress(wiki, from)?.revision));
    const came = history.revisions.filter(({ id }) => done.has(id) && !earlier.has(id));
    const touched = new Set(came.map(({ page }) => page));
    const arrived = plan.notes.filter((note) => touched.has(note.page.id) && notes.has(note.page.id));
    const result: HistoryResult = {
      plan, nameTaken, changedHere, heldHere, failed, findings,
      counts: {
        imported: came.length,
        authors: new Set(came.flatMap(({ user }) => (user.name === undefined ? [] : [user.name]))).size,
        anonymous: came.filter(({ user }) => user.name === undefined).length,
        hidden, unread,
      },
      written: arrived.filter((note) => !before.articles.has(note.page.id)),
      updated: arrived.filter((note) => before.articles.has(note.page.id)),
      existing: existing.filter((note) => !touched.has(note.page.id)),
    };
    return result;
  });
