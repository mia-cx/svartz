import { Data } from "effect";

/** The address doesn't lead to a MediaWiki API this importer can read. */
export class WikiNotFound extends Data.TaggedError("WikiNotFound")<{
  readonly address: string;
  readonly message: string;
}> {}

/** The wiki answered a request with an error, or not at all, after every retry. */
export class WikiRequestFailed extends Data.TaggedError("WikiRequestFailed")<{
  readonly url: string;
  /** The HTTP status, when the wiki answered at all. */
  readonly status?: number;
  readonly message: string;
}> {}

/** An article's HTML has something in it the converter can't handle. */
export class ConversionFailed extends Data.TaggedError("ConversionFailed")<{
  readonly message: string;
}> {}

/** The mapping file can't be read, or names pages the wiki doesn't have. */
export class MappingInvalid extends Data.TaggedError("MappingInvalid")<{
  readonly message: string;
}> {}

/** A file of the vault couldn't be read or written. */
export class VaultWriteFailed extends Data.TaggedError("VaultWriteFailed")<{
  readonly path: string;
  /** What the file system calls the problem, such as `ENOSPC`. */
  readonly code?: string;
  readonly message: string;
}> {}

/** There's no git repository to put the history in, or it isn't ready for it. */
export class RepositoryUnfit extends Data.TaggedError("RepositoryUnfit")<{
  readonly message: string;
}> {}

/** The site's file storage didn't answer, or refused the importer altogether. */
export class StorageFailed extends Data.TaggedError("StorageFailed")<{
  readonly message: string;
}> {}

export type ImportError = StorageFailed | WikiNotFound | WikiRequestFailed | MappingInvalid | VaultWriteFailed | RepositoryUnfit;
