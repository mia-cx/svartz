/**
 * Taking a file down, for good or until someone allows it again.
 *
 * `removed_at` on the file's row goes first, in one transaction with its audit entry. From then on every vault answers
 * 410 for it and refuses to store it, whatever its bucket still holds. Deleting the bytes comes after and may fail, or
 * belong to a vault with another bucket, which only that vault can reach. So each vault records the files its own
 * bucket is clear of, and {@link sweep} deletes what is left whenever the vault answers for uploads.
 */
import { auditIfChanged, type AuditEntry } from "@svartz/auth/server";
import { fileName, type MediaStorage } from "./upload";
import { findFile, type StoredFile } from "./store";

/** Files one sweep deletes; the next takes the rest. */
const SWEEP_SIZE = 100;

/** Delete from `vault`'s bucket the files taken down since it was last clear of them, the newest takedown first. */
export async function sweep({ database, bucket }: MediaStorage, vault: string): Promise<void> {
  const { results } = await database.prepare(`SELECT hash, extension, removed_at FROM media_files f WHERE removed_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM media_purges p WHERE p.hash = f.hash AND p.vault = ? AND p.removed_at = f.removed_at)
      ORDER BY removed_at DESC LIMIT ?`)
    .bind(vault, SWEEP_SIZE).all<Pick<StoredFile, "hash" | "extension"> & { removed_at: string }>();
  if (results.length === 0) return;
  // Deleting an object a bucket never had succeeds too, so every vault clears itself of every file.
  await bucket.delete(results.map(fileName));
  await database.batch(results.map(({ hash, removed_at }) =>
    database.prepare("INSERT OR REPLACE INTO media_purges (hash, vault, removed_at) VALUES (?, ?, ?)").bind(hash, vault, removed_at)));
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
  await database.batch([
    database.prepare("UPDATE media_files SET removed_at = ? WHERE hash = ? AND removed_at IS NULL").bind(new Date().toISOString(), hash),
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
 * Let a file that was taken down be uploaded again. Its bytes are gone, so its address answers 404 until someone does.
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
