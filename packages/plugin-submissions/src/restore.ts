/**
 * `@svartz/plugin-submissions/restore`: commit a page's earlier content back to the content branch as an account, the
 * way a save commits (`commitSubmission`): authored as the account with its GitHub account as co-author, committed by
 * the App's bot, with the save's trailers, and never over a file that changed since the caller read it. A branch whose
 * rules refuse the commit is never sent a pull request instead. The commit is recorded as the account's save, which
 * history and contributions show as theirs, and which reputation owes nothing: the content is someone else's work.
 * The commits it undoes are stored before the branch moves, and earn nothing once it has: what their saves earned is
 * taken back at once, or by the next credit run when that fails. Page history's revert (`@svartz/plugin-history`) uses it.
 *
 * It also answers which pages restored content claims ({@link Restorer.claims}), as a save's commit checks them.
 */
import { linkedIdentities, type Account } from "@svartz/auth/server";
import type { ServerContext } from "@svartz/core";
import { appCommitter } from "./app";
import { routeClaims, type RouteClaims } from "./claims";
import { CommitsUnavailable, sourceToken, type CommitSource } from "./commits";
import { takeBack } from "./credit";
import { SubmissionError } from "./errors";
import { blobSha, commitSubmission, type Attribution, type CommitResult, type Person } from "./github";
import { createGuard } from "./guard";
import { isDatabase, markReverting, migrate, recordEdit, scopeOf, type Mirror } from "./mirror";

export type { RouteClaims } from "./claims";

/** The account a commit is authored as, with its linked GitHub account as co-author, and the App's bot that commits it. */
export async function commitAttribution(account: Account, committer: Person, request: Request, context: ServerContext): Promise<Attribution> {
  const github = (await linkedIdentities(account, context.env)).find(({ provider }) => provider === "github");
  return {
    accountId: account.id,
    name: account.name,
    handle: account.handle,
    host: new URL(request.url).hostname,
    committer,
    ...(github ? { github } : {}),
  };
}

/** One page's content to commit back. */
export interface Restore {
  /** Who commits it, as `readSignIn` answered. */
  readonly account: Account;
  /** The request asking, whose host names the author's address. */
  readonly request: Request;
  /** The page: its route below the deployment base, as saves record it, and its vault path. */
  readonly page: { readonly href: string; readonly path: string };
  readonly markdown: string;
  /** The file as the caller read it on the branch: the commit refuses unless the branch still holds it. */
  readonly current: string;
  /**
   * The commits it undoes, as GitHub lists them for the page: those after the restored revision, up to `current`'s.
   * Recorded with the save, so none of them earns reputation afterwards, even one whose landing the mirror learns of
   * only later, such as a pull request merged a moment before; what their saves earned already is taken back.
   */
  readonly undoes: readonly string[];
  /** The commit's title. */
  readonly title: string;
  /** The paragraph after the title, which history shows as the change's summary. */
  readonly note: string;
  /** Runs once the commit exists and before the branch moves to it: where the caller records the commit it makes. */
  readonly beforeMove: (commit: { readonly sha: string; readonly url: string }) => Promise<void>;
}

/**
 * What {@link Restorer.restore} did: committed, or why not. `unchanged` when the branch already held the content,
 * `changed` when its file isn't the one the caller read, `protected` when a rule for the branch refuses the commit,
 * `busy` when the branch moved on meanwhile. Only `commit` moved the branch.
 */
export type Restored =
  | { readonly kind: "commit"; readonly sha: string; readonly url: string }
  | { readonly kind: "unchanged" | "changed" | "protected" | "busy" };

/** Why an account may not restore right now, for it to read; `retryAfter` is how many seconds it waits, when known. */
export interface Limited {
  readonly message: string;
  readonly retryAfter?: number;
}

/** Commits for one request. Make one per request with {@link restorer}. */
export interface Restorer {
  /**
   * Count one restore against `account`'s own limit, the submissions plugin's `guard.rateLimit`, apart from its saves
   * and reviews: `undefined` when it may go ahead. Ask before any GitHub request.
   */
  limit(account: Account): Promise<Limited | undefined>;
  /** The pages `markdown` at `vaultPath` claims, as permissions name them, when it publishes as page `self` now. */
  claims(vaultPath: string, markdown: string, self: string): ReadonlySet<string> | undefined;
  /**
   * Commit `restore.markdown` at its page's path as `restore.account`, record it as their save with the commits it
   * undoes, then take back what those commits' saves earned. GitHub failing throws {@link CommitsUnavailable};
   * anything `beforeMove` throws, or storing what the commit undoes, propagates, and nothing moves. A failed record or take-back is logged: the commit
   * stands, and credit takes back what the undone saves earned on its next run.
   */
  restore(restore: Restore): Promise<Restored>;
}

/**
 * Restores a vault's pages. Only a GitHub App commits as an account, so with a token `commits` is false and every
 * restore throws. `token` shares a {@link sourceToken} with the vault's commit reader.
 */
export function restorer(source: CommitSource, claimed: RouteClaims, token = sourceToken(source)) {
  const { repo, root, credentials } = source;
  const committer = credentials.app ? appCommitter(repo, credentials.app, token) : undefined;
  const claims = routeClaims(claimed);
  const guard = createGuard({ rateLimit: source.rateLimit });
  const repoPath = (path: string) => (root ? `${root}/${path}` : path);

  async function mirrorFor(context: ServerContext): Promise<Mirror> {
    const db = context.env[source.database.env];
    if (!isDatabase(db)) throw new CommitsUnavailable(`no D1 database is bound as ${source.database.env}`);
    await migrate(db);
    return { db, scope: scopeOf(repo, root) };
  }

  return {
    commits: committer !== undefined,
    forRequest: (context: ServerContext): Restorer => ({
      claims,

      async limit(account) {
        try {
          await guard.limit(`revert:account:${account.id}`, context.env, "reverts");
          return undefined;
        } catch (error) {
          if (!(error instanceof SubmissionError)) throw error;
          return { message: error.message, ...error.retryAfter !== undefined && { retryAfter: error.retryAfter } };
        }
      },

      async restore({ account, request, page, markdown, current, undoes, title, note, beforeMove }) {
        if (!committer) throw new CommitsUnavailable("only a GitHub App commits as an account");
        const path = repoPath(page.path);
        const id = crypto.randomUUID().replaceAll("-", "");
        // Before any request, so a database that can't be reached refuses the restore whole.
        const mirror = await mirrorFor(context);
        let committed: CommitResult;
        try {
          const by = await commitAttribution(account, await committer(context.env), request, context);
          committed = await commitSubmission(
            { repo, token: await token(context.env), ...(source.branch ? { branch: source.branch } : {}) },
            { kind: "edit", id, path, page: page.href, pageUrl: new URL(page.href, request.url).href, markdown, note, title, submitter: account.identity },
            await blobSha(current),
            by,
            {
              async beforeMove(commit) {
                await markReverting(mirror, commit.sha, undoes);
                await beforeMove(commit);
              },
            },
          );
        } catch (error) {
          if (!(error instanceof SubmissionError)) throw error;
          if (error.code === "branch_busy") return { kind: "busy" };
          if (error.code === "unchanged") return { kind: "unchanged" };
          throw new CommitsUnavailable(error.message);
        }
        if (committed.kind === "review") return { kind: committed.reason };
        if (!committed.made) return { kind: "unchanged" };
        const { sha, url } = committed;
        await recordEdit(mirror, {
          id,
          owner: `account:${account.id}`,
          kind: "commit",
          page: page.href,
          path,
          commit: sha,
          pull: null,
          url,
          savedAt: new Date().toISOString(),
          newPage: false,
          earns: false,
          undoes,
        }).catch((error: unknown) => {
          // The commit landed. Lost is the account's name on it: history shows its git author instead. What it undid was
          // stored before the branch moved.
          console.error(`[submissions] restored ${path} as ${sha} but couldn't record it as the account's save`, error);
        });
        // Read after the record above stored what it undid: a save credited meanwhile is found here, and one credited
        // later finds the record.
        await takeBack(mirror, repo, context.env, undoes).catch((error: unknown) => {
          console.error(`[submissions] restored ${path} as ${sha} but couldn't take back what it undid earned yet; credit will`, error);
        });
        return { kind: "commit", sha, url };
      },
    }),
  };
}
