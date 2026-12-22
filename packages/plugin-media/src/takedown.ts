/**
 * Taking a file down, for good or until someone allows it again.
 *
 * One transaction marks the file removed, queues every bucket's copy for deletion and writes the audit entry. From then
 * on every vault answers 410 for it and refuses to store it, whatever R2 still holds. Deleting the bytes comes after
 * and may fail, or be another Worker's to do: {@link sweep} deletes what is left, whenever a site answers for uploads.
 */
import { auditIfChanged, type AuditEntry } from "@svartz/auth/server";
import { bucketId, fileName, type Bucket } from "./upload";
import { dueDeletions, findFiles, forgetDeletions, isDeletionDue, releaseCopies, type Database, type FileDetails } from "./store";

/** Copies one sweep deletes from each bucket; the next takes the rest. */
const SWEEP_SIZE = 100;

/**
 * Delete the copies due by `now` from `buckets`, the latest takedown's first. Each bucket has its own share, so one that
 * keeps failing holds up no other, and what waits in a bucket out of reach is left to the Worker that binds it. Throws
 * when a bucket refuses, after trying the others.
 */
export async function sweep(database: Database, buckets: readonly Bucket[], now = Date.now()): Promise<void> {
  const swept = await Promise.allSettled(buckets.map(async (bucket) => {
    const keys = await dueDeletions(database, await bucketId(bucket), now, SWEEP_SIZE);
    if (keys.length === 0) return;
    await bucket.delete(keys);
    await forgetDeletions(database, keys);
  }));
  for (const result of swept) if (result.status === "rejected") throw result.reason;
}

const entry = (actor: AuditEntry["actor"], verb: "remove" | "allow", file: FileDetails, vault: string): AuditEntry =>
  ({ actor, action: `media:file:${verb}`, target: `media:${fileName(file)}`, detail: { vault } });

/**
 * Take the file `hash` down everywhere. Answers `pending` when a bucket still holds its bytes, which a later
 * {@link sweep} deletes, and `missing` for a file the site doesn't know. One taken down already stays as it is.
 */
export async function takeDown(database: Database, buckets: readonly Bucket[], vault: string, hash: string, actor: AuditEntry["actor"]): Promise<"removed" | "pending" | "missing"> {
  const file = (await findFiles(database, [hash])).get(hash);
  if (!file) return "missing";
  await database.batch([
    database.prepare("UPDATE media_files SET removed_at = ? WHERE hash = ? AND removed_at IS NULL").bind(new Date().toISOString(), hash),
    auditIfChanged(database, entry(actor, "remove", file, vault)),
    ...releaseCopies(database, hash),
  ]);
  await sweep(database, buckets).catch((error: unknown) => console.error(`[media] took ${fileName(file)} down, but couldn't delete every copy yet`, error));
  return await isDeletionDue(database, hash) ? "pending" : "removed";
}

/**
 * Let a file that was taken down be uploaded again. Its address answers 404 until someone does: its copies are gone, or
 * queued to go. Answers `missing` for a file the site doesn't know; one that isn't taken down stays as it is.
 */
export async function allow(database: Database, vault: string, hash: string, actor: AuditEntry["actor"]): Promise<"allowed" | "missing"> {
  const file = (await findFiles(database, [hash])).get(hash);
  if (!file) return "missing";
  await database.batch([
    database.prepare("DELETE FROM media_files WHERE hash = ? AND removed_at IS NOT NULL").bind(hash),
    auditIfChanged(database, entry(actor, "allow", file, vault)),
  ]);
  return "allowed";
}
