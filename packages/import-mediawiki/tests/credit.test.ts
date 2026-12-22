import { expect, it } from "vitest";
import { mayHoldAddress, withoutAddresses } from "../src/credit";

// Addresses reserved for documentation, and two that nobody can have.
it.each([
  ["By 203.0.113.7.", "By Anonymous."],
  ["[x](https://small.example/wiki/User:2001:DB8:0:0:0:0:0:7)", "[x](https://small.example/wiki/User:Anonymous)"],
  ["Special:Contributions/2001%3ADB8%3A%3A7%3A0/64", "Special:Contributions/Anonymous/64"],
  ["2001:db8::7:0: hello, dead:2001:db8::7:0", "Anonymous: hello, Anonymous"],
  ["(2001:db8:0:0:0:0:203.0.113.7).", "(Anonymous)."],
  ["\\~2026-12345 and %7E2026-12345-67", "Anonymous and Anonymous"],
  ["Category:Edits%20by%20203.0.113.7%2C%202001:db8::7:0%20and%202001%3ADB8%3A%3A7%3A0", "Category:Edits%20by%20Anonymous%2C%20Anonymous%20and%20Anonymous"],
  ["User talk:0.0.0.1, known 0.0.0.2", "User talk:Anonymous, known Anonymous"],
])("takes the address out of %s", (text, clean) => {
  expect(withoutAddresses(text, new Set(["0.0.0.2"]))).toBe(clean);
  expect(mayHoldAddress(text)).toBe(true);
});

it.each([
  "Version 1.4.4.9 of 12:30:45", "std::vector and a::b", "https://wplace.live/?lat=17.82894390635299&lng=77.80297851562497",
  "In 2026-12345 or so: cafe, bed", "Ratio 16:9",
])("leaves %s as it is", (text) => expect(withoutAddresses(text, new Set())).toBe(text));
