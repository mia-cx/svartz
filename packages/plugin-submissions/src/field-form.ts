/**
 * A page type's fields as a form at the top of the properties panel. Each input writes its own value into the note as
 * the reader types, so the form, Rich text and Source are one document, and reads it back to say what is wrong with it.
 */
import type { ChangeSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { CustomInput, FormField, FormInput } from "@svartz/core";
import { mediaUrl, parseMediaReference } from "@svartz/plugins/media";
import type { LinkTarget } from "./api";
import { addRecord, encode, Frontmatter, isBlank, toSource, valueAt, type Path } from "./frontmatter";
import { REMOVE_ICON } from "./icons";
import { mediaRoot } from "./live-preview";
import { entryName, mistakesOf, PAGE_LINK } from "./page-form";
import { linkTo, nameOf, pageCalled, pagePicker, type PagePicker } from "./page-picker";
import { ASK, type SiteForms } from "./site-forms";
import { droppedFiles, pastedFiles, pickFiles, siteUploads, UNREADABLE, uploadTray, type FieldPlace } from "./uploads";
import { loadLinks } from "./wikilinks";

/** One field where it is now. */
interface Slot {
  readonly field: FormField;
  readonly path: () => Path;
  /** The keys of the fields before it, which a new key goes after. */
  readonly before: readonly string[];
  /**
   * Writes the first value of a record that isn't in the note yet, and answers whether it did. `source` is the value as
   * YAML, inside brackets or not.
   */
  readonly start?: (source: (flow: boolean) => string) => boolean;
}

/** What a field's row needs of its input. */
interface Control {
  readonly element: HTMLElement;
  /** What the label names and a mistake marks; a group of inputs has none. */
  readonly input?: HTMLElement;
  /** An input of the theme's own, which takes its label and its mistakes by id. */
  readonly custom?: true;
  /** Whether a file is on its way to the field, which lacks nothing meanwhile. */
  readonly awaits?: () => boolean;
}

function make<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, properties: Partial<HTMLElementTagNameMap[Tag]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEX = /^#(?:[\da-f]{3}|[\da-f]{6})$/i;
/** A three-digit hex colour as the six a colour input takes. */
const sixDigits = (hex: string) => (hex.length === 4 ? `#${[...hex.slice(1)].map((digit) => digit + digit).join("")}` : hex).toLowerCase();

/** What to call the page a link names: as the site's pages do once they are known, else as the link does. */
const pageName = (target: string, notes: readonly LinkTarget[]) => {
  const page = pageCalled(target, notes);
  return page ? nameOf(page, notes) : target;
};

let ids = 0;

export class FieldForm {
  readonly element = make("div", { className: "svartz-submissions-page-form", hidden: true });
  /** The keys it shows, which the list of other properties leaves out. */
  names: ReadonlySet<string> = new Set();
  #customs: CustomInput[] = [];
  /** What to bring up to date once the form has written to the note. */
  #written: (() => void)[] = [];
  /** Lets go of the files on their way to the form's fields. */
  #uploads: (() => void)[] = [];
  #disabled = false;

  /** `dispatch` writes to the note as the panel's own edit. */
  constructor(private readonly view: EditorView, private readonly site: SiteForms, private readonly dispatch: (changes: ChangeSpec[]) => void) {
    this.element.dataset.svSignal = "";
    this.element.addEventListener("keydown", (event) => {
      // Enter in a field mustn't send the panel's form.
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
    });
  }

  /** Draw the form for the note's page type, or nothing for a note without one. */
  render() {
    this.destroy();
    const values = this.#read()?.values;
    const fields = values && this.site.forms.fields(values);
    this.names = new Set(fields?.map(({ name }) => name));
    this.element.hidden = !fields?.length;
    this.element.replaceChildren(...this.#sections(fields ?? []));
    if (values) this.view.plugin(uploadTray)?.dropUnclaimed();
  }

  lock(disabled: boolean) {
    this.#disabled = disabled;
    for (const custom of this.#customs) custom.update({ disabled });
  }

  destroy() {
    for (const custom of this.#customs.splice(0)) custom.destroy();
    for (const release of this.#uploads.splice(0)) release();
    this.#written = [];
  }

  #sections(fields: readonly FormField[]): HTMLElement[] {
    const rows = new Map<string | undefined, HTMLElement[]>([[undefined, []]]);
    fields.forEach((field, index) => {
      const before = ["type", ...fields.slice(0, index).map(({ name }) => name)];
      const row = this.#row({ field, before, path: () => [field.name] });
      rows.set(field.section, [...(rows.get(field.section) ?? []), row]);
    });
    return [...rows].flatMap(([section, shown]) =>
      section === undefined ? shown : [make("fieldset", { className: "svartz-submissions-form-section" }, make("legend", { className: "sv-label", textContent: section }), ...shown)]);
  }

  #read = () => Frontmatter.read(this.view.state.doc, this.view.state.lineBreak);

  #write(change: (frontmatter: Frontmatter) => ChangeSpec[]) {
    const frontmatter = this.#read();
    const changes = frontmatter && change(frontmatter);
    if (!changes?.length) return;
    this.dispatch(changes);
    for (const follow of this.#written) follow();
  }

  #raw = (slot: Slot) => valueAt(this.#read()?.values, slot.path());

  /** The value as an input shows it: text as it reads, anything else as it is written. */
  #shown(slot: Slot): string {
    const raw = this.#raw(slot);
    return typeof raw === "string" ? raw : isBlank(raw) ? "" : this.#read()!.source(slot.path());
  }

  /** Put `text` in the note as the reader types it. `typed` text is a number or a date, which needs no quotes. */
  #type(slot: Slot, text: string, typed = false) {
    if (!text.trim()) return this.#write((frontmatter) => frontmatter.blank(slot.path()));
    if (slot.start?.((flow) => encode(text.trim(), "", { flow, typed }))) return;
    this.#write((frontmatter) => {
      const path = slot.path();
      return frontmatter.set(path, encode(text.trim(), frontmatter.quote(path), { flow: frontmatter.inFlow(path), typed }), slot.before);
    });
  }

  /** A field left blank goes from the note, so only what the reader filled in is written. */
  #settle(slot: Slot) {
    if (isBlank(this.#raw(slot))) this.#write((frontmatter) => frontmatter.remove(slot.path()));
  }

  /** A field: its label, its input, and under it what to enter and what is wrong. */
  #row(slot: Slot): HTMLElement {
    const { field } = slot;
    const id = `svartz-submissions-field-${++ids}`;
    const mistake = make("p", { className: "svartz-submissions-mistake" });
    mistake.setAttribute("aria-live", "polite");
    const help = make("div", { id: `${id}-help`, className: "svartz-submissions-help" }, ...(field.hint ? [make("p", { textContent: field.hint })] : []), mistake);
    const row = make("div", { className: "svartz-submissions-form-field" });

    let control: Control | undefined;
    let marked: HTMLElement | undefined;
    /** Whether a gap is a mistake by now: the reader left the field blank, or tried to save. */
    let asked = false;
    const locate = () => void (row.dataset.field = JSON.stringify(slot.path()));
    const check = () => {
      // What a date or number input can't hold never reaches the note.
      const partial = marked instanceof HTMLInputElement && marked.validity.badInput;
      const raw = this.#raw(slot);
      const own = mistakesOf(field, raw, slot.path()).filter(({ path, missing }) => path.length === slot.path().length && (!missing || (asked && !control?.awaits?.())));
      const message = own[0]?.message ?? (partial ? (field.input.type === "date" ? "Enter the whole date." : "Enter a number, such as 40000.") : "");
      if (mistake.textContent !== message) mistake.textContent = message;
      marked?.toggleAttribute("aria-invalid", false);
      if (message) marked?.setAttribute("aria-invalid", "true");
      return own.some(({ missing }) => !missing) || partial;
    };
    const ask = () => {
      asked = true;
      return check();
    };
    control = this.#control(slot, id, ask);
    marked = control.input;
    marked?.setAttribute("aria-describedby", help.id);

    const name = [field.label, ...(field.required ? [make("span", { textContent: " (required)" })] : [])];
    if (control.input || control.custom) {
      row.append(make("label", { htmlFor: id }, ...name), control.element, help);
    } else {
      row.append(make("span", { id: `${id}-label` }, ...name), control.element, help);
      control.element.setAttribute("role", "group");
      control.element.setAttribute("aria-labelledby", `${id}-label`);
      control.element.setAttribute("aria-describedby", help.id);
    }
    // A mistake shows once the reader leaves the field, and goes as soon as they put it right.
    row.addEventListener("input", (event) => {
      event.stopPropagation();
      if (mistake.textContent) check();
    });
    row.addEventListener("change", (event) => {
      event.stopPropagation();
      if (!ask()) this.#settle(slot);
    });
    row.addEventListener(ASK, ask);
    this.#written.push(locate);
    locate();
    check();
    return row;
  }

  #control(slot: Slot, id: string, check: () => boolean): Control {
    const { input } = slot.field;
    switch (input.type) {
      case "choice":
        return this.#choice(slot, id, input.options);
      case "date": {
        const shown = this.#shown(slot);
        return this.#line(slot, id, !shown || (ISO_DAY.test(shown) && !slot.field.problem(shown)) ? "date" : "text", true);
      }
      case "number": {
        const shown = this.#shown(slot);
        return this.#line(slot, id, !shown || /^-?\d+(?:\.\d+)?$/.test(shown) ? "number" : "text", true);
      }
      case "colour":
        return this.#colour(slot, id);
      case "page":
        return input.several ? this.#pages(slot, id, input.suggested, check) : this.#page(slot, id, input.suggested);
      case "records":
        return this.#records(slot, input.fields);
      case "image":
        return this.#image(slot, id, check);
      case "custom":
        return this.#custom(slot, id, input, check);
      default: {
        const control = this.#line(slot, id, "text");
        if (input.type === "url") control.input.inputMode = "url";
        return control;
      }
    }
  }

  #line(slot: Slot, id: string, type: "text" | "number" | "date", typed = false): Control & { readonly input: HTMLInputElement } {
    const input = make("input", { id, type, value: this.#shown(slot), autocomplete: "off" });
    if (type === "number") {
      input.step = "any";
      // Scrolling the page over a focused number would change it.
      input.addEventListener("wheel", () => input.blur(), { passive: true });
    }
    input.addEventListener("input", () => {
      if (!input.validity.badInput) this.#type(slot, input.value, typed);
    });
    return { element: input, input };
  }

  #choice(slot: Slot, id: string, options: readonly string[]): Control {
    const shown = this.#shown(slot);
    const select = make("select", { id });
    // An option the type no longer has stays until the reader picks another.
    const all = ["", ...options, ...(shown && !options.includes(shown) ? [shown] : [])];
    select.append(...all.map((option) => make("option", { value: option, textContent: option || "Not set" })));
    select.value = shown;
    select.addEventListener("input", () => this.#type(slot, select.value));
    return { element: select, input: select };
  }

  #colour(slot: Slot, id: string): Control {
    const { input } = this.#line(slot, id, "text");
    const swatch = make("input", { type: "color" });
    swatch.setAttribute("aria-label", `Pick ${slot.field.label}`);
    const follow = () => {
      // A colour input always holds one: without a colour in the note it shows none.
      swatch.toggleAttribute("data-empty", !HEX.test(input.value.trim()));
      if (HEX.test(input.value.trim())) swatch.value = sixDigits(input.value.trim());
    };
    follow();
    input.addEventListener("input", follow);
    swatch.addEventListener("input", () => {
      input.value = swatch.value;
      follow();
      this.#type(slot, swatch.value);
    });
    return { element: make("div", { className: "svartz-submissions-colour" }, input, swatch), input };
  }

  /**
   * The picture the field holds, over what changes it: its address as text, or for one the site stores, buttons. Where
   * the reader may upload, it takes a picture that is picked, dropped or pasted.
   */
  #image(slot: Slot, id: string, check: () => boolean): Control {
    const { view } = this;
    const uploads = view.state.facet(siteUploads);
    const picture = make("img", { alt: "", hidden: true });
    const { input } = this.#line(slot, id, "text");
    input.inputMode = "url";
    const choose = make("button", { type: "button", className: "sv-action" });
    const remove = make("button", { type: "button", className: "sv-action", textContent: "Remove image" });
    const controls = make("div", { className: "svartz-submissions-image-controls" }, input, ...(uploads?.types.image ? [choose] : []), remove);
    const element = make("div", { className: "svartz-submissions-image" }, picture, controls);
    /** The row of the picture on its way. */
    let row: HTMLElement | undefined;

    const show = () => {
      const text = this.#shown(slot).trim();
      const media = parseMediaReference(text);
      const stored = media?.kind === "image" ? media : undefined;
      const src = stored ? mediaUrl(view.state.facet(mediaRoot), stored.name) : /^https?:\/\/\S+$/.test(text) ? text : undefined;
      picture.hidden = !src;
      if (!src) picture.removeAttribute("src");
      else if (picture.getAttribute("src") !== src) picture.src = src;
      for (const side of ["width", "height"] as const) {
        if (stored?.size) picture.setAttribute(side, String(stored.size[side]));
        else picture.removeAttribute(side);
      }
      input.value = text;
      input.hidden = stored !== undefined;
      choose.textContent = src ? "Replace image" : "Choose image";
      remove.hidden = !stored;
      controls.hidden = row !== undefined;
      element.toggleAttribute("data-held", input.hidden || controls.hidden);
      // The field's label is for whichever control stands for it.
      const labelled = !stored ? input : uploads?.types.image ? choose : remove;
      for (const control of [input, choose, remove]) control.removeAttribute("id");
      labelled.id = id;
      choose.setAttribute("aria-label", `${choose.textContent}: ${slot.field.label}`);
      remove.setAttribute("aria-label", `${remove.textContent}: ${slot.field.label}`);
    };
    picture.addEventListener("error", () => (picture.hidden = true));
    input.addEventListener("change", show);
    remove.addEventListener("click", () => {
      this.#type(slot, "");
      show();
      check();
      this.#settle(slot);
      input.focus();
    });

    /** What the file on its way finds here. */
    const place: FieldPlace = {
      shown: true,
      path: slot.path,
      write: (reference) => {
        if (!this.#read()) return UNREADABLE;
        this.#type(slot, reference);
        return undefined;
      },
      settled: () => {
        const focused = row?.contains(document.activeElement);
        row?.remove();
        row = undefined;
        show();
        check();
        if (focused) element.querySelector<HTMLElement>(`#${id}`)!.focus();
      },
    };
    const wait = (upload: HTMLElement | undefined) => {
      if (!upload) return;
      row?.remove();
      row = upload;
      element.append(row);
      show();
      check();
    };
    if (uploads?.types.image) {
      // Held from here on: asking for it while the editor swaps modes, when the form goes, would end it.
      const tray = view.plugin(uploadTray)!;
      const take = ([file]: readonly File[]) => {
        if (!file || this.#disabled) return;
        // The controls make room for the row, whose button takes over their focus.
        const focused = element.contains(document.activeElement);
        wait(tray.addToField(file, place));
        if (focused) row!.querySelector<HTMLElement>("button:not([hidden])")!.focus();
      };
      choose.addEventListener("click", () => pickFiles(element, uploads.types.image!, false, take));
      element.addEventListener("paste", (event) => {
        const files = pastedFiles(event.clipboardData);
        if (files.length === 0) return;
        event.preventDefault();
        take(files);
      });
      element.addEventListener("dragover", (event) => {
        if (!event.dataTransfer?.types.includes("Files") || this.#disabled) return;
        event.preventDefault();
        element.toggleAttribute("data-dropping", true);
      });
      element.addEventListener("dragleave", (event) => {
        if (!element.contains(event.relatedTarget as Node | null)) element.toggleAttribute("data-dropping", false);
      });
      element.addEventListener("drop", (event) => {
        element.toggleAttribute("data-dropping", false);
        const files = droppedFiles(event.dataTransfer);
        if (files.length === 0) return;
        event.preventDefault();
        take(files);
      });
      // One that was on its way when the form was last drawn.
      wait(tray.claim(slot.path(), place));
      this.#uploads.push(() => tray.release(place, () => this.#away(slot)));
    }
    show();
    return { element, input, awaits: () => row !== undefined };
  }

  /** The field as a picture on its way finds it while no form shows: in its own entry, wherever that has moved. */
  #away(slot: Slot): FieldPlace {
    const { view } = this;
    const at = slot.path();
    const [list, index, key] = [at.slice(0, -2), at.at(-2), at.at(-1)!];
    const entries = () => Frontmatter.read(view.state.doc, view.state.lineBreak)?.entries(list) ?? [];
    const entry = typeof index === "number" ? entries()[index] : undefined;
    const path = () => {
      if (place.anchor === undefined) return at;
      const now = entries().findIndex(({ from, to }) => from <= place.anchor! && place.anchor! <= to);
      return now < 0 ? undefined : [...list, now, key];
    };
    const place: FieldPlace = {
      shown: false,
      path,
      ...(entry && { anchor: Math.min(entry.from + 1, entry.to) }),
      write(reference) {
        const { doc, lineBreak } = view.state;
        const frontmatter = Frontmatter.read(doc, lineBreak);
        if (!frontmatter) return UNREADABLE;
        const target = path();
        if (!target) return undefined;
        const source = (flow: boolean) => encode(reference, "", { flow });
        const changes = typeof index === "number" && !entry
          // An entry that had nothing in it yet starts with its picture.
          ? addRecord(doc, lineBreak, list, entries().length, String(key), source)
          : frontmatter.set(target, source(frontmatter.inFlow(target)), slot.before);
        view.dispatch({ changes, userEvent: "input.upload" });
        return undefined;
      },
    };
    return place;
  }

  /** What a page field shows for a link: the page's title once the site's pages are known, else the name in the link. */
  #pageName(text: string, picker: PagePicker): string {
    const target = PAGE_LINK.exec(text.trim())?.[1]?.trim();
    return target === undefined ? text : pageName(target, picker.notes());
  }

  #page(slot: Slot, id: string, suggested: ReadonlySet<string> | undefined): Control {
    const written = this.#shown(slot);
    const input = make("input", { id, type: "text", value: written });
    const picker = pagePicker(input, this.site.endpoint, suggested, (page) => {
      input.value = nameOf(page, picker.notes());
      this.#type(slot, `[[${page.link}]]`);
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, () => {
      if (input.value === untouched) input.value = this.#pageName(written, picker);
    });
    const untouched = (input.value = this.#pageName(written, picker));
    input.addEventListener("input", () => this.#type(slot, linkTo(input.value, picker.notes())));
    return { element: picker.element, input };
  }

  #pages(slot: Slot, id: string, suggested: ReadonlySet<string> | undefined, check: () => boolean): Control {
    const list = make("ul");
    // Safari drops a list's role along with its markers.
    list.setAttribute("role", "list");
    const input = make("input", { id, type: "text", placeholder: "Add a page" });
    const shown = () => {
      draw();
      check();
    };
    const items = (): unknown[] => {
      const raw = this.#raw(slot);
      return Array.isArray(raw) ? raw : isBlank(raw) ? [] : [raw];
    };
    const add = (link: string) => {
      input.value = "";
      if (!link) return;
      const flow = `[${encode(link, "", { flow: true })}]`;
      if (!slot.start?.(() => flow)) this.#write((frontmatter) => frontmatter.toList(slot.path()));
      else return shown();
      this.#write((frontmatter) => {
        const path = slot.path();
        const list = valueAt(frontmatter.values, path);
        if (!Array.isArray(list)) return frontmatter.set(path, flow, slot.before);
        return frontmatter.set([...path, list.length], encode(link, "", { flow: frontmatter.inFlow([...path, 0]) }));
      });
      shown();
    };
    const picker = pagePicker(input, this.site.endpoint, suggested, (page) => add(`[[${page.link}]]`), () => draw());
    const draw = () => {
      list.replaceChildren(...items().map((item, index) => {
        const name = typeof item === "string" ? this.#pageName(item, picker) : this.#read()!.source([...slot.path(), index]);
        const remove = make("button", { type: "button", className: "sv-icon-button", innerHTML: REMOVE_ICON, disabled: this.#disabled });
        remove.setAttribute("aria-label", `Remove ${name}`);
        remove.addEventListener("click", () => {
          this.#write((frontmatter) => frontmatter.removeItem(slot.path(), index));
          shown();
          input.focus();
        });
        return make("li", {}, make("span", { textContent: name }), remove);
      }));
    };
    draw();
    // Typing here adds nothing until it is done, so the note holds no half-typed names.
    const done = () => add(linkTo(input.value, picker.notes()));
    input.addEventListener("change", done);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") done();
    });
    return { element: make("div", { className: "svartz-submissions-linked" }, list, picker.element), input };
  }

  #records(slot: Slot, fields: readonly FormField[]): Control {
    /** An entry's place in the note: its position, `"alone"` for a record without a list, none before it has a value. */
    interface Entry {
      readonly element: HTMLElement;
      readonly remove: HTMLElement;
      at?: number | "alone";
    }
    const entries: Entry[] = [];
    let notes: readonly LinkTarget[] = [];
    const list = make("div", { className: "svartz-submissions-entries" });
    const add = make("button", { type: "button", className: "sv-action", textContent: "Add entry" });
    const written = () => {
      const raw = this.#raw(slot);
      return Array.isArray(raw) ? raw.length : isBlank(raw) ? 0 : 1;
    };
    const pathOf = (entry: Entry): Path => (entry.at === "alone" ? slot.path() : [...slot.path(), entry.at ?? written()]);
    /** Call each entry by its own first value, and by its place while that is blank. */
    const name = () => entries.forEach((entry, index) => {
      const raw = entry.at === undefined ? undefined : valueAt(this.#read()?.values, pathOf(entry));
      const called = entryName(fields, raw, (target) => pageName(target, notes));
      entry.element.querySelector("legend")!.textContent = called ?? `Entry ${index + 1}`;
      entry.remove.setAttribute("aria-label", `Remove entry ${called ?? index + 1}`);
    });

    const draw = (at?: Entry["at"]) => {
      const element = make("fieldset", { className: "svartz-submissions-entry" }, make("legend"));
      const remove = make("button", { type: "button", className: "sv-action", textContent: "Remove entry" });
      const entry: Entry = { element, remove, at };
      entries.push(entry);
      const start = (key: string, source: (flow: boolean) => string) => {
        if (entry.at !== undefined) return false;
        for (const other of entries) if (other.at === "alone") other.at = 0;
        // After the entries that show before it, whichever was filled in first.
        const place = entries.slice(0, entries.indexOf(entry)).filter(({ at }) => at !== undefined).length;
        for (const other of entries) if (typeof other.at === "number" && other.at >= place) other.at++;
        entry.at = place;
        this.#write(() => [addRecord(this.view.state.doc, this.view.state.lineBreak, slot.path(), place, key, source, slot.before)]);
        return true;
      };
      const raw = at === undefined ? undefined : valueAt(this.#read()?.values, pathOf(entry));
      if (isBlank(raw) || (typeof raw === "object" && !Array.isArray(raw) && !(raw instanceof Date))) {
        element.append(...fields.map((field, index) => this.#row({ field, start: (source) => start(field.name, source), before: fields.slice(0, index).map(({ name }) => name), path: () => [...pathOf(entry), field.name] })));
      } else {
        const [mistake] = mistakesOf(slot.field, [raw], slot.path());
        element.append(make("p", { className: "svartz-submissions-mistake", textContent: mistake?.message ?? "" }));
      }
      remove.addEventListener("click", () => {
        const { at: place } = entry;
        this.view.plugin(uploadTray)?.dropWithin(element);
        entries.splice(entries.indexOf(entry), 1);
        if (place !== undefined) {
          // The entries below move up first: writing brings every row's path up to date.
          for (const other of entries) if (typeof other.at === "number" && typeof place === "number" && other.at > place) other.at--;
          this.#write((frontmatter) => (place === "alone" ? frontmatter.remove(slot.path()) : frontmatter.removeItem(slot.path(), place)));
        }
        element.remove();
        name();
        add.focus();
      });
      element.append(remove);
      list.append(element);
      return entry;
    };

    const raw = this.#raw(slot);
    if (Array.isArray(raw)) raw.forEach((_, index) => draw(index));
    else if (!isBlank(raw)) draw("alone");
    name();
    this.#written.push(name);
    // A link is called by its page's title, once the site's pages are known.
    if (fields.some(({ input }) => input.type === "page")) {
      void loadLinks(this.site.endpoint).then((links) => {
        notes = links?.notes ?? [];
        name();
      });
    }
    add.addEventListener("click", () => {
      const { element } = draw();
      name();
      element.querySelector<HTMLElement>("input, select, textarea")?.focus();
    });
    return { element: make("div", {}, list, add) };
  }

  #custom(slot: Slot, id: string, { mount }: Extract<FormInput, { type: "custom" }>, check: () => boolean): Control {
    const element = make("div");
    const value = this.#raw(slot);
    let mounted: CustomInput | undefined;
    mount(element, {
      id,
      value: isBlank(value) ? undefined : value,
      describedBy: `${id}-help`,
      invalid: !isBlank(value) && slot.field.problem(value) !== undefined,
      disabled: this.#disabled,
      onchange: (next) => {
        if (isBlank(next)) this.#write((frontmatter) => frontmatter.remove(slot.path()));
        else if (!slot.start?.((flow) => toSource(next, flow))) {
          this.#write((frontmatter) => frontmatter.set(slot.path(), toSource(next, frontmatter.inFlow(slot.path())), slot.before));
        }
        const invalid = check();
        mounted?.update({ value: isBlank(next) ? undefined : next, invalid });
      },
    }).then((custom) => {
      if (!element.isConnected) return custom.destroy();
      mounted = custom;
      this.#customs.push(custom);
      custom.update({ disabled: this.#disabled });
    }, (cause: unknown) => {
      console.error(`[submissions] couldn't load the input for ${slot.field.label}`, cause);
      element.replaceChildren(this.#line(slot, id, "text").element);
    });
    return { element, custom: true };
  }
}
