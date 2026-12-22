/**
 * The git repository an import with history goes to. New commits go to a ref of the importer's own, through
 * `git fast-import`, which touches neither the working tree nor any branch. Only a finished import moves the branch, and
 * only forward.
 */
import { Effect } from "effect";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Person } from "./credit";
import { RepositoryUnfit } from "./errors";
import type { LastGate } from "./gate";

const PROGRESS_REFS = "refs/svartz/import/";
/** How many commits an interruption can cost at most. */
const COMMITS_PER_CHECKPOINT = 25;

export interface Repository {
  readonly root: string;
  /** The vault's path in the repository, empty at its root or ending in a slash. */
  readonly prefix: string;
  /** The commit the current branch is at; undefined before the first. */
  readonly head?: string;
  /** The current branch; undefined when a commit is checked out by itself. */
  readonly branch?: string;
}

export interface FileChange {
  /** The file's path in the vault. */
  readonly file: string;
  /** Its new content, or undefined to delete it. */
  readonly content?: string;
}

export interface NewCommit {
  readonly author: Person;
  readonly committer: Person;
  readonly at: Date;
  readonly message: string;
  readonly changes: readonly FileChange[];
}

/** Runs git and answers what it printed. */
async function run(root: string, args: readonly string[], input = ""): Promise<Buffer> {
  const child = spawn("git", ["-C", root, "-c", "core.quotePath=false", "-c", "core.hooksPath=/dev/null", ...args]);
  const output: Buffer[] = [];
  let problem = "";
  child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => { problem += String(chunk); });
  // Git may stop reading before the end; how it exits says what went wrong.
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  const [code] = await once(child, "close") as [number | null];
  if (code !== 0) throw new Error(problem.trim() || `git ${args[0]} failed`);
  return Buffer.concat(output);
}

const unfit = (cause: unknown) => new RepositoryUnfit({ message: cause instanceof Error ? cause.message : String(cause) });

export const git = (repository: Pick<Repository, "root">, args: readonly string[], input?: string) =>
  Effect.tryPromise({ try: async () => String(await run(repository.root, args, input)), catch: unfit });

const optional = (repository: Pick<Repository, "root">, args: readonly string[]) =>
  git(repository, args).pipe(Effect.map((output) => output.trimEnd() || undefined), Effect.catchAll(() => Effect.succeed(undefined)));

const currentBranch = (repository: Pick<Repository, "root">) => optional(repository, ["symbolic-ref", "--quiet", "--short", "HEAD"]);

/** The repository `vault` is in, or will be once it's there; undefined outside one. */
export const findRepository = (vault: string): Effect.Effect<Repository | undefined> =>
  Effect.gen(function* () {
    let folder = path.resolve(vault);
    while (!existsSync(folder)) folder = path.dirname(folder);
    const root = yield* optional({ root: folder }, ["rev-parse", "--show-toplevel"]);
    if (root === undefined) return undefined;
    const inside = path.relative(realpathSync(root), path.join(realpathSync(folder), path.relative(folder, path.resolve(vault))));
    return {
      root, prefix: inside ? `${inside.replaceAll(path.sep, "/")}/` : "",
      // A new repository has no commit yet.
      head: yield* optional({ root }, ["rev-parse", "--verify", "--quiet", "HEAD"]),
      branch: yield* currentBranch({ root }),
    };
  });

/** Fails unless `repository` can take a history: it has to be there, with nothing uncommitted. */
export const requireClean = (repository: Repository | undefined, vault: string): Effect.Effect<Repository, RepositoryUnfit> =>
  Effect.gen(function* () {
    if (!repository) {
      return yield* new RepositoryUnfit({
        message: `Edits come over as commits, and ${vault} isn't in a git repository. Run "git init" there first, or import only the current text with --no-history.`,
      });
    }
    if (yield* git(repository, ["status", "--porcelain", "--untracked-files=all"])) {
      return yield* new RepositoryUnfit({
        message: `${repository.root} has uncommitted changes. Commit them first, so the import can't mix with your own work.`,
      });
    }
    return repository;
  });

/** The files of the vault at `commit`, with their blob ids, by path in the vault. */
export const listFiles = (repository: Repository, commit: string | undefined) =>
  (commit === undefined ? Effect.succeed("") : git(repository, ["ls-tree", "-r", "-z", "--full-tree", commit, "--", repository.prefix || "."])).pipe(
    Effect.map((output) => new Map(output.split("\0").flatMap((entry) => {
      const found = /^\d+ (?:blob|commit) ([0-9a-f]+)\t(.+)$/s.exec(entry);
      return found ? [[found[2]!.slice(repository.prefix.length), found[1]!] as const] : [];
    }))),
  );

/** The text of each blob, in order. */
export const readBlobs = (repository: Repository, blobs: readonly string[]) =>
  Effect.tryPromise({
    try: async () => {
      if (blobs.length === 0) return [];
      const output = await run(repository.root, ["cat-file", "--batch"], blobs.map((blob) => `${blob}\n`).join(""));
      let offset = 0;
      return blobs.map(() => {
        const end = output.indexOf(0x0a, offset);
        const size = Number(/ (\d+)$/.exec(output.toString("utf8", offset, end))?.[1] ?? 0);
        offset = end + 1 + size + 1;
        return output.toString("utf8", end + 1, end + 1 + size);
      });
    },
    catch: unfit,
  });

/** A commit with the values of the trailers asked for. */
export interface TrailedCommit {
  /** The values of each trailer, in the order the trailers were asked for. */
  readonly trailers: readonly (readonly string[])[];
  /** The files it wrote, by path in the repository, with their blob ids; undefined for one it deleted. */
  readonly blobs: ReadonlyMap<string, string | undefined>;
}

const BETWEEN_COMMITS = "\x01", BETWEEN_TRAILERS = "\x02", BETWEEN_VALUES = "\x03";

/** Every commit up to `commit`, newest first. */
export const listCommits = (repository: Repository, commit: string | undefined, trailers: readonly string[]) => {
  const format = trailers.map((key) => `%(trailers:key=${key},valueonly,separator=%x03)`).join("%x02");
  return (commit === undefined ? Effect.succeed("") : git(repository, [
    "log", "--raw", "--no-abbrev", "--no-renames", "-z", `--format=%x01${format}%x01`, commit,
  ])).pipe(Effect.map((output) => {
    const commits: TrailedCommit[] = [];
    const [, ...parts] = output.split(BETWEEN_COMMITS);
    for (let index = 0; index + 1 < parts.length; index += 2) {
      const fields = parts[index + 1]!.split("\0").map((field) => field.replace(/^\n/, "")).filter(Boolean);
      const blobs = new Map<string, string | undefined>();
      for (let field = 0; field + 1 < fields.length; field += 2) {
        const [, , , blob, status] = fields[field]!.split(" ");
        blobs.set(fields[field + 1]!, status === "D" ? undefined : blob);
      }
      commits.push({
        trailers: parts[index]!.split(BETWEEN_TRAILERS).map((values) => values.split(BETWEEN_VALUES).map((value) => value.trim()).filter(Boolean)),
        blobs,
      });
    }
    return commits;
  }));
};

const isAncestor = (repository: Repository, older: string, newer: string) =>
  git(repository, ["merge-base", "--is-ancestor", older, newer]).pipe(Effect.map(() => true), Effect.catchAll(() => Effect.succeed(false)));

/** Names an import's progress: where it goes, and everything that decides what it brings. */
export interface JobName {
  readonly vault: string;
  readonly job: string;
}
const progressRef = ({ vault, job }: JobName) => `${PROGRESS_REFS}${vault}/${job}`;

/** The commits an interrupted import of the same job left behind, to go on from. */
export const findProgress = (repository: Repository, name: JobName) =>
  Effect.gen(function* () {
    const commit = yield* optional(repository, ["rev-parse", "--verify", "--quiet", progressRef(name)]);
    if (commit === undefined || repository.head === undefined) return commit;
    return (yield* isAncestor(repository, repository.head, commit)) ? commit : undefined;
  });

/**
 * Lets go of what interrupted imports into the same vault left, except `keep`: their mapping may have held less than
 * this one's does.
 */
export const dropProgress = (repository: Repository, name: JobName, keep: string | undefined) =>
  Effect.gen(function* () {
    const refs = (yield* git(repository, ["for-each-ref", "--format=%(refname)", `${PROGRESS_REFS}${name.vault}/`])).split("\n").filter(Boolean);
    for (const ref of refs) if (keep === undefined || ref !== progressRef(name)) yield* git(repository, ["update-ref", "-d", ref]);
  });

/** A path as fast-import reads it. */
const quoted = (file: string) => `"${file.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n")}"`;
const person = ({ name, email }: Person, at: Date) => `${name} <${email}> ${Math.floor(at.getTime() / 1000)} +0000`;

/** Adds commits after `from`, one at a time, to the ref that keeps the progress of a job. */
export class CommitWriter {
  private child: ChildProcess | undefined;
  private problem = "";
  private count = 0;

  constructor(
    private readonly repository: Repository, private readonly name: JobName, private readonly from: string | undefined,
    private readonly gate: Pick<LastGate, "commit">,
  ) {}

  private start(): ChildProcess {
    // Detached, so an interruption from the keyboard ends the import and lets git finish what it was given.
    const child = spawn("git", ["-C", this.repository.root, "fast-import", "--quiet"], { stdio: ["pipe", "ignore", "pipe"], detached: true });
    child.stderr!.on("data", (chunk: Buffer) => { this.problem += String(chunk); });
    child.stdin!.on("error", () => {});
    return child;
  }

  private async write(text: string) {
    this.child ??= this.start();
    if (this.child.exitCode !== null) throw new Error(this.problem.trim() || "git stopped taking commits");
    if (!this.child.stdin!.write(text)) await Promise.race([once(this.child.stdin!, "drain"), once(this.child, "close")]);
  }

  add(unchecked: NewCommit) {
    const commit = this.gate.commit(unchecked);
    const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
    const text = [
      `commit ${progressRef(this.name)}\n`,
      `author ${person(commit.author, commit.at)}\n`,
      `committer ${person(commit.committer, commit.at)}\n`,
      data(commit.message),
      this.count === 0 && this.from !== undefined ? `from ${this.from}\n` : "",
      ...commit.changes.map(({ file, content }) => {
        const target = quoted(this.repository.prefix + file);
        return content === undefined ? `D ${target}\n` : `M 100644 inline ${target}\n${data(content)}`;
      }),
      ++this.count % COMMITS_PER_CHECKPOINT === 0 ? "checkpoint\n" : "",
    ].join("");
    return Effect.tryPromise({ try: () => this.write(text), catch: unfit });
  }

  /** Waits until git has everything. */
  close() {
    return Effect.tryPromise({
      try: async () => {
        if (!this.child) return;
        const closed = this.child.exitCode === null ? once(this.child, "close") : undefined;
        this.child.stdin!.end();
        await closed;
        if (this.child.exitCode !== 0) throw new Error(this.problem.trim() || "git didn't take the commits");
      },
      catch: unfit,
    });
  }
}

/** Moves the branch the import started on, and its files, forward to the finished import. */
export const finish = (repository: Repository, name: JobName) =>
  Effect.gen(function* () {
    const ref = progressRef(name);
    if (!(yield* git(repository, ["for-each-ref", ref]))) return;
    const branch = yield* currentBranch(repository);
    if (branch !== repository.branch) {
      return yield* new RepositoryUnfit({
        message: `The import started on ${repository.branch ?? "a commit by itself"}, and ${branch ?? "a commit by itself"} is checked out now. ` +
          `Everything it brought is kept: go back to ${repository.branch ?? "that commit"} and import again to finish.`,
      });
    }
    yield* git(repository, ["merge", "--quiet", "--ff-only", "--no-overwrite-ignore", ref]).pipe(
      Effect.mapError(({ message }) => new RepositoryUnfit({
        message: `The import is done, but the branch can't move to it: ${message}\nRun "git merge ${ref}" once that's sorted out.`,
      })),
    );
    yield* git(repository, ["update-ref", "-d", ref]);
  });

/** Whether git has a file of the vault already. */
export const isTracked = (repository: Repository, file: string) =>
  git(repository, ["--literal-pathspecs", "ls-files", "--", repository.prefix + file]).pipe(Effect.map(Boolean));

/** Has git overlook a file of the vault in this clone, so `git add` doesn't take it along. */
export const overlook = (repository: Repository, file: string) =>
  Effect.gen(function* () {
    const exclude = path.resolve(repository.root, (yield* git(repository, ["rev-parse", "--git-path", "info/exclude"])).trimEnd());
    const rule = `/${repository.prefix}${file}`.replace(/[\\*?[\]!# ]/g, "\\$&");
    yield* Effect.tryPromise({
      try: async () => {
        const current = await readFile(exclude, "utf8").catch(() => "");
        if (current.split("\n").includes(rule)) return;
        await mkdir(path.dirname(exclude), { recursive: true });
        await appendFile(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}${rule}\n`);
      },
      catch: unfit,
    });
  });
