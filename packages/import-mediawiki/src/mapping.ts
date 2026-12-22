/** The admin's mapping file: which articles stay behind. */
import { Effect } from "effect";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { fileName, readRedirectsTo, readTemplateTitles, resolveTitles, type NamedPage, type Wiki } from "./client";
import { MappingInvalid } from "./errors";
import { DATE_ORDERS, KINDS, type FieldRule, type InfoboxRule } from "./fields";
import { ORIGIN_FIELD } from "./frontmatter";
import type { HeldName } from "./held";

export interface Mapping {
  /** Articles that don't come over. */
  readonly skip: readonly string[];
  /** Articles, and files as `File:Name`, that wait for a decision: they don't come over either, and the report lists them. */
  readonly hold: readonly string[];
  /** What an infobox says where there's nothing to say, such as `Unknown`. */
  readonly blank: readonly string[];
  /** What infoboxes become. A template can come back for some pages only. */
  readonly infoboxes: readonly (Omit<InfoboxRule, "templates"> & { readonly template: string })[];
}

/** The mapping in the wiki's own spelling. */
export interface ResolvedMapping extends Omit<Mapping, "infoboxes"> {
  readonly infoboxes: readonly InfoboxRule[];
  /** Held files, without their namespace: articles show neither them nor links to them. */
  readonly heldFiles: readonly string[];
  /** Every name that leads to something held, so no link can give it away. */
  readonly heldNames: readonly HeldName[];
}

export const EMPTY_MAPPING: Mapping = { skip: [], hold: [], blank: [], infoboxes: [] };
const KEYS = Object.keys(EMPTY_MAPPING);

/** What the importer writes in a note itself. */
const TAKEN = new Set(["title", "aliases", "tags", "type", ORIGIN_FIELD]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isTitle = (value: unknown) => (typeof value === "string" && value.trim() !== "") || typeof value === "number";
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => values.includes(value as T);

/** Reads where one parameter goes. Throws what's wrong with it, in words. */
function readFieldRule(written: unknown): FieldRule {
  if (!isObject(written)) throw new Error("must say its field and kind, such as { field: founded, kind: date }");
  const { field: name, kind, options, written: order, ...others } = written;
  const [unknown] = Object.keys(others);
  if (unknown !== undefined) throw new Error(`has "${unknown}", which isn't a setting of a field`);
  const field = typeof name === "string" ? name.trim() : "";
  if (!field) throw new Error("must name its field, such as { field: founded, kind: date }");
  if (TAKEN.has(field)) throw new Error(`can't go to "${field}", which the import fills in itself`);
  if (!isOneOf(KINDS, kind)) throw new Error(`has ${kind === undefined ? "no kind" : `the kind "${String(kind)}"`}. The kinds are ${KINDS.join(", ")}; use text for any other`);
  if (kind === "choice" && (!Array.isArray(options) || options.length === 0)) throw new Error("is a choice, which needs its options, such as [active, disbanded]");
  if (order !== undefined && !isOneOf(DATE_ORDERS, order)) throw new Error(`has dates written "${String(order)}". That can be ${DATE_ORDERS.join(" or ")}`);
  return { field, kind, ...(Array.isArray(options) && { options: options.map(String) }), ...(order !== undefined && { written: order }) };
}

/** Reads what the infoboxes of one template become. Throws what's wrong with it, in words. */
function readInfoboxRule(written: unknown): Mapping["infoboxes"][number] {
  if (!isObject(written) || !isTitle(written.template)) throw new Error("each entry under \"infoboxes\" must name its template, such as `template: Team`");
  const { template, pages, type, fields, ...others } = written;
  const fail = (problem: string) => new Error(`the infobox "${String(template)}" ${problem}`);
  const [unknown] = Object.keys(others);
  if (unknown !== undefined) throw fail(`has "${unknown}". It takes template, pages, type and fields`);
  if (typeof type !== "string" || !type.trim()) throw fail("must name a page type, such as `type: team`");
  if (pages !== undefined && !(Array.isArray(pages) && pages.every(isTitle))) throw fail("must list article titles under pages");
  if (!isObject(fields)) throw fail("must say under fields where each parameter goes");
  return {
    template: String(template), type: type.trim(), ...(Array.isArray(pages) && { pages: pages.map(String) }),
    fields: Object.fromEntries(Object.entries(fields).map(([parameter, rule]) => {
      try {
        if (Array.isArray(rule) && rule.length === 0) throw new Error("needs a field, such as { field: founded, kind: date }");
        return [parameter, [rule].flat().map(readFieldRule)];
      } catch (problem) {
        throw fail(`has the parameter "${parameter}", which ${(problem as Error).message}`);
      }
    })),
  };
}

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

    const titles = (key: "skip" | "hold" | "blank") =>
      Effect.gen(function* () {
        const list: unknown = lists.get(key) ?? [];
        // A title that reads as a number or date in YAML, such as 2048, is still a title.
        if (!Array.isArray(list) || list.some((title) => typeof title !== "string" && typeof title !== "number")) {
          return yield* fail(`"${key}" must be a list of ${key === "blank" ? "words" : "article titles"}.`);
        }
        return list.map(String);
      });
    const infoboxes: unknown = lists.get("infoboxes") ?? [];
    if (!Array.isArray(infoboxes)) return yield* fail('"infoboxes" must be a list, each with a template, a type and fields.');
    return {
      skip: yield* titles("skip"), hold: yield* titles("hold"), blank: yield* titles("blank"),
      infoboxes: yield* Effect.try({ try: () => infoboxes.map(readInfoboxRule), catch: (problem) => fail(`${(problem as Error).message}.`) }),
    };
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
    const pages = mapping.infoboxes.flatMap((infobox) => infobox.pages ?? []);
    const resolved = yield* resolveTitles(wiki, [...mapping.skip, ...mapping.hold, ...pages]);
    const unknown = [...[...mapping.skip, ...pages].filter((title) => !resolved.get(title) || resolved.get(title)!.isFile),
      ...mapping.hold.filter((title) => !resolved.get(title))];
    if (unknown.length > 0) {
      return yield* new MappingInvalid({
        message: `The mapping file names articles that ${wiki.name} doesn't have: ${[...new Set(unknown)].join(", ")}.`,
      });
    }
    const infoboxes: InfoboxRule[] = [];
    for (const { template, ...rule } of mapping.infoboxes) {
      const templates = yield* readTemplateTitles(wiki, template);
      if (!templates) return yield* new MappingInvalid({ message: `The mapping file names the template ${template}, which ${wiki.name} doesn't have.` });
      infoboxes.push({ ...rule, templates, ...(rule.pages && { pages: rule.pages.map((title) => resolved.get(title)!.title) }) });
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
      skip: named(mapping.skip, false), hold: named(mapping.hold, false), heldFiles: named(mapping.hold, true), heldNames, infoboxes, blank: mapping.blank,
    } satisfies ResolvedMapping;
  });
