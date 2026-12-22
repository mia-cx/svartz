import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { renderPreview } from "@svartz/plugins/preview";
import { beforeAll, expect, it } from "vitest";
import { importWiki } from "../src/index";
import { smallWiki } from "./wiki";

const link = (href: string, label: string) => `<a rel="mw:WikiLink" href="${href}">${label}</a>`;
const redLink = (title: string) =>
  `<a rel="mw:WikiLink" href="./${title}?action=edit&amp;redlink=1" class="new">${title}</a>`;
const file = (name: string, width: number, extra = "") =>
  `<a href="./File:${name}" class="mw-file-description"><img src="//files.example/${name}" width="${width}" ${extra}></a>`;
const reference = (id: string, name?: string) =>
  `<sup typeof="mw:Extension/ref" data-mw='${JSON.stringify({ name: "ref", attrs: name ? { name } : {} })}'><a href="./X#cite_note-${id}">[${id}]</a></sup>`;
const references = (...notes: [id: string, text: string][]) =>
  `<div class="mw-references-wrap" typeof="mw:Extension/references"><ol>${notes.map(([id, text]) =>
    `<li id="cite_note-${id}"><span class="mw-cite-backlink">↑</span> <span class="reference-text">${text}</span></li>`).join("")}</ol></div>`;
const infobox = (parameters: Record<string, string>) =>
  `<p typeof="mw:Extension/infobox mw:Transclusion" about="#mwt1" data-mw='${JSON.stringify({ parts: [{ template: {
    target: { wt: "Box", href: "./Template:Box" },
    params: Object.fromEntries(Object.entries(parameters).map(([key, wt]) => [key, { wt }])),
  } }] })}'></p><aside class="portable-infobox" about="#mwt1"><h2 class="pi-title">Box</h2></aside>`;

/** Each case is one article, and the Markdown it becomes. */
const CASES: Record<string, { html: string; markdown: string }> = {
  "headings under a first-level one move down, since the page's title is one": {
    html: "<section><h1>Top</h1><section><h2>Under</h2></section></section>",
    markdown: "## Top\n\n### Under\n",
  },
  "nested lists": {
    html: "<ul><li>One<ol><li>First</li></ol></li><li>Two</li></ul>",
    markdown: "- One\n  1. First\n- Two\n",
  },
  "links follow redirects, and find a title in another casing": {
    html: `<p>${link("./Old_name", "old")}, ${link("./target", "target")}, <b>${link("./Target#Some_part", "part")}</b>, ${redLink("Nobody")}</p>`,
    markdown: "[[Target|old]], [[Target|target]], **[[Target#Some part|part]]**, [[Nobody]]\n",
  },
  "a full address of the wiki is a link to the article": {
    html: '<p><a rel="mw:ExtLink" href="https://small.example/wiki/Target">here</a> <a rel="mw:ExtLink" href="https://small.example/wiki/Target?action=history">past</a></p>',
    markdown: "[[Target|here]] [past](https://small.example/wiki/Target?action=history)\n",
  },
  "a link to a section of the same article uses the section's address in Svartz": {
    html: `<p><a href="#Part_2">second</a></p><h2 id="Part">Part</h2><h2 id="Part_2">Part</h2>`,
    markdown: "[second](#part-1)\n\n## Part\n\n## Part\n",
  },
  "prose that would read as Obsidian syntax stays prose": {
    html: "<p>#tag, Matsue #8, ==loud==, %%quiet%%, $5 and [[link]]</p>",
    markdown: "\\#tag, Matsue #8, \\=\\=loud\\=\\=, \\%\\%quiet\\%\\%, \\$5 and \\[\\[link]]\n",
  },
  "footnotes share one note, and a heading over only the wiki's list goes": {
    html: `<p>A${reference("src-1", "src")} b${reference("src-1", "src")} c${reference("2")}</p><h2>References</h2>${references(["src-1", "Source"], ["2", "Other"])}`,
    markdown: "A[^src] b[^src] c[^2]\n\n[^src]: Source\n\n[^2]: Other\n",
  },
  "footnotes that read alike and lead elsewhere stay apart": {
    html: `<p>A${reference("1")} b${reference("2")}</p>${references(["1", '<a href="https://a.example/">Statement</a>'], ["2", '<a href="https://b.example/">Statement</a>'])}`,
    markdown: "A[^1] b[^2]\n\n[^1]: [Statement](https://a.example/)\n\n[^2]: [Statement](https://b.example/)\n",
  },
  "footnotes that only play different sounds stay apart": {
    html: `<p>A${reference("1")} b${reference("2")}</p>${references(...["1", "2"].map((id): [string, string] =>
      [id, `<span typeof="mw:File"><audio controls=""><source src="//files.example/${id}.ogg"></audio></span>`]))}`,
    markdown: 'A[^1] b[^2]\n\n[^1]: <audio src="https://files.example/1.ogg" controls></audio>\n\n[^2]: <audio src="https://files.example/2.ogg" controls></audio>\n',
  },
  "a footnote marked up as newer Parsoid does": {
    html: `<p>A${reference("1")}</p>${references(["1", "Why"]).replace('"reference-text"', '"mw-reference-text"')}`,
    markdown: "A[^1]\n\n[^1]: Why\n",
  },
  "a footnote inside inline HTML follows it": {
    html: `<p>A <small>detail${reference("1")}</small>.</p>${references(["1", "Why"])}`,
    markdown: "A <small>detail</small>[^1].\n\n[^1]: Why\n",
  },
  "a simple table": {
    html: `<table class="wikitable"><caption>Scores</caption><tbody><tr><th>Team</th><th>Points</th></tr><tr><th>Void</th><td><div>1</div><div>${link("./Target", "best | last")}</div></td></tr></tbody></table>`,
    markdown: "**Scores**\n\n| Team | Points |\n| - | - |\n| **Void** | 1<br>[[Target\\|best last]] |\n",
  },
  "a table with merged cells stays HTML, with its links and footnotes working": {
    html: `<table class="wikitable" style="text-align:center"><tbody>\n\n<tr><th colspan="2">Both ==x==</th></tr>\n<tr><td>${link("./Target", "T")}</td><td>9${reference("1")}</td></tr></tbody></table>${references(["1", "Why"])}`,
    markdown: '<table style="text-align:center"><tbody>\n<tr><th colspan="2">Both &#61;&#61;x&#61;&#61;</th></tr>\n<tr><td><a href="Target.md">T</a></td><td>9<sup><a href="#user-content-fn-1">[1]</a></sup></td></tr></tbody>\n</table>\n\nNotes: [^1]\n\n[^1]: Why\n',
  },
  "a folded table can still be folded": {
    html: '<table class="wikitable mw-collapsible mw-collapsed"><caption>All of them</caption><tbody><tr><th>A</th></tr></tbody></table>',
    markdown: "<details><summary>All of them</summary><table><tbody>\n<tr><th>A</th></tr></tbody>\n</table></details>\n",
  },
  "a captioned image links the original file, and an icon keeps its size": {
    html: `<figure typeof="mw:File/Thumb"><a href="./File:Map.png" class="mw-file-description"><img src="//files.example/thumb/a/ab/Map.png/250px-Map.png" width="250"></a><figcaption>The ${link("./Target", "map")}</figcaption></figure><p>See <span typeof="mw:File"><a href="./File:I.png" class="mw-file-description"><img src="//files.example/thumb/a/ab/I.png/20px-I.png" width="20" alt="icon"></a></span></p>`,
    markdown: "![](https://files.example/a/ab/Map.png)\\\n*The [[Target|map]]*\n\nSee ![icon](https://files.example/thumb/a/ab/I.png/20px-I.png)\n",
  },
  "a file name with a percent sign, linked from a table that stays HTML": {
    html: `<table><tbody><tr><td colspan="2">${link("./100%25_map", "M")}</td></tr></tbody></table>${link("./100%25_map", "M")}`,
    markdown: '<table><tbody>\n<tr><td colspan="2"><a href="100% map.md">M</a></td></tr></tbody>\n</table>\n\n[[100% map|M]]\n',
  },
  "an image that links to an article still does": {
    html: '<p><a href="./Target"><img src="//files.example/a.png" width="20" alt="A"></a></p>',
    markdown: '<a href="Target.md"><img src="https://files.example/a.png" alt="A" width="20"></a>\n',
  },
  "a gallery, whose captions are its images' alt text": {
    html: `<ul class="gallery" typeof="mw:Extension/gallery"><li class="gallerycaption">Views</li><li class="gallerybox"><div class="thumb"><span typeof="mw:File">${file("a.png", 120)}</span></div><div class="gallerytext"><b>One</b><br>first</div></li></ul>`,
    markdown: "> [!gallery] Views\n>\n> ![One first](https://files.example/a.png)\n",
  },
  "a gallery caption that's only a number, which would read as an image's size": {
    html: `<ul class="gallery">${["2025", "300x200"].map((caption) => `<li class="gallerybox">${file("a.png", 120)}<div class="gallerytext">${caption}</div></li>`).join("")}</ul>`,
    markdown: "> [!gallery]\n>\n> ![2025\u2060](https://files.example/a.png)\n>\n> ![300x200\u2060](https://files.example/a.png)\n",
  },
  "sound": {
    html: '<p><span typeof="mw:File"><span><audio controls=""><source src="//files.example/a.ogg"></audio></span></span></p>',
    markdown: '<audio src="https://files.example/a.ogg" controls></audio>\n',
  },
  "an infobox gets its labels from the template and its values from the article": {
    html: `<p>Before</p>${infobox({ place: "Paris", unused: "x" })}<p>After</p>`,
    markdown: "Before\n\n| Small box | |\n| - | - |\n| **Where** | |\n| Place | Paris |\n| Size | unknown |\n\nAfter\n",
  },
  "an infobox with values keeps them beside a blank one": {
    html: `<aside class="portable-infobox" about="#mwt9"><h2 class="pi-title">Full</h2><div class="pi-data"><h3 class="pi-data-label">Size</h3><div class="pi-data-value">Big</div></div></aside><p>And</p>${infobox({ place: "Paris" })}`,
    markdown: "| Full | |\n| - | - |\n| Size | Big |\n\nAnd\n\n| Small box | |\n| - | - |\n| **Where** | |\n| Place | Paris |\n| Size | unknown |\n",
  },
  "an infobox inside a table that stays HTML gets its values and links": {
    html: `<table><tbody><tr><td colspan="2">${infobox({ place: "Paris" })}</td></tr><tr><td><aside class="portable-infobox"><div class="pi-data"><div class="pi-data-value">${link("./Target", "T")}</div></div></aside></td></tr></tbody></table>`,
    markdown: '<table><tbody>\n<tr><td colspan="2"><p></p><div> <div> Small box </div> <div> Where </div> <div> <div> Place </div> <div> Paris </div> </div> <div> <div> Size </div> <div> unknown </div> </div> </div></td></tr>\n<tr><td><aside><div><div><a href="Target.md">T</a></div></div></aside></td></tr></tbody>\n</table>\n',
  },
  "terms, inline HTML, and formatting with blanks inside it": {
    html: "<dl><dt>Term</dt><dd>Meaning</dd></dl><p>H<sub>2</sub>O is<b> wet </b>and <s>dry</s><script>track()</script></p>",
    markdown: "**Term**\n\nMeaning\n\nH<sub>2</sub>O is **wet** and ~~dry~~\n",
  },
};

/** An article's headings, some of which read alike once they're ids. */
const HEADINGS = ["Costs", "Costs", "Costs 1", "The <i>big</i> plan &amp; more", "C++ <code>a_b</code>", "Où ça ?", "松江 #8", `Seen ${link("./Target", "from here")}`, "Costs"];

let vault: string;
beforeAll(async () => {
  const wiki = await smallWiki({
    articles: { Target: "<p>T</p>", "100% map": "<p>M</p>", ...Object.fromEntries(Object.values(CASES).map(({ html }, index) => [`Case ${index}`, html])),
      Headings: HEADINGS.map((words, index) => `<p><a href="#h${index}">to ${index}</a></p><h2 id="h${index}">${words}</h2>`).join("") },
    redirects: { "Old name": "Older name", "Older name": "Target" },
    pages: {
      "Template:Box": `<p typeof="mw:Extension/infobox" data-mw='${JSON.stringify({ name: "infobox", body: { extsrc:
        '<title source="name"><default>Small box</default></title><image source="logo"/><header>Where</header><data source="place"><label>Place</label></data><data source="empty"/><data source="size"><label>Size</label><default>unknown</default></data>' } })}'></p>`,
    },
  });
  vault = await mkdtemp(path.join(os.tmpdir(), "svartz-convert-"));
  await importWiki({ address: wiki.address, vault, accept: async () => true });
  return () => rm(vault, { recursive: true, force: true });
});

it.each(Object.entries(CASES).map(([name, { markdown }], index) => ({ name, markdown, index })))("$name", async ({ markdown, index }) => {
  const note = await readFile(path.join(vault, `Case ${index}.md`), "utf8");
  expect(note.replace(/^---\n.*?\n---\n\n/s, "")).toBe(markdown);
});

// The importer works out a heading's id before there is a page to read it from.
it("links to the ids that the page's headings get", async () => {
  const html = await renderPreview(await readFile(path.join(vault, "Headings.md"), "utf8"), {
    notes: [], linkResolution: "shallowest", path: "Headings.md", base: "", mountPath: "", attachments: [],
  });
  const links = [...html.matchAll(/<a href="#([^"]*)">to \d+<\/a>/g)].map(([, id]) => decodeURIComponent(id!));
  const ids = [...html.matchAll(/<h2 id="([^"]*)"/g)].map(([, id]) => id);
  expect(ids).toHaveLength(HEADINGS.length);
  expect(links).toEqual(ids);
});
