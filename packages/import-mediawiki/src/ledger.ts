/**
 * What earlier imports did, read from their commits: the only record there is. Each commit's last lines name the
 * revision it holds, the vault it went to, and every note it wrote. A commit of the importer's own names the wiki in
 * place of a revision, since page numbers only mean something on their own wiki:
 *
 *     Imported-from: https://wiki.example/index.php?curid=45&oldid=123
 *     Imported-into: vault
 *     Imported-note: 45 cities/Paris.md
 *     Imported-file: media:3f…9c.png#640x480 2026-03-01T10:00:00.000Z Map.png
 *
 * A file is in the commit that first shows it, with the date of that version on the wiki, and its name there.
 * A change to these lines makes imported repositories unreadable to the next import, so they can't change lightly.
 */
import { Effect } from "effect";
import { readRevisionAddress, type Wiki } from "./client";
import { wikiOrigin } from "./report";
import { listCommits, type Repository } from "./repository";

const FROM = "Imported-from", INTO = "Imported-into", NOTE = "Imported-note", FILE = "Imported-file";

/** A note a commit wrote or deleted: its article's page number and its file in the vault. */
export interface WrittenNote {
  readonly page: number;
  readonly file: string;
}

/** A version of one of the wiki's files that came over. */
export interface RecordedFile {
  /** Its name on the wiki, without its namespace. */
  readonly name: string;
  /** When that version was uploaded there. */
  readonly at: Date;
  /** What notes write to show it. */
  readonly reference: string;
}

const vaultName = (repository: Repository) => repository.prefix.replace(/\/$/, "") || ".";

/** A commit's message. `from` is the address of the revision it holds, or of the wiki for the importer's own commits. */
export const commitMessage = (repository: Repository, summary: string, from: string, notes: readonly WrittenNote[], files: readonly RecordedFile[] = []): string =>
  [
    summary, "",
    `${FROM}: ${from}`,
    `${INTO}: ${vaultName(repository)}`,
    ...notes.map(({ page, file }) => `${NOTE}: ${page} ${file}`),
    ...files.map(({ name, at, reference }) => `${FILE}: ${reference} ${at.toISOString()} ${name}`), "",
  ].join("\n");

export interface Ledger {
  /** The revisions that came over, by number, with their page. */
  readonly revisions: ReadonlyMap<number, number>;
  /** The blob an import last wrote to each article's note, by page; undefined when it deleted the note. */
  readonly notes: ReadonlyMap<number, string | undefined>;
  /** Every blob imports wrote to each article's note, by page. */
  readonly texts: ReadonlyMap<number, readonly string[]>;
  readonly files: readonly RecordedFile[];
}

/** What the imports of a wiki into this vault did up to `commit`. */
export const readLedger = (repository: Repository, wiki: Wiki, commit: string | undefined) =>
  listCommits(repository, commit, [FROM, INTO, NOTE, FILE]).pipe(Effect.map((commits): Ledger => {
    const revisions = new Map<number, number>();
    const notes = new Map<number, string | undefined>();
    const texts = new Map<number, string[]>();
    const files: RecordedFile[] = [];
    // Newest first, so the first write to a note is the last one.
    for (const { trailers: [from = [], into = [], written = [], shown = []], blobs } of commits) {
      if (into[0] !== vaultName(repository)) continue;
      const revision = readRevisionAddress(wiki, from[0] ?? "");
      if (!revision && from[0] !== wikiOrigin(wiki)) continue;
      if (revision) revisions.set(revision.revision, revision.page);
      for (const line of written) {
        const [, page, file] = /^(\d+) (.+)$/.exec(line) ?? [];
        if (file === undefined) continue;
        const blob = blobs.get(repository.prefix + file);
        if (!notes.has(Number(page))) notes.set(Number(page), blob);
        if (blob === undefined) continue;
        const own = texts.get(Number(page));
        if (own) own.push(blob);
        else texts.set(Number(page), [blob]);
      }
      for (const line of shown) {
        const [, reference, at, name] = /^(\S+) (\S+) (.+)$/.exec(line) ?? [];
        if (name !== undefined) files.push({ name, at: new Date(at!), reference: reference! });
      }
    }
    return { revisions, notes, texts, files };
  }));
