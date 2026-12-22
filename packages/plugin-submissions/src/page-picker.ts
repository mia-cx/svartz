/**
 * A text input that suggests the site's pages as the reader types: arrow keys and Enter, or a click, choose one. A name
 * no page has yet is as good, since a wiki links to pages before anyone writes them.
 */
import type { LinkTarget } from "./api";
import { loadLinks } from "./wikilinks";

const SHOWN = 8;
let pickers = 0;

/** The page people mean by `text`: its title or the name links use, in any case. */
export function pageCalled(text: string, notes: readonly LinkTarget[]): LinkTarget | undefined {
  const name = text.trim().toLowerCase();
  return notes.find(({ link }) => link.toLowerCase() === name) ?? notes.find(({ title, aliases = [] }) => [title, ...aliases].some((other) => other.toLowerCase() === name));
}

const folderOf = ({ path }: LinkTarget) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
/** The other pages with `page`'s title. */
const namesakes = (page: LinkTarget, notes: readonly LinkTarget[]) => notes.filter((other) => other !== page && other.title.toLowerCase() === page.title.toLowerCase());

/** What tells `page` from the others: its folder, or its file where that doesn't, and its name in links when its title is another. */
function detailOf(page: LinkTarget, notes: readonly LinkTarget[]): string {
  const others = namesakes(page, notes);
  if (others.some((other) => folderOf(other) === folderOf(page))) return page.path.replace(/\.md$/i, "");
  if (others.length > 0) return folderOf(page) || "Top level";
  return page.title === page.link.slice(page.link.lastIndexOf("/") + 1) ? "" : page.link;
}

/** What to call `page` in the form: its title, or the name links use where another page has the same title. */
export const nameOf = (page: LinkTarget, notes: readonly LinkTarget[]): string => (namesakes(page, notes).length > 0 ? page.link : page.title);

/** What a link to `text` holds: the page of that name, or the name without what a link can't hold. */
export function linkTo(text: string, notes: readonly LinkTarget[]): string {
  const name = text.replace(/[[\]|#]/g, " ").replace(/\s+/g, " ").trim();
  return name && `[[${pageCalled(name, notes)?.link ?? name}]]`;
}

export interface PagePicker {
  /** The input with its suggestions. */
  readonly element: HTMLElement;
  /** The site's pages, once they have loaded. */
  notes(): readonly LinkTarget[];
}

/** Suggest `endpoint`'s pages under `input`, only those in `suggested` when it is given. `pick` gets the chosen one. */
export function pagePicker(input: HTMLInputElement, endpoint: string, suggested: ReadonlySet<string> | undefined, pick: (page: LinkTarget) => void, ready?: () => void): PagePicker {
  const element = document.createElement("div");
  element.className = "svartz-submissions-picker";
  const list = Object.assign(document.createElement("ul"), { id: `svartz-submissions-pages-${++pickers}`, hidden: true });
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Pages");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");
  input.autocomplete = "off";
  element.append(input, list);

  let notes: readonly LinkTarget[] = [];
  let shown: readonly LinkTarget[] = [];
  let active = -1;

  function close() {
    list.hidden = true;
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function mark(next: number) {
    active = next;
    [...list.children].forEach((option, index) => option.setAttribute("aria-selected", String(index === active)));
    const option = list.children[active];
    if (option) {
      input.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  }

  function open() {
    if (input.readOnly || document.activeElement !== input) return;
    const text = input.value.trim().toLowerCase();
    const matches = notes.filter(({ path, title, link }) => (!suggested || suggested.has(path)) && [title, link].some((name) => name.toLowerCase().includes(text)));
    const starts = ({ title }: LinkTarget) => Number(!title.toLowerCase().startsWith(text));
    shown = [...matches].sort((left, right) => starts(left) - starts(right) || left.title.localeCompare(right.title)).slice(0, SHOWN);
    // The page already named needs no suggesting, unless the field can't read it as it is.
    const read = input.getAttribute("aria-invalid") !== "true";
    if (shown.length === 0 || (read && shown.length === 1 && shown[0]!.title.toLowerCase() === text)) return close();
    list.replaceChildren(...shown.map((page, index) => {
      const option = Object.assign(document.createElement("li"), { id: `${list.id}-${index}`, textContent: page.title });
      option.setAttribute("role", "option");
      const detail = detailOf(page, notes);
      if (detail) option.append(" ", Object.assign(document.createElement("span"), { textContent: detail }));
      // The input keeps its focus through a click.
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => choose(page));
      return option;
    }));
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    mark(-1);
  }

  function choose(page: LinkTarget) {
    close();
    pick(page);
  }

  void loadLinks(endpoint).then((links) => {
    notes = links?.notes ?? [];
    ready?.();
    // Typed while they loaded.
    if (input.value) open();
  });
  input.addEventListener("focus", open);
  input.addEventListener("input", open);
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      if (list.hidden) open();
      if (!list.hidden) mark(active < 0 && step < 0 ? shown.length - 1 : (active + step + shown.length) % shown.length);
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      choose(shown[active]!);
    } else if (event.key === "Escape" && !list.hidden) {
      // Escape closes the suggestions, not the editor.
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  return { element, notes: () => notes };
}
