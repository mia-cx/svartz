/**
 * Files people add while they write: dropped, pasted or picked, in every mode, on a site whose media plugin lets them
 * upload. Each shows its progress where it will land and becomes a reference there once the site has it. One that fails
 * stays, to try again or remove, and nothing the person writes meanwhile waits for it.
 *
 * The media plugin is asked for through the page's scripts, so the editor works on a site without one, where none of
 * this shows.
 */
import { Facet, MapMode, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, dropCursor, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { Media, UploadError, Uploads } from "@svartz/plugin-media/browser";
import { parseMediaReference, type MediaKind } from "@svartz/plugins/media";

export type { Uploads } from "@svartz/plugin-media/browser";

/** The blank field that takes a picture on the line at a place in the note. On a site without page types, none does. */
export const pictureFieldAt = Facet.define<(view: EditorView, pos: number) => FieldPlace | undefined, (view: EditorView, pos: number) => FieldPlace | undefined>({
  combine: ([find]) => find ?? (() => undefined),
});

/** What the reader may upload to the site; none where they may not, or the site takes no uploads. */
export const siteUploads = Facet.define<Uploads, Uploads | undefined>({ combine: ([uploads]) => uploads });

/** Why a file isn't on the page, and the button that may put it there. */
interface Held {
  readonly message: string;
  /** What the panel says when a save has to wait for it. */
  readonly waiting: string;
  readonly button?: { readonly label: string; readonly run: () => void };
}

/** One file on its way, as a row that says how far it is, and what to do when it doesn't get there. */
class Upload {
  readonly element = Object.assign(document.createElement("span"), { className: "svartz-submissions-upload" });
  /** Set while it isn't moving: it waits for the person. */
  held: Held | undefined;
  readonly #text = document.createElement("span");
  readonly #progress = Object.assign(document.createElement("progress"), { max: 1 });
  readonly #percent = document.createElement("span");
  readonly #act = Object.assign(document.createElement("button"), { type: "button", className: "sv-action" });
  readonly #remove = Object.assign(document.createElement("button"), { type: "button", className: "sv-action" });
  #sending = new AbortController();

  /** `land` puts the stored file on the page, and answers what kept it off, if anything did. */
  constructor(readonly file: File, private readonly uploads: Uploads, private readonly only: MediaKind | undefined, private readonly land: (media: Media) => Held | undefined, remove: () => void) {
    this.element.dataset.svSignal = "";
    this.element.setAttribute("role", "group");
    this.element.setAttribute("aria-label", `Upload of ${file.name}`);
    // Says that the file is on its way and what stopped it. The percentage would interrupt all the time.
    this.#text.setAttribute("role", "status");
    this.#progress.setAttribute("aria-label", `Uploading ${file.name}`);
    this.#percent.setAttribute("aria-hidden", "true");
    this.element.append(this.#text, this.#progress, this.#percent, this.#act, this.#remove);
    this.#act.addEventListener("click", () => this.held?.button?.run());
    this.#remove.addEventListener("click", remove);
  }

  async send() {
    this.#show(undefined);
    this.#sent(0);
    const { signal } = (this.#sending = new AbortController());
    try {
      const media = await this.uploads.send(this.file, { only: this.only, signal, onprogress: (sent) => this.#sent(sent) });
      if (!signal.aborted) this.settle(media);
    } catch (cause) {
      if (signal.aborted) return;
      const { message, retry } = cause as Partial<UploadError>;
      if (retry === undefined) console.error("[submissions] an upload failed", cause);
      const { name } = this.file;
      this.#show({
        message: `${name} didn't upload. ${retry === undefined ? "Something went wrong." : message}`,
        waiting: `${name} didn't upload. ${retry === false ? "Remove it first." : "Try again, or remove it."}`,
        ...(retry !== false && { button: { label: "Try again", run: () => void this.send() } }),
      });
    }
  }

  /** Put the stored file where it goes, or say what keeps it off the page. */
  settle(media: Media) {
    const held = this.land(media);
    if (held) this.#show(held);
  }

  stop() {
    this.#sending.abort();
  }

  /** Move to its button, which says what can be done. */
  focus() {
    (this.#act.hidden ? this.#remove : this.#act).focus();
  }

  #sent(sent: number) {
    this.#progress.value = sent;
    this.#percent.textContent = `${Math.floor(sent * 100)}%`;
  }

  #show(held: Held | undefined) {
    const focused = this.element.contains(document.activeElement);
    this.held = held;
    this.element.toggleAttribute("data-held", held !== undefined);
    this.#text.textContent = held?.message ?? `Uploading ${this.file.name}`;
    this.#progress.hidden = this.#percent.hidden = held !== undefined;
    this.#act.hidden = !held?.button;
    this.#act.textContent = held?.button?.label ?? "";
    this.#remove.textContent = held ? "Remove" : "Cancel";
    if (focused) this.focus();
  }
}

/** A form field that a file goes in. */
export interface FieldPlace {
  /** Where the field is in the frontmatter now, or `undefined` once the entry it was in is gone. */
  path(): readonly (string | number)[] | undefined;
  /** What the field holds now. */
  value(): unknown;
  /** Write the reference there. The field may be gone, or in frontmatter that isn't YAML at that moment. */
  write(reference: string): "written" | "gone" | "unreadable";
  /** Tells the field that its file arrived, or was removed. */
  settled?(): void;
  /** Whether the form shows the row itself. The editor shows it otherwise, under the frontmatter. */
  readonly shown: boolean;
  /** A place in the field's entry, which follows it through edits while the form is away. */
  anchor?: number;
}

interface Item {
  readonly upload: Upload;
  /** Where it lands in the text. */
  pos: number;
  field?: FieldPlace;
  /** What the field held when the file was added, as JSON. Anything else there since is someone's own, and stays. */
  replaces?: string;
  /** Set once the field it was for is gone: it goes only where the person says. */
  lost?: boolean;
}

class UploadWidget extends WidgetType {
  constructor(readonly item: Item) {
    super();
  }

  override eq(other: UploadWidget) {
    return other.item === this.item;
  }

  /** A place for the row, which is one element wherever it shows. The form may have taken it since. */
  toDOM() {
    const place = document.createElement("span");
    if (!this.item.field?.shown) place.append(this.item.upload.element);
    return place;
  }

  override ignoreEvent() {
    return true;
  }
}

/** Every file on its way to the page, in the order they were added. */
class Tray {
  items: Item[] = [];
  decorations: DecorationSet = Decoration.none;
  #gone = false;

  constructor(readonly view: EditorView) {}

  /** Send `files` to land at `pos`. */
  add(files: readonly File[], pos: number) {
    for (const file of files) this.#start(file, this.#placeAt(file, pos));
    this.#draw();
  }

  /**
   * Where `file` goes when it is added at `pos`: in the picture's field there, or else in the text. A browser can't name
   * every type, so a file without one is meant for the field until the uploader has found out what it is.
   */
  #placeAt(file: File, pos: number): Pick<Item, "pos" | "field" | "replaces"> {
    const field = !file.type || file.type.startsWith("image/") ? this.view.state.facet(pictureFieldAt)(this.view, pos) : undefined;
    const taken = field && this.items.some((item) => JSON.stringify(item.field?.path()) === JSON.stringify(field.path()));
    const line = this.view.state.doc.lineAt(pos);
    const text = { pos: HEADING.test(line.text) ? line.to : pos };
    return field && !taken ? { ...text, field, replaces: JSON.stringify(field.value()) } : { ...text, field: undefined, replaces: undefined };
  }

  /** Send `file` to land in a field, in place of one still on its way there. Answers its row. */
  addToField(file: File, field: FieldPlace): HTMLElement {
    for (const item of this.items) if (item.field === field) this.#drop(item);
    return this.#start(file, { pos: 0, field, replaces: JSON.stringify(field.value()) }, "image").upload.element;
  }

  /** The row of the file on its way to the field at `path`, handed to `field`, when there is one. */
  claim(path: readonly (string | number)[], field: FieldPlace): HTMLElement | undefined {
    const item = this.items.find((each) => each.field && !each.field.shown && JSON.stringify(each.field.path()) === JSON.stringify(path));
    if (!item) return undefined;
    item.field = field;
    // The form is drawn while the editor draws itself, so the row's old place goes right after.
    queueMicrotask(() => this.#draw());
    return item.upload.element;
  }

  /** The form is going: what is on its way to `field` waits in the hands of `place`. */
  release(field: FieldPlace, place: () => FieldPlace) {
    for (const item of this.items) if (item.field === field) item.field = place();
  }

  /** Stop every file on its way to a field inside `part` of the form, which is going. */
  dropWithin(part: HTMLElement) {
    for (const item of this.items) if (item.field?.shown && part.contains(item.upload.element)) this.#drop(item);
  }

  /** How many files are on their way to a field below `path` that the form doesn't show yet. */
  waiting(path: readonly (string | number)[]): number {
    return this.items.filter(({ field }) => field && !field.shown && path.every((step, depth) => field.path()?.[depth] === step)).length;
  }

  /** The form shows every field there is, so a file still waiting for one has lost its place. */
  loseUnclaimed() {
    for (const item of this.items) if (item.field && !item.field.shown) this.#lose(item);
  }

  /** The place `item` was for is gone. It stays under the frontmatter, for the person to put somewhere else. */
  #lose(item: Item) {
    Object.assign(item, { field: undefined, pos: 0, lost: true });
  }

  #start(file: File, place: Pick<Item, "pos" | "field" | "replaces">, only?: MediaKind): Item {
    const remove = () => {
      this.#drop(item);
      item.field?.settled?.();
      this.#draw();
      if (!item.field?.shown) this.view.focus();
    };
    const item: Item = { ...place, upload: new Upload(file, this.view.state.facet(siteUploads)!, only, (media) => this.#land(item, media), remove) };
    this.items.push(item);
    void item.upload.send();
    return item;
  }

  #drop(item: Item) {
    item.upload.stop();
    this.items = this.items.filter((each) => each !== item);
  }

  /** Put the stored file on the page, or answer what keeps it off. */
  #land(item: Item, media: Media): Held | undefined {
    const focused = item.upload.element.contains(document.activeElement);
    const { name } = item.upload.file;
    // Only a picture goes in the field the file waited in, which hears of it either way.
    const waited = item.field;
    const field = parseMediaReference(media.reference)?.kind === "image" ? waited : undefined;
    const held = field?.path() && field.value();
    if (field?.path() && JSON.stringify(held) !== item.replaces) {
      return {
        message: `${name} is uploaded, but its field ${typeof held === "string" ? `now says ${held}` : "has changed"}.`,
        waiting: `${name} isn't on the page. Use it, or remove it.`,
        button: {
          label: "Use this image",
          run: () => {
            item.replaces = JSON.stringify(field.value());
            item.upload.settle(media);
          },
        },
      };
    }
    const answer = field?.write(media.reference);
    if (answer === "unreadable") {
      return {
        message: `${name} isn't on the page yet. The page's properties can't be read. Check the lines between the two ---.`,
        waiting: `${name} isn't on the page yet. Try again, or remove it.`,
        button: { label: "Try again", run: () => item.upload.settle(media) },
      };
    }
    if (answer === "gone") {
      this.#lose(item);
      this.#draw();
    }
    if (item.lost) {
      return {
        message: `${name} is uploaded, but the field it was for is gone.`,
        waiting: `${name} isn't on the page. Insert it, or remove it.`,
        button: {
          label: "Insert at cursor",
          run: () => {
            Object.assign(item, this.#placeAt(item.upload.file, this.view.state.selection.main.to), { lost: false });
            item.upload.settle(media);
          },
        },
      };
    }
    if (field) this.#drop(item);
    else this.#insert(item, media.reference);
    waited?.settled?.();
    if (focused && !waited?.shown) this.view.focus();
    this.#draw();
    return undefined;
  }

  /** Write a file into the text. Those added after it in the same place land after it, whichever arrives first. */
  #insert(item: Item, reference: string) {
    const { state } = this.view;
    const change = insertion(state, item.pos, reference, item.upload.file.name);
    const next = this.items.slice(this.items.indexOf(item) + 1).filter(({ pos, field }) => !field && insertion(state, pos, reference, "").from === change.from);
    this.#drop(item);
    const changes = state.changes({ from: change.from, insert: change.insert });
    // A cursor waiting there goes on after the picture.
    this.view.dispatch({ changes, selection: state.selection.map(changes, 1), userEvent: "input.upload" });
    for (const later of next) later.pos = change.end;
  }

  #draw() {
    if (!this.#gone) this.view.dispatch({});
  }

  /** Each row where its file will land, below the frontmatter at the earliest. */
  #place({ doc }: EditorState) {
    const start = textStart(doc);
    this.decorations = Decoration.set(this.items.filter(({ field }) => !field?.shown)
      .map((item) => Decoration.widget({ widget: new UploadWidget(item), side: -1 }).range(item.field ? start : Math.max(item.pos, start))), true);
  }

  update({ docChanged, changes, state }: ViewUpdate) {
    if (docChanged) {
      for (const item of this.items) {
        // What is typed where a picture will land comes after it.
        item.pos = changes.mapPos(item.pos, -1);
        if (item.field?.anchor === undefined) continue;
        const anchor = changes.mapPos(item.field.anchor, 1, MapMode.TrackDel);
        if (anchor === null) this.#lose(item);
        else item.field.anchor = anchor;
      }
    }
    this.#place(state);
  }

  destroy() {
    this.#gone = true;
    for (const { upload } of this.items) upload.stop();
  }
}

export const uploadTray = ViewPlugin.fromClass(Tray, { decorations: (tray) => tray.decorations });

/** What the note doesn't have yet, and moves to it: the first file still on its way, else the first that waits for the person. */
export function pendingUpload(view: EditorView): { readonly message: string; focus(): void } | undefined {
  const items = view.plugin(uploadTray)?.items ?? [];
  const item = items.find(({ upload }) => !upload.held) ?? items[0];
  if (!item) return undefined;
  return {
    message: item.upload.held?.waiting ?? `${item.upload.file.name} is still uploading. Wait for it, or cancel it.`,
    focus() {
      if (!item.field?.shown) view.dispatch({ effects: EditorView.scrollIntoView(item.field ? textStart(view.state.doc) : Math.max(item.pos, textStart(view.state.doc))) });
      item.upload.focus();
    },
  };
}

/** Names that say nothing about the picture: what cameras, screenshots and clipboards call their files. */
const NAMELESS = /^(?:(?:images?|img|dscn?|dscf|pxl|mvimg|photos?|pictures?|screen ?shots?|screen recording|clipboard|pasted|unnamed|untitled|download|file|whatsapp image|signal)(?=\W|\d|$).*|[\W\d]*|[\da-f\W]{12,})$/i;

/** What a file's name says it shows, as text inside `![…]`. */
export function altFor(name: string, kind: MediaKind): string {
  const said = (kind === "file" ? name : name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ")).replace(/[[\]\\|`*<>\s]+/g, " ").trim();
  return kind !== "file" && NAMELESS.test(said) ? "" : said;
}

const UPLOAD_BEFORE = /!\[[^[\]]*\]\(media:[^()\s]*\)$/;
const UPLOAD_AFTER = /^!\[[^\]]*\]\(media:/;
/** A heading, quoted or not, which holds no picture: one added there goes under it. */
const HEADING = /^(?:[ \t]*>[ \t]?)*#{1,6}[ \t]/;
const FENCE = /^(?:---|\+\+\+)\s*$/;

/**
 * Where the note's frontmatter ends, YAML or TOML, or `undefined` without any. One that never ends takes the whole note:
 * a line put above it or in it would turn what it sets, such as `private: true`, into text.
 */
function metadataEnd(doc: Text): number | undefined {
  const fence = FENCE.exec(doc.line(1).text)?.[0].trimEnd();
  if (!fence) return undefined;
  for (let number = 2; number <= doc.lines; number++) {
    const line = doc.line(number);
    if (line.text.trimEnd() === fence) return line.to;
  }
  return doc.length;
}

/** Where the note's text starts, under its frontmatter. */
const textStart = (doc: Text) => {
  const end = metadataEnd(doc);
  return end === undefined ? 0 : Math.min(end + 1, doc.length);
};

/**
 * The change that puts the file `reference` names in the note's text at `pos`, or at the text's start from anywhere above
 * it, and where the file ends in the note after it.
 */
export function insertion(state: Pick<EditorState, "doc" | "lineBreak">, pos: number, reference: string, fileName: string): { from: number; insert: string; end: number } {
  const { doc, lineBreak } = state;
  const text = `![${altFor(fileName, parseMediaReference(reference)?.kind ?? "file")}](${reference})`;
  /** Positions count every line break as one character. */
  const change = (from: number, above: string, below: string) => ({ from, insert: `${above}${text}${below}`, end: from + above.replaceAll(lineBreak, "\n").length + text.length });
  const metadata = metadataEnd(doc);
  if (metadata !== undefined && pos <= metadata) {
    // A paragraph of its own.
    return metadata < doc.length ? change(metadata + 1, "", `${lineBreak}${doc.lineAt(metadata + 1).text ? lineBreak : ""}`) : change(metadata, lineBreak, "");
  }
  const line = doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const quotes = /^(?:[ \t]*>[ \t]?)*/.exec(line.text)![0];
  if (HEADING.test(line.text)) {
    const below = line.number < doc.lines && doc.line(line.number + 1).text.slice(quotes.length).trim();
    return change(line.to, `${lineBreak}${quotes.trimEnd()}${lineBreak}${quotes}`, below ? `${lineBreak}${quotes.trimEnd()}` : "");
  }
  // Uploads added together each get a line, in the quote they are in. A table's row has only the one.
  const apart = line.text.includes("|") ? " " : `${lineBreak}${quotes}`;
  return change(pos, UPLOAD_BEFORE.test(before) ? apart : "", UPLOAD_AFTER.test(line.text.slice(pos - line.from)) ? apart : "");
}

/** The files a drop brings. Text files stay text: the editor reads what is in them. */
export const droppedFiles = (transfer: DataTransfer | null): File[] => [...(transfer?.files ?? [])].filter(({ type }) => !type.startsWith("text/"));

/**
 * The files a paste brings. One from a document or a sheet brings its text with a picture of it, and the text is what
 * was meant. A copied file brings its own name as text.
 */
export function pastedFiles(transfer: DataTransfer | null): File[] {
  const files = droppedFiles(transfer);
  const text = transfer?.getData("text/plain").trim() ?? "";
  const names = new Set(files.map(({ name }) => name));
  return !text || text.split(/\r?\n/).every((line) => names.has(line.split(/[\\/]/).at(-1)!)) ? files : [];
}

/** Ask for files with the system's own picker, a phone's camera roll among its places. */
export function pickFiles(host: HTMLElement, types: readonly string[], several: boolean, take: (files: File[]) => void) {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: types.join(","), multiple: several, hidden: true });
  input.addEventListener("change", () => {
    input.remove();
    take([...(input.files ?? [])]);
  });
  input.addEventListener("cancel", () => input.remove());
  // Safari may drop an input that isn't in the page before the person has picked.
  host.append(input);
  input.click();
}

/** What the button that adds files says. */
export const addLabel = ({ types }: Uploads) => (Object.keys(types).join() === "image" ? "Add images" : "Add images or files");

/** Pick files to add where the cursor is. */
export function addFiles(view: EditorView) {
  const uploads = view.state.facet(siteUploads);
  if (!uploads) return;
  pickFiles(view.dom.parentElement!, Object.values(uploads.types).flat(), true, (files) => {
    view.focus();
    view.plugin(uploadTray)?.add(files, view.state.selection.main.to);
  });
}

/** The button that adds files, above the source in the modes without a toolbar, once the reader may add any. */
export const uploadBar = ViewPlugin.fromClass(class {
  readonly bar = Object.assign(document.createElement("div"), { className: "svartz-submissions-rich" });
  button: HTMLButtonElement | undefined;

  constructor(readonly view: EditorView) {
    this.update(view);
  }

  update({ state }: Pick<ViewUpdate, "state">) {
    const uploads = state.facet(siteUploads);
    if (!uploads) return;
    if (!this.button) {
      this.button = Object.assign(document.createElement("button"), { type: "button", className: "sv-action", textContent: addLabel(uploads) });
      this.button.addEventListener("click", () => addFiles(this.view));
      const row = Object.assign(document.createElement("div"), { className: "svartz-submissions-toolbar" });
      row.append(this.button);
      this.bar.append(row);
      // Once the view is in the page.
      queueMicrotask(() => {
        if (this.view.dom.isConnected && this.bar.hasChildNodes()) this.view.dom.before(this.bar);
      });
    }
    this.button.disabled = !state.facet(EditorView.editable);
  }

  destroy() {
    this.bar.replaceChildren();
    this.bar.remove();
  }
});

/** Takes files in every mode, for a reader who may upload. */
export const takeUploads = (uploads: Uploads): Extension => [
  siteUploads.of(uploads),
  uploadTray,
  dropCursor(),
  EditorView.domEventHandlers({
    paste(event, view) {
      const files = pastedFiles(event.clipboardData);
      if (files.length === 0 || !view.state.facet(EditorView.editable)) return false;
      view.plugin(uploadTray)!.add(files, view.state.selection.main.to);
      return true;
    },
    dragover(event, view) {
      // Says that the text takes files, which not every browser assumes.
      return Boolean(event.dataTransfer?.types.includes("Files")) && view.state.facet(EditorView.editable);
    },
    drop(event, view) {
      const files = droppedFiles(event.dataTransfer);
      if (files.length === 0 || !view.state.facet(EditorView.editable)) return false;
      view.focus();
      view.plugin(uploadTray)!.add(files, view.posAtCoords({ x: event.clientX, y: event.clientY }, false));
      return true;
    },
  }),
];

/** Keep a file dropped beside the places that take one from opening in place of the page, and what was written with it. */
export function refuseStrayFiles(dialog: HTMLElement) {
  const refuse = (event: DragEvent) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
    const target = event.target as Element;
    if (target.closest('.cm-content[contenteditable="true"]') && !target.closest(".svartz-submissions-properties")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
  };
  dialog.addEventListener("dragover", refuse);
  dialog.addEventListener("drop", refuse);
}
