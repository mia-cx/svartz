/**
 * Taking a file down, for good or until someone allows it again.
 *
 * `removed_at` on the file's row goes first, in one transaction with its audit entry. From then on every vault answers
 * 410 for it and refuses to store it, whatever its bucket still holds. Deleting the bytes comes after and may fail, or
 * belong to a vault with another bucket, which only that vault can reach. So every takedown is kept, each vault records
 * those its own bucket is clear of, and {@link sweep} deletes what is left whenever the vault answers for uploads.
 */
import { auditIfChanged, type AuditEntry } from "@svartz/auth/server";
import { fileName, objectKey, type MediaStorage } from "./upload";
import { findFile, type StoredFile } from "./store";

/** Files one sweep deletes; the next takes the rest. */
const SWEEP_SIZE = 100;

/** Delete from `vault`'s bucket the files taken down since it was last clear of them, the newest takedown first. */
export async function sweep({ database, bucket }: MediaStorage, vault: string): Promise<void> {
  const { results } = await database.prepare(`SELECT hash, extension, generation FROM media_removals r
      WHERE NOT EXISTS (SELECT 1 FROM media_purges p WHERE p.vault = ? AND p.hash = r.hash AND p.generation = r.generation)
      ORDER BY removed_at DESC LIMIT ?`)
    .bind(vault, SWEEP_SIZE).all<Pick<StoredFile, "hash" | "extension" | "generation">>();
  if (results.length === 0) return;
  // Deleting an object a bucket never had succeeds too, so every vault clears itself of every file.
  await bucket.delete(results.map(objectKey));
  await database.batch(results.map(({ hash, generation }) =>
    database.prepare("INSERT OR IGNORE INTO media_purges (vault, hash, generation) VALUES (?, ?, ?)").bind(vault, hash, generation)));
}

const entry = (actor: AuditEntry["actor"], verb: "remove" | "allow", file: StoredFile, vault: string): AuditEntry =>
  ({ actor, action: `media:file:${verb}`, target: `media:${fileName(file)}`, detail: { vault } });

/**
 * Take the file `hash` down everywhere. Answers `pending` when this vault's bucket still holds its bytes, which a later
 * {@link sweep} deletes, and `missing` for a file the site doesn't know. One taken down already stays as it is.
 */
export async function takeDown(storage: MediaStorage, vault: string, hash: string, actor: AuditEntry["actor"]): Promise<"removed" | "pending" | "missing"> {
  const { database } = storage;
  const file = await findFile(database, hash);
  if (!file) return "missing";
  const now = new Date().toISOString();
  // Each statement lands only when the one before it changed something, so a second takedown changes nothing.
  await database.batch([
    database.prepare("UPDATE media_files SET removed_at = ? WHERE hash = ? AND removed_at IS NULL").bind(now, hash),
    database.prepare(`INSERT INTO media_removals (hash, generation, extension, removed_at)
      SELECT ?1, (SELECT COUNT(*) FROM media_removals WHERE hash = ?1), ?2, ?3 WHERE changes() > 0`).bind(hash, file.extension, now),
    auditIfChanged(database, entry(actor, "remove", file, vault)),
  ]);
  try {
    await sweep(storage, vault);
    return "removed";
  } catch (error) {
    console.error(`[media] took ${fileName(file)} down, but couldn't delete it from vault "${vault}"'s bucket yet`, error);
    return "pending";
  }
}

/**
 * Let a file that was taken down be uploaded again. Its bytes are gone, or soon will be, so its address answers 404 until someone does.
 * Answers `missing` for a file the site doesn't know; one that isn't taken down stays as it is.
 */
export async function allow({ database }: MediaStorage, vault: string, hash: string, actor: AuditEntry["actor"]): Promise<"allowed" | "missing"> {
  const file = await findFile(database, hash);
  if (!file) return "missing";
  await database.batch([
    database.prepare("DELETE FROM media_files WHERE hash = ? AND removed_at IS NOT NULL").bind(hash),
    auditIfChanged(database, entry(actor, "allow", file, vault)),
  ]);
  return "allowed";
}
