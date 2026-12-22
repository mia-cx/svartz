import { expect, it } from "vitest";
import { tagAddress } from "../../src/internal/slug";

it.each([
  ["Fire", "fire"], ["c++", "c++"], ["old maps", "old maps"], ["año/día", "año/día"], ["v1.2", "v1.2"],
  ["100%", "100-percent"], ["%", "percent"], ["50% off", "50-percent-off"], ["C#", "c-sharp"], ["c#/.NET", "c-sharp/.net"],
  ["what?", "what"], ["a?b", "a-b"], ["a#b", "a-b"], ["a\\b", "a-b"],
  ["a//b", "a/b"], ["/a/", "a"], ["../x", "x"], ["a/./b", "a/b"], ["50%/index", "50-percent/index-category"], ["index", "index-category"], ["a/index", "a/index-category"], ["reindex", "reindex"], ["..", ""], ["/", ""], ["?", ""],
])("gives the tag %s the address %s", (tag, address) => {
  expect(tagAddress(tag)).toBe(address);
  expect(new URL(`https://wiki.example/tags/${address}/`).pathname).toBe(encodeURI(address ? `/tags/${address}/` : "/tags//"));
});
