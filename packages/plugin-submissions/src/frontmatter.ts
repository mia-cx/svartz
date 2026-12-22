/**
 * A note's frontmatter as values, and the smallest changes to its text that set or clear one of them, at any depth.
 * Values are read by the build's own parser, so the editor never disagrees with the site. Where each sits in the text
 * comes from a parser that keeps positions, so an edit replaces one value and leaves every other byte alone.
 */
import { ChangeSet, type ChangeSpec, type Text } from "@codemirror/state";
import { extractFrontmatter } from "@svartz/plugins/routes";
import { isMap, isScalar, isSeq, parseDocument, type Node, type Pair, type Scalar, type YAMLMap, type YAMLSeq } from "yaml";
import { frontmatterEnd } from "./live-preview";

/** Where a value is: a key, then keys and list positions inside it. */
export type Path = readonly (string | number)[];

type Values = Readonly<Record<string, unknown>>;
type KeyPair = Pair<Scalar, Node | null>;

const isRecord = (value: unknown): value is Values => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** A value that sets nothing: the build shows no field for it. */
export const isBlank = (raw: unknown): boolean =>
  raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "") ||
  (Array.isArray(raw) && raw.every(isBlank)) || (isRecord(raw) && Object.values(raw).every(isBlank));

/** The values a note's frontmatter sets; `undefined` when its YAML can't be read. A note without any sets none. */
export function readValues(markdown: string): Values | undefined {
  try {
    return extractFrontmatter(markdown).frontmatter ?? {};
  } catch {
    return undefined;
  }
}

export const valueAt = (values: unknown, path: Path): unknown =>
  path.reduce<unknown>((value, step) => (Array.isArray(value) || isRecord(value) ? (value as Record<string | number, unknown>)[step] : undefined), values);

/**
 * Whether `doc` starts with frontmatter that isn't YAML between two `---` lines: TOML, or a block that never ends. The
 * editor writes none of it, and must never write YAML above it, which would turn what the page has into body text.
 */
export const hasOtherFrontmatter = (doc: Text): boolean => doc.lines > 1 && /^(?:---|\+\+\+)\s*$/.test(doc.line(1).text) && !frontmatterEnd(doc);

/** Whether YAML reads all of `text`, written plain, as something other than text: a number, a date, a boolean or null. */
export const readsTyped = (text: string) => {
  if (/^(?:null|~)$/i.test(text)) return true;
  const value = text.includes("#") ? undefined : readValues(`---\nv: ${text}\n---\n`)?.v;
  return typeof value === "number" || typeof value === "boolean" || value instanceof Date;
};

/** Whether `text` written plain reads back as the same text. */
function readsBack(text: string, flow: boolean): boolean {
  if (/[\r\n]/.test(text)) return false;
  const value = readValues(`---\nv: ${flow ? `[${text}]` : text}\n---\n`)?.v;
  return flow ? Array.isArray(value) && value.length === 1 && value[0] === text : value === text;
}

/**
 * `text` as a YAML scalar, in the quotes the value had, or plain where that reads back the same. `typed` keeps a value
 * that was a boolean, number or date plain, so `featured: true` stays a boolean; text that would read as one is quoted.
 * `flow` is for a value inside `[…]` or `{…}`, where commas and brackets need quotes too.
 */
export function encode(text: string, quote = "", { flow = false, typed = false } = {}): string {
  if (quote === "'") return `'${text.replaceAll("'", "''")}'`;
  return quote !== '"' && (readsBack(text, flow) || (typed && readsTyped(text))) ? text : JSON.stringify(text);
}

/** Any value as YAML on one line. */
export function toSource(value: unknown, flow = false): string {
  if (isBlank(value)) return "";
  if (Array.isArray(value)) return `[${value.map((item) => toSource(item, true) || '""').join(", ")}]`;
  if (isRecord(value)) return `{ ${Object.entries(value).filter(([, item]) => !isBlank(item)).map(([key, item]) => `${encode(key, "", { flow: true })}: ${toSource(item, true)}`).join(", ")} }`;
  if (value instanceof Date) return value.toISOString().replace(/T00:00:00\.000Z$/, "");
  return typeof value === "string" ? encode(value, "", { flow }) : String(value);
}

interface Edit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** The frontmatter of one document. Its edits are changes to that document, and hold only for it. */
export class Frontmatter {
  private constructor(
    /** The lines between the opening and closing `---`, with `\n` between them, as CodeMirror counts. */
    private readonly text: string,
    private readonly start: number,
    private readonly root: YAMLMap | undefined,
    readonly values: Values,
    private readonly lineBreak: string,
    /** Where the body starts: 0 in a note without frontmatter. */
    private readonly end: number,
  ) {}

  /** `undefined` when there is frontmatter the editor can't read or write, which is Source mode's to change. */
  static read(doc: Text, lineBreak: string): Frontmatter | undefined {
    if (hasOtherFrontmatter(doc)) return undefined;
    const end = frontmatterEnd(doc);
    if (!end) return new Frontmatter("", 0, undefined, {}, lineBreak, 0);
    const start = doc.line(1).to + 1;
    const text = doc.sliceString(start, doc.lineAt(end).from, "\n");
    const values = text.trim() ? readValues(doc.sliceString(0, end, "\n")) : {};
    if (!values) return undefined;
    const { contents } = parseDocument(text, { uniqueKeys: false, strict: false, logLevel: "silent" });
    return new Frontmatter(text, start, isMap(contents) ? contents : undefined, values, lineBreak, Math.min(end + 1, doc.length));
  }

  /** The value at `path` as written, on one line; empty when there is none. */
  source(path: Path): string {
    const node = this.nodeAt(path);
    return node ? this.text.slice(node.range![0], this.endOf(node)).replace(/\s+/g, " ").trim() : "";
  }

  /** The quotes around the value at `path`, if it has any. */
  quote(path: Path): string {
    return /^["']/.exec(this.source(path))?.[0] ?? "";
  }

  /** Whether a value at `path` sits inside `[…]` or `{…}`. */
  inFlow(path: Path): boolean {
    return path.some((_, depth) => depth > 0 && (this.nodeAt(path.slice(0, depth)) as YAMLMap | undefined)?.flow === true);
  }

  /**
   * Put `source` at `path`. A key the note lacks goes after the nearest of `before` it has, so fields keep the order
   * their type gives them. A missing list or record around it is started.
   */
  set(path: Path, source: string, before: readonly string[] = []): ChangeSpec[] {
    return this.changes(this.place(path, source, before));
  }

  /** Leave the value at `path` blank, keeping its line and any comment on it. */
  blank(path: Path): ChangeSpec[] {
    const { pair } = this.pairAt(path);
    if (!pair) return [];
    return this.changes([{ from: this.colonEnd(pair), to: this.pairEnd(pair), insert: this.headerComment(pair.value) }]);
  }

  /** Take out the key at `path`, or leave it blank where its line holds more: a comment, or a list item's only key. */
  remove(path: Path): ChangeSpec[] {
    const { pair, map } = this.pairAt(path);
    if (!pair || !map) return [];
    const items = map.items as KeyPair[];
    const at = items.indexOf(pair);
    const from = pair.key.range![0];
    const to = this.pairEnd(pair);
    if (map.flow) return this.changes(this.cutFlow(items.map((item) => [item.key.range![0], this.pairEnd(item)]), at));
    const line = this.lineStart(from);
    const commented = this.text.slice(to, this.lineEnd(to)).trim() !== "" || this.headerComment(pair.value) !== "";
    if (commented) return this.blank(path);
    if (this.text.slice(line, from).trim() === "") {
      // The only property takes the whole frontmatter with it.
      if (map === this.root && this.text.trim() === this.text.slice(from, to).trim()) return [{ from: 0, to: this.end }];
      if (items.length > 1 || map === this.root) return this.changes([{ from: line, to: Math.min(this.lineEnd(to) + 1, this.text.length), insert: "" }]);
      return this.blank(path);
    }
    // The first key of a list item shares the line with its dash: the next one takes its place there.
    const next = items[at + 1]?.key.range![0];
    if (next === undefined || this.text.slice(to, next).trim() !== "") return this.blank(path);
    return this.changes([{ from, to: next, insert: "" }]);
  }

  /** Take item `index` out of the list at `path`; the last one takes the list's key with it. */
  removeItem(path: Path, index: number): ChangeSpec[] {
    const list = this.nodeAt(path);
    if (!isSeq(list) || list.items.length === 1) return this.remove(path);
    const items = list.items as Node[];
    if (list.flow) return this.changes(this.cutFlow(items.map((item) => [item.range![0], this.endOf(item)]), index));
    const from = this.lineStart(this.dash(list, index));
    // The dash of a list's first item can share its line with what holds the list; the YAML editors write never does.
    return this.changes([{ from, to: Math.min(this.lineEnd(this.itemEnd(list, index)) + 1, this.text.length), insert: "" }]);
  }

  /** Make the single value or record at `path` the first item of a list, which it already counts as. */
  toList(path: Path): ChangeSpec[] {
    const node = this.nodeAt(path);
    if (!node || isSeq(node) || (isScalar(node) && node.value === null)) return [];
    const [from] = node.range!;
    const to = this.endOf(node);
    if (isScalar(node)) {
      // Inside brackets a comma splits a plain value, and a block can't stand at all: such a value is written anew.
      const value = valueAt(this.values, path);
      const source = this.text.slice(from, to);
      const same = JSON.stringify(readValues(`---\nv: [${source}]\n---\n`)?.v) === JSON.stringify([value]);
      const item = same ? source : toSource(typeof value === "string" ? value.trimEnd() : value, true);
      return this.changes([{ from, to, insert: `[${item}]${this.headerComment(node)}` }]);
    }
    if (!isMap(node) || node.flow) return this.changes([{ from, to: from, insert: "[" }, { from: to, to, insert: "]" }]);
    const edits: Edit[] = [{ from, to: from, insert: "- " }];
    for (let at = this.lineEnd(from) + 1; at < to; at = this.lineEnd(at) + 1) {
      if (this.text[at] !== "\n") edits.push({ from: at, to: at, insert: "  " });
    }
    return this.changes(edits);
  }

  /** Put a new record with one key in the list at `path`, before item `index` or, past the last, at its end. */
  insertRecord(path: Path, index: number, key: string, source: string, before: readonly string[] = []): ChangeSpec[] {
    const list = this.nodeAt(path);
    if (!isSeq(list) || index >= list.items.length) return this.set([...path, index, key], source, before);
    const entry = `${encode(key, "", { flow: list.flow })}: ${source}`;
    if (list.flow) {
      const at = (list.items[index] as Node).range![0];
      return this.changes([{ from: at, to: at, insert: `{ ${entry} }, ` }]);
    }
    const dash = this.dash(list, index);
    return this.changes([{ from: dash, to: dash, insert: `- ${entry}\n${this.indentOf(dash)}` }]);
  }

  /** Where each entry of the list at `path`, or the one value that stands for a list, is in the document. */
  entries(path: Path): { readonly from: number; readonly to: number }[] {
    const node = this.nodeAt(path);
    if (!node) return [];
    const spans = isSeq(node) ? node.items.map((item, index) => [this.dash(node, index), this.itemEnd(node, index), item as Node] as const) : [[node.range![0], this.endOf(node), node] as const];
    return spans.map(([from, to, item]) => ({ from: this.start + (isSeq(node) && !node.flow ? from : item.range![0]), to: this.start + Math.max(to, this.endOf(item)) }));
  }

  /** The key without a value whose own line holds `place` in the document, or none where something is written. */
  blankAt(place: number): Path | undefined {
    const at = place - this.start;
    const search = (node: unknown, path: Path): Path | undefined => {
      if (isSeq(node)) {
        for (const [index, item] of node.items.entries()) {
          const found = search(item, [...path, index]);
          if (found) return found;
        }
      }
      if (!isMap(node)) return undefined;
      for (const pair of node.items as KeyPair[]) {
        const key = [...path, String(pair.key.value)];
        const end = this.colonEnd(pair);
        const blank = this.pairEnd(pair) === end;
        if (blank && pair.key.range![0] <= at && at <= (node.flow ? end : this.lineEnd(end))) return key;
        const found = blank ? undefined : search(pair.value, key);
        if (found) return found;
      }
      return undefined;
    };
    return search(this.root, []);
  }

  private changes(edits: readonly Edit[]): ChangeSpec[] {
    return edits.map(({ from, to, insert }) => ({ from: this.start + from, to: this.start + to, insert: insert.replaceAll("\n", this.lineBreak) }));
  }

  private place(path: Path, source: string, before: readonly string[]): Edit[] {
    const step = path[path.length - 1]!;
    const parentPath = path.slice(0, -1);
    const parent = parentPath.length ? this.nodeAt(parentPath) : this.root;
    if (typeof step === "number") {
      if (!isSeq(parent)) return this.place(parentPath, `\n${this.indentAt(parentPath)}  - ${source.replaceAll("\n", `\n${this.indentAt(parentPath)}    `)}`, before);
      return step < parent.items.length ? [this.replace(parent.items[step] as Node, source)] : this.append(parent, source);
    }
    const key = encode(step, "", { flow: isMap(parent) && parent.flow });
    if (isMap(parent)) {
      const pair = (parent.items as KeyPair[]).find((item) => String(item.key.value) === step);
      if (!pair) return [this.addKey(parent, `${key}:${source.startsWith("\n") ? "" : " "}${source}`, before)];
      const from = this.colonEnd(pair);
      const to = this.pairEnd(pair);
      // Lines that start below a blank key start below its comment too.
      if (to === from && source.startsWith("\n")) return [{ from: this.lineEnd(from), to: this.lineEnd(from), insert: source }];
      // A value on the key's own line is replaced where it is, spacing included.
      const value = pair.value?.range?.[0] ?? from;
      const inPlace = to > from && !source.startsWith("\n") && !this.text.slice(from, value).includes("\n");
      const text = `${source}${this.headerComment(pair.value)}`;
      return [inPlace ? { from: value, to, insert: text } : { from, to, insert: `${source.startsWith("\n") ? "" : " "}${text}` }];
    }
    // A list item that is no record yet, or a note without readable properties.
    if (parentPath.length) return this.place(parentPath, `${key}: ${source}`, before);
    const line = `${key}:${source.startsWith("\n") ? "" : " "}${source}\n`;
    return [{ from: this.text.length, to: this.text.length, insert: this.end ? line : `---\n${line}---\n` }];
  }

  private replace(node: Node, source: string): Edit {
    return { from: node.range![0], to: this.endOf(node), insert: `${source}${this.headerComment(node)}` };
  }

  /** The comment after a block's `|` or `>`, which stays on the line when the block goes. */
  private headerComment(node: Node | null): string {
    return isScalar(node) ? /^[|>][^\s#]*([ \t]+#[^\n]*)/.exec(this.text.slice(node.range![0], node.range![1]))?.[1] ?? "" : "";
  }

  private append(list: YAMLSeq, source: string): Edit[] {
    const last = list.items.length - 1;
    if (list.flow) {
      const item = /^[^\s"'[{][^\n]*?: /.test(source) ? `{ ${source} }` : source;
      if (last < 0) return [{ from: list.range![0], to: this.endOf(list), insert: `[${item}]` }];
      const at = this.endOf(list.items[last] as Node);
      return [{ from: at, to: at, insert: `, ${item}` }];
    }
    const at = this.lineEnd(this.itemEnd(list, last));
    const indent = this.indentOf(this.dash(list, 0));
    return [{ from: at, to: at, insert: `\n${indent}- ${source.replaceAll("\n", `\n${indent}  `)}` }];
  }

  /** `entry`, a key with its value, after the nearest of `before` that `map` has, else first. */
  private addKey(map: YAMLMap, entry: string, before: readonly string[]): Edit {
    const items = map.items as KeyPair[];
    const near = [...before].reverse().map((name) => items.find(({ key }) => String(key.value) === name)).find(Boolean);
    if (map.flow) {
      if (items.length === 0) return { from: map.range![0], to: this.endOf(map), insert: `{ ${entry} }` };
      const at = near ? this.pairEnd(near) : items[0]!.key.range![0];
      return { from: at, to: at, insert: near ? `, ${entry}` : `${entry}, ` };
    }
    const first = items[0]!.key.range![0];
    const indent = this.indentOf(first);
    if (!near) return { from: first, to: first, insert: `${entry}\n${indent}` };
    const at = this.lineEnd(this.pairEnd(near));
    return { from: at, to: at, insert: `\n${indent}${entry}` };
  }

  /** One of `spans` between commas, with the comma that goes with it. A comment beside that comma stays. */
  private cutFlow(spans: readonly (readonly [from: number, to: number])[], at: number): Edit[] {
    const [from, to] = spans[at]!;
    const [start, end] = at > 0 ? [spans[at - 1]![1], from] : [to, spans[1]?.[0] ?? to];
    const between = this.text.slice(start, end);
    if (!between.includes("#")) return [{ from: Math.min(start, from), to: Math.max(end, to), insert: "" }];
    const comma = start + /^(?:\s|#[^\n]*\n)*/.exec(between)![0].length;
    const cuts = [{ from: comma, to: comma + 1, insert: "" }, { from, to, insert: "" }];
    return at > 0 ? cuts : cuts.reverse();
  }

  private nodeAt(path: Path): Node | undefined {
    let node: Node | null | undefined = this.root;
    for (const step of path) {
      if (typeof step === "number") node = isSeq(node) ? node.items[step] as Node | undefined : undefined;
      else node = isMap(node) ? (node.items as KeyPair[]).find(({ key }) => String(key.value) === step)?.value : undefined;
    }
    return node ?? undefined;
  }

  private pairAt(path: Path): { pair?: KeyPair; map?: YAMLMap } {
    const map = path.length > 1 ? this.nodeAt(path.slice(0, -1)) : this.root;
    if (!isMap(map)) return {};
    return { map, pair: (map.items as KeyPair[]).find(({ key }) => String(key.value) === path[path.length - 1]) };
  }

  /** Just past a key's `:`. */
  private colonEnd({ key }: KeyPair): number {
    const end = key.range![1];
    return end + (/^\s*:/.exec(this.text.slice(end))?.[0].length ?? 0);
  }

  private pairEnd(pair: KeyPair): number {
    return this.endFrom(this.colonEnd(pair), pair.value);
  }

  private itemEnd(list: YAMLSeq, index: number): number {
    return this.endFrom(this.dash(list, index) + 1, list.items[index] as Node);
  }

  /** Where `value` ends, or `from` for a blank one, whose place is somewhere in the space after it. */
  private endFrom(from: number, value: Node | null): number {
    const end = value ? this.endOf(value) : from;
    return this.text.slice(from, end).trim() ? end : from;
  }

  /** Where a value's own text ends, before any comment or line break after it. */
  private endOf(node: Node): number {
    if (isMap(node) && !node.flow && node.items.length) return this.pairEnd(node.items[node.items.length - 1] as KeyPair);
    if (isSeq(node) && !node.flow && node.items.length) return this.itemEnd(node, node.items.length - 1);
    const [from, end] = node.range!;
    return isScalar(node) || end > from ? from + this.text.slice(from, end).trimEnd().length : end;
  }

  /** The `-` of a block list's item. */
  private dash(list: YAMLSeq, index: number): number {
    const first = list.range![0];
    if (index === 0) return first;
    const column = first - this.lineStart(first);
    for (let at = this.lineEnd(this.itemEnd(list, index - 1)) + 1; at < this.text.length; at = this.lineEnd(at) + 1) {
      if (this.text[at + column] === "-" && this.text.slice(at, at + column).trim() === "") return at + column;
    }
    return first;
  }

  private lineStart(at: number): number {
    return this.text.lastIndexOf("\n", at - 1) + 1;
  }

  private lineEnd(at: number): number {
    const end = this.text.indexOf("\n", at);
    return end < 0 ? this.text.length : end;
  }

  /** The indentation that lines a new line up with the text at `at`, which a `- ` may precede. */
  private indentOf(at: number): string {
    return this.text.slice(this.lineStart(at), at).replace(/[^\s]/g, " ");
  }

  private indentAt(path: Path): string {
    const { pair } = this.pairAt(path);
    return pair ? this.indentOf(pair.key.range![0]) : "";
  }
}

/**
 * Put a new record in the list at `path`, as {@link Frontmatter.insertRecord} does, after making a list of a single
 * value there. `source` writes the record's first value, inside brackets or not as that list turns out to need.
 */
export function addRecord(doc: Text, lineBreak: string, path: Path, index: number, key: string, source: (flow: boolean) => string, before: readonly string[] = []): ChangeSet {
  const list = ChangeSet.of(Frontmatter.read(doc, lineBreak)?.toList(path) ?? [], doc.length, lineBreak);
  const listed = list.apply(doc);
  const frontmatter = Frontmatter.read(listed, lineBreak);
  if (!frontmatter) return ChangeSet.empty(doc.length);
  const value = source(frontmatter.inFlow([...path, 0]));
  return list.compose(ChangeSet.of(frontmatter.insertRecord(path, index, key, value, before), listed.length, lineBreak));
}
