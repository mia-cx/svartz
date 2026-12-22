/** Stand-in wikis on localhost: one that replays wikiplace.live's responses, and small ones a test writes itself. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export interface Answer {
  status?: number;
  headers?: Record<string, string>;
  body: string | Uint8Array;
}

export interface Request {
  method: string;
  path: string;
  query: URLSearchParams;
  body: string;
  userAgent: string | undefined;
}

export interface TestWiki {
  address: string;
  requests: Request[];
  /** The most requests that were open at once. */
  busiest: () => number;
}

/** Serves `answer`, which returns undefined for a page the wiki doesn't have. */
async function serve(answer: (request: Request, origin: string) => Promise<Answer | undefined> | Answer | undefined): Promise<TestWiki> {
  const requests: Request[] = [];
  let open = 0;
  let busiest = 0;
  const server = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    busiest = Math.max(busiest, ++open);
    void (async () => {
      let body = "";
      for await (const chunk of incoming) body += String(chunk);
      const url = new URL(incoming.url!, "http://localhost");
      const request: Request = {
        method: incoming.method!, path: decodeURIComponent(url.pathname), query: url.searchParams, body,
        userAgent: incoming.headers["user-agent"],
      };
      requests.push(request);
      const { status = 200, headers = {}, body: content } = await answer(request, origin) ?? { status: 404, body: "" };
      open--;
      response.writeHead(status, headers).end(content);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // It serves until the test process ends, without keeping it alive.
  server.unref();
  return { address: origin, requests, busiest: () => busiest };
}

const json = (value: unknown): Answer => ({ body: JSON.stringify(value) });
const FIXTURES = path.join(import.meta.dirname, "fixtures/wikiplace");

/** wikiplace.live as it was recorded: see `fixtures/README.md`. */
export const recordedWiki = (): Promise<TestWiki> =>
  serve(async ({ path: pathname, query }, origin) => {
    const recorded = async (name: string) => ({ body: await readFile(path.join(FIXTURES, name), "utf8") });
    if (pathname === "/") return { body: `<link rel="EditURI" type="application/rsd+xml" href="${origin}/w/api.php?action=rsd">` };
    const revision = /^\/w\/rest\.php\/v1\/revision\/(\d+)\/html$/.exec(pathname)?.[1];
    if (revision) return recorded(`revision-${revision}.html`);
    const rendered = /^\/w\/rest\.php\/v1\/transform\/wikitext\/to\/html\/(.+)$/.exec(pathname)?.[1];
    if (rendered) return recorded(`infobox-${rendered.replaceAll("_", "-")}.html`);
    if (pathname !== "/w/api.php") return undefined;
    if (query.get("meta")?.startsWith("siteinfo")) return recorded("siteinfo.json");
    if (query.get("list") === "allcategories") return recorded("categories.json");
    // Every edit here was made with an account, and this wiki is only imported as it was.
    if (query.get("list") === "allrevisions") return json({ query: { allrevisions: [] } });
    if (query.get("gapfilterredir") === "nonredirects") return recorded("articles.json");
    if (query.get("gapfilterredir") === "redirects") return recorded("redirect-pages.json");
    return query.has("titles") ? recorded("redirects.json") : undefined;
  });

/** One edit to a small wiki's article. */
export interface Edit {
  /** The article's page id: it stays when the article is renamed. */
  id: number;
  /** The title the article has now. */
  title: string;
  at: string;
  /** What Parsoid puts in the body; `redirectTo()` for a redirect. */
  html: string;
  user?: string;
  summary?: string;
  anon?: boolean;
  temp?: boolean;
  /** What the wiki hides about it. */
  hides?: ("user" | "comment" | "text")[];
}

/** One version of a file on a small wiki, oldest first. */
export interface Upload {
  at: string;
  bytes: Uint8Array;
  /** `image/png` by default. */
  type?: string;
  /** What the wiki says it is, when that isn't how long `bytes` is. */
  size?: number;
  user?: string;
  anon?: boolean;
  summary?: string;
  licence?: { name: string; url: string };
  /** Where the wiki says it is, its own server by default. */
  url?: string;
}

const underscored = (name: string) => name.replaceAll(" ", "_");
/** Where MediaWiki keeps a file: in folders named after the MD5 of its name. */
export const uploadPath = (name: string): string => {
  const md5 = createHash("md5").update(underscored(name)).digest("hex");
  return `${md5[0]}/${md5.slice(0, 2)}/${encodeURIComponent(underscored(name))}`;
};

export const redirectTo = (title: string) => `<link rel="mw:PageProp/redirect" href="./${title.replaceAll(" ", "_")}">`;
const redirectTarget = (html: string) => /^<link rel="mw:PageProp\/redirect" href="\.\/([^"]+)">/.exec(html)?.[1]?.replaceAll("_", " ");

export interface SmallWiki {
  /** Articles by title, as the HTML Parsoid puts in the body. */
  articles?: Record<string, string>;
  redirects?: Record<string, string>;
  /** Every edit, oldest first, in place of `articles` and `redirects`. A test may add more while the wiki runs. */
  edits?: Edit[];
  /** File pages the wiki has, without `File:`. */
  files?: string[];
  /** Files with their versions, by name. A test may add more while the wiki runs. */
  uploads?: Record<string, Upload[]>;
  rights?: { text: string; url: string };
  /** The host its pages name, `small.example` by default. */
  host?: string;
  hiddenCategories?: string[];
  /** The API address its pages name, its own by default. */
  namesApi?: string;
  /** Where articles live, `/wiki/$1` by default. */
  articlePath?: string;
  /** Other pages by title, such as templates. */
  pages?: Record<string, string>;
  /** Pages in other namespaces with their edits, which are in no listing of articles. */
  elsewhere?: Edit[];
  /** Answers a request before the wiki does. */
  intercept?: (request: Request) => Answer | undefined;
}

/** A title as MediaWiki normalises it: `guide:how_to` is `Guide:How to`. */
const normalise = (title: string) => {
  const capital = (part: string) => part.charAt(0).toUpperCase() + part.slice(1);
  const spaced = title.replaceAll("_", " ").trim();
  const prefix = /^(guide|file|user|template):\s*(.*)$/i.exec(spaced);
  return prefix ? `${capital(prefix[1]!.toLowerCase())}:${capital(prefix[2]!)}` : capital(spaced);
};

/** A wiki laid out as wiki.gg's are, with its API at the root. It lists two pages at a time, so listings continue. */
export const smallWiki = ({ articles = {}, redirects: fixedRedirects = {}, edits, files = [], uploads = {}, rights, hiddenCategories = [], articlePath = "/wiki/$1", namesApi, host = "small.example", pages = {}, elsewhere = [], intercept }: SmallWiki): Promise<TestWiki> => {
  const document = (body: string): Answer => ({ body: `<!DOCTYPE html><html><head></head><body>${body}</body></html>` });
  const namespaceOf = (title: string) => (title.startsWith("Guide:") ? 110 : title.startsWith("File:") ? 6 : title.startsWith("User:") ? 2 : title.startsWith("Template:") ? 10 : 0);
  /** The wiki as it is now. A revision's id is its place in the list of edits. */
  const current = () => {
    const own = edits ?? Object.entries(articles).map(([title, html], index): Edit =>
      ({ id: index + 1, title, html, at: "2026-01-01T00:00:00Z", user: "Ada" }));
    const revisions = [...own, ...elsewhere];
    const latest = new Map(own.map((edit, index) => [edit.id, { ...edit, revision: index + 1 }]));
    const redirects = { ...fixedRedirects };
    for (const { title, html } of latest.values()) {
      const target = redirectTarget(html);
      if (target !== undefined) redirects[title] = target;
    }
    const found = [...latest.values()].filter(({ html }) => redirectTarget(html) === undefined).map(({ id, title, html, revision }) =>
      ({ pageid: id, ns: namespaceOf(title), title, lastrevid: revision, length: html.length, contentmodel: "wikitext" }));
    return { revisions, redirects, found };
  };
  return serve((request, origin) => {
    const intercepted = intercept?.(request);
    if (intercepted) return intercepted;
    const { path: pathname, query } = request;
    const { revisions, redirects, found } = current();
    if (pathname === "/") return { body: `<link rel="EditURI" type="application/rsd+xml" href="${namesApi ?? `//${new URL(origin).host}/api.php`}?action=rsd">` };
    const revision = /^\/rest\.php\/v1\/revision\/(\d+)\/html$/.exec(pathname)?.[1];
    if (revision) return document(revisions[Number(revision) - 1]!.html);
    const page = /^\/rest\.php\/v1\/page\/(.+)\/html$/.exec(pathname)?.[1];
    if (page) return page in pages ? document(pages[page]!) : undefined;
    // Rendering plain values changes nothing the tests look at.
    if (pathname.startsWith("/rest.php/v1/transform/")) {
      return document((JSON.parse(request.body) as { wikitext: string }).wikitext.replaceAll("{{PAGENAME}}", pathname.split("/").at(-1)!.replaceAll("_", " ")));
    }
    const upload = /^\/images\/(?:archive\/(\d+)\/)?(.+)$/.exec(pathname);
    if (upload) {
      const versions = Object.entries(uploads).find(([name]) => decodeURIComponent(uploadPath(name)) === upload[2])?.[1];
      const version = upload[1] === undefined ? versions?.at(-1) : versions?.[Number(upload[1])];
      return version && { body: version.bytes };
    }
    if (pathname !== "/api.php") return undefined;

    if (query.get("list") === "allimages") {
      return json({ query: { allimages: Object.entries(uploads)
        .filter(([, versions]) => createHash("sha1").update(versions.at(-1)!.bytes).digest("hex") === query.get("aisha1")).map(([name]) => ({ name, title: `File:${name}` })) } });
    }
    if (query.get("meta")?.startsWith("siteinfo")) {
      return json({ query: {
        general: {
          sitename: "Small Wiki", server: `https://${host}`, script: "/index.php", articlepath: articlePath, mainpage: "Home", case: "first-letter",
        },
        repos: [{ url: `//${host}/images`, thumbUrl: `//${host}/images/thumb` }, { url: `${origin}/images` }],
        rightsinfo: rights ?? { text: "", url: "" },
        namespaces: Object.fromEntries([
          { id: -1, name: "Special", content: false }, { id: 0, name: "", content: true }, { id: 1, name: "Talk", content: false }, { id: 2, name: "User", content: false }, { id: 6, name: "File", content: false },
          { id: 10, name: "Template", content: false }, { id: 14, name: "Category", content: false }, { id: 110, name: "Guide", content: true },
        ].map((namespace) => [namespace.id, namespace])),
      } });
    }
    if (query.get("list") === "allcategories") {
      return json({ query: { allcategories: [
        ...hiddenCategories.map((category) => ({ category, hidden: true })),
        ...new Set(revisions.flatMap(({ html }) => [...html.matchAll(/\.\/Category:([^"#]+)/g)].map((match) => match[1]!.replaceAll("_", " ")))),
      ].map((category) => (typeof category === "string" ? { category } : category)) } });
    }
    const described = ({ at, user, summary = "", anon, temp, hides = [] }: Edit, index: number) => ({
      revid: index + 1, timestamp: at,
      ...(hides.includes("user") ? { userhidden: true } : { user: user ?? "Ada", userid: anon ? 0 : 7, ...(anon && { anon }), ...(temp && { temp }) }),
      ...(hides.includes("comment") ? { commenthidden: true } : { comment: summary }),
      ...(hides.includes("text") ? { sha1hidden: true } : { sha1: "0" }),
    });
    if (query.get("list") === "allrevisions") {
      const wanted = (query.get("arvnamespace") ?? "").split("|").map(Number);
      const all = revisions.map((edit, index) => ({ edit, index })).filter(({ edit }) => wanted.includes(namespaceOf(edit.title)));
      const start = Number(query.get("arvcontinue") ?? 0);
      return json({
        query: { allrevisions: all.slice(start, start + 3).map(({ edit, index }) => ({ pageid: edit.id, title: edit.title, revisions: [described(edit, index)] })) },
        ...(start + 3 < all.length && { continue: { arvcontinue: String(start + 3), continue: "-||" } }),
      });
    }
    if (query.get("generator") === "allpages") {
      const all = (query.get("gapfilterredir") === "redirects" ? Object.keys(redirects).map((title) => ({ title, ns: namespaceOf(title) })) : found)
        .filter(({ ns }) => String(ns) === query.get("gapnamespace"));
      const start = Number(query.get("gapcontinue") ?? 0);
      return json({
        query: { pages: all.slice(start, start + 2) },
        ...(start + 2 < all.length && { continue: { gapcontinue: String(start + 2), continue: "gapcontinue||" } }),
      });
    }
    const asked = (query.get("titles") ?? "").split("|");
    if (query.get("prop") === "revisions") {
      return json({ query: { pages: asked.map((title) => {
        const own = revisions.map((edit, index) => ({ edit, index })).filter(({ edit }) => edit.title === title);
        return { pageid: own[0]?.edit.id, title, revisions: own.map(({ edit, index }) => described(edit, index)) };
      }) } });
    }
    const wanted = query.get("rdnamespace")?.split("|").map(Number);
    const inAsked = (title: string) => wanted === undefined || wanted.includes(namespaceOf(title));
    const followed = new Map<string, string>();
    const ends = asked.map(normalise).map((title) => {
      let end = title;
      for (; query.has("redirects") && redirects[end] !== undefined; end = redirects[end]!) followed.set(end, redirects[end]!);
      return end;
    });
    if (query.get("prop") === "imageinfo") {
      // Like MediaWiki, it lists the newest 500 versions of a file, and goes on past them only for a file by itself.
      const all = ends.flatMap((title) => (uploads[title.slice(5)] ?? []).map((version, index, own) => ({ title, version, index, isLast: index === own.length - 1 })).reverse().slice(0, ends.length > 1 ? 500 : undefined));
      const start = Number(query.get("iicontinue") ?? 0);
      // Two at a time, so listings continue; more when there are many.
      const step = all.length > 100 ? 250 : 2;
      const some = all.slice(start, start + step);
      return json({
        ...(start + step < all.length && { continue: { iicontinue: String(start + step), continue: "||" } }),
        query: {
          normalized: asked.filter((title) => normalise(title) !== title).map((from) => ({ from, to: normalise(from) })),
          redirects: [...followed].map(([from, to]) => ({ from, to })),
          pages: ends.map((title) => {
            const imageinfo = some.filter((each) => each.title === title).map(({ version, index, isLast }) => ({
              timestamp: version.at, user: version.user ?? "Grace", userid: version.anon ? 0 : 9, ...(version.anon && { anon: true }), comment: version.summary ?? "",
              url: version.url ?? `${origin}/images/${isLast ? "" : `archive/${index}/`}${uploadPath(title.slice(5))}`, descriptionurl: `https://${host}/wiki/${encodeURI(underscored(title))}`,
              size: version.size ?? version.bytes.byteLength, mime: version.type ?? "image/png", sha1: createHash("sha1").update(version.bytes).digest("hex"),
              extmetadata: version.licence ? { LicenseShortName: { value: `<b>${version.licence.name}</b>` }, LicenseUrl: { value: version.licence.url } } : [],
            }));
            return { ns: 6, title, ...(uploads[title.slice(5)] ? {} : { missing: true }), ...(imageinfo.length > 0 && { imageinfo }) };
          }),
        },
      });
    }
    return json({ query: {
      normalized: asked.filter((title) => normalise(title) !== title).map((from) => ({ fromencoded: false, from, to: normalise(from) })),
      redirects: [...followed].map(([from, to]) => ({ from, to })),
      pages: [...new Set(ends)].map((title) => {
        const article = found.find((candidate) => candidate.title === title);
        const exists = article ?? (title in redirects || title in pages || [...files, ...Object.keys(uploads)].includes(title.replace(/^File:/, "")) ? {} : { missing: true });
        // Like MediaWiki, only those that lead straight here.
        return { ns: namespaceOf(title), title, ...exists, redirects: Object.keys(redirects).filter((from) => redirects[from] === title && inAsked(from)).map((from) => ({ title: from })) };
      }),
    } });
  });
};
