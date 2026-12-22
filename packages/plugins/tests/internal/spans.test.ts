import { describe, expect, it } from "vitest";
import { htmlAssetSpans } from "../../src/internal/asset-references";
import { build, asset, note } from "../built-page";

// Proves a file isn't lost because a tag's text shows another tag: the build publishes only files it finds a link to.
describe.each(['"', "'"])("a tag with another one between its %s", (quote) => {
  const text = (words: string) => `${quote}${words}${quote}`;
  it.each([
    [`<img src=${text("tide.png")} alt=${text("Example of an <a> element")}>`, "tide.png"],
    [`<img src=${text("tide.png")} alt=${text("An <img src=x")}>`, "tide.png"],
    [`<img src=${text("tide.png")} alt=${text("Use <img for raster diagrams")}>`, "tide.png"],
    [`<a href=${text("tide.pdf")} title=${text("Shows <video> and <source>")}>Tide</a>`, "tide.pdf"],
    [`<audio src=${text("tide.mp3")} title=${text("<audio> tag")}></audio>`, "tide.mp3"],
    [`<video poster=${text("tide.png")} src=${text("tide.mp4")} title=${text("<a <img")}></video>`, "tide.mp4"],
    [`<iframe src=${text("tide.pdf")} title=${text("An <iframe>")}></iframe>`, "tide.pdf"],
    [`<source src=${text("tide.webm")} title=${text("<link> or <a>")}>`, "tide.webm"],
  ])("keeps its file: %s", async (html, file) => {
    expect(htmlAssetSpans(html).map(({ target }) => target)).toContain(file);
    const { ctx } = await build([note("Home.md", `${html}\n\nText.`), asset(`${file}`)]);
    expect(ctx.files.map(({ path }) => path)).toContain(file);
    expect(ctx.files[0]!.content).toContain(`${quote}../${file}${quote}`);
  });
});
