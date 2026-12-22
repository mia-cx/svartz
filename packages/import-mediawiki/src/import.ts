/** The import from start to finish: read the wiki's contents, plan the vault, ask, then convert and write. */
import { Effect } from "effect";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { articleAddress, isPageFailure, openWiki, readContents, readRevision, type Licence, type Wiki } from "./client";
import { convertArticle, linkCategories, type ConvertedArticle } from "./convert";
import { ConversionFailed, VaultWriteFailed, WikiRequestFailed, type ImportError } from "./errors";
import { frontmatter, ORIGIN_FIELD, readFrontmatter } from "./frontmatter";
import { parseBody, plainText } from "./html";
import { infoboxFiller } from "./infobox";
import { EMPTY_MAPPING, readMapping, resolveMapping } from "./mapping";
import { LICENCE_NOTE, planVault, REPORT_NOTE, type Note } from "./plan";
import { wikiOrigin, writeLicence, writeReport } from "./report";

/** What an import is about to bring over, for the person who decides whether it may. */
export interface ImportOffer {
  readonly wiki: string;
  /** The licence the wiki states for its text; empty fields when it states none. */
  readonly licence: Licence;
  readonly articles: number;
  readonly held: number;
  readonly skipped: number;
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
  /** Shows the offer, licence included, and says whether to go ahead. Nothing is written before it answers. */
  readonly accept: (offer: ImportOffer) => Promise<boolean>;
  /** Called before each article is read. */
  readonly onArticle?: (title: string, index: number, total: number) => void;
}

export interface ImportResult {
  readonly written: number;
  /** Articles that were in the vault already, and stay as they were. */
  readonly existing: number;
  /** Articles that didn't come over because a note that isn't from this wiki has their name. */
  readonly nameTaken: number;
  readonly held: number;
  readonly skipped: number;
  /** Articles the wiki didn't deliver, or that couldn't be converted. */
  readonly failed: number;
  /** The report's file. */
  readonly report: string;
}

const fileOf = (vault: string, note: string) => path.join(vault, `${note}.md`);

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

/**
 * Writes a note about the import itself, and returns its file. Its frontmatter says which wiki it's about, which tells
 * it from a note somebody else gave the same name: that one stays, and this one takes the next free name.
 */
const writeOwnNote = (vault: string, name: string, wiki: Wiki, content: string, { replace }: { replace: boolean }) =>
  Effect.gen(function* () {
    for (let copy = 1; ; copy++) {
      const file = fileOf(vault, copy === 1 ? name : `${name} (${copy})`);
      const current = yield* readNote(file);
      if (current === undefined) {
        yield* writeNew(file, content);
        return file;
      }
      if (readFrontmatter(current)[ORIGIN_FIELD] !== wikiOrigin(wiki)) continue;
      if (replace) yield* Effect.tryPromise({ try: () => writeFile(file, content), catch: failedWrite(file) });
      return file;
    }
  });

/** A note's title when its file name doesn't already give it. */
function noteTitle({ page, path: notePath }: Note): string | undefined {
  const shown = (page.displayTitle && plainText(parseBody(page.displayTitle))) || page.title;
  return shown === notePath.split("/").at(-1) ? undefined : shown;
}

/** The path of every note an earlier import wrote, without `.md`, by the address of the page it came from. */
const readImported = (vault: string) =>
  Effect.gen(function* () {
    const files = yield* Effect.promise(() => readdir(vault, { recursive: true }).catch(() => []));
    const imported = new Map<string, string>();
    for (const file of files.map((name) => name.replaceAll(path.sep, "/")).sort()) {
      if (!file.endsWith(".md") || file.split("/").some((segment) => segment.startsWith(".") || segment === "node_modules")) continue;
      const from = readFrontmatter((yield* readNote(path.join(vault, file))) ?? "")[ORIGIN_FIELD];
      if (typeof from === "string" && !imported.has(from)) imported.set(from, file.slice(0, -".md".length));
    }
    return imported;
  });

/** Imports a wiki's current articles; undefined when the offer was turned down. */
export const importWikiEffect = (options: ImportOptions): Effect.Effect<ImportResult | undefined, ImportError> =>
  Effect.gen(function* () {
    const mapping = options.mapping === undefined ? EMPTY_MAPPING : yield* readMapping(options.mapping);
    const wiki = yield* openWiki(options.address);
    const resolved = yield* resolveMapping(wiki, mapping);
    const contents = yield* readContents(wiki, options.only);
    const imported = yield* readImported(options.vault);
    const plan = planVault(wiki, contents, resolved, imported);

    const accepted = yield* Effect.promise(() => options.accept({
      wiki: wiki.name, licence: wiki.licence, articles: plan.notes.length, held: plan.held.length, skipped: plan.skipped.length,
    }));
    if (!accepted) return undefined;

    const hiddenCategories = new Set(contents.hiddenCategories);
    const converted: { note: Note; article: ConvertedArticle }[] = [];
    const existing: Note[] = [];
    const nameTaken: Note[] = [];
    const failed: { note: Note; reason: string }[] = [];

    const fillInfoboxes = infoboxFiller(wiki);
    const convert = (note: Note) =>
      Effect.gen(function* () {
        const html = yield* readRevision(wiki, note.page.revision);
        const infoboxes = yield* fillInfoboxes(html, note.page.title);
        const article = yield* Effect.try({
          try: () => convertArticle({ html, infoboxHtml: infoboxes?.html }, { wiki, plan, note, hiddenCategories }),
          catch: (cause) => new ConversionFailed({ message: `couldn't be converted (${String(cause)})` }),
        });
        return infoboxes?.raw
          ? { ...article, findings: [...article.findings, { kind: "raw-infobox" as const, name: "" }] }
          : article;
      });

    for (const [index, note] of plan.notes.entries()) {
      if (imported.has(articleAddress(wiki, note.page.title))) {
        existing.push(note);
        continue;
      }
      if ((yield* readNote(fileOf(options.vault, note.path))) !== undefined) {
        nameTaken.push(note);
        continue;
      }
      options.onArticle?.(note.page.title, index, plan.notes.length);
      if (note.page.contentModel !== "wikitext") {
        failed.push({ note, reason: `it holds ${note.page.contentModel}, not an article` });
        continue;
      }
      const article = yield* convert(note).pipe(Effect.catchAll((error) => {
        if (error instanceof WikiRequestFailed && !isPageFailure(error)) return Effect.fail(error);
        failed.push({ note, reason: error.message });
        return Effect.succeed(undefined);
      }));
      if (article) converted.push({ note, article });
    }

    const tags = new Set(converted.flatMap(({ article }) => article.tags));
    const written: Note[] = [];
    for (const { note, article } of converted) {
      const properties = frontmatter({
        title: noteTitle(note), aliases: note.aliases, tags: article.tags,
        [ORIGIN_FIELD]: articleAddress(wiki, note.page.title),
      });
      const body = linkCategories(article.markdown, note, wiki, tags);
      yield* writeNew(fileOf(options.vault, note.path), [properties, body].filter(Boolean).join("\n")).pipe(
        Effect.map(() => written.push(note)),
        Effect.catchAll((error) => {
          if (!PATH_PROBLEMS.has(error.code ?? "")) return Effect.fail(error);
          return Effect.succeed(failed.push({ note, reason: error.message }));
        }),
      );
    }

    const date = new Date().toISOString().slice(0, 10);
    const findings = converted.flatMap(({ note, article }) => article.findings.map((finding) => ({ note, finding })));
    yield* writeOwnNote(options.vault, LICENCE_NOTE, wiki, writeLicence(wiki, date), { replace: false });
    const report = yield* writeOwnNote(options.vault, REPORT_NOTE, wiki,
      writeReport({ wiki, plan, date, written, existing, nameTaken, failed, findings }), { replace: true });
    return {
      written: written.length, existing: existing.length, nameTaken: nameTaken.length, held: plan.held.length,
      skipped: plan.skipped.length, failed: failed.length, report,
    };
  });
