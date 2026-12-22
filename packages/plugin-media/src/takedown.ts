/**
 * Taking a file down, for good or until someone allows it again.
 *
 * One transaction marks the file removed, queues every bucket's copy for deletion and writes the audit entry. From then
 * on every vault answers 410 for it and refuses to store it, whatever R2 still holds. Deleting the bytes comes after
 * and may fail: {@link sweep} deletes what is left, whenever the site answers for uploads.
 */
import { auditIfChanged, type AuditEntry } from "@svartz/auth/server";
import { fileName, type Bucket } from "./upload";
import { dueDeletions, findFiles, forgetDeletions, isDeletionDue, releaseCopies, type Database, type FileDetails } from "./store";

/** Copies one sweep deletes; the next takes the rest. */
const SWEEP_SIZE = 100;

/** The site's R2 buckets by their binding's name: a Worker's env. Anything else in it is never named by a copy. */
export type Buckets = Readonly<Record<string, unknown>>;

/**
 * Delete the copies due by `now` from whichever buckets hold them, the latest takedown's first. One in a bucket the
 * site no longer binds stays queued. Throws when a bucket refuses, after trying the others.
 */
export async function sweep(database: Database, buckets: Buckets, now = Date.now()): Promise<void> {
  const byBucket = new Map<string, string[]>();
  for (const { key, bucket } of await dueDeletions(database, now, SWEEP_SIZE)) byBucket.set(bucket, [...byBucket.get(bucket) ?? [], key]);
  const swept = await Promise.allSettled([...byBucket].map(async ([name, keys]) => {
    const bucket = buckets[name] as Bucket | undefined;
    if (!bucket) return;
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
export async function takeDown(database: Database, buckets: Buckets, vault: string, hash: string, actor: AuditEntry["actor"]): Promise<"removed" | "pending" | "missing"> {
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
