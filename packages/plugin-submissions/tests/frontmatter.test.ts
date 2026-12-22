/** Edits to one value of a note's frontmatter, each compared with the whole note, so any other byte that moves fails. */
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { encode, Frontmatter, readValues, valueAt } from "../src/frontmatter";

/** `markdown` after `edit`, with every line break as the note writes it. */
function edited(markdown: string, edit: (frontmatter: Frontmatter) => ReturnType<Frontmatter["set"]>) {
  const lineBreak = markdown.includes("\r\n") ? "\r\n" : "\n";
  const state = EditorState.create({ doc: markdown, extensions: EditorState.lineSeparator.of(lineBreak) });
  return state.update({ changes: edit(Frontmatter.read(state.doc, state.lineBreak)!) }).state.sliceDoc();
}

const NOTE = `---
# An artwork
type: artwork # kept
status: 'griefed'   # since May
artists: ["[[Mia]]", '[[Quill|the lamplighter]]']
sides:
  # The defenders
  - side: Red # first
    allies:
      - "[[Osu]]"
      - '[[BPS]]'
  - { side: Blue, lead: "[[Ada]]" }

  - side: Green
notes: |
  Two
  lines
empty:
wide: [
  a, # one, or
  b, # two
  c
]
last:
  - to: # soon
---
# Tide
`;

const cases: [name: string, edit: (frontmatter: Frontmatter) => ReturnType<Frontmatter["set"]>, from: string, to: string][] = [
  ["replaces a value, not the comment after it", (f) => f.set(["status"], "'lost'"), "'griefed'   # since May", "'lost'   # since May"],
  ["fills a blank key", (f) => f.set(["empty"], "7"), "empty:\n", "empty: 7\n"],
  ["replaces a value of several lines", (f) => f.set(["notes"], "One"), "notes: |\n  Two\n  lines\n", "notes: One\n"],
  ["adds a key after the nearest before it", (f) => f.set(["started"], "2026-08-01", ["type", "status", "image"]), "# since May\n", "# since May\nstarted: 2026-08-01\n"],
  ["adds a key first without one", (f) => f.set(["title"], "Tide"), "type: artwork", "title: Tide\ntype: artwork"],
  ["starts a list of records", (f) => f.set(["moves", 0, "to"], "North", ["empty"]), "empty:\n", "empty:\nmoves:\n  - to: North\n"],
  ["changes a record's value", (f) => f.set(["sides", 0, "side"], "Crimson"), "side: Red # first", "side: Crimson # first"],
  ["changes a value in a list in a record", (f) => f.set(["sides", 0, "allies", 1], '"[[Rainbow]]"'), "'[[BPS]]'", '"[[Rainbow]]"'],
  ["adds to a block list in a record", (f) => f.set(["sides", 0, "allies", 2], '"[[Ada]]"'), "      - '[[BPS]]'\n", "      - '[[BPS]]'\n      - \"[[Ada]]\"\n"],
  ["adds a key to a block record", (f) => f.set(["sides", 2, "lead"], "Mia", ["side"]), "  - side: Green\n", "  - side: Green\n    lead: Mia\n"],
  ["adds a first key to a block record", (f) => f.set(["sides", 2, "id"], "3"), "  - side: Green\n", "  - id: 3\n    side: Green\n"],
  ["changes a record written on one line", (f) => f.set(["sides", 1, "side"], "Navy"), "side: Blue", "side: Navy"],
  ["adds a key to a record on one line", (f) => f.set(["sides", 1, "won"], "true", ["side", "lead"]), '"[[Ada]]" }', '"[[Ada]]", won: true }'],
  ["adds a record", (f) => f.set(["sides", 3, "side"], "Gold"), "  - side: Green\n", "  - side: Green\n  - side: Gold\n"],
  ["adds to a list on one line", (f) => f.set(["artists", 2], '"[[Ada]]"'), "lamplighter]]']", "lamplighter]]', \"[[Ada]]\"]"],
  ["blanks a value and keeps its line", (f) => f.blank(["status"]), "status: 'griefed'   # since May", "status:   # since May"],
  ["removes a key with its lines", (f) => f.remove(["notes"]), "notes: |\n  Two\n  lines\n", ""],
  ["blanks a key whose line has a comment", (f) => f.remove(["status"]), "status: 'griefed'   # since May", "status:   # since May"],
  ["removes a key from a record on one line", (f) => f.remove(["sides", 1, "side"]), "side: Blue, ", ""],
  ["blanks a record's only key", (f) => f.remove(["sides", 2, "side"]), "side: Green", "side:"],
  ["removes a key whose last line is a comment on a blank value", (f) => f.remove(["last"]), "last:\n  - to: # soon\n", "last: # soon\n"],
  ["removes a record", (f) => f.removeItem(["sides"], 1), '  - { side: Blue, lead: "[[Ada]]" }\n', ""],
  ["removes a record of several lines", (f) => f.removeItem(["sides"], 0), "  - side: Red # first\n    allies:\n      - \"[[Osu]]\"\n      - '[[BPS]]'\n", ""],
  ["removes the first item of a list on one line", (f) => f.removeItem(["artists"], 0), '"[[Mia]]", ', ""],
  ["removes an item of a list over several lines, not the comments beside it", (f) => f.removeItem(["wide"], 1), "  a, # one, or\n  b, # two\n", "  a # one, or\n  , # two\n"],
  ["removes the last item of a list on one line", (f) => f.removeItem(["artists"], 1), ", '[[Quill|the lamplighter]]'", ""],
];

describe("an edit to one value", () => {
  it.each(cases)("%s", (_, edit, from, to) => {
    expect(NOTE.split(from)).toHaveLength(2);
    expect(edited(NOTE, edit)).toBe(NOTE.replace(from, () => to));
    const crlf = NOTE.replaceAll("\n", "\r\n");
    expect(edited(crlf, edit)).toBe(NOTE.replace(from, () => to).replaceAll("\n", "\r\n"));
  });

  it.each([
    ["starts the frontmatter of a note without one", "# Tide\n", "---\ntype: artwork\n---\n# Tide\n"],
    ["fills empty frontmatter", "---\n---\n# Tide\n", "---\ntype: artwork\n---\n# Tide\n"],
    ["fills frontmatter that is only a comment", "---\n# Soon\n---\n# Tide\n", "---\n# Soon\ntype: artwork\n---\n# Tide\n"],
    ["starts an empty note", "", "---\ntype: artwork\n---\n"],
  ])("%s", (_, before, after) => {
    expect(edited(before, (f) => f.set(["type"], "artwork"))).toBe(after);
  });

  it("takes the frontmatter with its only property", () => {
    expect(edited("---\ntype: artwork\n---\n# Tide\n", (f) => f.remove(["type"]))).toBe("# Tide\n");
  });

  it.each([
    ["links", 'ally: "[[Osu]]"\n', 'ally: ["[[Osu]]"]\n'],
    ["a record", "sides:\n  side: Red # first\n  allies:\n    - A\n\n  won: true\nrest: 1\n", "sides:\n  - side: Red # first\n    allies:\n      - A\n\n    won: true\nrest: 1\n"],
    ["link in a block", "allies: |- # one\n  [[Mia]]\nrest: 1\n", 'allies: ["[[Mia]]"] # one\nrest: 1\n'],
    ["value with a comma", "allies: Osu, Mia\n", 'allies: ["Osu, Mia"]\n'],
    ["a record on one line", "sides: { side: Red } # one\n", "sides: [{ side: Red }] # one\n"],
  ])("makes a list of a single %s", (_, before, after) => {
    const note = (yaml: string) => `---\n${yaml}---\n`;
    expect(edited(note(before), (f) => f.toList([before.split(":")[0]!]))).toBe(note(after));
    expect(readValues(note(after))).toBeDefined();
  });
});

it.each([
  ["TOML", "+++\ntype = \"artwork\"\n+++\n# Tide\n"],
  ["YAML without an end", "---\ntype: artwork\n# Tide\n"],
  ["more YAML than the editor reads", `---\n${"# a line\n".repeat(600)}type: artwork\n---\n`],
])("leaves %s alone", (_, markdown) => {
  expect(Frontmatter.read(EditorState.create({ doc: markdown }).doc, "\n")).toBeUndefined();
});

describe("text as YAML", () => {
  it("keeps a typed value typed when it becomes null, and quotes text that only starts as a number", () => {
    expect(["null", "~", "false", "8", "7 # x", "#x"].map((text) => encode(text, "", { typed: true }))).toEqual(["null", "~", "false", "8", '"7 # x"', '"#x"']);
    expect(encode("null")).toBe('"null"');
  });

  it.each(["Tide", "12:30", "Vessa:", "a: b", "#1", "- x", "true", "2026-08-01", "[[Osu]]", "it's", '"', "1_000", "0x1f", "a # b", " padded ", "null", "~", "@home", "50%", "{x}", "\\", "a, b"])("reads %s back as written, alone and in a list", (text) => {
    for (const quote of ["", "'", '"']) {
      const values = readValues(`---\nalone: ${encode(text, quote)}\nlist: [${encode(text, quote, { flow: true })}, x]\n---\n`);
      expect([valueAt(values, ["alone"]), valueAt(values, ["list", 0])]).toEqual([text, text]);
    }
  });
});
