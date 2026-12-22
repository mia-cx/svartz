/**
 * Moves the wiki's files into the site's own storage. A file is stored right before the first commit that names it,
 * since a commit can't be changed once the file's hash is known, and an interrupted import then has both or neither.
 *
 * The wiki shows every old edit with today's files. Here an edit shows each file as it was on that day, or its first
 * version when it was uploaded after the edit. A new version that no edit went with is a change of its own.
 */
import { MEDIA_TYPES, mediaReference, parseMediaReference, type MediaKind } from "@svartz/plugins/media";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { isPageFailure, type Wiki } from "./client";
import { ANONYMOUS } from "./credit";
import { RepositoryUnfit, StorageFailed, type WikiRequestFailed } from "./errors";
import type { FilePlaces, FileUse } from "./file-places";
import { originalFile } from "./file-places";
import { downloadVersion, readFiles, type FileVersion, type HeldContent, type WikiFile, type WikiFiles } from "./file-source";
import type { Held } from "./held";
import type { RecordedFile } from "./ledger";
import { changeWords, type NoteWords } from "./notes";

/** Where the site keeps its files. Each call may fail, which stops the import until the next one goes on. */
export interface FileStorage {
  /** The largest file of each kind it takes, in megabytes of 1,048,576 bytes. It takes no kind that's left out. */
  readonly limits: { readonly [Kind in MediaKind]?: number };
  /**
   * Which of these files, named `<sha-256>.<extension>`, need no upload: it has them, or a moderator took them down.
   */
  readonly settled: (names: readonly string[]) => Promise<ReadonlySet<string>>;
  /**
   * Stores a file and answers its reference, `media:<sha-256>.<extension>`, or why it won't take it. A file that a
   * moderator took down has a reference too, which shows that.
   */
  readonly store: (file: NewFile) => Promise<{ readonly reference: string; readonly removed?: true } | { readonly refused: string }>;
}

export interface NewFile {
  /** The SHA-256 of `bytes`, as 64 lowercase hex digits. */
  readonly hash: string;
  readonly bytes: Uint8Array;
  /** The host of the wiki it comes from. */
  readonly from: string;
}

/** What an import is about to do with the wiki's files, for the person who decides whether it may. */
export interface FileOffer {
  /** How many files it will upload, counting each version an article showed, and how large they are together. */
  readonly count: number;
  readonly bytes: number;
  /** Files it won't, which keep their address on the wiki. */
  readonly staying: readonly StayingFile[];
  /** Files that notes name by now, and that can't be had from anywhere. */
  readonly missing: readonly StayingFile[];
}

export interface StayingFile {
  readonly name: string;
  readonly reason: string;
}

/** A version of a file that an article shows, with its reference here. */
export interface PlacedFile {
  readonly file: WikiFile;
  readonly version: FileVersion;
  readonly reference: string;
}

/** An article's text from one moment on, with places for its files. */
export interface FileText {
  readonly page: number;
  readonly time: number;
  readonly text: string;
}

/** A new version of a file, that articles showed without being edited. */
export interface FileUpdate {
  readonly file: WikiFile;
  readonly version: FileVersion;
  /** The articles that showed the file at that moment. */
  readonly pages: readonly number[];
}

const MEGABYTE = 1024 * 1024;
const KIND_NAMES = { image: "images", video: "videos", file: "PDFs" } as const satisfies Record<MediaKind, string>;
const KINDS = new Map<string, MediaKind>(Object.values(MEDIA_TYPES).map(({ type, kind }) => [type, kind]));

/** `32.8 MB`. */
export const megabytes = (bytes: number): string => `${(bytes / MEGABYTE).toFixed(bytes < 10 * MEGABYTE ? 1 : 0)} MB`;

const UNLISTED = "the wiki doesn't have it";

const versionAt = ({ versions }: WikiFile, time: number): FileVersion => versions.findLast(({ at }) => at.getTime() <= time) ?? versions[0]!;
const versionKey = (name: string, at: Date) => `${at.toISOString()} ${name}`;
/** `<sha-256>.<extension>`, which is the same whatever size a note gives an image. */
export const mediaName = (reference: string): string => parseMediaReference(reference)?.name ?? reference;
const withoutScheme = (url: string) => url.replace(/^https?:/i, "").replace(/[?#].*$/s, "");

/** A reference to an image that's shown `width` pixels wide. */
function sized(reference: string, width: number | undefined): string {
  const media = parseMediaReference(reference);
  if (width === undefined || !media?.size || width >= media.size.width) return reference;
  return mediaReference({ name: media.name, size: { width, height: Math.max(1, Math.round(width * media.size.height / media.size.width)) } });
}

export interface FileJob {
  readonly wiki: Wiki;
  readonly storage: FileStorage;
  readonly places: FilePlaces;
  readonly held: Held;
  readonly heldContent: HeldContent;
  /** Takes everything private out of a text. */
  readonly clean: (text: string) => string;
  /** Hears the addresses of people who uploaded without an account, for `clean` and every last check. */
  readonly learnAddresses: (addresses: ReadonlySet<string>) => void;
  /** Takes out only the addresses that such people did edit or upload from. */
  readonly withoutKnown: (text: string) => string;
  readonly onFile?: (name: string, index: number, total: number) => void;
}

/** One import's files. Make it with {@link planFiles}. */
export class FileMove {
  readonly offer: FileOffer;
  /** The names of the files that come over, or did. */
  readonly coming: readonly string[];
  private readonly placed = new Map<string, PlacedFile>();
  /** Files that stay on the wiki, by name, with the articles that show them. */
  readonly staying = new Map<string, { readonly reason: string; readonly pages: Set<number> }>();
  /** Files that notes name and the site doesn't show, by name. */
  readonly missing: Map<string, { readonly reason: string; readonly pages: Set<number> }>;
  /** Files whose new version may belong in a note, which only says that it shows this content. */
  readonly unclear: Map<string, { readonly reason: string; readonly pages: Set<number> }>;
  /** The versions each article shows whose text this import filled in, by its page. */
  private readonly shown = new Map<number, Set<string>>();
  /** The last version of each file that a note from an earlier import got, by its page and the file's name. */
  private readonly gained = new Map<number, Map<string, string>>();
  /** What came over in this run. */
  readonly brought = { count: 0, bytes: 0 };
  private readonly known: Map<string, string>;
  private readonly bySha1 = new Map<string, string | undefined>();
  private readonly takenDown = new Set<string>();
  private unrecorded: RecordedFile[] = [];

  constructor(
    private readonly job: FileJob, private readonly files: WikiFiles, private readonly settled: ReadonlySet<string>,
    recorded: readonly RecordedFile[], private readonly wanted: readonly { readonly file: WikiFile; readonly version: FileVersion }[],
    readonly updates: readonly FileUpdate[], unlisted: readonly string[],
    lost: ReadonlyMap<string, { readonly reason: string; readonly pages: ReadonlySet<number> }>,
    unclear: ReadonlyMap<string, { readonly reason: string; readonly pages: ReadonlySet<number> }>,
  ) {
    this.unclear = new Map([...unclear].map(([name, { reason, pages }]) => [name, { reason, pages: new Set(pages) }]));
    this.missing = new Map([...lost].map(([name, { reason, pages }]) => [name, { reason, pages: new Set(pages) }]));
    this.known = new Map(recorded.map(({ name, at, reference }) => [versionKey(name, at), reference]));
    const coming = new Map<string, FileVersion>();
    const names = new Set<string>();
    const staying = new Map(unlisted.map((name) => [name, UNLISTED]));
    for (const { file, version } of wanted) {
      const reason = this.refusal(file, version);
      if (reason === undefined) names.add(file.name);
      if (reason !== undefined) staying.set(file.name, reason);
      else if (!this.isSettled(file, version)) coming.set(version.sha1, version);
    }
    this.coming = [...names];
    this.offer = {
      count: coming.size, bytes: [...coming.values()].reduce((sum, { bytes }) => sum + bytes, 0),
      staying: [...staying].map(([name, reason]) => ({ name: job.clean(name), reason })).sort((a, b) => a.name.localeCompare(b.name, "en")),
      missing: [...lost].map(([name, { reason }]) => ({ name: job.clean(name), reason })).sort((a, b) => a.name.localeCompare(b.name, "en")),
    };
  }

  private isSettled(file: WikiFile, version: FileVersion): boolean {
    const reference = this.known.get(versionKey(file.name, version.at));
    return reference !== undefined && this.settled.has(mediaName(reference));
  }

  /** Why a version can't come over, as far as the wiki's listing tells. */
  private refusal(file: WikiFile, version: FileVersion): string | undefined {
    const { held, heldContent, storage } = this.job;
    const { name } = file, { type, bytes, sha1 } = version;
    if (heldContent.sha1.has(sha1)) return "it's the same as a held file";
    if (held.file(name) !== undefined || held.isLike(name)) return "its name says it's about something held";
    if (this.isSettled(file, version)) return undefined;
    const kind = KINDS.get(type);
    if (kind === undefined) return `the site doesn't store ${type || "its type"}`;
    const limit = storage.limits[kind];
    if (limit === undefined) return `the site doesn't take ${KIND_NAMES[kind]}`;
    return bytes > limit * MEGABYTE ? `it's ${megabytes(bytes)}, and the site takes ${KIND_NAMES[kind]} of up to ${limit} MB` : undefined;
  }

  /** The file a place in a text is for; undefined when another wiki's file only has the same address and name. */
  private fileOf({ name, address, byAddress }: FileUse): WikiFile | undefined | "elsewhere" {
    const file = this.files.find(name);
    const isIts = !byAddress || file?.versions.some(({ url }) => withoutScheme(url) === withoutScheme(originalFile(address)));
    return isIts ? file : "elsewhere";
  }

  private keep(name: string, reason: string, page?: number) {
    const { pages } = this.staying.get(name) ?? { pages: new Set<number>() };
    this.staying.set(name, { reason, pages });
    if (page !== undefined) pages.add(page);
  }

  /** A version's reference, once the site has it; undefined when it can't come over. */
  private reference(file: WikiFile, version: FileVersion, page?: number): Effect.Effect<string | undefined, WikiRequestFailed | StorageFailed> {
    const { job, bySha1 } = this;
    const key = versionKey(file.name, version.at);
    const place = (reference: string) => {
      if (this.takenDown.has(version.sha1)) {
        const { pages } = this.missing.get(file.name) ?? { pages: new Set<number>() };
        this.missing.set(file.name, { reason: "a moderator of the site took it down", pages });
        if (page !== undefined) pages.add(page);
      }
      if (!this.known.has(key)) this.unrecorded.push({ name: file.name, at: version.at, reference });
      this.known.set(key, reference);
      this.placed.set(key, { file, version, reference });
      return reference;
    };
    const stay = (reason: string) => {
      this.keep(file.name, reason, page);
      bySha1.set(version.sha1, undefined);
      return undefined;
    };
    return Effect.gen(this, function* () {
      const refused = this.refusal(file, version);
      if (refused !== undefined) return stay(refused);
      if (this.isSettled(file, version)) return place(this.known.get(key)!);
      const same = bySha1.get(version.sha1);
      if (same !== undefined) return place(same);
      if (bySha1.has(version.sha1)) {
        this.keep(file.name, this.staying.get(file.name)?.reason ?? "the same file couldn't come over under another name", page);
        return undefined;
      }

      job.onFile?.(job.clean(file.name), this.brought.count, this.offer.count);
      const bytes = yield* downloadVersion(job.wiki, version).pipe(Effect.catchIf(isPageFailure, () => Effect.succeed(undefined)));
      if (bytes === undefined) return stay("the wiki didn't deliver it");
      const hash = createHash("sha256").update(bytes).digest("hex");
      const answer = yield* Effect.tryPromise({
        try: () => job.storage.store({ hash, bytes, from: new URL(job.wiki.articleUrl).hostname }),
        catch: (cause) => new StorageFailed({ message: `The site's storage didn't take ${job.clean(file.name)}: ${cause instanceof Error ? cause.message : String(cause)}` }),
      });
      if ("refused" in answer) return stay(answer.refused);
      if (answer.removed) this.takenDown.add(version.sha1);
      else {
        this.brought.count++;
        this.brought.bytes += bytes.byteLength;
      }
      bySha1.set(version.sha1, answer.reference);
      return place(answer.reference);
    });
  }

  /** An article's words as they were at `time`, with every place filled in. */
  fill(words: NoteWords, page: number, time: number) {
    this.shown.set(page, new Set());
    this.gained.delete(page);
    return changeWords(words, (text) => this.fillText(text, page, time));
  }

  private fillText(text: string, page: number, time: number) {
    const { job } = this;
    return Effect.gen(this, function* () {
      const references = new Map<FileUse, string>();
      for (const use of job.places.in(text)) {
        const file = this.fileOf(use);
        if (file === "elsewhere") continue;
        if (file === undefined) {
          this.keep(use.name, UNLISTED, page);
          continue;
        }
        const version = versionAt(file, time), reference = yield* this.reference(file, version, page);
        this.shown.get(page)!.add(versionKey(file.name, version.at));
        if (reference !== undefined) references.set(use, sized(reference, use.width));
      }
      return job.places.fill(text, (use) => references.get(use) ?? job.clean(use.address));
    });
  }

  /** Whether an article shows a version, by the text this import wrote; undefined for a note it left as it was. */
  shows({ file, version }: PlacedFile, page: number): boolean | undefined {
    const key = versionKey(file.name, version.at);
    const gained = this.gained.get(page)?.get(file.name);
    return gained === undefined ? this.shown.get(page)?.has(key) : gained === key;
  }

  /** The names of the files a text has places for, as the wiki has them now. */
  namesIn(text: string): string[] {
    return this.job.places.in(text).flatMap(({ name }) => this.files.find(name)?.name ?? []);
  }

  /** Versions of other files with the same content. */
  twinsOf({ file, reference }: PlacedFile): PlacedFile[] {
    return [...this.placed.values()].filter((other) => other.file.name !== file.name && mediaName(other.reference) === mediaName(reference));
  }

  /** Whether an article shows any version of a file, by the text this import filled in. */
  showsFile({ name }: WikiFile, page: number): boolean {
    return [...this.shown.get(page) ?? []].some((key) => this.placed.get(key)?.file.name === name);
  }

  /** The text of a note from an earlier import, with a new version of a file in place of the one it shows. */
  replace(text: string, page: number, { file, version }: FileUpdate) {
    return Effect.gen(this, function* () {
      const reference = yield* this.reference(file, version, page);
      this.gained.set(page, (this.gained.get(page) ?? new Map()).set(file.name, versionKey(file.name, version.at)));
      const written = reference ?? this.job.clean(version.url);
      const newest = file.versions.at(-1)!.url;
      const earlier = file.versions.filter(({ at }) => at < version.at)
        .flatMap(({ at }) => this.known.get(versionKey(file.name, at)) ?? []).map(mediaName).filter((name) => name !== mediaName(written));
      const replaced = earlier.reduce((result, name) => result.replace(new RegExp(`media:${name.replace(".", "\\.")}(?:#(\\d+)x\\d+)?`, "g"), (whole, width?: string) => {
        const own = [...this.known.values()].find((candidate) => mediaName(candidate) === name)!;
        // A size other than the picture's own is one the article gave it.
        return reference === undefined ? written : whole === own || width === undefined ? reference : sized(reference, Number(width));
      }), text);
      return reference === undefined ? replaced : replaced.replaceAll(newest, reference);
    });
  }

  /** Takes in what earlier imports placed, and stores it again where the storage lacks it, such as in a new bucket. */
  restore() {
    return Effect.forEach(this.wanted.filter(({ file, version }) => this.known.has(versionKey(file.name, version.at))),
      ({ file, version }) => this.reference(file, version), { discard: true });
  }

  /** What to report about `files`, fit to write down, with the notes among `noteOf`'s that name each. */
  problems<Note>(files: ReadonlyMap<string, { readonly reason: string; readonly pages: ReadonlySet<number> }>, noteOf: (page: number) => Note | undefined) {
    return [...files].map(([name, { reason, pages }]) => ({ name: this.job.clean(name), reason, notes: [...pages].flatMap((page) => noteOf(page) ?? []) }));
  }

  /** Every version this import or an earlier one placed, and whether it's among `finished`, what finished imports did. */
  allPlaced(finished: readonly RecordedFile[] = []): (PlacedFile & { readonly isCredited: boolean })[] {
    // By file and time, since somebody may have uploaded the same picture again.
    const credited = new Set(finished.map(({ name, at }) => versionKey(this.files.find(name)?.name ?? name, at)));
    return [...this.placed].map(([key, placed]) => ({ ...placed, isCredited: credited.has(key) }));
  }

  /** The versions placed since the last call that no commit has recorded yet. */
  takeUnrecorded(): RecordedFile[] {
    const files = this.unrecorded;
    this.unrecorded = [];
    return files;
  }
}

export interface FilesInput {
  /** Every text the import will write, in order. */
  readonly texts: readonly FileText[];
  /** Notes that stay as they are, unless a file in them got a new version. */
  readonly notes: readonly { readonly page: number; readonly text: string }[];
  /** What earlier imports placed. */
  readonly recorded: readonly RecordedFile[];
  /** For an import of some articles: every text they had here. It touches none but the files those show. */
  readonly within?: readonly string[];
}

const MEDIA_NAMES = /media:([0-9a-f]{64}\.[a-z0-9]+)/g;

/**
 * Asks the wiki about every file that `texts` and `notes` show, and works out which versions have to come over. Nothing
 * is written anywhere yet. It stops at a file that has somebody's address in its name: the record of it in a commit
 * would have to go without, and the next import wouldn't find the file by it.
 */
export const planFiles = (job: FileJob, { texts, notes, recorded: written, within }: FilesInput) =>
  Effect.gen(function* () {
    const uses = texts.map(({ text }) => job.places.in(text));
    const files = yield* readFiles(job.wiki, [...uses.flat().map(({ name }) => name), ...written.map(({ name }) => name)]);
    job.learnAddresses(files.addresses);
    // A file may have another name on the wiki by now.
    const recorded = written.map((each) => ({ ...each, name: files.find(each.name)?.name ?? each.name }));
    /** The notes that show each file by now, by its name here. */
    const showing = new Map<string, Set<number>>();
    for (const { page, text } of notes) {
      for (const [, name] of text.matchAll(MEDIA_NAMES)) showing.set(name!, (showing.get(name!) ?? new Set()).add(page));
    }
    const settled = yield* Effect.tryPromise({
      try: () => job.storage.settled([...new Set([...recorded.map(({ reference }) => mediaName(reference)), ...showing.keys()])]),
      catch: (cause) => new StorageFailed({ message: `Couldn't read the site's storage: ${cause instanceof Error ? cause.message : String(cause)}` }),
    });

    const wanted = new Map<string, { file: WikiFile; version: FileVersion }>();
    const want = (file: WikiFile, version: FileVersion) => wanted.set(versionKey(file.name, version.at), { file, version });
    const updates = new Map<string, { file: WikiFile; version: FileVersion; pages: number[] }>();
    const update = (file: WikiFile, version: FileVersion, page: number) => {
      const key = versionKey(file.name, version.at);
      const known = updates.get(key);
      if (known) known.pages.push(page);
      else updates.set(key, { file, version, pages: [page] });
      want(file, version);
    };

    // Each text shows a file from its own time until the article's next text.
    const nextOf = new Map<number, number>();
    for (let index = texts.length - 1; index >= 0; index--) {
      const { page, time } = texts[index]!;
      const until = nextOf.get(page) ?? Infinity;
      nextOf.set(page, time);
      for (const file of new Set(uses[index]!.flatMap(({ name }) => files.find(name) ?? []))) {
        const shown = versionAt(file, time);
        want(file, shown);
        for (const version of file.versions) {
          if (version !== shown && version.at.getTime() > time && version.at.getTime() < until) update(file, version, page);
        }
      }
    }
    const touched = within && new Set(within.flatMap((text) => [...text.matchAll(MEDIA_NAMES)].map(([, name]) => name!)));
    const lost = new Map<string, { reason: string; pages: Set<number> }>();
    const unclear = new Map<string, { reason: string; pages: Set<number> }>();
    const lose = (name: string, reason: string, pages: Iterable<number> = []) =>
      lost.set(name, { reason, pages: new Set([...lost.get(name)?.pages ?? [], ...pages]) });
    for (const [name, pages] of showing) {
      if (!settled.has(name) && !recorded.some(({ reference }) => mediaName(reference) === name)) lose(name, "the storage doesn't have it, and nothing here says which of the wiki's files it was. Import into a new vault to get it back", pages);
    }
    for (const { name, at, reference } of recorded) {
      const shownBy = showing.get(mediaName(reference));
      if (touched && !touched.has(mediaName(reference))) continue;
      const file = files.find(name);
      const version = file?.versions.find((candidate) => candidate.at.getTime() === at.getTime());
      if (!file || !version) {
        if (!settled.has(mediaName(reference))) lose(name, "the storage doesn't have it, and neither does the wiki any more", shownBy);
        continue;
      }
      want(file, version);
      const newer = file.versions.filter((candidate) => candidate.at > at);
      // The same picture may be here under another name, which didn't change.
      const twins = [...new Set(recorded.filter((other) => other.name !== name && mediaName(other.reference) === mediaName(reference)).map((other) => other.name))];
      if (newer.length === 0) continue;
      // Notes can be behind one another: an import of some articles leaves the rest.
      const later = recorded.filter((other) => other.name === name && other.at > at).map((other) => mediaName(other.reference));
      for (const note of notes) {
        if (!note.text.includes(mediaName(reference)) || later.some((other) => note.text.includes(other))) continue;
        // It stays as it is until the article's first new edit.
        const until = nextOf.get(note.page) ?? Infinity;
        if (twins.length > 0) {
          if (until < Infinity) continue;
          const { pages } = unclear.get(name) ?? { pages: new Set<number>() };
          unclear.set(name, { reason: `it has a newer version, and ${twins.map(job.clean).join(" and ")} had the same content`, pages: pages.add(note.page) });
          continue;
        }
        for (const each of newer) if (each.at.getTime() < until) update(file, each, note.page);
      }
    }
    const move = new FileMove(job, files, settled, recorded, [...wanted.values()],
      [...updates.values()].sort((a, b) => a.version.at.getTime() - b.version.at.getTime()),
      [...new Set(uses.flat().filter(({ name, byAddress }) => !byAddress && !files.find(name)).map(({ name }) => name))], lost, unclear);
    const unfit = move.coming.find((name) => job.withoutKnown(name) !== name);
    if (unfit !== undefined) {
      return yield* new RepositoryUnfit({
        message: `A file has the address of somebody who edited the wiki without an account in its name. Rename ${job.withoutKnown(unfit)} on the wiki, where ${ANONYMOUS} stands for the address, ` +
          "or put it under hold in the mapping file, and import again.",
      });
    }
    return move;
  });
