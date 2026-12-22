import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accountId, ADA, ALAN, createDatabase, createSite, grant, GRACE, ORIGIN, PAGES, seedComment, seedCommit, seedPull, seedSubmission, seedUpload, signIn, type Database, type Site, type SiteOptions,
} from "./harness";
import type { Bucket } from "@svartz/plugin-media/server";
import { fileReport, migrate } from "../src/store";

const ENDPOINT = "/notes/_svartz/moderation";
const PANEL = "/notes/-/dashboard/moderation/reports/";
const SHA = "3a1f9c0e5b7d2468ace013579bdf2468ace01357";

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(disposers.splice(0).map((dispose) => dispose()));
});

/**
 * A site where Ada reads, Alan handles reports, and Grace wrote comment c1 on garden. Everyone has an account; only Alan
 * holds `moderation:reports:read`.
 */
async function moderated(options: SiteOptions = {}) {
  const { db, dispose } = await createDatabase();
  disposers.push(dispose);
  const site = createSite(db, options);
  const people = { ada: await signIn(site, ADA), alan: await signIn(site, ALAN), grace: await signIn(site, GRACE) };
  await grant(db, "alan", "moderation:reports:read");
  if (options.annotations !== false) await seedComment(site, db, GRACE);
  return { db, site, ...people };
}

const report = (site: Site, cookie: string, target: unknown, reason: unknown = "Spam.", origin = ORIGIN) =>
  site.fetch(`${ENDPOINT}/reports/`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ target, reason }),
  });

const post = (site: Site, cookie: string, path: string, form: Record<string, string> = {}, origin = ORIGIN) =>
  site.fetch(path, { method: "POST", headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });

/** The panel as `cookie`'s holder sees it, as a document; `undefined` when they get the 404. */
async function panel(site: Site, cookie: string, query = "") {
  const result = await site.page(`${PANEL}${query}`, cookie);
  if (!result || "redirect" in result) return undefined;
  return result.html;
}

/** Every stored report; none before a request has created the table. */
async function reports(db: Database) {
  const { results: [table] } = await db.prepare("SELECT name FROM sqlite_schema WHERE name = 'moderation_reports'").all();
  if (!table) return [];
  return (await db.prepare("SELECT target_kind, target_id, reason, state, closed_by FROM moderation_reports ORDER BY created_at").all()).results;
}
const audited = async (db: Database) => (await db.prepare("SELECT actor_handle, action, target, detail FROM auth_audit ORDER BY id").all()).results;

describe("a report's life", () => {
  // Proves the lifecycle: a reader reports, a moderator sees it with its context and resolves it, and the log says who.
  it("goes from a reader to the queue, and out of it once a moderator resolves it, on the record", async () => {
    const { db, site, ada, alan } = await moderated();

    const filed = await report(site, ada, { kind: "page", id: "garden" }, "  Vandalised:\nthe intro is gone.  ");

    expect(filed.status).toBe(201);
    const { report: { id } } = await filed.json() as { report: { id: string } };
    const queue = await panel(site, alan);
    expect(queue).toContain(`id="report-${id}"`);
    expect(queue).toContain('<a href="/notes/garden/">Garden</a>');
    expect(queue).toContain("Vandalised:\nthe intro is gone.");
    expect(queue).toContain(`action="${ENDPOINT}/reports/${id}/resolve/"`);

    const resolved = await post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`);

    expect(resolved.status).toBe(303);
    expect(resolved.headers.get("location")).toBe(`${PANEL}?status=resolved#report-${id}`);
    expect(await reports(db)).toEqual([{ target_kind: "page", target_id: "garden", reason: "Vandalised:\nthe intro is gone.", state: "resolved", closed_by: "alan" }]);
    expect(await audited(db)).toEqual([{
      actor_handle: "alan", action: "moderation:report:resolve", target: `report:${id}`, detail: JSON.stringify({ vault: "notes", target: "page:garden" }),
    }]);
    expect(await panel(site, alan)).toContain("No open reports.");
    expect(await panel(site, alan, "?view=closed")).toMatch(/Resolved by @alan, <time/);
  });

  it("is dismissed when there's nothing to do, and closes once, whoever is second", async () => {
    const { db, site, ada, alan } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "account", id: "grace" })).json() as { report: { id: string } };

    expect((await post(site, alan, `${ENDPOINT}/reports/${id}/dismiss/`)).headers.get("location")).toBe(`${PANEL}?status=dismissed#report-${id}`);
    const second = await post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`);

    expect(second.headers.get("location")).toBe(`${PANEL}?status=already-closed#report-${id}`);
    expect(await reports(db)).toEqual([expect.objectContaining({ state: "dismissed" })]);
    expect((await audited(db)).map(({ action }) => action)).toEqual(["moderation:report:dismiss"]);
  });

  // Proves the write decides a race: both moderators read the report open, and only one closes it on the record.
  it("closes once when resolve and dismiss arrive together", async () => {
    const { db, dispose } = await createDatabase();
    disposers.push(dispose);
    // Holds each read of one report until two requests have read it, as when two moderators click at once.
    let waiting: Array<() => void> | undefined;
    const racing: Database = {
      batch: (statements) => db.batch(statements),
      prepare(query) {
        const statement = db.prepare(query);
        if (!/^SELECT .* FROM moderation_reports WHERE id = \?/.test(query)) return statement;
        return {
          ...statement,
          bind: (...values) => {
            const bound = statement.bind(...values);
            return {
              ...bound,
              all: async () => {
                if (waiting) {
                  const arrived = new Promise<void>((release) => waiting!.push(release));
                  if (waiting.length === 2) {
                    waiting.forEach((release) => release());
                    waiting = undefined;
                  }
                  await arrived;
                }
                return bound.all();
              },
            } as typeof bound;
          },
        };
      },
    };
    const site = createSite(racing, { annotations: false });
    const [ada, alan, grace] = [await signIn(site, ADA), await signIn(site, ALAN), await signIn(site, GRACE)];
    await grant(db, "alan", "moderation:reports:read");
    await grant(db, "grace", "moderation:reports:read");
    const { report: { id } } = await (await report(site, ada, { kind: "page", id: "garden" })).json() as { report: { id: string } };

    waiting = [];
    const answers = await Promise.all([
      post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`),
      post(site, grace, `${ENDPOINT}/reports/${id}/dismiss/`),
    ]);

    const statuses = answers.map((answer) => new URL(answer.headers.get("location")!, ORIGIN).searchParams.get("status"));
    expect(statuses.filter((status) => status === "already-closed")).toHaveLength(1);
    const [stored] = await reports(db) as Array<{ state: string }>;
    expect(statuses).toContain(stored!.state);
    expect((await audited(db)).map(({ action }) => action)).toEqual([`moderation:report:${stored!.state === "resolved" ? "resolve" : "dismiss"}`]);
  });

  it("keeps one open report per reader per target, and queues each reader's", async () => {
    const { db, site, ada, grace } = await moderated();

    const first = await (await report(site, ada, { kind: "page", id: "garden" })).json();
    const again = await (await report(site, ada, { kind: "page", id: "garden" }, "Still spam.")).json();
    await report(site, grace, { kind: "page", id: "garden" });

    expect(again).toEqual(first);
    expect(await reports(db)).toHaveLength(2);
  });

  // Proves the moderator never learns who reported, so a moderator who is reported can't either.
  it("never shows who reported", async () => {
    const { site, ada, alan } = await moderated();
    await report(site, ada, { kind: "account", id: "alan" });

    const queue = await panel(site, alan);

    expect(queue).toContain("@alan");
    // Whole words: the page also holds random IDs, and hex can spell "ada".
    expect(queue).not.toMatch(/\bada\b|Lovelace/i);
  });

  it("escapes everything readers wrote", async () => {
    const { site, ada, alan } = await moderated();
    await report(site, ada, { kind: "annotation", id: "c1" }, '<img src=x onerror="alert(1)">');

    const queue = await panel(site, alan);

    expect(queue).toContain("&#60;img src=x onerror=&#34;alert(1)&#34;&#62;");
    expect(queue).toContain("Cheap pills at &#60;a href=x&#62;spam&#60;/a&#62;");
    expect(queue).not.toContain("<img");
  });

  // Proves a close and its entry land together: no entry, no close.
  it("leaves the report open when auth's log can't take the entry", async () => {
    const { db, site, ada, alan } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "page", id: "garden" })).json() as { report: { id: string } };
    await db.prepare("ALTER TABLE auth_audit RENAME TO auth_audit_gone").run();

    await expect(post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`)).rejects.toThrow(/auth_audit/);
    expect(await reports(db)).toEqual([expect.objectContaining({ state: "open", closed_by: null })]);
  });
});

describe("what can be reported", () => {
  it.each([
    ["a published page", { kind: "page", id: "garden" }, 201],
    ["a page the build didn't publish", { kind: "page", id: "secret" }, 404],
    ["a page named like a property every object has", { kind: "page", id: "constructor" }, 404],
    ["a page named toString", { kind: "page", id: "toString" }, 404],
    ["a page named __proto__", { kind: "page", id: "__proto__" }, 404],
    ["a comment", { kind: "annotation", id: "c1" }, 201],
    ["a comment this vault doesn't have", { kind: "annotation", id: "c9" }, 404],
    ["an account", { kind: "account", id: "grace" }, 201],
    ["an account nobody has", { kind: "account", id: "nobody" }, 404],
    ["a submission", { kind: "submission", id: "42" }, 201],
    ["a submission by anything but its number", { kind: "submission", id: "42; DROP" }, 400],
    ["a commit", { kind: "commit", id: SHA }, 201],
    ["a commit by a short SHA", { kind: "commit", id: SHA.slice(0, 7) }, 400],
    ["something else", { kind: "group", id: "x" }, 400],
    ["nothing", undefined, 400],
  ])("%s answers %i", async (_case, target, status) => {
    const { db, site, ada } = await moderated();

    expect((await report(site, ada, target)).status).toBe(status);
    expect(await reports(db)).toHaveLength(status === 201 ? 1 : 0);
  });

  it("refuses a comment a moderator hid", async () => {
    const { site, ada, alan, db } = await moderated();
    await grant(db, "alan", "annotations:comments:delete");
    await post(site, alan, "/notes/_svartz/annotations/c1/hide/", { returnTo: PANEL });

    expect((await report(site, ada, { kind: "annotation", id: "c1" })).status).toBe(404);
  });

  // Proves a comment is reportable only where readers can see it: on a page the build still publishes unprotected.
  it("refuses a comment on a page the build no longer publishes", async () => {
    const { db, ada } = await moderated();
    const protectedGarden = createSite(db, { pages: { "users/grace": PAGES["users/grace"] } });

    const answer = await report(protectedGarden, ada, { kind: "annotation", id: "c1" });

    expect(answer.status).toBe(404);
    expect(await answer.json()).toEqual({ error: "not_found", message: "This comment has been deleted." });
    expect(await reports(db)).toEqual([]);
  });

  it.each([
    ["comments without annotations", { annotations: false }, { kind: "annotation", id: "c1" }],
    ["submissions without submissions", { submissions: false }, { kind: "submission", id: "42" }],
    ["commits without submissions", { submissions: false }, { kind: "commit", id: SHA }],
  ] as const)("refuses %s on the vault", async (_case, options, target) => {
    const { site, ada } = await moderated(options);

    expect((await report(site, ada, target)).status).toBe(400);
  });

  it("stores an account under its current handle", async () => {
    const { db, site, ada, grace } = await moderated();
    await post(site, grace, "/notes/_svartz/auth/account/profile/", { name: "Grace Hopper", handle: "amazing-grace" });

    expect((await report(site, ada, { kind: "account", id: "grace" })).status).toBe(201);
    expect(await reports(db)).toEqual([expect.objectContaining({ target_id: "amazing-grace" })]);
  });
});

describe("who may report", () => {
  it.each([
    ["from another site", { origin: "https://evil.test" }, 403],
    ["signed out", { signedOut: true }, 401],
  ] as const)("refuses a report %s", async (_case, { origin, signedOut }: { origin?: string; signedOut?: boolean }, status) => {
    const { db, site, ada } = await moderated();

    expect((await report(site, signedOut ? "" : ada, { kind: "page", id: "garden" }, "Spam.", origin)).status).toBe(status);
    expect(await reports(db)).toEqual([]);
  });

  it("refuses a reader a grant denies reporting", async () => {
    const { db, site, ada } = await moderated();
    await grant(db, "ada", "moderation:reports:write", "vault:notes", "deny");

    expect((await report(site, ada, { kind: "page", id: "garden" })).status).toBe(403);
  });

  it.each([
    ["no reason", "  ", 400, "Say what's wrong before sending."],
    ["a reason over 1,000 characters", "x".repeat(1001), 400, "Keep the reason to 1,000 characters."],
    ["a reason that isn't text", 42, 400, "Say what's wrong before sending."],
  ])("refuses %s", async (_case, reason, status, message) => {
    const { site, ada } = await moderated();

    const answer = await report(site, ada, { kind: "page", id: "garden" }, reason);

    expect(answer.status).toBe(status);
    expect(await answer.json()).toEqual({ error: "invalid_reason", message });
  });

  it("refuses a body over 16 KiB without reading it all", async () => {
    const { site, ada } = await moderated();

    expect((await report(site, ada, { kind: "page", id: "garden" }, "x".repeat(20_000))).status).toBe(413);
  });

  it("spends one of the reader's reports an hour on every attempt, and says when to come back", async () => {
    const { db, site, ada, grace } = await moderated({ reportsPerHour: 2 });
    const hour = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
    vi.spyOn(Date, "now").mockReturnValue(hour + 30 * 60_000);
    await report(site, ada, { kind: "page", id: "nowhere" });
    await report(site, ada, { kind: "page", id: "garden" });

    const refused = await report(site, ada, { kind: "account", id: "grace" });

    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("1800");
    expect(await refused.json()).toEqual({ error: "rate_limited", message: "You've sent a lot of reports. Try again in 30 minutes.", retryAfter: 1800 });
    expect((await report(site, grace, { kind: "page", id: "garden" })).status).toBe(201);
    expect(await reports(db)).toHaveLength(2);
  });

  it("answers 503 on a site without accounts", async () => {
    const { db, dispose } = await createDatabase();
    disposers.push(dispose);
    const site = createSite(db, { accounts: false });

    expect((await report(site, "", { kind: "page", id: "garden" })).status).toBe(503);
  });
});

describe("the Reports panel", () => {
  // Proves the panel gate on the server: without moderation:reports:read there's no panel, and its routes refuse.
  it("is only for moderators, and so are its routes", async () => {
    const { db, site, ada } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "page", id: "garden" })).json() as { report: { id: string } };

    expect(await panel(site, ada)).toBeUndefined();
    expect(await panel(site, "")).toBeUndefined();
    expect((await post(site, ada, `${ENDPOINT}/reports/${id}/resolve/`)).status).toBe(403);
    expect((await post(site, "", `${ENDPOINT}/reports/${id}/dismiss/`)).status).toBe(401);
    expect(await reports(db)).toEqual([expect.objectContaining({ state: "open" })]);
    expect(await audited(db)).toEqual([]);
  });

  // Proves handling reports is administrative: owning a group linked to the whole vault gives its content, not this.
  it("stays closed to the owner of a group linked to the vault", async () => {
    const { db, site, ada } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "page", id: "garden" })).json() as { report: { id: string } };
    await db.batch([
      db.prepare("INSERT INTO auth_groups (name, display_name, created_at) VALUES ('gardeners', 'Gardeners', '2026-11-19T00:00:00.000Z')"),
      db.prepare(`INSERT INTO auth_group_members (group_name, account_id, owner, added_at)
        SELECT 'gardeners', id, 1, '2026-11-19T00:00:00.000Z' FROM auth_accounts WHERE handle = 'ada'`),
      db.prepare("INSERT INTO auth_group_links (group_name, object, linked_at) VALUES ('gardeners', 'vault:notes', '2026-11-19T00:00:00.000Z')"),
    ]);

    expect(await panel(site, ada)).toBeUndefined();
    expect((await post(site, ada, `${ENDPOINT}/reports/${id}/resolve/`)).status).toBe(403);
  });

  // Proves a report about a commit leads a moderator to revert what it changed: a link to that page's diff for the
  // commit, where history's Revert form is, only for who may revert the page, and only with history on the vault.
  it("offers Revert on a reported commit to whoever may revert a page it changed", async () => {
    const { db, site, ada, alan } = await moderated({ history: true });
    await seedCommit(db, SHA, ["garden.md", "garden.png"]);
    await report(site, ada, { kind: "commit", id: SHA });

    expect(await panel(site, alan)).not.toContain(">Revert<");
    await grant(db, "alan", "history:reverts:write", "page:notes/garden");
    expect(await panel(site, alan)).toContain(`<a class="sv-account-button" href="/notes/-/history/garden/?to=${SHA}#sv-history-revert" aria-describedby="report-`);

    const plain = await moderated();
    await seedCommit(plain.db, SHA, ["garden.md"]);
    await report(plain.site, plain.ada, { kind: "commit", id: SHA });
    await grant(plain.db, "alan", "moderation:accounts:write");
    expect(await panel(plain.site, plain.alan)).not.toContain(">Revert<");
  });

  it("refuses a resolve from another site", async () => {
    const { site, ada, alan } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "page", id: "garden" })).json() as { report: { id: string } };

    expect((await post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`, {}, "https://evil.test")).status).toBe(403);
  });

  // Proves vault isolation: another vault sharing the database neither lists nor closes this vault's reports.
  it("keeps each vault's reports to itself", async () => {
    const { db, site, ada } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "page", id: "garden" })).json() as { report: { id: string } };
    const docs = createSite(db, { vault: "docs" });
    const alan = await signIn(docs, ALAN);
    await grant(db, "alan", "moderation:reports:read", "site");

    expect(await panel(docs, alan)).toContain("No open reports.");
    expect((await post(docs, alan, `${ENDPOINT}/reports/${id}/resolve/`)).status).toBe(404);
  });

  // Proves hiding goes through annotations' own route and permission, and lands in the log; resolving stays separate.
  it("hides a comment through annotations for a moderator who may delete comments", async () => {
    const { db, site, ada, alan } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "annotation", id: "c1" })).json() as { report: { id: string } };
    expect(await panel(site, alan)).not.toContain("Hide comment");
    await grant(db, "alan", "annotations:comments:delete");

    const queue = await panel(site, alan);
    const form = /<form method="post" action="([^"]+)"><input type="hidden" name="returnTo" value="([^"]+)">/.exec(queue!);
    expect(queue).toContain("Hide comment");
    expect(form?.[1]).toBe("/notes/_svartz/annotations/c1/hide/");

    const hidden = await post(site, alan, form![1]!, { returnTo: form![2]! });

    expect(hidden.headers.get("location")).toBe(`${PANEL}?status=hidden#report-${id}`);
    expect((await (await site.fetch("/notes/_svartz/annotations/?page=garden")).json() as { annotations: unknown[] }).annotations).toEqual([]);
    const after = await panel(site, alan, "?status=hidden");
    expect(after).toContain("Comment hidden.");
    expect(after).toContain('<span class="sv-account-tag">Hidden</span>');
    expect(after).not.toContain("Hide comment");
    expect(await reports(db)).toEqual([expect.objectContaining({ state: "open" })]);
    expect((await audited(db)).map(({ action }) => action)).toEqual(["annotations:comment:hide"]);
  });

  // Proves a moderator can take a hide back where they'd look for it: on the report about the comment, closed by now.
  it("unhides a comment from its closed report, and offers it only to whoever may hide it", async () => {
    const { db, site, ada, alan } = await moderated();
    const { report: { id } } = await (await report(site, ada, { kind: "annotation", id: "c1" })).json() as { report: { id: string } };
    await grant(db, "alan", "annotations:comments:delete");
    await post(site, alan, "/notes/_svartz/annotations/c1/hide/", { returnTo: PANEL });
    expect(await panel(site, alan)).toContain("Unhide comment");
    await post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`);

    const closed = await panel(site, alan, "?view=closed");
    const form = /<form method="post" action="([^"]+)"><input type="hidden" name="returnTo" value="([^"]+)"><button[^>]*>Unhide comment</.exec(closed!);
    expect(form?.[1]).toBe("/notes/_svartz/annotations/c1/unhide/");
    expect(closed).not.toContain("Suspend");
    const unhidden = await post(site, alan, form![1]!, { returnTo: form![2]!.replaceAll("&#38;", "&") });

    expect(unhidden.headers.get("location")).toBe(`${PANEL}?view=closed&status=unhidden#report-${id}`);
    expect((await (await site.fetch("/notes/_svartz/annotations/?page=garden")).json() as { annotations: unknown[] }).annotations).toHaveLength(1);
    const after = await panel(site, alan, "?view=closed&status=unhidden");
    expect(after).toContain("Comment unhidden.");
    // The report is closed: hiding the comment again takes a new one.
    expect(after).not.toMatch(/(?:Hide|Unhide) comment/);
    expect((await audited(db)).map(({ action }) => action)).toEqual(["annotations:comment:hide", "moderation:report:resolve", "annotations:comment:unhide"]);

    await db.prepare("DELETE FROM auth_grants WHERE permission = 'annotations:comments:delete'").run();
    await db.prepare("INSERT INTO hidden_annotations (annotation_id, hidden_at) VALUES ('c1', '2026-11-19T00:00:00.000Z')").run();
    expect(await panel(site, alan, "?view=closed")).not.toContain("Unhide comment");
  });

  // Proves an old hide can still be undone: closed reports page past the first 100, and unhiding comes back to the page.
  it("reaches a hidden comment's report behind a hundred newer ones", async () => {
    const { db, site, ada, alan } = await moderated();
    await grant(db, "alan", "annotations:comments:delete");
    const { report: { id } } = await (await report(site, ada, { kind: "annotation", id: "c1" })).json() as { report: { id: string } };
    await post(site, alan, "/notes/_svartz/annotations/c1/hide/", { returnTo: PANEL });
    await post(site, alan, `${ENDPOINT}/reports/${id}/dismiss/`);
    await db.batch(Array.from({ length: 100 }, (_, n) => db.prepare(`INSERT INTO moderation_reports (id, vault, target_kind, target_id, reason, reporter_id, created_at, state, closed_at, closed_by)
      VALUES (?, 'notes', 'page', 'garden', 'Spam.', 'x', '2026-11-19T00:00:00.000Z', 'resolved', ?, 'alan')`).bind(`filler-${n}`, new Date(Date.UTC(2099, 0, 1, 0, n)).toISOString())));

    const first = await panel(site, alan, "?view=closed");
    const second = await panel(site, alan, "?view=closed&page=2");

    expect(first).not.toContain("Unhide comment");
    expect(first).toContain(`${PANEL}?view=closed&#38;page=2">Older reports</a>`);
    expect(second).toContain(`value="${PANEL}?view=closed&#38;page=2&#38;status=unhidden#report-${id}"`);
    expect(second).toContain("Newer reports");
    expect(second).not.toContain("Older reports");
    expect(await panel(site, alan, "?view=closed&page=0")).toBeUndefined();
  });

  // Proves the panel offers Hide only where annotations' route can do it: with comments in the accounts database.
  it("offers no Hide when annotations keeps comments outside SVARTZ_DB", async () => {
    const { db, site, ada, alan } = await moderated({ comments: "DB" });
    await grant(db, "alan", "annotations:comments:delete");
    await report(site, ada, { kind: "annotation", id: "c1" });

    const queue = await panel(site, alan);

    expect(queue).toContain("Cheap pills");
    expect(queue).not.toContain("Hide comment");
  });

  // Proves the panel never shows moderators a comment readers can no longer see: its page went unpublished or protected.
  it("shows a report about a comment on a page no longer published without the comment", async () => {
    const { db, site, ada, alan } = await moderated();
    await report(site, ada, { kind: "annotation", id: "c1" });
    const protectedGarden = createSite(db, { pages: { "users/grace": PAGES["users/grace"] } });

    const queue = await panel(protectedGarden, alan);

    expect(queue).toContain('garden <span class="sv-account-muted">(no longer on the site)</span>');
    expect(queue).not.toContain("Cheap pills");
    expect(queue).toContain("Resolve");
  });

  it("offers to close a submission through submissions only to a moderator who may review them", async () => {
    const { db, site, ada, alan } = await moderated();
    await seedSubmission(db, 42);
    const { report: { id } } = await (await report(site, ada, { kind: "submission", id: "42" })).json() as { report: { id: string } };
    expect(await panel(site, alan)).not.toContain("Close submission");
    await grant(db, "alan", "submissions:reviews:write");

    const queue = await panel(site, alan);

    expect(queue).toContain('<a href="https://github.com/wikiplace/wikiplace.live/pull/42">Pull request #42</a>');
    expect(queue).toContain(`action="/notes/_svartz/submissions/close/"><input type="hidden" name="number" value="42"><input type="hidden" name="returnTo" value="${PANEL}?status=submission-closed#report-${id}">`);
  });

  // Proves Close shows only where submissions' route would take it: the vault's own saves, not another vault's on the repository.
  it("offers Close only on a pull request this vault's submissions saved", async () => {
    const { db, site, ada, alan } = await moderated();
    await grant(db, "alan", "submissions:reviews:write");
    await seedSubmission(db, 43, "docs");
    await report(site, ada, { kind: "submission", id: "43" });
    await report(site, ada, { kind: "submission", id: "44" });

    const queue = await panel(site, alan);

    expect(queue).toContain("Pull request #43");
    expect(queue).toContain("Pull request #44");
    expect(queue).not.toContain("Close submission");
  });

  // Proves Close follows the submission: gone once the mirror knows it was retargeted or closed on GitHub, and offered
  // with somewhere to say so should that happen after the panel was shown.
  it("offers Close only while the submission is open into the content branch", async () => {
    const { db, site, ada, alan } = await moderated();
    await grant(db, "alan", "submissions:reviews:write");
    await seedSubmission(db, 42);
    const { report: { id } } = await (await report(site, ada, { kind: "submission", id: "42" })).json() as { report: { id: string } };
    const offered = async () => (await panel(site, alan))!.includes("Close submission");

    await seedPull(db, 42);
    expect(await panel(site, alan)).toContain(`<input type="hidden" name="goneTo" value="${PANEL}?status=submission-gone#report-${id}">`);
    await seedPull(db, 42, { base: "release" });
    expect(await offered()).toBe(false);
    await seedPull(db, 42, { state: "closed" });
    expect(await offered()).toBe(false);
    expect(await panel(site, alan, "?status=submission-gone")).toContain("so it can&#39;t be closed here.");
  });

  // Proves a merge commit leads to who sent the submission it merged, as the submission's own report does, by the
  // site's record of the save alone: a commit the site has no merge for names nobody.
  it("offers to suspend the account behind a submission's merge commit", async () => {
    const { db, site, ada, alan } = await moderated();
    await grant(db, "alan", "moderation:accounts:write");
    await seedSubmission(db, 42, undefined, { owner: await accountId(db, "grace") });
    const other = "b".repeat(40);
    await report(site, ada, { kind: "commit", id: SHA });
    await report(site, ada, { kind: "commit", id: other });
    expect(await panel(site, alan)).not.toContain("Suspend");

    await seedPull(db, 42, { mergeCommit: SHA });
    const queue = await panel(site, alan);

    const about = (sha: string) => queue!.split('<li class="sv-moderation-report"').find((row) => row.includes(`/commit/${sha}`));
    expect(about(SHA)).toContain(">Suspend @grace<");
    expect(about(other)).not.toContain("Suspend");
  });

  // Proves one stored report the panel can't describe never takes the queue down for every moderator.
  it("lists the whole queue when a stored report names an inherited key or its target can't be read", async () => {
    const { db, site, ada, alan } = await moderated();
    await report(site, ada, { kind: "page", id: "garden" });
    await report(site, ada, { kind: "annotation", id: "c1" });
    await db.prepare(`INSERT INTO moderation_reports (id, vault, target_kind, target_id, reason, reporter_id, created_at)
      VALUES ('00000000-0000-4000-8000-000000000000', 'notes', 'page', 'constructor', 'Stored before the check.', 'x', '2026-11-19T00:00:00.000Z')`).run();
    expect(await panel(site, alan, "?status=constructor")).toContain('<a href="/notes/garden/">Garden</a>');
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Annotations' identities table gone: reading the comment throws.
    await db.prepare("ALTER TABLE identities RENAME TO identities_gone").run();

    const queue = await panel(site, alan);

    expect(queue).toContain('<a href="/notes/garden/">Garden</a>');
    expect(queue).toContain('constructor <span class="sv-account-muted">(no longer on the site)</span>');
    expect(queue).toContain("Couldn't show what this report is about.");
    expect(queue?.match(/<li class="sv-moderation-report"/g)).toHaveLength(3);
  });

  it("shows a report whose comment is gone, or whose plugin left the vault, without its actions", async () => {
    const { db, site, ada, alan } = await moderated();
    await grant(db, "alan", "annotations:comments:delete");
    await report(site, ada, { kind: "annotation", id: "c1" });
    await db.prepare("DELETE FROM annotations").run();

    expect(await panel(site, alan)).toContain("A comment that has since been deleted");
    const without = createSite(db, { annotations: false });
    const queue = await panel(without, alan);
    expect(queue).toContain("A comment");
    expect(queue).not.toContain("Hide comment");
    expect(queue).toContain("Resolve");
  });
});

describe("the Page notices panel", () => {
  const NOTICES = [{ title: "Stub", href: "/notes/notices/stub/", count: 2 }, { title: "<Raid>", href: "/notes/notices/raid/", count: 1 }];
  const LISTS = "/notes/-/dashboard/moderation/notices/";

  // Proves a moderator reaches each notice's list from the dashboard, and that a reader is not shown the panel.
  it("links each notice's list for whoever handles reports, and nobody else", async () => {
    const { site, ada, alan } = await moderated({ notices: NOTICES });

    expect(await site.page("/notes/-/dashboard/", alan)).toMatchObject({ html: expect.stringContaining(`<a href="${LISTS}">Page notices</a>`) });
    const { html } = await site.page(LISTS, alan) as { html: string };
    expect(html).toContain('<a href="/notes/notices/stub/">Stub <span class="sv-account-muted">2 pages</span></a>');
    expect(html).toContain('<a href="/notes/notices/raid/">&#60;Raid&#62; <span class="sv-account-muted">1 page</span></a>');
    expect(await site.page(LISTS, ada)).toBeUndefined();
  });

  // Proves a site whose theme has no notices gets no empty panel.
  it("is absent without notices", async () => {
    const { site, alan } = await moderated();

    expect(await site.page(LISTS, alan)).toBeUndefined();
  });
});

describe("a report about an upload", () => {
  const MEDIA = "/notes/_svartz/media";

  /** A site with media, where Grace uploaded an image that garden shows, and Alan may remove files. */
  async function withUpload(extension: "png" | "pdf" = "png") {
    const { db, bucket: getBucket, dispose } = await createDatabase();
    disposers.push(dispose);
    const real = await getBucket();
    // Miniflare's bucket is a proxy, which nothing can spy on.
    const bucket: Bucket = { head: (key) => real.head(key), get: (key, options) => real.get(key, options), put: (...put) => real.put(...put), delete: (keys) => real.delete(keys) };
    const uses: Record<string, string[]> = {};
    const site = createSite(db, { media: { bucket, uses } });
    const [ada, alan] = [await signIn(site, ADA), await signIn(site, ALAN)];
    await signIn(site, GRACE);
    const name = await seedUpload(db, bucket, await accountId(db, "grace"), 1, extension);
    uses[name] = ["garden", "gone"];
    await grant(db, "alan", "moderation:reports:read");
    return { db, site, ada, alan, name, bucket };
  }
  const row = async (site: Site, cookie: string, query = "") => (await panel(site, cookie, query))!.split('<li class="sv-moderation-report"')[1]!;

  // Proves what a moderator sees: who uploaded it, the pages that show it, and the picture only once asked for.
  it("names the uploader and the pages that show it, and the picture only once asked for", async () => {
    const { site, ada, alan, name } = await withUpload();
    expect((await report(site, ada, { kind: "media", id: name })).status).toBe(201);

    const html = await row(site, alan);

    expect(html).toMatch(/Image uploaded by @grace/);
    expect(html).toContain('Used on <a href="/notes/garden/">Garden</a>');
    expect(html).not.toContain("gone");
    const { report: { id } } = await (await report(site, ada, { kind: "media", id: name })).json() as { report: { id: string } };
    // Nothing for a browser to fetch until he asks, with or without scripts.
    expect(html).not.toContain(MEDIA);
    expect(html).toContain(`<a href="${PANEL}?look=${id}#report-${id}">Show image</a>`);
    const looking = await row(site, alan, `?look=${id}`);
    expect(looking).toContain(`<img src="${MEDIA}/${name}/" alt="The reported image">`);
    expect(looking).toContain(`<a href="${PANEL}#report-${id}">Hide image</a>`);
    // Alan may handle reports, but not remove files.
    expect(html).not.toContain("Remove image");
  });

  // Proves the takedown from the queue: it asks first, then the file is gone, the report stays open to resolve, and
  // neither it, the closed report nor the audit log shows the picture again.
  it("removes the file once a moderator who may confirms, and never shows it again", async () => {
    const { db, site, ada, alan, name } = await withUpload();
    await grant(db, "alan", "media:uploads:delete");
    await grant(db, "alan", "moderation:audit:read");
    const { report: { id } } = await (await report(site, ada, { kind: "media", id: name })).json() as { report: { id: string } };
    expect(await row(site, alan)).toContain(`href="${PANEL}?remove=${id}"`);

    const asking = (await panel(site, alan, `?remove=${id}`))!;
    expect(asking).toContain("<h1>Remove this image?</h1>");
    expect(asking).toContain('<a href="/notes/garden/">Garden</a>');
    expect(asking).not.toContain("<img");
    const fields = Object.fromEntries([...asking.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(([, field, value]) => [field, value!.replaceAll("&#38;", "&")]));
    const answer = await post(site, alan, `${MEDIA}/${name}/remove/`, fields);

    expect(answer.headers.get("location")).toBe(`${PANEL}?status=file-removed#report-${id}`);
    expect((await site.fetch(`${MEDIA}/${name}/`)).status).toBe(410);
    const open = await panel(site, alan, "?status=file-removed");
    expect(open).toContain("File removed from the site.");
    expect(open).toContain('<span class="sv-account-tag">Removed</span>');
    await post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`);
    const audit = await site.page("/notes/-/dashboard/moderation/audit/", alan);
    for (const html of [open!, (await panel(site, alan, `?look=${id}`))!, (await panel(site, alan, `?view=closed&look=${id}`))!, "html" in audit! ? audit.html : ""]) {
      expect(html).not.toMatch(/<img|<video|Show image/);
      expect(html).not.toContain(`${MEDIA}/${name}/"`);
    }
  });

  it("says when a removed file's stored copy is still there", async () => {
    const { db, site, ada, alan, name, bucket } = await withUpload();
    await grant(db, "alan", "media:uploads:delete");
    const { report: { id } } = await (await report(site, ada, { kind: "media", id: name })).json() as { report: { id: string } };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const down = vi.spyOn(bucket, "delete").mockRejectedValue(new Error("R2 is down"));

    const pendingTo = `${PANEL}?status=file-pending#report-${id}`;
    const answer = await post(site, alan, `${MEDIA}/${name}/remove/`, { returnTo: PANEL, pendingTo });

    expect(answer.headers.get("location")).toBe(pendingTo);
    expect(await row(site, alan)).toContain("Removed, stored copy still being deleted");
    down.mockRestore();
    await site.fetch(`${MEDIA}/${name}/`);
    await vi.waitFor(async () => expect(await row(site, alan)).toContain('<span class="sv-account-tag">Removed</span>'));
  });

  it("lets a moderator allow a removed file again, from its closed report too, and only one who may remove it", async () => {
    const { db, site, ada, alan, name } = await withUpload();
    await grant(db, "alan", "media:uploads:delete");
    const { report: { id } } = await (await report(site, ada, { kind: "media", id: name })).json() as { report: { id: string } };
    await post(site, alan, `${MEDIA}/${name}/remove/`);
    await post(site, alan, `${ENDPOINT}/reports/${id}/resolve/`);

    const closed = await row(site, alan, "?view=closed");
    expect(closed).toContain("Allow image again");
    const [, returnTo] = /name="returnTo" value="([^"]*)"/.exec(closed)!;
    const answer = await post(site, alan, `${MEDIA}/${name}/allow/`, { returnTo: returnTo!.replaceAll("&#38;", "&") });

    expect(answer.headers.get("location")).toBe(`${PANEL}?view=closed&status=file-allowed#report-${id}`);
    expect((await site.fetch(`${MEDIA}/${name}/`)).status).toBe(404);
    const after = await row(site, alan, "?view=closed");
    expect(after).toContain("A file that's no longer on the site");
    expect(after).not.toContain("Allow image again");
  });

  it("refuses a file the site doesn't have, one already removed, and any on a vault without media", async () => {
    const { db, site, ada, alan, name } = await withUpload();
    await grant(db, "alan", "media:uploads:delete");
    await post(site, alan, `${MEDIA}/${name}/remove/`);

    expect((await report(site, ada, { kind: "media", id: name })).status).toBe(404);
    expect((await report(site, ada, { kind: "media", id: `${"0".repeat(64)}.png` })).status).toBe(404);
    expect((await report(site, ada, { kind: "media", id: "__proto__" })).status).toBe(404);
    const plain = await moderated();
    expect((await report(plain.site, plain.ada, { kind: "media", id: name })).status).toBe(400);
  });

  it("offers a PDF as a download, not a preview", async () => {
    const { site, ada, alan, name } = await withUpload("pdf");
    await report(site, ada, { kind: "media", id: name });

    const html = await row(site, alan);

    expect(html).toContain(`<a href="${MEDIA}/${name}/" download>Download file</a>`);
    expect(html).not.toContain("Show file");
  });

  it("lists the rest of the queue beside a report of a kind it doesn't know, as after a rollback", async () => {
    const { db, site, ada, alan } = await withUpload();
    await report(site, ada, { kind: "page", id: "garden" });
    await fileReport(db, { vault: "notes", target: { kind: "constructor" as "page", id: "x" }, reason: "From a newer version.", reporter: "someone" });

    const html = (await panel(site, alan))!;

    expect(html).toContain("Couldn't show what this report is about.");
    expect(html).toContain("From a newer version.");
    expect(html).toContain('<span class="sv-moderation-kind">Other</span>');
    expect(html).toContain('href="/notes/garden/"');
  });

  it("keeps the reports a site already has when it learns the new kind", async () => {
    const { db, dispose } = await createDatabase();
    disposers.push(dispose);
    // The schema 2.7.0 created, which refused every kind but its own five.
    await db.batch([
      db.prepare("CREATE TABLE moderation_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"),
      db.prepare("INSERT INTO moderation_migrations VALUES (1, '2026-11-01T00:00:00.000Z')"),
      db.prepare(`CREATE TABLE moderation_reports (id TEXT PRIMARY KEY, vault TEXT NOT NULL,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('page', 'commit', 'submission', 'annotation', 'account')), target_id TEXT NOT NULL, reason TEXT NOT NULL,
        reporter_id TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'resolved', 'dismissed')), closed_at TEXT, closed_by TEXT)`),
      db.prepare("CREATE TABLE moderation_report_counts (window_start INTEGER NOT NULL, account_id TEXT NOT NULL, reports INTEGER NOT NULL, PRIMARY KEY (window_start, account_id))"),
      db.prepare("INSERT INTO moderation_reports VALUES ('00000000-0000-4000-8000-000000000001', 'notes', 'page', 'garden', 'Old one.', 'someone', '2026-11-01T00:00:00.000Z', 'open', NULL, NULL)"),
    ]);

    // Isolates of the new version racing through their first requests.
    const isolate = (): Database => ({ prepare: (query) => db.prepare(query), batch: (statements) => db.batch(statements) });
    await Promise.all([migrate(isolate()), migrate(isolate()), migrate(isolate())]);
    await fileReport(isolate(), { vault: "notes", target: { kind: "media", id: "x.png" }, reason: "New one.", reporter: "someone" });

    expect(await reports(db)).toMatchObject([{ target_id: "garden", reason: "Old one." }, { target_id: "x.png", reason: "New one." }]);
    expect((await db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'moderation_reports%' ORDER BY name").all()).results)
      .toEqual([{ name: "moderation_reports" }, { name: "moderation_reports_once" }, { name: "moderation_reports_queue" }]);
  });
});
