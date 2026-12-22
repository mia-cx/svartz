/**
 * What the site knows about each stored file, in D1, in the database auth keeps accounts in: a file is served only
 * while its rows here say so, whatever R2 holds.
 *
 * Each upload writes its bytes under a key no other upload ever uses. A key is always in one of two tables:
 * `media_copies`, when it's the one its bucket serves a file from, or `media_deletions`, when it's to be deleted, which
 * is where it starts. It moves between them in one transaction with whatever moved it. So a deletion can't reach a copy
 * that is or will be served, however uploads, takedowns and deletions overlap, and nothing written is ever forgotten. The plugin owns its schema and {@link migrate} brings the database up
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
  /** The key of the copy each bucket serves, by the bucket's id. */
  readonly copies: ReadonlyMap<string, string>;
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
    // The copy of each file each bucket serves. A bucket goes by the id it holds itself (`bucketId`), since Workers that
    // share these tables may bind different buckets under one name. The hash leads its key: every request looks a file up by it.
    `CREATE TABLE IF NOT EXISTS media_copies (
      bucket TEXT NOT NULL,
      hash TEXT NOT NULL,
      key TEXT NOT NULL UNIQUE,
      PRIMARY KEY (hash, bucket)
    )`,
    // Keys to delete from their bucket once `due_at`, in milliseconds, has passed.
    `CREATE TABLE IF NOT EXISTS media_deletions (
      key TEXT PRIMARY KEY,
      bucket TEXT NOT NULL,
      hash TEXT NOT NULL,
      due_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS media_deletions_due ON media_deletions (bucket, due_at)`,
    `CREATE INDEX IF NOT EXISTS media_deletions_by_hash ON media_deletions (hash)`,
  ],
  // For {@link filesBy}: an account's files in the order it lists them, without reading anyone else's.
  ["CREATE INDEX IF NOT EXISTS media_files_by_uploader ON media_files (uploader_id, created_at, hash)"],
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

/** The file with this SHA-256, taken down or not. */
export async function findFile(db: Database, hash: string): Promise<StoredFile | undefined> {
  const { results: [row] } = await db.prepare(`SELECT extension, bytes, width, height, removed_at,
      (SELECT json_group_object(bucket, key) FROM media_copies c WHERE c.hash = f.hash) AS copies FROM media_files f WHERE hash = ?`).bind(hash)
    .all<{ extension: MediaExtension; bytes: number; width: number | null; height: number | null; removed_at: string | null; copies: string }>();
  if (!row) return undefined;
  const { extension, bytes, width, height, removed_at, copies } = row;
  return {
    hash, extension, bytes, ...width !== null && height !== null && { size: { width, height } }, removed: removed_at !== null,
    copies: new Map(Object.entries(JSON.parse(copies) as Record<string, string>)),
  };
}

/**
 * What the site has of the files with these SHA-256s: whether each was taken down, and the key bucket `bucket` serves it
 * from. It only reads, so a database without this store's tables has nothing.
 */
export async function findCopies(db: Database, bucket: string | undefined, hashes: readonly string[]): Promise<{ hash: string; removed: boolean; key?: string }[]> {
  const { results: tables } = await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'media_copies'").all();
  if (tables.length === 0) return [];
  const { results } = await db.prepare(`SELECT f.hash, f.removed_at IS NOT NULL AS removed, c.key FROM media_files f
      LEFT JOIN media_copies c ON c.hash = f.hash AND c.bucket = ?1 WHERE f.hash IN (SELECT value FROM json_each(?2))`).bind(bucket ?? "", JSON.stringify(hashes))
    .all<{ hash: string; removed: number; key: string | null }>();
  return results.map(({ hash, removed, key }) => ({ hash, removed: removed === 1, ...key !== null && { key } }));
}

/** What a moderator is told about a file. */
export interface FileDetails extends Omit<StoredFile, "copies" | "size"> {
  /** The id of the account that uploaded it. */
  readonly uploader: string;
  /** When the site first got it, as an ISO time. */
  readonly uploadedAt: string;
  /** Whether it was taken down but some bucket still holds its bytes. */
  readonly pending: boolean;
  /** The ids of the buckets that serve it. */
  readonly buckets: readonly string[];
}

/** SQL true when a copy of the file with hash `f.hash` is due to be deleted, given the time as parameter 1. */
const DUE = "EXISTS (SELECT 1 FROM media_deletions d WHERE d.hash = f.hash AND d.due_at <= ?1)";

/** SQL for the {@link FileDetails} of the files `f`, given the time as parameter 1. */
const DETAILS = `SELECT hash, extension, bytes, uploader_id, created_at, removed_at, removed_at IS NOT NULL AND ${DUE} AS pending,
  (SELECT json_group_array(bucket) FROM media_copies c WHERE c.hash = f.hash) AS buckets FROM media_files f`;

interface DetailsRow {
  readonly hash: string;
  readonly extension: MediaExtension;
  readonly bytes: number;
  readonly uploader_id: string;
  readonly created_at: string;
  readonly removed_at: string | null;
  readonly pending: number;
  readonly buckets: string;
}

const detailsOf = ({ hash, extension, bytes, uploader_id, created_at, removed_at, pending, buckets }: DetailsRow): FileDetails =>
  ({ hash, extension, bytes, uploader: uploader_id, uploadedAt: created_at, removed: removed_at !== null, pending: pending === 1, buckets: JSON.parse(buckets) as string[] });

/** The files with these SHA-256s that the site knows, by hash, in one query. */
export async function findFiles(db: Database, hashes: readonly string[]): Promise<Map<string, FileDetails>> {
  const { results } = await db.prepare(`${DETAILS} WHERE hash IN (SELECT value FROM json_each(?2))`).bind(Date.now(), JSON.stringify(hashes)).all<DetailsRow>();
  return new Map(results.map((row) => [row.hash, detailsOf(row)]));
}

/** Up to `limit` files `uploader` was the first to upload, taken down ones included, the newest first, after the file `after` in that order. */
export async function filesBy(db: Database, uploader: string, limit: number, after?: Pick<FileDetails, "uploadedAt" | "hash">): Promise<FileDetails[]> {
  const { results } = await db.prepare(`${DETAILS} WHERE uploader_id = ?2 ${after ? "AND (created_at, hash) < (?4, ?5)" : ""} ORDER BY created_at DESC, hash DESC LIMIT ?3`)
    .bind(Date.now(), uploader, limit, ...after ? [after.uploadedAt, after.hash] : []).all<DetailsRow>();
  return results.map(detailsOf);
}

/** A copy an upload is about to write, or has. */
export interface Copy {
  readonly key: string;
  /** The id of the bucket it's in. */
  readonly bucket: string;
  readonly hash: string;
}

/** Far longer than any upload takes: a key still unclaimed by then is from one that died. */
const CLAIM_WITHIN_MS = 24 * HOUR_MS;

/** Queue `copy` for deletion before anything is written under its key, in case the upload never gets to claim it. */
export async function reserveCopy(db: Database, { key, bucket, hash }: Copy): Promise<void> {
  await db.prepare("INSERT INTO media_deletions (key, bucket, hash, due_at) VALUES (?, ?, ?, ?)").bind(key, bucket, hash, Date.now() + CLAIM_WITHIN_MS).run();
}

/**
 * Make `copy`, whose bytes are in R2, the one its bucket serves `file` from. It fails, answering `undefined`, when the
 * file is taken down, or the bucket already serves another copy than `lost`, the one found missing from it, which it
 * then replaces and queues for deletion. Otherwise answers whether the site first learned of the file by this.
 */
export async function claimCopy(db: Database, copy: Copy, file: Omit<StoredFile, "removed" | "copies" | "hash">, uploader: string, lost: string | undefined): Promise<{ created: boolean } | undefined> {
  const reserved = "EXISTS (SELECT 1 FROM media_deletions WHERE key = ?1)";
  const claimable = `${reserved} AND EXISTS (SELECT 1 FROM media_files WHERE hash = ?3 AND removed_at IS NULL)`;
  const [added, , claimed] = await db.batch([
    db.prepare(`INSERT INTO media_files (hash, extension, bytes, width, height, uploader_id, created_at)
      SELECT ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ${reserved} ON CONFLICT (hash) DO NOTHING RETURNING hash`)
      .bind(copy.key, copy.hash, file.extension, file.bytes, file.size?.width ?? null, file.size?.height ?? null, uploader, new Date().toISOString()),
    // On the same terms as the claim below, which takes this key's place.
    db.prepare(`INSERT INTO media_deletions (key, bucket, hash, due_at)
      SELECT key, bucket, hash, ?5 FROM media_copies WHERE bucket = ?2 AND hash = ?3 AND key = ?4 AND ${claimable}`)
      .bind(copy.key, copy.bucket, copy.hash, lost ?? null, Date.now()),
    db.prepare(`INSERT INTO media_copies (bucket, hash, key) SELECT ?2, ?3, ?1 WHERE ${claimable}
      ON CONFLICT (bucket, hash) DO UPDATE SET key = excluded.key WHERE key = ?4 RETURNING key`)
      .bind(copy.key, copy.bucket, copy.hash, lost ?? null),
    db.prepare("DELETE FROM media_deletions WHERE key = ?1 AND EXISTS (SELECT 1 FROM media_copies WHERE key = ?1)").bind(copy.key),
  ]);
  return claimed!.results.length > 0 ? { created: added!.results.length > 0 } : undefined;
}

/** Queue `copy`, which its upload couldn't claim, for deletion now. */
export async function abandonCopy(db: Database, { key, bucket, hash }: Copy): Promise<void> {
  await db.prepare("INSERT OR REPLACE INTO media_deletions (key, bucket, hash, due_at) VALUES (?, ?, ?, ?)").bind(key, bucket, hash, Date.now()).run();
}

/** The keys of up to `limit` copies in bucket `bucket` due to be deleted by `now`, the latest first. */
export async function dueDeletions(db: Database, bucket: string, now: number, limit: number): Promise<string[]> {
  const { results } = await db.prepare("SELECT key FROM media_deletions WHERE bucket = ? AND due_at <= ? ORDER BY due_at DESC LIMIT ?").bind(bucket, now, limit).all<{ key: string }>();
  return results.map(({ key }) => key);
}

/** Whether a copy of any of the files with these hashes is still to be deleted. */
export async function isDeletionDue(db: Database, hashes: readonly string[]): Promise<boolean> {
  const { results } = await db.prepare("SELECT 1 FROM media_deletions WHERE hash IN (SELECT value FROM json_each(?)) AND due_at <= ? LIMIT 1").bind(JSON.stringify(hashes), Date.now()).all();
  return results.length > 0;
}

/** Take `keys`, which their bucket no longer holds, off the queue. */
export async function forgetDeletions(db: Database, keys: readonly string[]): Promise<void> {
  await db.prepare("DELETE FROM media_deletions WHERE key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(keys)).run();
}

/** The statements that queue every copy of the files with these hashes for deletion, for the batch that takes them down. */
export const releaseCopies = (db: Database, hashes: readonly string[]): Statement[] => [
  db.prepare("INSERT INTO media_deletions (key, bucket, hash, due_at) SELECT key, bucket, hash, ?2 FROM media_copies WHERE hash IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(hashes), Date.now()),
  db.prepare("DELETE FROM media_copies WHERE hash IN (SELECT value FROM json_each(?))").bind(JSON.stringify(hashes)),
];
