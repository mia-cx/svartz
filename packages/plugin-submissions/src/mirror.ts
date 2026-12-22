/**
 * The GitHub mirror in D1, and the edits the site saved. The plugin owns its schema: {@link migrate} brings any
 * database up to date on first use. Every table starts `submissions_`, so the database may be the one `auth` uses.
 *
 * Rows are keyed by a scope, `<owner/name>:<vault folder>`, so vaults sharing a database never share rows. Within a
 * scope the mirror holds:
 *
 * - `submissions_commits`: commits on the content branch that touch the vault folder, with the files they changed in it;
 *   `files_complete = 0` when GitHub listed only part of them, as it does past 300 files.
 * - `submissions_pulls`: pull requests into the content branch. `in_vault` says whether one changes a file in the
 *   vault folder, `NULL` until the poll has read its files, `files_read` counting the pages read so far at its
 *   head; readers keep to `in_vault = 1`.
 * - `submissions_reviews` and `submissions_comments`: what was said on those pull requests, `comments.kind` being
 *   `issue` (the conversation) or `review` (a diff line), a diff comment's `in_reply_to` naming its thread's first
 *   comment. Deleted comments stay as tombstones with an empty body.
 * - `submissions_runs`: workflow runs on the content branch, and `submissions_deployments`: deployments with their
 *   latest status, `succeeded` once any status said `success`, since a later `inactive` doesn't say, and
 *   `statuses_read`, the latest status id the poll has seen in a deployment's whole status history.
 * - `submissions_edits`: every save the site made, keyed by its submission id, with who made it.
 * - `submissions_replies`: every comment the site posted on an account's behalf (see `attribution.ts`), and
 *   `submissions_posted_reviews` every review, with the verdict the account gave; the view `submissions_decisions`
 *   reads each review's decision and who made it from both.
 * - `submissions_credits`: what reputation still owes for each save an account made, and whether a revert's reversal
 *   of it is written (see `credit.ts`); `submissions_undone`: the commits reverts undid; `submissions_reverting`: what
 *   each revert's commit undoes, stored before the branch moves to it, which counts only once the branch holds it.
 * - `submissions_lists`: GitHub's lists of a file's commits, each with the ETag it came with (see `commits.ts`).
 *
 * Deliveries arrive at least once and in any order, so every write is idempotent and never moves a record backwards:
 * a pull request by `updated_at`, a run by attempt and progress, a deployment by status id, a comment until deleted.
 */
import type { CommentRecord, CommitRecord, DeploymentRecord, DeploymentStatus, PullRecord, ReviewRecord, RunRecord } from "./records";

/** The slice of Cloudflare's `D1Database` the mirror uses. */
export interface Database {
  prepare(query: string): Statement;
  /** All of `statements` in one transaction and one call, answering each one's rows in order. */
  batch<Row = Record<string, unknown>>(statements: Statement[]): Promise<{ results: Row[] }[]>;
}

export interface Statement {
  bind(...values: unknown[]): Statement;
  all<Row = Record<string, unknown>>(): Promise<{ results: Row[] }>;
  run(): Promise<unknown>;
}

export const isDatabase = (value: unknown): value is Database =>
  typeof value === "object" && value !== null && typeof (value as Database).prepare === "function";

const MIGRATIONS_TABLE = "submissions_migrations";

/**
 * Each entry is one schema version, applied in order and recorded in {@link MIGRATIONS_TABLE}. Append new versions;
 * never edit an applied one. Two first requests can race to apply a version: statements should be safe to run twice,
 * and one that can't be (`ALTER TABLE … ADD COLUMN`) fails the loser's batch, which then finds the version applied.
 */
const MIGRATIONS: readonly (readonly string[])[] = [
  [
    `CREATE TABLE IF NOT EXISTS submissions_sync (
      scope TEXT PRIMARY KEY,
      branch TEXT,
      polled_at INTEGER NOT NULL DEFAULT 0,
      lease_until INTEGER NOT NULL DEFAULT 0,
      paused_until INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS submissions_etags (
      scope TEXT NOT NULL,
      path TEXT NOT NULL,
      etag TEXT NOT NULL,
      PRIMARY KEY (scope, path)
    )`,
    `CREATE TABLE IF NOT EXISTS submissions_commits (
      scope TEXT NOT NULL,
      sha TEXT NOT NULL,
      message TEXT NOT NULL,
      author_name TEXT NOT NULL,
      author_email TEXT NOT NULL,
      author_login TEXT,
      committer_email TEXT NOT NULL,
      trailer_account TEXT,
      committed_at TEXT NOT NULL,
      url TEXT NOT NULL,
      files TEXT,
      PRIMARY KEY (scope, sha)
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_commits_by_time ON submissions_commits (scope, committed_at)`,
    `CREATE TABLE IF NOT EXISTS submissions_pulls (
      scope TEXT NOT NULL,
      number INTEGER NOT NULL,
      state TEXT NOT NULL,
      title TEXT NOT NULL,
      author_login TEXT,
      head_ref TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      base_ref TEXT NOT NULL,
      url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT,
      merged_at TEXT,
      merge_commit TEXT,
      in_vault INTEGER,
      files_read INTEGER NOT NULL DEFAULT 0,
      reviews_synced_at TEXT,
      PRIMARY KEY (scope, number)
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_pulls_by_time ON submissions_pulls (scope, updated_at)`,
    `CREATE TABLE IF NOT EXISTS submissions_reviews (
      scope TEXT NOT NULL,
      id INTEGER NOT NULL,
      pull_number INTEGER NOT NULL,
      state TEXT NOT NULL,
      author_login TEXT,
      body TEXT NOT NULL,
      commit_sha TEXT,
      url TEXT NOT NULL,
      submitted_at TEXT,
      PRIMARY KEY (scope, id)
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_reviews_by_pull ON submissions_reviews (scope, pull_number)`,
    `CREATE TABLE IF NOT EXISTS submissions_comments (
      scope TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('issue', 'review')),
      id INTEGER NOT NULL,
      pull_number INTEGER NOT NULL,
      author_login TEXT,
      body TEXT NOT NULL,
      path TEXT,
      line INTEGER,
      url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (scope, kind, id)
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_comments_by_pull ON submissions_comments (scope, pull_number, created_at)`,
    `CREATE TABLE IF NOT EXISTS submissions_runs (
      scope TEXT NOT NULL,
      id INTEGER NOT NULL,
      workflow_path TEXT NOT NULL,
      name TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      head_branch TEXT,
      event TEXT NOT NULL,
      status TEXT NOT NULL,
      conclusion TEXT,
      progress INTEGER NOT NULL,
      attempt INTEGER NOT NULL,
      url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_runs_by_workflow ON submissions_runs (scope, workflow_path, created_at)`,
    `CREATE TABLE IF NOT EXISTS submissions_deployments (
      scope TEXT NOT NULL,
      id INTEGER NOT NULL,
      sha TEXT NOT NULL,
      ref TEXT NOT NULL,
      environment TEXT NOT NULL,
      created_at TEXT NOT NULL,
      status_id INTEGER,
      state TEXT,
      status_url TEXT,
      status_at TEXT,
      succeeded INTEGER NOT NULL DEFAULT 0,
      statuses_read INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (scope, id)
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_deployments_by_environment ON submissions_deployments (scope, environment, created_at)`,
    `CREATE TABLE IF NOT EXISTS submissions_edits (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      owner TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('commit', 'pull-request')),
      page TEXT NOT NULL,
      path TEXT NOT NULL,
      commit_sha TEXT,
      pull_number INTEGER,
      url TEXT NOT NULL,
      saved_at TEXT NOT NULL,
      live_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_edits_by_owner ON submissions_edits (scope, owner, saved_at)`,
    // Whether `descendant` contains `ancestor`, as GitHub's compare said. Commits never change, so neither does this.
    `CREATE TABLE IF NOT EXISTS submissions_ancestry (
      scope TEXT NOT NULL,
      ancestor TEXT NOT NULL,
      descendant TEXT NOT NULL,
      contains INTEGER NOT NULL,
      PRIMARY KEY (scope, ancestor, descendant)
    )`,
  ],
  [
    // Whether `files` is all of a commit's vault files, or the part GitHub's first page gave.
    "ALTER TABLE submissions_commits ADD COLUMN files_complete INTEGER NOT NULL DEFAULT 1",
    // Lists read before were kept without saying which they were: the next polls read them again.
    "UPDATE submissions_commits SET files = NULL",
  ],
  [
    // Which top-level comment a diff comment replies to, so threads show as GitHub shows them.
    "ALTER TABLE submissions_comments ADD COLUMN in_reply_to INTEGER",
    // Comments mirrored before were stored without it: the next poll lists them again.
    "DELETE FROM submissions_etags WHERE path LIKE '/pulls/comments%'",
    "CREATE INDEX IF NOT EXISTS submissions_edits_by_pull ON submissions_edits (scope, pull_number)",
    // What the site posted on an account's behalf: the header it wrote and the text the account typed.
    `CREATE TABLE IF NOT EXISTS submissions_replies (
      scope TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('issue', 'review')),
      id INTEGER NOT NULL,
      account TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      header TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (scope, kind, id)
    )`,
  ],
  [
    // What reputation still owes for each save an account made, as `credit.ts` settles it: `lines` the landed commit
    // changed in the vault, once read; `state` `declined` once a declined pull request was posted, `done` once settled.
    `CREATE TABLE IF NOT EXISTS submissions_credits (
      edit_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      new_page INTEGER NOT NULL,
      lines INTEGER,
      state TEXT CHECK (state IN ('declined', 'done'))
    )`,
    `CREATE INDEX IF NOT EXISTS submissions_credits_by_state ON submissions_credits (scope, state)`,
  ],
  [
    // What the site posted as a review on an account's behalf, by GitHub's review id: the header it wrote, the text
    // after it, and the verdict the account gave, which GitHub holds only as a comment on a pull request the site opened.
    `CREATE TABLE IF NOT EXISTS submissions_posted_reviews (
      scope TEXT NOT NULL,
      id INTEGER NOT NULL,
      account TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      header TEXT NOT NULL,
      body TEXT NOT NULL,
      verdict TEXT CHECK (verdict IN ('approved', 'changes_requested')),
      PRIMARY KEY (scope, id)
    )`,
    // Each review's decision and who decided: an account for what the site posted, else the GitHub login. GitHub's
    // approvals and requests for changes decide; a dismissed one doesn't; a comment decides what the site recorded.
    `CREATE VIEW IF NOT EXISTS submissions_decisions AS
      SELECT r.scope, r.pull_number, r.id, r.submitted_at,
        CASE WHEN p.account IS NOT NULL THEN 'account:' || p.account ELSE 'github:' || r.author_login END AS reviewer,
        CASE WHEN r.state IN ('approved', 'changes_requested') THEN r.state WHEN r.state = 'commented' THEN p.verdict END AS decision
      FROM submissions_reviews r LEFT JOIN submissions_posted_reviews p ON p.scope = r.scope AND p.id = r.id`,
  ],
  [
    // The commits a revert undid, as GitHub listed them for the page when it reverted. A save whose commit (a pull
    // request's merge commit) is one of them earns nothing, however late the mirror learns it landed (`credit.ts`).
    `CREATE TABLE IF NOT EXISTS submissions_undone (
      scope TEXT NOT NULL,
      sha TEXT NOT NULL,
      PRIMARY KEY (scope, sha)
    )`,
  ],
  [
    // 1 once auth's ledger holds the reversal of a save a revert undid, or nothing was left to take back: until then
    // `credit.ts` takes it back again on every run, whatever the save's state (see `submissions_undone`).
    "ALTER TABLE submissions_credits ADD COLUMN reversed INTEGER NOT NULL DEFAULT 0",
    // How credit finds the saves behind an undone commit: a direct commit's, or a pull request's merge commit's.
    "CREATE INDEX IF NOT EXISTS submissions_edits_by_commit ON submissions_edits (scope, commit_sha)",
    "CREATE INDEX IF NOT EXISTS submissions_pulls_by_merge ON submissions_pulls (scope, merge_commit)",
  ],
  [
    // A page of GitHub's list of a file's commits, as `commits.ts` keeps it, beside the ETag it came with. `path` is the
    // request. A version that changes what `list` holds must empty the table, or a 304 would mean the old form.
    `CREATE TABLE IF NOT EXISTS submissions_lists (
      scope TEXT NOT NULL,
      path TEXT NOT NULL,
      etag TEXT NOT NULL,
      list TEXT NOT NULL,
      PRIMARY KEY (scope, path)
    )`,
    // What each revert's commit undoes, a JSON array of SHAs, stored before the branch moves to it. It says nothing
    // until the mirror holds the commit; `honourReverts` then copies it to `submissions_undone`.
    `CREATE TABLE IF NOT EXISTS submissions_reverting (
      scope TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      undoes TEXT NOT NULL,
      PRIMARY KEY (scope, commit_sha)
    )`,
  ],
];

const migrated = new WeakMap<Database, Promise<void>>();

/** Apply every schema version `db` lacks, once per binding per isolate. A failed attempt is retried next time. */
export function migrate(db: Database): Promise<void> {
  let ready = migrated.get(db);
  if (!ready) {
    ready = applyMigrations(db);
    ready.catch(() => migrated.delete(db));
    migrated.set(db, ready);
  }
  return ready;
}

async function applyMigrations(db: Database): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`).run();
  const { results } = await db.prepare(`SELECT version FROM ${MIGRATIONS_TABLE}`).all<{ version: number }>();
  const applied = new Set(results.map(({ version }) => version));
  for (const [index, statements] of MIGRATIONS.entries()) {
    const version = index + 1;
    if (applied.has(version)) continue;
    // One batch is one transaction: a version applies whole or not at all.
    try {
      await db.batch([
        ...statements.map((statement) => db.prepare(statement)),
        db.prepare(`INSERT OR IGNORE INTO ${MIGRATIONS_TABLE} (version, applied_at) VALUES (?, ?)`).bind(version, new Date().toISOString()),
      ]);
    } catch (error) {
      // Another request applied it first.
      const { results: [done] } = await db.prepare(`SELECT version FROM ${MIGRATIONS_TABLE} WHERE version = ?`).bind(version).all();
      if (!done) throw error;
    }
  }
}

/** One vault's view of the mirror: its database and its scope in it. */
export interface Mirror {
  readonly db: Database;
  readonly scope: string;
}

/** `<owner/name>:<vault folder>`. GitHub's repository names ignore case. */
export const scopeOf = (repo: string, root: string) => `${repo.toLowerCase()}:${root}`;

export function writeCommit({ db, scope }: Mirror, commit: CommitRecord): Statement {
  return db.prepare(`INSERT INTO submissions_commits
      (scope, sha, message, author_name, author_email, author_login, committer_email, trailer_account, committed_at, url, files)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
    ON CONFLICT (scope, sha) DO UPDATE SET
      files = COALESCE(submissions_commits.files, excluded.files),
      author_login = COALESCE(submissions_commits.author_login, excluded.author_login)`)
    .bind(
      scope, commit.sha, commit.message, commit.authorName, commit.authorEmail, commit.authorLogin, commit.committerEmail,
      commit.trailerAccount, commit.committedAt, commit.url, commit.files && JSON.stringify(commit.files),
    );
}

/**
 * A pull request, unless the mirror holds a newer update. `known` is its `in_vault` when it needs no lookup, as when
 * the vault is the whole repository; a new head commit forgets the old answer and the pages read toward it, since
 * it may change other files.
 */
export function writePull({ db, scope }: Mirror, pull: PullRecord, known: 1 | null): Statement {
  return db.prepare(`INSERT INTO submissions_pulls
      (scope, number, state, title, author_login, head_ref, head_sha, base_ref, url, created_at, updated_at, closed_at, merged_at, merge_commit, in_vault)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
    ON CONFLICT (scope, number) DO UPDATE SET
      state = excluded.state, title = excluded.title, head_ref = excluded.head_ref, head_sha = excluded.head_sha,
      base_ref = excluded.base_ref, url = excluded.url, updated_at = excluded.updated_at, closed_at = excluded.closed_at,
      merged_at = COALESCE(submissions_pulls.merged_at, excluded.merged_at),
      merge_commit = COALESCE(submissions_pulls.merge_commit, excluded.merge_commit),
      in_vault = CASE WHEN excluded.head_sha = submissions_pulls.head_sha THEN COALESCE(submissions_pulls.in_vault, excluded.in_vault) ELSE excluded.in_vault END,
      files_read = CASE WHEN excluded.head_sha = submissions_pulls.head_sha THEN submissions_pulls.files_read ELSE 0 END
    WHERE excluded.updated_at >= submissions_pulls.updated_at`)
    .bind(
      scope, pull.number, pull.state, pull.title, pull.author, pull.headRef, pull.headSha, pull.baseRef, pull.url,
      pull.createdAt, pull.updatedAt, pull.closedAt, pull.mergedAt, pull.mergeCommit, known,
    );
}

/**
 * That a pull request the mirror holds now targets another branch, unless the mirror holds a newer update. Its state
 * stays as it was: what happens to it from then on, a merge included, doesn't happen to the content.
 */
export function writeRetarget({ db, scope }: Mirror, pull: PullRecord): Statement {
  return db.prepare("UPDATE submissions_pulls SET base_ref = ?, updated_at = ? WHERE scope = ? AND number = ? AND updated_at <= ?")
    .bind(pull.baseRef, pull.updatedAt, scope, pull.number, pull.updatedAt);
}

/** That GitHub just said pull request `number` targets `base`, for a row whose own delivery was lost or came before retargets were kept. */
export function writeBase({ db, scope }: Mirror, number: number, base: string): Statement {
  return db.prepare("UPDATE submissions_pulls SET base_ref = ? WHERE scope = ? AND number = ?").bind(base, scope, number);
}

/**
 * SQL true when pull request `p`, of the scope bound as `?1`, targets the content branch: the configured one, bound as
 * `branch`, else the default branch as deliveries or a poll last named it. While neither is known, every one does.
 */
export const targetsContent = (branch: string) =>
  `p.base_ref = COALESCE(${branch}, (SELECT branch FROM submissions_sync WHERE scope = ?1), p.base_ref)`;

/**
 * A review; once dismissed, it stays dismissed. A review carries no time to order its edits by, so a delivery that
 * writes one also needs {@link rereadReviews}.
 */
export function writeReview({ db, scope }: Mirror, review: ReviewRecord): Statement {
  return db.prepare(`INSERT INTO submissions_reviews (scope, id, pull_number, state, author_login, body, commit_sha, url, submitted_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT (scope, id) DO UPDATE SET state = excluded.state, body = excluded.body
    WHERE submissions_reviews.state <> 'dismissed'`)
    .bind(scope, review.id, review.pull, review.state, review.author, review.body, review.commit, review.url, review.submittedAt);
}

/** Have the next poll read pull request `number`'s reviews from GitHub, which settles a delivery that arrived late. */
export function rereadReviews({ db, scope }: Mirror, number: number): Statement {
  return db.prepare("UPDATE submissions_pulls SET reviews_synced_at = NULL WHERE scope = ? AND number = ?").bind(scope, number);
}

/** A comment, unless the mirror holds a newer edit; once deleted, it stays a tombstone. */
export function writeComment({ db, scope }: Mirror, comment: CommentRecord): Statement {
  return db.prepare(`INSERT INTO submissions_comments
      (scope, kind, id, pull_number, author_login, body, path, line, url, created_at, updated_at, deleted, in_reply_to)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
    ON CONFLICT (scope, kind, id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at, deleted = excluded.deleted,
      in_reply_to = COALESCE(excluded.in_reply_to, submissions_comments.in_reply_to)
    WHERE submissions_comments.deleted = 0 AND (excluded.deleted = 1 OR excluded.updated_at >= submissions_comments.updated_at)`)
    .bind(
      scope, comment.kind, comment.id, comment.pull, comment.author, comment.body, comment.path, comment.line, comment.url,
      comment.createdAt, comment.updatedAt, comment.deleted ? 1 : 0, comment.inReplyTo,
    );
}

/** A run, unless the mirror holds a later attempt, or the same attempt further along. */
export function writeRun({ db, scope }: Mirror, run: RunRecord): Statement {
  return db.prepare(`INSERT INTO submissions_runs
      (scope, id, workflow_path, name, head_sha, head_branch, event, status, conclusion, progress, attempt, url, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
    ON CONFLICT (scope, id) DO UPDATE SET
      status = excluded.status, conclusion = excluded.conclusion, progress = excluded.progress, attempt = excluded.attempt,
      url = excluded.url, updated_at = excluded.updated_at
    WHERE excluded.attempt > submissions_runs.attempt
      OR (excluded.attempt = submissions_runs.attempt AND (excluded.progress > submissions_runs.progress
        OR (excluded.progress = submissions_runs.progress AND excluded.updated_at >= submissions_runs.updated_at)))`)
    .bind(
      scope, run.id, run.workflowPath, run.name, run.headSha, run.headBranch, run.event, run.status, run.conclusion,
      run.progress, run.attempt, run.url, run.createdAt, run.updatedAt,
    );
}

/** A deployment, and its status unless the mirror holds a later one. A `success` status also needs {@link markSucceeded}. */
export function writeDeployment({ db, scope }: Mirror, deployment: DeploymentRecord): Statement {
  const status: Partial<DeploymentStatus> = deployment.status ?? {};
  return db.prepare(`INSERT INTO submissions_deployments (scope, id, sha, ref, environment, created_at, status_id, state, status_url, status_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
    ON CONFLICT (scope, id) DO UPDATE SET
      status_id = excluded.status_id, state = excluded.state, status_url = excluded.status_url, status_at = excluded.status_at
    WHERE excluded.status_id > COALESCE(submissions_deployments.status_id, 0)`)
    .bind(
      scope, deployment.id, deployment.sha, deployment.ref, deployment.environment, deployment.createdAt,
      status.id ?? null, status.state ?? null, status.url ?? null, status.createdAt ?? null,
    );
}

/** Record that a status of deployment `id` said `success`: it was live, whatever status came before or after. */
export function markSucceeded({ db, scope }: Mirror, id: number): Statement {
  return db.prepare("UPDATE submissions_deployments SET succeeded = 1 WHERE scope = ? AND id = ?").bind(scope, id);
}

/** Remember the content branch's name, which GitHub's deliveries carry, when config leaves it to the default branch. */
export function writeBranch({ db, scope }: Mirror, branch: string): Statement {
  return db.prepare(`INSERT INTO submissions_sync (scope, branch) VALUES (?1, ?2)
    ON CONFLICT (scope) DO UPDATE SET branch = excluded.branch`).bind(scope, branch);
}

/** A save the site made, by its submission id. A retry under the same id keeps the first record and its owner. */
export interface EditRecord {
  readonly id: string;
  /** `account:<id>` or `identity:<id>` of who saved it; `null` for a guest, whose browser holds the id alone. */
  readonly owner: string | null;
  readonly kind: "commit" | "pull-request";
  /** The edited page's route, or a new page's repository path without `.md`. */
  readonly page: string;
  readonly path: string;
  readonly commit: string | null;
  readonly pull: number | null;
  readonly url: string;
  readonly savedAt: string;
  readonly liveAt: string | null;
}

/**
 * Record a save, and when an account made it, that reputation owes it once it lands. `newPage` says whether it added a
 * page rather than editing one. With `earns: false` reputation owes it nothing, as for a revert, which restores
 * someone else's work. `undoes` names the commits a revert undid, which earn nothing from then on.
 */
export async function recordEdit(
  { db, scope }: Mirror,
  { earns = true, undoes = [], ...edit }: Omit<EditRecord, "liveAt"> & {
    readonly newPage: boolean;
    readonly earns?: boolean;
    readonly undoes?: readonly string[];
  },
): Promise<void> {
  await db.batch([
    db.prepare(`INSERT INTO submissions_edits (id, scope, owner, kind, page, path, commit_sha, pull_number, url, saved_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT (id) DO NOTHING`)
      .bind(edit.id, scope, edit.owner, edit.kind, edit.page, edit.path, edit.commit, edit.pull, edit.url, edit.savedAt),
    // Through the edit row, so a retry under the same id owes what the first save owed, to its owner.
    ...earns
      ? [db.prepare(`INSERT INTO submissions_credits (edit_id, scope, new_page)
        SELECT id, scope, ?3 FROM submissions_edits WHERE id = ?1 AND scope = ?2 AND owner LIKE 'account:%'
        ON CONFLICT (edit_id) DO NOTHING`).bind(edit.id, scope, edit.newPage ? 1 : 0)]
      : [],
    ...undoes.length > 0
      ? [db.prepare(`INSERT INTO submissions_undone (scope, sha) SELECT ?1, value FROM json_each(?2) WHERE true
        ON CONFLICT (scope, sha) DO NOTHING`).bind(scope, JSON.stringify(undoes))]
      : [],
  ]);
}

/**
 * Store that `commit`, a revert the branch hasn't moved to yet, undoes the commits `undoes`: so what they earned is
 * taken back once it lands, even when nothing after the move could be written.
 */
export async function markReverting({ db, scope }: Mirror, commit: string, undoes: readonly string[]): Promise<void> {
  await db.prepare("INSERT INTO submissions_reverting (scope, commit_sha, undoes) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
    .bind(scope, commit, JSON.stringify(undoes)).run();
}

/** Record as undone what every revert the mirror now holds on the content branch undid. One D1 call. */
export async function honourReverts({ db, scope }: Mirror): Promise<void> {
  const landed = "EXISTS (SELECT 1 FROM submissions_commits c WHERE c.scope = r.scope AND c.sha = r.commit_sha)";
  await db.batch([
    db.prepare(`INSERT INTO submissions_undone (scope, sha) SELECT r.scope, j.value FROM submissions_reverting r, json_each(r.undoes) j
      WHERE r.scope = ? AND ${landed} ON CONFLICT (scope, sha) DO NOTHING`).bind(scope),
    db.prepare(`DELETE FROM submissions_reverting AS r WHERE r.scope = ? AND ${landed}`).bind(scope),
  ]);
}

interface EditRow {
  id: string;
  owner: string | null;
  kind: EditRecord["kind"];
  page: string;
  path: string;
  commit_sha: string | null;
  pull_number: number | null;
  url: string;
  saved_at: string;
  live_at: string | null;
}

export async function readEdit({ db, scope }: Mirror, id: string): Promise<EditRecord | undefined> {
  const { results: [row] } = await db.prepare("SELECT * FROM submissions_edits WHERE id = ? AND scope = ?").bind(id, scope).all<EditRow>();
  return row && editOf(row);
}

/** The save that opened pull request `number`, when this vault's site opened it. */
export async function readSubmission({ db, scope }: Mirror, number: number): Promise<EditRecord | undefined> {
  const { results: [row] } = await db.prepare(`SELECT * FROM submissions_edits WHERE scope = ? AND pull_number = ? AND kind = 'pull-request'
    ORDER BY saved_at LIMIT 1`).bind(scope, number).all<EditRow>();
  return row && editOf(row);
}

function editOf(row: EditRow): EditRecord {
  return {
    id: row.id,
    owner: row.owner,
    kind: row.kind,
    page: row.page,
    path: row.path,
    commit: row.commit_sha,
    pull: row.pull_number,
    url: row.url,
    savedAt: row.saved_at,
    liveAt: row.live_at,
  };
}

/** Whether the site saved an edit in this scope as pull request `number`, which makes it this vault's submission. */
export async function savedPull({ db, scope }: Mirror, number: number): Promise<boolean> {
  const { results } = await db.prepare("SELECT 1 FROM submissions_edits WHERE scope = ? AND kind = 'pull-request' AND pull_number = ? LIMIT 1")
    .bind(scope, number).all();
  return results.length > 0;
}

/** Record that the edit is live: a live edit stays live. */
export async function markLive({ db, scope }: Mirror, id: string, at: string): Promise<void> {
  await db.prepare("UPDATE submissions_edits SET live_at = ? WHERE id = ? AND scope = ? AND live_at IS NULL").bind(at, id, scope).run();
}

/**
 * The saves the site recorded as each of the commits `?2` (a JSON array): a direct commit by its sha, a submission by
 * its pull request's merge commit, as the mirror knows it from GitHub's signed deliveries. Earliest save first.
 */
export const MADE_BY_SITE = `SELECT sha, owner, kind FROM (
    SELECT e.commit_sha AS sha, e.owner, e.kind, e.saved_at, e.id FROM submissions_edits e
      WHERE e.scope = ?1 AND e.kind = 'commit' AND e.commit_sha IN (SELECT value FROM json_each(?2))
    UNION ALL
    SELECT p.merge_commit AS sha, e.owner, e.kind, e.saved_at, e.id FROM submissions_edits e
      JOIN submissions_pulls p ON p.scope = e.scope AND p.number = e.pull_number
      WHERE e.scope = ?1 AND e.kind = 'pull-request' AND p.merged_at IS NOT NULL
        AND p.merge_commit IN (SELECT value FROM json_each(?2))
  ) ORDER BY saved_at, id`;

/**
 * The commits {@link MADE_BY_SITE} credits to `?2` (`account:<id>`): its direct commits, and the merge commits of the
 * pull requests whose first recorded save is its own. Its parameters are `?1`, the scope, and `?2`.
 */
export const MADE_BY_ACCOUNT = `SELECT e.commit_sha FROM submissions_edits e
    WHERE e.scope = ?1 AND e.owner = ?2 AND e.kind = 'commit' AND e.commit_sha IS NOT NULL
  UNION
  SELECT p.merge_commit FROM submissions_edits e JOIN submissions_pulls p ON p.scope = e.scope AND p.number = e.pull_number
    WHERE e.scope = ?1 AND e.owner = ?2 AND e.kind = 'pull-request' AND p.merged_at IS NOT NULL AND p.merge_commit IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM submissions_edits o WHERE o.scope = ?1 AND o.kind = 'pull-request'
        AND o.pull_number = e.pull_number AND (o.saved_at, o.id) < (e.saved_at, e.id))`;

/** What the mirror knows of pull request `number`. */
export async function readPull({ db, scope }: Mirror, number: number) {
  const { results: [row] } = await db.prepare("SELECT state, url, merged_at, merge_commit FROM submissions_pulls WHERE scope = ? AND number = ?")
    .bind(scope, number).all<{ state: PullRecord["state"]; url: string; merged_at: string | null; merge_commit: string | null }>();
  return row;
}

/** A run or deployment that puts commit `sha` live: its outcome so far, and when it started. */
export interface Signal {
  readonly sha: string;
  readonly outcome: "pending" | "success" | "failure";
  readonly createdAt: string;
}

/** How many recent live signals since an edit landed are weighed, and how many earlier successes besides. */
const MAX_SIGNALS = 20;

/**
 * Signals from `candidates` (a query of `sha`, `outcome` and `created_at`, with `?1` the scope), newest first: the
 * latest {@link MAX_SIGNALS}, and as many more successes where GitHub hasn't said `sha` misses the commit bound as
 * `?2`. A success stays evidence however many attempts follow it, and one known to miss makes room for the next.
 */
const recentAndSucceeded = (candidates: string) => `WITH candidates AS (${candidates})
  SELECT * FROM (SELECT * FROM candidates ORDER BY created_at DESC LIMIT ?3)
  UNION
  SELECT * FROM (SELECT * FROM candidates WHERE outcome = 'success' AND NOT EXISTS (SELECT 1 FROM submissions_ancestry
    WHERE scope = ?1 AND ancestor = ?2 AND descendant = candidates.sha AND contains = 0) ORDER BY created_at DESC LIMIT ?3)
  ORDER BY created_at DESC`;

/** The rows a signals query answers. A `null` outcome says nothing about the commit. */
export type SignalRow = { readonly sha: string; readonly outcome: Signal["outcome"] | null; readonly created_at: string };

/** A signals query's rows, without those that say nothing. */
export const toSignals = (rows: readonly SignalRow[]): Signal[] =>
  rows.flatMap(({ sha, outcome, created_at }) => (outcome ? [{ sha, outcome, createdAt: created_at }] : []));

/**
 * The runs of `workflow` on `branch` made since `since`, newest first, weighed for whether they put `commit` live, as
 * a statement answering {@link SignalRow}s. A completed run that neither succeeded nor failed (cancelled, skipped)
 * says nothing about the edit and is left out.
 */
export function workflowSignals({ db, scope }: Mirror, workflow: string, branch: string, since: string, commit: string): Statement {
  return db.prepare(recentAndSucceeded(`SELECT id, head_sha AS sha, created_at,
      CASE WHEN status != 'completed' THEN 'pending'
        WHEN conclusion = 'success' THEN 'success'
        WHEN conclusion IN ('failure', 'timed_out', 'startup_failure') THEN 'failure' END AS outcome
    FROM submissions_runs WHERE scope = ?1 AND workflow_path = ?4 AND head_branch = ?5 AND created_at >= ?6`))
    .bind(scope, commit, MAX_SIGNALS, workflow, branch, since);
}

/**
 * The deployments to `environment` made since `since`, newest first, weighed for whether they put `commit` live, as
 * a statement answering {@link SignalRow}s. One that ever succeeded is a success. One made `inactive` without
 * succeeding says nothing: GitHub lets a failed or unfinished deployment be deactivated too.
 */
export function deploymentSignals({ db, scope }: Mirror, environment: string, since: string, commit: string): Statement {
  return db.prepare(recentAndSucceeded(`SELECT id, sha, created_at,
      CASE WHEN succeeded = 1 THEN 'success'
        WHEN state IN ('failure', 'error') THEN 'failure'
        WHEN state IS NOT 'inactive' THEN 'pending' END AS outcome
    FROM submissions_deployments WHERE scope = ?1 AND environment = ?4 AND created_at >= ?5`))
    .bind(scope, commit, MAX_SIGNALS, environment, since);
}

/** The rows an ancestry query answers: whether `descendant` contains `ancestor`, as GitHub said. */
export type AncestryRow = { readonly ancestor: string; readonly descendant: string; readonly contains: number };

/** What GitHub said about whether any commit contains each of `ancestors`, as a statement answering {@link AncestryRow}s. */
export function ancestryOf({ db, scope }: Mirror, ancestors: readonly string[]): Statement {
  return db.prepare("SELECT ancestor, descendant, contains FROM submissions_ancestry WHERE scope = ? AND ancestor IN (SELECT value FROM json_each(?))")
    .bind(scope, JSON.stringify(ancestors));
}

export async function writeAncestry({ db, scope }: Mirror, ancestor: string, descendant: string, contains: boolean): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO submissions_ancestry (scope, ancestor, descendant, contains) VALUES (?, ?, ?, ?)")
    .bind(scope, ancestor, descendant, contains ? 1 : 0).run();
}

/** A mirrored commit as a list of edits shows it, with the account it may be credited to. */
export interface ListedCommit {
  readonly sha: string;
  readonly message: string;
  readonly authorName: string;
  readonly authorLogin: string | null;
  readonly committedAt: string;
  /** Its changed files inside the vault, as repository paths; `null` until the poll reads them. */
  readonly files: readonly string[] | null;
  /** Whether `files` is all of them: GitHub lists only a part of a commit that changed more than 300. */
  readonly allFiles: boolean;
  /**
   * The account that made it, by id, only from the site's own record of a save: a direct commit with this SHA, or a
   * submission whose pull request the mirror says merged as this commit. `null` for every other commit, whatever its
   * trailer, author or committer say: those are git metadata whoever makes the commit chooses.
   */
  readonly account: string | null;
}

/**
 * Up to `limit` of the vault's commits, newest first (by commit time, then SHA), after the commit `before` when given.
 * A `before` the mirror doesn't hold answers none.
 */
export async function listCommits({ db, scope }: Mirror, { before, limit }: { before?: string; limit: number }): Promise<ListedCommit[]> {
  const { results } = await db.prepare(`SELECT c.sha, c.message, c.author_name, c.author_login, c.committed_at, c.files, c.files_complete,
      (SELECT substr(e.owner, 9) FROM submissions_edits e
        LEFT JOIN submissions_pulls p ON e.kind = 'pull-request' AND p.scope = e.scope AND p.number = e.pull_number
        WHERE e.scope = c.scope AND e.owner LIKE 'account:%'
          AND ((e.kind = 'commit' AND e.commit_sha = c.sha) OR (p.merged_at IS NOT NULL AND p.merge_commit = c.sha))
        ORDER BY e.saved_at LIMIT 1) AS account
    FROM submissions_commits c
    WHERE c.scope = ?1 AND (?2 IS NULL OR (c.committed_at, c.sha) < (SELECT committed_at, sha FROM submissions_commits WHERE scope = ?1 AND sha = ?2))
    ORDER BY c.committed_at DESC, c.sha DESC
    LIMIT ?3`)
    .bind(scope, before ?? null, limit)
    .all<{ sha: string; message: string; author_name: string; author_login: string | null; committed_at: string; files: string | null; files_complete: number; account: string | null }>();
  return results.map((row) => ({
    sha: row.sha,
    message: row.message,
    authorName: row.author_name,
    authorLogin: row.author_login,
    committedAt: row.committed_at,
    files: row.files === null ? null : JSON.parse(row.files) as string[],
    allFiles: row.files !== null && row.files_complete === 1,
    account: row.account,
  }));
}

/** The content branch's name as deliveries or a poll last said, for a vault that leaves it to the default branch. */
export async function readBranch({ db, scope }: Mirror): Promise<string | undefined> {
  const { results: [row] } = await db.prepare("SELECT branch FROM submissions_sync WHERE scope = ?").bind(scope).all<{ branch: string | null }>();
  return row?.branch ?? undefined;
}
