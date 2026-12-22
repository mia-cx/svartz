/** What the wiki says about its files: every version of each, who uploaded it, and what else has the same bytes. */
import { createHash } from "node:crypto";
import { Effect } from "effect";
import {
  articleAddress, callApiFully, chunks, FILE_NAMESPACE, readBytes, readRedirectsTo, TITLES_PER_REQUEST,
  type ApiFileVersion, type Licence, type Wiki,
} from "./client";
import { isAddressName } from "./credit";
import { WikiRequestFailed } from "./errors";
import type { HeldName } from "./held";
import { parseBody, plainText } from "./html";

/** One version of a file, as somebody uploaded it. */
export interface FileVersion {
  readonly at: Date;
  readonly url: string;
  readonly bytes: number;
  /** The type the wiki gives it, such as `image/png`. */
  readonly type: string;
  readonly sha1: string;
  readonly uploader: {
    /** Undefined for someone without an account, or whose name the wiki hides. */
    readonly name?: string;
    readonly id: number;
  };
  /** Empty when the uploader gave none, or the wiki hides it. */
  readonly summary: string;
  /** The licence the file's page states, if any. */
  readonly licence?: Licence;
}

export interface WikiFile {
  /** Without its namespace. */
  readonly name: string;
  /** Its page, where the wiki credits it. */
  readonly page: string;
  /** Every version the wiki still shows, the oldest first. There is at least one. */
  readonly versions: readonly FileVersion[];
}

export interface WikiFiles {
  /** What each name leads to, through any redirects. Undefined when the wiki has no such file. */
  readonly find: (name: string) => WikiFile | undefined;
  /** The addresses of people who uploaded without an account, in lower case: only for taking them out of text. */
  readonly addresses: ReadonlySet<string>;
}

/** A page's own words about its file, which come as HTML. */
const stated = (version: ApiFileVersion, field: string): string => {
  const value = Array.isArray(version.extmetadata) ? undefined : version.extmetadata?.[field]?.value;
  return typeof value === "string" ? plainText(parseBody(value)) : "";
};

const isAnonymous = ({ anon, temp, user }: ApiFileVersion) => Boolean(anon || temp || (user !== undefined && isAddressName(user)));

function versionOf(version: ApiFileVersion): FileVersion[] {
  const { timestamp, url, sha1, size = 0, mime = "", user, userid = 0, comment = "" } = version;
  if (url === undefined || sha1 === undefined || version.filehidden || version.filemissing || version.suppressed) return [];
  const name = stated(version, "LicenseShortName"), link = stated(version, "LicenseUrl");
  return [{
    at: new Date(timestamp), url, bytes: size, type: mime, sha1,
    uploader: { name: isAnonymous(version) || version.userhidden ? undefined : user, id: userid },
    summary: version.commenthidden ? "" : comment,
    ...((name || link) && { licence: { name, url: /^https?:/i.test(link) ? link : "" } }),
  }];
}

/** The most versions of one file a wiki lists when it's asked about several. It drops the rest without a word, and only goes on for a file by itself. */
const MOST_VERSIONS = 500;

/** Every version of the files with these names, given without their namespace. */
export const readFiles = (wiki: Wiki, names: Iterable<string>) =>
  Effect.gen(function* () {
    const namespace = wiki.namespaces.find(({ id }) => id === FILE_NAMESPACE)?.name ?? "File";
    const titles = [...new Set(names)].filter((name) => !name.includes("|")).map((name) => `${namespace}:${name}`);
    const ask = (some: readonly string[]) => callApiFully(wiki.api, {
      action: "query", prop: "imageinfo", redirects: "1", titles: some.join("|"), iilimit: "max",
      iiprop: "timestamp|user|userid|comment|url|size|mime|sha1|extmetadata", iiextmetadatafilter: "LicenseShortName|LicenseUrl",
    });
    const answers = (yield* Effect.forEach(chunks(titles, TITLES_PER_REQUEST), ask)).flat();
    const steps = new Map(answers.flatMap(({ query }) => [...query?.normalized ?? [], ...query?.redirects ?? []]).map(({ from, to }) => [from, to]));
    const found = new Map<string, ApiFileVersion[]>();
    // The API spreads the versions of many files over several answers.
    for (const { title, imageinfo } of answers.flatMap(({ query }) => query?.pages ?? [])) found.set(title, [...found.get(title) ?? [], ...imageinfo ?? []]);
    for (const [title, { length }] of [...found]) {
      if (length < MOST_VERSIONS || titles.length === 1) continue;
      found.set(title, (yield* ask([title])).flatMap(({ query }) => query?.pages ?? []).flatMap(({ imageinfo }) => imageinfo ?? []));
    }
    const addresses = new Set([...found.values()].flat().flatMap((version) =>
      (isAnonymous(version) && version.user !== undefined ? [version.user.replace(/^.*>/, "").toLowerCase()] : [])));
    const files = new Map([...found].flatMap(([title, all]): [string, WikiFile][] => {
      const versions = all.flatMap(versionOf).sort((a, b) => a.at.getTime() - b.at.getTime());
      const page = all.find(({ descriptionurl = "" }) => /^https?:/i.test(descriptionurl))?.descriptionurl ?? articleAddress(wiki, title);
      return versions.length > 0 ? [[title, { name: title.slice(title.indexOf(":") + 1), page, versions }]] : [];
    }));
    const result: WikiFiles = {
      addresses,
      find: (name) => {
        let title = `${namespace}:${name}`;
        for (const seen = new Set<string>(); steps.has(title) && !seen.has(title); title = steps.get(title)!) seen.add(title);
        return files.get(title);
      },
    };
    return result;
  });

/** What the held files hold, so the same bytes stay behind under any other name. */
export interface HeldContent {
  /** The SHA-1 of every version of every held file. */
  readonly sha1: ReadonlySet<string>;
  /** Other files with those bytes, and the redirects to them, as names of the held file. */
  readonly names: readonly HeldName[];
}

export const readHeldContent = (wiki: Wiki, heldFiles: readonly string[]) =>
  Effect.gen(function* () {
    const files = yield* readFiles(wiki, heldFiles);
    const sha1 = new Set<string>();
    const names: HeldName[] = [];
    for (const heldFile of heldFiles) {
      for (const version of files.find(heldFile)?.versions ?? []) {
        sha1.add(version.sha1);
        const same = (yield* callApiFully(wiki.api, { action: "query", list: "allimages", aisha1: version.sha1, ailimit: "max", aiprop: "" }))
          .flatMap(({ query }) => query?.allimages ?? []).map(({ title }) => title);
        const redirects = same.length > 0 ? (yield* readRedirectsTo(wiki, same)).map(({ from }) => from) : [];
        for (const title of [...same, ...redirects]) names.push({ name: title.slice(title.indexOf(":") + 1), of: `File:${heldFile}`, isFile: true });
      }
    }
    const content: HeldContent = { sha1, names };
    return content;
  });

/** Downloads a version, and makes sure it's the one the wiki listed. */
export const downloadVersion = (wiki: Wiki, { url, sha1, bytes: listed }: FileVersion): Effect.Effect<Uint8Array, WikiRequestFailed> =>
  Effect.gen(function* () {
    if (!URL.canParse(url)) return yield* new WikiRequestFailed({ url, message: `${url} isn't a web address.` });
    const bytes = yield* readBytes(wiki, url, listed);
    if (createHash("sha1").update(bytes).digest("hex") !== sha1) {
      return yield* new WikiRequestFailed({ url, message: `${url} isn't the file the wiki lists there.` });
    }
    return bytes;
  });
