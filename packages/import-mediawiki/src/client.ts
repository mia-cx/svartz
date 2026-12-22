/**
 * Reads a MediaWiki wiki over its public API, one request at a time. Every article is read by revision id, so an older
 * revision is read, and converts, the same way as the latest.
 */
import { Duration, Effect, Schedule } from "effect";
import { WikiNotFound, WikiRequestFailed } from "./errors";

/** Names the software and nobody in particular. */
const USER_AGENT = "SvartzImport (MediaWiki importer)";
/** Seconds of replication lag past which the wiki asks us to come back later. */
const MAX_LAG = "5";
const MAX_TRIES = 5;
/** How long to wait when the wiki asks for a pause without naming one. */
const DEFAULT_PAUSE_SECONDS = 5;
/** A longer `Retry-After` fails the request instead of leaving the terminal silent. */
const MAX_PAUSE_SECONDS = 120;
const REQUEST_TIMEOUT = "60 seconds";
/** The most titles the API takes in one request from an anonymous client. */
const TITLES_PER_REQUEST = 50;

/** The licence a wiki states for its text. Either field is empty when the wiki leaves it so. */
export interface Licence {
  readonly name: string;
  readonly url: string;
}

export interface Namespace {
  readonly id: number;
  /** Its local name, and every other name a title may use for it. */
  readonly name: string;
  readonly otherNames: readonly string[];
  /** Whether MediaWiki counts its pages as articles. */
  readonly content: boolean;
}

export interface Wiki {
  readonly name: string;
  /** Its `api.php`. */
  readonly api: string;
  /** An article's address, with `$1` where its title goes. */
  readonly articleUrl: string;
  readonly mainPage: string;
  /** Whether titles start with a capital whatever a link writes, as they do on most wikis. */
  readonly capitalLinks: boolean;
  readonly licence: Licence;
  readonly namespaces: readonly Namespace[];
}

/** Where readers find the page `title` on the wiki. */
export const articleAddress = (wiki: Wiki, title: string): string =>
  wiki.articleUrl.replace("$1", () => encodeURIComponent(title.replaceAll(" ", "_")).replaceAll("%3A", ":").replaceAll("%2F", "/"));

export interface WikiPage {
  readonly title: string;
  readonly revision: number;
  readonly empty: boolean;
  /** `wikitext` for an article; anything else has no article to convert. */
  readonly contentModel: string;
  /** The title the article shows, as HTML, when it sets one. */
  readonly displayTitle?: string;
}

/** One step of a redirect: `from` leads to `to`, maybe to a section of it. */
export interface Redirect {
  readonly from: string;
  readonly to: string;
  readonly section?: string;
}

export interface WikiContents {
  readonly pages: readonly WikiPage[];
  readonly redirects: readonly Redirect[];
  readonly hiddenCategories: readonly string[];
}

interface ApiPage {
  ns?: number;
  title: string;
  missing?: boolean;
  invalid?: boolean;
  redirect?: boolean;
  length?: number;
  lastrevid?: number;
  contentmodel?: string;
  pageprops?: { displaytitle?: string };
  redirects?: { title: string }[];
}

interface ApiNamespace {
  id: number;
  name: string;
  canonical?: string;
  content?: boolean;
}

/** The parts of an API answer the importer reads. */
interface ApiAnswer {
  error?: { code: string; info: string };
  continue?: Record<string, string>;
  query?: {
    general?: { sitename: string; server: string; articlepath: string; mainpage: string; case?: string };
    rightsinfo?: { url?: string; text?: string };
    namespaces?: Record<string, ApiNamespace>;
    namespacealiases?: { id: number; alias: string }[];
    pages?: ApiPage[];
    redirects?: { from: string; to: string; tofragment?: string }[];
    normalized?: { from: string; to: string }[];
    allcategories?: { category: string; hidden?: boolean }[];
  };
}

/** The wiki asked for a pause. */
class Busy extends WikiRequestFailed {
  constructor(url: string, readonly seconds: number, status: number, reason: string) {
    super({ url, status, message: `${new URL(url).host} is busy (${reason}). Try again later.` });
  }
}

/** The connection failed before the wiki answered. */
class Unreachable extends WikiRequestFailed {}

/** `Retry-After` as seconds from now: it holds either seconds or a date. */
function pauseSeconds(header: string | null): number {
  if (!header) return DEFAULT_PAUSE_SECONDS;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const until = Date.parse(header);
  return Number.isNaN(until) ? DEFAULT_PAUSE_SECONDS : Math.max(0, (until - Date.now()) / 1000);
}

/** Wikitext to render, for the one request that sends something. */
interface Submission {
  readonly wikitext: string;
}

const fetchOnce = (url: string, submission?: Submission): Effect.Effect<{ text: string; url: string }, WikiRequestFailed> =>
  Effect.gen(function* () {
    const { response, text } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(url, {
          signal,
          headers: { "user-agent": USER_AGENT, ...(submission && { "content-type": "application/json" }) },
          ...(submission && { method: "POST", body: JSON.stringify(submission) }),
        });
        return { response, text: await response.text() };
      },
      catch: (cause) => {
        const reason = cause instanceof Error && cause.cause instanceof Error ? cause.cause.message : String(cause);
        return new Unreachable({ url, message: `Couldn't reach ${new URL(url).host}: ${reason}.` });
      },
    });
    const { status } = response;
    if (response.headers.get("cf-mitigated") === "challenge") {
      return yield* new WikiRequestFailed({
        url, status,
        message: `${new URL(url).host} only answers browsers, so it can't be imported from its address.`,
      });
    }
    // A lagging wiki answers 200 with an error, and says when to come back as a busy one does.
    const apiError = response.headers.get("mediawiki-api-error") ?? "";
    if (status === 429 || status === 503 || apiError === "maxlag" || apiError === "ratelimited") {
      return yield* new Busy(url, pauseSeconds(response.headers.get("retry-after")), status, apiError || `HTTP ${status}`);
    }
    if (!response.ok) {
      return yield* new WikiRequestFailed({ url, status, message: `${url} answered HTTP ${status}.` });
    }
    return { text, url: response.url || url };
  });

/** Waits as long as the wiki asks before trying again, and backs off by itself when it can't be reached. */
const request = (url: string, submission?: Submission) => {
  const attempt = fetchOnce(url, submission).pipe(
    Effect.timeoutFail({
      duration: REQUEST_TIMEOUT,
      onTimeout: () => new Unreachable({ url, message: `${new URL(url).host} took too long to answer.` }),
    }),
  );
  return attempt.pipe(
    Effect.tapError((error) => error instanceof Busy && error.seconds <= MAX_PAUSE_SECONDS
      ? Effect.sleep(Duration.seconds(error.seconds))
      : Effect.void),
    Effect.retry({
      while: (error) => (error instanceof Busy && error.seconds <= MAX_PAUSE_SECONDS) || error instanceof Unreachable,
      schedule: Schedule.intersect(Schedule.exponential("200 millis"), Schedule.recurs(MAX_TRIES - 1)),
    }),
  );
};

const callApi = (api: string, parameters: Record<string, string>): Effect.Effect<ApiAnswer, WikiRequestFailed> =>
  Effect.gen(function* () {
    const query = new URLSearchParams({ ...parameters, format: "json", formatversion: "2", maxlag: MAX_LAG });
    const url = `${api}?${query}`;
    const { text } = yield* request(url);
    const answer = yield* Effect.try({
      try: () => JSON.parse(text) as ApiAnswer,
      catch: () => new WikiRequestFailed({ url, message: `${api} didn't answer with JSON.` }),
    });
    if (answer.error) return yield* new WikiRequestFailed({ url, message: `${api}: ${answer.error.info}` });
    return answer;
  });

/** Every part of a listing the API answers in pieces. */
const callApiFully = (api: string, parameters: Record<string, string>) =>
  Effect.gen(function* () {
    const answers: ApiAnswer[] = [];
    let next: Record<string, string> | undefined = {};
    while (next) {
      const answer: ApiAnswer = yield* callApi(api, { ...parameters, ...next });
      answers.push(answer);
      next = answer.continue;
    }
    return answers;
  });

const chunks = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

const EDIT_URI = /<link\b(?=[^>]*\brel=["']EditURI["'])[^>]*\bhref=["']([^"']+)["']/i;

/** Finds the wiki's API from any of its pages, which name it in a `<link rel="EditURI">`, then asks what it is. */
export const openWiki = (address: string): Effect.Effect<Wiki, WikiNotFound | WikiRequestFailed> =>
  Effect.gen(function* () {
    const start = yield* Effect.try({
      try: () => new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`),
      catch: () => new WikiNotFound({ address, message: `"${address}" isn't a web address.` }),
    });
    let api = `${start.origin}${start.pathname}`;
    if (!start.pathname.endsWith("/api.php")) {
      const page = yield* request(start.href);
      const link = EDIT_URI.exec(page.text)?.[1];
      if (!link) {
        return yield* new WikiNotFound({ address, message: `${start.href} doesn't look like a MediaWiki wiki: it names no API.` });
      }
      const found = new URL(link.replaceAll("&amp;", "&"), page.url);
      api = `${found.origin}${found.pathname}`;
      // The page is the wiki's to write, so it can't send the importer to another machine, such as one on this network.
      if (found.host !== new URL(page.url).host) {
        return yield* new WikiNotFound({
          address, message: `${page.url} says its API is on another host. If ${api} is right, import from that address.`,
        });
      }
    }

    const { query } = yield* callApi(api, {
      action: "query", meta: "siteinfo", siprop: "general|rightsinfo|namespaces|namespacealiases",
    });
    const general = query?.general;
    if (!general) return yield* new WikiNotFound({ address, message: `${api} doesn't say which wiki it is.` });
    return {
      name: general.sitename,
      api,
      articleUrl: new URL(general.server, api).origin + general.articlepath,
      mainPage: general.mainpage,
      capitalLinks: general.case !== "case-sensitive",
      licence: { name: query.rightsinfo?.text ?? "", url: query.rightsinfo?.url ?? "" },
      namespaces: Object.values(query.namespaces ?? {}).map((namespace) => ({
        id: namespace.id,
        name: namespace.name,
        content: namespace.content ?? false,
        otherNames: [
          ...(namespace.canonical ? [namespace.canonical] : []),
          ...(query.namespacealiases ?? []).filter(({ id }) => id === namespace.id).map(({ alias }) => alias),
        ],
      })),
    };
  });

/** The API spreads one page's properties over several answers when there are many. */
function mergePages(answers: readonly ApiAnswer[]): ApiPage[] {
  const pages = new Map<string, ApiPage>();
  for (const page of answers.flatMap((answer) => answer.query?.pages ?? [])) {
    const known = pages.get(page.title);
    pages.set(page.title, {
      ...known, ...page,
      redirects: [...(known?.redirects ?? []), ...(page.redirects ?? [])],
    });
  }
  return [...pages.values()];
}

const PAGE_PROPERTIES = { action: "query", prop: "info|pageprops", ppprop: "displaytitle" };

/**
 * The wiki's current articles, the redirects that lead to them, and its hidden categories. `only` narrows the articles
 * to those titles, and the redirects to the ones straight to them.
 */
export const readContents = (wiki: Wiki, only: readonly string[] = []) =>
  Effect.gen(function* () {
    let pages: ApiPage[];
    let redirectTitles: string[];
    if (only.length > 0) {
      const answers = yield* Effect.forEach(chunks(only, TITLES_PER_REQUEST), (titles) => callApiFully(wiki.api, {
        ...PAGE_PROPERTIES, prop: "info|pageprops|redirects", rdlimit: "max", redirects: "1", titles: titles.join("|"),
      }));
      pages = mergePages(answers.flat());
      const missing = pages.filter((page) => page.missing || page.invalid).map((page) => page.title);
      if (missing.length > 0) {
        return yield* new WikiNotFound({ address: wiki.api, message: `${wiki.name} has no article named ${missing.join(", ")}.` });
      }
      redirectTitles = pages.flatMap((page) => page.redirects ?? []).map((redirect) => redirect.title);
    } else {
      const listing = (redirects: "redirects" | "nonredirects") =>
        Effect.forEach(wiki.namespaces.filter((namespace) => namespace.content), ({ id }) => callApiFully(wiki.api, {
          ...PAGE_PROPERTIES, generator: "allpages", gapnamespace: String(id), gapfilterredir: redirects, gaplimit: "max",
        })).pipe(Effect.map((answers) => mergePages(answers.flat())));
      pages = yield* listing("nonredirects");
      redirectTitles = (yield* listing("redirects")).map((page) => page.title);
    }

    const redirects = yield* Effect.forEach(chunks(redirectTitles, TITLES_PER_REQUEST), (titles) =>
      callApiFully(wiki.api, { action: "query", redirects: "1", titles: titles.join("|") }));
    const categories = yield* callApiFully(wiki.api, {
      action: "query", list: "allcategories", acprop: "hidden", aclimit: "max",
    });

    const contents: WikiContents = {
      pages: pages.map((page) => ({
        title: page.title,
        revision: page.lastrevid ?? 0,
        empty: page.length === 0,
        contentModel: page.contentmodel ?? "wikitext",
        displayTitle: page.pageprops?.displaytitle,
      })),
      redirects: redirects.flat().flatMap((answer) => answer.query?.redirects ?? [])
        .map(({ from, to, tofragment }) => ({ from, to, section: tofragment || undefined })),
      hiddenCategories: categories.flatMap((answer) => answer.query?.allcategories ?? [])
        .filter((category) => category.hidden).map(({ category }) => category),
    };
    return contents;
  });

/**
 * The article each title names, by the title as asked, in the spelling MediaWiki stores and after any redirects. A
 * title that names no article maps to undefined.
 */
export const resolveTitles = (wiki: Wiki, titles: readonly string[]) =>
  Effect.gen(function* () {
    // The API reads `|` as the start of the next title.
    const askable = titles.filter((title) => !title.includes("|"));
    const answers = (yield* Effect.forEach(chunks(askable, TITLES_PER_REQUEST), (some) => callApiFully(wiki.api, {
      action: "query", prop: "info", redirects: "1", titles: some.map((title) => title.normalize("NFC")).join("|"),
    }))).flat();
    const steps = new Map(answers.flatMap(({ query }) => [...query?.normalized ?? [], ...query?.redirects ?? []])
      .map(({ from, to }) => [from, to]));
    const articles = new Set(wiki.namespaces.filter((namespace) => namespace.content).map(({ id }) => id));
    const existing = new Set(mergePages(answers)
      .filter((page) => !page.missing && !page.invalid && articles.has(page.ns ?? 0)).map((page) => page.title));
    return new Map(titles.map((asked) => {
      let title = asked.normalize("NFC");
      for (const seen = new Set<string>(); steps.has(title) && !seen.has(title); title = steps.get(title)!) seen.add(title);
      return [asked, existing.has(title) ? title : undefined];
    }));
  });

const restUrl = (wiki: Wiki, path: string) => `${wiki.api.replace(/api\.php$/, "rest.php")}/v1/${path}`;
const titleInPath = (title: string) => encodeURIComponent(title.replaceAll(" ", "_"));

/** Parsoid's HTML of one revision: templates arrive expanded, with their names and parameters still attached. */
export const readRevision = (wiki: Wiki, revision: number) =>
  request(restUrl(wiki, `revision/${revision}/html`)).pipe(Effect.map(({ text }) => text));

/** Parsoid's HTML of a page as it is now. */
export const readPage = (wiki: Wiki, title: string) =>
  request(restUrl(wiki, `page/${titleInPath(title)}/html`)).pipe(Effect.map(({ text }) => text));

/** Has the wiki render `wikitext` as if it stood on the page `title`, without saving anything. */
export const renderWikitext = (wiki: Wiki, title: string, wikitext: string) =>
  request(restUrl(wiki, `transform/wikitext/to/html/${titleInPath(title)}`), { wikitext }).pipe(Effect.map(({ text }) => text));

/** Whether only the page asked for is at fault, so the rest of the import can go on. */
export const isPageFailure = (error: WikiRequestFailed): boolean => !(error instanceof Busy || error instanceof Unreachable);
