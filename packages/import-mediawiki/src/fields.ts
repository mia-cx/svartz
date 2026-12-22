/**
 * Page type fields from infoboxes, as the mapping file ties them together. The mapping says how each field is read, so
 * nothing here knows a site's page types: it writes the plain values that Svartz's field kinds of the same name read.
 */
import type { Element } from "hast";
import { attribute, element, findElement, findElements, hasClass, isElement, text } from "./html";
import type { Note } from "./plan";

/** The kinds a value can be read as. Text also suits a kind that isn't here, such as a colour or one of a plugin's. */
export const KINDS = ["text", "number", "date", "choice", "link", "links", "media", "url"] as const;
export type Kind = (typeof KINDS)[number];
export const DATE_ORDERS = ["day/month/year", "month/day/year"] as const;

/** The field a parameter's value goes to. */
export interface FieldRule {
  readonly field: string;
  readonly kind: Kind;
  /** A choice's options, as the page type spells them. */
  readonly options?: readonly string[];
  /** How the wiki writes a date in numbers, where `12/08/2025` could be either. */
  readonly written?: (typeof DATE_ORDERS)[number];
}

/** What the infoboxes of a template become. */
export interface InfoboxRule {
  /** The template's title and those of the redirects to it, which older edits may use. */
  readonly templates: readonly string[];
  /** The only articles it counts for, by title. */
  readonly pages?: readonly string[];
  readonly type: string;
  /** Each parameter's field. With more than one, the first gets what stands before a value's brackets and the next what's in them. */
  readonly fields: Readonly<Record<string, readonly FieldRule[]>>;
}

/** The rule for a template on a page. One that names the page comes before one for every page. */
export const ruleFor = (rules: readonly InfoboxRule[], page: string) => (template: string): InfoboxRule | undefined => {
  const own = rules.filter(({ templates }) => templates.includes(template));
  return own.find(({ pages }) => pages?.includes(page)) ?? own.find(({ pages }) => pages === undefined);
};

/** A piece of a value, as the wiki shows it. */
export type Piece =
  /** `isLink` says the wiki had a link here that leads to no article in the vault. */
  | { readonly kind: "text"; readonly text: string; readonly isLink?: boolean }
  | { readonly kind: "note"; readonly text: string; readonly note: Note }
  | { readonly kind: "address"; readonly text: string; readonly url: string }
  | { readonly kind: "image"; readonly text: string; readonly url: string }
  | { readonly kind: "break"; readonly text: string }
  /** Something no field can hold, such as a footnote or a table. */
  | { readonly kind: "other"; readonly text: string };

/** What a field got, and whether that's all the value says. */
interface Reading {
  readonly value?: string | number | readonly string[];
  /** What the field couldn't hold. */
  readonly left?: string;
}

// ---- Values

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const DAY_FIRST = new RegExp(`^${DAY}\\s+(?:of\\s+)?${MONTH},?\\s+(\\d{4})$`, "i");
const MONTH_FIRST = new RegExp(`^${MONTH}\\s+${DAY},?\\s+(\\d{4})$`, "i");

/** A day the calendar has, as `2026-08-01`. */
function isoDate(year: string, month: number, day: number): string | undefined {
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const time = new Date(iso);
  return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(iso) ? iso : undefined;
}
const monthNumber = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

/** A date in any form that can only be one day. */
function readDate(written: string, order: FieldRule["written"]): string | undefined {
  const date = written.replace(/^(?:as of|on|since)\s+/i, "").replace(/^the\s+/i, "");
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (iso) return isoDate(iso[1]!, Number(iso[2]), Number(iso[3]));
  const dayFirst = DAY_FIRST.exec(date), monthFirst = MONTH_FIRST.exec(date);
  if (dayFirst) return isoDate(dayFirst[3]!, monthNumber(dayFirst[2]!), Number(dayFirst[1]));
  if (monthFirst) return isoDate(monthFirst[3]!, monthNumber(monthFirst[1]!), Number(monthFirst[2]));
  const [, first, , second, year] = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(date) ?? [];
  if (year === undefined) return undefined;
  const byDay = isoDate(year, Number(second), Number(first)), byMonth = isoDate(year, Number(first), Number(second));
  if (order) return order === "day/month/year" ? byDay : byMonth;
  return byDay && byMonth && byDay !== byMonth ? undefined : byDay ?? byMonth;
}

/** A number without what sets its thousands apart. `1.093` could be either one or a thousand, so it's neither. */
function readNumber(written: string): number | undefined {
  const [, separator, more] = /^[+-]?\d{1,3}([ .,'’\u00a0\u202f])\d{3}((?:\1\d{3})*)$/.exec(written) ?? [];
  if (separator === "." && !more) return undefined;
  if (separator) return Number(written.replace(/[^\d-]/g, ""));
  return /^[+-]?\d+(?:\.\d+)?$/.test(written) ? Number(written) : undefined;
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const textOf = (pieces: readonly Piece[]) => oneLine(pieces.map((piece) => (piece.kind === "break" ? "\n" : piece.text)).join("")
  .split("\n").map(oneLine).filter(Boolean).join(", "));
const wikilink = ({ path }: Note) => `[[${path}]]`;

type FindNote = (name: string) => Note | undefined;

/** Reads a value, or the part of one that a field gets, from its text alone. */
function readText(rule: FieldRule, written: string, findNote: FindNote): Reading["value"] {
  switch (rule.kind) {
    case "number": return readNumber(written);
    case "date": return readDate(written, rule.written);
    case "choice": return rule.options?.find((option) => option.toLowerCase() === written.toLowerCase());
    case "text": return written || undefined;
    case "link": case "links": {
      const note = findNote(written);
      return note && (rule.kind === "links" ? [wikilink(note)] : wikilink(note));
    }
    default: return undefined;
  }
}

/** The articles a value names, in its links or in a list of names, and the names that are nobody's. */
function readLinks(pieces: readonly Piece[], findNote: FindNote): { links: string[]; left: string[] } {
  const links = new Set<string>();
  const left: string[] = [];
  const whole = pieces.every(({ kind }) => kind === "text") ? findNote(textOf(pieces)) : undefined;
  if (whole) return { links: [wikilink(whole)], left };
  for (const piece of pieces) {
    if (piece.kind === "note") {
      // An article among its own friends says nothing.
      if (findNote(piece.note.wikiTitle)) links.add(wikilink(piece.note));
      else left.push(piece.text);
    } else if (piece.kind !== "break") {
      const names = piece.kind === "text" && !piece.isLink ? piece.text.split(/[,;\n•·]/) : [piece.text];
      for (const name of names.map(oneLine).filter((name) => /[\p{L}\p{N}]/u.test(name))) {
        const note = piece.kind === "text" ? findNote(name) : undefined;
        if (note) links.add(wikilink(note));
        else left.push(name);
      }
      if (piece.kind === "other" && !/[\p{L}\p{N}]/u.test(piece.text)) left.push("a footnote");
    }
  }
  return { links: [...links], left };
}

const sameAddress = (label: string, url: string) => label.replace(/^https?:\/\/|\/$/g, "") === url.replace(/^https?:\/\/|\/$/g, "");

/** Text with its links to articles, which is all a text field can link to. */
const linkedText = (pieces: readonly Piece[]) => textOf(pieces.map((piece): Piece => {
  if (piece.kind !== "note") return { ...piece, text: piece.text.replaceAll("[[", "[ [") };
  const label = oneLine(piece.text).replace(/[[\]|]/g, " ");
  return { ...piece, text: label && label !== piece.note.path ? `[[${piece.note.path}|${label}]]` : wikilink(piece.note) };
}));

/** What a field gets that takes the whole value, with its links and images. */
function readWhole(kind: Kind, pieces: readonly Piece[], findNote: FindNote): Reading {
  const written = textOf(pieces);
  const onlyOne = (wanted: "image" | "address") => {
    const all = pieces.flatMap((piece) => (piece.kind === wanted ? [piece.url] : []));
    return all.length === 1 ? all[0] : undefined;
  };
  switch (kind) {
    case "media": {
      const value = onlyOne("image");
      return { value, left: value && !written ? undefined : written };
    }
    case "url": {
      const value = onlyOne("address");
      return { value, left: value && sameAddress(written, value) ? undefined : written };
    }
    case "link": case "links": {
      const { links, left } = readLinks(pieces, findNote);
      const value = kind === "links" ? (links.length > 0 ? links : undefined) : links.length === 1 ? links[0] : undefined;
      return { value, left: left.join(", ") || (value ? undefined : written) };
    }
    default: {
      const isAll = pieces.every(({ kind }) => kind === "text" || kind === "note" || kind === "break");
      return { value: linkedText(pieces) || undefined, left: isAll ? undefined : written };
    }
  }
}

/** What each field gets of a value: the first what stands before its brackets, and the next what's in them. */
function readParts(rules: readonly FieldRule[], pieces: readonly Piece[], findNote: FindNote): (readonly [FieldRule, Reading])[] {
  const written = textOf(pieces);
  const isList = pieces.some((piece, index) => piece.kind === "break" && textOf(pieces.slice(0, index)) && textOf(pieces.slice(index)));
  if (isList || pieces.some(({ kind }) => kind === "other" || kind === "image")) return [[rules[0]!, { left: written }]];
  const parts = /^([^()]*?)\s*\(([^()]*)\)$/.exec(written)?.slice(1).map(oneLine) ?? [written];
  const readings: (readonly [FieldRule, Reading])[] = [];
  for (const [index, rule] of rules.slice(0, parts.length).entries()) {
    const value = readText(rule, parts[index]!, findNote);
    if (value === undefined) return [...readings, [rule, { left: written }]];
    readings.push([rule, { value }]);
  }
  // What stands beside the values that were read, or is behind a link, keeps the whole of it in the article.
  if (parts.length <= rules.length && !pieces.some(({ kind }) => kind === "address")) return readings;
  const [rule, reading] = readings.at(-1)!;
  return [...readings.slice(0, -1), [rule, { ...reading, left: written }]];
}

const TAKES_WHOLE = new Set<Kind>(["text", "link", "links", "media", "url"]);

const readValue = (rules: readonly FieldRule[], pieces: readonly Piece[], findNote: FindNote): readonly (readonly [FieldRule, Reading])[] =>
  (rules.length === 1 && TAKES_WHOLE.has(rules[0]!.kind) ? [[rules[0]!, readWhole(rules[0]!.kind, pieces, findNote)]] : readParts(rules, pieces, findNote));

// ---- Infoboxes

export type Fields = Readonly<Record<string, string | number | readonly string[]>>;

/** Names the parameter an element of an infobox shows. Portable infoboxes have it, and so do those the importer fills in. */
export const SOURCE = "dataSource";
/** Marks a parameter that the wiki doesn't show, filled in only for its field. */
export const UNSHOWN = "dataUnshown";

export interface BoxReader {
  readonly rule: InfoboxRule;
  readonly template: string;
  /** The template's parameters as the article writes them. */
  readonly parameters: Readonly<Record<string, string>>;
  /** The article's own names, which an infobox may have as its title. */
  readonly titles: readonly string[];
  readonly pieces: (node: Element) => Piece[];
  /** The article a name leads to, other than the one the infobox is in. */
  readonly findNote: FindNote;
  readonly found: (kind: "unread-value" | "unmapped-parameter", name: string) => void;
}

const ITEMS = ["pi-data", "pi-image", "pi-image-collection", "pi-horizontal-group", "pi-navigation"];
const isItem = (node: Element) => ITEMS.some((name) => hasClass(node, name));

function removeWhere(node: Element, matches: (child: Element) => boolean): void {
  node.children = node.children.filter((child) => !isElement(child) || !matches(child));
  node.children.filter(isElement).forEach((child) => removeWhere(child, matches));
}

/**
 * Reads an infobox's fields and takes what they hold out of `box`. What no field could hold stays in it. Answers with
 * the fields and whether anything is left to show.
 */
export function readInfobox(box: Element, { rule, template, parameters, titles, pieces, findNote, found }: BoxReader): { fields: Fields; isEmpty: boolean } {
  const fields: Record<string, Fields[string]> = {};
  const done = new Set<string>();
  const shown = findElements(box, (node) => attribute(node, SOURCE) !== undefined);
  const bySource = new Map(shown.filter((node) => !hasClass(node, "pi-data-label")).map((node) => [attribute(node, SOURCE)!, node]));

  for (const [name, node] of bySource) {
    const rules = Object.hasOwn(rule.fields, name) ? rule.fields[name]! : undefined;
    if (!rules) continue;
    const value = pieces(findElement(node, (child) => hasClass(child, "pi-data-value")) ?? node);
    const isBlank = !value.some((piece) => piece.kind === "image" || piece.kind === "other" || piece.text.trim());
    const readings = isBlank ? [] : readValue(rules, value, findNote);
    let isRead = true;
    for (const [{ field }, reading] of readings) {
      const isTaken = reading.value !== undefined && Object.hasOwn(fields, field);
      if (reading.value !== undefined && !isTaken) fields[field] = reading.value;
      const left = reading.left ?? (isTaken ? textOf(value) : undefined);
      if (left === undefined) continue;
      isRead = false;
      found("unread-value", `${field}: ${left}`);
    }
    if (isRead || attribute(node, UNSHOWN) !== undefined) done.add(name);
    else if (hasClass(node, "pi-image") && !value.some(({ kind }) => kind === "image")) {
      // An image parameter with words in it shows a broken image, and the words would go with it.
      node.properties = { className: ["pi-data"] };
      node.children = [
        element("div", { className: ["pi-data-label"] }, [text(name.charAt(0).toUpperCase() + name.slice(1))]),
        element("div", { className: ["pi-data-value"] }, [text(textOf(value))]),
      ];
    }
  }

  const isOwnTitle = (value: string) => titles.some((title) => title.toLowerCase() === oneLine(value).toLowerCase());
  for (const [name, written] of Object.entries(parameters)) {
    if (Object.hasOwn(rule.fields, name) || !written.replace(/<!--[\s\S]*?-->/g, "").trim()) continue;
    const node = bySource.get(name);
    if (node && hasClass(node, "pi-title") && isOwnTitle(textOf(pieces(node)))) continue;
    found("unmapped-parameter", `${template}: ${name}${node ? "" : ", which the wiki didn't show"}`);
  }

  removeWhere(box, (node) => done.has(attribute(node, SOURCE) ?? ""));
  const title = findElement(box, (node) => hasClass(node, "pi-title"));
  const isEmpty = !findElement(box, isItem) && (!title || isOwnTitle(textOf(pieces(title))));
  // A heading over nothing goes too.
  const dropHeadings = (parent: Element) => {
    const children = parent.children.filter(isElement);
    parent.children = parent.children.filter((child) => {
      if (!isElement(child) || !hasClass(child, "pi-header")) return true;
      const after = children.slice(children.indexOf(child) + 1);
      const next = after.findIndex((other) => hasClass(other, "pi-header"));
      return after.slice(0, next < 0 ? undefined : next).some((other) => isItem(other) || findElement(other, isItem));
    });
    parent.children.filter(isElement).forEach(dropHeadings);
  };
  dropHeadings(box);
  return { fields: { type: rule.type, ...fields }, isEmpty };
}
