import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { knownAddresses } from "../src/addresses";
import { LastGate } from "../src/gate";
import { CommitWriter, type NewCommit } from "../src/repository";

/** A gate that knows one address and takes every address on `small.example` for a held page's. */
const gate = (files: string[] = []) => new LastGate({
  withoutKnown: knownAddresses(["203.0.113.7"]), refuses: (url) => decodeURIComponent(url).includes("small.example"), files,
});
const HELD = "https://small.example/wiki/Secret_case";

it.each([
  [`[label *one*](${HELD}) and [other](https://ok.example)`, "label *one* and [other](https://ok.example)"],
  [`[![A \\[map\\]](${HELD}.png)](${HELD} "Title")`, "A \\[map\\]"],
  [`<td><a class="x" href="${HELD}">it</a> <img src="${HELD}.png" alt="A"></td>`, '<td><a class="x">it</a> <img alt="A"></td>'],
  [`See ${HELD}. (${HELD}), <${HELD}>`, "See address left out. (address left out), address left out"],
  [`\`${HELD}\`\n\n    ${HELD}\n\n[${HELD}](${HELD})`, "`address left out`\n\n    address left out\n\naddress left out"],
  [`[a](https://ok.example/?u=https%3A%2F%2Fsmall.example/Secret_(case))b`, "ab"],
  ["Edited by 203.0.113.7", "Edited by Anonymous"],
])("takes what's private out of %s", (text, clean) => {
  const last = gate();
  expect(last.content(text, "Paris.md")).toBe(clean);
  expect(last.caught).toEqual([{ kind: text.includes("203") ? "address" : "link", place: "text", file: "Paris.md" }]);
});

it("leaves a clean note as it is, with the edit it names as its origin", () => {
  const last = gate();
  const note = '---\ntitle: "A"\nimported-from: "https://small.example/index.php?curid=1&oldid=2"\n---\n\n[x](https://ok.example/a_(b)) 1.2.3.4\n';
  expect(last.content(note, "A.md")).toBe(note);
  expect(last.caught).toEqual([]);
});

it("lets nothing private into a commit, wherever it is, and says where it was", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "svartz-gate-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git("init", "-q");
  const last = gate(["By Anonymous.md"]);
  const someone = { name: "Fan of 203.0.113.7", email: "7+Fanof20301137@x.example" };
  const commit = (subject: string, file: string, content?: string): NewCommit => ({
    author: someone, committer: someone, at: new Date(0), message: `${subject}\n\nImported-into: .\nImported-note: 1 ${file}\n`, changes: [{ file, content }],
  });
  const writer = new CommitWriter({ root, prefix: "" }, { vault: "v", job: "j" }, undefined, last);
  await Effect.runPromise(writer.add(commit("Undo 203.0.113.7", "By 203.0.113.7.md", "203.0.113.7")));
  await Effect.runPromise(writer.add(commit(`See ${HELD}`, "Paris.md", HELD)));
  await Effect.runPromise(writer.add(commit("Drop it", "By 203.0.113.7.md")));
  await Effect.runPromise(writer.close());

  // The name was taken, so the file got a number, and its deletion finds it.
  expect(git("log", "--all", "--reverse", "--name-status", "--format=%an %ae %s|%(trailers:key=Imported-note,valueonly)")).toBe([
    "Fan of Anonymous 7@x.example Edit an article|1 By Anonymous (2).md\n\n\nA\tBy Anonymous (2).md",
    "Fan of Anonymous 7@x.example Edit an article|1 Paris.md\n\n\nA\tParis.md",
    "Fan of Anonymous 7@x.example Drop it|1 By Anonymous (2).md\n\n\nD\tBy Anonymous (2).md\n",
  ].join("\n"));
  expect(git("log", "--all", "-p", "--format=raw")).not.toMatch(/203|Secret/);
  expect(new Set(last.caught.map(({ kind, place }) => `${kind} ${place}`))).toEqual(new Set(["address author", "address name", "address text", "address message", "link message", "link text"]));
});
