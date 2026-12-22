/** The import from start to finish: read the wiki's contents, plan the vault, ask, then convert and write. */
import { Effect } from "effect";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPageFailure, openWiki, readContents, readRevision, type Licence } from "./client";
import { convertArticle, linkCategories, type ConvertedArticle } from "./convert";
import { ConversionFailed, VaultWriteFailed, WikiRequestFailed, type ImportError } from "./errors";
import { frontmatter } from "./frontmatter";
import { parseBody, plainText } from "./html";
import { infoboxFiller } from "./infobox";
import { EMPTY_MAPPING, readMapping } from "./mapping";
import { LICENCE_NOTE, planVault, REPORT_NOTE, type Note } from "./plan";
import { writeLicence, writeReport } from "./report";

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
  /** Notes that were in the vault already, and stay as they were. */
  readonly existing: number;
  readonly held: number;
  readonly skipped: number;
  /** Articles the wiki didn't deliver, or that couldn't be converted. */
  readonly failed: number;
  /** The report's file. */
  readonly report: string;
}

const fileOf = (vault: string, note: string) => path.join(vault, `${note}.md`);

const failedWrite = (file: string) => (cause: unknown) =>
  new VaultWriteFailed({ path: file, message: `Couldn't write ${file}: ${cause instanceof Error ? cause.message : String(cause)}` });

const exists = (file: string) =>
  Effect.promise(() => stat(file).then(() => true, () => false));

/** Writes a new file; false when one is there already. */
const writeNew = (file: string, content: string) =>
  Effect.tryPromise({
    try: async () => {
      await mkdir(path.dirname(file), { recursive: true });
      try {
        await writeFile(file, content, { flag: "wx" });
        return true;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw cause;
      }
    },
    catch: failedWrite(file),
  });

/** A note's title when its file name doesn't already give it. */
function noteTitle({ page, path: notePath }: Note): string | undefined {
  const shown = (page.displayTitle && plainText(parseBody(page.displayTitle))) || page.title;
  return shown === notePath.split("/").at(-1) ? undefined : shown;
}

/** Imports a wiki's current articles; undefined when the offer was turned down. */
export const importWikiEffect = (options: ImportOptions): Effect.Effect<ImportResult | undefined, ImportError> =>
  Effect.gen(function* () {
    const mapping = options.mapping === undefined ? EMPTY_MAPPING : yield* readMapping(options.mapping);
    const wiki = yield* openWiki(options.address);
    const contents = yield* readContents(wiki, options.only);
    const plan = yield* planVault(wiki, contents, mapping, (options.only?.length ?? 0) > 0);

    const accepted = yield* Effect.promise(() => options.accept({
      wiki: wiki.name, licence: wiki.licence, articles: plan.notes.length, held: plan.held.length, skipped: plan.skipped.length,
    }));
    if (!accepted) return undefined;

    const hiddenCategories = new Set(contents.hiddenCategories);
    const converted: { note: Note; article: ConvertedArticle }[] = [];
    const existing: Note[] = [];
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
      if (yield* exists(fileOf(options.vault, note.path))) {
        existing.push(note);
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
      const properties = frontmatter({ title: noteTitle(note), aliases: note.aliases, tags: article.tags });
      const body = linkCategories(article.markdown, note, wiki, tags);
      const isNew = yield* writeNew(fileOf(options.vault, note.path), [properties, body].filter(Boolean).join("\n"));
      (isNew ? written : existing).push(note);
    }

    const date = new Date().toISOString().slice(0, 10);
    yield* writeNew(fileOf(options.vault, LICENCE_NOTE), writeLicence(wiki, date));
    const report = fileOf(options.vault, REPORT_NOTE);
    const findings = converted.flatMap(({ note, article }) => article.findings.map((finding) => ({ note, finding })));
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(options.vault, { recursive: true });
        await writeFile(report, writeReport({ wiki, plan, date, written, existing, failed, findings }));
      },
      catch: failedWrite(report),
    });
    return {
      written: written.length, existing: existing.length, held: plan.held.length, skipped: plan.skipped.length,
      failed: failed.length, report,
    };
  });

