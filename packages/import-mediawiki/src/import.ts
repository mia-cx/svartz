/** The import from start to finish: read the wiki's contents, plan the vault, ask, then convert and write. */
import { Effect, Option } from "effect";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { knownAddresses } from "./addresses";
import { isRevisionFailure, revisionReader } from "./articles";
import { openWiki, readContents, readHistory, revisionAddress, type Licence } from "./client";
import { linkCategories, type ConvertedArticle } from "./convert";
import { withoutAddresses } from "./credit";
import { writeFileCredits } from "./file-credits";
import { mediaName, planFiles, type FileJob, type FileMove, type FileOffer, type FileStorage } from "./file-moves";
import { FilePlaces } from "./file-places";
import { readHeldContent } from "./file-source";
import { VaultWriteFailed, WikiRequestFailed, type ImportError } from "./errors";
import { LastGate } from "./gate";
import { linkChecker, recogniseHeld } from "./held";
import { importHistory } from "./history";
import { EMPTY_MAPPING, readMapping, resolveMapping } from "./mapping";
import { findImported, isNoteFile, noteTitle, tagsOf, wordsOf, writeNote } from "./notes";
import { FILE_NOTE, LICENCE_NOTE, planVault, REPORT_NOTE, type Note, type Plan } from "./plan";
import { writeLicence, writeReport, type HistoryCounts, type ReportInput } from "./report";
import { findRepository, isTracked, overlook, requireClean } from "./repository";

/** What an import is about to bring over, for the person who decides whether it may. */
export interface ImportOffer {
  readonly wiki: string;
  /** The licence the wiki states for its text; empty fields when it states none. */
  readonly licence: Licence;
  readonly articles: number;
  readonly held: number;
  readonly skipped: number;
  /** How many edits come over with them, for an import with history. */
  readonly edits?: number;
  /** What happens to the articles' files, for an import that brings them. */
  readonly files?: FileOffer;
}

export interface ImportOptions {
  /** The wiki's address: its host, or any page on it. */
  readonly address: string;
  /** The folder to write notes to. */
  readonly vault: string;
  /** A YAML file with the articles to `skip` and to `hold`. */
  readonly mapping?: string;
  /** Import these articles alone. */
  readonly only?: readonly string[];
  /**
   * Bring every edit over as a commit by its author, into the git repository the vault is in, which has to be clean.
   * Without it only the current text comes over, as files.
   */
  readonly history?: boolean;
  /**
   * Where to upload the files that articles show or link to, in every edit that comes over. Notes then show the site's
   * own copies. Without it they keep showing the files from the wiki.
   */
  readonly files?: FileStorage;
  /** Shows the offer, licence included, and says whether to go ahead. Nothing is written or uploaded before it answers. */
  readonly accept: (offer: ImportOffer) => Promise<boolean>;
  /** Called before each article is read, or each edit of one. */
  readonly onArticle?: (title: string, index: number, total: number) => void;
  /** Called before each file is uploaded. */
  readonly onFile?: (name: string, index: number, total: number) => void;
}

export interface ImportResult {
  readonly written: number;
  /** Articles that were in the vault already and got newer edits. */
  readonly updated: number;
  /** Articles that were in the vault already, and stay as they were. */
  readonly existing: number;
  /** Articles whose notes changed or went here since the last import, and were left as they are. */
  readonly changedHere: number;
  /** Newer edits to those, which stayed on the wiki. */
  readonly withheld: number;
  /** Held articles whose edits an earlier import brought over, before they were held. */
  readonly heldHere: number;
  /** Articles that didn't come over because a note that isn't from this wiki has their name. */
  readonly nameTaken: number;
  readonly held: number;
  readonly skipped: number;
  /** Articles the wiki didn't deliver, or that couldn't be converted. */
  readonly failed: number;
  /** The edits that came over, for an import with history. */
  readonly edits?: HistoryCounts;
  /** The files uploaded, how large they are together, how many stayed on the wiki, and how many are nowhere, for an import that brings files. */
  readonly files?: { readonly brought: number; readonly bytes: number; readonly staying: number; readonly missing: number };
  /** The report's file. */
  readonly report: string;
}

const failedWrite = (file: string) => (cause: unknown) =>
  new VaultWriteFailed({
    path: file, code: (cause as NodeJS.ErrnoException).code,
    message: `Couldn't write ${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

/** A note's content, or undefined when there's no such file. */
const readNote = (file: string) => Effect.promise(() => readFile(file, "utf8").catch(() => undefined));

/** Problems with one note's path, such as a file standing where it needs a folder. Other notes can still be written. */
const PATH_PROBLEMS = new Set(["EEXIST", "EISDIR", "ENAMETOOLONG", "ENOTDIR"]);

/** Writes a new file, or fails when something is there already. */
const writeNew = (file: string, content: string) =>
  Effect.tryPromise({
    try: async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content, { flag: "wx" });
    },
    catch: failedWrite(file),
  });

/** Every note in a folder with its content, by path. */
const readNotes = (vault: string) =>
  Effect.gen(function* () {
    const files = yield* Effect.promise(() => readdir(vault, { recursive: true }).catch(() => []));
    const notes: [file: string, content: string][] = [];
    for (const file of files.map((name) => name.replaceAll(path.sep, "/")).filter(isNoteFile)) {
      const content = yield* readNote(path.join(vault, file));
      if (content !== undefined) notes.push([file, content]);
    }
    return notes;
  });

/** Writes one of the importer's own notes over the last one, or else under the first free name. Returns its path. */
const writeOwnNote = (vault: string, name: string, last: string | undefined, content: string) =>
  Effect.gen(function* () {
    let file = last ?? `${name}.md`;
    if (last === undefined) {
      for (let copy = 2; (yield* readNote(path.join(vault, file))) !== undefined; copy++) file = `${name} (${copy}).md`;
    }
    const target = path.join(vault, file);
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content);
      },
      catch: failedWrite(target),
    });
    return file;
  });

/** Imports a wiki's current articles, with their history or without; undefined when the offer was turned down. */
export const importWikiEffect = (options: ImportOptions): Effect.Effect<ImportResult | undefined, ImportError> =>
  Effect.gen(function* () {
    // A repository that isn't ready shouldn't cost the wiki a request.
    const repository = yield* findRepository(options.vault);
    const target = options.history ? yield* requireClean(repository, options.vault) : undefined;
    const only = options.only ?? [];
    const written = options.mapping === undefined ? EMPTY_MAPPING : yield* readMapping(options.mapping);
    const wiki = yield* openWiki(options.address);
    const mapping = yield* resolveMapping(wiki, written);
    const contents = yield* readContents(wiki, only);
    const date = new Date().toISOString().slice(0, 10);
    const history = yield* readHistory(wiki, contents, only.length > 0);
    const heldContent = options.files && mapping.heldFiles.length > 0 ? yield* readHeldContent(wiki, mapping.heldFiles) : { sha1: new Set<string>(), names: [] };
    const held = recogniseHeld([...mapping.heldNames, ...heldContent.names]);
    const withoutEditors = knownAddresses(history.addresses);
    let withoutUploaders = (text: string) => text;
    const withoutKnown = (text: string) => withoutUploaders(withoutEditors(text));
    const clean = (text: string) => withoutAddresses(withoutKnown(text));
    const files: FileJob | undefined = options.files && {
      wiki, storage: options.files, places: new FilePlaces(), held, heldContent, onFile: options.onFile,
      clean: (text) => clean(held.withoutFiles(text)),
      withoutKnown,
      learnAddresses: (addresses) => { withoutUploaders = knownAddresses(addresses); },
    };
    const accept = (plan: Plan, edits?: number, offered?: FileOffer) => Effect.promise(() => options.accept({
      wiki: wiki.name, licence: wiki.licence, articles: plan.notes.length, held: plan.held.length, skipped: plan.skipped.length, edits, files: offered,
    }));

    const finish = (outcome: Omit<ReportInput, "wiki" | "date"> & { readonly updated?: readonly Note[] }) =>
      Effect.gen(function* () {
        const own = findImported(wiki, yield* readNotes(options.vault)).own.get(REPORT_NOTE) ?? [];
        // It names what's held, so it goes where git doesn't have a file yet, and stays out of git from there on.
        const last = repository ? yield* Effect.findFirst(own, (file) => isTracked(repository, file).pipe(Effect.map((tracked) => !tracked)))
          .pipe(Effect.map(Option.getOrUndefined)) : own[0];
        const report = yield* writeOwnNote(options.vault, REPORT_NOTE, last, clean(writeReport({ wiki, date, ...outcome })));
        if (repository) yield* overlook(repository, report);
        const result: ImportResult = {
          written: outcome.written.length, updated: outcome.updated?.length ?? 0, existing: outcome.existing.length,
          changedHere: outcome.changedHere?.length ?? 0, withheld: (outcome.changedHere ?? []).reduce((sum, { withheld }) => sum + withheld, 0), heldHere: outcome.heldHere?.length ?? 0, nameTaken: outcome.nameTaken.length, held: outcome.plan.held.length,
          skipped: outcome.plan.skipped.length, failed: outcome.failed.length, edits: outcome.history,
          files: outcome.files && { brought: outcome.files.brought, bytes: outcome.files.bytes, staying: outcome.files.staying.length, missing: outcome.files.missing.length }, report: path.join(options.vault, report),
        };
        return result;
      });

    if (target) {
      const outcome = yield* importHistory({
        wiki, contents, mapping, history, held, clean, withoutKnown, repository: target, only, date, accept, files, onEdit: options.onArticle,
      });
      return outcome && (yield* finish({ ...outcome, history: outcome.counts }));
    }

    const present = yield* readNotes(options.vault);
    const imported = findImported(wiki, present);
    const plan = planVault({ wiki, contents, mapping, imported, held, isPartial: only.length > 0, clean });
    // Which files come over is only known once every article was read, so an import with files asks then.
    if (!files && !(yield* accept(plan))) return undefined;

    const read = revisionReader({ wiki, plan, mapping, held, clean, files: files?.places, hiddenCategories: new Set(contents.hiddenCategories) });
    const checkLink = linkChecker({ wiki, held, find: plan.find });
    const gate = new LastGate({ withoutKnown, refuses: (url) => checkLink(url) !== undefined, files: present.map(([file]) => file) });
    const converted: { readonly note: Note; article: ConvertedArticle }[] = [];
    const existing: Note[] = [];
    const nameTaken: Note[] = [];
    const failed: { note: Note; reason: string }[] = [];
    for (const [index, note] of plan.notes.entries()) {
      if (imported.fileOf({ id: note.page.id, title: note.wikiTitle }) !== undefined) {
        existing.push(note);
        continue;
      }
      if ((yield* readNote(path.join(options.vault, note.file))) !== undefined) {
        nameTaken.push(note);
        continue;
      }
      options.onArticle?.(note.title, index, plan.notes.length);
      if (note.page.contentModel !== "wikitext") {
        failed.push({ note, reason: `it holds ${note.page.contentModel}, not an article` });
        continue;
      }
      const article = yield* read(note, note.page.revision).pipe(Effect.catchAll((error) => {
        if (error instanceof WikiRequestFailed && !isRevisionFailure(error)) return Effect.fail(error);
        failed.push({ note, reason: error.message });
        return Effect.succeed(undefined);
      }));
      if (article && "redirectTo" in article) failed.push({ note, reason: "it became a redirect just now" });
      else if (article) converted.push({ note, article });
    }

    let move: FileMove | undefined;
    if (files) {
      move = yield* planFiles(files, {
        texts: converted.map(({ note, article }) => ({ page: note.page.id, time: Infinity, text: wordsOf({ fields: article.fields, body: article.markdown }) })), recorded: [],
        // Files don't say which of the wiki's they are here, so the most this can do is notice that some are gone.
        notes: existing.map((note) => ({ page: note.page.id, text: new Map(present).get(imported.fileOf({ id: note.page.id, title: note.wikiTitle })!)! })),
      });
      if (!(yield* accept(plan, undefined, move.offer))) return undefined;
      for (const each of converted) {
        const { fields, body: markdown } = yield* move.fill({ fields: each.article.fields, body: each.article.markdown }, each.note.page.id, Infinity);
        each.article = { ...each.article, fields, markdown };
      }
    }

    /** A note's text, given the tags that have a page. */
    const textOf = ({ note, article }: (typeof converted)[number], tags: ReadonlySet<string>) => gate.content(writeNote({
      title: noteTitle(note), fields: article.fields, aliases: note.aliases, tags: article.tags, from: revisionAddress(wiki, note.page.id, note.page.revision),
      body: linkCategories(article.markdown, note, wiki, tags),
    }), note.file);
    const tagsWith = (articles: typeof converted) => new Set([...tagsOf(wiki, present), ...articles.flatMap(({ article }) => article.tags)]);
    const arrived: typeof converted = [];
    for (const each of converted) {
      yield* writeNew(path.join(options.vault, gate.file(each.note.file)), textOf(each, tagsWith(converted))).pipe(
        Effect.map(() => arrived.push(each)),
        Effect.catchAll((error) => {
          if (!PATH_PROBLEMS.has(error.code ?? "")) return Effect.fail(error);
          return Effect.succeed(failed.push({ note: each.note, reason: error.message }));
        }),
      );
    }
    // A note that couldn't be written may have been the only one with its tag, whose page a static build then misses.
    for (const each of arrived.length < converted.length ? arrived : []) {
      const file = path.join(options.vault, gate.file(each.note.file));
      yield* Effect.tryPromise({ try: () => writeFile(file, textOf(each, tagsWith(arrived))), catch: failedWrite(file) });
    }

    if (!imported.own.has(LICENCE_NOTE)) yield* writeOwnNote(options.vault, LICENCE_NOTE, undefined, gate.content(writeLicence(wiki, date, false), `${LICENCE_NOTE}.md`));
    const placed = move?.allPlaced() ?? [];
    if (placed.length > 0) {
      const own = imported.own.get(FILE_NOTE)?.[0];
      const shownIn = (file: (typeof placed)[number]) => arrived.filter(({ note, article }) => move!.mayShow(file, note.page.id) && wordsOf({ fields: article.fields, body: article.markdown }).includes(mediaName(file.reference))).map(({ note }) => ({ path: note.path, title: noteTitle(note) }));
      const credits = writeFileCredits(wiki, placed, shownIn, new Map(present).get(own ?? ""));
      yield* writeOwnNote(options.vault, FILE_NOTE, own, gate.content(credits, own ?? `${FILE_NOTE}.md`));
    }
    const noteOf = (page: number) => [...arrived.map(({ note }) => note), ...existing].find((note) => note.page.id === page);
    return yield* finish({
      plan, existing, nameTaken, failed,
      files: move && {
        brought: move.brought.count, bytes: move.brought.bytes,
        staying: move.problems(move.staying, noteOf), missing: move.problems(move.missing, noteOf), unclear: move.problems(move.unclear, noteOf),
      },
      written: arrived.map(({ note }) => note), caught: gate.caught,
      findings: converted.flatMap(({ note, article }) => article.findings.map((finding) => ({ note, finding }))),
    });
  });
