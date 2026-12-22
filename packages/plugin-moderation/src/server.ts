/**
 * The `moderation` server plugin. Routes, under `<mount>/_svartz/moderation/`:
 * - `POST reports/` with `{ target: { kind, id }, reason }` files a signed-in reader's report and answers 201 with
 *   `{ report: { id } }`. It takes `moderation:reports:write` on the vault and an `Origin` header naming this site,
 *   and spends one of the reader's `limits.reportsPerHour`; an exhausted budget answers 429 with `retryAfter`.
 * - `POST reports/<id>/resolve/` and `POST reports/<id>/dismiss/`, form posts from the Reports panel, close an open
 *   report for an account holding `moderation:reports:read` on the vault, record it in auth's audit log, and redirect
 *   back to the panel.
 * - `POST accounts/suspend/` with `handle`, `duration` (`day`, `week`, `month` or `for-good`), `reason` and `returnTo`,
 *   and `POST accounts/lift/` with `handle` and `returnTo`, form posts from the Suspensions panel, suspend an account or
 *   lift its suspension through auth for an account holding `moderation:accounts:write` on the vault, and redirect to
 *   `returnTo` with the outcome as `status`.
 * - `GET viewer/` answers `{ suspends }`: whether the reader may suspend accounts, for the Suspend action on user pages.
 *
 * The dashboard's Reports panel (`panel.ts`) lists the queue, the Page notices panel (`notices-panel.ts`) the theme's notices, the Suspensions panel (`suspensions.ts`) the suspensions
 * in force and the form for one account, and the Audit log panel (`audit-panel.ts`) auth's audit log. Reports are kept in the accounts database, `SVARTZ_DB`,
 * beside the accounts they name and auth's audit log, so a close and its audit entry commit in one batch. Without
 * `SVARTZ_DB` every route answers 503. The first request that reaches the database migrates it to the plugin's schema.
 */
import { ACCOUNTS_DATABASE_ENV, audit, can, liftSuspension, readAccount, readSignIn, suspend, type Account } from "@svartz/auth/server";
import { sameSitePath, type ServerContext, type ServerModuleFactory } from "@svartz/core";
import { REASON_MAX_LENGTH } from "./api";
import { auditPanel } from "./audit-panel";
import { noticesPanel } from "./notices-panel";
import { reportsPanel, reportsPath } from "./panel";
import { withStatus } from "./paths";
import { READ_REPORTS, WRITE_ACCOUNTS, WRITE_REPORTS } from "./permissions";
import { closeStatement, fileReport, findReport, migrate, spendReport, type Database } from "./store";
import { DURATIONS, suspensionPath, suspensionsPanel } from "./suspensions";
import { checkTarget, type BuildData } from "./targets";

export type { BuildData } from "./targets";

/** The `moderation` plugin's options. */
export interface ModerationOptions {
  readonly limits?: {
    /** Reports each signed-in reader may send per clock hour. Default 10. */
    readonly reportsPerHour?: number;
  };
}

/** What the server module receives: the options with every default filled in. */
export interface ModerationServerOptions {
  readonly limits: { readonly reportsPerHour: number };
}

/** Most bytes of a report's body read: the longest reason and target fit several times over, even JSON-escaped. */
const MAX_REQUEST_BYTES = 16 * 1024;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;

function failure(status: number, error: string, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error, message }, { status, headers: { "cache-control": "no-store", ...headers } });
}

/** The body as text, or `undefined` once it passes `MAX_REQUEST_BYTES`: the stream is cancelled there. */
async function readText(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length")) > MAX_REQUEST_BYTES) return undefined;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    bytes += read.value.byteLength;
    if (bytes > MAX_REQUEST_BYTES) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(read.value, { stream: true });
  }
  return text + decoder.decode();
}

const unit = (name: "second" | "minute" | "hour", value: number) =>
  new Intl.NumberFormat("en", { style: "unit", unit: name, unitDisplay: "long" }).format(value);

/** Round up in the largest unit, so the reader is never told to retry too early. */
function inWords(seconds: number): string {
  if (seconds < SECONDS_PER_MINUTE) return unit("second", seconds);
  if (seconds < SECONDS_PER_HOUR) return unit("minute", Math.ceil(seconds / SECONDS_PER_MINUTE));
  return unit("hour", Math.ceil(seconds / SECONDS_PER_HOUR));
}

/** A reason as stored: plain text, its line breaks normalised and its ends trimmed; or what's wrong with it. */
function readReason(value: unknown): string | { message: string } {
  if (typeof value !== "string" || !value.trim()) return { message: "Say what's wrong before sending." };
  const reason = value.replace(/\r\n?/g, "\n").trim();
  if (reason.length > REASON_MAX_LENGTH) return { message: `Keep the reason to ${REASON_MAX_LENGTH.toLocaleString("en-US")} characters.` };
  return reason;
}

/**
 * The signed-in account behind a write from this site, and the migrated accounts database, or the refusal: another
 * site, no accounts, or no session.
 */
async function writer(request: Request, context: ServerContext, signedOut: string): Promise<{ account: Account; db: Database } | Response> {
  // Browsers name the page's origin on every POST, so a missing or foreign one is another site, or no browser at all.
  if (request.headers.get("origin") !== new URL(request.url).origin) return failure(403, "cross_origin", "Post from this site.");
  const signIn = await readSignIn(request, context.env);
  if (signIn.reason === "no-database") return failure(503, "misconfigured", `Reports need accounts: bind a D1 database as ${ACCOUNTS_DATABASE_ENV}.`);
  if (!signIn.account) return failure(401, "signed_out", signedOut);
  // An account was read from it, so the binding is there.
  const db = context.env[ACCOUNTS_DATABASE_ENV] as Database;
  await migrate(db);
  return { account: signIn.account, db };
}

/** The `moderation` server module: `server: { module, options }` with {@link ModerationServerOptions} and the build's {@link BuildData}. */
const moderationServer: ServerModuleFactory<ModerationServerOptions, BuildData> = (options, data) => {
  async function file(request: Request, context: ServerContext): Promise<Response> {
    const write = await writer(request, context, "Sign in to report.");
    if (write instanceof Response) return write;
    const { account, db } = write;
    if (!await can(account, WRITE_REPORTS, { vault: context.vault.id }, context.env)) return failure(403, "forbidden", "Your account can't send reports here.");
    // Spent before the body is read, so malformed attempts count too.
    const retryAfter = await spendReport(db, account.id, options.limits.reportsPerHour);
    if (retryAfter !== undefined) {
      return Response.json({ error: "rate_limited", message: `You've sent a lot of reports. Try again in ${inWords(retryAfter)}.`, retryAfter }, {
        status: 429, headers: { "cache-control": "no-store", "retry-after": String(retryAfter) },
      });
    }
    const text = await readText(request);
    if (text === undefined) return failure(413, "too_large", "This report is too long to send.");
    let input: { target?: unknown; reason?: unknown };
    try {
      input = JSON.parse(text) ?? {};
    } catch {
      return failure(400, "invalid_json", "Send the report as JSON.");
    }
    const reason = readReason(input.reason);
    if (typeof reason !== "string") return failure(400, "invalid_reason", reason.message);
    const target = await checkTarget(input.target, context, data);
    if ("status" in target) return failure(target.status, target.error, target.message);
    const id = await fileReport(db, { vault: context.vault.id, target, reason, reporter: account.id });
    return Response.json({ report: { id } }, { status: 201, headers: { "cache-control": "no-store" } });
  }

  /** Close report `id` as `state` for a moderator, recording it, and go back to the panel at the report. */
  async function decide(request: Request, context: ServerContext, id: string, state: "resolved" | "dismissed"): Promise<Response> {
    const write = await writer(request, context, "Sign in to handle reports.");
    if (write instanceof Response) return write;
    const { account, db } = write;
    if (!await can(account, READ_REPORTS, { vault: context.vault.id }, context.env)) return failure(403, "forbidden", "Your account can't handle reports here.");
    const report = await findReport(db, context.vault.id, id);
    if (!report) return failure(404, "not_found", "There's no such report.");
    const back = (status: string) => new Response(null, {
      status: 303, headers: { location: `${reportsPath(context)}?status=${status}#report-${id}`, "cache-control": "no-store" },
    });
    if (report.state !== "open") return back("already-closed");
    const closing = { vault: context.vault.id, id, state, by: account.handle, at: new Date().toISOString() };
    const entry = {
      actor: account,
      action: `moderation:report:${state === "resolved" ? "resolve" : "dismiss"}`,
      target: `report:${id}`,
      detail: { vault: context.vault.id, target: `${report.target.kind}:${report.target.id}` },
    };
    // The close and its entry commit together. Another moderator may have closed it since the read above; the close
    // fails then, so the write decides.
    try {
      await audit(context.env, entry, [closeStatement(db, closing)]);
    } catch (error) {
      if ((await findReport(db, context.vault.id, id))?.state !== "open") return back("already-closed");
      throw error;
    }
    return back(state);
  }

  /**
   * Suspend the form's account, or with `lift` lift its suspension, for a moderator holding `moderation:accounts:write`,
   * and go back to the form's `returnTo` with the outcome as its `status`. Auth records each change in the audit log in
   * the same transaction, and refuses an admin and the moderator's own account.
   */
  async function changeSuspension(request: Request, context: ServerContext, lift: boolean): Promise<Response> {
    const write = await writer(request, context, "Sign in to suspend accounts.");
    if (write instanceof Response) return write;
    const { account } = write;
    if (!await can(account, WRITE_ACCOUNTS, { vault: context.vault.id }, context.env)) return failure(403, "forbidden", "Your account can't suspend accounts here.");
    const url = new URL(request.url);
    const form = await request.formData().catch(() => undefined);
    const handle = String(form?.get("handle") ?? "");
    const returnTo = sameSitePath(String(form?.get("returnTo") ?? ""), url) ?? suspensionPath(context, handle);
    const back = (status: string) => new Response(null, { status: 303, headers: { location: withStatus(returnTo, status, url), "cache-control": "no-store" } });
    if (lift) return back(await liftSuspension(context.env, account, handle));
    const duration = DURATIONS.get(String(form?.get("duration") ?? ""));
    if (!duration) return back("duration-invalid");
    const reason = readReason(form?.get("reason"));
    if (typeof reason !== "string") return back("reason-invalid");
    const until = duration.ms === undefined ? undefined : new Date(Date.now() + duration.ms);
    return back(await suspend(context.env, account, { handle, reason, until }));
  }

  /** `GET viewer/`: what the browser script may offer the reader, `{ suspends }`. */
  async function viewer(request: Request, context: ServerContext): Promise<Response> {
    const account = await readAccount(request, context.env);
    const suspends = account !== null && await can(account, WRITE_ACCOUNTS, { vault: context.vault.id }, context.env);
    return Response.json({ suspends }, { headers: { "cache-control": "private, no-store" } });
  }

  return {
    dashboard: { title: "Moderation", panels: [reportsPanel(data), ...data.notices ? [noticesPanel(data.notices)] : [], suspensionsPanel(data), auditPanel] },
    handle: async (request, context) => {
      const path = new URL(request.url).pathname.slice(context.base.length);
      if (path === "/viewer/") {
        return request.method === "GET" ? viewer(request, context) : failure(405, "method_not_allowed", "Use GET.", { allow: "GET" });
      }
      // Report ids are UUIDs.
      const decision = /^\/reports\/([0-9a-f-]{36})\/(resolve|dismiss)\/$/.exec(path);
      const suspension = /^\/accounts\/(suspend|lift)\/$/.exec(path);
      if (path !== "/reports/" && !decision && !suspension) return undefined;
      if (request.method !== "POST") return failure(405, "method_not_allowed", "Use POST.", { allow: "POST" });
      if (suspension) return changeSuspension(request, context, suspension[1] === "lift");
      if (!decision) return file(request, context);
      return decide(request, context, decision[1]!, decision[2] === "resolve" ? "resolved" : "dismissed");
    },
  };
};

export default moderationServer;
