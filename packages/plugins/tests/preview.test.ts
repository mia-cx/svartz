import { describe, expect, it } from "vitest";
import { renderPreview, type PreviewOptions } from "../src/preview";

const OPTIONS: PreviewOptions = {
  notes: [
    { slug: "people/ada-lovelace", path: "People/Ada Lovelace.md", href: "/wiki/people/ada-lovelace/", title: "Ada Lovelace", aliases: ["Ada"] },
    { slug: "guide", path: "Guide.md", href: "/wiki/guide/", title: "Guide" },
  ],
  linkResolution: "shallowest",
  path: "Guide.md",
  base: "/docs",
  mountPath: "/wiki",
  attachments: ["Assets/chart.png", "Assets/logo 1.png", "Assets/talk.mp3", "Assets/demo.mp4", "Assets/data.csv"],
};

const render = (markdown: string, options: Partial<PreviewOptions> = {}) => renderPreview(markdown, { ...OPTIONS, ...options });

describe("renderPreview", () => {
  // Proves the editor shows the links the build will publish, and a wikilink straight after a bare URL still resolves.
  it("ends a bare URL at full-width punctuation, as the build does", async () => {
    expect(await render("http://localhost:9090，[[Ada]]")).toBe(
      '<p><a href="http://localhost:9090">http://localhost:9090</a>，<a href="/docs/wiki/people/ada-lovelace/">Ada</a></p>',
    );
  });

  it.each(["Ada", "diagram.png", "missing"])("keeps %s embed examples verbatim in inline, fenced and indented code", async (target) => {
    const embed = `![[${target}]]`;
    const html = await render([
      `\`${embed}\``,
      `\`\`literal \` ${embed}\`\``,
      `\`\`\`\n${embed}\n\`\`\``,
      `~~~\n${embed}\n~~~`,
      `    ${embed}`,
    ].join("\n\n"));

    expect(html).toContain(`<code>${embed}</code>`);
    expect(html).toContain(`<code>literal \` ${embed}</code>`);
    expect(html.split(`<pre><code>${embed}\n</code></pre>`)).toHaveLength(4);
    expect(html).not.toContain("svartz-embed");
  });

  it("finds code in a table as the renderer does: backticks in separate cells protect nothing", async () => {
    const html = await render("| Before | Embed | After | Code |\n| - | - | - | - |\n| ` | ![[Ada]] | ` | `![[Ada]]` |\n");

    expect(html).toContain('data-embed="people/ada-lovelace"');
    expect(html).toContain("<code>![[Ada]]</code>");
  });

  it("links published notes by name, alias, heading and Markdown path", async () => {
    const html = await render("[[Ada Lovelace]], [[Ada|the countess]], [[Ada Lovelace#Early life]] and [her](People/Ada%20Lovelace.md).");

    expect(html).toContain('<a href="/docs/wiki/people/ada-lovelace/">Ada Lovelace</a>');
    expect(html).toContain('<a href="/docs/wiki/people/ada-lovelace/">the countess</a>');
    expect(html).toContain('<a href="/docs/wiki/people/ada-lovelace/#early-life">Ada Lovelace</a>');
    expect(html).toContain('<a href="/docs/wiki/people/ada-lovelace/">her</a>');
  });

  it("links a note's file in raw HTML by its vault path first, as the build does", async () => {
    const notes = [["Rain.md", "rain"], ["people/Rain.md", "people/rain"], ["100% map.md", "100-percent-map"]]
      .map(([path, slug]) => ({ path: path!, slug: slug!, href: `/wiki/${slug}/`, title: slug! }));
    const html = await render('<table><tr><td><a href="Rain.md">a</a><a href="./Rain.md">b</a><a href="100% map.md">c</a></td></tr></table>', { path: "people/New.md", notes });
    expect(html.match(/href="[^"]*"/g)).toEqual(['href="/docs/wiki/rain/"', 'href="/docs/wiki/people/rain/"', 'href="/docs/wiki/100-percent-map/"']);
  });

  it("links a note's file in raw HTML, as the build does", async () => {
    expect(await render('<table><tr><td><a href="Ada Lovelace.md#Early life">her</a></td></tr></table>', { path: "Guide.md" }))
      .toContain('<a href="/docs/wiki/people/ada-lovelace/#early-life">her</a>');
  });

  it("links and embeds with an alias inside a table, where Obsidian escapes the pipe", async () => {
    const html = await render("| Who | Chart |\n| - | - |\n| [[Ada\\|the countess]] | ![[chart.png\\|A chart]] |\n");

    expect(html).toContain('<td><a href="/docs/wiki/people/ada-lovelace/">the countess</a></td>');
    expect(html).toContain('<td><img src="/docs/wiki/Assets/chart.png" alt="A chart"></td>');
  });

  it("keeps an escaped pipe inside a table alias in its cell, and the next cell intact", async () => {
    const html = await render("| Who | Chart | After |\n| - | - | - |\n| [[Ada\\|One\\|Two]] | ![[chart.png\\|Rain\\|Sun]] | kept |\n");

    expect(html).toContain('<td><a href="/docs/wiki/people/ada-lovelace/">One|Two</a></td>');
    expect(html).toContain('<td><img src="/docs/wiki/Assets/chart.png" alt="Rain|Sun"></td>');
    expect(html).toContain("<td>kept</td>");
  });

  it("formats a wikilink's label, and shows what looks like HTML in it as text", async () => {
    const ada = "/docs/wiki/people/ada-lovelace/";
    expect(await render("[[Ada|the *first* `<b>programmer</b>` & more]]")).toBe(`<p><a href="${ada}">the <em>first</em> <code>&#x3C;b>programmer&#x3C;/b></code> &#x26; more</a></p>`);
    // A backtick that is escaped opens no code.
    expect(await render("[[Ada|a \\` then `x<y`]]")).toBe(`<p><a href="${ada}">a ` + "` then <code>x&#x3C;y</code></a></p>");
    expect(await render("[[Nobody|the *raid*]]")).toBe('<p><span class="svartz-unresolved-link" role="link" aria-disabled="true">the <em>raid</em></span></p>');
  });

  it("links the note's own headings by the ids they have, and shows the words of one it lacks", async () => {
    const html = await render("[[#Costs]] [[#costs|what it *cost*]] [[Guide#Costs|by name]] [[#Nope]]\n\n## Costs ![[chart.png]]");
    expect(html).toContain('<p><a href="#costs-">Costs</a> <a href="#costs-">what it <em>cost</em></a> <a href="/docs/wiki/guide/#costs-">by name</a> <span class="svartz-unresolved-link" role="link" aria-disabled="true">Nope</span></p>');
    expect(html).toContain('<h2 id="costs-">');
  });

  it("shows a wikilink to no published note unresolved, as the site does", async () => {
    expect(await render("See [[Charles Babbage]].")).toContain(
      '<span class="svartz-unresolved-link" role="link" aria-disabled="true">Charles Babbage</span>',
    );
  });

  it("marks the date each timeline item starts with, and leaves every other date alone", async () => {
    const html = await render([
      "> [!timeline] The siege",
      "> - 2025-08-14 Walls go up",
      "> - 2025-08: Scouts at [[Ada]]",
      "> - 2025-08-20 – 2025-08-22 - Siege",
      "> - Undated, 2025-08-23",
      "> - 2025-13-40 no such date",
      "",
      "- 2025-08-14 Outside",
      "",
      "> [!note]",
      "> - 2025-08-14 Another callout",
    ].join("\n"));
    const time = (date: string) => `<time datetime="${date}">${date}</time>`;

    expect(html).toContain(`<li><span class="callout-date">${time("2025-08-14")}</span> Walls go up</li>`);
    expect(html).toContain(`<li><span class="callout-date">${time("2025-08")}</span><span class="callout-date-separator">:</span> Scouts at <a `);
    expect(html).toContain(`<li><span class="callout-date">${time("2025-08-20")} – ${time("2025-08-22")}</span><span class="callout-date-separator"> -</span> Siege</li>`);
    for (const item of ["Undated, 2025-08-23", "2025-13-40 no such date", "2025-08-14 Outside", "2025-08-14 Another callout"]) {
      expect(html).toContain(`<li>${item}</li>`);
    }
  });

  it("goes on marking a timeline's dates after a callout nested in it", async () => {
    const html = await render("> [!timeline]\n> - 2025-08-14 War\n>\n> > [!timeline]\n> > - 2025-08-15 Raid\n>\n> - 2025-08-20 Peace");

    expect(html.match(/<time datetime="[^"]+"/g)).toEqual(['<time datetime="2025-08-14"', '<time datetime="2025-08-15"', '<time datetime="2025-08-20"']);
  });

  it("renders callouts, highlights, GFM and anchored headings, without the frontmatter", async () => {
    const html = await render("---\ntitle: Guide\n---\n\n## Setup\n\n> [!warning]- Careful\n> Mind the ==gap==.\n\n| a |\n| - |\n| 1 |\n\n- [x] done\n");

    expect(html).not.toContain("title: Guide");
    expect(html).toContain('<h2 id="setup">');
    expect(html).toContain('class="heading-anchor"');
    expect(html).toContain('data-callout="warning" data-callout-fold="closed"');
    expect(html).toContain("<strong>Careful</strong>");
    expect(html).toContain("<mark>gap</mark>");
    expect(html).toContain("<table>");
    expect(html).toContain('<input type="checkbox" checked disabled>');
  });

  it("frames a note embed around its link, and leaves an embed of no published file as code", async () => {
    const html = await render("![[Ada Lovelace]]\n\n![[diagram.png]]");

    expect(html).toContain('<div class="svartz-embed" data-embed="people/ada-lovelace"><p class="svartz-embed-source"><a href="/docs/wiki/people/ada-lovelace/">Ada Lovelace</a></p></div>');
    expect(html).toContain("<code>![[diagram.png]]</code>");
  });

  it.each([
    ["an image", "![[chart.png|A chart]]", '<img src="/docs/wiki/Assets/chart.png" alt="A chart">'],
    ["audio", "![[talk.mp3]]", '<audio controls src="/docs/wiki/Assets/talk.mp3"></audio>'],
    ["video", "![[demo.mp4]]", '<video controls src="/docs/wiki/Assets/demo.mp4"></video>'],
    ["any other file as a link", "![[data.csv|Data]]", '<a href="/docs/wiki/Assets/data.csv">Data</a>'],
  ])("embeds %s by its name, as the build does", async (_kind, markdown, expected) => {
    expect(await render(markdown, { path: "People/Guide.md" })).toContain(expected);
  });

  it("links a wikilink to an attachment by its name", async () => {
    expect(await render("[[logo 1.png|Logo]]")).toContain('<a href="/docs/wiki/Assets/logo%201.png">Logo</a>');
  });

  it("renders CRLF callouts with a title, fold marker and body exactly like LF callouts", async () => {
    const source = "> [!warning]- Read this first\n> Callout body\n";
    const expected = await render(source);
    expect(expected).toContain('data-callout="warning" data-callout-fold="closed"');
    expect(expected).toContain("<strong>Read this first</strong>");
    expect(expected).toContain("Callout body");
    expect(await render(source.replaceAll("\n", "\r\n"))).toBe(expected);
  });

  it("keeps code as plain code, links inside it included", async () => {
    const html = await render("```mermaid\ngraph TD; [[Ada]]\n```");

    expect(html).toContain('<pre><code class="language-mermaid">graph TD; [[Ada]]\n</code></pre>');
  });

  it("finds an attachment by a name no other attachment has, as Obsidian's shortest links write it", async () => {
    const html = await render("![chart](chart.png) ![logo](../Assets/logo%201.png) #draft", { path: "People/New Page.md" });

    expect(html).toContain('src="/docs/wiki/Assets/chart.png"');
    expect(html).toContain('src="/docs/wiki/Assets/logo%201.png"');
    expect(html).toContain('href="/docs/wiki/tags/draft/"');
  });

  it("finds an attachment from the note's folder first, in any case, keeping its query", async () => {
    const attachments = ["People/photos/ada.png", "Archive/ada.png"];
    const html = await render("![Ada](Photos/Ada.PNG?v=2)", { path: "People/Guide.md", attachments });

    expect(html).toContain('src="/docs/wiki/People/photos/ada.png?v=2"');
  });

  it("leaves a name two attachments share unresolved, as the site does", async () => {
    const html = await render("![logo](logo.png)", { attachments: ["Assets/logo.png", "Archive/logo.png"] });

    // Unresolved, the URL stays relative to the note's page.
    expect(html).toContain('src="/docs/wiki/guide/logo.png"');
  });

  it("leaves a name an unpublished file shares unresolved, as the site does", async () => {
    const html = await render("![chart](chart.png)", { attachments: ["Assets/chart.png"], sharedNames: ["chart.png"] });

    expect(html).toContain('src="/docs/wiki/guide/chart.png"');
  });

  it("leaves a file the site doesn't publish unresolved, as Markdown and as an embed", async () => {
    const html = await render("![plan](plan.png)\n\n![[plan.png]]");

    expect(html).toContain('src="/docs/wiki/guide/plan.png"');
    expect(html).toContain("<code>![[plan.png]]</code>");
  });
});

describe("renderPreview of a new folder note", () => {
  it("resolves its relative URLs from the folder's URL, where `Guides/Guides.md` publishes", async () => {
    const html = await render("[Contact](../contact/) #ideas", { path: "Guides/Guides.md" });
    expect(html).toContain('href="/docs/wiki/contact/"');
    expect(html).toContain('href="/docs/wiki/tags/ideas/"');
  });

  // The build settles a new note's URL only once it is published: a root `Guides.md` may keep `/guides/`.
  it("shows a link to itself unresolved rather than to the page holding its URL", async () => {
    const root = { slug: "guides", path: "Guides.md", href: "/wiki/guides/", title: "Guides" };
    const html = await render("[[Guides/Guides]] [Self](Guides.md)\n\n![[Guides/Guides|Me]]", {
      path: "Guides/Guides.md",
      notes: [...OPTIONS.notes, root],
    });
    expect(html.match(/svartz-unresolved-link/g)).toHaveLength(2);
    expect(html).toContain("<code>![[Guides/Guides|Me]]</code>");
    expect(html).not.toContain("href=");
  });

  // `Guides/Guides/Guides.md` holds `guides/guides`, the slug of the new note's own path.
  it("resolves its Markdown links from the folder its file sits in", async () => {
    const notes = [
      ...OPTIONS.notes,
      { slug: "guides/setup", path: "Guides/Setup.md", href: "/wiki/guides/setup/", title: "Setup" },
      { slug: "guides/guides", path: "Guides/Guides/Guides.md", href: "/wiki/guides/guides/", title: "Guides" },
      { slug: "guides/guides/setup", path: "Guides/Guides/Setup.md", href: "/wiki/guides/guides/setup/", title: "Setup" },
    ];
    const html = await render("[Setup](Setup.md)", { path: "Guides/Guides.md", notes });
    expect(html).toContain('href="/docs/wiki/guides/setup/"');
  });
});

describe("uploads", () => {
  const [image, video, pdf] = ["a", "b", "c"].map((digit) => digit.repeat(64));

  it("show as on the site: an image in its own space, a video in a player, a PDF as a download", async () => {
    const html = await render(`![A mural](media:${image}.png#640x480)\n\n![[media:${video}.mp4|The making of]]\n\n![Report](media:${pdf}.pdf)`);

    expect(html).toContain(`<img src="/docs/wiki/_svartz/media/${image}.png/" alt="A mural" width="640" height="480">`);
    expect(html).toContain(`<video src="/docs/wiki/_svartz/media/${video}.mp4/" controls playsinline preload="metadata" aria-label="The making of"></video>`);
    expect(html).toContain(`<a href="/docs/wiki/_svartz/media/${pdf}.pdf/" download>Report</a>`);
  });

  it("label another link without breaking it: a PDF there is its name, not a link of its own", async () => {
    const html = await render(`[![Report](media:${pdf}.pdf)](https://example.test/overview) [![A mural](media:${image}.png)](https://example.test/art)`);

    expect(html).toContain(`<a href="https://example.test/overview"><span>Report</span></a>`);
    expect(html).toContain(`<a href="https://example.test/art"><img src="/docs/wiki/_svartz/media/${image}.png/" alt="A mural"></a>`);
  });

  it("resolve in a srcset as whole images only, never inside another site's address", async () => {
    const cdn = `https://cdn.test/render?layers=base,media:${image}.png`;
    const html = await render(`<img srcset="media:${image}.png 1x, ${cdn} 2x" src="a.png">`);

    expect(html).toContain(`srcset="/docs/wiki/_svartz/media/${image}.png/ 1x, ${cdn} 2x"`);
  });

  it("leave another image's unreadable descriptor as written, so a browser still skips that image", async () => {
    const html = await render(`<img srcset="other.png 1x&nbsp;, media:${image}.png 1x">`);

    // Trimmed to `1x`, the first image would take the upload's place.
    expect(html).toMatch(new RegExp(`srcset="[^"]*other\\.png 1x(?:\u00a0|&nbsp;|&#xA0;), /docs/wiki/_svartz/media/${image}\\.png/ 1x"`));
  });

  it("keep the size an author gave an image", async () => {
    const html = await render(`<img src="media:${image}.png#640x480" width="300">`);

    expect(html).toContain(`<img src="/docs/wiki/_svartz/media/${image}.png/" width="300">`);
  });
});
