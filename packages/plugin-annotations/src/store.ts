/**
 * Annotations in D1. The plugin owns its schema: {@link migrate} brings any database up to date on first use.
 */
import type { Identity } from "@svartz/auth";
import type { Anchor } from "./anchor";

/** The slice of Cloudflare's `D1Database` this store uses. */
export interface Database {
  prepare(query: string): Statement;
  batch(statements: Statement[]): Promise<Array<{ results: unknown[] }>>;
}

export interface Statement {
  bind(...values: unknown[]): Statement;
  all<Row = Record<string, unknown>>(): Promise<{ results: Row[] }>;
  run(): Promise<unknown>;
}

/** Someone who agreed with a comment with **+1**. */
export interface Agreement {
  readonly author: Identity;
  readonly createdAt: string;
}

interface AnnotationBase {
  readonly id: string;
  readonly anchor: Anchor;
  readonly author: Identity;
  /** The reputation of the site account the author's sign-in is linked to; absent without one. */
  readonly reputation?: number;
  /** ISO 8601. */
  readonly createdAt: string;
  /** Oldest first. Only comments collect agreements. */
  readonly agreements: readonly Agreement[];
}

/** A comment or reaction on a passage, as `GET <mount>/_svartz/annotations/?page=` lists it. */
export type Annotation =
  | (AnnotationBase & { readonly kind: "comment"; readonly body: string })
  | (AnnotationBase & { readonly kind: "reaction"; readonly reaction: string });

const MIGRATIONS_TABLE = "svartz_annotations_migrations";

/**
 * Each entry is one schema version, applied in order and recorded in {@link MIGRATIONS_TABLE}. Append new versions;
 * never edit an applied one. Two first requests can race to apply the same version, so statements must be safe to
 * run twice (`IF NOT EXISTS`) wherever SQLite allows.
 */
const MIGRATIONS: readonly (readonly string[])[] = [
  [
    `CREATE TABLE IF NOT EXISTS identities (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      name TEXT NOT NULL,
      handle TEXT,
      avatar_url TEXT,
      profile_url TEXT,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS annotations (
      id TEXT PRIMARY KEY,
      vault TEXT NOT NULL,
      page TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('reaction', 'comment')),
      reaction TEXT CHECK ((kind = 'reaction') = (reaction IS NOT NULL)),
      body TEXT CHECK ((kind = 'comment') = (body IS NOT NULL)),
      exact TEXT NOT NULL,
      prefix TEXT NOT NULL,
      suffix TEXT NOT NULL,
      start INTEGER NOT NULL,
      "end" INTEGER NOT NULL,
      author_id TEXT NOT NULL REFERENCES identities (id),
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS annotations_by_page ON annotations (vault, page, created_at)`,
    // Reacting twice with the same reaction to the same passage toggles it off instead.
    `CREATE UNIQUE INDEX IF NOT EXISTS annotations_one_reaction
      ON annotations (vault, page, author_id, reaction, start, "end") WHERE kind = 'reaction'`,
    `CREATE TABLE IF NOT EXISTS agreements (
      annotation_id TEXT NOT NULL REFERENCES annotations (id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES identities (id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (annotation_id, author_id)
    )`,
  ],
  [
    // Writes per reader per clock hour, for {@link spendWrite}. `window_start` leads the key so sweeping past hours is
    // an index range, and nothing references identities: a refused first write has no identity row yet.
    `CREATE TABLE IF NOT EXISTS write_counts (
      window_start INTEGER NOT NULL,
      identity_id TEXT NOT NULL,
      writes INTEGER NOT NULL,
      PRIMARY KEY (window_start, identity_id)
    )`,
  ],
  [
    // A comment's agreements' version: it grows with every change to them, in the batch that makes it, so reputation
    // can tell a +1 read before a later change from one read after it. No row is version 0.
    `CREATE TABLE IF NOT EXISTS agreement_versions (
      annotation_id TEXT PRIMARY KEY REFERENCES annotations (id) ON DELETE CASCADE,
      version INTEGER NOT NULL
    )`,
  ],
  [
    // Comments a moderator hid, and when: they stay stored for the report about them, and no list shows them. A table
    // rather than a column, because SQLite has no ADD COLUMN IF NOT EXISTS for racing isolates to run twice.
    `CREATE TABLE IF NOT EXISTS hidden_annotations (
      annotation_id TEXT PRIMARY KEY REFERENCES annotations (id) ON DELETE CASCADE,
      hidden_at TEXT NOT NULL
    )`,
  ],
];

/** SQL true when annotation `a` is hidden. */
const HIDDEN = "EXISTS (SELECT 1 FROM hidden_annotations h WHERE h.annotation_id = a.id)";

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
    await db.batch([
      ...statements.map((statement) => db.prepare(statement)),
      db.prepare(`INSERT OR IGNORE INTO ${MIGRATIONS_TABLE} (version, applied_at) VALUES (?, ?)`).bind(version, new Date().toISOString()),
    ]);
  }
}

const HOUR_MS = 3_600_000;
const MS_PER_SECOND = 1000;

/**
 * Spend one of `identity`'s `limit` writes in the current clock hour, or answer the seconds until that hour ends when
 * none are left. One upsert counts and stops at `limit`, so isolates racing on the same database can't overspend.
 * Past hours are swept in the same batch.
 */
export async function spendWrite(db: Database, identity: string, limit: number): Promise<number | undefined> {
  const now = Date.now();
  const windowStart = now - now % HOUR_MS;
  const [, spent] = await db.batch([
    db.prepare("DELETE FROM write_counts WHERE window_start < ?").bind(windowStart),
    // An exhausted row fails the update's WHERE, so RETURNING answers nothing.
    db.prepare(`INSERT INTO write_counts (window_start, identity_id, writes) VALUES (?1, ?2, 1)
      ON CONFLICT (window_start, identity_id) DO UPDATE SET writes = writes + 1 WHERE writes < ?3
      RETURNING writes`).bind(windowStart, identity, limit),
  ]);
  return spent!.results.length > 0 ? undefined : Math.ceil((windowStart + HOUR_MS - now) / MS_PER_SECOND);
}

interface IdentityRow {
  author_id: string;
  provider: Identity["provider"];
  name: string;
  handle: string | null;
  avatar_url: string | null;
  profile_url: string | null;
}

interface AnnotationRow extends IdentityRow {
  id: string;
  kind: Annotation["kind"];
  reaction: string | null;
  body: string | null;
  exact: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  created_at: string;
}

interface AgreementRow extends IdentityRow {
  annotation_id: string;
  created_at: string;
}

const AUTHOR_COLUMNS = "i.id AS author_id, i.provider, i.name, i.handle, i.avatar_url, i.profile_url";

function identityOf(row: IdentityRow): Identity {
  return {
    id: row.author_id,
    provider: row.provider,
    name: row.name,
    ...row.handle !== null && { handle: row.handle },
    ...row.avatar_url !== null && { avatarUrl: row.avatar_url },
    ...row.profile_url !== null && { profileUrl: row.profile_url },
  };
}

const agreementOf = (row: AgreementRow): Agreement => ({ author: identityOf(row), createdAt: row.created_at });

/**
 * Refresh `author`'s identity row with what their session says now: name, handle, avatar and profile link, nothing
 * more. Batched with the write it accompanies, so nothing lands without its author.
 */
function upsertIdentity(db: Database, author: Identity, at: string): Statement {
  return db.prepare(`INSERT INTO identities (id, provider, name, handle, avatar_url, profile_url, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
    ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, name = excluded.name, handle = excluded.handle,
      avatar_url = excluded.avatar_url, profile_url = excluded.profile_url, updated_at = excluded.updated_at`)
    .bind(author.id, author.provider, author.name, author.handle ?? null, author.avatarUrl ?? null, author.profileUrl ?? null, at);
}

/** `author` as the store keeps and lists them: only the fields {@link upsertIdentity} writes. */
const stored = (author: Identity): Identity => identityOf({
  author_id: author.id,
  provider: author.provider,
  name: author.name,
  handle: author.handle ?? null,
  avatar_url: author.avatarUrl ?? null,
  profile_url: author.profileUrl ?? null,
});

/** A comment as a reader posts it; the store adds its id and time. */
export interface NewComment {
  readonly vault: string;
  readonly page: string;
  readonly anchor: Anchor;
  readonly body: string;
  readonly author: Identity;
}

/** Store `comment`, refreshing its author's identity row in the same batch. */
export async function createComment(db: Database, { vault, page, anchor, body, author }: NewComment): Promise<Annotation> {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await db.batch([
    upsertIdentity(db, author, createdAt),
    db.prepare(`INSERT INTO annotations (id, vault, page, kind, body, exact, prefix, suffix, start, "end", author_id, created_at)
      VALUES (?, ?, ?, 'comment', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, vault, page, body, anchor.exact, anchor.prefix, anchor.suffix, anchor.start, anchor.end, author.id, createdAt),
  ]);
  return { id, kind: "comment", body, anchor, author: stored(author), createdAt, agreements: [] };
}

/** A reader agreeing with a comment (`agreed: true`), or taking it back. */
export interface AgreementChange {
  readonly vault: string;
  readonly annotation: string;
  readonly author: Identity;
  readonly agreed: boolean;
}

/**
 * Make `author`'s agreement with `annotation` what `agreed` says, and answer the comment's agreements after the change,
 * oldest first. Setting a state rather than flipping one makes a retried request harmless, and the primary key keeps
 * racing requests to one agreement each. Answers `"missing"` when `vault` has no such annotation and `"reaction"` when
 * it isn't a comment, changing nothing.
 */
export async function setAgreement(db: Database, { vault, annotation, author, agreed }: AgreementChange): Promise<Agreement[] | "missing" | "reaction"> {
  const { results: [target] } = await db.prepare(`SELECT kind FROM annotations a WHERE id = ? AND vault = ? AND NOT ${HIDDEN}`)
    .bind(annotation, vault).all<{ kind: Annotation["kind"] }>();
  if (!target) return "missing";
  if (target.kind !== "comment") return "reaction";

  const createdAt = new Date().toISOString();
  // Taking an agreement back stores nothing about the reader, so it doesn't refresh their identity.
  const change = agreed
    ? [
      upsertIdentity(db, author, createdAt),
      // Through the comment itself, so a comment deleted since the check above gains nothing.
      db.prepare(`INSERT INTO agreements (annotation_id, author_id, created_at)
        SELECT id, ?2, ?3 FROM annotations a WHERE id = ?1 AND kind = 'comment' AND NOT ${HIDDEN}
        ON CONFLICT (annotation_id, author_id) DO NOTHING`).bind(annotation, author.id, createdAt),
    ]
    : [db.prepare("DELETE FROM agreements WHERE annotation_id = ? AND author_id = ?").bind(annotation, author.id)];
  const answers = await db.batch([
    ...change,
    db.prepare(`INSERT INTO agreement_versions (annotation_id, version) SELECT id, 1 FROM annotations WHERE id = ?
      ON CONFLICT (annotation_id) DO UPDATE SET version = version + 1`).bind(annotation),
    db.prepare(`SELECT g.annotation_id, g.created_at, ${AUTHOR_COLUMNS}
      FROM agreements g JOIN identities i ON i.id = g.author_id
      WHERE g.annotation_id = ?
      ORDER BY g.created_at`).bind(annotation),
  ]);
  return (answers.at(-1)!.results as AgreementRow[]).map(agreementOf);
}

/**
 * Who wrote comment `annotation` of `vault` (their identity id), whether any of `identities` agrees with it (one
 * person's +1, whichever of their sign-ins gave it), and its agreements' version, in one read so the three agree;
 * `undefined` when the vault has no such annotation.
 */
export async function readAgreement(db: Database, vault: string, annotation: string, identities: readonly string[]): Promise<{ author: string; agreed: boolean; version: number } | undefined> {
  const { results: [row] } = await db.prepare(`SELECT a.author_id, COALESCE(v.version, 0) AS version,
      EXISTS (SELECT 1 FROM agreements g WHERE g.annotation_id = a.id AND g.author_id IN (SELECT value FROM json_each(?3))) AS agreed
    FROM annotations a LEFT JOIN agreement_versions v ON v.annotation_id = a.id WHERE a.id = ?1 AND a.vault = ?2`)
    .bind(annotation, vault, JSON.stringify(identities)).all<{ author_id: string; version: number; agreed: number }>();
  return row && { author: row.author_id, agreed: row.agreed === 1, version: row.version };
}

/** Who wrote annotation `annotation` of `vault` (their identity id) and on which page, or `undefined` when it has none. */
export async function findAnnotation(db: Database, vault: string, annotation: string): Promise<{ author: string; page: string } | undefined> {
  const { results: [target] } = await db.prepare("SELECT author_id, page FROM annotations WHERE id = ? AND vault = ?")
    .bind(annotation, vault).all<{ author_id: string; page: string }>();
  return target && { author: target.author_id, page: target.page };
}

/** Delete `annotation` of `vault` and its agreements in one batch. Deleting one already gone changes nothing. */
export async function deleteAnnotation(db: Database, vault: string, annotation: string): Promise<void> {
  // Agreements and the hidden mark first and explicitly, rather than trusting the foreign keys' cascade to be enforced.
  await db.batch([
    db.prepare("DELETE FROM agreements WHERE annotation_id = (SELECT id FROM annotations WHERE id = ? AND vault = ?)").bind(annotation, vault),
    db.prepare("DELETE FROM hidden_annotations WHERE annotation_id = (SELECT id FROM annotations WHERE id = ? AND vault = ?)").bind(annotation, vault),
    db.prepare("DELETE FROM annotations WHERE id = ? AND vault = ?").bind(annotation, vault),
  ]);
}

/** A comment as a report about it shows it to moderators, hidden or not. */
export interface ReportedComment {
  readonly id: string;
  /** The note it's on, as annotations key it: the note's slug. */
  readonly page: string;
  readonly body: string;
  readonly author: Identity;
  readonly createdAt: string;
  /** Whether a moderator hid it: no list shows it, and nobody can +1 it. */
  readonly hidden: boolean;
}

/** Comment `annotation` of `vault`, hidden or not; `undefined` when `vault` has no such comment. */
export async function readComment(db: Database, vault: string, annotation: string): Promise<ReportedComment | undefined> {
  return (await readComments(db, vault, [annotation])).get(annotation);
}

/** {@link readComment} for each of `annotations` in one query, by id; ids `vault` has no comment for are absent. */
export async function readComments(db: Database, vault: string, annotations: readonly string[]): Promise<Map<string, ReportedComment>> {
  if (annotations.length === 0) return new Map();
  const { results } = await db.prepare(`SELECT a.id, a.page, a.body, a.created_at, ${HIDDEN} AS hidden, ${AUTHOR_COLUMNS}
    FROM annotations a JOIN identities i ON i.id = a.author_id
    WHERE a.id IN (SELECT value FROM json_each(?)) AND a.vault = ? AND a.kind = 'comment'`)
    .bind(JSON.stringify(annotations), vault).all<IdentityRow & { id: string; page: string; body: string; created_at: string; hidden: number }>();
  return new Map(results.map((row) => [row.id, { id: row.id, page: row.page, body: row.body, author: identityOf(row), createdAt: row.created_at, hidden: row.hidden === 1 }]));
}

/**
 * The statement that hides `annotation` of `vault` at `at`, for the batch that records who hid it, right after it. On a
 * comment already hidden, or gone, it changes nothing, so the record after it is skipped.
 */
export function hideStatement(db: Database, vault: string, annotation: string, at: string): Statement {
  return db.prepare(`INSERT INTO hidden_annotations (annotation_id, hidden_at) SELECT id, ? FROM annotations WHERE id = ? AND vault = ?
    ON CONFLICT (annotation_id) DO NOTHING`).bind(at, annotation, vault);
}

/**
 * The statement that shows hidden `annotation` of `vault` again, for the batch that records who did, right after it. On
 * a comment that isn't hidden, or is gone, it changes nothing, so the record after it is skipped.
 */
export function unhideStatement(db: Database, vault: string, annotation: string): Statement {
  return db.prepare("DELETE FROM hidden_annotations WHERE annotation_id = (SELECT id FROM annotations WHERE id = ? AND vault = ?)")
    .bind(annotation, vault);
}

/** Every annotation on `page` of `vault` that isn't hidden, oldest first, with its author and agreements. */
export async function listPage(db: Database, vault: string, page: string): Promise<Annotation[]> {
  const [annotationRows, agreementRows] = await db.batch([
    db.prepare(`SELECT a.id, a.kind, a.reaction, a.body, a.exact, a.prefix, a.suffix, a.start, a."end", a.created_at, ${AUTHOR_COLUMNS}
      FROM annotations a JOIN identities i ON i.id = a.author_id
      WHERE a.vault = ?1 AND a.page = ?2 AND NOT ${HIDDEN}
      ORDER BY a.created_at, a.id`).bind(vault, page),
    db.prepare(`SELECT g.annotation_id, g.created_at, ${AUTHOR_COLUMNS}
      FROM agreements g JOIN annotations a ON a.id = g.annotation_id JOIN identities i ON i.id = g.author_id
      WHERE a.vault = ?1 AND a.page = ?2 AND NOT ${HIDDEN}
      ORDER BY g.created_at`).bind(vault, page),
  ]);

  const agreements = new Map<string, Agreement[]>();
  for (const row of agreementRows!.results as AgreementRow[]) {
    const list = agreements.get(row.annotation_id) ?? [];
    list.push(agreementOf(row));
    agreements.set(row.annotation_id, list);
  }

  return (annotationRows!.results as AnnotationRow[]).map((row) => {
    const base = {
      id: row.id,
      anchor: { exact: row.exact, prefix: row.prefix, suffix: row.suffix, start: row.start, end: row.end },
      author: identityOf(row),
      createdAt: row.created_at,
      agreements: agreements.get(row.id) ?? [],
    };
    return row.kind === "comment" ? { ...base, kind: "comment", body: row.body! } : { ...base, kind: "reaction", reaction: row.reaction! };
  });
}
