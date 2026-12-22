/**
 * The addresses of a page the CLI's app prerenders, put before SvelteKit's own crawler, which stops the build at one it
 * can't decode. The crawler isn't exported, so this finds its files: when they move, look at what changed in it.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { describe, expect, it } from "vitest";
import { decodable } from "../app/src/decodable.js";

const kit = join(dirname(createRequire(import.meta.url).resolve("@sveltejs/kit/package.json")), "src");
const load = (path: string) => import(pathToFileURL(join(kit, path)).href);
const { crawl } = await load("core/postbuild/crawl.js") as { crawl(html: string, base: string): { hrefs: string[] } };
const { decode_uri, is_root_relative } = await load("utils/url.js") as { decode_uri(uri: string): string; is_root_relative(path: string): boolean };

const PAGE = "/guide/start/";
/** What `prerender.js` does with a page: read it, then decode what is on this site. Throws where the build would stop. */
function visit(html: string): void {
  for (const href of crawl(html, PAGE).hrefs) {
    if (!is_root_relative(href)) continue;
    const { pathname, hash } = new URL(href, "http://localhost");
    if (hash) decode_uri(pathname + hash);
    decode_uri(pathname);
  }
}
const stops = (html: string) => {
  try {
    visit(html);
    return false;
  } catch {
    return true;
  }
};
const read = (html: string) => {
  const broken: string[] = [];
  return { html: decodable(html, PAGE, (address) => broken.push(address)), broken };
};

const CRAWLED = new Set(["href", "src", "srcset", "id", "name", "content"]);
/** What a browser makes of `html`, less the attributes the crawler may read an address in. */
function shown(html: string): unknown {
  const walk = (node: Tree.Node): unknown => [
    node.nodeName,
    "value" in node ? node.value : "",
    "attrs" in node ? node.attrs.filter(({ name }) => !CRAWLED.has(name) || ["script", "style"].includes(node.nodeName)).map(({ name, value }) => [name, value]) : [],
    ..."childNodes" in node && node.nodeName !== "#comment" ? node.childNodes.map(walk) : [],
  ];
  return walk(parse(html, { scriptingEnabled: false }));
}

describe("an address the crawler would stop at", () => {
  it.each([
    ['<a href="/tags/50%/">', '<a href="/tags/50%25/">', "/tags/50%/"],
    ["<a class='x' href='/%E0%A4%A'>", `<a class='x' href="/%25E0%25A4%25A">`, "/%E0%A4%A"],
    ["<a href=/50%/x>", '<a href="/50%25/x">', "/50%/x"],
    ['<a href = "50%/">', '<a href="50%25/">', "50%/"],
    ['<a href="#50%">', '<a href="#50%25">', "#50%"],
    ['<a href="#why?%E9">', '<a href="#why?%25E9">', "#why?%E9"],
    ['<a href="/ok%20/50%?q=1&amp;r=%#x">', '<a href="/ok%20/50%25?q=1&amp;r=%#x">', "/ok%20/50%?q=1&r=%#x"],
    ['<a href="/50&#37;/">', '<a href="/50%25/">', "/50%/"],
    ['<a href="/50&#x25;/&percnt;">', '<a href="/50%25/%25">', "/50%/%"],
    ['<a href="/50&#38;percnt;">', '<a href="/50%25">', "/50%"],
    ['<a href="/\\">', '<a href="/%5C">', "/\\"],
    ['<h2 id="50%">', '<h2 id="50%25">', "50%"],
    ['<a name="50%">', '<a name="50%25">', "50%"],
    ['<img alt="a > b" src="100%.png">', '<img alt="a > b" src="100%25.png">', "100%.png"],
    ['<img srcset="https://cdn.example/%E9.png 1x, /50%.png 2x">', '<img srcset="https://cdn.example/%E9.png 1x, /50%25.png 2x">', "/50%.png"],
    ['<meta property="og:image" content="/50%.png">', '<meta property="og:image" content="/50%25.png">', "/50%.png"],
    ['<textarea><a href="/50%"></textarea>', '<textarea>&lt;a href="/50%"></textarea>', undefined],
    ['<svg><title/></svg><a href="/50%"><b>', '<svg><title/></svg><a href="/50%25"><b>', "/50%"],
    ['<svg><title>A <a href="/50%">b</a></title></svg>', '<svg><title>A <a href="/50%25">b</a></title></svg>', "/50%"],
    ['<svg><p>x<title><a href="/50%"></title>', '<svg><p>x<title>&lt;a href="/50%"></title>', undefined],
    ['<svg><<![CDATA[<a href="/50%">]]></svg>', '<svg>&lt;<![CDATA[<a href="/50%">]]></svg>', undefined],
    ['<style id="a"</style><a href="/50%">', '<style id="a" <="" style=""><a href="/50%">', undefined],
    ['<script title="</script>"><a href="/50%">', '<script title="&lt;/script>"><a href="/50%">', undefined],
    ['<scripty id="50%">', '<scripty id="50%25">', "50%"],
    ['<iframe><a href="/50%"></iframe>', '<iframe><a href="/50%25"></iframe>', "/50%"],
    ['<noscript><a href="/50%"></noscript>', '<noscript><a href="/50%25"></noscript>', "/50%"],
    ['<<!-- <a href="/50%"> -->', '&lt;<!-- <a href="/50%"> -->', undefined],
    ['<a href="/50%"class="x">', '<a href="/50%25"class="x">', "/50%"],
    ['<!x <a href="/50%">', '<!x <a href="/50%25">', '<!x <a href="/50%">'],
    ['<a href="/ok" href="/50%">', '<a href="/ok">', undefined],
    ['<p>x</p><a href="/50%', '<p>x</p><a href="/50%25', '<a href="/50%'],
  ])("is repaired in %s", (html, repaired, address) => {
    expect(stops(html)).toBe(true);
    expect(read(html)).toEqual({ html: repaired, broken: address === undefined ? [] : [address] });
    expect(stops(repaired)).toBe(false);
  });
});

it.each([
  '<a href="/caf%C3%A9/">', '<a href="/caf&#37;C3&#37;A9/">', '<a href="https://old.example/caf%E9">', '<a href="//old.example/%E9">',
  '<img src="data:image/svg+xml,%E9">', '<a href="/search?q=50%#top">', '<a href="/50%" rel="nofollow external">',
  '<img srcset="https://cdn.example/a%E9.png 1x, /b.png 2x">', '<meta name="description" content="/me is 50% ready">',
  '<meta property="og:description" content="/50%">', '<a title="50%" href="/x">', '<style id="50%">a { color: red }</style>', '<script id="50%" src="/50%.js" id="60%"></script>', '<input name="50%">', '<div style="width:50%">50%</div>',
  '<svg><text><![CDATA[<a href="/50%"> << ]]></text></svg>', '<svg><text><![CDATA[<a href="/50%">', '<p><![CDATA[<b title="/50%"]]></p>',
  '<p>Write <code>href="/50%"</code></p>', '<!-- <a href="/50%"> -->', '<script>const a = `<a href="/50%">`;</script>', '<style>a { width: 50% }</style>',
])("leaves %s alone, as the crawler does", (html) => {
  expect(stops(html)).toBe(false);
  expect(read(html)).toEqual({ html, broken: [] });
});

// Pages of random pieces, the same ones each time. What a person can write, this meets sooner or later.
it("lets the crawler through every page, and changes nothing a browser shows", () => {
  let seed = 554;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  const pick = <T,>(from: readonly T[]): T => from[next(from.length)]!;
  const pieces = ["%", "%E9", "%C3%A9", "%2", "%25", "&#37;", "&#37", "&#x25;", "&percnt;", "&#38;percnt;", "&amp;", "&amp;#37;", "a", "é", "🎨", "/", "?", "#", ",", ", ", " ", "\n", "2x", "..", "https://x.example/", "//", "data:", "\\", "'", "=", ":"];
  const names = ["href", "HREF", "src", "srcset", "id", "name", "content", "property", "rel", "title", "data-x"];
  const value = () => pick(["", "/", "#", "og:image", "external", "/ok"]) + Array.from({ length: next(6) }, () => pick(pieces)).join("");
  const attribute = () => {
    const quote = pick(['"', '"', '"', "'", ""]);
    const text = value();
    return `${pick([" ", "\n", "  "])}${pick(names)}${pick(["=", "=", " = ", "= "])}${quote}${quote === "'" ? text.replaceAll("'", "") : quote ? text : text.replaceAll(/[\s"'=<>`]/g, "") || "x"}${quote}`;
  };
  const tag = () => `<${pick(["a", "A", "img", "meta", "base", "h2", "td", "use", "x-y", "textarea", "title", "script", "style", "svg", "svg", "math", "foreignObject", "p", "select", "/p", "!x", "?php", "br"])}${Array.from({ length: next(4) }, attribute).join("")}${pick([">", ">", ">", " />", ""])}`;
  const chunk = () => pick([tag, tag, tag, tag, () => "50% off", () => "<!-- <a href='/%'> -->", () => "<script>'<a href=\"/%\">'</script>", () => "</textarea>", () => "</title>", () => "</script>", () => "</style>", () => "<title/>", () => "<style/>", () => "</svg>", () => "<![CDATA[<a href='/%'> << ", () => "]]>", () => "\r\n", () => "<", () => '"'])();

  let stopped = 0;
  for (let page = 0; page < 20_000; page++) {
    const html = Array.from({ length: 1 + next(5) }, chunk).join("");
    const repaired = read(html).html;
    if (stops(html)) stopped++;
    if (stops(repaired)) expect([html, repaired]).toBe("a page the crawler gets through");
    if (repaired !== html) expect([html, shown(repaired)]).toEqual([html, shown(html)]);
  }
  expect(stopped).toBeGreaterThan(2_000);
});
