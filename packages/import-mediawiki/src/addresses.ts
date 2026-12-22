/** Finds the addresses of the people who edited without an account, which the import knows exactly, however a text writes them. */
import { isIPv6 } from "node:net";
import { ANONYMOUS } from "./credit";

/** A part of a text, from its first character up to the one after its last. */
type Span = readonly [start: number, end: number];

/** One character as a link, HTML or Markdown writes it: `%2E`, `&#46;`, `\.`. */
const WRITTEN_CHARACTER = /%([0-9a-f]{2})|&#(?:x([0-9a-f]{1,6})|(\d{1,7}));|\\([!-/:-@[-`{-~])/gi;
/** Links in links are encoded once more at each level. */
const LEVELS = 3;

/** Numbers with something between them, as in an IPv4 address, a temporary account, or either in a file name or tag. */
const NUMBERS = /(?:\d+|xxx)(?:[.-](?:\d+|xxx))+/gi;
/** An IPv6 address with whatever is before and after it. Its last part may be an IPv4 address. */
const HEX_GROUPS = /[0-9a-f]*(?:[:-][0-9a-f]*){2,}(?:\.\d+)*/gi;
const LONGEST_NUMBERS = 6, SHORTEST_IPV6 = 3, LONGEST_IPV6 = 9;

/** The one way to write an IPv6 address: `2001:DB8:0:0:0:0:0:7` is `2001:db8::7`. */
const shortest = (address: string) => new URL(`http://[${address}]`).hostname.slice(1, -1);

/** Every run of `shortest` to `longest` neighbours among the parts of a match, the longest first. */
function* neighbours(match: RegExpExecArray, separator: RegExp, shortest: number, longest: number): Generator<{ parts: string[]; span: Span }> {
  const parts = match[0].split(separator);
  const starts = [match.index];
  for (const part of parts) starts.push(starts.at(-1)! + part.length + 1);
  for (let length = Math.min(longest, parts.length); length >= shortest; length--) {
    for (let from = 0; from + length <= parts.length; from++) {
      yield { parts: parts.slice(from, from + length), span: [starts[from]!, starts[from + length]! - 1] };
    }
  }
}

/** Takes the addresses in `known` out of a text, whatever stands next to them except more of a number. */
export function knownAddresses(known: Iterable<string>): (text: string) => string {
  const addresses = new Set([...known].map((address) => (isIPv6(address) ? shortest(address) : address.toLowerCase())));

  function findIn(text: string): Span[] {
    const found: Span[] = [];
    for (const match of text.matchAll(NUMBERS)) {
      for (const { parts, span: [start, end] } of neighbours(match, /[.-]/, 2, LONGEST_NUMBERS)) {
        if (parts.length === 4 && addresses.has(parts.join(".").toLowerCase())) found.push([start, end]);
        else if (addresses.has(`~${parts.join("-")}`)) found.push([text[start - 1] === "~" ? start - 1 : start, end]);
      }
    }
    for (const match of text.matchAll(HEX_GROUPS)) {
      for (const { parts, span: [start, end] } of neighbours(match, /[:-]/, SHORTEST_IPV6, LONGEST_IPV6)) {
        const whole = parts.join(":");
        for (const candidate of new Set([whole, whole.replace(/\..*$/, "")])) {
          if (isIPv6(candidate) && addresses.has(shortest(candidate))) found.push([start, end - (whole.length - candidate.length)]);
        }
      }
    }
    return found;
  }

  /** Looks at the text as it is and as each level of encoding reads. */
  function findAtEveryLevel(text: string, levels: number): Span[] {
    const found = findIn(text);
    if (levels === 0 || text.search(WRITTEN_CHARACTER) < 0) return found;
    let read = "", last = 0;
    /** Where each character that was read stands in the text. */
    const places: number[] = [];
    const take = (characters: string, from: number, isOne: boolean) => {
      for (let index = 0; index < characters.length; index++) places.push(isOne ? from : from + index);
      read += characters;
    };
    for (const match of text.matchAll(WRITTEN_CHARACTER)) {
      const [whole, percent, hex, decimal, escaped] = match;
      take(text.slice(last, match.index), last, false);
      const code = percent ?? hex;
      take(escaped ?? String.fromCharCode(code === undefined ? Number(decimal) : Number.parseInt(code, 16)), match.index, true);
      last = match.index + whole.length;
    }
    take(text.slice(last), last, false);
    places.push(text.length);
    return [...found, ...findAtEveryLevel(read, levels - 1).map(([start, end]): Span => [places[start]!, places[end]!])];
  }

  return (text) => {
    if (addresses.size === 0) return text;
    let result = "", last = 0;
    for (const [start, end] of findAtEveryLevel(text, LEVELS).sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
      if (start >= last) result += text.slice(last, start) + ANONYMOUS;
      last = Math.max(last, end);
    }
    return result + text.slice(last);
  };
}
