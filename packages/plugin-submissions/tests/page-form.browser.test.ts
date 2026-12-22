/** A page type's form in the editor, on a wiki of artworks and conflicts: what people fill in, and the note it saves. */
import type { CustomInputState, FormField, FormInput, PageForms } from "@svartz/core";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/browser.css";
import { mount } from "../src/browser";

const OPTIONS = { endpoint: "/wiki/_svartz/submissions", pages: ["/wiki/tide/"], folders: ["", "Artworks"] };
const NOTES = [
  { link: "Osu", title: "The Osu circle", slug: "osu", path: "Osu.md", href: "/wiki/osu/" },
  { link: "alliances/BPS", title: "BPS", slug: "alliances/bps", path: "alliances/BPS.md", href: "/wiki/alliances/bps/" },
  { link: "Mia", title: "Mia", slug: "mia", path: "Mia.md", href: "/wiki/mia/" },
  { link: "Springfield", title: "Springfield", slug: "springfield", path: "Springfield.md", href: "/wiki/springfield/" },
  { link: "Harbour one", title: "Harbour", slug: "harbour-one", path: "Harbour one.md", href: "/wiki/harbour-one/" },
  { link: "Harbour two", title: "Harbour", slug: "harbour-two", path: "Harbour two.md", href: "/wiki/harbour-two/" },
  { link: "South/Springfield", title: "Springfield", slug: "south/springfield", path: "South/Springfield.md", href: "/wiki/south/springfield/" },
];

const LINK = /^\[\[[^\][|#]+(?:\|[^\][]+)?\]\]$/;
const field = (name: string, label: string, input: FormInput, wrong: (raw: unknown) => boolean = () => false, more: Partial<FormField> = {}): FormField =>
  ({ name, label, required: false, input, problem: (raw) => (wrong(raw) ? `Expected something else, got "${String(raw)}".` : undefined), ...more });
const day = (raw: unknown) => !(raw instanceof Date) && !/^\d{4}-\d{2}-\d{2}$/.test(String(raw));

/** A map view as `zoom/x/y`, filled in with a button by an input of a plugin's own. */
let place: (target: HTMLElement, state: CustomInputState) => ReturnType<Extract<FormInput, { type: "custom" }>["mount"]>;
const mountPlace: typeof place = async (target, state) => {
  const input = Object.assign(document.createElement("input"), { type: "text", id: state.id, value: String(state.value ?? "") });
  input.addEventListener("input", () => state.onchange(input.value || undefined));
  target.append(input);
  return {
    update: ({ disabled, invalid }) => {
      if (disabled !== undefined) input.disabled = disabled;
      if (invalid !== undefined) input.dataset.invalid = String(invalid);
    },
    destroy: () => target.replaceChildren(),
  };
};

const ALLIANCES = new Set(["Osu.md", "alliances/BPS.md"]);
const TYPES: Record<string, readonly FormField[]> = {
  artwork: [
    field("status", "Status", { type: "choice", options: ["maintained", "griefed"] }, (raw) => !["maintained", "griefed"].includes(String(raw))),
    field("alliance", "Alliance", { type: "page", several: false, suggested: ALLIANCES }, (raw) => !LINK.test(String(raw)), { required: true }),
    field("artists", "Artists", { type: "page", several: true }, (raw) => ![raw].flat().every((item) => LINK.test(String(item)))),
    field("pixels", "Pixels", { type: "number" }, (raw) => !Number.isFinite(Number(raw))),
    field("ink", "Main colour", { type: "colour" }, (raw) => !/^#[\da-f]{6}$/i.test(String(raw))),
    field("where", "Location", { type: "custom", mount: (...input) => place(...input) }, (raw) => !/^\d+\/\d+\/\d+$/.test(String(raw))),
    field("started", "Started", { type: "date" }, day, { section: "History" }),
  ],
  raid: [
    field("raids", "Raids", { type: "records", fields: [field("on", "On", { type: "date" }, day), field("by", "By", { type: "page", several: false }, (raw) => !LINK.test(String(raw)))] }),
  ],
  conflict: [
    field("sides", "Sides", {
      type: "records",
      fields: [
        field("side", "Side", { type: "text" }, undefined, { required: true }),
        field("allies", "Allies", { type: "page", several: true }, (raw) => ![raw].flat().every((item) => LINK.test(String(item)))),
        field("joined", "Joined", { type: "date" }, day),
      ],
    }),
  ],
};
const FORMS: PageForms = {
  types: [{ name: "artwork", label: "Artwork" }, { name: "conflict", label: "Conflict" }, { name: "raid", label: "Raid" }],
  fields: ({ type }) => TYPES[String(type)],
};

let unmount: (() => void) | void;
let markdown = "";
const sent = vi.fn<(body: { markdown: string }) => void>();

beforeEach(() => {
  place = mountPlace;
  document.body.innerHTML = '<nav data-svartz-region="site-actions"></nav><span data-svartz-region="page-actions"></span>';
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/source/")) return Response.json({ markdown, sha: "0", destination: "commit" });
    if (url.includes("/links/")) return Response.json({ notes: NOTES, linkResolution: "shallowest", mountPath: "/wiki", tagsRoute: "tags", attachments: [] });
    if (url.includes("/destination/")) return Response.json({ destination: "commit" });
    sent(JSON.parse(String(init!.body)));
    return Response.json({ kind: "commit", url: "https://github.com/acme/wiki/commit/1", sha: "1" }, { status: 201 });
  });
});

afterEach(async () => {
  if (unmount) unmount();
  unmount = undefined;
  localStorage.clear();
  sent.mockReset();
  vi.unstubAllGlobals();
  await page.viewport(414, 896);
});

function start(pageForms = async () => FORMS) {
  unmount = mount("/wiki/tide/", OPTIONS, { base: "", pageForms });
}

async function edit(source: string) {
  markdown = source;
  start();
  await page.getByRole("button", { name: "Edit" }).click();
  await expect.element(page.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
}

const input = (label: string | RegExp) => page.getByLabelText(label, { exact: typeof label === "string" });
const suggestions = () => page.getByRole("listbox", { name: "Pages" });
const publish = () => page.getByRole("button", { name: "Publish" }).click();

async function saved() {
  await publish();
  await expect.element(page.getByRole("link", { name: "View commit" })).toBeVisible();
  return sent.mock.lastCall![0].markdown;
}

const ARTWORK = `---
title: "Tide"
type: artwork
status: griefed   # since May
# Who paints it
alliance: '[[Osu|the circle]]'
artists:
  - "[[Mia]]"
  - '[[Nobody]]'
started: 2026-08-01
mood: calm
---
# Tide

A wave.
`.replaceAll("\n", "\r\n");

const CONFLICT = `---
type: conflict
sides:
  - side: Red # first
    allies: ["[[Osu]]"]
  - { side: Blue, joined: 2026-08-02 }
---
War.
`;

describe("a new page", () => {
  it("shows the picked type's form, and writes only what is filled in", async () => {
    start();
    await page.getByRole("button", { name: "New page" }).click();
    await expect.element(page.getByRole("textbox", { name: "Title" })).toHaveFocus();
    await userEvent.keyboard("Tide");
    await input("Page type").selectOptions("Artwork");

    await input("Status").selectOptions("maintained");
    await input("Pixels").fill("40000");
    await input(/^Alliance/).fill("Osu");
    await input("Started").fill("2026-08-01");
    await input("Location").fill("12/3/4");
    // The page's text goes below its properties.
    await userEvent.click(document.querySelector(".svartz-submissions .cm-line")!);
    await userEvent.keyboard("A wave.");

    expect(await saved()).toBe("---\ntype: artwork\nstatus: maintained\nalliance: \"[[Osu]]\"\npixels: 40000\nwhere: 12/3/4\nstarted: 2026-08-01\n---\nA wave.");
  });

  it("goes back to a plain page with None", async () => {
    start();
    await page.getByRole("button", { name: "New page" }).click();
    await input("Page type").selectOptions("Artwork");
    await expect.element(input("Pixels")).toBeVisible();
    await input("Page type").selectOptions("None");

    await expect.element(input("Pixels")).not.toBeInTheDocument();
    await page.getByRole("radio", { name: "Source" }).click();
    await expect.element(page.getByRole("textbox", { name: "Page source" })).toHaveTextContent("Write the page in Markdown.");
  });

  it("opens the form when a type is picked in another mode", async () => {
    localStorage.setItem("svartz-submissions:mode", "source");
    start();
    await page.getByRole("button", { name: "New page" }).click();
    await input("Page type").selectOptions("Conflict");
    await expect.element(page.getByRole("button", { name: "Add entry" })).toBeVisible();
  });
});

describe("an existing page", () => {
  it("shows its fields in order, under their sections, with the rest below", async () => {
    await edit(ARTWORK);
    const names = [...document.querySelectorAll(".svartz-submissions-properties :is(label, legend, .sv-label, [aria-label='Property name'])")]
      .map((element) => (element instanceof HTMLInputElement ? element.value : element.textContent));
    expect(names).toEqual(["Page type", "Status", "Alliance (required)", "Artists", "Pixels", "Main colour", "Location", "History", "Started", "Other properties", "title", "mood"]);
    await expect.element(input("Page type")).toHaveValue("artwork");
    await expect.element(input("Status")).toHaveValue("griefed");
    await expect.element(input(/^Alliance/)).toHaveValue("The Osu circle");
    await expect.element(input("Started")).toHaveValue("2026-08-01");
  });

  it("changes only the lines of the fields the reader changed", async () => {
    await edit(ARTWORK);
    await input("Status").selectOptions("maintained");
    await input("Pixels").fill("9");
    await page.getByRole("textbox", { name: "mood" }).fill("stormy");

    expect(await saved()).toBe(ARTWORK
      .replace("status: griefed ", "status: maintained ")
      .replace("  - '[[Nobody]]'\r\n", "  - '[[Nobody]]'\r\npixels: 9\r\n")
      .replace("calm", "stormy"));
  });

  it("keeps text as text where the field held null or a number", async () => {
    const note = (...values: string[]) => `---\ntype: conflict\nsides:\n${values.map((value) => `  - side: ${value}\n`).join("")}---\nWar.\n`;
    await edit(note("null", "~", "5"));
    for (const index of [0, 1, 2]) await input(/^Side \(/).nth(index).fill("007");
    expect(await saved()).toBe(note('"007"', '"007"', '"007"'));
  });

  it("takes a cleared field out, and leaves a note nobody changed alone", async () => {
    await edit(ARTWORK);
    await userEvent.click(input("Started"));
    await userEvent.tab();
    await expect.element(page.getByRole("button", { name: "Publish" })).toBeDisabled();
    await page.getByRole("button", { name: "Remove Nobody" }).click();
    await input("Started").fill("");

    expect(await saved()).toBe(ARTWORK.replace("  - '[[Nobody]]'\r\n", "").replace("started: 2026-08-01\r\n", ""));
  });

  it("is one document with Source", async () => {
    await edit(CONFLICT);
    await page.getByRole("radio", { name: "Source" }).click();
    const source = page.getByRole("textbox", { name: "Page source" });
    await expect.element(source).toHaveTextContent("side: Red # first");
    await page.getByText("- side: Red # first").click();
    await userEvent.keyboard("{Home}{ArrowRight>8/}{Shift>}{ArrowRight>3/}{/Shift}Crimson");
    await page.getByRole("radio", { name: "Rich text" }).click();

    await expect.element(input(/^Side \(/).first()).toHaveValue("Crimson");
    expect(await saved()).toBe(CONFLICT.replace("Red", "Crimson"));
  });
});

it("adds nothing to a page whose frontmatter is TOML", async () => {
  markdown = '+++\ntype = "artwork"\ntitle = "Tide"\n+++\n# Tide\n';
  start();
  await page.getByRole("button", { name: "Edit" }).click();
  await input("Page type").selectOptions("Conflict");
  await expect.element(input("Page type")).toHaveValue("artwork");
  await expect.element(page.getByRole("button", { name: "Add property" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Publish" })).toBeDisabled();
});

it("leaves frontmatter it can't read as it is, for Source to put right", async () => {
  const broken = '---\ntype: artwork\nstatus: "griefed\n---\n# Tide\n';
  markdown = broken;
  start();
  await page.getByRole("button", { name: "Edit" }).click();
  await input("Page type").selectOptions("Conflict");

  await expect.element(input("Page type")).toHaveValue("");
  await expect.element(page.getByRole("textbox", { name: "status" })).toHaveValue('"griefed');
  await page.getByRole("radio", { name: "Source" }).click();
  await page.getByText('status: "griefed').click();
  await userEvent.keyboard('{End}"');
  await page.getByRole("radio", { name: "Rich text" }).click();
  await expect.element(input("Status")).toHaveValue("griefed");
  expect(await saved()).toBe(broken.replace('"griefed', '"griefed"'));
});

describe("closing the panel", () => {
  const drafts = () => Object.keys(localStorage).filter((key) => key.includes(":draft:")).map((key) => localStorage.getItem(key));

  it("asks before it discards what a field still held, and then leaves no draft behind", async () => {
    const discard = vi.fn(() => false);
    vi.stubGlobal("confirm", discard);
    await edit(ARTWORK);
    await input("Artists").fill("Newcomer");
    // The first closes the suggestions.
    await userEvent.keyboard("{Escape}{Escape}");
    expect(discard).toHaveBeenCalledOnce();
    await expect.element(page.getByRole("button", { name: "Remove Newcomer" })).toBeVisible();
    await expect.element(input("Artists")).toHaveFocus();

    discard.mockReturnValue(true);
    await input("Artists").fill("Another");
    await userEvent.keyboard("{Escape}{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await new Promise((done) => setTimeout(done, 600));
    expect(drafts()).toEqual([]);
  });

  it("keeps the text of the field the reader was in when they leave the page", async () => {
    await edit(ARTWORK);
    await input("Artists").fill("Newcomer");
    unmount?.();
    unmount = undefined;

    const [kept] = drafts();
    localStorage.clear();
    await new Promise((done) => setTimeout(done, 600));
    expect(drafts()).toEqual([]);
    expect(kept).toContain("[[Newcomer]]");
  });

  it("keeps that text when the tab closes or reloads too", async () => {
    await edit(ARTWORK);
    await input("Artists").fill("Newcomer");
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    expect(drafts().join()).toContain("[[Newcomer]]");
  });
});

describe("a page field", () => {
  it("suggests the pages of its type, and links the one chosen from the keyboard", async () => {
    await edit(ARTWORK);
    await input(/^Alliance/).fill("b");
    await expect.element(suggestions().getByRole("option")).toHaveTextContent("BPS");
    await userEvent.keyboard("{ArrowDown}{Enter}");

    await expect.element(input(/^Alliance/)).toHaveValue("BPS");
    await expect.element(suggestions()).not.toBeInTheDocument();
    expect(await saved()).toBe(ARTWORK.replace("[[Osu|the circle]]", "[[alliances/BPS]]"));
  });

  it("closes its suggestions on Escape, leaving the editor open", async () => {
    await edit(ARTWORK);
    await input(/^Alliance/).fill("o");
    await expect.element(suggestions().getByRole("option")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(suggestions().getByRole("option")).not.toBeInTheDocument();
    await expect.element(input(/^Alliance/)).toBeVisible();
  });

  it("tells pages of one title apart by their folder", async () => {
    await edit(ARTWORK);
    await input("Artists").fill("spring");
    expect(suggestions().getByRole("option").elements().map((option) => option.textContent)).toEqual(["Springfield Top level", "Springfield South"]);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.element(page.getByRole("button", { name: "Remove South/Springfield" })).toBeVisible();
    expect(await saved()).toContain('- "[[South/Springfield]]"');
  });

  it("tells pages of one title in one folder apart by their file", async () => {
    await edit(ARTWORK);
    await input("Artists").fill("harb");
    expect(suggestions().getByRole("option").elements().map((option) => option.textContent)).toEqual(["Harbour Harbour one", "Harbour Harbour two"]);
  });

  it("adds pages to a list, one nobody has written yet too", async () => {
    await edit(ARTWORK);
    await input("Artists").fill("the osu");
    await suggestions().getByRole("option", { name: "The Osu circle" }).click();
    await input("Artists").fill("Newcomer");
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByRole("button", { name: "Remove Newcomer" })).toBeVisible();
    expect(await saved()).toBe(ARTWORK.replace("  - '[[Nobody]]'\r\n", "  - '[[Nobody]]'\r\n  - \"[[Osu]]\"\r\n  - \"[[Newcomer]]\"\r\n"));
  });
});

describe("entries", () => {
  it("change in place, and new ones follow", async () => {
    await edit(CONFLICT);
    await input(/^Side \(/).nth(1).fill("Navy");
    await page.getByRole("button", { name: "Add entry" }).click();
    await expect.element(input(/^Side \(/).nth(2)).toHaveFocus();
    await userEvent.keyboard("Green");
    await input("Joined").nth(2).fill("2026-08-03");
    await input("Allies").nth(0).fill("Mia");
    await userEvent.keyboard("{Enter}");

    expect(await saved()).toBe(CONFLICT
      .replace('["[[Osu]]"]', '["[[Osu]]", "[[Mia]]"]')
      .replace("Blue", "Navy")
      .replace("08-02 }\n", "08-02 }\n  - side: Green\n    joined: 2026-08-03\n"));
  });

  it("are named by their first text or page, as the reader types it", async () => {
    await edit(CONFLICT.replace("  - { side: Blue, joined: 2026-08-02 }", "  - { side: Blue, joined: 2026-08-02 }\n  - joined: 2026-08-04"));
    const names = () => [...document.querySelectorAll(".svartz-submissions-entry > legend")].map((legend) => legend.textContent);
    expect(names()).toEqual(["Red", "Blue", "Entry 3"]);
    await input(/^Side \(/).nth(2).fill("Gold");
    await input(/^Side \(/).nth(0).fill("");
    expect(names()).toEqual(["Entry 1", "Blue", "Gold"]);
    await expect.element(page.getByRole("button", { name: "Remove entry 1" })).toBeVisible();
    await expect.element(page.getByRole("group", { name: "Gold" }).getByRole("button", { name: "Remove entry Gold" })).toBeVisible();
  });

  it("are named by the title of the page their first field links to", async () => {
    await edit("---\ntype: raid\nraids:\n  - { by: \"[[Osu]]\" }\n---\nA raid.\n");
    await expect.element(page.getByRole("group", { name: "The Osu circle" })).toBeVisible();
  });

  it("are saved in the order they show, whichever is filled in first", async () => {
    await edit(CONFLICT);
    await page.getByRole("button", { name: "Add entry" }).click();
    await page.getByRole("button", { name: "Add entry" }).click();
    await input(/^Side \(/).nth(3).fill("Fourth");
    await input(/^Side \(/).nth(2).fill("Third");
    await input("Joined").nth(3).fill("2026-08-04");
    expect(await saved()).toBe(CONFLICT.replace("08-02 }\n", "08-02 }\n  - side: Third\n  - side: Fourth\n    joined: 2026-08-04\n"));
  });

  it("keep a comma in a list written on one line", async () => {
    const line = "---\ntype: conflict\nsides: [{ side: Red }]\n---\nWar.\n";
    await edit(line);
    await page.getByRole("button", { name: "Add entry" }).click();
    // Pasted, it arrives at once.
    await input(/^Side \(/).nth(1).fill("Navy, first");
    expect(await saved()).toBe(line.replace("{ side: Red }", '{ side: Red }, { side: "Navy, first" }'));
  });

  it("keep a comma after a plain value that wasn't a list", async () => {
    const plain = "---\ntype: conflict\nsides: Old\n---\nWar.\n";
    await edit(plain);
    await page.getByRole("button", { name: "Add entry" }).click();
    await input(/^Side \(/).fill("Navy, first");
    expect(await saved()).toBe(plain.replace("Old", '[Old, { side: "Navy, first" }]'));
  });

  it("go when removed, and an empty one is never written", async () => {
    await edit(CONFLICT);
    await page.getByRole("button", { name: "Add entry" }).click();
    await page.getByRole("button", { name: "Remove entry Red" }).click();

    await expect.element(input(/^Side \(/).first()).toHaveValue("Blue");
    expect(await saved()).toBe(CONFLICT.replace('  - side: Red # first\n    allies: ["[[Osu]]"]\n', ""));
  });
});

describe("a required field", () => {
  const missing = "Choose a page, or type its name.";

  it("left blank on a new page holds the save back, and says what to enter", async () => {
    start();
    await page.getByRole("button", { name: "New page" }).click();
    await expect.element(page.getByRole("textbox", { name: "Title" })).toHaveFocus();
    await userEvent.keyboard("Tide");
    await input("Page type").selectOptions("Artwork");
    // Nothing is wrong before the reader has had a chance to fill it in.
    await expect.element(input(/^Alliance/)).not.toHaveAttribute("aria-invalid");
    await publish();

    await expect.element(page.getByRole("alert")).toHaveTextContent(`Alliance: ${missing}`);
    await expect.element(input(/^Alliance/)).toHaveFocus();
    await expect.element(input(/^Alliance/)).toHaveAccessibleDescription(missing);
    expect(sent).not.toHaveBeenCalled();
    await input(/^Alliance/).fill("Osu");
    await expect.element(input(/^Alliance/)).not.toHaveAttribute("aria-invalid");
    expect(await saved()).toBe('---\ntype: artwork\nalliance: "[[Osu]]"\n---\n');
  });

  it("holds the save back once cleared, in Source too", async () => {
    await edit(ARTWORK);
    await input(/^Alliance/).fill("");
    await userEvent.tab();
    await expect.element(page.getByRole("button", { name: "Remove Mia" })).toHaveFocus();
    await expect.element(input(/^Alliance/)).toHaveAccessibleDescription(missing);
    await page.getByRole("radio", { name: "Source" }).click();
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent(`Alliance: ${missing}`);
    expect(sent).not.toHaveBeenCalled();
  });

  it("the page already lacked holds nothing up", async () => {
    const gap = ARTWORK.replace("alliance: '[[Osu|the circle]]'\r\n", "");
    await edit(gap);
    await page.getByRole("textbox", { name: "mood" }).fill("stormy");
    expect(await saved()).toBe(gap.replace("calm", "stormy"));
  });

  it("is asked for in a new entry, not in one that lacked it, even when that one changes", async () => {
    const gap = CONFLICT.replace("side: Blue, ", "");
    await edit(gap);
    await input("Joined").nth(1).fill("2026-08-05");
    await page.getByRole("button", { name: "Add entry" }).click();
    await input("Joined").nth(2).fill("2026-08-06");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Sides, entry 3: Side: Fill this in.");
    await expect.element(input(/^Side \(/).nth(2)).toHaveFocus();
    await userEvent.keyboard("Gold");
    expect(await saved()).toBe(gap.replace("08-02 }\n", "08-05 }\n  - side: Gold\n    joined: 2026-08-06\n"));
  });
});

describe("a gap an entry came with", () => {
  const joined = (day: string) => `  - joined: 2026-08-0${day}\n`;
  const war = (...entries: string[]) => `---\ntype: conflict\nsides:\n${entries.join("")}---\nWar.\n`;

  it("goes with the entry, so a new one in its place is asked for its own", async () => {
    await edit(war("  - side: Red\n", joined("1")));
    await page.getByRole("button", { name: "Remove entry 2" }).click();
    await page.getByRole("button", { name: "Add entry" }).click();
    await input("Joined").nth(1).fill("2026-08-09");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Sides, entry 2: Side: Fill this in.");
    expect(sent).not.toHaveBeenCalled();
  });

  it("stays its own when another entry goes, in the form and in Source", async () => {
    await edit(war("  - side: Red\n", joined("1"), joined("2")));
    await page.getByRole("button", { name: "Remove entry Red" }).click();
    await input("Joined").nth(0).fill("2026-08-05");
    await page.getByRole("radio", { name: "Source" }).click();
    await page.getByText("joined: 2026-08-02").click();
    await userEvent.keyboard("{End}{Backspace}7");
    expect(await saved()).toBe(war(joined("5"), joined("7")));
  });
});

describe("a mistake", () => {
  const WRONG = ARTWORK.replace("2026-08-01", "last summer").replace("griefed", "gone");

  it("shows at a value the page came with, which stays and holds nothing up", async () => {
    await edit(WRONG);
    await expect.element(input("Started")).toHaveValue("last summer");
    await expect.element(input("Started")).toHaveAccessibleDescription("Enter a date, such as 2026-08-01.");
    await expect.element(input("Status")).toHaveValue("gone");
    await expect.element(input("Status")).toHaveAttribute("aria-invalid", "true");
    await page.getByRole("textbox", { name: "mood" }).fill("stormy");

    expect(await saved()).toBe(WRONG.replace("calm", "stormy"));
  });

  it("holds back the reader's own, goes to its field, and sends once it is right", async () => {
    await edit(ARTWORK);
    await input("Main colour").fill("red");
    await publish();

    await expect.element(page.getByRole("alert")).toHaveTextContent("Main colour: Enter a hex colour, such as #ed1c24.");
    await expect.element(input("Main colour")).toHaveFocus();
    await expect.element(input("Main colour")).toHaveAccessibleDescription("Enter a hex colour, such as #ed1c24.");
    expect(sent).not.toHaveBeenCalled();

    await input("Main colour").fill("#ED1C24");
    await expect.element(input("Main colour")).not.toHaveAttribute("aria-invalid");
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(await saved()).toBe(ARTWORK.replace("  - '[[Nobody]]'\r\n", "  - '[[Nobody]]'\r\nink: \"#ED1C24\"\r\n"));
  });

  it("in an entry below a removed one takes the reader to that entry", async () => {
    await edit("---\ntype: conflict\nsides:\n  - side: Red\n  - side: Blue\n    joined: 2026-08-02\n  - side: Gold\n---\n");
    await page.getByRole("group", { name: "Blue" }).getByRole("textbox", { name: /^Side/ }).fill("");
    await page.getByRole("button", { name: "Remove entry Red" }).click();
    await publish();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(input(/^Side \(/).first()).toHaveFocus();
    expect(sent).not.toHaveBeenCalled();
  });

  it("that leaves the properties unreadable holds the save back", async () => {
    await edit(CONFLICT);
    await page.getByRole("radio", { name: "Source" }).click();
    await page.getByText("- side: Red # first").click();
    await userEvent.keyboard("{End}{Enter}joined: soon");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Properties: These can't be read. Check the lines between the two ---.");
    expect(sent).not.toHaveBeenCalled();
  });

  it("in a list doesn't stop a good page from being added", async () => {
    const list = ARTWORK.replace("'[[Nobody]]'", "Nobody");
    await edit(list);
    await expect.element(input("Artists")).toHaveAccessibleDescription(/“Nobody” isn't a link to a page/);
    await input("Artists").fill("Quill");
    await userEvent.keyboard("{Enter}");
    expect(await saved()).toBe(list.replace("  - Nobody\r\n", '  - Nobody\r\n  - "[[Quill]]"\r\n'));
  });

  it("the page had once is the reader's own when they repeat it", async () => {
    await edit(CONFLICT.replace("2026-08-02", "soon"));
    await page.getByRole("radio", { name: "Source" }).click();
    await page.getByText("- side: Red # first").click();
    await userEvent.keyboard("{End}{Enter}  joined: soon");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Joined: Enter a date, such as 2026-08-01.");
    expect(sent).not.toHaveBeenCalled();
  });

  it("is named when it was written in Source, in an entry too", async () => {
    await edit(CONFLICT);
    await page.getByRole("radio", { name: "Source" }).click();
    await page.getByText("joined: 2026-08-02").click();
    await userEvent.keyboard("{End}{ArrowLeft}{ArrowLeft}x");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Sides, Blue: Joined: Enter a date, such as 2026-08-01.");
    expect(sent).not.toHaveBeenCalled();
  });
});

describe("a plugin's input", () => {
  it("falls back to a text input when it can't load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    place = async () => Promise.reject(new Error("offline"));
    await edit(ARTWORK);
    await input("Location").fill("1/2/3");
    expect(await saved()).toContain("where: 1/2/3\r\n");
  });

  it("is told when its value is wrong", async () => {
    await edit(ARTWORK);
    await input("Location").fill("nowhere");
    await expect.element(input("Location")).toHaveAttribute("data-invalid", "true");
  });
});

it("fits a phone, and takes no writing while it sends", async () => {
  await page.viewport(390, 844);
  await edit(CONFLICT.replace("type: conflict", "type: conflict\nnote: x"));
  await page.getByRole("button", { name: "Add entry" }).click();
  const dialog = page.getByRole("dialog").element().getBoundingClientRect();
  for (const element of document.querySelectorAll(".svartz-submissions-properties :is(input, select, button)")) {
    const box = element.getBoundingClientRect();
    expect([box.left >= dialog.left, box.right <= dialog.right]).toEqual([true, true]);
  }
  await input(/^Side \(/).first().fill("Crimson");
  await saved();
  await expect.element(input("Page type")).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Add entry" })).toBeDisabled();
});

it("keeps working on properties when the page types can't load", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  markdown = ARTWORK;
  start(async () => Promise.reject(new Error("offline")));
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("radio", { name: "Rich text" }).click();
  await expect.element(page.getByRole("textbox", { name: "status" })).toBeVisible();
});
