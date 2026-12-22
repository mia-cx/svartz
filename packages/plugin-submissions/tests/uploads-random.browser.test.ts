/**
 * Many files added at once while someone goes on writing, arriving in any order. Whatever happens, every word, property
 * and file is there once at the end, and files added together are in the order they were picked. Seeded, so a failure
 * repeats; the message shows the steps and the page.
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { FormField, PageForms } from "@svartz/core";
import type { Uploads } from "@svartz/plugin-media/browser";
import { expect, it } from "vitest";
import { pictureField } from "../src/page-form";
import { extractFrontmatter } from "../../plugins/src/internal/parse";
import { pendingUpload, pictureFieldAt, takeUploads, uploadTray } from "../src/uploads";

function randomFrom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const field: FormField = { name: "cover", label: "Cover", required: false, input: { type: "image" }, problem: () => undefined };
const FORMS: PageForms = { types: [], fields: () => [field] };
const METADATA = ["", "---\ncover:\ntags:\n  - w0\n---\n", "---\ntags:\n  - w0\ncover: # soon\n---\n", '+++\ncover = "w0"\n+++\n', "---\ncover:\n---"];
const BODIES = ["", "# w1\n\nw2 w3\n\nw4\n", "w1\n# w2\nw3\n", "> w1\n> w2\n\n- w3\n- w4\n", "\nw1\n\n\nw2", "> # w1\n> w2\n"];
const PICTURE = /!\[(f\d+)\]\(media:[^)]*\)/g;
/** The page without its files, spaces and quote marks: the words someone wrote, in order. */
const words = (text: string) => text.replace(PICTURE, "").replace(/[\s>]/g, "");

it.each([1, 2, 3, 4])("loses nothing and keeps files in order (seed %i)", async (seed) => {
  const random = randomFrom(seed);
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  let kept = 0;
  for (let run = 0; run < 250; run++) {
    const lineBreak = pick(["\n", "\r\n"]);
    const metadata = pick(METADATA);
    const note = (metadata + (metadata.endsWith("---") ? "" : pick(BODIES))).replaceAll("\n", lineBreak);
    const waiting: { name: string; arrive: () => void }[] = [];
    const uploads: Uploads = {
      types: { image: ["image/png"] },
      send: ({ name }) => new Promise((resolve) => waiting.push({ name, arrive: () => resolve({ reference: `media:${name.slice(1, -4).padStart(64, "0")}.png` } as Awaited<ReturnType<Uploads["send"]>>) })),
    };
    const view = new EditorView({ parent: document.body, state: EditorState.create({
      doc: note, extensions: [EditorState.lineSeparator.of(lineBreak), takeUploads(uploads), pictureFieldAt.of((editor, pos) => pictureField(editor, FORMS, pos))],
    }) });
    const text = () => view.state.sliceDoc();
    /** What the page should say, files aside: every edit someone makes is made here too. */
    let written = note;
    let cover: string | undefined;
    let next = 5;
    let files = 0;
    const batches: string[][] = [];
    const steps: string[] = [];
    const arrive = async () => {
      const [{ name, arrive: land }] = waiting.splice(Math.floor(random() * waiting.length), 1) as [(typeof waiting)[number]];
      steps.push(`${name} arrives`);
      land();
      // The upload's promises settle.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    };
    /** Replace `from` with `to` in the page and in what it should say. */
    const change = (from: string, to: string) => {
      const doc = view.state.doc.toString();
      const at = doc.indexOf(from);
      view.dispatch({ changes: { from: at, to: at + from.length, insert: view.state.toText(to) }, userEvent: "input" });
      written = written.replaceAll(lineBreak, "\n").replace(from, to).replaceAll("\n", lineBreak);
      steps.push(`${JSON.stringify(from)} becomes ${JSON.stringify(to)}`);
    };
    for (let step = 0; step < 12; step++) {
      const act = random();
      const body = [...new Set(text().match(/w\d+/g))].filter((word) => word !== "w0");
      if (act < 0.3) {
        const added = Array.from({ length: 1 + Math.floor(random() * 3) }, () => new File(["x"], `f${files++}.png`, { type: "image/png" }));
        // Anywhere, frontmatter included, but never inside a file that has landed.
        const doc = view.state.doc.toString();
        const inside = [...doc.matchAll(PICTURE), ...doc.matchAll(/media:\S+/g), ...doc.matchAll(/w\d+/g)].map(({ index, 0: found }) => [index, index + found.length] as const);
        let pos = random() < 0.25 ? 0 : Math.floor(random() * (doc.length + 1));
        for (const [from, to] of inside) if (pos > from && pos < to) pos = to;
        steps.push(`${added.map(({ name }) => name)} at ${pos}`);
        view.plugin(uploadTray)!.add(added, pos);
        batches.push(added.map(({ name }) => name.slice(0, -4)));
      } else if (act < 0.6 && waiting.length > 0) await arrive();
      else if (act < 0.85 && body.length > 0) {
        const word = pick(body);
        // The end of the word, wherever a file may be waiting right after it.
        change(word, `${word}${pick([" ", "\n\n", "\n"])}w${next++}`);
      } else if (act < 0.92 && body.length > 2) change(pick(body), "");
      else if (cover === undefined && /^cover:(?= #|\r?\n)/m.test(text())) {
        change("cover:", "cover: own.png");
        cover = "own.png";
      }
    }
    while (waiting.length > 0) await arrive();

    const context = `${steps.join("\n")}\n${JSON.stringify(note)}\n=>\n${JSON.stringify(text())}`;
    // One that found something else in its field waits for the person, who puts it aside here.
    const left = view.plugin(uploadTray)!.items;
    const offered = left.map(({ upload }) => upload.file.name.slice(0, -4));
    if (offered.length > 0) expect([offered.length, cover, pendingUpload(view)?.message], context).toEqual([1, "own.png", expect.stringContaining("Use it, or remove it.")]);
    kept += offered.length;
    const landed = /^cover: media:0*(\d+)\.png/m.exec(text())?.[1];
    const inField = landed === undefined ? [] : [`f${landed}`];
    const inText = [...text().matchAll(PICTURE)].map(([, name]) => name!);
    expect([...inText, ...inField, ...offered].sort(), context).toEqual(batches.flat().sort());
    for (const batch of batches) expect(inText.filter((name) => batch.includes(name)), context).toEqual(batch.filter((name) => inText.includes(name)));

    const read = extractFrontmatter(text());
    const meant = extractFrontmatter(written);
    expect(words(read.bodyMarkdown), context).toBe(words(meant.bodyMarkdown));
    expect({ ...read.frontmatter, cover: undefined }, context).toEqual({ ...meant.frontmatter, cover: undefined });
    if (inField.length === 0) expect(read.frontmatter?.cover, context).toEqual(meant.frontmatter?.cover);
    view.destroy();
  }
  // Someone did write over a waiting file's field now and then.
  expect(kept).toBeGreaterThan(0);
});
