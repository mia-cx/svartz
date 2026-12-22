/**
 * Files people add while they write: dropped, pasted or picked, in every mode, on a site whose media plugin lets them
 * upload. Each shows its progress where it will land and becomes a reference there once the site has it. One that fails
 * stays, to try again or remove, and nothing the person writes meanwhile waits for it.
 *
 * The media plugin is asked for through the page's scripts, so the editor works on a site without one, where none of
 * this shows.
 */
import { Facet, MapMode, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, dropCursor, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { Media, UploadError, Uploads } from "@svartz/plugin-media/browser";
import { parseMediaReference, type MediaKind } from "@svartz/plugins/media";
import { bodyStart, frontmatterEnd } from "./live-preview";

export type { Uploads } from "@svartz/plugin-media/browser";

/** What the reader may upload to the site; none where they may not, or the site takes no uploads. */
export const siteUploads = Facet.define<Uploads, Uploads | undefined>({ combine: ([uploads]) => uploads });

/** One file on its way, as a row that says how far it is, and what to do when it doesn't get there. */
class Upload {
  readonly element = Object.assign(document.createElement("span"), { className: "svartz-submissions-upload" });
  failed = false;
  readonly #text = document.createElement("span");
  readonly #progress = Object.assign(document.createElement("progress"), { max: 1 });
  readonly #percent = document.createElement("span");
  readonly #retry = Object.assign(document.createElement("button"), { type: "button", className: "sv-action", textContent: "Try again" });
  readonly #remove = Object.assign(document.createElement("button"), { type: "button", className: "sv-action" });
  #sending = new AbortController();

  /** `done` takes the stored file, and answers what kept it off the page, if anything did. */
  constructor(readonly file: File, private readonly uploads: Uploads, private readonly only: MediaKind | undefined, private readonly done: (media: Media) => string | undefined, remove: () => void) {
    this.element.dataset.svSignal = "";
    this.element.setAttribute("role", "group");
    this.element.setAttribute("aria-label", `Upload of ${file.name}`);
    // Says that the file is on its way and that it failed. The percentage would interrupt all the time.
    this.#text.setAttribute("role", "status");
    this.#progress.setAttribute("aria-label", `Uploading ${file.name}`);
    this.#percent.setAttribute("aria-hidden", "true");
    this.element.append(this.#text, this.#progress, this.#percent, this.#retry, this.#remove);
    this.#retry.addEventListener("click", () => {
      void this.send();
      this.#remove.focus();
    });
    this.#remove.addEventListener("click", remove);
  }

  async send() {
    this.#show();
    this.#sent(0);
    const { signal } = (this.#sending = new AbortController());
    try {
      const media = await this.uploads.send(this.file, { only: this.only, signal, onprogress: (sent) => this.#sent(sent) });
      if (signal.aborted) return;
      const kept = this.done(media);
      if (kept) this.#show({ message: kept, retry: true });
    } catch (cause) {
      if (signal.aborted) return;
      const { message, retry } = cause as Partial<UploadError>;
      if (retry === undefined) console.error("[submissions] an upload failed", cause);
      this.#show({ message: retry === undefined ? "Something went wrong." : message!, retry: retry ?? true });
    }
  }

  stop() {
    this.#sending.abort();
  }

  /** Move to its button, which says what can be done. */
  focus() {
    (this.#retry.hidden ? this.#remove : this.#retry).focus();
  }

  #sent(sent: number) {
    this.#progress.value = sent;
    this.#percent.textContent = `${Math.floor(sent * 100)}%`;
  }

  #show(failure?: { readonly message: string; readonly retry: boolean }) {
    const focused = this.element.contains(document.activeElement);
    this.failed = failure !== undefined;
    this.element.toggleAttribute("data-failed", this.failed);
    this.#text.textContent = failure ? `${this.file.name} didn't upload. ${failure.message}` : `Uploading ${this.file.name}`;
    this.#progress.hidden = this.#percent.hidden = this.failed;
    this.#retry.hidden = !failure?.retry;
    this.#remove.textContent = failure ? "Remove" : "Cancel";
    if (focused) this.focus();
  }
}

/** Keeps a file waiting when the frontmatter it goes in isn't YAML at that moment. */
export const UNREADABLE = "The page's properties can't be read. Check the lines between the two ---, then try again.";

/** A form field that a file goes in. */
export interface FieldPlace {
  /** Where the field is in the frontmatter now, or `undefined` once the entry it was in is gone. */
  path(): readonly (string | number)[] | undefined;
  /** Write the reference there, and answer what kept it out, if anything did. */
  write(reference: string): string | undefined;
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
  /** While a file's reference is written: the files that go after it in the same place. */
  #later: ReadonlySet<Item> = new Set();
  #gone = false;

  constructor(readonly view: EditorView) {}

  /** Send `files` to land at `pos`. */
  add(files: readonly File[], pos: number) {
    const line = this.view.state.doc.lineAt(pos);
    for (const file of files) this.#start(file, { pos: HEADING.test(line.text) ? line.to : pos });
    this.#draw();
  }

  /** Send `file` to land in a field, in place of one still on its way there. Answers its row. */
  addToField(file: File, field: FieldPlace): HTMLElement {
    for (const item of this.items) if (item.field === field) this.#drop(item);
    return this.#start(file, { pos: 0, field }, "image").upload.element;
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

  /** The form shows every field there is, so a file still waiting for one has nowhere to go. */
  dropUnclaimed() {
    for (const item of this.items) if (item.field && !item.field.shown) this.#drop(item);
  }

  #start(file: File, place: Pick<Item, "pos" | "field">, only?: MediaKind): Item {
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

  /** Put the stored file on the page. */
  #land(item: Item, media: Media): string | undefined {
    const focused = item.upload.element.contains(document.activeElement);
    const { field } = item;
    if (field) {
      const kept = field.write(media.reference);
      if (kept) return kept;
      this.#drop(item);
      field.settled?.();
      if (focused && !field.shown) this.view.focus();
      this.#draw();
      return undefined;
    }
    this.#later = new Set(this.items.slice(this.items.indexOf(item) + 1));
    this.#drop(item);
    const { state } = this.view;
    const changes = state.changes(written(state, item.pos, media, item.upload.file.name));
    // A cursor waiting there goes on after the picture.
    this.view.dispatch({ changes, selection: state.selection.map(changes, 1), userEvent: "input.upload" });
    this.#later = new Set();
    if (focused) this.view.focus();
    return undefined;
  }

  #draw() {
    if (!this.#gone) this.view.dispatch({});
  }

  /** Each row where its file will land, below the frontmatter at the earliest. */
  #place({ doc }: EditorState) {
    const start = bodyStart(doc);
    this.decorations = Decoration.set(this.items.filter(({ field }) => !field?.shown)
      .map((item) => Decoration.widget({ widget: new UploadWidget(item), side: -1 }).range(item.field ? start : Math.max(item.pos, start))), true);
  }

  update({ docChanged, changes, state }: ViewUpdate) {
    if (docChanged) {
      for (const item of this.items) {
        // What is typed where a picture will land comes after it.
        item.pos = changes.mapPos(item.pos, this.#later.has(item) ? 1 : -1);
        if (item.field?.anchor === undefined) continue;
        const anchor = changes.mapPos(item.field.anchor, 1, MapMode.TrackDel);
        if (anchor === null) this.#drop(item);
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

/** What the note doesn't have yet, and moves to it: the first file still on its way, else the first that failed. */
export function pendingUpload(view: EditorView): { readonly message: string; focus(): void } | undefined {
  const items = view.plugin(uploadTray)?.items ?? [];
  const item = items.find(({ upload }) => !upload.failed) ?? items[0];
  if (!item) return undefined;
  const { name } = item.upload.file;
  return {
    message: item.upload.failed ? `${name} didn't upload. Try again, or remove it.` : `${name} is still uploading. Wait for it, or cancel it.`,
    focus() {
      if (!item.field?.shown) view.dispatch({ effects: EditorView.scrollIntoView(Math.max(item.pos, bodyStart(view.state.doc))) });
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

const UPLOAD_BEFORE = /!\[[^\]]*\]\(media:[^)\s]*\)$/;
const UPLOAD_AFTER = /^!\[[^\]]*\]\(media:/;
/** A heading, quoted or not, which holds no picture: one added there goes under it. */
const HEADING = /^(?:[ \t]*>[ \t]?)*#{1,6}[ \t]/;
/** Up to a place in a line of frontmatter where a value goes. */
const VALUE = /(?:^|\s)(?:[^\s#][^#]*?:|-)\s*$/;

/** The change that puts `media` in the note at `pos`. */
function written(state: EditorState, pos: number, media: Media, fileName: string) {
  const { doc, lineBreak } = state;
  const end = frontmatterEnd(doc);
  const line = doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  if (pos <= end && line.from > 0 && line.to < end && !line.text.slice(pos - line.from).trim() && VALUE.test(before)) {
    // Beside a property's name, the property takes the file.
    return { from: pos, insert: `${/\s$/.test(before) ? "" : " "}${media.reference}` };
  }
  const kind = parseMediaReference(media.reference)?.kind ?? "file";
  const text = `![${altFor(fileName, kind)}](${media.reference})`;
  if (end && pos <= end) {
    // Never between the frontmatter's `---` lines, nor on the last of them: a paragraph of its own under them.
    const start = bodyStart(doc);
    return start > end ? { from: start, insert: `${text}${lineBreak}${doc.lineAt(start).text ? lineBreak : ""}` } : { from: end, insert: `${lineBreak}${text}` };
  }
  const quotes = /^(?:[ \t]*>[ \t]?)*/.exec(line.text)![0];
  if (HEADING.test(line.text)) {
    const below = line.number < doc.lines && doc.line(line.number + 1).text.slice(quotes.length).trim();
    return { from: line.to, insert: `${lineBreak}${quotes.trimEnd()}${lineBreak}${quotes}${text}${below ? `${lineBreak}${quotes.trimEnd()}` : ""}` };
  }
  // Uploads added together each get a line, in the quote they are in. A table's row has only the one.
  const apart = line.text.includes("|") ? " " : `${lineBreak}${quotes}`;
  return { from: pos, insert: `${UPLOAD_BEFORE.test(before) ? apart : ""}${text}${UPLOAD_AFTER.test(line.text.slice(pos - line.from)) ? apart : ""}` };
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

/** The button that adds files, above the source in the modes without a toolbar. */
export const uploadBar = ViewPlugin.fromClass(class {
  readonly bar = Object.assign(document.createElement("div"), { className: "svartz-submissions-rich" });
  readonly button = Object.assign(document.createElement("button"), { type: "button", className: "sv-action" });

  constructor(view: EditorView) {
    const uploads = view.state.facet(siteUploads);
    if (!uploads) return;
    this.button.textContent = addLabel(uploads);
    this.button.disabled = !view.state.facet(EditorView.editable);
    this.button.addEventListener("click", () => addFiles(view));
    const row = Object.assign(document.createElement("div"), { className: "svartz-submissions-toolbar" });
    row.append(this.button);
    this.bar.append(row);
    // Once the view is in the page.
    queueMicrotask(() => {
      if (view.dom.isConnected && this.bar.hasChildNodes()) view.dom.before(this.bar);
    });
  }

  update({ state }: ViewUpdate) {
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
