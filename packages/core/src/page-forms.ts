/**
 * What a theme tells an editor about a page's frontmatter, so the editor can show it as a form. A theme whose pages have
 * types answers it (`SvartzTheme.pageForms`), and an editor draws it with inputs of its own. Neither knows the other.
 */
import type { VaultView } from "./vault-view";

/** The site a theme answers for, and its `theme` settings. */
export interface PageFormsSite {
  readonly vault: VaultView;
  readonly themeConfig: Readonly<Record<string, unknown>>;
}

export interface PageForms {
  /** The types a page can have: what its `type` says, and what people call it. */
  readonly types: readonly { readonly name: string; readonly label: string }[];
  /** The fields of a page with this frontmatter, in order, or `undefined` for a page without a type. */
  fields(properties: Readonly<Record<string, unknown>>): readonly FormField[] | undefined;
}

export interface FormField {
  /** The frontmatter key, or the key inside a record. */
  readonly name: string;
  readonly label: string;
  /** The heading it sits under; fields without one come first. */
  readonly section?: string;
  readonly required: boolean;
  /** What to enter, when neither the label nor the input shows it. */
  readonly hint?: string;
  readonly input: FormInput;
  /** What is wrong with a value, as a sentence. `raw` is the value as YAML reads it, and never blank. */
  problem(raw: unknown): string | undefined;
}

/** How a field is filled in, and what it writes. */
export type FormInput =
  /** One line of text. */
  | { readonly type: "text" }
  | { readonly type: "number" }
  /** A day, as `2026-08-01`. */
  | { readonly type: "date" }
  /** A hex colour, as `#ed1c24`. */
  | { readonly type: "colour" }
  | { readonly type: "url" }
  /** An image: a web address, or the name of a file the site has. */
  | { readonly type: "image" }
  | { readonly type: "choice"; readonly options: readonly string[] }
  /** A page as `[[Page]]`, or a list of them. `suggested` are the vault paths of the pages to offer; without it, all. */
  | { readonly type: "page"; readonly several: boolean; readonly suggested?: ReadonlySet<string> }
  /** A list of small groups of fields. */
  | { readonly type: "records"; readonly fields: readonly FormField[] }
  /** An input of the theme's or a plugin's own. `mount` puts it in `target`, and rejects when it can't load. */
  | { readonly type: "custom"; mount(target: HTMLElement, state: CustomInputState): Promise<CustomInput> };

/** What a custom input shows, and how it answers. */
export interface CustomInputState {
  /** The id its control must have, which the field's label names. */
  readonly id: string;
  /** The value as YAML reads it; `undefined` when blank. */
  readonly value: unknown;
  /** The id of the field's hint and mistake, for `aria-describedby`. */
  readonly describedBy: string;
  readonly invalid: boolean;
  readonly disabled: boolean;
  /** Writes a value YAML can hold; `undefined` clears the field. */
  readonly onchange: (value: unknown) => void;
}

export interface CustomInput {
  update(state: Partial<Pick<CustomInputState, "value" | "invalid" | "disabled">>): void;
  destroy(): void;
}
