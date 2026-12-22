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
import { LastGate, type Caught } from "./gate";
import { linkChecker, type Held } from "./held";
import { commitMessage } from "./ledger";
import type { ResolvedMapping } from "./mapping";
import { asFiles, merged, NoteBook, type NoteChange } from "./notebook";
import { noteTitle, readNote, tagsOf, writeNote } from "./notes";
import { LICENCE_NOTE, planVault, type Note, type Plan } from "./plan";
import { wikiOrigin, writeLicence, type HistoryCounts, type LocalChange } from "./report";
import { CommitWriter, dropProgress, findProgress, finish, type FileChange, type JobName, type Repository } from "./repository";
import { comparePages, readVault, type Vault } from "./vault";

/** Part of what names an import's progress, with the mapping and what the wiki hides: under more of either, it starts over. A new number keeps commits of another format from being gone on from. */
const FORMAT = 4;

export interface HistoryJob {
  readonly wiki: Wiki;
  readonly contents: WikiContents;
  readonly mapping: ResolvedMapping;
  readonly history: History;
  readonly held: Held;
  /** Takes out of a title or text whatever may be an address of someone without an account. */
  readonly clean: (text: string) => string;
  /** Takes out only the addresses such people did edit the wiki from, however they're written. */
  readonly withoutKnown: (text: string) => string;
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
  readonly caught: readonly Caught[];
}

/**
 * Imports the edits; undefined when `accept` turned them down. An interrupted import goes on from its progress, unless
 * a page in it can't be brought up to date: then it starts over without that page, so no old text reaches the branch.
 */
export const importHistory = (job: HistoryJob) =>
  Effect.gen(function* () {
    const { wiki, contents, mapping, repository, history } = job;
    const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
    const name: JobName = { vault: digest(repository.prefix), job: digest(FORMAT, wiki.indexUrl, mapping, job.only, history.hidden) };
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
      ...tagsOf(wiki, [...vault.texts].filter(([file]) => !replaced.has(file))),
      ...[...shown.values()].flatMap((content) => ("redirectTo" in content ? [] : content.tags)),
    ]);

    const untouched = [...vault.imported.articles].filter(([page, file]) => vault.files.get(file) === vault.ledger.notes.get(page));
    const notes = new Map(untouched.map(([page, file]) => [page, { file, content: readNote(vault.texts.get(file)!) }]));
    const waiting = new Set([...pending.values()].map(({ note }) => note.wikiTitle));
    const titles = new Map(now.plan.notes.map((note) => [note.page.id, note.wikiTitle]));
    const redirects = new Map(contents.redirects.map((redirect) => [redirect.from, redirect]));
    const book = new NoteBook(now.plan, notes, [
      // One with new edits led to the note that has its name by now. The others lead where the wiki says.
      ...[...notes].flatMap(([page, { content }]) => content.aliases.map((from) => ({ from, to: titles.get(page) ?? from })).filter(({ from, to }) => from !== to)),
      ...[...redirects.values()].filter(({ from }) => !waiting.has(from)),
    ], job.clean);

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
    const checkLink = linkChecker({ wiki, held: job.held, find: now.plan.find });
    const gate = new LastGate({ withoutKnown: job.withoutKnown, refuses: (url) => checkLink(url) !== undefined, files: vault.files.keys() });
    const writer = new CommitWriter(repository, name, from ?? repository.head, gate);
    const commit = (summary: string, revision: Revision | undefined, changes: readonly NoteChange[], others: readonly FileChange[] = []) =>
      writer.add({
        author: revision ? author(revision.user, host) : importer(host), committer: importer(host), at: revision?.at ?? new Date(),
        message: commitMessage(repository, summary, revision ? revisionAddress(wiki, revision.page, revision.id) : wikiOrigin(wiki), changes),
        changes: [...asFiles(changes), ...others],
      });
    const mayNotShow = (summary: string) => job.clean(summary) !== summary || mayHoldAddress(summary) || job.held.isNamedIn(summary);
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
        } else if ("redirectTo" in content) {
          // The wiki resolved where it leads now. Where it led before is only in the edit.
          const to = (isLast ? redirects.get(note.wikiTitle)?.to : undefined) ?? content.redirectTo;
          changes.push(...book.remove(page), ...book.setRedirect(note.wikiTitle, to));
          const target = now.plan.find(to);
          verb = target.kind === "note" ? `Redirect ${note.title} to ${target.note.title}` : `Redirect ${note.title}`;
        } else {
          findings.push(...content.findings.filter(({ kind }) => isLast || kind === "held" || kind === "wiki-address").map((finding) => ({ note, finding })));
          changes.push(...book.setRedirect(note.wikiTitle, undefined), ...book.write(note, {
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
      plan: now.plan, nameTaken: now.nameTaken, changedHere: now.changedHere, heldHere: now.heldHere, failed: now.failed, findings, caught: gate.caught,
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
