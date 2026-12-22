/** The admin's mapping file: which articles stay behind. */
import { Effect } from "effect";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { resolveTitles, type Wiki } from "./client";
import { MappingInvalid } from "./errors";

export interface Mapping {
  /** Articles that don't come over. */
  readonly skip: readonly string[];
  /** Articles that wait for a decision: they don't come over either, and the report lists them. */
  readonly hold: readonly string[];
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
    const unknown = [...resolved].filter(([, title]) => title === undefined).map(([asked]) => asked);
    if (unknown.length > 0) {
      return yield* new MappingInvalid({
        message: `The mapping file names articles that ${wiki.name} doesn't have: ${unknown.join(", ")}.`,
      });
    }
    const titles = (asked: readonly string[]) => [...new Set(asked.map((title) => resolved.get(title)!))];
    return { skip: titles(mapping.skip), hold: titles(mapping.hold) } satisfies Mapping;
  });
