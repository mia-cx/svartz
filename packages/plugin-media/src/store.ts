/**
 * What the site knows about each stored file, in D1, in the database auth keeps accounts in: a file is served only
 * while its row here says so, whatever R2 holds. The plugin owns its schema and {@link migrate} brings the database up
 * to date on first use. Every table starts with `media_`.
 */
import type { MediaExtension, MediaReference } from "@svartz/plugins/media";

/** The slice of Cloudflare's `D1Database` this store uses. */
export interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<Array<{ results: unknown[] }>>;
}

export interface Statement {
  bind(...values: unknown[]): Statement;
  all<Row = Record<string, unknown>>(): Promise<{ results: Row[] }>;
  run(): Promise<unknown>;
}

/** A stored file. */
export interface StoredFile {
  readonly hash: string;
  readonly extension: MediaExtension;
  readonly bytes: number;
  /** An image's size in pixels, as a browser shows it. */
  readonly size?: MediaReference["size"];
  /** Whether it was taken down: its address then answers 410, and the same file can't be uploaded again. */
  readonly removed: boolean;
  /** How many times the file had been taken down when it was stored, which its key in R2 carries. */
  readonly generation: number;
}

const MIGRATIONS_TABLE = "media_migrations";

/**
 * Each entry is one schema version, applied in order and recorded in {@link MIGRATIONS_TABLE}. Append new versions;
 * never edit an applied one. Racing first requests may apply a version twice, so every statement must be safe to rerun.
 */
const MIGRATIONS: readonly (readonly string[])[] = [
  [
    // `removed_at` is set when a file is taken down. The row stays, so its address answers 410 and its hash stays refused.
    `CREATE TABLE IF NOT EXISTS media_files (
      hash TEXT PRIMARY KEY,
      extension TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      width INTEGER,
      height INTEGER,
      uploader_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      removed_at TEXT
    )`,
    // Uploads per account per clock hour, for {@link spendUpload}; `window_start` leads so sweeping past hours is a range.
    `CREATE TABLE IF NOT EXISTS media_upload_counts (
      window_start INTEGER NOT NULL,
      account_id TEXT NOT NULL,
      uploads INTEGER NOT NULL,
      PRIMARY KEY (window_start, account_id)
    )`,
  ],
  [
    // Every takedown, in order for each file. They outlive the ban, so a file allowed again can't cancel a deletion a
    // vault still owes, and each upload after one gets a storage key of its own.
    `CREATE TABLE IF NOT EXISTS media_removals (
      hash TEXT NOT NULL,
      generation INTEGER NOT NULL,
      extension TEXT NOT NULL,
      removed_at TEXT NOT NULL,
      PRIMARY KEY (hash, generation)
    )`,
    // The takedowns each vault's bucket is clear of.
    `CREATE TABLE IF NOT EXISTS media_purges (
      vault TEXT NOT NULL,
      hash TEXT NOT NULL,
      generation INTEGER NOT NULL,
      PRIMARY KEY (vault, hash, generation)
    )`,
  ],
];

const migrated = new WeakMap<Database, Promise<void>>();

/** Apply every schema version `db` lacks, once per binding per isolate. A failed attempt is retried next time. */
export function migrate(db: Database): Promise<void> {
  let ready = migrated.get(db);
  if (!ready) {
    ready = applyMigrations(db);
    ready.catch(() => migrated.delete(db));
    migrated.set(db, ready);
  }
  return ready;
}

async function applyMigrations(db: Database): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`).run();
  const { results } = await db.prepare(`SELECT version FROM ${MIGRATIONS_TABLE}`).all<{ version: number }>();
  const applied = new Set(results.map(({ version }) => version));
  for (const [index, statements] of MIGRATIONS.entries()) {
    const version = index + 1;
    if (applied.has(version)) continue;
    // One batch is one transaction: a version applies whole or not at all.
    await db.batch([
      ...statements.map((statement) => db.prepare(statement)),
      db.prepare(`INSERT OR IGNORE INTO ${MIGRATIONS_TABLE} (version, applied_at) VALUES (?, ?)`).bind(version, new Date().toISOString()),
    ]);
  }
}

const HOUR_MS = 3_600_000;
const MS_PER_SECOND = 1000;

/**
 * Spend one of `account`'s `limit` uploads in the current clock hour, or answer the seconds until that hour ends when
 * none are left. One upsert counts and stops at `limit`, so parallel uploads can't overspend. Past hours are swept in
 * the same batch.
 */
export async function spendUpload(db: Database, account: string, limit: number): Promise<number | undefined> {
  const now = Date.now();
  const windowStart = now - now % HOUR_MS;
  const [, spent] = await db.batch([
    db.prepare("DELETE FROM media_upload_counts WHERE window_start < ?").bind(windowStart),
    // An exhausted row fails the update's WHERE, so RETURNING answers nothing.
    db.prepare(`INSERT INTO media_upload_counts (window_start, account_id, uploads) VALUES (?1, ?2, 1)
      ON CONFLICT (window_start, account_id) DO UPDATE SET uploads = uploads + 1 WHERE uploads < ?3
      RETURNING uploads`).bind(windowStart, account, limit),
  ]);
  return spent!.results.length > 0 ? undefined : Math.ceil((windowStart + HOUR_MS - now) / MS_PER_SECOND);
}

/** SQL for how many times file `f` was taken down before the copy its row is about, which a takedown under way isn't. */
const GENERATION = "(SELECT COUNT(*) FROM media_removals r WHERE r.hash = f.hash) - (f.removed_at IS NOT NULL)";

/** How many times the file with this SHA-256 was taken down: the generation a new upload of it belongs to. */
export async function nextGeneration(db: Database, hash: string): Promise<number> {
  const { results } = await db.prepare("SELECT COUNT(*) AS taken FROM media_removals WHERE hash = ?").bind(hash).all<{ taken: number }>();
  return results[0]!.taken;
}

/** The file with this SHA-256, taken down or not. */
export async function findFile(db: Database, hash: string): Promise<StoredFile | undefined> {
  const { results: [row] } = await db.prepare(`SELECT extension, bytes, width, height, removed_at, ${GENERATION} AS generation FROM media_files f WHERE hash = ?`).bind(hash)
    .all<{ extension: MediaExtension; bytes: number; width: number | null; height: number | null; removed_at: string | null; generation: number }>();
  if (!row) return undefined;
  const { extension, bytes, width, height, removed_at, generation } = row;
  return { hash, extension, bytes, ...width !== null && height !== null && { size: { width, height } }, removed: removed_at !== null, generation };
}

/** What a moderator is told about a file. */
export interface FileDetails extends StoredFile {
  /** The id of the account that uploaded it. */
  readonly uploader: string;
  /** Whether it was taken down but `vault`'s bucket still holds its bytes. */
  readonly pending: boolean;
}

/** The files with these SHA-256s that the site knows, by hash, in one query. `vault` is the one asking. */
export async function findFiles(db: Database, hashes: readonly string[], vault: string): Promise<Map<string, FileDetails>> {
  const { results } = await db.prepare(`SELECT hash, extension, bytes, uploader_id, removed_at, ${GENERATION} AS generation, removed_at IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM media_purges p WHERE p.vault = ? AND p.hash = f.hash AND p.generation = ${GENERATION}) AS pending
      FROM media_files f WHERE hash IN (SELECT value FROM json_each(?))`).bind(vault, JSON.stringify(hashes))
    .all<{ hash: string; extension: MediaExtension; bytes: number; uploader_id: string; removed_at: string | null; generation: number; pending: number }>();
  return new Map(results.map(({ hash, extension, bytes, uploader_id, removed_at, generation, pending }) =>
    [hash, { hash, extension, bytes, uploader: uploader_id, removed: removed_at !== null, generation, pending: pending === 1 }]));
}

/** Record that no bucket is known to be clear of this copy of a taken-down file, so every vault deletes it again. */
export async function forgetPurges(db: Database, { hash, generation }: Pick<StoredFile, "hash" | "generation">): Promise<void> {
  await db.prepare("DELETE FROM media_purges WHERE hash = ? AND generation = ?").bind(hash, generation).run();
}

/**
 * Record a file whose bytes are in R2. Answers whether this call recorded it: a file has one row, whoever sends it
 * again. A file taken down since its upload began isn't recorded, even once allowed: these bytes are the old copy's.
 */
export async function recordFile(db: Database, file: Omit<StoredFile, "removed">, uploader: string): Promise<boolean> {
  const { results } = await db.prepare(`INSERT INTO media_files (hash, extension, bytes, width, height, uploader_id, created_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE (SELECT COUNT(*) FROM media_removals WHERE hash = ?1) = ?8 ON CONFLICT (hash) DO NOTHING RETURNING hash`)
    .bind(file.hash, file.extension, file.bytes, file.size?.width ?? null, file.size?.height ?? null, uploader, new Date().toISOString(), file.generation)
    .all();
  return results.length > 0;
}
