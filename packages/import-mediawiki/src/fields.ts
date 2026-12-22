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

/** Where a link leads. What it's called says nothing about that. */
export type Target =
  | { readonly kind: "note"; readonly note: Note }
  /** A page that isn't in the vault, by its title. */
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "url"; readonly url: string }
  /** To no page a field may name: a section of the article itself, something held, or a mail address. */
  | { readonly kind: "nowhere" };

/** A piece of a value, as the wiki shows it. */
export type Piece =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly to: Target }
  | { readonly kind: "image"; readonly text: ""; readonly url: string }
  | { readonly kind: "break"; readonly text: "" }
  /** Something no field can hold, such as a footnote or a table. `file` is a document's or player's name, which readers don't see. */
  | { readonly kind: "other"; readonly text: string; readonly file?: string };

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
  if (written.replace(/\D/g, "").length > EXACT_DIGITS) return undefined;
  const [, separator, more] = /^[+-]?\d{1,3}([ .,'’\u00a0\u202f])\d{3}((?:\1\d{3})*)$/.exec(written) ?? [];
  if (separator === "." && !more) return undefined;
  if (separator) return Number(written.replace(/[^\d-]/g, ""));
  return /^[+-]?\d+(?:\.\d+)?$/.test(written) ? Number(written) : undefined;
}
/** The most digits a number keeps exactly. */
const EXACT_DIGITS = 15;

/** A mail address, which is somebody's, and no field's to hold. */
export const MAIL = /[^\s@]+@[^\s@]+\.[^\s@]/;
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const textOf = (pieces: readonly Piece[]) => oneLine(pieces.map((piece) => (piece.kind === "break" ? "\n" : piece.text)).join("")
  .split("\n").map(oneLine).filter(Boolean).join(", "));
/** A link to an article, with what the wiki calls it there when that's another name. */
function wikilink(target: string, label = ""): string {
  const shown = oneLine(label.replace(/[[\]|]/g, " "));
  return shown && shown.toLowerCase() !== target.toLowerCase() ? `[[${target}|${shown}]]` : `[[${target}]]`;
}

/** How a value's names become links. */
interface Names {
  /** The article a name leads to, other than the one the infobox is in. */
  readonly findNote: (name: string) => Note | undefined;
  /** Whether a name may be a link to an article nobody wrote yet. */
  readonly mayLink: (name: string) => boolean;
  /** Whether a name may be written in a link at all, as its target or its label: it's nothing held, and nobody's address. */
  readonly mayName: (name: string) => boolean;
  /** Whether a word says there's nothing to say. */
  readonly isBlank: (word: string) => boolean;
}

/** A name without the quotes around it, the "etc." after it, or the end of the sentence. */
const tidy = (written: string) => oneLine(written.replace(/(?:^|\s)(?:etc\.?|…|\.{3})\s*$/i, "").replace(/^[\s"“”«»]+|[\s"“”«»]+$/g, "").replace(/(\p{Ll}{3})\.$/u, "$1"));

const LONGEST_NAME = 40, MOST_WORDS = 5;

/**
 * Whether plain text can be the name of something: a few words without brackets or other marks a name lacks, where each
 * of more than one is capitalised or as short as `of`. "USA and Australia" could be one name or two, so it's neither.
 */
function isName(text: string): boolean {
  const words = text.split(" ");
  return /\p{L}/u.test(text) && text.length <= LONGEST_NAME && words.length <= MOST_WORDS && !/[()[\]{}<>|#"“”:;?\\/=]|\s(?:and|or|&)\s/i.test(text) &&
    (words.length === 1 ? !/^\p{Ll}{1,3}$/u.test(text) : words.every((word) => !/^\p{Ll}{4}/u.test(word)) && !/^(?:the|a)\s/.test(text));
}

/** One item of a value: a link, an image, or what stands between commas and line breaks. */
interface Item {
  readonly piece: Piece;
  readonly text: string;
  /** Whether commas or line breaks set it apart. Words beside a link belong to the link, and are no name. */
  readonly isApart: boolean;
}

/** Text that only its formatting takes apart is one piece. */
const joined = (pieces: readonly Piece[]): Piece[] => pieces.reduce<Piece[]>((all, piece) => {
  const last = all.at(-1);
  return last?.kind === "text" && piece.kind === "text" ? [...all.slice(0, -1), { kind: "text", text: last.text + piece.text }] : [...all, piece];
}, []);

/** Everything visible in a text but the quotes and commas around its words: each word, flag, symbol and mark. */
const wordsOf = (text: string): string[] => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}\p{M}]+|\p{RI}{2}|[^\s\p{L}\p{N}\p{M}"“”«»,;•·]/gu) ?? [];
const SEPARATORS = /[,;\n•·]/;
/** What only stands between two links. */
const CONNECTIVE = /^(?:and|et|und|y|e|en|og|och|i|&|\+)$/i;

/** A value's items, without those that say nothing: what the mapping calls blank, and an "and" between two links. */
function itemsOf(pieces: readonly Piece[], { isBlank }: Names): Item[] {
  const all = joined(pieces);
  const isBeside = (piece: Piece | undefined) => piece !== undefined && piece.kind !== "break";
  return all.flatMap((piece, index): Item[] => {
    if (piece.kind === "break") return [];
    if (piece.kind !== "text") {
      const item = { piece, text: tidy(piece.text), isApart: true };
      return piece.kind === "link" && piece.to.kind === "title" && isBlank(piece.to.title) && isBlank(item.text) ? [] : [item];
    }
    const [before, after] = [all[index - 1], all[index + 1]];
    // One between two commas is a name.
    if (before?.kind === "link" && after?.kind === "link" && CONNECTIVE.test(oneLine(piece.text.replace(/^\s*,/, "")))) return [];
    const parts = piece.text.split(SEPARATORS);
    return parts.map((part, place): Item => ({
      piece: { kind: "text", text: part }, text: tidy(part),
      isApart: !(place === 0 && isBeside(before)) && !(place === parts.length - 1 && isBeside(after)),
    })).filter(({ text }) => wordsOf(text).length > 0 && !isBlank(text));
  });
}

// What a row says and what a field holds are both lists of these, so the one can be compared with the other.
const leadsTo = (title: string) => `→ ${title.toLowerCase()}`;
const leadsOut = (url: string) => `→ ${url}`;
const shows = (image: string) => `an image at ${image}`;
const NOBODY_HOLDS = "something no field can hold";

/** Everything an item says: its words, where it leads, what it shows. */
function saidBy({ piece, text }: Item): string[] {
  if (piece.kind === "image") return [shows(piece.url)];
  if (piece.kind === "other") return [NOBODY_HOLDS];
  if (piece.kind !== "link") return wordsOf(text);
  const { to } = piece;
  if (to.kind === "nowhere") return [...wordsOf(text), NOBODY_HOLDS];
  if (to.kind === "url") return [...wordsOf(text), leadsOut(to.url)];
  return [...wordsOf(text), leadsTo(to.kind === "note" ? to.note.path : to.title)];
}

/** A field with what it got, and everything that says. */
interface Reading {
  readonly rule: FieldRule;
  readonly value: Fields[string];
  readonly says: readonly string[];
}

const withoutSlash = (address: string) => address.replace(/\/$/, "");
/** Whether a link's label is the address it leads to, which it may give without the scheme. */
const isAddressOf = (label: string, address: string) => [address, address.replace(/^https?:\/\//, "")].map(withoutSlash).includes(withoutSlash(label));
const WIKILINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
function reading(rule: FieldRule, value: Fields[string], from: readonly Piece[]): Reading {
  const written = [value].flat().join(" ");
  // A date or number says what the words it was read from say.
  if (rule.kind === "date" || rule.kind === "number" || rule.kind === "choice") return { rule, value, says: wordsOf(textOf(from)) };
  if (rule.kind === "media") return { rule, value, says: [shows(written)] };
  if (rule.kind === "url") {
    // Readers see the address, so what the wiki called it is held only when that's the address too.
    return { rule, value, says: [leadsOut(written), ...from.flatMap(({ kind, text }) => (kind === "link" && isAddressOf(tidy(text), written) ? wordsOf(tidy(text)) : []))] };
  }
  // Readers see a link's label, and its target only when it has none.
  // The words of two links side by side are two words.
  const seen = written.replace(WIKILINK, (_link, target: string, label?: string) => ` ${label ?? target} `);
  return { rule, value, says: [...wordsOf(seen), ...[...written.matchAll(WIKILINK)].map(([, target]) => leadsTo(target!))] };
}

/** The link for an item: to where the wiki's own link leads, or to what plain text names. */
function linkFor({ piece, text, isApart }: Item, { findNote, mayLink, mayName, isBlank }: Names): string | undefined {
  if (!mayName(text)) return undefined;
  if (piece.kind === "link" && piece.to.kind === "note") {
    // An article among its own friends says nothing.
    return findNote(piece.to.note.wikiTitle) && wikilink(piece.to.note.path, text);
  }
  if (piece.kind === "link" && piece.to.kind === "title") return !isBlank(piece.to.title) && mayLink(piece.to.title) ? wikilink(piece.to.title, text) : undefined;
  const note = findNote(text);
  // Beside an address, the label is all there is to name somebody by. It still isn't an article the link doesn't lead to.
  if (piece.kind === "link") return piece.to.kind === "url" && !note && isName(text) && mayLink(text) ? wikilink(text) : undefined;
  if (piece.kind !== "text" || !isApart) return undefined;
  return note ? wikilink(note.path) : isName(text) && mayLink(text) ? wikilink(text) : undefined;
}

function readLinks(pieces: readonly Piece[], names: Names): string[] {
  // A title can have a comma in it.
  const whole = pieces.every(({ kind }) => kind === "text" || kind === "break") ? names.findNote(textOf(pieces)) : undefined;
  if (whole) return [wikilink(whole.path)];
  const links = new Map<string, string>();
  for (const link of itemsOf(pieces, names).flatMap((item) => linkFor(item, names) ?? [])) {
    const target = link.replace(/\|.*/, "]]").toLowerCase();
    if (!links.has(target)) links.set(target, link);
  }
  return [...links.values()];
}

/** Text with its links to articles, which is all a text field can link to. */
function readText(pieces: readonly Piece[], { mayLink, mayName }: Names): string | undefined {
  const written = textOf(pieces);
  if (MAIL.test(written)) return undefined;
  return textOf(pieces.map((piece): Piece => {
    if (piece.kind === "break") return piece;
    const plain = { kind: "text", text: piece.text.replaceAll("[[", "[ [") } as const;
    if (piece.kind !== "link" || !mayName(piece.text)) return plain;
    if (piece.to.kind === "note") return { kind: "text", text: wikilink(piece.to.note.path, piece.text) };
    return piece.to.kind === "title" && mayLink(piece.to.title) ? { kind: "text", text: wikilink(piece.to.title, piece.text) } : plain;
  })) || undefined;
}

/** What a field gets of a value or a part of one. */
function readValue(rule: FieldRule, pieces: readonly Piece[], names: Names): Fields[string] | undefined {
  const written = textOf(pieces);
  const onlyOne = <T>(all: readonly T[]) => (all.length === 1 ? all[0] : undefined);
  switch (rule.kind) {
    case "text": return readText(pieces, names);
    case "media": return onlyOne(pieces.flatMap((piece) => (piece.kind === "image" ? [piece.url] : [])));
    case "url": return onlyOne(pieces.flatMap((piece) => (piece.kind === "link" && piece.to.kind === "url" ? [piece.to.url] : [])));
    case "link": return onlyOne(readLinks(pieces, names));
    case "links": {
      const links = readLinks(pieces, names);
      return links.length > 0 ? links : undefined;
    }
  }
  if (pieces.some(({ kind }) => kind === "other" || kind === "image")) return undefined;
  if (rule.kind === "number") return readNumber(written);
  if (rule.kind === "date") return readDate(written, rule.written);
  return rule.options?.find((option) => option.toLowerCase() === written.toLowerCase());
}

/** A value's pieces before the brackets it ends on, and those in them; all of them when it doesn't end on any. */
function splitAtBrackets(pieces: readonly Piece[]): Piece[][] {
  const all = joined(pieces);
  // Brackets in a link are part of its label.
  if (!/^[^()]*\([^()]*\)\s*$/.test(all.map((piece) => (piece.kind === "text" ? piece.text : "")).join("")) || all.at(-1)?.kind !== "text") return [all];
  const open = all.findIndex((piece) => piece.kind === "text" && piece.text.includes("("));
  const [before = "", after = ""] = all[open]!.text.split("(");
  const inside: Piece[] = [{ kind: "text", text: after }, ...all.slice(open + 1)];
  return [
    [...all.slice(0, open), { kind: "text", text: before }],
    inside.map((piece) => (piece.kind === "text" ? { ...piece, text: piece.text.replace(")", "") } : piece)),
  ];
}

/** What each of a parameter's fields gets of its value: the first what stands before its brackets, and the next what's in them. */
function readFields(rules: readonly FieldRule[], pieces: readonly Piece[], names: Names): Reading[] {
  if (itemsOf(pieces, names).length === 0) return [];
  // One field gets all of the value if it can, and only what stands before the brackets if it can't.
  const [only] = rules;
  const whole = rules.length === 1 ? readValue(only!, pieces, names) : undefined;
  if (whole !== undefined) return [reading(only!, whole, pieces)];
  const readings: Reading[] = [];
  for (const [index, part] of splitAtBrackets(pieces).slice(0, rules.length).entries()) {
    const value = readValue(rules[index]!, part, names);
    if (value === undefined) break;
    const own = reading(rules[index]!, value, part);
    // Two fields say by themselves what the brackets between them do.
    readings.push(index === 0 ? own : { ...own, says: [...own.says, "(", ")"] });
  }
  return readings;
}

/**
 * What `items` say that `held` doesn't, in the wiki's words; undefined when nothing's missing. Everything held stands for
 * one thing said, so a number that's there twice has to be held twice.
 */
function missingFrom(items: readonly Item[], held: readonly string[]): string | undefined {
  const left = new Map<string, number>();
  for (const one of held) left.set(one, (left.get(one) ?? 0) + 1);
  const isHeld = (one: string) => {
    const count = left.get(one) ?? 0;
    left.set(one, count - 1);
    return count > 0;
  };
  const missing = items.filter((item) => saidBy(item).map(isHeld).includes(false));
  const names = missing.map(({ piece, text }) => text || (piece.kind === "image" ? "an image" : piece.kind === "link" ? "a link" : (piece.kind === "other" && piece.file) || "a footnote"));
  return names.length > 0 ? names.join(", ") : undefined;
}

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
  readonly parameters: ReadonlyMap<string, string>;
  /** The article's own names, which an infobox may have as its title. */
  readonly titles: readonly string[];
  readonly pieces: (node: Element) => Piece[];
  readonly names: Names;
  readonly found: (kind: "unread-value" | "unmapped-parameter", name: string) => void;
}

const LONGEST_IN_REPORT = 200;
const ITEMS = ["pi-data", "pi-image", "pi-image-collection", "pi-horizontal-group", "pi-navigation"];
const isItem = (node: Element) => ITEMS.some((name) => hasClass(node, name));

function removeWhere(node: Element, matches: (child: Element) => boolean): void {
  node.children = node.children.filter((child) => !isElement(child) || !matches(child));
  node.children.filter(isElement).forEach((child) => removeWhere(child, matches));
}

/**
 * Reads an infobox's fields and takes out of `box` what they hold. A row goes only when everything it says is in the
 * fields it filled: its words, where its links lead, its images and footnotes. Otherwise all of it stays, and the report
 * says what was missing. Answers with the fields and whether anything is left to show.
 */
export function readInfobox(box: Element, { rule, template, parameters, titles, pieces, names, found }: BoxReader): { fields: Fields; isEmpty: boolean } {
  const fields = new Map<string, Fields[string]>();
  const sourceOf = (node: Element) => attribute(node, SOURCE);
  // A parameter can be shown more than once, in other words each time.
  const shown = findElements(box, (node) => sourceOf(node) !== undefined && !hasClass(node, "pi-data-label"));
  // What the edit says comes before what the template says when the edit says nothing.
  const isDefault = (node: Element) => !parameters.get(sourceOf(node)!)?.trim();
  const done = new Set<Element>();

  for (const node of [...shown].sort((a, b) => Number(isDefault(a)) - Number(isDefault(b)))) {
    const name = sourceOf(node)!;
    const isUnshown = attribute(node, UNSHOWN) !== undefined;
    const rules = Object.hasOwn(rule.fields, name) ? rule.fields[name]! : undefined;
    if (!rules) continue;
    const value = pieces(findElement(node, (child) => hasClass(child, "pi-data-value")) ?? node);
    const held: string[] = [];
    const readings = readFields(rules, value, names);
    /** The field to blame for what's missing: the first that got nothing, or else the last. */
    let lacking = rules[Math.min(readings.length, rules.length - 1)]!.field;
    for (const { rule: { field }, value: got, says } of readings) {
      const before = fields.get(field);
      if (before === undefined) fields.set(field, got);
      // Another parameter may have filled the field. What only the template says counts for nothing beside it.
      if (before === undefined || String(before) === String(got) || isDefault(node)) held.push(...says);
      else lacking = field;
    }
    const missing = missingFrom(itemsOf(value, names), held);
    if (missing !== undefined) {
      // The article never had what the wiki doesn't show, so only the report can say it.
      if (isUnshown) found("unmapped-parameter", `${template}: ${name}, which the wiki didn't show: ${missing}`);
      else found("unread-value", `${lacking}: ${missing}`);
    }
    if (missing === undefined || isUnshown) done.add(node);
    else if (hasClass(node, "pi-image") && !value.some(({ kind }) => kind === "image" || kind === "other")) {
      // An image parameter with words in it shows a broken image, and the words would go with it.
      node.properties = { className: ["pi-data"] };
      node.children = [
        element("div", { className: ["pi-data-label"] }, [text(name.charAt(0).toUpperCase() + name.slice(1))]),
        element("div", { className: ["pi-data-value"] }, [text(textOf(value))]),
      ];
    }
  }

  const isOwnTitle = (value: string) => titles.some((title) => title.toLowerCase() === oneLine(value).toLowerCase());
  for (const [name, written] of parameters) {
    const value = oneLine(written.replace(/<!--[\s\S]*?-->/g, ""));
    if (Object.hasOwn(rule.fields, name) || !value) continue;
    const node = shown.find((other) => sourceOf(other) === name);
    if (node && hasClass(node, "pi-title") && isOwnTitle(textOf(pieces(node)))) continue;
    found("unmapped-parameter", `${template}: ${name}${node ? "" : `, which the wiki didn't show: ${value.slice(0, LONGEST_IN_REPORT)}`}`);
  }

  const isLeft = new Set(shown.filter((node) => !done.has(node)).map(sourceOf));
  removeWhere(box, (node) => done.has(node) || (hasClass(node, "pi-data-label") && sourceOf(node) !== undefined && !isLeft.has(sourceOf(node))));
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
  return { fields: Object.fromEntries([["type", rule.type], ...fields]), isEmpty };
}
