/**
 * `@svartz/import-mediawiki`: turns a MediaWiki wiki into a Svartz vault. `svartz import` is its command.
 */
import { Effect, Either } from "effect";
import { importWikiEffect, type ImportOptions, type ImportResult } from "./import";

export type { Licence } from "./client";
export { MappingInvalid, StorageFailed, VaultWriteFailed, WikiNotFound, WikiRequestFailed, type ImportError } from "./errors";
export type { HistoryCounts } from "./report";
export type { FileOffer, FileStorage, NewFile, StayingFile } from "./file-moves";
export { importWikiEffect, type ImportOffer, type ImportOptions, type ImportResult } from "./import";

/**
 * Imports a wiki's current articles as notes, with a private report of what needs a look and a note that credits the
 * wiki. Resolves to undefined when `accept` turns the import down. A file that exists is never overwritten, except the
 * report.
 */
export const importWiki = async (options: ImportOptions): Promise<ImportResult | undefined> => {
  const result = await Effect.runPromise(importWikiEffect(options).pipe(Effect.either));
  if (Either.isLeft(result)) throw result.left;
  return result.right;
};
