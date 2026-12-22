/** The addresses of a page the CLI's app prerenders, which SvelteKit has to be able to decode. */
import { expect, it } from "vitest";
import { decodable } from "../app/src/decodable";

const read = (html: string) => {
  const broken: string[] = [];
  return { html: decodable(html, (address) => broken.push(address)), broken };
};

it.each([
  ['<a href="/tags/50%/">', '<a href="/tags/50%25/">', "/tags/50%/"],
  ["<a class='x' href='/%E0%A4%A'>", "<a class='x' href='/%25E0%25A4%25A'>", "/%E0%A4%A"],
  ["<a href=/50%/x>", "<a href=/50%25/x>", "/50%/x"],
  ['<a href="#50%">', '<a href="#50%25">', "#50%"],
  ['<h2 id="50%">', '<h2 id="50%25">', "50%"],
  ['<img alt="a > b" src="100%.png">', '<img alt="a > b" src="100%25.png">', "100%.png"],
  ['<a href="/ok%20/50%">', '<a href="/ok%20/50%25">', "/ok%20/50%"],
])("escapes the stray percent in %s", (html, fixed, address) => {
  expect(read(html)).toEqual({ html: fixed, broken: [address] });
  expect(() => decodeURI(fixed)).not.toThrow();
});

it.each([
  '<a href="/caf%C3%A9/">', '<a href="https://old.example/caf%E9">', '<a href="//old.example/%E9">', '<img src="data:image/svg+xml,%E9">',
  '<a href="/search?q=50%">', '<meta name="description" content="50% off">', '<a title="50%" href="/x">', '<p>Write <code>href="/50%"</code></p>',
])("leaves %s alone", (html) => {
  expect(read(html)).toEqual({ html, broken: [] });
});
