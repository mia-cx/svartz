/**
 * Reads a MediaWiki wiki over its public API, one request at a time. Every article is read by revision id, so an older
 * revision is read, and converts, the same way as the latest.
 */
import { Duration, Effect, Schedule } from "effect";
import { isAddressName } from "./credit";
import { WikiNotFound, WikiRequestFailed } from "./errors";
import { fetchPublic, Refused } from "./public-fetch";

/** Names the software and nobody in particular. */
const USER_AGENT = "SvartzImport (MediaWiki importer)";
/** Seconds of replication lag past which the wiki asks us to come back later. */
const MAX_LAG = "5";
const MAX_TRIES = 5;
const SERVER_ERROR_RETRIES = 2;
/** How long to wait when the wiki asks for a pause without naming one. */
const DEFAULT_PAUSE_SECONDS = 5;
/** A longer `Retry-After` fails the request instead of leaving the terminal silent. */
const MAX_PAUSE_SECONDS = 120;
const REQUEST_TIMEOUT = "60 seconds";
/** A video takes longer than a page. */
const FILE_TIMEOUT = "10 minutes";
/** The most titles the API takes in one request from an anonymous client. */
export const TITLES_PER_REQUEST = 50;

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
  /** Its `index.php`, which shows any revision by number. */
  readonly indexUrl: string;
  /** The folders it keeps uploads in, its own and those of wikis it shares files with. */
  readonly uploads: readonly string[];
  readonly mainPage: string;
  /** Whether titles start with a capital whatever a link writes, as they do on most wikis. */
  readonly capitalLinks: boolean;
  readonly licence: Licence;
  readonly namespaces: readonly Namespace[];
}

/** Where readers find the page `title` on the wiki. */
export const articleAddress = (wiki: Wiki, title: string): string =>
  wiki.articleUrl.replace("$1", () => encodeURIComponent(title.replaceAll(" ", "_")).replaceAll("%3A", ":").replaceAll("%2F", "/"));

/** Where readers find one revision. It says which page by number, which stays when the page gets another title. */
export const revisionAddress = (wiki: Wiki, page: number, revision: number): string =>
  `${wiki.indexUrl}?curid=${page}&oldid=${revision}`;

/** The page and revision that {@link revisionAddress} names, or undefined for any other address. */
export const readRevisionAddress = (wiki: Wiki, address: string): { page: number; revision: number } | undefined => {
  const numbers = address.startsWith(`${wiki.indexUrl}?`) && /^curid=(\d+)&oldid=(\d+)$/.exec(address.slice(wiki.indexUrl.length + 1));
  return numbers ? { page: Number(numbers[1]), revision: Number(numbers[2]) } : undefined;
};

export interface WikiPage {
  /** Its number, which it keeps under any title. */
  readonly id: number;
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
  /** Every category by name, with those the wiki hides from readers apart. */
  readonly categories: readonly string[];
  readonly hiddenCategories: readonly string[];
}

/** One edit to a page. */
export interface Revision {
  readonly id: number;
  readonly page: number;
  /** The title its page has now. */
  readonly title: string;
  readonly at: Date;
  readonly user: {
    /** Undefined for someone without an account, or whose name the wiki hides. */
    readonly name?: string;
    readonly id: number;
  };
  /** Empty when the author gave none, or the wiki hides it. */
  readonly summary: string;
  /** Whether the wiki hides what the edit left on the page. */
  readonly hidden: boolean;
}

export interface History {
  /** Every edit, in the order they were made. */
  readonly revisions: readonly Revision[];
  /** The addresses of people who edited without an account, in lower case: only for taking them out of text. */
  readonly addresses: ReadonlySet<string>;
  /** What the wiki hides, of which edits. */
  readonly hidden: readonly string[];
}

interface ApiRevision {
  revid: number;
  timestamp: string;
  user?: string;
  userid?: number;
  userhidden?: boolean;
  anon?: boolean;
  temp?: boolean;
  comment?: string;
  commenthidden?: boolean;
  sha1hidden?: boolean;
  texthidden?: boolean;
  suppressed?: boolean;
}

interface ApiPage {
  pageid?: number;
  ns?: number;
  title: string;
  missing?: boolean;
  /** The wiki has the file elsewhere, on a repository it shares. */
  known?: boolean;
  invalid?: boolean;
  redirect?: boolean;
  length?: number;
  lastrevid?: number;
  contentmodel?: string;
  pageprops?: { displaytitle?: string };
  redirects?: { title: string }[];
  revisions?: ApiRevision[];
  imageinfo?: ApiFileVersion[];
}

/** One version of a file. */
export interface ApiFileVersion {
  timestamp: string;
  user?: string;
  userid?: number;
  userhidden?: boolean;
  anon?: boolean;
  temp?: boolean;
  comment?: string;
  commenthidden?: boolean;
  filehidden?: boolean;
  filemissing?: boolean;
  suppressed?: boolean;
  url?: string;
  descriptionurl?: string;
  size?: number;
  mime?: string;
  sha1?: string;
  /** What the file's page states about it, as HTML. An empty array when it states nothing. */
  extmetadata?: Record<string, { value?: unknown }> | [];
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
    general?: { sitename: string; server: string; articlepath: string; mainpage: string; case?: string; script?: string };
    rightsinfo?: { url?: string; text?: string };
    namespaces?: Record<string, ApiNamespace>;
    repos?: { url?: string; thumbUrl?: string }[];
    namespacealiases?: { id: number; alias: string }[];
    pages?: ApiPage[];
    redirects?: { from: string; to: string; tofragment?: string }[];
    normalized?: { from: string; to: string }[];
    allrevisions?: { pageid: number; title: string; revisions: ApiRevision[] }[];
    allcategories?: { category: string; hidden?: boolean }[];
    allimages?: { title: string }[];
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

/** Reads an answer's body: as text, or a file's bytes. */
type ReadBody<T> = (response: Response) => Promise<T>;
/** `fetch`, or something stricter. */
type Fetch = (url: string, init: { signal: AbortSignal; headers: Record<string, string>; method?: string; body?: string }) => Promise<Response>;

const fetchOnce = <T>(send: Fetch, url: string, read: ReadBody<T>, submission?: Submission): Effect.Effect<{ body: T; url: string }, WikiRequestFailed> =>
  Effect.gen(function* () {
    const { response, body } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await send(url, {
          signal,
          headers: { "user-agent": USER_AGENT, ...(submission && { "content-type": "application/json" }) },
          ...(submission && { method: "POST", body: JSON.stringify(submission) }),
        });
        return { response, body: await read(response) };
      },
      catch: (cause) => {
        if (cause instanceof Refused) return new WikiRequestFailed({ url, message: `${cause.message}.` });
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
    return { body, url: response.url || url };
  });

/** Waits as long as the wiki asks before trying again, and backs off by itself when it can't be reached. */
const requestBody = <T>(send: Fetch, url: string, read: ReadBody<T>, timeout: Duration.DurationInput, submission?: Submission) => {
  const attempt = fetchOnce(send, url, read, submission).pipe(
    Effect.timeoutFail({
      duration: timeout,
      onTimeout: () => new Unreachable({ url, message: `${new URL(url).host} took too long to answer.` }),
    }),
  );
  return attempt.pipe(
    // Some pages always fail, so this gives up soon.
    Effect.retry({
      while: (error) => !(error instanceof Busy) && (error.status ?? 0) >= 500,
      schedule: Schedule.intersect(Schedule.exponential("200 millis"), Schedule.recurs(SERVER_ERROR_RETRIES)),
    }),
    Effect.tapError((error) => error instanceof Busy && error.seconds <= MAX_PAUSE_SECONDS
      ? Effect.sleep(Duration.seconds(error.seconds))
      : Effect.void),
    Effect.retry({
      while: (error) => (error instanceof Busy && error.seconds <= MAX_PAUSE_SECONDS) || error instanceof Unreachable,
      schedule: Schedule.intersect(Schedule.exponential("200 millis"), Schedule.recurs(MAX_TRIES - 1)),
    }),
  );
};

const request = (url: string, submission?: Submission) =>
  requestBody(fetch, url, (response) => response.text(), REQUEST_TIMEOUT, submission).pipe(Effect.map(({ body: text, url }) => ({ text, url })));

/** A file's bytes, of which there are at most `most`, from the wiki itself or the public internet. */
export const readBytes = (wiki: Wiki, url: string, most: number) =>
  requestBody((address, init) => fetchPublic(address, init, new URL(wiki.api).host, most), url, async (response) => new Uint8Array(await response.arrayBuffer()), FILE_TIMEOUT).pipe(Effect.map(({ body }) => body));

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
export const callApiFully = (api: string, parameters: Record<string, string>) =>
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

export const chunks = <T>(items: readonly T[], size: number): T[][] =>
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
      action: "query", meta: "siteinfo|filerepoinfo", siprop: "general|rightsinfo|namespaces|namespacealiases", friprop: "url|thumbUrl",
    });
    const general = query?.general;
    if (!general) return yield* new WikiNotFound({ address, message: `${api} doesn't say which wiki it is.` });
    return {
      name: general.sitename,
      api,
      articleUrl: new URL(general.server, api).origin + general.articlepath,
      indexUrl: new URL(general.script ?? new URL(api).pathname.replace(/api\.php$/, "index.php"), new URL(general.server, api)).href,
      uploads: (query.repos ?? []).flatMap(({ url, thumbUrl }) => [url, thumbUrl]).filter((folder) => folder !== undefined).map((folder) => new URL(folder, api).href),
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
      revisions: [...(known?.revisions ?? []), ...(page.revisions ?? [])],
    });
  }
  return [...pages.values()];
}

/** The namespaces of articles, as a parameter. Nothing else comes over, a user page that redirects to one included. */
const articleNamespaces = (wiki: Wiki): string => wiki.namespaces.filter((namespace) => namespace.content).map(({ id }) => id).join("|");

const PAGE_PROPERTIES = { action: "query", prop: "info|pageprops", ppprop: "displaytitle" };

/**
 * The wiki's current articles, the redirects that lead to them, and its hidden categories. `only` narrows the articles
 * to those titles, and the redirects to the ones that lead to them.
 */
export const readContents = (wiki: Wiki, only: readonly string[] = []) =>
  Effect.gen(function* () {
    let pages: ApiPage[];
    let redirectTitles: string[];
    if (only.length > 0) {
      const answers = yield* Effect.forEach(chunks(only, TITLES_PER_REQUEST), (titles) => callApiFully(wiki.api, {
        ...PAGE_PROPERTIES, redirects: "1", titles: titles.join("|"),
      }));
      pages = mergePages(answers.flat());
      const missing = pages.filter((page) => page.missing || page.invalid).map((page) => page.title);
      if (missing.length > 0) {
        return yield* new WikiNotFound({ address: wiki.api, message: `${wiki.name} has no article named ${missing.join(", ")}.` });
      }
      redirectTitles = (yield* readRedirectsTo(wiki, pages.map((page) => page.title), articleNamespaces(wiki))).map(({ from }) => from);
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
    const categories = (yield* callApiFully(wiki.api, {
      action: "query", list: "allcategories", acprop: "hidden", aclimit: "max",
    })).flatMap((answer) => answer.query?.allcategories ?? []);

    const contents: WikiContents = {
      pages: pages.map((page) => ({
        id: page.pageid ?? 0,
        title: page.title,
        revision: page.lastrevid ?? 0,
        empty: page.length === 0,
        contentModel: page.contentmodel ?? "wikitext",
        displayTitle: page.pageprops?.displaytitle,
      })),
      redirects: redirects.flat().flatMap((answer) => answer.query?.redirects ?? [])
        .map(({ from, to, tofragment }) => ({ from, to, section: tofragment || undefined })),
      categories: categories.map(({ category }) => category),
      hiddenCategories: categories.filter(({ hidden }) => hidden).map(({ category }) => category),
    };
    return contents;
  });

const REVISION_PROPERTIES = "ids|timestamp|user|userid|comment|sha1";

/**
 * Every edit to the wiki's articles and to the redirects among them, or only to `contents` for a partial import. Here
 * is where the names of people without an account end: a {@link Revision} never carries one.
 */
export const readHistory = (wiki: Wiki, contents: WikiContents, partial: boolean) =>
  Effect.gen(function* () {
    let pages: { id: number; title: string; revisions: ApiRevision[] }[];
    if (partial) {
      const titles = [...contents.pages.map(({ title }) => title), ...contents.redirects.map(({ from }) => from)];
      pages = (yield* Effect.forEach([...new Set(titles)], (title) => callApiFully(wiki.api, {
        action: "query", prop: "revisions", titles: title, rvprop: REVISION_PROPERTIES, rvlimit: "max",
      }))).flatMap((answers) => mergePages(answers)).map((page) => ({ id: page.pageid ?? 0, title: page.title, revisions: page.revisions ?? [] }));
    } else {
      pages = (yield* callApiFully(wiki.api, {
        action: "query", list: "allrevisions", arvprop: REVISION_PROPERTIES, arvlimit: "max", arvdir: "newer",
        arvnamespace: articleNamespaces(wiki),
      })).flatMap((answer) => answer.query?.allrevisions ?? []).map(({ pageid, title, revisions }) => ({ id: pageid, title, revisions }));
    }

    const addresses = new Set<string>();
    const hidden: string[] = [];
    const revisions = pages.flatMap((page) => page.revisions.map((revision): Revision => {
      const anonymous = revision.anon || revision.temp || (revision.user !== undefined && isAddressName(revision.user));
      if (anonymous && revision.user !== undefined) addresses.add(revision.user.replace(/^.*>/, "").toLowerCase());
      const isTextHidden = Boolean(revision.sha1hidden || revision.texthidden || revision.suppressed);
      if (isTextHidden || revision.userhidden || revision.commenthidden) {
        hidden.push([revision.revid, isTextHidden && "text", revision.userhidden && "user", revision.commenthidden && "comment"].filter(Boolean).join(" "));
      }
      return {
        id: revision.revid, page: page.id, title: page.title, at: new Date(revision.timestamp),
        user: { name: anonymous || revision.userhidden ? undefined : revision.user, id: revision.userid ?? 0 },
        summary: revision.commenthidden ? "" : revision.comment ?? "",
        hidden: isTextHidden,
      };
    }));
    const history: History = { revisions: revisions.sort((a, b) => a.at.getTime() - b.at.getTime() || a.id - b.id), addresses, hidden: hidden.sort() };
    return history;
  });

export const FILE_NAMESPACE = 6;
const TEMPLATE_NAMESPACE = 10;

/** The page a title from the mapping names. */
export interface NamedPage {
  /** In the wiki's own spelling; without its namespace when it's a file. */
  readonly title: string;
  /** With its namespace, whatever it is. */
  readonly fullTitle: string;
  readonly isFile: boolean;
}

/** The page that exists under each title, by the title as asked and after any redirects. */
const lookUp = (wiki: Wiki, titles: readonly string[]) =>
  Effect.gen(function* () {
    // The API reads `|` as the start of the next title.
    const askable = titles.filter((title) => !title.includes("|"));
    const answers = (yield* Effect.forEach(chunks(askable, TITLES_PER_REQUEST), (some) => callApiFully(wiki.api, {
      action: "query", prop: "info", redirects: "1", titles: some.map((title) => title.normalize("NFC")).join("|"),
    }))).flat();
    const steps = new Map(answers.flatMap(({ query }) => [...query?.normalized ?? [], ...query?.redirects ?? []])
      .map(({ from, to }) => [from, to]));
    const existing = new Map(mergePages(answers).filter((page) => (!page.missing || page.known) && !page.invalid).map((page) => [page.title, page]));
    return new Map(titles.map((asked) => {
      let title = asked.normalize("NFC");
      for (const seen = new Set<string>(); steps.has(title) && !seen.has(title); title = steps.get(title)!) seen.add(title);
      return [asked, existing.get(title)];
    }));
  });

/**
 * The article or file each title names, by the title as asked, in the spelling MediaWiki stores and after any redirects.
 * A title that names neither maps to undefined.
 */
export const resolveTitles = (wiki: Wiki, titles: readonly string[]) =>
  lookUp(wiki, titles).pipe(Effect.map((pages) => {
    const articles = new Set(wiki.namespaces.filter((namespace) => namespace.content).map(({ id }) => id));
    return new Map([...pages].map(([asked, page]): [string, NamedPage | undefined] => {
      if (page?.ns === FILE_NAMESPACE) return [asked, { title: page.title.replace(/^[^:]+:/, ""), fullTitle: page.title, isFile: true }];
      return [asked, page && articles.has(page.ns ?? 0) ? { title: page.title, fullTitle: page.title, isFile: false } : undefined];
    }));
  }));

/** Every title of a template, those of the redirects to it included; undefined when the wiki has no such template. */
export const readTemplateTitles = (wiki: Wiki, name: string) =>
  Effect.gen(function* () {
    // MediaWiki knows this prefix in every language.
    const asked = `Template:${name.replace(/^template:/i, "")}`;
    const page = (yield* lookUp(wiki, [asked])).get(asked);
    if (!page) return undefined;
    return [page.title, ...(yield* readRedirectsTo(wiki, [page.title], String(TEMPLATE_NAMESPACE))).map(({ from }) => from)];
  });

/** Every redirect that leads to one of `titles`, straight or through others, from anywhere on the wiki or only from `namespaces`. */
export const readRedirectsTo = (wiki: Wiki, titles: readonly string[], namespaces?: string) =>
  Effect.gen(function* () {
    const ends = new Map(titles.map((title) => [title, title]));
    for (let next = [...titles]; next.length > 0;) {
      const pages = mergePages((yield* Effect.forEach(chunks(next, TITLES_PER_REQUEST), (some) => callApiFully(wiki.api, {
        action: "query", prop: "redirects", rdlimit: "max", ...(namespaces !== undefined && { rdnamespace: namespaces }), titles: some.join("|"),
      }))).flat());
      next = [];
      for (const page of pages) {
        for (const { title } of page.redirects ?? []) {
          if (ends.has(title)) continue;
          ends.set(title, ends.get(page.title)!);
          next.push(title);
        }
      }
    }
    return [...ends].filter(([from]) => !titles.includes(from)).map(([from, to]) => ({ from, to }));
  });

/** A file's name when `title` is in the file namespace, whatever the wiki calls it. */
export const fileName = (wiki: Wiki, title: string): string | undefined => {
  const namespace = wiki.namespaces.find(({ id }) => id === FILE_NAMESPACE);
  return namespace && title.startsWith(`${namespace.name}:`) ? title.slice(namespace.name.length + 1) : undefined;
};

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
