/** The admin's mapping file: which articles stay behind. */
import { Effect } from "effect";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { fileName, readRedirectsTo, resolveTitles, type NamedPage, type Wiki } from "./client";
import { MappingInvalid } from "./errors";
import type { HeldName } from "./held";

export interface Mapping {
  /** Articles that don't come over. */
  readonly skip: readonly string[];
  /** Articles, and files as `File:Name`, that wait for a decision: they don't come over either, and the report lists them. */
  readonly hold: readonly string[];
}

/** The mapping in the wiki's own spelling. */
export interface ResolvedMapping extends Mapping {
  /** Held files, without their namespace: articles show neither them nor links to them. */
  readonly heldFiles: readonly string[];
  /** Every name that leads to something held, so no link can give it away. */
  readonly heldNames: readonly HeldName[];
}

export const EMPTY_MAPPING: Mapping = { skip: [], hold: [] };
const KEYS = Object.keys(EMPTY_MAPPING);

/** Reads a mapping from YAML. An unknown key fails, since a mistyped `hold` would let held articles through. */
export const parseMapping = (source: string, file: string): Effect.Effect<Mapping, MappingInvalid> =>
  Effect.gen(function* () {
    const fail = (problem: string) => new MappingInvalid({ message: `${file}: ${problem}` });
    const value = yield* Effect.try({
      try: (): unknown => parse(source) ?? {},
      catch: (cause) => fail(cause instanceof Error ? cause.message : String(cause)),
    });
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return yield* fail(`expected lists under ${KEYS.join(" and ")}.`);
    }
    const lists = new Map(Object.entries(value));
    const unknown = [...lists.keys()].filter((key) => !KEYS.includes(key));
    if (unknown.length > 0) return yield* fail(`doesn't know "${unknown.join('", "')}". It takes ${KEYS.join(" and ")}.`);

    const titles = (key: keyof Mapping) =>
      Effect.gen(function* () {
        const list: unknown = lists.get(key) ?? [];
        // A title that reads as a number or date in YAML, such as 2048, is still a title.
        if (!Array.isArray(list) || list.some((title) => typeof title !== "string" && typeof title !== "number")) {
          return yield* fail(`"${key}" must be a list of article titles.`);
        }
        return list.map(String);
      });
    return { skip: yield* titles("skip"), hold: yield* titles("hold") };
  });

export const readMapping = (file: string): Effect.Effect<Mapping, MappingInvalid> =>
  Effect.tryPromise({
    try: () => readFile(file, "utf8"),
    catch: () => new MappingInvalid({ message: `Can't read the mapping file ${file}.` }),
  }).pipe(Effect.flatMap((source) => parseMapping(source, file)));

/**
 * The mapping with each title as the wiki stores it. The wiki does the spelling, since a hold that misses its article
 * publishes it. A title that redirects names the article it leads to: renaming an article leaves a redirect behind.
 */
export const resolveMapping = (wiki: Wiki, mapping: Mapping) =>
  Effect.gen(function* () {
    const resolved = yield* resolveTitles(wiki, [...mapping.skip, ...mapping.hold]);
    const unknown = [...mapping.skip.filter((title) => !resolved.get(title) || resolved.get(title)!.isFile),
      ...mapping.hold.filter((title) => !resolved.get(title))];
    if (unknown.length > 0) {
      return yield* new MappingInvalid({
        message: `The mapping file names articles that ${wiki.name} doesn't have: ${[...new Set(unknown)].join(", ")}.`,
      });
    }
    const named = (titles: readonly string[], isFile: boolean) =>
      [...new Set(titles.map((title) => resolved.get(title)!).filter((page) => page.isFile === isFile).map(({ title }) => title))];
    const held = new Map(mapping.hold.map((title) => resolved.get(title)!).map((page) => [page.fullTitle, page]));
    // A listing of the wiki's articles misses redirects from elsewhere, and a partial import lists hardly any.
    const redirects = held.size > 0 ? yield* readRedirectsTo(wiki, [...held.keys()]) : [];
    const label = ({ title, isFile }: NamedPage) => (isFile ? `File:${title}` : title);
    const heldNames = [...[...held.keys()].map((title) => ({ from: title, to: title })), ...redirects].map(({ from, to }): HeldName => {
      const file = fileName(wiki, from);
      return { name: file ?? from, of: label(held.get(to)!), isFile: file !== undefined };
    });
    return {
      skip: named(mapping.skip, false), hold: named(mapping.hold, false), heldFiles: named(mapping.hold, true), heldNames,
    } satisfies ResolvedMapping;
  });
