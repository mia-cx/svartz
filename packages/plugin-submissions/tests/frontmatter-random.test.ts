/**
 * Thousands of edits to frontmatter written every way YAML allows, each checked against the same change made to its
 * values: whatever an edit doesn't name keeps its value, and every comment on a line of its own stays. Seeded, so a
 * failure repeats; the message shows the note before and after.
 */
import { EditorState, type ChangeSpec } from "@codemirror/state";
import { expect, it } from "vitest";
import type { FormField, PageForms } from "@svartz/core";
import { extractFrontmatter } from "../../plugins/src/internal/parse";
import { addRecord, encode, Frontmatter, readValues, valueAt } from "../src/frontmatter";
import { pictureField } from "../src/page-form";
import { insertion } from "../src/uploads";

/** Mulberry32. */
function randomFrom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

type Value = { [key: string]: Value } | Value[] | string | number | boolean | Date | null;
type Fields = Record<string, Value>;

const WORDS = ["Red", "[[Osu]]", "a, b", "it's", "12:30", "x: y", "#1", "true", 'say "hi"', "2026-08-01", "7", "[x", "a # b", "ends:"];

function generator(random: () => number) {
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const chance = (part: number) => random() < part;
  const some = <T>(most: number, make: () => T) => Array.from({ length: 1 + Math.floor(random() * most) }, make);
  const comment = () => (chance(0.25) ? pick([" # c", "   # it's: [x", " #"]) : "");
  const between = (indent: string) => (chance(0.2) ? pick([`${indent}# note: x\n`, "\n", "# left\n"]) : "");
  const inline = (flow = false) => encode(pick(WORDS), pick(["", "", "'", '"']), { flow });
  /** A scalar after `key:` or `-`, on that line or, as a block, on the lines below it at `indent`. */
  const scalar = (indent: string) => {
    if (!chance(0.25)) return ` ${inline()}${comment()}`;
    const lines = pick([["[[Mia]]"], ["one", "two"], ["one", "", "two"], ["a: b", "- c"], ["# no comment"]]);
    return ` ${pick(["|", ">", "|-", ">-", "|+"])}${comment()}\n${lines.map((line) => line && `${indent}  ${line}`).join("\n")}`;
  };
  const flowList = () => (chance(0.3) ? `[\n${some(3, () => `        ${inline(true)}`).join(pick([",\n", ", # x, y\n", " # z\n        ,\n"]))}\n      ]` : `[${some(3, () => inline(true)).join(", ")}]`);
  const flowRecord = () => `{ ${["a", "b", "c"].slice(0, 1 + Math.floor(random() * 3)).map((key) => `${key}: ${inline(true)}`).join(", ")} }`;
  const list = (indent: string) => some(3, () => `\n${indent}-${scalar(`${indent}  `)}`).join("");
  /** A record's keys, the first where the text already is and the rest at `indent`. */
  const record = (indent: string) =>
    ["a", "b", "c"].slice(Math.floor(random() * 3)).map((key) => `${key}:${chance(0.15) ? comment() : chance(0.2) ? `${comment()}${list(`${indent}${pick(["", "  "])}`)}` : chance(0.2) ? ` ${flowList()}${comment()}` : scalar(indent)}`).join(`\n${indent}`);

  const property: Record<string, () => string> = {
    type: () => scalar(""),
    one: () => scalar(""),
    list: () => (chance(0.4) ? ` ${flowList()}${comment()}` : `${comment()}${list(pick(["", "  "]))}`),
    recs: () => {
      const indent = pick(["", "  "]);
      return comment() + some(3, () => `\n${between(indent)}${indent}- ${chance(0.3) ? flowRecord() + comment() : record(`${indent}  `)}`).join("");
    },
    alone: () => (chance(0.3) ? ` ${flowRecord()}${comment()}` : `${comment()}\n  ${record("  ")}`),
    last: () => (chance(0.2) ? "" : scalar("")),
  };
  const note = () => `---\n${between("")}${Object.entries(property).filter(() => chance(0.8)).map(([key, value]) => `${key}:${value()}\n${between("")}`).join("")}---\nBody\n`;
  return { pick, chance, random, note };
}

const isRecord = (value: Value | undefined): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
/** Values as they compare: blank keys set nothing, dates are their time, and the line breaks a block ends in say nothing. */
const comparable = (value: Value): unknown =>
  value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.map(comparable) : isRecord(value)
    ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null).map(([key, item]) => [key, comparable(item)]).sort(([left], [right]) => (left! < right! ? -1 : 1)))
    : typeof value === "string" ? value.trimEnd() : value;
const ownComments = (text: string) => text.split("\n").filter((line) => /^\s*#/.test(line) && !line.includes("no comment")).sort();

it.each([1, 2, 3])("keeps everything an edit doesn't name (seed %i)", (seed) => {
  const { pick, random, note } = generator(randomFrom(seed));
  let edits = 0;
  while (edits < 2000) {
    const before = note();
    const values = readValues(before) as Fields | undefined;
    if (!values) continue;
    const { doc } = EditorState.create({ doc: before });
    const frontmatter = Frontmatter.read(doc, "\n")!;
    const expected = structuredClone(values);
    const word = pick(WORDS);
    const write = (path: (string | number)[], order: string[] = []) =>
      frontmatter.set(path, encode(word, frontmatter.quote(path), { flow: frontmatter.inFlow(path) }), order);
    const { list, recs, alone } = values;
    const [wantedList, wantedRecs] = [expected.list as Value[], expected.recs as Fields[]];
    const at = (items: Value) => Math.floor(random() * (items as Value[]).length);
    const key = pick(["a", "b", "c", "d"]);
    const order = pick([[], ["a"], ["a", "b", "c"]]);

    /** Each kind of edit: its changes, once the same is done to `expected`. */
    const kinds: Record<string, (() => ChangeSpec) | false | undefined> = {
      set: () => {
        const name = pick(["type", "one", "last", "list", "recs"]);
        expected[name] = word;
        return write([name], ["type", "one"]);
      },
      clear: () => {
        const name = pick(["type", "one", "last", "list", "recs", "alone"]);
        delete expected[name];
        return pick([() => frontmatter.blank([name]), () => frontmatter.remove([name])])();
      },
      addItem: Array.isArray(list) && (() => {
        wantedList.push(word);
        return write(["list", list.length]);
      }),
      changeItem: Array.isArray(list) && (() => {
        const index = at(list);
        wantedList[index] = word;
        return write(["list", index]);
      }),
      dropItem: Array.isArray(list) && (() => {
        const index = at(list);
        wantedList.splice(index, 1);
        if (wantedList.length === 0) delete expected.list;
        return frontmatter.removeItem(["list"], index);
      }),
      changeRecord: Array.isArray(recs) && (() => {
        const index = at(recs);
        wantedRecs[index]![key] = word;
        return write(["recs", index, key], order);
      }),
      clearRecordKey: Array.isArray(recs) && (() => {
        const index = at(recs);
        delete wantedRecs[index]![key];
        return frontmatter.remove(["recs", index, key]);
      }),
      // Into a list, or after a value that wasn't one yet.
      addRecord: () => {
        const name = pick(["recs", "one", "alone", "last"]);
        const held = expected[name];
        const entries = Array.isArray(held) ? held : held === undefined || held === null ? [] : [held];
        const index = Math.floor(random() * (entries.length + 1));
        expected[name] = entries.toSpliced(index, 0, { [key]: word });
        return addRecord(doc, "\n", [name], index, key, (flow) => encode(word, "", { flow }));
      },
      dropRecord: Array.isArray(recs) && (() => {
        const index = at(recs);
        wantedRecs.splice(index, 1);
        if (wantedRecs.length === 0) delete expected.recs;
        return frontmatter.removeItem(["recs"], index);
      }),
      changeAlone: isRecord(alone) && (() => {
        (expected.alone as Fields)[key] = word;
        return write(["alone", key], order);
      }),
      toList: () => {
        const name = pick(["one", "alone", "list"]);
        const value = expected[name];
        if (value !== undefined && value !== null && !Array.isArray(value)) expected[name] = [value];
        return frontmatter.toList([name]);
      },
    };
    const kind = pick(Object.keys(kinds).filter((name) => kinds[name]));
    const changes = (kinds[kind] as () => ChangeSpec)();
    const after = EditorState.create({ doc: before }).update({ changes }).state.sliceDoc();
    const read = readValues(after) as Fields | undefined;
    const context = `${kind} ${key} ${word}\n${before}\n=>\n${after}`;
    expect(read && comparable(read), context).toEqual(comparable(expected));
    expect(after.endsWith("---\nBody\n") || after === "Body\n", context).toBe(true);
    // Taking out a list or a record takes the comments inside it.
    if (!["set", "clear", "dropRecord", "changeItem", "dropItem", "clearRecordKey", "changeRecord"].includes(kind)) expect(ownComments(after), context).toEqual(ownComments(before));
    edits++;
  }
});

const image = (name: string): FormField => ({ name, label: name, required: false, input: { type: "image" }, problem: () => undefined });
const text = (name: string): FormField => ({ ...image(name), input: { type: "text" } });
const records = (name: string): FormField => ({ ...image(name), input: { type: "records", fields: [text("a"), image("b"), image("c")] } });
/** A page type where some fields take a picture and others don't. */
const FORMS: PageForms = { types: [], fields: () => [image("one"), text("list"), records("recs"), records("alone"), image("last")] };
const TOML = ['title = "Tide"', "tags = [\n  \"a\",\n]", "# note", "", 'one = ""', "[last]", 'b = "+++"'];

it.each([1, 2, 3])("takes a file anywhere in a page, and changes nothing else (seed %i)", (seed) => {
  const { pick, chance, random, note } = generator(randomFrom(seed));
  const REFERENCE = `media:${"a".repeat(64)}.png#40x30`;
  const landed = { field: 0, text: 0 };
  while (landed.field + landed.text < 4000) {
    // Keys often stand without a value here, which is where a file could go wrong.
    const yaml = note().replace(/^( *(?:- )?[abc]|one|last):.*$/gm, (line, key: string) => (chance(0.3) ? `${key}:` : line));
    const lineBreak = pick(["\n", "\r\n"]);
    const before = (chance(0.2) ? `+++\n${TOML.filter(() => chance(0.6)).join("\n")}\n+++\nBody\n` : yaml).replaceAll("\n", lineBreak);
    const metadata = (source: string) => {
      try {
        return extractFrontmatter(source);
      } catch {
        return undefined;
      }
    };
    const opened = metadata(before);
    if (!opened) continue;
    let state = EditorState.create({ doc: before, extensions: EditorState.lineSeparator.of(lineBreak) });
    const pos = Math.floor(random() * (state.doc.length + 1));
    const view = { get state() { return state; }, dispatch: (change: { changes: ChangeSpec }) => void (state = state.update(change).state) };
    const place = pictureField(view as unknown as Parameters<typeof pictureField>[0], FORMS, pos);
    const path = place?.path();
    if (place) expect(place.write(REFERENCE)).toBe("written");
    else view.dispatch({ changes: insertion(state, pos, REFERENCE, "sunset.png") });

    const after = state.sliceDoc();
    const read = metadata(after);
    const context = `at ${pos} in\n${before}\n=>\n${after}`;
    expect(read, context).toBeDefined();
    const values = (source: Record<string, unknown> | undefined) => comparable((source ?? {}) as Value);
    if (path) {
      expect(valueAt(read!.frontmatter, path), context).toBe(REFERENCE);
      expect(valueAt(opened.frontmatter, path) ?? null, context).toBeNull();
      // Taken out again, the page reads as it did.
      const frontmatter = Frontmatter.read(state.doc, lineBreak)!;
      expect(values(readValues(state.update({ changes: frontmatter.blank(path) }).state.sliceDoc())), context).toEqual(values(opened.frontmatter));
      expect(read!.bodyMarkdown, context).toBe(opened.bodyMarkdown);
      landed.field++;
    } else {
      expect(values(read!.frontmatter), context).toEqual(values(opened.frontmatter));
      expect(read!.bodyMarkdown.replace(`![sunset](${REFERENCE})`, "").replace(/\s/g, ""), context).toBe(opened.bodyMarkdown.replace(/\s/g, ""));
      expect(read!.bodyMarkdown, context).toContain(`![sunset](${REFERENCE})`);
      landed.text++;
    }
  }
  // Both ways were really tried.
  expect(Math.min(landed.field, landed.text)).toBeGreaterThan(50);
});
