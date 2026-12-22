/**
 * What the editor asks of a note's page type outside the form itself: which mistakes its fields hold, whichever mode
 * they were written in, and a picker for the type. Loaded with the editor on a site whose theme has page types.
 */
import type { FormField, FormInput, PageForms } from "@svartz/core";
import type { EditorView } from "@codemirror/view";
import { encode, Frontmatter, isBlank, readValues, type Path } from "./frontmatter";

/** A value its field can't read. */
export interface Mistake {
  readonly path: Path;
  /** The field, and the entry it is in: `Sides, entry 2: Side`. */
  readonly label: string;
  /** What to enter instead. */
  readonly message: string;
  /** The same for the same value in the same field, wherever its entry has moved. */
  readonly key: string;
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

/** A `[[Page]]` as a field holds it. */
export const PAGE_LINK = /^\[\[([^\][|#]+)(?:\|[^\][]+)?\]\]$/;

const plain = (raw: unknown): string => (Array.isArray(raw) ? `[${raw.map(plain).join(", ")}]` : typeof raw === "object" ? JSON.stringify(raw) : String(raw));

/** The mistakes in `raw`, the value of `field` at `path`. */
export function mistakesOf(field: FormField, raw: unknown, path: Path, label = field.label): Mistake[] {
  if (isBlank(raw)) return [];
  const { input, name } = field;
  const mistake = (message: string, at = path, value = raw): Mistake => ({ path: at, label, message, key: `${path.filter((step) => typeof step === "string").join(".")}:${name}:${JSON.stringify(value)}` });
  if (input.type === "records") {
    return (Array.isArray(raw) ? raw : [raw]).flatMap((entry: unknown, index) => {
      const at = Array.isArray(raw) ? [...path, index] : path;
      if (isBlank(entry)) return [];
      if (typeof entry !== "object" || Array.isArray(entry) || entry instanceof Date) return [mistake(`“${plain(entry)}” isn't an entry. Remove it, then add one.`, at, entry)];
      return input.fields.flatMap((inner) => mistakesOf(inner, (entry as Record<string, unknown>)[inner.name], [...at, inner.name], `${label}, entry ${index + 1}: ${inner.label}`));
    });
  }
  const problem = field.problem(raw);
  if (problem === undefined) return [];
  if (input.type === "page" && input.several) {
    const wrong = (Array.isArray(raw) ? raw : [raw]).find((item) => typeof item !== "string" || !PAGE_LINK.test(item.trim()));
    return [mistake(`“${plain(wrong)}” isn't a link to a page. Remove it, then add the page.`)];
  }
  return [mistake(MESSAGES[input.type] ?? problem)];
}

/** The mistakes in `markdown`'s fields, in their order. */
export function mistakesIn(markdown: string, forms: PageForms): Mistake[] {
  const values = readValues(markdown);
  if (!values) return [];
  return forms.fields(values)?.flatMap((field) => mistakesOf(field, values[field.name], [field.name])) ?? [];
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
