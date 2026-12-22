/**
 * Brings a wiki's articles over edit by edit: one commit for each, by its author, on its date, in the order they were
 * made. What came over is read back from those commits, so an import can stop anywhere and go on.
 */
import { parseMediaReference } from "@svartz/plugins/media";
import { Effect } from "effect";
import { createHash } from "node:crypto";
import { isRevisionFailure, revisionReader, type PageContent } from "./articles";
import { readRevisionAddress, revisionAddress, type History, type Revision, type Wiki, type WikiContents } from "./client";
import { categoryTag, linkCategories, unlinkTags, type Finding, type FindingKind } from "./convert";
import { ANONYMOUS, author, commitSummary, importer, mayHoldAddress, quiet } from "./credit";
import { RepositoryUnfit, WikiRequestFailed } from "./errors";
import { LastGate, type Caught } from "./gate";
import { linkChecker, type Held } from "./held";
import { writeFileCredits, type ShowingNote } from "./file-credits";
import { mediaName, planFiles, type FileJob, type FileMove, type FileOffer, type FileUpdate, type PlacedFile } from "./file-moves";
import { commitMessage } from "./ledger";
import type { ResolvedMapping } from "./mapping";
import { asFiles, merged, NoteBook, type NoteChange } from "./notebook";
import { changeWords, noteTitle, readNote, tagsOf, wordsOf, writeNote, type ImportedNotes, type NoteWords } from "./notes";
import { FILE_NOTE, LICENCE_NOTE, planVault, type Note, type Plan } from "./plan";
import { wikiOrigin, writeLicence, type FileOutcome, type HistoryCounts, type LocalChange } from "./report";
import { CommitWriter, dropProgress, findProgress, finish, readBlobs, type FileChange, type JobName, type Repository } from "./repository";
import { comparePages, readVault, type Vault } from "./vault";

/** What the report says about every edit, not only about the text an article ends on. */
const IN_EVERY_EDIT = new Set<FindingKind>(["held", "wiki-address", "unmapped-parameter"]);

/** Part of what names an import's progress, with the mapping, what the wiki hides and who edited it without an account: when any changes, it starts over. A new number keeps commits of another format from being gone on from. */
const FORMAT = 6;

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
  /** Set to bring the articles' files as well. */
  readonly files?: FileJob;
  /** Whether to go ahead with this many edits, and with these files. */
  readonly accept: (plan: Plan, edits: number, files?: FileOffer) => Effect.Effect<boolean>;
  readonly onEdit?: (title: string, index: number, total: number) => void;
}

/** What an import with history did, for the report. */
export interface HistoryResult {
  readonly plan: Plan;
  readonly counts: HistoryCounts;
  readonly files?: FileOutcome;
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
 * Stops when a commit would have to name an editor's address: in the vault's own path, or in that of a note that got
 * its name before the address was known. Any other name would hide from the next import what this one did.
 */
const requireNames = ({ wiki, repository, withoutKnown }: HistoryJob, imported: ImportedNotes) => {
  const stop = (what: string, name: string, rest: string) => new RepositoryUnfit({
    message: `${what} has the address of somebody who edited the wiki without an account in its name. Rename ${withoutKnown(name)}, where ${ANONYMOUS} stands for the address${rest}`,
  });
  if (withoutKnown(repository.prefix) !== repository.prefix) return stop("The vault's folder, or one around it,", repository.prefix.replace(/\/$/, ""), ", and import again.");
  const [page, file] = [...imported.articles].find(([, name]) => withoutKnown(name) !== name) ?? [];
  if (file === undefined) return Effect.void;
  return stop("An imported note", repository.prefix + file,
    ` (it's ${wiki.indexUrl}?curid=${page}), commit that, and import again. The commits you have already keep the old name.`);
};

/**
 * Imports the edits; undefined when `accept` turned them down. An interrupted import goes on from its progress, unless
 * a page in it can't be brought up to date: then it starts over without that page, so no old text reaches the branch.
 */
export const importHistory = (job: HistoryJob) =>
  Effect.gen(function* () {
    const { wiki, contents, mapping, repository, history } = job;
    const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
    // The ids of these edits change with the people who made them, and say nothing about who they are.
    const anonymous = history.revisions.filter(({ user }) => user.name === undefined).map(({ id }) => id).sort((a, b) => a - b);
    const name: JobName = { vault: digest(repository.prefix), job: digest(FORMAT, wiki.indexUrl, mapping, job.only, history.hidden, anonymous, ...(job.files ? ["files"] : [])) };
    const before = yield* readVault(repository, wiki, repository.head);
    yield* requireNames(job, before.imported);
    const progress = yield* findProgress(repository, name);

    const plan = (vault: Vault) => planVault({ ...job, imported: vault.imported, isPartial: job.only.length > 0 });
    const start = (vault: Vault) => {
      const planned = plan(vault);
      return { vault, plan: planned, ...comparePages(job, planned, vault) };
    };
    let from = progress === undefined || progress === repository.head ? undefined : progress;
    let now = start(from === undefined ? before : yield* readVault(repository, wiki, from));
    let total = [...now.pending.values()].reduce((sum, { revisions }) => sum + revisions.length, 0);
    // Which files come over is only known once every edit was read, so an import with files asks then.
    if (!job.files) {
      if (!(yield* job.accept(now.plan, total))) return undefined;
      yield* dropProgress(repository, name, from);
    }

    let step = 0;
    const announce = (title: string) => job.onEdit?.(title, step++, total);
    const orStop = (error: WikiRequestFailed) => Effect.fail(new WikiRequestFailed({
      url: error.url, status: error.status, message: `${error.message} What came over so far is kept, so import again to go on.`,
    }));

    /** Reads what each page shows now. A page that can't be read waits for the next import. */
    const readCurrent = (current: typeof now) =>
      Effect.gen(function* () {
        const read = revisionReader({ ...job, files: job.files?.places, plan: current.plan, hiddenCategories: new Set(contents.hiddenCategories) });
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
        if (!job.files) yield* dropProgress(repository, name, undefined);
        from = undefined;
        now = start(before);
        step = 0;
        total = [...now.pending.values()].reduce((sum, { revisions }) => sum + revisions.length, 0);
        text = yield* readCurrent(now);
      }
    }
    const { vault, pending, isTaken } = now;
    const { read, shown } = text;

    const untouched = [...vault.imported.articles].filter(([page, file]) => vault.files.get(file) === vault.ledger.notes.get(page));
    const order = [...pending].flatMap(([page, { note, revisions, created }]) => {
      const last = revisions.at(-1)!;
      const newest = Math.max(...revisions.map(({ at }) => at.getTime()));
      return revisions.map((revision) => ({
        page, note, revision, isFirst: revision.id === created, isLast: revision === last,
        // The text the page shows now has to come last, whatever its date.
        time: revision === last && revision.at.getTime() < newest ? newest + 1 : revision.at.getTime(),
      }));
    }).sort((a, b) => a.time - b.time || a.revision.id - b.revision.id);

    /** What an edit left on its page; undefined when the wiki can't show it any more. */
    const contentOf = ({ page, note, revision, isLast }: (typeof order)[number]): Effect.Effect<PageContent | undefined, WikiRequestFailed> => {
      if (isLast) return Effect.succeed(shown.get(page));
      announce(note.title);
      return read(note, revision.id).pipe(Effect.catchAll((error) =>
        (error instanceof WikiRequestFailed && !isRevisionFailure(error) ? orStop(error) : Effect.succeed(undefined))));
    };
    const earlier = new Map<number, PageContent | undefined>();
    let move: FileMove | undefined;
    if (job.files) {
      const asked = new Set(now.plan.notes.map((note) => note.page.id));
      for (const each of order) earlier.set(each.revision.id, yield* contentOf(each));
      move = yield* planFiles(job.files, {
        texts: order.flatMap(({ page, time, revision }) => {
          const content = earlier.get(revision.id);
          return content ? [{ page, time, text: "redirectTo" in content ? "" : wordsOf({ fields: content.fields, body: content.markdown }) }] : [];
        }),
        notes: untouched.filter(([page]) => job.only.length === 0 || asked.has(page)).map(([page, file]) => ({ page, text: vault.texts.get(file)! })),
        recorded: vault.ledger.files,
        within: job.only.length === 0 ? undefined : yield* readBlobs(repository, [...asked].flatMap((page) => vault.ledger.texts.get(page) ?? [])),
      });
      if (!(yield* job.accept(now.plan, total, move.offer))) return undefined;
      yield* dropProgress(repository, name, from);
    }

    /** Tags with a page once the site builds: of the notes this import leaves as they are, and of the texts it ends on. */
    const replaced = new Set([...pending.values()].map(({ note }) => note.file));
    const tags = new Set([
      ...tagsOf(wiki, [...vault.texts].filter(([file]) => !replaced.has(file))),
      ...[...shown.values()].flatMap((content) => ("redirectTo" in content ? [] : content.tags)),
    ]);

    const known = new Map([...now.plan.notes, ...[...pending.values()].map(({ note }) => note)].map((note) => [note.page.id, note]));
    const notes = new Map(untouched.map(([page, file]) => [page, { file, content: readNote(vault.texts.get(file)!), note: known.get(page) }]));
    const waiting = new Set([...pending.values()].map(({ note }) => note.wikiTitle));
    const redirects = new Map(contents.redirects.map((redirect) => [redirect.from, redirect]));
    const book = new NoteBook(now.plan, notes, [
      // One with new edits led to the note that has its name by now. The others lead where the wiki says.
      ...[...notes.values()].flatMap(({ content, note }) => (note ? content.aliases.map((from) => ({ from, to: note.wikiTitle })) : []))
        .filter(({ from, to }) => from !== to),
      ...[...redirects.values()].filter(({ from }) => !waiting.has(from)),
    ], job.clean);

    // ---- One commit for each edit

    const host = new URL(wiki.articleUrl).hostname;
    const findings: { note: Note; finding: Finding }[] = [];
    const checkLink = linkChecker({ wiki, held: job.held, find: now.plan.find });
    const gate = new LastGate({ withoutKnown: job.withoutKnown, refuses: (url) => checkLink(url) !== undefined, files: vault.files.keys() });
    const writer = new CommitWriter(repository, name, from ?? repository.head, gate);
    /** Commits as whoever made an edit or uploaded a file, or as the importer. */
    const commit = (summary: string, by: Revision | FileUpdate | undefined, changes: readonly NoteChange[], others: readonly FileChange[] = []) => {
      const [user, at] = by === undefined ? [undefined, new Date()] : "version" in by ? [by.version.uploader, by.version.at] : [by.user, by.at];
      return writer.add({
        author: user ? author(user, host) : importer(host), committer: importer(host), at,
        message: commitMessage(repository, summary, by && "page" in by ? revisionAddress(wiki, by.page, by.id) : wikiOrigin(wiki), changes, move?.takeUnrecorded()),
        changes: [...asFiles(changes), ...others],
      });
    };
    const mayNotShow = (summary: string) => job.clean(summary) !== summary || mayHoldAddress(summary) || job.held.isNamedIn(summary);
    let unread = 0, withheldSummaries = 0;

    /** The commit's first line: what its author wrote, or else `verb`. */
    const subject = (summary: string, verb: string) => {
      if (mayNotShow(summary)) withheldSummaries++;
      return (mayNotShow(summary) ? undefined : commitSummary(summary)) ?? (job.held.isNamedIn(verb) ? "Edit an article" : quiet(verb));
    };
    /** The text each article has by now, with places for its files. */
    const texts = new Map<number, NoteWords>();
    const fill = (words: NoteWords, page: number, time: number) => (move ? move.fill(words, page, time) : Effect.succeed(words));

    /** Whether the mapping gives a field pictures. Any other may hold a reference from before, or else words or a web address, which stay. */
    const holdsPicture = ({ fields }: NoteWords, field: string) => mapping.infoboxes.some((rule) =>
      rule.type === fields["type"] && Object.values(rule.fields).flat().some((own) => own.field === field && own.kind === "media"));

    /** Shows a file's new version in the notes that show the file. */
    const updateFile = (update: FileUpdate) =>
      Effect.gen(function* () {
        const changes: NoteChange[] = [];
        for (const page of update.pages) {
          const last = book.notes.get(page), words = texts.get(page);
          if (!last) continue;
          const now = words === undefined ? yield* changeWords(last.content, (text, field) => (field === undefined || parseMediaReference(text) || holdsPicture(last.content, field) ? move!.replace(text, page, update) : Effect.succeed(text))) : yield* fill(words, page, update.version.at.getTime());
          if (wordsOf(now) !== wordsOf(last.content)) changes.push(...book.update(page, { ...last.content, ...now }));
        }
        // It may be the same picture again, or one that can't come over either.
        if (changes.length > 0) yield* commit(subject(update.version.summary, `Upload a new version of ${job.clean(update.file.name)}`), update, changes);
      });

    const addAll = Effect.gen(function* () {
      const updates = [...move?.updates ?? []];
      for (const each of order) {
        const { page, note, revision, isFirst, isLast, time } = each;
        while (updates[0] && updates[0].version.at.getTime() < time) yield* updateFile(updates.shift()!);
        const address = revisionAddress(wiki, page, revision.id);
        const content = move ? earlier.get(revision.id) : yield* contentOf(each);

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
          texts.delete(page);
          changes.push(...book.remove(page), ...book.setRedirect(note.wikiTitle, to));
          const target = book.find(note.wikiTitle);
          verb = target ? `Redirect ${note.title} to ${target.title}` : `Redirect ${note.title}`;
        } else {
          findings.push(...content.findings.filter(({ kind }) => isLast || IN_EVERY_EDIT.has(kind)).map((finding) => ({ note, finding })));
          const words = { fields: content.fields, body: linkCategories(content.markdown, note, wiki, tags) };
          texts.set(page, words);
          changes.push(...book.writeArticle(note, {
            title: noteTitle(note), tags: content.tags, from: address, ...yield* fill(words, page, time),
          }));
        }

        yield* commit(subject(revision.summary, verb), revision, merged(changes));
      }
      for (const update of updates) yield* updateFile(update);
      yield* move?.restore() ?? Effect.void;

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
      const placed = move?.allPlaced(before.ledger.files) ?? [];
      if (placed.length > 0) {
        const file = vault.imported.own.get(FILE_NOTE)?.[0] ?? now.plan.freeFile(FILE_NOTE, isTaken);
        const last = vault.texts.get(file);
        /** Whether an article showed a file before this import, by the revision its note held; undefined when the wiki can't say. */
        const showedBefore = (page: number, text: string, file: string) =>
          Effect.gen(function* () {
            const revision = readRevisionAddress(wiki, readNote(text).from)?.revision, note = known.get(page);
            if (revision === undefined || !note) return undefined;
            const old = yield* read(note, revision).pipe(Effect.catchAll((error) =>
              (error instanceof WikiRequestFailed && !isRevisionFailure(error) ? orStop(error) : Effect.succeed(undefined))));
            return old && !("redirectTo" in old) ? move!.namesIn(wordsOf({ fields: old.fields, body: old.markdown })).includes(file) : undefined;
          });
        /** Whether an article's credit is still to be given in a version's line. `twins` are those of other files with its content. */
        const isToCredit = (one: (typeof placed)[number], twins: readonly PlacedFile[], page: number, { file, content }: { readonly file: string; readonly content: NoteWords }) =>
          Effect.gen(function* () {
            const name = mediaName(one.reference), shows = move!.shows(one, page);
            // Only an interrupted import leaves a note without its credit. It doesn't say which of two twins the note shows.
            if (shows === undefined) return !one.isCredited && twins.length === 0 && wordsOf(content).includes(name);
            if (!shows) return false;
            // The branch as it was says which notes a finished import has credited. After that, a credit is whoever's who edits it.
            const text = before.texts.get(file);
            if (!one.isCredited || !text?.includes(name)) return true;
            // It may have shown a twin that's gone now. Only the wiki knows.
            return !twins.every((other) => move!.showsFile(other.file, page)) && (yield* showedBefore(page, text, one.file.name)) === false;
          });
        const credits: { file: (typeof placed)[number]; notes: ShowingNote[] }[] = [];
        for (const one of placed) {
          const notes: ShowingNote[] = [], twins = move!.twinsOf(one);
          for (const [page, note] of book.notes) {
            if (yield* isToCredit(one, twins, page, note)) notes.push({ path: note.file.replace(/\.[^./]+$/, ""), title: note.content.title });
          }
          credits.push({ file: one, notes });
        }
        const content = writeFileCredits(wiki, credits, last);
        if (content !== last) yield* commit("Credit the files' uploaders", undefined, [], [{ file, content }]);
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
      files: move && {
        brought: move.brought.count, bytes: move.brought.bytes,
        staying: move.problems(move.staying, (page) => known.get(page)), missing: move.problems(move.missing, (page) => known.get(page)), unclear: move.problems(move.unclear, (page) => known.get(page)),
      },
      written: arrived.filter(isNew),
      updated: arrived.filter((note) => !isNew(note)),
      existing: now.existing.filter((note) => !touched.has(note.page.id)),
    };
    return result;
  });
