import { describe, it, expect } from "vitest";
import {
  extractFrontmatter,
  extractRawLinks,
  extractDescription,
  countWords,
  extractHeadings,
  findHeading,
  noteHeadings,
  sectionMarkdown,
  stripMarkdownToText,
} from "../../src/internal/parse";

describe("extractFrontmatter", () => {
  it("parses YAML frontmatter", () => {
    const content = `---
title: Hello
tags: [a, b]
---
Body content here.`;

    const { frontmatter, bodyMarkdown } = extractFrontmatter(content);
    expect(frontmatter?.title).toBe("Hello");
    expect(frontmatter?.tags).toEqual(["a", "b"]);
    expect(bodyMarkdown.trim()).toBe("Body content here.");
  });

  // Proves each parse of the same note answers its own frontmatter: the pipeline writes derived values into it, and a
  // second build in the same process (a dev rebuild, a version identical to its note) must not read them as authored.
  it("answers fresh frontmatter on every parse of the same text", () => {
    const content = "---\ntitle: Hello\n---\nBody.";
    const first = extractFrontmatter(content).frontmatter!;
    first.description = "written by the build";

    expect(extractFrontmatter(content).frontmatter).toEqual({ title: "Hello" });
  });

  it("returns undefined frontmatter when none present", () => {
    const { frontmatter, bodyMarkdown } = extractFrontmatter("Just text.");
    expect(frontmatter).toBeUndefined();
    expect(bodyMarkdown.trim()).toBe("Just text.");
  });

  // Proves a note that built before reads the same: each of these is a block an author can leave behind.
  it.each([
    ["an empty line", "", {}],
    ["only a comment", "# Add a title later", {}],
    ["a literal null", "null", {}],
    ["only an end marker", "...", {}],
    ["an end marker after the fields", "title: Hello\n...", { title: "Hello" }],
    ["a field whose name starts with three dashes", "title: Hello\n---note: x\nprivate: true", { title: "Hello", "---note": "x", private: true }],
    ["a folded title", "title: >-\n  Hello\n  there", { title: "Hello there" }],
  ])("reads %s, with either line ending", (_case, source, expected) => {
    for (const lineEnd of ["\n", "\r\n"]) {
      const content = `---\n${source}\n---\nBody.`.replaceAll("\n", lineEnd);
      expect(extractFrontmatter(content)).toEqual({ frontmatter: expected, bodyMarkdown: "Body." });
    }
  });

  // Proves a day the calendar lacks stays as its author wrote it, where YAML would roll it over to another day, and
  // that every real one still reads as a date.
  it("keeps an impossible date as text, and reads real ones as dates", () => {
    const { frontmatter } = extractFrontmatter([
      "---",
      "impossible: [2026-02-30, 2025-02-29, 2026-13-01, 2026-04-31T10:00:00Z, 2026-2-30 10:00:00]",
      "nested: { released: 2026-02-30 }",
      "real: [2026-02-28, 2024-02-29, 2026-04-30T10:00:00Z, 2026-04-30T23:00:00-02:00, 2026-4-3 10:00:00]",
      "quoted: ['2026-02-28', '2026-02-30']",
      "others: [2026-02, 20260230, 2026-02-28-draft, 1.5, yes, true, null]",
      "---",
      "",
    ].join("\n"));
    expect(frontmatter).toEqual({
      impossible: ["2026-02-30", "2025-02-29", "2026-13-01", "2026-04-31T10:00:00Z", "2026-2-30 10:00:00"],
      nested: { released: "2026-02-30" },
      real: ["2026-02-28T00:00Z", "2024-02-29T00:00Z", "2026-04-30T10:00Z", "2026-05-01T01:00Z", "2026-04-03T10:00Z"].map((date) => new Date(date)),
      quoted: ["2026-02-28", "2026-02-30"],
      others: ["2026-02", 20260230, "2026-02-28-draft", 1.5, "yes", true, null],
    });
  });

  // Proves only a value that is a date and nothing else is read as one: text that starts with a date may hold lines
  // that mean something at the start of a YAML document. A date its author tags as one takes the same path.
  it("reads tagged dates like any other, and leaves text that starts with a date alone", () => {
    const { frontmatter } = extractFrontmatter([
      "---",
      "impossible: !!timestamp 2026-02-30",
      "real: !!timestamp 2026-02-28",
      "divided: 2026-02-28",
      "  --- and on",
      "ended: 2026-02-28",
      "  ...",
      "described: 2026-02-28",
      "  ---",
      "  the harbour opened",
      "block: |-",
      "  2026-02-28",
      "  ...",
      "---",
      "",
    ].join("\n"));
    expect(frontmatter).toEqual({
      impossible: "2026-02-30",
      real: new Date("2026-02-28T00:00Z"),
      divided: "2026-02-28 --- and on",
      ended: "2026-02-28 ...",
      described: "2026-02-28 --- the harbour opened",
      block: "2026-02-28\n...",
    });
  });

  // Reading only the fields above such a line would publish a note marked private below it.
  it.each(["false", "- a", "just text", "title: Hello\n----\nprivate: true", "title: Hello\n...\nprivate: true", "title: ["])("throws on frontmatter that is no set of fields: %j", (source) => {
    expect(() => extractFrontmatter(`---\n${source}\n---\nBody.`)).toThrow();
  });

  it("sanitizes templater tags in frontmatter before parsing", () => {
    const content = `---
created: <% tp.file.creation_date() %>
title: Daily Note
---
Body content here.`;

    const { frontmatter, bodyMarkdown } = extractFrontmatter(content);
    expect(frontmatter?.created).toBe("svartz-templater");
    expect(frontmatter?.title).toBe("Daily Note");
    expect(bodyMarkdown.trim()).toBe("Body content here.");
  });
});

describe("extractRawLinks", () => {
  it("extracts wikilinks", () => {
    const links = extractRawLinks("See [[My Page]] for details.");
    expect(links).toHaveLength(1);
    expect(links[0]!.target).toBe("My Page");
    expect(links[0]!.type).toBe("wikilink");
  });

  it("extracts wikilinks with labels", () => {
    const links = extractRawLinks("See [[Target|Display Text]].");
    expect(links).toHaveLength(1);
    expect(links[0]!.target).toBe("Target");
    expect(links[0]!.label).toBe("Display Text");
  });

  it("extracts wikilinks with sections", () => {
    const links = extractRawLinks("See [[Page#Section]].");
    expect(links).toHaveLength(1);
    expect(links[0]!.target).toBe("Page");
    expect(links[0]!.section).toBe("Section");
  });

  it("extracts markdown links", () => {
    const links = extractRawLinks("See [text](path/to/page) here.");
    expect(links).toHaveLength(1);
    expect(links[0]!.target).toBe("path/to/page");
    expect(links[0]!.type).toBe("markdown");
  });

  it("ignores external links", () => {
    const links = extractRawLinks(
      "See [ext](https://example.com) and [[https://foo.com]]",
    );
    expect(links).toHaveLength(0);
  });

  it("ignores image embeds", () => {
    const links = extractRawLinks("![alt](image.png)");
    expect(links).toHaveLength(0);
  });

  it("ignores links in code, comments, HTML, and escaped prose", () => {
    const markdown = [
      "[[real]] [real](real.md) `[[inline]] [inline](inline.md)`",
      "<!-- [[comment]] [comment](comment.md) -->",
      "<span>[[html]] [html](html.md)</span>",
      "\\[[escaped]]",
      "```md",
      "[[fenced]] [fenced](fenced.md)",
      "```",
    ].join("\n");
    expect(extractRawLinks(markdown).map((link) => link.target)).toEqual(["real", "real.md"]);
  });

  it("does not extract a wikilink inside an authored Markdown link", () => {
    expect(extractRawLinks("[[target]] [look [[nested]]](outer.md)").map((link) => link.target))
      .toEqual(["target", "outer.md"]);
  });
});

describe("wikilinks with formatting in their label", () => {
  it.each([
    ["Before [[Dawn|the *raid*]] and after", "[[Dawn|the *raid*]]", "the raid"],
    ["[[Dawn#Losses|the `raid`]]", "[[Dawn#Losses|the `raid`]]", "the raid"],
    ["[[Dawn|**The** ~~first~~ _raid **ever**_]]", "[[Dawn|**The** ~~first~~ _raid **ever**_]]", "The first raid ever"],
    // A bracket in code closes nothing.
    ["[[Dawn|the `raids[0]` entry]]", "[[Dawn|the `raids[0]` entry]]", "the raids[0] entry"],
    ["| Raid |\n| - |\n| [[Dawn\\|the *raid*]] |", "[[Dawn\\|the *raid*]]", "the raid"],
    ["*Told in [[Dawn|the **raid**]]*", "[[Dawn|the **raid**]]", "the raid"],
    ["An [[ open bracket, *then* [[Dawn|the *raid*]]", "[[Dawn|the *raid*]]", "the raid"],
    // Brackets in code start no other link, in emphasis either.
    ["[[Dawn|write `[[` *or `[[x]]`*]]", "[[Dawn|write `[[` *or `[[x]]`*]]", "write [[ or [[x]]"],
  ])("reads the one in %s", (markdown, raw, label) => {
    expect(extractRawLinks(markdown)).toEqual([{ raw, target: "Dawn", section: raw.includes("#") ? "Losses" : undefined, label, type: "wikilink" }]);
  });

  it("reads them in the order they are written, among plain ones", () => {
    expect(extractRawLinks("[[A|*a*]], *[[B|b]]*, [c](C.md) and [[D|`d`]] [[E]]").map(({ target }) => target)).toEqual(["A", "B", "C.md", "D", "E"]);
  });

  it.each([
    "`[[Dawn|the *raid*]]`", "\\[[Dawn|the *raid*]]", "![[Dawn|the *raid*]]", "<p>[[Dawn|the *raid*]]</p>",
    // Neither a link nor a picture fits in a link's label.
    "[[Dawn|see [the *raid*](https://example.com)]]", "[[Dawn|![a](b.png) raid]]",
    // Emphasis that starts inside and ends outside belongs to neither.
    "[[Dawn [[",
    "[[Dawn|the *raid]] ends*", "[[Dawn|the *[[raid* x]]",
  ])("finds none in %s", (markdown) => {
    expect(extractRawLinks(markdown)).toEqual([]);
  });
});

describe("heading extraction", () => {
  /** The section an embed of `#name` shows. */
  const section = (markdown: string, name: string) => {
    const headings = noteHeadings(markdown, () => "![]()");
    const heading = findHeading(headings, name);
    return heading && sectionMarkdown(markdown, headings, heading);
  };

  it("uses Setext headings and stable duplicate IDs while ignoring code", () => {
    const markdown = ["# Hello *world*", "Hello world", "===========", "```md", "# Fake", "```", "## Hello world"].join("\n");
    expect(extractHeadings(markdown, () => "![]()")).toEqual([
      { depth: 1, text: "Hello world", slug: "hello-world" },
      { depth: 1, text: "Hello world", slug: "hello-world-1" },
      { depth: 2, text: "Hello world", slug: "hello-world-2" },
    ]);
    expect(section(markdown, "hello-world-1")).toBe("Hello world\n===========\n```md\n# Fake\n```\n## Hello world");
  });

  it("ends a section at a heading that holds only an image, which the contents list leaves out", () => {
    for (const image of ["![Timeline](timeline.svg)", "![[timeline.svg]]"]) {
      const markdown = `## Summary\n\nShort.\n\n## ${image}\n\nLong.\n\n## Costs`;
      expect(section(markdown, "summary")).toBe("## Summary\n\nShort.");
      expect(extractHeadings(markdown, () => "![]()").map(({ text }) => text)).toEqual(["Summary", "Costs"]);
    }
    // Nothing names a heading without any text, so no section starts there.
    expect(section("## ![](timeline.svg)\n\nLong.", "")).toBeUndefined();
  });

  // Proves a page whose footnotes each cite the next doesn't hold up the build: a parse per step takes minutes.
  it("follows a long chain of footnotes", () => {
    const chain = Array.from({ length: 2000 }, (_, index) => `[^${index}]: Step ${index}.[^${index + 1}]`);
    const markdown = `## Costs\n\nIt cost.[^0]\n\n## Later\n\n${chain.join("\n\n")}\n\n[^2000]: The end.\n\n[^unused]: Never.`;
    expect(section(markdown, "costs")).toBe(`## Costs\n\nIt cost.[^0]\n\n${chain.join("\n\n")}\n\n[^2000]: The end.`);
  });

  // Proves an embed that names a section still finds it: readers write what the heading's source says, alt text included.
  it.each([
    ["![Compass](compass.png) Navigation", "compass-navigation"],
    ["![Timeline](timeline.svg)", "timeline"],
    ["The [[raids/dawn|Dawn]] raid", "the-dawn-raid"],
    ["Use `![[note]]`", "use-note"],
    ["<em>Costs</em> in full", "costs-in-full"],
    ["<em>Costs</em> in full", "emcostsem-in-full"],
  ])("finds the section under %s", (heading, slug) => {
    expect(section(`Before.\n\n## ${heading}\n\nIts text.\n\n## Next`, slug)).toBe(`## ${heading}\n\nIts text.`);
  });
});

describe("extractDescription", () => {
  const sentence = "This sentence is padded out to make it roughly one hundred and twenty characters long, which is what the test needs. ";
  it.each([
    { name: "stops at the last whole sentence that fits", markdown: sentence.repeat(3), description: sentence.repeat(2).trim() },
    { name: "keeps a first sentence longer than the limit whole", markdown: `${"word ".repeat(80)}ends here. Next.`, description: `${"word ".repeat(80)}ends here.` },
    { name: "reads the first paragraph only", markdown: "First paragraph.\n\nSecond paragraph.", description: "First paragraph." },
    { name: "skips headings, code and embeds", markdown: "# Title\n\n```js\ncode\n```\n\n![[diagram.png]]\n\nSee [[guides/setup|the setup]] and [[faq]].", description: "See the setup and faq." },
    { name: "keeps inline code and hyphenated words", markdown: "Run `pnpm dev` for a well-known server.", description: "Run pnpm dev for a well-known server." },
    { name: "keeps a space at a hard break", markdown: "First line.  \nSecond line.\\\nThird line.", description: "First line. Second line. Third line." },
    { name: "shows a wikilink's label without its formatting", markdown: "See [[raids|the `raids[0]` *entry*]] and `[[raids]]`.", description: "See the raids[0] entry and [[raids]]." },
    { name: "opens with a wikilink whose title reads like a list", markdown: "[[1. Getting Started]]\n\nThen the rest.", description: "1. Getting Started" },
    { name: "opens with a wikilink whose label reads like a heading", markdown: "[[raids|# 1]]\n\nThen the rest.", description: "# 1" },
    { name: "skips an embed with a bracket in its label's code, and keeps an embed that is code", markdown: "![[raids|the `raids[0]`]]\n\nWrite `![[raids]]`.", description: "Write ![[raids]]." },
    { name: "gives a note that is only an embed none", markdown: "![[diagram.png]]", description: "" },
    { name: "leaves out footnote marks", markdown: "It opened[^1] in May.[^note]\n\n[^1]: A leaflet.\n[^note]: Another.", description: "It opened in May." },
    { name: "leaves out footnote marks without a footnote, but not in code", markdown: "It opened[^1] in May. Write `[^1]` for a note.", description: "It opened in May. Write [^1] for a note." },
    { name: "keeps a mark that's escaped, which is text", markdown: "The markup \\[^1] adds a note.", description: "The markup [^1] adds a note." },
    { name: "skips tables", markdown: "| Tide | |\n| - | - |\n| Size | 4[^1] |\n\nFour teams, one arena.\n\n[^1]: Why.", description: "Four teams, one arena." },
    { name: "gives a note that is only a table its words", markdown: "| Tide | |\n| :- | -: |\n| Size | well-known[^1] |\n\n[^1]: Why.", description: "Tide Size well-known" },
    { name: "falls back to a list when there is no paragraph", markdown: "- Only a list item.\n- Another.", description: "Only a list item." },
  ])("$name", ({ markdown, description }) => {
    expect(extractDescription(markdown)).toBe(description);
  });
});

it("keeps the words after a loose < in the search text, and none of a comment", () => {
  expect(stripMarkdownToText("Wide < 800 px <b>or</b> more. <!-- a --> b\n\n<!-- never closed <i>c</i> d")).toBe("Wide < 800 px or more. b");
});

it("keeps the words of a comment that nothing closes out of the search text, after a > as well", () => {
  expect(stripMarkdownToText("Before.\n\n<!-- a -> b\n\nNot ready yet.")).toBe("Before.");
});

it("keeps the words between two tags that each hold a backtick", () => {
  expect(stripMarkdownToText('<b title="a ` key">One</b> tide `code` table. <b title="a ` key">Two</b>')).toBe("One tide table. Two");
});

it("keeps the words after a comment that only an example opens", () => {
  expect(stripMarkdownToText("Before.\n\n```html\n<!--\n```\n\nTide tables. <!-- a --> Later.")).toBe("Before. Tide tables. Later.");
});

it("leaves footnote marks out of the search text, and keeps the footnotes", () => {
  expect(stripMarkdownToText("It opened[^1] in May.[^embed-1:a]\n\n[^1]: A leaflet.\n[^embed-1:a]: Another.")).toBe("It opened in May. A leaflet. Another.");
});

describe("countWords", () => {
  it("counts words in plain text", () => {
    expect(countWords("one two three")).toBe(3);
  });

  it("strips markdown formatting", () => {
    expect(countWords("**bold** and _italic_")).toBe(3);
  });

  it("returns 0 for empty content", () => {
    expect(countWords("")).toBe(0);
  });
});

it("keeps a TOML day the calendar doesn't have as the text it is, and a time without a day too", () => {
  const read = (source: string) => extractFrontmatter(`+++\n${source}\n+++\nBody`).frontmatter;
  expect(read("at = 2026-02-30")).toEqual({ at: "2026-02-30" });
  expect(read("'at' = 2026-04-31T10:00:00+02:00 # soon")).toEqual({ at: "2026-04-31T10:00:00+02:00" });
  expect(read("created = 2026-03-02\nat = 2026-02-30")).toEqual({ created: new Date("2026-03-02"), at: "2026-02-30" });
  // A line of a text may look like the property too.
  expect(read("text = \"\"\"\nat = soon\n\"\"\"\nat = 2026-04-01")!.at).toBeInstanceOf(Date);
  expect(read("text = \"\"\"\nat = soon\n\"\"\"\nat = 2026-02-30")!.at).not.toBeInstanceOf(Date);
  expect(read("at = 07:32:00")).toEqual({ at: "07:32:00" });
  // Only the line that sets the property says what was written: not one in a table below, nor one in a text.
  expect(read("at = 2026-04-01\n[old]\nat = 2026-02-30")!.at).toBeInstanceOf(Date);
  expect(read("at = 2026-02-30\n[old]\nat = 2026-03-02")!.at).toBe("2026-02-30");
  expect(read("at = 07:32:00\n[old]\nat = 0000-01-01")!.at).toBe("07:32:00");
  expect(read("text = \"\"\"\nat = 2026-03-02\n\"\"\"\nat = 2026-02-30")!.at).toBe("2026-02-30");
  expect(read("text = \"\"\"\nat = false\n\"\"\"\n\"at\" = 2026-04-01 # at = 2026-02-30")!.at).toBeInstanceOf(Date);
  expect(read("'a=b' = 2026-02-30\r\nat = 2026-02-30")).toEqual({ "a=b": "2026-02-30", at: "2026-02-30" });
  for (const date of ["2026-04-01", "2026-04-01T23:30:00-05:00", "2026-04-01 10:00:00Z", "2026-04-01T10:00:00.5"]) expect(read(`at = ${date}`)!.at).toBeInstanceOf(Date);
});

describe("long TOML properties", () => {
  const SHORT = 500;
  const TIMES = 8;
  const lines = (count: number, line: (index: number) => string) => Array.from({ length: count }, (_, index) => line(index)).join("\n");
  const read = (source: string) => extractFrontmatter(`+++\n${source}\n+++\n`).frontmatter!;
  const time = (source: string) => {
    const start = performance.now();
    read(source);
    return performance.now() - start;
  };

  it.each<[string, (count: number) => string]>([
    ["dates", (count) => lines(count, (index) => `date${index} = 2026-02-30 # = = =`)],
    ["dates whose names are written another way", (count) => lines(count, (index) => `"\\u0064ate${index}" = 2026-02-30`)],
    ["lines that look like the property", (count) => `text = """\n${lines(count, () => "at = 1 = 2")}\n"""\nat = 2026-02-30`],
    ["equals signs in one line", (count) => `text = "at ${"= ".repeat(count * 300)}"\nat = 2026-02-30`],
  ])("take about as much longer as they have more %s", { retry: 2 }, (_, block) => {
    const [short, long] = [block(SHORT), block(SHORT * TIMES)];
    // In turns, and the quickest of each, since a busy machine only ever adds to it. It may be busy for all of them, so
    // the test may run again: what takes the square takes it every time.
    const rounds = Array.from({ length: 6 }, () => [time(short), time(long)] as const);
    const [quickest, slower] = [Math.min(...rounds.map(([time]) => time)), Math.min(...rounds.map(([, time]) => time))];
    // Reading every part again for each other part would make it the square, 64.
    expect(slower / quickest).toBeLessThan(TIMES * 3);
  });

  it("leave a date unclear that takes too long to find", () => {
    expect(read(`text = """\n${lines(200, () => "at = 1")}\n"""\nat = 2026-04-01`).at).toBe("unknown date");
    expect(read(`${lines(10, (index) => `date${index} = 2026-04-01`)}\nat = 2026-04-01`).at).toBeInstanceOf(Date);
  });
});
