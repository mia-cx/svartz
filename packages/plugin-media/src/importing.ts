/** Files a wiki importer brings, stored with the site's bindings by whoever runs the site. */
import { ADMIN_ROLE } from "@svartz/auth/server";
import { mediaReference, parseMediaName } from "@svartz/plugins/media";
import { limitsFor, type KindLimits, type RoleLimits } from "./limits";
import { findCopies, findFile } from "./store";
import { fileName, knownBucketId, storeUpload, type MediaStorage } from "./upload";

/** How many files the bucket is asked about at once. */
const AT_ONCE = 10;

/** A site's storage as `svartz import` uses it. */
export interface ImportStorage {
  readonly limits: KindLimits;
  /** Which files need no upload: the bucket has them, or they were taken down. It only reads, since nobody agreed to anything yet. */
  readonly settled: (names: readonly string[]) => Promise<ReadonlySet<string>>;
  readonly store: (file: { readonly hash: string; readonly bytes: Uint8Array<ArrayBuffer>; readonly from: string }) =>
    Promise<{ readonly reference: string; readonly removed?: true } | { readonly refused: string }>;
}

/**
 * Opens `storage` for an importer, which may store what the site's admins may. The files belong to no account: their
 * uploader is `import:` and the wiki's host, which no account's id is. A WebM counts as any video: whatever details it
 * holds, the wiki shows it to everyone already.
 */
export function importStorage(storage: MediaStorage, roleLimits: RoleLimits): ImportStorage {
  const limits = limitsFor([ADMIN_ROLE], roleLimits);
  return {
    limits,
    async settled(names) {
      if (names.length === 0) return new Set();
      const copies = await findCopies(storage.database, await knownBucketId(storage.bucket), names.flatMap((name) => parseMediaName(name)?.hash ?? []));
      const settled = new Set<string>();
      for (let start = 0; start < copies.length; start += AT_ONCE) {
        // The database can list a copy that the bucket lost.
        await Promise.all(copies.slice(start, start + AT_ONCE).map(async ({ hash, removed, key }) => {
          if (removed || (key !== undefined && await storage.bucket.head(key))) settled.add(hash);
        }));
      }
      return new Set(names.filter((name) => settled.has(parseMediaName(name)?.hash ?? "")));
    },
    async store({ hash, bytes, from }) {
      const result = await storeUpload(storage, { hash, bytes: bytes.byteLength, body: new Blob([bytes]).stream(), uploader: `import:${from}`, limits: { ...limits, webm: limits.video } });
      if (result.refused === "removed") {
        // Its reference shows the site's own notice, where the file's address on the wiki would show the file.
        const file = (await findFile(storage.database, hash))!;
        return { reference: mediaReference({ name: fileName(file), size: file.size }), removed: true };
      }
      return result.refused ? { refused: result.message } : { reference: result.media.reference };
    },
  };
}
