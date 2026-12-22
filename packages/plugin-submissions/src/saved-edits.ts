/**
 * Who made an edit, by the site's own record of saving it, and which vault files a commit changed, for the moderation
 * plugin's Reports panel. A commit's author, committer and `Svartz-Account` trailer are git metadata anyone can forge,
 * so only `submissions_edits` names an account here.
 */
import type { ServerContext } from "@svartz/core";
import { isDatabase, MADE_BY_SITE, migrate, scopeOf, targetsContent } from "./mirror";
import type { VaultRecords } from "./server";

/** The edits a vault's site saved among those asked about, each with the id of the account that saved it, or `null`. */
export interface SavedEdits {
  /** Commits, by SHA: direct commits, and the merge commits of submissions. */
  readonly commits: ReadonlyMap<string, string | null>;
  /** Pull requests, by number: each one is this vault's submission. */
  readonly pulls: ReadonlyMap<number, string | null>;
  /**
   * Those of `pulls` that `POST close/` takes, as far as the mirror knows: still open, into the content branch. The
   * route asks GitHub again, since a delivery can be late or lost.
   */
  readonly closable: ReadonlySet<number>;
}

const OWNER_ACCOUNT = "account:";

/**
 * Which of `commits` (SHAs) and `pulls` (numbers) the site saved for the vault `records` describes, and the account
 * behind each: whoever made the commit, or opened the pull request (the one a merge commit merged) with its first save.
 * `null` for a save by someone without an account. In one D1 call; none are saved when the binding is missing.
 */
export async function savedEdits(
  env: ServerContext["env"], { database, repo, root, branch }: VaultRecords, { commits = [], pulls = [] }: { commits?: readonly string[]; pulls?: readonly number[] },
): Promise<SavedEdits> {
  const db = env[database];
  const found = { commits: new Map<string, string | null>(), pulls: new Map<number, string | null>(), closable: new Set<number>() };
  if (!isDatabase(db) || commits.length + pulls.length === 0) return found;
  await migrate(db);
  const scope = scopeOf(repo, root);
  const [made, opened] = await db.batch([
    db.prepare(MADE_BY_SITE).bind(scope, JSON.stringify(commits)),
    // A pull request the mirror hasn't heard of yet is one the site just opened.
    db.prepare(`SELECT e.pull_number, e.owner,
        p.number IS NULL OR (p.state = 'open' AND ${targetsContent("?3")}) AS closable
      FROM submissions_edits e LEFT JOIN submissions_pulls p ON p.scope = e.scope AND p.number = e.pull_number
      WHERE e.scope = ?1 AND e.kind = 'pull-request' AND e.pull_number IN (SELECT value FROM json_each(?2))
      ORDER BY e.saved_at, e.id`).bind(scope, JSON.stringify(pulls), branch ?? null),
  ]) as [{ results: { sha: string; owner: string | null }[] }, { results: { pull_number: number; owner: string | null; closable: number }[] }];
  const accountOf = (owner: string | null) => (owner?.startsWith(OWNER_ACCOUNT) ? owner.slice(OWNER_ACCOUNT.length) : null);
  // The first save is the one that made the commit or opened the pull request.
  for (const { sha, owner } of made.results) if (!found.commits.has(sha)) found.commits.set(sha, accountOf(owner));
  for (const { pull_number, owner, closable } of opened.results) {
    if (!found.pulls.has(pull_number)) found.pulls.set(pull_number, accountOf(owner));
    if (closable) found.closable.add(pull_number);
  }
  return found;
}

/**
 * The vault files each of `commits` (SHAs) changed, as vault paths, for those the mirror of the vault `records`
 * describes holds with their files. In one query; none when the binding is missing.
 */
export async function changedFiles(
  env: ServerContext["env"], { database, repo, root }: VaultRecords, commits: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const db = env[database];
  if (!isDatabase(db) || commits.length === 0) return new Map();
  await migrate(db);
  const { results } = await db.prepare(`SELECT sha, files FROM submissions_commits
    WHERE scope = ?1 AND files IS NOT NULL AND sha IN (SELECT value FROM json_each(?2))`)
    .bind(scopeOf(repo, root), JSON.stringify(commits)).all<{ sha: string; files: string }>();
  const vaultPath = (path: string) => (root ? path.slice(root.length + 1) : path);
  return new Map(results.map(({ sha, files }) => [sha, (JSON.parse(files) as string[]).map(vaultPath)]));
}
