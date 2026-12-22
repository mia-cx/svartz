/**
 * Live Preview: Obsidian-style rendering of Markdown while it is edited. Headings, emphasis, links, wikilinks, inline
 * code, callouts, embeds, uploads and task checkboxes show formatted; the line holding the cursor shows its raw syntax. Only
 * decorations change: the document's bytes are the same in every mode.
 *
 * Rich text draws the same decorations through {@link syntaxDecorations}, with the syntax hidden everywhere.
 */
import { Language, defineLanguageFacet, languageDataProp, syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { Facet, type EditorState, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Strikethrough, TaskList, parser, type MarkdownConfig } from "@lezer/markdown";
import { mediaUrl, parseMediaReference, type MediaReference } from "@svartz/plugins/media";

const OPEN_BRACKET = 91; // [
const BANG = 33; // !

/** `[[target]]` and `![[target]]`, as Obsidian writes links and embeds: on one line. */
const Wikilinks: MarkdownConfig = {
  defineNodes: ["Wikilink", "Embed", "WikilinkMark"],
  parseInline: [{
    name: "Wikilink",
    parse(cx, next, pos) {
      const embed = next === BANG;
      const open = embed ? pos + 1 : pos;
      if ((!embed && next !== OPEN_BRACKET) || cx.char(open) !== OPEN_BRACKET || cx.char(open + 1) !== OPEN_BRACKET) return -1;
      const rest = cx.slice(open + 2, cx.offset + cx.text.length);
      const close = rest.indexOf("]]");
      if (close < 1 || rest.slice(0, close).includes("\n")) return -1;
      const end = open + 2 + close + 2;
      return cx.addElement(cx.elt(embed ? "Embed" : "Wikilink", pos, end, [
        cx.elt("WikilinkMark", pos, open + 2),
        cx.elt("WikilinkMark", end - 2, end),
      ]));
    },
    before: "Link",
  }],
};

const data = defineLanguageFacet();
const markdownParser = parser.configure([Strikethrough, TaskList, Wikilinks, { props: [languageDataProp.add({ Document: data })] }]);
/** Markdown with Obsidian's links and GitHub's task lists and strikethrough, for the decorations to read. */
export const markdown = new Language(data, markdownParser, [], "markdown");

/** Lines searched for frontmatter's closing `---`. */
const FRONTMATTER_LINES = 500;

/**
 * Where frontmatter at the top of the note ends, or 0: YAML that Markdown would misread as a heading or a rule. Read by
 * line, as document positions count every line break as one character, CRLF included.
 */
export function frontmatterEnd(doc: Text): number {
  if (doc.lines < 2 || doc.line(1).text.trimEnd() !== "---") return 0;
  for (let number = 2; number <= Math.min(doc.lines, FRONTMATTER_LINES); number++) {
    const line = doc.line(number);
    if (line.text.trimEnd() === "---") return line.to;
  }
  return 0;
}

/** Where the note's body starts: after its frontmatter's line, or at 0. */
export function bodyStart(doc: Text): number {
  const end = frontmatterEnd(doc);
  if (!end) return 0;
  const close = doc.lineAt(end);
  return close.number < doc.lines ? doc.line(close.number + 1).from : end;
}

/** A callout's first line, from its own quote mark: `> [!note] Title`. */
export const CALLOUT = /^\s*>\s*\[!([\w-]+)\][+-]?/;

const hide = Decoration.replace({});
const mark = (className: string) => Decoration.mark({ class: className });
const line = (className: string, attributes?: Record<string, string>) => Decoration.line({ class: className, ...(attributes ? { attributes } : {}) });
const MARKS = {
  Emphasis: mark("cm-lp-em"),
  StrongEmphasis: mark("cm-lp-strong"),
  Strikethrough: mark("cm-lp-strike"),
  InlineCode: mark("cm-lp-code"),
  Link: mark("cm-lp-link"),
  Wikilink: mark("cm-lp-link cm-lp-wikilink"),
} as const;
/** Emphasis and code syntax, which hides away from the cursor. */
const HIDDEN_MARKS = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark"]);
/** A link's syntax, which hides inside an inline link only: a reference definition's URL is its content. */
const LINK_SYNTAX = new Set(["LinkMark", "URL", "LinkTitle", "LinkLabel"]);

/**
 * A task's `[ ]` or `[x]`, as a native checkbox that toggles it: by click, Space or assistive technology alike, and
 * disabled while the editor is locked. CodeMirror ignores its events, so a click doesn't move the cursor onto the line.
 */
class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly enabled: boolean) {
    super();
  }

  override eq(other: TaskWidget) {
    return other.checked === this.checked && other.enabled === this.enabled;
  }

  toDOM(view: EditorView) {
    const box = Object.assign(document.createElement("input"), { type: "checkbox", className: "cm-lp-task" });
    box.setAttribute("aria-label", "Done");
    box.addEventListener("change", () => {
      if (!toggleTask(view, box)) box.checked = !box.checked;
    });
    this.updateDOM(box);
    return box;
  }

  /** Update the checkbox in place, so it keeps focus through its own toggle. */
  override updateDOM(dom: HTMLElement) {
    Object.assign(dom, { checked: this.checked, disabled: !this.enabled });
    return true;
  }
}

/** A short label standing in for syntax: a callout's type, or the note an embed shows. */
class LabelWidget extends WidgetType {
  constructor(readonly text: string, readonly className: string) {
    super();
  }

  override eq(other: LabelWidget) {
    return other.text === this.text && other.className === this.className;
  }

  toDOM() {
    return Object.assign(document.createElement("span"), { className: this.className, textContent: this.text });
  }
}

/** The vault's deployment base and mount path, below which the files `media:` references name are served. */
export const mediaRoot = Facet.define<string, string>({ combine: ([root = ""]) => root });

/** An upload a note shows: the image in the space it will take, an inline player, or a link that downloads the file. */
class MediaWidget extends WidgetType {
  constructor(readonly media: MediaReference, readonly label: string, readonly url: string) {
    super();
  }

  override eq(other: MediaWidget) {
    return other.url === this.url && other.label === this.label
      && other.media.size?.width === this.media.size?.width && other.media.size?.height === this.media.size?.height;
  }

  toDOM(view: EditorView) {
    const { media: { kind, name, size }, label, url } = this;
    const className = "cm-lp-media";
    if (kind === "file") return Object.assign(document.createElement("a"), { className, href: url, download: "", textContent: label || name });
    const element = kind === "image"
      ? Object.assign(document.createElement("img"), { className, src: url, alt: label, ...size })
      : Object.assign(document.createElement("video"), { className, src: url, controls: true, playsInline: true, preload: "metadata", ariaLabel: label || null });
    // The editor measures lines when it draws them; a file whose size wasn't known then changes its line's height.
    element.addEventListener(kind === "image" ? "load" : "loadedmetadata", () => view.requestMeasure());
    return element;
  }
}

/** The upload the image or embed `node` shows, or `undefined` for any other image or embed. */
function mediaWidget(state: EditorState, node: SyntaxNode): MediaWidget | undefined {
  let target: string;
  let label = "";
  if (node.name === "Embed") {
    // Inside a table the separator is written `\|`.
    [target = "", label = ""] = state.sliceDoc(node.from + 3, node.to - 2).split(/\\?\|/, 2);
  } else {
    const url = node.getChild("URL");
    if (!url) return undefined;
    // Markdown may write a destination in angle brackets.
    target = state.sliceDoc(url.from, url.to).replace(/^<(.*)>$/, "$1");
    label = state.sliceDoc(node.from + 2, node.getChildren("LinkMark")[1]?.from);
  }
  const media = parseMediaReference(target.trim());
  return media && new MediaWidget(media, label.trim(), mediaUrl(state.facet(mediaRoot), media.name));
}

const calloutName = (type: string) => type.charAt(0).toUpperCase() + type.slice(1).toLowerCase();

/** How {@link syntaxDecorations} shows the source. */
export interface SyntaxDisplay {
  /** Whether the syntax of the node from `from` to `to` shows. */
  readonly reveal: (state: EditorState, from: number, to: number) => boolean;
  /** Whether a top-level block shows as its raw source, unformatted. */
  readonly raw?: (state: EditorState, node: SyntaxNode) => boolean;
  /** Draw a bullet list's markers as bullets, and hide a task item's, whose checkbox marks it. */
  readonly bullets?: boolean;
}

/** Live Preview's: a selection reveals the syntax of every line it touches. */
const LIVE: SyntaxDisplay = {
  reveal(state, from, to) {
    const start = state.doc.lineAt(from).from;
    const end = state.doc.lineAt(to).to;
    return state.selection.ranges.some((range) => range.from <= end && range.to >= start);
  },
};

const bullet = Decoration.replace({ widget: new LabelWidget("•", "cm-lp-bullet") });

function decorate(view: EditorView, { reveal, raw, bullets }: SyntaxDisplay): DecorationSet {
  const { state } = view;
  const ranges: Array<Range<Decoration>> = [];
  const frontmatter = frontmatterEnd(state.doc);
  const tree = syntaxTree(state);
  const editable = state.facet(EditorView.editable);

  for (const { from, to } of view.visibleRanges) {
    /** Style each of the node's lines that shows: a long block above or below adds no work. */
    const styleLines = (node: { from: number; to: number }, decoration: Decoration) => {
      for (let at = Math.max(node.from, from); at <= Math.min(node.to, to);) {
        const current = state.doc.lineAt(at);
        ranges.push(decoration.range(current.from));
        at = current.to + 1;
      }
    };

    tree.iterate({
      from: Math.max(from, frontmatter),
      to,
      enter(node) {
        if (node.from < frontmatter) return;
        const name = node.name;
        if (raw && node.node.parent?.name === "Document" && raw(state, node.node)) {
          styleLines(node, line("cm-lp-raw"));
          return false;
        }
        const shown = reveal(state, node.from, node.to);

        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          ranges.push(line(`cm-lp-heading cm-lp-h${heading[1]}`).range(state.doc.lineAt(node.from).from));
          return;
        }
        if (name === "HeaderMark") {
          if (shown || node.node.parent?.name.startsWith("SetextHeading")) return;
          const leading = node.from === node.node.parent?.from;
          const hideFrom = !leading && state.sliceDoc(node.from - 1, node.from) === " " ? node.from - 1 : node.from;
          const hideTo = leading && state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          ranges.push(hide.range(hideFrom, hideTo));
          return;
        }
        // A footnote reference, `[^1]`, is no link: it shows as written.
        if (name === "Link" && state.sliceDoc(node.from, node.from + 2) === "[^") return false;
        if (name in MARKS) {
          if (node.to > node.from) ranges.push(MARKS[name as keyof typeof MARKS].range(node.from, node.to));
          if (name === "Wikilink" && !shown) {
            // `[[target|label]]` shows `label`; `[[target]]` shows `target`.
            const pipe = state.sliceDoc(node.from + 2, node.to - 2).indexOf("|");
            if (pipe >= 0) ranges.push(hide.range(node.from + 2, node.from + 2 + pipe + 1));
          }
          return;
        }
        if (name === "WikilinkMark") {
          if (!shown && node.node.parent?.name === "Wikilink") ranges.push(hide.range(node.from, node.to));
          return;
        }
        // An image's syntax stays, as only uploads render here. So does syntax spanning lines, such as a link title:
        // a plugin's replacement may not cover a line break.
        const parent = node.node.parent;
        if (HIDDEN_MARKS.has(name) || (LINK_SYNTAX.has(name) && parent?.name === "Link")) {
          if (!shown && node.to > node.from && state.doc.lineAt(node.from).to >= node.to) ranges.push(hide.range(node.from, node.to));
          return;
        }
        if (name === "Embed" || name === "Image") {
          const widget = shown || state.doc.lineAt(node.from).to < node.to ? undefined : mediaWidget(state, node.node);
          if (widget) {
            ranges.push(Decoration.replace({ widget }).range(node.from, node.to));
            return false;
          }
        }
        if (name === "Embed") {
          if (!shown) ranges.push(Decoration.replace({ widget: new LabelWidget(state.sliceDoc(node.from + 3, node.to - 2), "cm-lp-embed") }).range(node.from, node.to));
          return false;
        }
        if (name === "TaskMarker") {
          if (!shown) ranges.push(Decoration.replace({ widget: new TaskWidget(/x/i.test(state.sliceDoc(node.from, node.to)), editable) }).range(node.from, node.to));
          return;
        }
        if (name === "ListMark" && bullets && !shown && parent?.parent?.name === "BulletList") {
          const end = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          ranges.push((node.node.nextSibling?.name === "Task" ? hide : bullet).range(node.from, end));
          return;
        }
        if (name === "FencedCode") {
          styleLines(node, line("cm-lp-codeblock"));
          return false;
        }
        if (name === "Blockquote") {
          const first = state.doc.lineAt(node.from);
          const callout = CALLOUT.exec(state.sliceDoc(node.from, first.to));
          // `data-sv-signal` derives the theme's signal colours from the type's hue.
          styleLines(node, callout ? line("cm-lp-callout", { "data-callout": callout[1]!.toLowerCase(), "data-sv-signal": "" }) : line("cm-lp-quote"));
          if (callout && !reveal(state, first.from, first.from)) {
            const type = callout[0].indexOf("[!");
            ranges.push(Decoration.replace({ widget: new LabelWidget(calloutName(callout[1]!), "cm-lp-callout-type") })
              .range(node.from + type, node.from + callout[0].length));
          }
          return;
        }
        if (name === "QuoteMark") {
          if (shown) return;
          const end = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          ranges.push(hide.range(node.from, end));
        }
      },
    });
  }
  return Decoration.set(ranges, true);
}

/** Toggle the task whose checkbox changed, unless the editor is locked. Answers whether the document changed. */
function toggleTask(view: EditorView, box: HTMLElement): boolean {
  if (!view.state.facet(EditorView.editable)) return false;
  const at = view.posAtDOM(box);
  const marker = view.state.sliceDoc(at, at + 3);
  if (!/^\[[ xX]\]$/.test(marker)) return false;
  view.dispatch({ changes: { from: at + 1, to: at + 2, insert: marker[1] === " " ? "x" : " " } });
  return true;
}

/** The formatting decorations, as `display` shows the source. `view.plugin(…).decorations` holds them. */
export function syntaxDecorations(display: SyntaxDisplay) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = decorate(view, display);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged || update.selectionSet || update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.startState.facet(EditorView.editable) !== update.state.facet(EditorView.editable)
        ) {
          this.decorations = decorate(update.view, display);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** The extension a mode switch installs for Live Preview. */
export function livePreview(): Extension {
  return [markdown, syntaxDecorations(LIVE), EditorView.editorAttributes.of({ class: "cm-lp" })];
}
