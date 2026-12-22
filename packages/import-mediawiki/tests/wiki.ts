/** Stand-in wikis on localhost: one that replays wikiplace.live's responses, and small ones a test writes itself. */
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export interface Answer {
  status?: number;
  headers?: Record<string, string>;
  body: string;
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
    if (query.get("meta") === "siteinfo") return recorded("siteinfo.json");
    if (query.get("list") === "allcategories") return recorded("categories.json");
    if (query.get("gapfilterredir") === "nonredirects") return recorded("articles.json");
    if (query.get("gapfilterredir") === "redirects") return recorded("redirect-pages.json");
    return query.has("titles") ? recorded("redirects.json") : undefined;
  });

export interface SmallWiki {
  /** Articles by title, as the HTML Parsoid puts in the body. */
  articles: Record<string, string>;
  redirects?: Record<string, string>;
  rights?: { text: string; url: string };
  hiddenCategories?: string[];
  /** Where articles live, `/wiki/$1` by default. */
  articlePath?: string;
  /** Other pages by title, such as templates. */
  pages?: Record<string, string>;
  /** Answers a request before the wiki does. */
  intercept?: (request: Request) => Answer | undefined;
}

/** A wiki laid out as wiki.gg's are, with its API at the root. It lists two pages at a time, so listings continue. */
export const smallWiki = ({ articles, redirects = {}, rights, hiddenCategories = [], articlePath = "/wiki/$1", pages = {}, intercept }: SmallWiki): Promise<TestWiki> => {
  const titles = Object.keys(articles);
  const document = (body: string): Answer => ({ body: `<!DOCTYPE html><html><head></head><body>${body}</body></html>` });
  return serve((request, origin) => {
    const intercepted = intercept?.(request);
    if (intercepted) return intercepted;
    const { path: pathname, query } = request;
    if (pathname === "/") return { body: `<link rel="EditURI" type="application/rsd+xml" href="//${new URL(origin).host}/api.php?action=rsd">` };
    const revision = /^\/rest\.php\/v1\/revision\/(\d+)\/html$/.exec(pathname)?.[1];
    if (revision) return document(articles[titles[Number(revision) - 1]!]!);
    const page = /^\/rest\.php\/v1\/page\/(.+)\/html$/.exec(pathname)?.[1];
    if (page) return page in pages ? document(pages[page]!) : undefined;
    // Rendering plain values changes nothing the tests look at.
    if (pathname.startsWith("/rest.php/v1/transform/")) return document((JSON.parse(request.body) as { wikitext: string }).wikitext);
    if (pathname !== "/api.php") return undefined;

    if (query.get("meta") === "siteinfo") {
      return json({ query: {
        general: { sitename: "Small Wiki", server: "https://small.example", articlepath: articlePath, mainpage: "Home", case: "first-letter" },
        rightsinfo: rights ?? { text: "", url: "" },
        namespaces: Object.fromEntries([
          { id: 0, name: "", content: true }, { id: 2, name: "User", content: false }, { id: 6, name: "File", content: false },
          { id: 10, name: "Template", content: false }, { id: 14, name: "Category", content: false },
        ].map((namespace) => [namespace.id, namespace])),
      } });
    }
    if (query.get("list") === "allcategories") {
      return json({ query: { allcategories: hiddenCategories.map((category) => ({ category, hidden: true })) } });
    }
    const found = (title: string) => ({ title, lastrevid: titles.indexOf(title) + 1, length: articles[title]!.length, contentmodel: "wikitext" });
    if (query.get("generator") === "allpages") {
      const all = query.get("gapfilterredir") === "redirects" ? Object.keys(redirects).map((title) => ({ title })) : titles.map(found);
      const start = Number(query.get("gapcontinue") ?? 0);
      return json({
        query: { pages: all.slice(start, start + 2) },
        ...(start + 2 < all.length && { continue: { gapcontinue: String(start + 2), continue: "gapcontinue||" } }),
      });
    }
    const asked = (query.get("titles") ?? "").split("|");
    return json({ query: {
      redirects: Object.entries(redirects).map(([from, to]) => ({ from, to })),
      pages: asked.map((title) => (title in articles ? found(title) : { title, missing: true })),
    } });
  });
};
