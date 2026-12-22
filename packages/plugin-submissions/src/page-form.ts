/**
 * What the editor asks of a note's page type outside the form itself: which mistakes its fields hold, whichever mode
 * they were written in, and a picker for the type. Loaded with the editor on a site whose theme has page types.
 */
import type { FormField, FormInput, PageForms } from "@svartz/core";
import type { EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { addRecord, encode, Frontmatter, isBlank, readValues, valueAt, type Path } from "./frontmatter";
import type { FieldPlace } from "./uploads";

/** What a field holds that it can't read, or lacks. */
export interface Mistake {
  readonly path: Path;
  /** The field, and the entry it is in: `Sides, Red: Joined`. */
  readonly label: string;
  /** What to enter instead. */
  readonly message: string;
  /** Set when the field needs a value and has none. */
  readonly missing?: true;
}

/** What to enter, for inputs whose values the editor writes. Any other field's kind says it. */
const MESSAGES: { readonly [Type in FormInput["type"]]?: string } = {
  number: "Enter a number, such as 40000.",
  date: "Enter a date, such as 2026-08-01.",
  colour: "Enter a hex colour, such as #ed1c24.",
  url: "Enter a web address, such as https://example.com.",
  choice: "Choose one of the options.",
  page: "Choose a page, or type its name.",
};
/** What to enter in a required field that is blank, where that differs. */
const MISSING: { readonly [Type in FormInput["type"]]?: string } = { image: "Add an image.", records: "Add an entry." };

/** A `[[Page]]` as a field holds it. */
export const PAGE_LINK = /^\[\[([^\][|#]+)(?:\|[^\][]+)?\]\]$/;

const plain = (raw: unknown): string => (Array.isArray(raw) ? `[${raw.map(plain).join(", ")}]` : typeof raw === "object" ? JSON.stringify(raw) : String(raw));

/**
 * What people call an entry: the value of its first text or page field, or nothing while that is blank. `pageName` gives
 * the name to show for a link.
 */
export function entryName(fields: readonly FormField[], entry: unknown, pageName: (target: string) => string = (target) => target): string | undefined {
  const field = fields.find(({ input }) => input.type === "text" || input.type === "page");
  if (!field || typeof entry !== "object" || entry === null) return undefined;
  const value = [(entry as Record<string, unknown>)[field.name]].flat()[0];
  if (isBlank(value)) return undefined;
  const target = field.input.type === "page" ? PAGE_LINK.exec(String(value).trim())?.[1]?.trim() : undefined;
  return target === undefined ? plain(value) : pageName(target);
}

/** What a field held when the page opened. A field of a new page, or of a new entry, has none. */
interface Before {
  readonly raw: unknown;
}

const listOf = (raw: unknown): unknown[] => (isBlank(raw) ? [] : [raw].flat());
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Finds, for each of the entries of the field at `path`, the one it was among those `before`. One without is new. */
type Pairing = (path: Path, entries: readonly unknown[], before: readonly unknown[]) => (Before | undefined)[];

/** Pairs what is the same on both sides, whatever its place, then the rest as `find` says: its place in `before`. */
function paired(entries: readonly unknown[], before: readonly unknown[], find: (index: number, free: ReadonlySet<number>) => number | undefined): (Before | undefined)[] {
  const free = new Set(before.keys());
  const take = (at: number | undefined): Before | undefined => (at !== undefined && free.delete(at) ? { raw: before[at] } : undefined);
  const unchanged = entries.map((entry) => take([...free].find((at) => same(entry, before[at]))));
  return unchanged.map((found, index) => found ?? take(find(index, free)));
}

/** Without a history, the changed entries pair up in their order. */
const inOrder: Pairing = (_, entries, before) => paired(entries, before, (_index, free) => [...free][0]);

/**
 * The mistakes in `raw`, the value of `field` at `path`, that weren't in what the field held `before`. A value the page
 * came with isn't the reader's mistake, nor is a gap, even when they change something beside it. `pair` says which
 * entry was which.
 */
export function mistakesOf(field: FormField, raw: unknown, path: Path, before?: Before, pair = inOrder, label = field.label): Mistake[] {
  const { input } = field;
  if (isBlank(raw)) {
    if (!field.required || (before && isBlank(before.raw))) return [];
    return [{ path, label, message: MISSING[input.type] ?? MESSAGES[input.type] ?? "Fill this in.", missing: true }];
  }
  if (input.type === "records") {
    const entries = [raw].flat();
    const opened = pair(path, entries, listOf(before?.raw));
    return entries.flatMap((entry: unknown, index) => {
      const at = Array.isArray(raw) ? [...path, index] : path;
      const was = opened[index];
      if (isBlank(entry)) return [];
      if (typeof entry !== "object" || entry === null || Array.isArray(entry) || entry instanceof Date) {
        return was && same(entry, was.raw) ? [] : [{ path: at, label, message: `“${plain(entry)}” isn't an entry. Remove it, then add one.` }];
      }
      const entryLabel = `${label}, ${entryName(input.fields, entry) ?? `entry ${index + 1}`}`;
      return input.fields.flatMap((inner) => {
        const held = was && { raw: valueAt(was.raw, [inner.name]) };
        return mistakesOf(inner, (entry as Record<string, unknown>)[inner.name], [...at, inner.name], held, pair, `${entryLabel}: ${inner.label}`);
      });
    });
  }
  if (input.type === "page" && input.several) {
    // Each on its own: one the page came with doesn't make the reader's additions to the list a mistake.
    const items = [raw].flat();
    const opened = paired(items, listOf(before?.raw), () => undefined);
    return items.flatMap((item, index) =>
      field.problem([item]) === undefined || opened[index] ? [] : [{ path, label, message: `“${isBlank(item) ? "" : plain(item)}” isn't a link to a page. Remove it, then add the page.` }]);
  }
  const problem = before && same(raw, before.raw) ? undefined : field.problem(raw);
  return problem === undefined ? [] : [{ path, label, message: MESSAGES[input.type] ?? problem }];
}

/** A page as it opened; empty for a new one. */
export interface Opened {
  readonly doc: Text;
  /**
   * Where a place in it is now, or `null` once what was there is gone. Absent after a draft took the page's place, which
   * keeps no history.
   */
  readonly moved?: (place: number) => number | null;
}

/** The mistakes in `doc` that the page as it opened didn't have. */
export function newMistakes({ doc, lineBreak }: Pick<EditorState, "doc" | "lineBreak">, opened: Opened, forms: PageForms): Mistake[] {
  const values = readValues(doc.toString());
  const before = readValues(opened.doc.toString());
  if (!values) {
    // The site can't build with properties it can't read, so breaking them is a mistake as a whole.
    return before ? [{ path: [], label: "Properties", message: "These can't be read. Check the lines between the two ---." }] : [];
  }
  const { moved } = opened;
  /** Each entry is still the one it was while any of its first line is, wherever the lines around it went. */
  const byPlace: Pairing = (path, entries, held) => {
    const now = Frontmatter.read(doc, lineBreak)?.entries(path) ?? [];
    const places = (Frontmatter.read(opened.doc, lineBreak)?.entries(path) ?? []).map(({ from, to }) => moved!(Math.min(from + 1, to)));
    return paired(entries, held, (index) => {
      const at = places.findIndex((place) => place !== null && now[index] && place >= now[index].from && place <= now[index].to);
      return at < 0 ? undefined : at;
    });
  };
  const isNew = opened.doc.toString().trim() === "";
  return forms.fields(values)?.flatMap((field) => mistakesOf(field, values[field.name], [field.name], isNew ? undefined : { raw: before?.[field.name] }, moved ? byPlace : inOrder)) ?? [];
}

/**
 * The field at `at` as a picture on its way finds it while no form shows: in its own entry, wherever that and the
 * entries around it have moved, for as long as the page's type has it.
 */
export function fieldPlace(view: Pick<EditorView, "state" | "dispatch">, forms: PageForms, at: Path): FieldPlace {
  const read = () => Frontmatter.read(view.state.doc, view.state.lineBreak);
  const opened = read();
  /** The innermost entry around the field that is in the note, and how much of the path leads to it. */
  let written = 0;
  let anchor: number | undefined;
  for (const [depth, step] of at.entries()) {
    if (typeof step !== "number") continue;
    const entry = opened?.entries(at.slice(0, depth))[step];
    if (!entry) break;
    written = depth + 1;
    anchor = Math.min(entry.from + 1, entry.to);
  }
  const find = (frontmatter: Frontmatter): Path | undefined => {
    const path: (string | number)[] = [];
    for (const [depth, step] of at.entries()) {
      if (typeof step !== "number") {
        path.push(step);
        continue;
      }
      const entries = frontmatter.entries(path);
      // An entry with nothing in it yet comes after those that have something.
      const now = depth < written ? entries.findIndex(({ from, to }) => from <= place.anchor! && place.anchor! <= to) : entries.length;
      if (now < 0) return undefined;
      path.push(now);
    }
    return path;
  };
  const place: FieldPlace = {
    shown: false,
    ...(anchor !== undefined && { anchor }),
    path() {
      const frontmatter = read();
      return frontmatter && find(frontmatter);
    },
    value: () => valueAt(read()?.values, place.path() ?? at),
    write(reference) {
      const { doc, lineBreak } = view.state;
      const frontmatter = read();
      if (!frontmatter) return "unreadable";
      const path = find(frontmatter);
      const field = path && imageField(forms, frontmatter, path);
      if (!field) return "gone";
      const around = valueAt(frontmatter.values, path.slice(0, -1));
      if (path.length > 1 && !isBlank(around) && (typeof around !== "object" || Array.isArray(around))) return "gone";
      const source = (flow: boolean) => encode(reference, "", { flow });
      const index = path.at(-2);
      const changes = typeof index === "number" && path.length - 1 > written
        ? addRecord(doc, lineBreak, path.slice(0, -2), index, String(path.at(-1)), source)
        : frontmatter.set(path, source(frontmatter.inFlow(path)), field.before);
      view.dispatch({ changes, userEvent: "input.upload" });
      return "written";
    },
  };
  return place;
}

/** Whether the note's page type has a field for a picture at `path`: then the keys it goes after. */
function imageField(forms: PageForms, frontmatter: Frontmatter, path: Path): { readonly before: readonly string[] } | undefined {
  let fields = forms.fields(frontmatter.values) ?? [];
  let input: FormInput | undefined;
  let before: string[] = [];
  for (const step of path) {
    if (typeof step === "number") continue;
    if (input) fields = input.type === "records" ? input.fields : [];
    const index = fields.findIndex(({ name }) => name === step);
    if (index < 0) return undefined;
    input = fields[index]!.input;
    before = fields.slice(0, index).map(({ name }) => name);
  }
  return input?.type === "image" ? { before } : undefined;
}

/** The blank field that takes a picture on the line at `pos`, as the note's page type has it. */
export function pictureField(view: Pick<EditorView, "state" | "dispatch">, forms: PageForms, pos: number): FieldPlace | undefined {
  const frontmatter = Frontmatter.read(view.state.doc, view.state.lineBreak);
  const path = frontmatter?.blankAt(pos);
  return frontmatter && path && imageField(forms, frontmatter, path) ? fieldPlace(view, forms, path) : undefined;
}

/** The type `markdown` says it has. */
const typeOf = (markdown: string) => {
  const type = readValues(markdown)?.type;
  return typeof type === "string" ? type.trim() : "";
};

/** Set the note's `type`, or take it out. `false` when its frontmatter can't be read. */
export function writeType(view: EditorView, type: string): boolean {
  const { doc, lineBreak } = view.state;
  const frontmatter = Frontmatter.read(doc, lineBreak);
  if (!frontmatter) return false;
  view.dispatch({ changes: type ? frontmatter.set(["type"], encode(type, frontmatter.quote(["type"]))) : frontmatter.remove(["type"]), userEvent: "input" });
  return true;
}

/** Fill `select` with the site's page types, and show the one `markdown` has. A type the site lacks stays, as written. */
export function showType(select: HTMLSelectElement, markdown: string, { types }: PageForms) {
  const type = typeOf(markdown);
  const known = types.some(({ name }) => name === type);
  const options = [{ name: "", label: "None" }, ...types, ...(type && !known ? [{ name: type, label: type }] : [])];
  select.replaceChildren(...options.map(({ name, label }) => Object.assign(document.createElement("option"), { value: name, textContent: label })));
  select.value = type;
}
