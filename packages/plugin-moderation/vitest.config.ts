import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { playwright } from "@vitest/browser-playwright";
import type { Plugin } from "vite";
import type { BrowserCommand } from "vitest/node";
import { defineConfig } from "vitest/config";
import type { Identity } from "@svartz/auth";
import type { Bucket } from "@svartz/plugin-media/server";
import { accountId, ADA, ALAN, createDatabase, createSite, grant, GRACE, seedComment, seedUpload, signIn, type Database, type Site } from "./tests/harness";

/**
 * Browser tests report through the real plugins on a real D1, same-origin as the test page: the middleware serves the
 * vault's `/notes/_svartz/` routes from the Vite dev server, `resetSite` starts a fresh site (Ada reads, Alan handles
 * reports, may hide comments, suspend accounts and read the audit log, Grace wrote comment c1 on garden), `moreUploads` lets Alan remove files and gives
 * Grace more of them, `signInAs`
 * gives the test browser a session, `storedReports`, `reportsPanel` and `pageAs` read what landed, and `postAs` sends a
 * form from the site as someone.
 */
interface Running {
  readonly site: Site;
  readonly db: Database;
  readonly bucket: Bucket;
  readonly sessions: Readonly<Record<string, string>>;
  /** The name of the image Grace uploaded. */
  readonly upload: string;
  readonly dispose: () => Promise<void>;
}
let running: Promise<Running> | undefined;

async function start(): Promise<Running> {
  const { db, bucket: openBucket, dispose } = await createDatabase();
  const bucket = await openBucket();
  const uses: Record<string, string[]> = {};
  const site = createSite(db, { media: { bucket, uses } });
  const sessions: Record<string, string> = {};
  for (const person of [ADA, ALAN, GRACE]) sessions[person.handle!] = await signIn(site, person);
  for (const permission of ["moderation:reports:read", "moderation:accounts:write", "moderation:audit:read", "annotations:comments:delete"]) {
    await grant(db, "alan", permission);
  }
  await seedComment(site, db, GRACE);
  const upload = await seedUpload(db, bucket, await accountId(db, "grace"), 1);
  uses[upload] = ["garden"];
  return { site, db, bucket, sessions, upload, dispose };
}
const current = () => running ??= start();

const resetSite: BrowserCommand<[]> = async () => {
  const previous = running;
  running = undefined;
  await (await previous)?.dispose();
  await current();
};

/** Give the test browser `person`'s session at `origin`; `null` signs it out. */
const signInAs: BrowserCommand<[origin: string, person: Identity | null]> = async ({ context }, origin, person) => {
  await context.clearCookies({ name: "__Host-svartz-session" });
  if (!person) return;
  const [name, value] = (await current()).sessions[person.handle!]!.split(/=(.*)/s) as [string, string];
  // Chromium treats http://localhost as secure, so it sends a `Secure` cookie there, but only takes one set for https.
  await context.addCookies([{ name, value, url: origin.replace(/^http:/, "https:"), secure: true, httpOnly: true, sameSite: "Lax" }]);
};

/** Every stored report; none before a report has created the table. */
const storedReports: BrowserCommand<[]> = async () => {
  const { db } = await current();
  const { results: [table] } = await db.prepare("SELECT name FROM sqlite_schema WHERE name = 'moderation_reports'").all();
  return table ? (await db.prepare("SELECT target_kind, target_id, reason FROM moderation_reports ORDER BY created_at").all()).results : [];
};

/** Let Alan remove files, and have Grace upload `count` more images. */
const moreUploads: BrowserCommand<[count: number]> = async (_context, count) => {
  const { db, bucket } = await current();
  await grant(db, "alan", "media:uploads:delete");
  const grace = await accountId(db, "grace");
  for (let n = 0; n < count; n++) await seedUpload(db, bucket, grace, n + 2);
};

/** The name of the image Grace uploaded. */
const uploadedImage: BrowserCommand<[]> = async () => (await current()).upload;

/** The Reports panel as `person` sees it, or `null` for the 404. */
const reportsPanel: BrowserCommand<[person: Identity]> = async (_context, person) => {
  const { site, sessions } = await current();
  const result = await site.page("/notes/-/dashboard/moderation/reports/", sessions[person.handle!]);
  return result && !("redirect" in result) ? result.html : null;
};

/** Any plugin page at `path` as `person` sees it, or `null` for the 404. */
const pageAs: BrowserCommand<[person: Identity, path: string]> = async (_context, person, path) => {
  const { site, sessions } = await current();
  const result = await site.page(path, sessions[person.handle!]);
  return result && !("redirect" in result) ? result.html : null;
};

/** Post `form` to the vault route at `path` as `person`, from the site, as a browser's form would; answers the status. */
const postAs: BrowserCommand<[person: Identity, path: string, form: Record<string, string>]> = async (_context, person, path, form) => {
  const { site, sessions } = await current();
  const answer = await site.fetch(path, {
    method: "POST",
    headers: { cookie: sessions[person.handle!]!, origin: "https://notes.test", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  return answer.status;
};

async function bodyOf(request: IncomingMessage): Promise<Buffer | undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const serveSite: Plugin = {
  name: "serve-site",
  configureServer(server) {
    server.middlewares.use(async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
      if (!request.url?.startsWith("/notes/_svartz/")) return next();
      const headers = new Headers();
      for (const name of ["cookie", "origin", "content-type", "accept"]) {
        const value = request.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      const answer = await (await current()).site.fetch(`http://${request.headers.host}${request.url}`, { method: request.method, headers, body: await bodyOf(request) });
      response.statusCode = answer.status;
      answer.headers.forEach((value, name) => response.setHeader(name, value));
      response.end(Buffer.from(await answer.arrayBuffer()));
    });
  },
  async closeBundle() {
    await (await running)?.dispose();
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "server",
          environment: "node",
          // Real D1 startup, migrations and sign-ins. CI runs every workspace's tests at once on one small runner,
          // where the same test takes several times as long.
          testTimeout: process.env.CI ? 60_000 : 15_000,
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/**/*.browser.test.ts"],
        },
      },
      {
        plugins: [serveSite],
        test: {
          name: "browser",
          include: ["tests/**/*.browser.test.ts"],
          fileParallelism: false,
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            // The second one has no popovers, as Safari 16. It waits for the first, since they share the site.
            instances: [{ browser: "chromium" }, { browser: "chromium", name: "without-popovers", setupFiles: [resolve(import.meta.dirname, "../auth/tests/without-popovers.ts")], sequence: { groupOrder: 1 } }],
            viewport: { width: 1280, height: 800 },
            commands: { moreUploads, uploadedImage, resetSite, signInAs, storedReports, reportsPanel, pageAs, postAs },
          },
        },
      },
    ],
  },
});
