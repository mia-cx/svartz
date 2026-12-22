/**
 * Who made an edit, as git may keep it for good. The address of someone who edited without an account must never get
 * that far, so everything here leaves out whatever it isn't sure of.
 */
import { isIPv4, isIPv6 } from "node:net";

export const ANONYMOUS = "Anonymous";

/** A temporary account, which stands for an address: `~2026-12345`. */
const TEMPORARY = /^~\d{4}-\d+(?:-\d+)*$/;
/** Links encode the `~`, and Markdown escapes it. */
const TEMPORARY_IN_TEXT = /(?:\\?~|%7e)\d{4}-\d+(?:-\d+)*/gi;
/** The digits of an encoded character, as in `by%20203.0.113.7`, are no part of what follows. */
const FOUR_NUMBERS = /(?:(?<=%[0-9a-f]{2})|(?<![\d.]))\d{1,3}(?:\.\d{1,3}){3}(?!\.?\d)/gi;
/** What an IPv6 address is written with. Links may encode its colons. */
const HEX_AND_COLONS = /(?<!%)(?<!%[0-9a-f])(?:[0-9a-f.:]|%3a)+/gi;
const colons = (run: string) => run.replace(/%3a/gi, ":");

/** Whether `text` holds anything that may be an address. Errs on the side of yes: `12:30:45` counts. */
export const mayHoldAddress = (text: string): boolean =>
  text.search(TEMPORARY_IN_TEXT) >= 0 || text.search(FOUR_NUMBERS) >= 0 ||
  (text.match(HEX_AND_COLONS) ?? []).some((run) => colons(run).split(":").length > 2);

/** Whether a user name stands for someone without an account. A wiki moved from elsewhere marks names as `old>Name`. */
export const isAddressName = (name: string): boolean => {
  const own = name.replace(/^.*>/, "");
  // Some old wikis hid the end of an address: `203.0.113.xxx`.
  return isIPv4(own.replace(/\.xxx$/i, ".0")) || isIPv6(own) || TEMPORARY.test(own);
};

/** What tells an address in an article from a version number: its use as a user name, or a part no version has. */
const LARGEST_VERSION_PART = 99;
const NAMES_A_USER = /(?:user(?:[ _]talk)?|contributions|contribs)[:/|]\s*$/i;

/** A run of hex digits and colons without the longest IPv6 address in it, wherever it starts: `User:2001:db8::7:`. */
function withoutIPv6(run: string): string {
  const groups = colons(run).split(":");
  // Two groups and a double colon can be code, such as `a::b`.
  for (let length = groups.length; length > 2; length--) {
    for (let start = 0; start + length <= groups.length; start++) {
      const candidate = groups.slice(start, start + length);
      const address = candidate.join(":").replace(/\.$/, "");
      if (candidate.filter(Boolean).length < 3 || !isIPv6(address)) continue;
      const before = groups.slice(0, start).join(":"), after = groups.slice(start + length).join(":");
      return `${before}${start > 0 ? ":" : ""}${ANONYMOUS}${start + length < groups.length ? `:${withoutIPv6(after)}` : ""}`;
    }
  }
  return run;
}

/**
 * An article's text without the addresses of anonymous editors: those `known` to have edited the wiki, and anything else
 * that reads as one. Four small numbers, as in version 1.4.4.9, stay unless they name a user.
 */
export function withoutAddresses(text: string, known: ReadonlySet<string>): string {
  return text
    .replace(TEMPORARY_IN_TEXT, ANONYMOUS)
    .replace(HEX_AND_COLONS, (run) => (known.has(colons(run).toLowerCase()) ? ANONYMOUS : withoutIPv6(run)))
    .replace(FOUR_NUMBERS, (address: string, offset: number, whole: string) =>
      (known.has(address) || address.split(".").some((part) => Number(part) > LARGEST_VERSION_PART) ||
        NAMES_A_USER.test(whole.slice(Math.max(0, offset - 40), offset)) ? ANONYMOUS : address));
}

/** Someone as git names them. */
export interface Person {
  readonly name: string;
  readonly email: string;
}

/**
 * An address on the source wiki's domain that nobody can receive mail at or claim. Its own subdomain keeps it apart
 * from the ones Svartz gives a site's accounts, `<handle>@users.noreply.<host>`, should the site take over the domain.
 */
const mailbox = (local: string, host: string) => `${local}@mediawiki.noreply.${host}`;

/** Characters that end a name in git, break its line, or change the direction of what follows. */
const UNSAFE_IN_NAME = /[<>\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu;

/** An edit's author. The user's number keeps two names apart that lose the same characters. */
export function author(user: { readonly name?: string; readonly id: number }, host: string): Person {
  if (user.name === undefined) return { name: ANONYMOUS, email: mailbox("anonymous", host) };
  const name = user.name.replace(/\s+/g, " ").replace(UNSAFE_IN_NAME, "").trim();
  const plain = name.replace(/[^A-Za-z0-9_-]+/g, "");
  return {
    // Git drops a name of nothing but punctuation.
    name: /[\p{L}\p{N}\p{S}]/u.test(name) ? name : `User ${user.id}`,
    email: mailbox(plain ? `${user.id}+${plain}` : String(user.id), host),
  };
}

/** The importer, which commits what others wrote. */
export const importer = (host: string): Person => ({ name: "Svartz import", email: mailbox("import", host) });

/** GitHub acts on `#12` and `@name` in a commit message. A word joiner takes them apart. */
export const quiet = (text: string): string => text.replace(/([@#])(?=[\w-])/g, "$1\u2060");

/** An edit summary as a commit's first line, or undefined when it says nothing. */
export function commitSummary(summary: string): string | undefined {
  const text = summary
    .replace(/\/\*\s*(.*?)\s*\*\/\s*/g, (_section, name: string) => (name ? `${name}: ` : ""))
    .replace(/\[\[:?(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/[\s\p{Cc}]+/gu, " ").trim().replace(/:$/, "");
  return quiet(text) || undefined;
}
