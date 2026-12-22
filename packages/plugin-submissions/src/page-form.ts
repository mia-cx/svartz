/**
 * What the editor asks of a note's page type outside the form itself: which mistakes its fields hold, whichever mode
 * they were written in, and a picker for the type. Loaded with the editor on a site whose theme has page types.
 */
import type { FormField, FormInput, PageForms } from "@svartz/core";
import type { EditorView } from "@codemirror/view";
import { encode, Frontmatter, isBlank, readValues, valueAt, type Path } from "./frontmatter";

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

/**
 * Each of `entries` with the one it was when the page opened, wherever it has moved: the same one unchanged, else the
 * next that changed. One without is new.
 */
function sinceOpened(entries: readonly unknown[], before: readonly unknown[]): (Before | undefined)[] {
  const left = [...before];
  const take = (index: number): Before | undefined => (index < 0 || index >= left.length ? undefined : { raw: left.splice(index, 1)[0] });
  const unchanged = entries.map((entry) => take(left.findIndex((other) => same(entry, other))));
  return unchanged.map((found) => found ?? take(0));
}

/**
 * The mistakes in `raw`, the value of `field` at `path`, that weren't in what the field held `before`. A value the page
 * came with isn't the reader's mistake, nor is a gap, even when they change something beside it.
 */
export function mistakesOf(field: FormField, raw: unknown, path: Path, before?: Before, label = field.label): Mistake[] {
  const { input } = field;
  if (isBlank(raw)) {
    if (!field.required || (before && isBlank(before.raw))) return [];
    return [{ path, label, message: MISSING[input.type] ?? MESSAGES[input.type] ?? "Fill this in.", missing: true }];
  }
  if (input.type === "records") {
    const entries = [raw].flat();
    const opened = sinceOpened(entries, listOf(before?.raw));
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
        return mistakesOf(inner, (entry as Record<string, unknown>)[inner.name], [...at, inner.name], held, `${entryLabel}: ${inner.label}`);
      });
    });
  }
  if (input.type === "page" && input.several) {
    // Each on its own: one the page came with doesn't make the reader's additions to the list a mistake.
    const items = [raw].flat();
    const opened = sinceOpened(items, listOf(before?.raw));
    return items.flatMap((item, index) =>
      field.problem([item]) === undefined || same(item, opened[index]?.raw) ? [] : [{ path, label, message: `“${isBlank(item) ? "" : plain(item)}” isn't a link to a page. Remove it, then add the page.` }]);
  }
  const problem = before && same(raw, before.raw) ? undefined : field.problem(raw);
  return problem === undefined ? [] : [{ path, label, message: MESSAGES[input.type] ?? problem }];
}

/** The mistakes in `markdown` that aren't in `original`, the page as it opened; blank for a new page. */
export function newMistakes(markdown: string, original: string, forms: PageForms): Mistake[] {
  const values = readValues(markdown);
  const before = readValues(original);
  if (!values) {
    // The site can't build with properties it can't read, so breaking them is a mistake as a whole.
    return before ? [{ path: [], label: "Properties", message: "These can't be read. Check the lines between the two ---." }] : [];
  }
  return forms.fields(values)?.flatMap((field) => mistakesOf(field, values[field.name], [field.name], original.trim() ? { raw: before?.[field.name] } : undefined)) ?? [];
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
