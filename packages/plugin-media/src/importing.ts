/** Files a wiki importer brings, stored with the site's bindings by whoever runs the site. */
import { ADMIN_ROLE } from "@svartz/auth/server";
import { parseMediaName } from "@svartz/plugins/media";
import { limitsFor, type KindLimits, type RoleLimits } from "./limits";
import { findSettled, migrate } from "./store";
import { bucketId, storeUpload, type MediaStorage } from "./upload";

/** A site's storage as `svartz import` uses it. */
export interface ImportStorage {
  readonly limits: KindLimits;
  readonly settled: (names: readonly string[]) => Promise<ReadonlySet<string>>;
  readonly store: (file: { readonly hash: string; readonly bytes: Uint8Array<ArrayBuffer>; readonly from: string }) =>
    Promise<{ readonly reference: string } | { readonly refused: string }>;
}

/**
 * Opens `storage` for an importer, which may store what the site's admins may. The files belong to no account: their
 * uploader is `import:` and the wiki's host, which no account's id is.
 */
export function importStorage(storage: MediaStorage, roleLimits: RoleLimits): ImportStorage {
  const limits = limitsFor([ADMIN_ROLE], roleLimits);
  return {
    limits,
    async settled(names) {
      if (names.length === 0) return new Set();
      await migrate(storage.database);
      const hashes = await findSettled(storage.database, await bucketId(storage.bucket), names.flatMap((name) => parseMediaName(name)?.hash ?? []));
      return new Set(names.filter((name) => hashes.has(parseMediaName(name)?.hash ?? "")));
    },
    async store({ hash, bytes, from }) {
      const result = await storeUpload(storage, { hash, bytes: bytes.byteLength, body: new Blob([bytes]).stream(), uploader: `import:${from}`, limits });
      return result.refused ? { refused: result.message } : { reference: result.media.reference };
    },
  };
}
