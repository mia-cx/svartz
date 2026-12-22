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
import { StorageFailed, type WikiRequestFailed } from "./errors";
import type { FilePlaces, FileUse } from "./file-places";
import { originalFile } from "./file-places";
import { downloadVersion, readFiles, type FileVersion, type HeldContent, type WikiFile, type WikiFiles } from "./file-source";
import type { Held } from "./held";
import type { RecordedFile } from "./ledger";

/** Where the site keeps its files. Each call may fail, which stops the import until the next one goes on. */
export interface FileStorage {
  /** The largest file of each kind it takes, in megabytes of 1,048,576 bytes. It takes no kind that's left out. */
  readonly limits: { readonly [Kind in MediaKind]?: number };
  /**
   * Which of these files, named `<sha-256>.<extension>`, need no upload: it has them, or a moderator took them down.
   */
  readonly settled: (names: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Stores a file and answers its reference, `media:<sha-256>.<extension>`, or why it won't take it. */
  readonly store: (file: NewFile) => Promise<{ readonly reference: string } | { readonly refused: string }>;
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

const MISSING = "the wiki doesn't have it";

const versionAt = ({ versions }: WikiFile, time: number): FileVersion => versions.findLast(({ at }) => at.getTime() <= time) ?? versions[0]!;
const versionKey = (name: string, at: Date) => `${at.toISOString()} ${name}`;
const mediaName = (reference: string): string => parseMediaReference(reference)?.name ?? reference;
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
  readonly onFile?: (name: string, index: number, total: number) => void;
}

/** One import's files. Make it with {@link planFiles}. */
export class FileMove {
  readonly offer: FileOffer;
  private readonly placed = new Map<string, PlacedFile>();
  /** Files that stay on the wiki, by name, with the articles that show them. */
  readonly staying = new Map<string, { readonly reason: string; readonly pages: Set<number> }>();
  /** What came over in this run. */
  readonly brought = { count: 0, bytes: 0 };
  private readonly known: Map<string, string>;
  private readonly bySha1 = new Map<string, string | undefined>();
  private unrecorded: RecordedFile[] = [];

  constructor(
    private readonly job: FileJob, private readonly files: WikiFiles, private readonly settled: ReadonlySet<string>,
    recorded: readonly RecordedFile[], private readonly wanted: readonly { readonly file: WikiFile; readonly version: FileVersion }[],
    readonly updates: readonly FileUpdate[], missing: readonly string[],
  ) {
    this.known = new Map(recorded.map(({ name, at, reference }) => [versionKey(name, at), reference]));
    const coming = new Map<string, FileVersion>();
    const staying = new Map(missing.map((name) => [name, MISSING]));
    for (const { file, version } of wanted) {
      const reason = this.refusal(file, version);
      if (reason !== undefined) staying.set(file.name, reason);
      else if (!this.isSettled(file, version)) coming.set(version.sha1, version);
    }
    this.offer = {
      count: coming.size, bytes: [...coming.values()].reduce((sum, { bytes }) => sum + bytes, 0),
      staying: [...staying].map(([name, reason]) => ({ name: job.clean(name), reason })).sort((a, b) => a.name.localeCompare(b.name, "en")),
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
    if (held.file(name) !== undefined || held.isNamedIn(name)) return "its name says it's about something held";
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
      this.brought.count++;
      this.brought.bytes += bytes.byteLength;
      bySha1.set(version.sha1, answer.reference);
      return place(answer.reference);
    });
  }

  /** A text of the article `page` as it was at `time`, with every place filled in. */
  fill(text: string, page: number, time: number) {
    const { job } = this;
    return Effect.gen(this, function* () {
      const references = new Map<FileUse, string>();
      for (const use of job.places.in(text)) {
        const file = this.fileOf(use);
        if (file === "elsewhere") continue;
        if (file === undefined) {
          this.keep(use.name, MISSING, page);
          continue;
        }
        const reference = yield* this.reference(file, versionAt(file, time), page);
        if (reference !== undefined) references.set(use, sized(reference, use.width));
      }
      return job.places.fill(text, (use) => references.get(use) ?? job.clean(use.address));
    });
  }

  /** The text of a note from an earlier import, with a new version of a file in place of the one it shows. */
  replace(text: string, page: number, { file, version }: FileUpdate) {
    return Effect.gen(this, function* () {
      const reference = yield* this.reference(file, version, page);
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

  /** What was placed since `earlier`. */
  placedSince(earlier: readonly RecordedFile[]): PlacedFile[] {
    const before = new Set(earlier.map(({ name, at }) => versionKey(name, at)));
    return [...this.placed].filter(([key]) => !before.has(key)).map(([, placed]) => placed);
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
}

/** Asks the wiki about every file that `texts` and `notes` show, and works out which versions have to come over. */
export const planFiles = (job: FileJob, { texts, notes, recorded }: FilesInput) =>
  Effect.gen(function* () {
    const uses = texts.map(({ text }) => job.places.in(text));
    const files = yield* readFiles(job.wiki, [...uses.flat().map(({ name }) => name), ...recorded.map(({ name }) => name)]);
    job.learnAddresses(files.addresses);
    const settled = yield* Effect.tryPromise({
      try: () => job.storage.settled([...new Set(recorded.map(({ reference }) => mediaName(reference)))]),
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
    const changing = new Set(texts.map(({ page }) => page));
    for (const { name, at, reference } of recorded) {
      const file = files.find(name);
      const version = file?.versions.find((candidate) => candidate.at.getTime() === at.getTime());
      if (!file || !version) continue;
      want(file, version);
      const newer = file.versions.filter((candidate) => candidate.at > at);
      // The note may show a later one by now, or the same picture under another name, which didn't change.
      const isLast = !recorded.some((other) => other.name === name && other.at > at);
      const hasTwin = recorded.some((other) => other.name !== name && mediaName(other.reference) === mediaName(reference));
      if (newer.length === 0 || !isLast || hasTwin) continue;
      for (const note of notes) {
        if (!changing.has(note.page) && note.text.includes(mediaName(reference))) for (const each of newer) update(file, each, note.page);
      }
    }
    return new FileMove(job, files, settled, recorded, [...wanted.values()],
      [...updates.values()].sort((a, b) => a.version.at.getTime() - b.version.at.getTime()),
      [...new Set(uses.flat().filter(({ name, byAddress }) => !byAddress && !files.find(name)).map(({ name }) => name))]);
  });
