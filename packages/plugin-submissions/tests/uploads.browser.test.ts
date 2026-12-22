/** Files people drop, paste and pick while they write: where each lands in the saved page, and what they see meanwhile. */
import type { FormField, PageForms } from "@svartz/core";
import type { MediaUploads, SendOptions, Uploads } from "@svartz/plugin-media/browser";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/browser.css";
import { mount } from "../src/browser";
import { altFor } from "../src/uploads";

const OPTIONS = { endpoint: "/wiki/_svartz/submissions", pages: ["/wiki/tide/"], folders: ["", "Artworks"] };
const reference = (digit: string, extension = "png") => `media:${digit.repeat(64)}.${extension}#40x30`;
/** One transparent pixel, which stands in for every stored picture. */
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** A file the page sent, which the test answers. */
interface Sending {
  readonly file: File;
  readonly options: SendOptions;
  arrive(reference: string): void;
  fail(message: string, retry: boolean): void;
}
let sendings: Sending[] = [];
const sending = async (name: string) => vi.waitFor(() => {
  const found = sendings.findLast(({ file }) => file.name === name);
  if (!found) throw new Error(`${name} wasn't sent`);
  return found;
});
const ALL = { image: ["image/png", "image/jpeg"], file: ["application/pdf"] };
const media = (types: Uploads["types"] = ALL): MediaUploads => ({
  uploads: async () => ({
    types,
    send: (file, options = {}) => new Promise((resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")));
      sendings.push({
        file, options,
        arrive: (stored) => resolve({ reference: stored } as Awaited<ReturnType<Uploads["send"]>>),
        fail: (message, retry) => reject(Object.assign(new Error(message), { retry })),
      });
    }),
  }),
});

const LINK = /^\[\[[^\][|#]+\]\]$/;
const field = (name: string, label: string, input: FormField["input"], more: Partial<FormField> = {}): FormField => ({ name, label, required: false, input, problem: () => undefined, ...more });
const TYPES: Record<string, readonly FormField[]> = {
  artwork: [field("name", "Name", { type: "text" }), field("image", "Image", { type: "image" }, { required: true })],
  war: [field("sides", "Sides", { type: "records", fields: [field("side", "Side", { type: "text" }), field("flag", "Flag", { type: "image" })] })],
  atlas: [field("regions", "Regions", { type: "records", fields: [
    field("region", "Region", { type: "text" }),
    field("spots", "Spots", { type: "records", fields: [field("spot", "Spot", { type: "text" }), field("photo", "Photo", { type: "image" })] }),
  ] })],
  plain: [field("by", "By", { type: "page", several: false }, { problem: (raw) => (LINK.test(String(raw)) ? undefined : "no") })],
};
const FORMS: PageForms = { types: Object.keys(TYPES).map((name) => ({ name, label: name })), fields: ({ type }) => TYPES[String(type)] };

const NOTE = "---\r\ntitle: Tide\r\n---\r\n# Tide\r\n\r\nA wave.\r\n";
let unmount: (() => void) | void;
let markdown = NOTE;
const sent = vi.fn<(body: { markdown: string }) => void>();

beforeEach(() => {
  sendings = [];
  document.body.innerHTML = '<nav data-svartz-region="site-actions"></nav><span data-svartz-region="page-actions"></span>';
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/source/")) return Response.json({ markdown, sha: "0", destination: "commit" });
    if (url.includes("/links/")) return Response.json({ notes: [], linkResolution: "shallowest", mountPath: "/wiki", tagsRoute: "tags", attachments: [] });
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

type Mode = "Rich text" | "Live Preview" | "Source";
async function edit(note: string, mode: Mode, { plugin = media() as MediaUploads | null, forms = undefined as PageForms | undefined, offered = true } = {}) {
  markdown = note;
  unmount = mount("/wiki/tide/", OPTIONS, {
    base: "", ...forms && { pageForms: async () => forms },
    provided: async <Provided>(id: string) => (id === "media" ? plugin ?? undefined : undefined) as Provided | undefined,
  });
  await page.getByRole("button", { name: "Edit" }).click();
  await show(mode);
  // Uploads are offered once the site has answered, which the editor doesn't wait for.
  if (plugin && offered) await expect.element(page.getByRole("button", { name: /^Add images/ })).toBeVisible();
}
const show = async (mode: Mode) => {
  await page.getByRole("radio", { name: mode }).click();
  if (mode === "Rich text") await expect.element(page.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
};
const publish = () => page.getByRole("button", { name: "Publish" }).click();
async function saved() {
  await publish();
  await expect.element(page.getByRole("link", { name: "View commit" })).toBeVisible();
  return sent.mock.lastCall![0].markdown;
}

const picture = (name = "sunset.png") => new File(["picture"], name, { type: "image/png" });
const carrying = (files: readonly File[], text = "") => {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  if (text) transfer.setData("text/plain", text);
  return transfer;
};
const paste = (target: Element, files: readonly File[], text?: string) =>
  target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: carrying(files, text), bubbles: true, cancelable: true }));
/** Drop `files` on `target`, at its end. Answers whether the page kept the browser from opening them. */
const drop = (target: Element, files: readonly File[], text?: string) => {
  const { right, top, height } = target.getBoundingClientRect();
  const at = { clientX: right - 1, clientY: top + height / 2, bubbles: true, cancelable: true, dataTransfer: carrying(files, text) };
  // A browser opens the file itself, and sends no drop, unless the page said it takes the drag.
  return !target.dispatchEvent(new DragEvent("dragover", at)) && !target.dispatchEvent(new DragEvent("drop", at));
};
/** Pick `files` with `button`, and answer the types it asks for. The system's own dialog, which a test can't use, stays shut. */
const pick = async (button: string | RegExp, files: File[]) => {
  const open = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  await page.getByRole("button", { name: button }).click();
  const chooser = open.mock.contexts[0] as HTMLInputElement;
  open.mockRestore();
  await userEvent.upload(chooser, files);
  return chooser.accept;
};
const editor = () => page.getByRole("textbox", { name: "Page source" });
const line = (text: string) => [...document.querySelectorAll(".cm-line")].find((each) => each.textContent!.includes(text))!;
/** The cursor at the end of the first line that says `text`. */
const cursorAfter = async (text: string) => {
  await vi.waitFor(() => expect(line(text)).toBeDefined());
  const { width, height } = line(text).getBoundingClientRect();
  // Beside its text: a waiting file can fill the rows above it.
  await page.elementLocator(line(text)).click({ position: { x: width - 2, y: height - 4 } });
  await userEvent.keyboard("{End}");
};
const row = (name: string) => page.getByRole("group", { name: `Upload of ${name}` });

describe.each(["Rich text", "Live Preview", "Source"] as const)("in %s, a picture", (mode) => {
  it.each([
    ["dropped lands where it was dropped", async () => { drop(line("A wave."), [picture()]); }],
    ["pasted lands at the cursor", async () => { await cursorAfter("A wave."); paste(editor().element(), [picture()]); }],
    ["picked lands at the cursor", async () => { await cursorAfter("A wave."); await pick("Add images or files", [picture()]); }],
  ])("%s, and no other byte changes", async (_way, add) => {
    await edit(NOTE, mode);
    await expect.element(page.getByText("A wave.")).toBeVisible();
    await add();
    await expect.element(row("sunset.png")).toHaveTextContent("Uploading sunset.png");
    (await sending("sunset.png")).arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(NOTE.replace("A wave.", `A wave.![sunset](${reference("a")})`));
  });

  it("stays put while its writer types on, and moves to another mode with them", async () => {
    await edit(NOTE, mode);
    await cursorAfter("A wave.");
    paste(editor().element(), [picture()]);
    await userEvent.keyboard(" And another.");
    await show(mode === "Source" ? "Rich text" : "Source");
    const { options, arrive } = await sending("sunset.png");
    options.onprogress!(0.426);
    await expect.element(row("sunset.png")).toHaveTextContent("Uploading sunset.png42%");
    await expect.element(page.getByRole("progressbar", { name: "Uploading sunset.png" })).toHaveValue(0.426);
    arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(NOTE.replace("A wave.", `A wave.![sunset](${reference("a")}) And another.`));
  });
});

describe("files", () => {
  it("dropped together keep their order, whichever arrives first, each on a line", async () => {
    await edit(NOTE.replace("A wave.", "> A wave.").replaceAll("\r\n", "\n"), "Source");
    await cursorAfter("A wave.");
    paste(editor().element(), [picture("one.png"), picture("two.png"), new File(["%PDF"], "the_plan.pdf", { type: "application/pdf" })]);
    (await sending("two.png")).arrive(reference("b"));
    await expect.element(row("two.png")).not.toBeInTheDocument();
    (await sending("the_plan.pdf")).arrive(`media:${"c".repeat(64)}.pdf`);
    await expect.element(row("the_plan.pdf")).not.toBeInTheDocument();
    (await sending("one.png")).arrive(reference("a"));
    await expect.element(row("one.png")).not.toBeInTheDocument();
    expect(await saved()).toContain(`> A wave.![one](${reference("a")})\n> ![two](${reference("b")})\n> ![the_plan.pdf](media:${"c".repeat(64)}.pdf)\n`);
  });

  it("added above the frontmatter, where the cursor starts in Source, go under it in their order", async () => {
    await edit(NOTE.replace("# Tide", "Tide"), "Source");
    await pick("Add images or files", [picture("one.png"), picture("two.png"), picture("three.png")]);
    for (const [name, digit] of [["two.png", "b"], ["three.png", "c"], ["one.png", "a"]] as const) {
      (await sending(name)).arrive(reference(digit));
      await expect.element(row(name)).not.toBeInTheDocument();
    }
    expect((await saved()).split("\r\n").filter(Boolean)).toEqual(["---", "title: Tide", "---", `![one](${reference("a")})`, `![two](${reference("b")})`, `![three](${reference("c")})`, "Tide", "A wave."]);
  });

  it("added in a heading, where the cursor starts, go under it in their order", async () => {
    await edit(NOTE, "Rich text");
    await pick("Add images or files", [picture("one.png"), picture("two.png"), picture("three.png")]);
    for (const [name, digit] of [["two.png", "b"], ["three.png", "c"], ["one.png", "a"]] as const) {
      (await sending(name)).arrive(reference(digit));
      await expect.element(row(name)).not.toBeInTheDocument();
    }
    const lines = (await saved()).split("\r\n");
    expect(lines.filter(Boolean)).toEqual(["---", "title: Tide", "---", "# Tide", `![one](${reference("a")})`, `![two](${reference("b")})`, `![three](${reference("c")})`, "A wave."]);
    expect(lines.slice(3, 6)).toEqual(["# Tide", "", `![one](${reference("a")})`]);
  });

  it.each([
    ["sunset_over-the bay.JPG", "sunset over the bay"], ["IMG_2041.jpg", ""], ["image.png", ""], ["Screenshot 2026-12-22 at 10.01.png", ""],
    ["20261222_101500.jpg", ""], ["3f2b8c1e-77aa-4d1e-9b0c-aa10bb20cc30.png", ""], ["imagine [a|b].png", "imagine a b"], ["Badge.png", "Badge"],
  ])("called %s are described as “%s”", (name, alt) => expect(altFor(name, "image")).toBe(alt));

  it("come after the text of a paste that brings both, and a copied file counts as the file", async () => {
    await edit(NOTE, "Source");
    await cursorAfter("A wave.");
    paste(editor().element(), [picture()], "Cells from a sheet");
    await expect.element(page.getByText("A wave.Cells from a sheet")).toBeVisible();
    expect(sendings).toEqual([]);
    paste(editor().element(), [picture()], "sunset.png");
    await expect.element(row("sunset.png")).toBeVisible();
  });

  it("dropped with their path as text, as Linux file managers do, count as the file", async () => {
    await edit(NOTE, "Source");
    drop(line("A wave."), [picture("my sunset.png")], "file:///home/ada/my%20sunset.png");
    await expect.element(row("my sunset.png")).toBeVisible();
  });

  it("dropped while the page is being saved don't open in its place", async () => {
    await edit(NOTE, "Source");
    await cursorAfter("A wave.");
    await userEvent.keyboard("!");
    const answered = fetch;
    let answer = () => {};
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => new Promise((resolve) => (answer = () => resolve(answered(url, init)))));
    await publish();
    await expect.element(page.getByRole("button", { name: "Publishing…" })).toBeVisible();
    expect(drop(line("A wave."), [picture()])).toBe(true);
    answer();
    await expect.element(page.getByRole("link", { name: "View commit" })).toBeVisible();
    expect(sendings).toEqual([]);
  });

  it("dropped beside the page's text don't open in place of the editor", async () => {
    await edit(NOTE, "Rich text");
    expect(drop(page.getByRole("heading", { name: "Edit page" }).element(), [picture()])).toBe(true);
    expect(drop(page.getByText("Properties", { exact: true }).element(), [picture()])).toBe(true);
    expect(sendings).toEqual([]);
  });

  it("aren't asked for on a site without uploads, or from a reader who may send none", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const plugin of [null, { uploads: async () => undefined }, { uploads: async () => Promise.reject(new Error("offline")) }]) {
      await edit("---\r\ntype: artwork\r\nimage: https://example.com/a.png\r\n---\r\nText\r\n", "Rich text", { plugin, forms: FORMS, offered: false });
      await expect.element(page.getByRole("textbox", { name: /^Image/ })).toHaveValue("https://example.com/a.png");
      expect(document.querySelectorAll('[aria-label^="Add images"], [aria-label^="Replace image"], [aria-label^="Choose image"]')).toHaveLength(0);
      await show("Source");
      await expect.element(page.getByText("Text", { exact: true })).toBeVisible();
      expect(page.getByRole("button", { name: /^Add images/ }).elements()).toEqual([]);
      unmount!();
    }
    error.mockRestore();
  });

  it.each(["Rich text", "Live Preview"] as const)("are taken in %s as soon as a slow site says so, and never hold the editor up", async (mode) => {
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const slow: MediaUploads = { uploads: async () => (await answered, media().uploads()) };
    await edit("---\r\ntype: artwork\r\n---\r\nText\r\n", mode, { plugin: slow, forms: FORMS, offered: false });
    const writing = mode === "Rich text" ? page.getByRole("textbox", { name: "Name" }) : page.getByText("Text", { exact: true });
    await writing.click();
    await userEvent.keyboard("{End}Ti");
    expect(page.getByRole("button", { name: /^Add images|^Choose image/ }).elements()).toEqual([]);
    answer();
    await expect.element(page.getByRole("button", { name: /^Add images/ })).toBeVisible();
    // Whoever was writing goes on where they were.
    await userEvent.keyboard("de");
    if (mode === "Rich text") {
      await pick("Choose image: Image", [picture()]);
      (await sending("sunset.png")).arrive(reference("a"));
      await expect.element(page.getByRole("button", { name: "Replace image: Image" })).toBeVisible();
    }
    expect(await saved()).toBe(mode === "Rich text" ? `---\r\ntype: artwork\r\nname: Tide\r\nimage: ${reference("a")}\r\n---\r\nText\r\n` : "---\r\ntype: artwork\r\n---\r\nTextTide\r\n");
  });

  it("a reader may only send pictures of are asked for as pictures", async () => {
    await edit(NOTE, "Source", { plugin: media({ image: ["image/png", "image/jpeg"] }) });
    expect(await pick("Add images", [picture()])).toBe("image/png,image/jpeg");
  });
});

describe("a file that doesn't arrive", () => {
  it("is sent again from its own row, without being picked again", async () => {
    await edit(NOTE, "Rich text");
    await cursorAfter("A wave.");
    paste(editor().element(), [picture()]);
    (await sending("sunset.png")).fail("Couldn't reach the site. Check your connection and try again.", true);
    await expect.element(row("sunset.png")).toHaveTextContent("sunset.png didn't upload. Couldn't reach the site.");
    await userEvent.keyboard(" Still writing.");
    await row("sunset.png").getByRole("button", { name: "Try again" }).click();
    await expect.element(row("sunset.png").getByRole("button", { name: "Cancel" })).toHaveFocus();
    const again = await sending("sunset.png");
    expect(sendings).toHaveLength(2);
    again.arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    await expect.element(editor()).toHaveFocus();
    expect(await saved()).toBe(NOTE.replace("A wave.", `A wave.![sunset](${reference("a")}) Still writing.`));
  });

  it("offers no second try when the site won't take it, and leaves the text as it was", async () => {
    await edit(NOTE, "Source");
    await cursorAfter("A wave.");
    paste(editor().element(), [picture()]);
    (await sending("sunset.png")).fail("Your account can upload images of up to 10 MB. This one is 14 MB.", false);
    await expect.element(row("sunset.png")).toHaveTextContent("up to 10 MB");
    expect(row("sunset.png").getByRole("button").elements().map(({ textContent }) => textContent)).toEqual(["Remove"]);
    await userEvent.keyboard("!");
    await row("sunset.png").getByRole("button", { name: "Remove" }).click();
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(NOTE.replace("A wave.", "A wave.!"));
  });

  it("holds the save back until it is there, or gone", async () => {
    await edit(NOTE, "Source");
    await cursorAfter("A wave.");
    await userEvent.keyboard("!");
    paste(editor().element(), [picture()]);
    const upload = await sending("sunset.png");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("sunset.png is still uploading. Wait for it, or cancel it.");
    await expect.element(row("sunset.png").getByRole("button", { name: "Cancel" })).toHaveFocus();
    upload.fail("Couldn't reach the site.", true);
    await expect.element(row("sunset.png").getByRole("button", { name: "Try again" })).toHaveFocus();
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("sunset.png didn't upload. Try again, or remove it.");
    await row("sunset.png").getByRole("button", { name: "Remove" }).click();
    expect(page.getByRole("alert").elements()).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    expect(await saved()).toBe(NOTE.replace("A wave.", "A wave.!"));
  });

  it("is asked about before the panel closes, and stops with it", async () => {
    await edit(NOTE, "Source");
    paste(editor().element(), [picture()]);
    const { options } = await sending("sunset.png");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await page.getByRole("button", { name: "Close editor" }).click();
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockReturnValue(true);
    await page.getByRole("button", { name: "Close editor" }).click();
    expect(options.signal!.aborted).toBe(true);
    confirm.mockRestore();
  });
});

describe("a picture added in the frontmatter", () => {
  const typed = "---\r\ntype: artwork\r\nimage:\r\nname: Tide\r\n---\r\n\r\nText\r\n";
  it.each([
    ["beside the name of a field for one goes in the field", typed, "image:", typed.replace("image:", `image: ${reference("a")}`)],
    ["beside the name of any other field goes under it", typed.replace("name: Tide", "name:"), "name:", typed.replace("name: Tide", "name:").replace("---\r\n\r\nText", `---\r\n![sunset](${reference("a")})\r\n\r\nText`)],
    ["anywhere else goes under it", typed, "name: Tide", typed.replace("---\r\n\r\nText", `---\r\n![sunset](${reference("a")})\r\n\r\nText`)],
    ["beside a name whose value is a list below it goes under it all", "---\r\ntags:\r\n  - murals\r\n---\r\nText\r\n", "tags:", `---\r\ntags:\r\n  - murals\r\n---\r\n![sunset](${reference("a")})\r\n\r\nText\r\n`],
    ["beside a name whose list isn't indented goes under it all", "---\r\ntags:\r\n# for search\r\n- murals\r\n---\r\nText\r\n", "tags:", `---\r\ntags:\r\n# for search\r\n- murals\r\n---\r\n![sunset](${reference("a")})\r\n\r\nText\r\n`],
    ["beside a picture's name in an entry goes in the entry", "---\r\ntype: war\r\nsides:\r\n  - flag:\r\n    side: Red\r\n  - side: Blue\r\n---\r\nText\r\n", "- flag:", `---\r\ntype: war\r\nsides:\r\n  - flag: ${reference("a")}\r\n    side: Red\r\n  - side: Blue\r\n---\r\nText\r\n`],
    ["written as TOML goes under it", '+++\r\ntitle = "Tide"\r\n+++\r\nText\r\n', "title", `+++\r\ntitle = "Tide"\r\n+++\r\n![sunset](${reference("a")})\r\n\r\nText\r\n`],
    ["written as TOML, with no text yet, goes under it", '+++\r\ntitle = "Tide"\r\n+++', "title", `+++\r\ntitle = "Tide"\r\n+++\r\n![sunset](${reference("a")})`],
    ["of a page that is only frontmatter goes under it", "---\r\ntitle: Tide\r\n---", "title: Tide", `---\r\ntitle: Tide\r\n---\r\n![sunset](${reference("a")})`],
  ])("%s", async (_case, note, at, result) => {
    await edit(note, "Source", { forms: FORMS });
    await cursorAfter(at);
    paste(editor().element(), [picture()]);
    (await sending("sunset.png")).arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(result);
  });
});

describe("a picture on its way to a field", () => {
  it.each([
    ["a picture goes there", reference("a", "avif"), `---\r\ntype: artwork\r\nimage: ${reference("a", "avif")}\r\n---\r\nText\r\n`],
    ["anything else goes in the text", `media:${"a".repeat(64)}.pdf`, `---\r\ntype: artwork\r\nimage:\r\n---\r\n![upload](media:${"a".repeat(64)}.pdf)\r\n\r\nText\r\n`],
  ])("is known by what the site found when the browser can't name its type: %s", async (_case, stored, result) => {
    await edit("---\r\ntype: artwork\r\nimage:\r\n---\r\nText\r\n", "Source", { forms: FORMS });
    await cursorAfter("image:");
    paste(editor().element(), [new File(["bytes"], "upload")]);
    (await sending("upload")).arrive(stored);
    await expect.element(row("upload")).not.toBeInTheDocument();
    expect(await saved()).toBe(result);
  });

  it("gives the form its field back when it turns out not to be a picture", async () => {
    await edit("---\r\ntype: artwork\r\nimage:\r\n---\r\nText\r\n", "Source", { forms: FORMS });
    await cursorAfter("image:");
    paste(editor().element(), [new File(["bytes"], "upload")]);
    const { arrive } = await sending("upload");
    await show("Rich text");
    await expect.poll(() => document.querySelector(".svartz-submissions-image")?.contains(row("upload").element())).toBe(true);
    await row("upload").getByRole("button", { name: "Cancel" }).element().focus();
    arrive(`media:${"a".repeat(64)}.pdf`);
    await expect.element(row("upload")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Choose image: Image" })).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: /^Image/ })).toHaveFocus();
    expect(await saved()).toBe(`---\r\ntype: artwork\r\nimage:\r\n---\r\n![upload](media:${"a".repeat(64)}.pdf)\r\n\r\nText\r\n`);
  });

  it.each(["Source", "the form"])("from %s is offered for another place once the page's type has no such field", async (from) => {
    const note = "---\r\ntype: artwork\r\nimage:\r\n---\r\nText\r\n";
    await edit(note, from === "Source" ? "Source" : "Rich text", { forms: FORMS });
    if (from === "Source") {
      await cursorAfter("image:");
      paste(editor().element(), [picture()]);
    } else {
      paste(page.getByRole("textbox", { name: /^Image/ }).element(), [picture()]);
      await show("Source");
    }
    const { arrive } = await sending("sunset.png");
    await cursorAfter("type: artwork");
    await userEvent.keyboard("{Shift>}{Home}{/Shift}type: plain");
    arrive(reference("a"));
    await expect.element(row("sunset.png")).toHaveTextContent("sunset.png is uploaded, but the field it was for is gone.");
    await row("sunset.png").getByRole("button", { name: "Remove" }).click();
    expect(await saved()).toBe(note.replace("artwork", "plain"));
  });
});

describe("the form's picture", () => {
  const ARTWORK = "---\r\ntype: artwork\r\nname: Tide # its name\r\n---\r\nText\r\n";
  const image = () => document.querySelector(".svartz-submissions-image")!;
  const open = (note = ARTWORK) => edit(note, "Rich text", { forms: FORMS });

  it.each([
    ["dropped", async () => { expect(drop(image(), [picture()])).toBe(true); }],
    ["pasted", async () => { paste(page.getByRole("textbox", { name: /^Image/ }).element(), [picture()]); }],
    ["picked", async () => { expect(await pick("Choose image: Image", [picture()])).toBe("image/png,image/jpeg"); }],
  ])("%s goes in its field and shows there", async (_way, add) => {
    await open();
    await expect.element(page.getByRole("textbox", { name: /^Image/ })).toBeVisible();
    await add();
    await expect.element(row("sunset.png")).toBeVisible();
    const { options, arrive } = await sending("sunset.png");
    expect(options.only).toBe("image");
    arrive(reference("a"));
    await expect.element(page.getByRole("button", { name: "Replace image: Image" })).toBeVisible();
    const shown = image().querySelector("img")!;
    expect([shown.getAttribute("src"), shown.width > 0, shown.getAttribute("width")]).toEqual([`/wiki/_svartz/media/${"a".repeat(64)}.png/`, expect.any(Boolean), "40"]);
    expect(await saved()).toBe(ARTWORK.replace("# its name", `# its name\r\nimage: ${reference("a")}`));
  });

  it("is replaced or removed with its buttons, and a web address still works", async () => {
    const held = ARTWORK.replace("# its name", `# its name\r\nimage: ${reference("a")} # the mural`);
    await open(held);
    await pick("Replace image: Image", [picture("new.png")]);
    (await sending("new.png")).arrive(reference("b"));
    await expect.poll(() => image().querySelector("img")!.getAttribute("src")).toContain("b".repeat(64));
    await page.getByRole("button", { name: "Remove image: Image" }).click();
    await expect.element(page.getByRole("textbox", { name: /^Image/ })).toHaveFocus();
    await page.getByRole("textbox", { name: /^Image/ }).fill("https://example.com/tide.png");
    await userEvent.tab();
    expect(image().querySelector("img")!.getAttribute("src")).toBe("https://example.com/tide.png");
    expect(await saved()).toBe(held.replace(reference("a"), "https://example.com/tide.png"));
  });

  it("isn't missed while it is on its way, and is once it is gone", async () => {
    await open(ARTWORK.replace("name: Tide", "image: https://example.com/a.png\r\nname: Tide"));
    await page.getByRole("textbox", { name: /^Image/ }).fill("");
    await userEvent.tab();
    await expect.element(page.getByText("Add an image.")).toBeVisible();
    paste(page.getByRole("textbox", { name: /^Image/ }).element(), [picture()]);
    await expect.element(row("sunset.png")).toBeVisible();
    await expect.element(page.getByText("Add an image.")).not.toBeInTheDocument();
    await row("sunset.png").getByRole("button", { name: "Cancel" }).click();
    await expect.element(page.getByText("Add an image.")).toBeVisible();
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Image: Add an image.");
    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps going when the form gives way to another mode, and is back in it afterwards", async () => {
    await open();
    paste(page.getByRole("textbox", { name: /^Image/ }).element(), [picture()]);
    const { arrive } = await sending("sunset.png");
    await show("Source");
    await expect.element(row("sunset.png")).toBeVisible();
    await show("Rich text");
    await expect.poll(() => image().contains(row("sunset.png").element())).toBe(true);
    await show("Source");
    arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(ARTWORK.replace("# its name", `# its name\r\nimage: ${reference("a")}`));
  });

  const WAR = "---\r\ntype: war\r\nsides:\r\n  - side: Red\r\n  - side: Blue\r\n---\r\nText\r\n";
  const flagOf = (side: string) => page.getByRole("group", { name: side, exact: true }).getByLabelText("Flag", { exact: true });
  it("finds its entry again after others above it went, in the form and in Source", async () => {
    await open(WAR);
    paste(flagOf("Blue").element(), [picture()]);
    const { arrive } = await sending("sunset.png");
    await page.getByRole("button", { name: "Remove entry Red" }).click();
    await show("Source");
    await page.getByText("- side: Blue").click();
    await userEvent.keyboard("{Home}- side: Green{Enter}");
    arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(`---\r\ntype: war\r\nsides:\r\n  - side: Green\r\n  - side: Blue\r\n    flag: ${reference("a")}\r\n---\r\nText\r\n`);
  });

  it("waits when the page's properties can't be read as it arrives", async () => {
    await open("---\r\ntype: artwork\r\nmood: { calm: 1 }\r\n---\r\nText\r\n");
    paste(page.getByRole("textbox", { name: /^Image/ }).element(), [picture()]);
    const { arrive } = await sending("sunset.png");
    await page.getByRole("textbox", { name: "mood" }).fill("{ calm: ");
    arrive(reference("a"));
    await expect.element(row("sunset.png")).toHaveTextContent("sunset.png isn't on the page yet. The page's properties can't be read.");
    await page.getByRole("textbox", { name: "mood" }).fill("{ wild: 1 }");
    await row("sunset.png").getByRole("button", { name: "Try again" }).click();
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    // The site has it already.
    expect(sendings).toHaveLength(1);
    expect(await saved()).toBe(`---\r\ntype: artwork\r\nimage: ${reference("a")}\r\nmood: { wild: 1 }\r\n---\r\nText\r\n`);
  });

  it("follows its entry inside another one that moved, in Source", async () => {
    await open("---\r\ntype: atlas\r\nregions:\r\n  - region: North\r\n  - region: South\r\n    spots:\r\n      - spot: Pier\r\n---\r\nText\r\n");
    paste(page.getByRole("group", { name: "Pier", exact: true }).getByLabelText("Photo", { exact: true }).element(), [picture()]);
    const { arrive } = await sending("sunset.png");
    await show("Source");
    await page.getByText("- region: North").click();
    await userEvent.keyboard("{Home}{Shift>}{ArrowDown}{/Shift}{Delete}");
    arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(`---\r\ntype: atlas\r\nregions:\r\n  - region: South\r\n    spots:\r\n      - spot: Pier\r\n        photo: ${reference("a")}\r\n---\r\nText\r\n`);
  });

  it("for a new entry comes back with that entry from another mode", async () => {
    await open(WAR);
    await page.getByRole("button", { name: "Add entry" }).click();
    paste(flagOf("Entry 3").element(), [picture()]);
    const { arrive, options } = await sending("sunset.png");
    await show("Source");
    await expect.element(row("sunset.png")).toBeVisible();
    await show("Rich text");
    await expect.element(page.getByRole("group", { name: "Entry 3", exact: true }).getByRole("group", { name: "Upload of sunset.png" })).toBeVisible();
    expect(options.signal!.aborted).toBe(false);
    arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(WAR.replace("Blue\r\n", `Blue\r\n  - flag: ${reference("a")}\r\n`));
  });

  it.each(["Source", "Rich text"] as const)("never takes the place of what someone wrote since, and is offered instead of it in %s", async (mode) => {
    const held = ARTWORK.replace("# its name", "# its name\r\nimage: old.png # the mural");
    await open(held);
    paste(page.getByRole("textbox", { name: /^Image/ }).element(), [picture()]);
    const { arrive } = await sending("sunset.png");
    await show("Source");
    await page.getByText("old.png").dblClick();
    await cursorAfter("image: old.png");
    await userEvent.keyboard("{Home}{Shift>}{End}{/Shift}image: new.png");
    await show(mode);
    arrive(reference("a"));
    await expect.element(row("sunset.png")).toHaveTextContent("sunset.png is uploaded, but its field now says new.png.");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("sunset.png isn't on the page. Use it, or remove it.");
    const kept = held.replace("old.png # the mural", "new.png");
    if (mode === "Source") {
      await row("sunset.png").getByRole("button", { name: "Use this image" }).click();
      await expect.element(row("sunset.png")).not.toBeInTheDocument();
      return expect(await saved()).toBe(kept.replace("new.png", reference("a")));
    }
    await row("sunset.png").getByRole("button", { name: "Remove" }).click();
    await expect.element(page.getByRole("textbox", { name: /^Image/ })).toHaveValue("new.png");
    expect(await saved()).toBe(kept);
  });

  it("is offered for another place when its entry is deleted", async () => {
    await open(WAR);
    paste(flagOf("Blue").element(), [picture()]);
    const { arrive } = await sending("sunset.png");
    await show("Source");
    await cursorAfter("- side: Blue");
    await userEvent.keyboard("{Shift>}{Home}{/Shift}{Backspace}{Backspace}{Backspace}");
    arrive(reference("a"));
    await expect.element(row("sunset.png")).toHaveTextContent("sunset.png is uploaded, but the field it was for is gone.");
    await publish();
    await expect.element(page.getByRole("alert")).toHaveTextContent("sunset.png isn't on the page. Insert it, or remove it.");
    await cursorAfter("Text");
    await row("sunset.png").getByRole("button", { name: "Insert at cursor" }).click();
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(WAR.replace("  - side: Blue\r\n", "").replace("Text", `Text![sunset](${reference("a")})`));
  });

  it("stays in sight when the page gets a type without its field", async () => {
    await open();
    paste(page.getByRole("textbox", { name: /^Image/ }).element(), [picture()]);
    const { arrive, options } = await sending("sunset.png");
    await page.getByLabelText("Page type", { exact: true }).selectOptions("plain");
    await expect.element(page.getByLabelText("By", { exact: true })).toBeVisible();
    await expect.element(row("sunset.png")).toBeVisible();
    expect(options.signal!.aborted).toBe(false);
    arrive(reference("a"));
    await expect.element(row("sunset.png").getByRole("button", { name: "Insert at cursor" })).toBeVisible();
  });

  it("goes with the entry it was for", async () => {
    await open(WAR);
    paste(flagOf("Blue").element(), [picture()]);
    const { options } = await sending("sunset.png");
    await page.getByRole("button", { name: "Remove entry Blue" }).click();
    await vi.waitFor(() => expect(options.signal!.aborted).toBe(true));
    expect(await saved()).toBe(WAR.replace("  - side: Blue\r\n", ""));
  });

  it("can start a new entry", async () => {
    await open(WAR);
    await page.getByRole("button", { name: "Add entry" }).click();
    paste(flagOf("Entry 3").element(), [picture()]);
    (await sending("sunset.png")).arrive(reference("a"));
    await expect.element(row("sunset.png")).not.toBeInTheDocument();
    expect(await saved()).toBe(WAR.replace("Blue\r\n", `Blue\r\n  - flag: ${reference("a")}\r\n`));
  });
});
