/**
 * What earlier imports did, read from their commits: the only record there is. Each commit's last lines name the
 * revision it holds, the vault it went to, and every note it wrote. A commit of the importer's own names the wiki in
 * place of a revision, since page numbers only mean something on their own wiki:
 *
 *     Imported-from: https://wiki.example/index.php?curid=45&oldid=123
 *     Imported-into: vault
 *     Imported-note: 45 cities/Paris.md
 *
 * A change to these lines makes imported repositories unreadable to the next import, so they can't change lightly.
 */
import { Effect } from "effect";
import { readRevisionAddress, type Wiki } from "./client";
import { wikiOrigin } from "./report";
import { listCommits, type Repository } from "./repository";

const FROM = "Imported-from", INTO = "Imported-into", NOTE = "Imported-note";

/** A note a commit wrote or deleted: its article's page number and its file in the vault. */
export interface WrittenNote {
  readonly page: number;
  readonly file: string;
}

const vaultName = (repository: Repository) => repository.prefix.replace(/\/$/, "") || ".";

/** A commit's message. `from` is the address of the revision it holds, or of the wiki for the importer's own commits. */
export const commitMessage = (repository: Repository, summary: string, from: string, notes: readonly WrittenNote[]): string =>
  [
    summary, "",
    `${FROM}: ${from}`,
    `${INTO}: ${vaultName(repository)}`,
    ...notes.map(({ page, file }) => `${NOTE}: ${page} ${file}`), "",
  ].join("\n");

export interface Ledger {
  /** The revisions that came over, by number, with their page. */
  readonly revisions: ReadonlyMap<number, number>;
  /** The blob an import last wrote to each article's note, by page; undefined when it deleted the note. */
  readonly notes: ReadonlyMap<number, string | undefined>;
}

/** What the imports of a wiki into this vault did up to `commit`. */
export const readLedger = (repository: Repository, wiki: Wiki, commit: string | undefined) =>
  listCommits(repository, commit, [FROM, INTO, NOTE]).pipe(Effect.map((commits): Ledger => {
    const revisions = new Map<number, number>();
    const notes = new Map<number, string | undefined>();
    // Newest first, so the first write to a note is the last one.
    for (const { trailers: [from = [], into = [], written = []], blobs } of commits) {
      if (into[0] !== vaultName(repository)) continue;
      const revision = readRevisionAddress(wiki, from[0] ?? "");
      if (!revision && from[0] !== wikiOrigin(wiki)) continue;
      if (revision) revisions.set(revision.revision, revision.page);
      for (const line of written) {
        const [, page, file] = /^(\d+) (.+)$/.exec(line) ?? [];
        if (file !== undefined && !notes.has(Number(page))) notes.set(Number(page), blobs.get(repository.prefix + file));
      }
    }
    return { revisions, notes };
  }));
