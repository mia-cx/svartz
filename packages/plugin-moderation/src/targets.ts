/**
 * What a report can be about, checked against this vault before it's stored. Pages, comments, accounts and uploaded
 * files must exist now, and a comment must be on a published page. Commits and submissions live on GitHub, which this plugin doesn't
 * call: they need the submissions plugin on the vault and a well-formed SHA or number, and nothing checks that the
 * repository holds them. The owning plugin checks the rest when a
 * moderator acts: closing a submission refuses a pull request that isn't one.
 */
import { findProfile } from "@svartz/auth/server";
import type { ServerContext } from "@svartz/core";
import { findComment } from "@svartz/plugin-annotations/server";
import { TARGET_KINDS, type TargetKind } from "./api";
import type { NoticeList } from "./notices-panel";
import type { Target } from "./store";

/** What the build tells the server about the vault. */
export interface BuildData {
  /** Every published page, by slug: its title and its URL below the deployment base. */
  readonly pages: Readonly<Record<string, { readonly title: string; readonly href: string }>>;
  /** The annotations plugin, when the vault has it: the D1 binding its comments are in. */
  readonly annotations?: { readonly database: string };
  /**
   * The submissions plugin, when the vault has it: the repository edits go to, as `owner/name`, and with sync on, where
   * it records the vault's saves, which say which pull requests are this vault's to close, and the content branch when
   * the config names one.
   */
  readonly submissions?: { readonly repo: string; readonly records?: { readonly database: string; readonly root: string; readonly branch?: string } };
  /**
   * The history plugin, when the vault has it: the slug of each published Markdown page by its vault path, the pages a
   * reported commit's Revert can reach.
   */
  readonly history?: { readonly paths: Readonly<Record<string, string>> };
  /** The lists of pages that carry each of the theme's notices, when it has any. */
  readonly notices?: readonly NoticeList[];
  /** Set when the vault has the media plugin, which tells the server about its files as {@link Uploads}. */
  readonly media?: true;
  /** Set when another vault of the site has it too: they share their files' records, so removing a file reaches both. */
  readonly sharesMedia?: true;
}

/** An uploaded file, as the media plugin tells it. */
export interface UploadedFile {
  readonly kind: "image" | "video" | "file";
  /** The id of the account that uploaded it. */
  readonly uploader: string;
  /** When the site first got it, as an ISO time. */
  readonly uploadedAt: string;
  /** Whether a moderator took it down. */
  readonly removed: boolean;
  /** Whether it was taken down but its stored copy isn't deleted yet. */
  readonly pending: boolean;
  /** The slugs of the published pages that show it. */
  readonly pages: readonly string[];
}

/** One of an account's uploads. */
export interface AccountUpload extends UploadedFile {
  /** Whether only other vaults store it, so it can't be shown here. */
  readonly elsewhere: boolean;
}

/**
 * What the media plugin provides, stated here rather than imported: moderation works on vaults without that plugin, so
 * it doesn't depend on its package.
 */
export interface Uploads {
  /** The files with these names that the site knows, by name, in one database call. */
  files(context: ServerContext, names: readonly string[]): Promise<ReadonlyMap<string, UploadedFile>>;
  /**
   * The first `limit` files, by name, the account with id `uploader` was the first to upload, removed ones included,
   * newest first, in one database call. `next`, when older ones follow, is the `after` that asks for them. Answers
   * `undefined` for an `after` it never gave.
   */
  uploadsOf(context: ServerContext, uploader: string, limit: number, after?: string): Promise<{ readonly files: ReadonlyMap<string, AccountUpload>; readonly next?: string } | undefined>;
}

/** What the vault's media plugin provides. Throws when it provides nothing. */
async function uploadsFrom(context: ServerContext): Promise<Uploads> {
  const uploads = await context.provided<Uploads>("media");
  if (!uploads) throw new Error("[svartz:moderation] the media plugin provides no files");
  return uploads;
}

/** The files `names` name, read through the vault's media plugin. Throws when it can't tell. */
export async function uploadedFiles(context: ServerContext, names: readonly string[]): Promise<ReadonlyMap<string, UploadedFile>> {
  return names.length === 0 ? new Map() : (await uploadsFrom(context)).files(context, names);
}

/** A page of what an account uploaded, as {@link Uploads.uploadsOf} answers it. Throws when it can't tell. */
export const accountUploads = async (context: ServerContext, uploader: string, limit: number, after?: string) =>
  (await uploadsFrom(context)).uploadsOf(context, uploader, limit, after);

/** Why a target can't be reported, as the route answers it. */
export interface Refusal {
  readonly status: number;
  readonly error: string;
  readonly message: string;
}

/** Longest target id accepted; page slugs are far shorter. */
const MAX_ID_LENGTH = 1024;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const PULL_NUMBER = /^[1-9]\d{0,9}$/;

/**
 * Published page `slug`, or `undefined`. Own entries only: `pages` is a plain object, so `constructor`, `toString` and
 * `__proto__` would otherwise name a page.
 */
export const publishedPage = (data: BuildData, slug: string) => Object.hasOwn(data.pages, slug) ? data.pages[slug] : undefined;

const refuse = (status: number, error: string, message: string): Refusal => ({ status, error, message });
const isKind = (value: unknown): value is TargetKind => TARGET_KINDS.includes(value as TargetKind);

/** `input` as a target of this vault that exists, or why it can't be reported. An account is stored under its current handle. */
export async function checkTarget(input: unknown, context: ServerContext, data: BuildData): Promise<Target | Refusal> {
  const { kind, id } = (typeof input === "object" && input !== null ? input : {}) as { kind?: unknown; id?: unknown };
  if (!isKind(kind) || typeof id !== "string" || id === "" || id.length > MAX_ID_LENGTH) {
    return refuse(400, "invalid_target", "Say what you're reporting as { kind, id }.");
  }
  switch (kind) {
    case "page":
      return publishedPage(data, id) ? { kind, id } : refuse(404, "not_found", "This page isn't on the site.");
    case "annotation": {
      if (!data.annotations) return refuse(400, "invalid_target", "This site has no comments to report.");
      const comment = await findComment(context.env, data.annotations.database, context.vault.id, id);
      // Only a comment readers can see: on a page the build publishes unprotected, and not hidden.
      return comment && !comment.hidden && publishedPage(data, comment.page) ? { kind, id } : refuse(404, "not_found", "This comment has been deleted.");
    }
    case "account": {
      const profile = await findProfile(id, context.env);
      return profile ? { kind, id: profile.handle } : refuse(404, "not_found", "No account has this handle.");
    }
    case "media": {
      if (!data.media) return refuse(400, "invalid_target", "This site has no uploads to report.");
      const file = (await uploadedFiles(context, [id])).get(id);
      if (!file) return refuse(404, "not_found", "This file isn't on the site.");
      return file.removed ? refuse(404, "not_found", "This file has already been removed.") : { kind, id };
    }
    case "commit":
    case "submission":
      if (!data.submissions) return refuse(400, "invalid_target", `This site takes no edits to report.`);
      return (kind === "commit" ? COMMIT_SHA : PULL_NUMBER).test(id)
        ? { kind, id }
        : refuse(400, "invalid_target", kind === "commit" ? "Name the commit by its full SHA." : "Name the submission by its number.");
  }
}
