import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bucket } from "@svartz/plugin-media/server";
import { accountId, ADA, ALAN, counting, createDatabase, createSite, grant, GRACE, ORIGIN, seedUpload, signIn, type Database, type Site } from "./harness";

const SUSPENSIONS = "/notes/-/dashboard/moderation/suspensions/";
const GRACE_PAGE = `${SUSPENSIONS}?handle=grace`;
const MEDIA = "/notes/_svartz/media";
/** Uploads one view lists. */
const SHOWN = 20;
const PAGES = {
  garden: { title: "Garden", href: "/notes/garden/" },
  "users/grace": { title: "grace", href: "/notes/users/grace/" },
  "users/ada": { title: "ada", href: "/notes/users/ada/" },
};

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(disposers.splice(0).map((dispose) => dispose()));
});

/** A site with media where Alan may suspend, and unless `removes` is false, remove files. `upload` stores one of Grace's, a minute after the last. */
async function moderated({ removes = true, shared = false, wrap = (db: Database) => db } = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T12:00:00.000Z") });
  const { db, bucket: getBucket, dispose } = await createDatabase();
  disposers.push(dispose);
  const real = await getBucket();
  // Miniflare's bucket is a proxy, which nothing can spy on.
  const bucket: Bucket = { head: (key) => real.head(key), get: (key, options) => real.get(key, options), put: (...put) => real.put(...put), delete: (keys) => real.delete(keys) };
  const uses: Record<string, string[]> = {};
  const site = createSite(wrap(db), { pages: PAGES, userPages: true, media: { bucket, uses, shared } });
  const [ada, alan] = [await signIn(site, ADA), await signIn(site, ALAN)];
  await signIn(site, GRACE);
  await grant(db, "alan", "moderation:accounts:write");
  if (removes) await grant(db, "alan", "media:uploads:delete");
  const ids = { ada: await accountId(db, "ada"), grace: await accountId(db, "grace") };
  let seed = 0;
  async function upload(pages: string[] = [], { by = "grace" as keyof typeof ids, extension = "png" as "png" | "pdf", to = bucket } = {}) {
    vi.setSystemTime(Date.now() + 60_000);
    const name = await seedUpload(db, to, ids[by], ++seed, extension);
    uses[name] = pages;
    return name;
  }
  return { db, site, ada, alan, bucket, otherBucket: () => getBucket("OTHER_MEDIA"), upload };
}

/** The page at `path` as `cookie`'s holder sees it; `undefined` for the 404. */
async function html(site: Site, path: string, cookie: string) {
  const result = await site.page(path, cookie);
  return result && !("redirect" in result) ? result.html : undefined;
}
const unescape = (text: string) => text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
/** The names of the uploads `page` lists, in order. */
const listed = (page: string) => [...page.matchAll(/id="upload-([0-9a-f]{64}\.\w+)"/g)].map(([, name]) => name);
const post = (site: Site, cookie: string, path: string, body: URLSearchParams) =>
  site.fetch(path, { method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body });
/** The fields of the form in `page` that posts to `action`, as a browser sends them. */
function fieldsOf(page: string, action: string) {
  const form = page.split(`action="${action}"`)[1]!.split("</form>")[0]!;
  return new URLSearchParams([...form.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map(([, name, value]) => [name!, unescape(value!)]));
}
const picking = (names: readonly string[]) => `${GRACE_PAGE}&remove=picked${names.map((name) => `&pick=${name}`).join("")}`;
const text = (page: string) => page.replace(/<[^>]+>/g, "");
const audited = async (db: Database) => (await db.prepare("SELECT actor_handle AS by, target FROM auth_audit WHERE action = 'media:file:remove' ORDER BY id").all()).results;

describe("an account's uploads", () => {
  it("list newest first with the pages that show each, and a picture only once asked for, whether or not the account is suspended", async () => {
    const { site, alan, upload } = await moderated();
    const older = await upload(["garden", "gone"]);
    const pdf = await upload([], { extension: "pdf" });
    const newer = await upload();
    await upload([], { by: "ada" });

    const page = (await html(site, GRACE_PAGE, alan))!;

    expect(listed(page)).toEqual([newer, pdf, older]);
    expect(page).toContain('Used on <a href="/notes/garden/">Garden</a></p>');
    expect(page).not.toContain("gone");
    // Nothing for a browser to fetch until he asks, with or without scripts.
    expect(page).not.toContain(`${MEDIA}/${older}/`);
    const looking = (await html(site, `${GRACE_PAGE}&look=${older}&pick=${newer}`, alan))!;
    expect(looking.match(/<img [^>]*>/g)).toEqual([`<img src="${MEDIA}/${older}/" alt="The uploaded image">`]);
    // What he had ticked stays ticked.
    expect(looking.match(/value="(\w+\.png)"[^>]* checked>/)![1]).toBe(newer);

    await post(site, alan, "/notes/_svartz/moderation/accounts/suspend/", new URLSearchParams({ handle: "grace", duration: "day", reason: "Spam.", returnTo: GRACE_PAGE }));
    expect(listed((await html(site, GRACE_PAGE, alan))!)).toEqual([newer, pdf, older]);
    expect((await site.fetch(`${MEDIA}/${newer}/`)).status).toBe(200);
  });

  it("don't show to a moderator who may not remove files, on whose page nothing says they exist", async () => {
    const { db, site, alan, upload } = await moderated({ removes: false });
    const name = await upload();
    const without = await html(createSite(db, { pages: PAGES }), GRACE_PAGE, alan);

    for (const query of ["", `&look=${name}`, `&remove=picked&pick=${name}`, "&after=x"]) {
      expect(await html(site, `${GRACE_PAGE}${query}`, alan), query).toBe(without);
    }
    expect(without).toContain("Suspend @grace");
    expect(without).not.toMatch(/upload/i);
  });

  it("load in pages, at the same cost however many a page holds", async () => {
    let calls = { count: 0 };
    const { site, alan, upload } = await moderated({ wrap: (db) => { const counted = counting(db); calls = counted.calls; return counted.database; } });
    const cost = async () => {
      await html(site, GRACE_PAGE, alan);
      calls.count = 0;
      await html(site, GRACE_PAGE, alan);
      return calls.count;
    };
    const names = [await upload()];
    const one = await cost();
    while (names.length < SHOWN * 2 + 1) names.unshift(await upload());
    expect(await cost()).toBe(one);

    const seen: unknown[] = [];
    let path: string | undefined = GRACE_PAGE;
    let views = 0;
    for (; path; views++) {
      const page: string = (await html(site, path, alan))!;
      seen.push(...listed(page));
      const older: string | undefined = /<a href="([^"]*)">Older uploads</.exec(page)?.[1];
      path = older && unescape(older).split("#")[0];
      expect(page.includes("Newest uploads")).toBe(views > 0);
    }
    expect([views, seen]).toEqual([3, names]);
    expect(await html(site, `${GRACE_PAGE}&after=2026`, alan)).toBeUndefined();
  });

  it("don't keep a moderator from suspending when they can't be read", async () => {
    const { site, alan } = await moderated({
      wrap: (db) => ({ ...db, batch: (statements) => db.batch(statements), prepare: (query) => query.includes("uploader_id = ?2") ? (() => { throw new Error("D1 is down"); })() : db.prepare(query) }),
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const page = (await html(site, GRACE_PAGE, alan))!;

    expect(page).toContain("Couldn't show this account's uploads.");
    expect(page).toContain("Suspend @grace</button>");
  });
});

describe("on a site with several vaults", () => {
  it("a file only another vault stores says so in place of a preview that couldn't load, and can still be removed", async () => {
    const { site, alan, otherBucket, upload } = await moderated({ shared: true });
    const to = await otherBucket();
    const names = [await upload([], { to }), await upload([], { to, extension: "pdf" }), await upload()];

    for (const name of names.slice(0, 2)) {
      const row = (await html(site, `${GRACE_PAGE}&look=${name}`, alan))!.split(`<li class="sv-moderation-report" id="upload-${name}"`)[1]!.split("</li>")[0]!;
      expect(text(row)).toContain("Stored on another vault.");
      expect(row).toContain('type="checkbox"');
      expect(row).not.toMatch(/Show|Hide|Download|<img/);
    }
    const page = (await html(site, GRACE_PAGE, alan))!;
    expect(page.match(/Stored on another vault/g)).toHaveLength(2);
    expect(page.match(/>Show image</g)).toHaveLength(1);
  });

  it("the question before removing says other vaults may show the files, and on a single vault it doesn't", async () => {
    const ask = async (shared: boolean, count: number) => {
      const { site, alan, upload } = await moderated({ shared });
      const names = [];
      while (names.length < count) names.push(await upload());
      return text((await html(site, picking(names), alan))!);
    };

    expect(await ask(true, 1)).toContain("Other vaults of this site may show it too.");
    expect(await ask(true, 2)).toContain("Other vaults of this site may show them too.");
    expect(await ask(false, 2)).not.toMatch(/vault/i);
  });
});

describe("removing an account's uploads", () => {
  it("asks first, saying which of the files other people's pages show, then removes just those, each on the record", async () => {
    const { db, site, alan, upload } = await moderated();
    const [kept, shared, own] = [await upload(), await upload(["garden", "users/ada", "users/grace"]), await upload(["users/grace"])];

    const asking = (await html(site, picking([shared, own]), alan))!;

    expect(asking).toContain("<h1>Remove 2 files?</h1>");
    expect(asking).not.toContain("<img");
    const [, first, second] = asking.split("<li ").map(text);
    expect(first).toMatch(/Used on grace\n+Used on pages that aren't @grace's: Garden, ada/);
    expect(second).toContain("Used on grace");
    expect(second).not.toContain("aren't");
    expect(await audited(db)).toEqual([]);

    const answer = await post(site, alan, `${MEDIA}/remove/`, fieldsOf(asking, `${MEDIA}/remove/`));

    expect(answer.headers.get("location")).toBe(`${GRACE_PAGE}&status=files-removed#sv-moderation-uploads`);
    expect(await Promise.all([kept, shared, own].map(async (name) => (await site.fetch(`${MEDIA}/${name}/`)).status))).toEqual([200, 410, 410]);
    expect(await audited(db)).toHaveLength(2);
    expect(await audited(db)).toEqual(expect.arrayContaining([shared, own].map((name) => ({ by: "alan", target: `media:${name}` }))));
    const after = (await html(site, `${GRACE_PAGE}&status=files-removed`, alan))!;
    expect(after).toContain("Files removed from the site.");
    expect(after.match(/type="checkbox"/g)).toHaveLength(1);
    expect(after.match(/<span class="sv-account-tag">Removed</g)).toHaveLength(2);
  });

  it("offers only this account's files that are still up, and says so when none is left", async () => {
    const { site, alan, upload } = await moderated();
    const [mine, hers] = [await upload([], { by: "ada" }), await upload()];

    const asking = (await html(site, picking([mine, hers]), alan))!;
    expect(asking).toContain("<h1>Remove this image?</h1>");
    expect(fieldsOf(asking, `${MEDIA}/remove/`).getAll("file")).toEqual([hers]);

    await post(site, alan, `${MEDIA}/remove/`, fieldsOf(asking, `${MEDIA}/remove/`));
    expect(await html(site, picking([hers]), alan)).toContain("The files you selected are already gone.");
    expect(await html(site, picking([]), alan)).toContain("Select the files to remove first.");
  });

  it("goes on without a stored copy that can't be deleted yet, and says so", async () => {
    const { site, alan, bucket, upload } = await moderated();
    const names = [await upload(), await upload()];
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(bucket, "delete").mockRejectedValue(new Error("R2 is down"));

    const asking = (await html(site, picking(names), alan))!;
    const answer = await post(site, alan, `${MEDIA}/remove/`, fieldsOf(asking, `${MEDIA}/remove/`));

    const page = unescape((await html(site, answer.headers.get("location")!.split("#")[0]!, alan))!);
    expect(page).toContain("Some stored copies couldn't be deleted yet");
    expect(page.match(/Removed, stored copy still being deleted/g)).toHaveLength(2);
  });

  it("can be taken back from the list, so the file can be uploaded again", async () => {
    const { site, alan, upload } = await moderated();
    const name = await upload();
    await post(site, alan, `${MEDIA}/${name}/remove/`, new URLSearchParams());

    const fields = fieldsOf((await html(site, GRACE_PAGE, alan))!, `${MEDIA}/${name}/allow/`);
    const answer = await post(site, alan, `${MEDIA}/${name}/allow/`, fields);

    expect(answer.headers.get("location")).toBe(`${GRACE_PAGE}&status=file-allowed#sv-moderation-uploads`);
    expect((await site.fetch(`${MEDIA}/${name}/`)).status).toBe(404);
  });
});
