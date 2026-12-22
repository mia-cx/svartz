/**
 * GitHub Flavored Markdown as every Svartz parser reads it: `remark-gfm`, except that a bare URL ends at full-width
 * punctuation. Chinese and Japanese prose puts no space after a URL, so `remark-gfm` links `http://localhost:9090，然后`
 * whole, and a URL with prose for a port fails SvelteKit's prerender. Browser-safe.
 */
import type { Root } from "mdast";
import { findAndReplace } from "mdast-util-find-and-replace";
import type { Code, Construct, State, TokenizeContext } from "micromark-util-types";
import remarkGfm, { type Options } from "remark-gfm";
import type { Processor } from "unified";

// The tokens of GFM's bare URLs, which `remark-gfm` turns into link nodes.
declare module "micromark-util-types" {
  interface TokenTypeMap {
    literalAutolink: "literalAutolink";
    literalAutolinkHttp: "literalAutolinkHttp";
    literalAutolinkWww: "literalAutolinkWww";
  }
}

/** Punctuation that ends a sentence, clause, bracket or quote in Chinese and Japanese, so never a bare URL's own. */
const FULL_WIDTH = "，。、；：？！（）［］｛｝【】〖〗〔〕《》〈〉「」『』“”｡､｢｣";
/** What a bare URL starts with, and how many characters tell. */
const PREFIX = /^(?:http|www\.)/i;
const PREFIX_LENGTH = 4;
/** A bare URL's host, as `remark-gfm` reads it: anything but whitespace, punctuation and symbols, or one of `-._`. */
const HOST = /^(?:https?:\/\/(?![\p{P}\p{S}])|www\.)((?:[-._]|[^\s\p{P}\p{S}])+)/iu;
/** Punctuation GFM leaves out of a bare URL's end. A `)` there stays when it closes a `(` of the URL. */
const TRAIL = /(?:[!"'*,.:;?\]_~]|&[a-z]+;)+$/i;
/** URLs `remark-gfm` finds in text its tokenizer passed over: after `（`, or inside brackets that make no link. */
const URL_IN_TEXT = new RegExp(
  `(?<=^|[\\s\\p{P}\\p{S}])(?:https?://[-\\w]+\\.|www\\.)[^\\s<${FULL_WIDTH}]*(?=[${FULL_WIDTH}])`, "giu",
);

const count = (text: string, character: string) => text.split(character).length - 1;

/** The bare URL that `text`, which runs up to full-width punctuation, starts with, or `undefined` when GFM links none. */
function bareUrl(text: string): string | undefined {
  let url = text.replace(TRAIL, "");
  while (url.endsWith(")") && count(url, ")") > count(url, "(")) url = url.slice(0, -1).replace(TRAIL, "");
  const host = HOST.exec(url)?.[1];
  // GFM allows no underscore in a host's last two labels.
  if (!host || host.split(".").slice(-2).some((label) => label.includes("_"))) return;
  return url;
}

/** Whether an open `[` precedes, which may yet become a link: GFM links no bare URL there. */
const inOpenLabel = (context: TokenizeContext) =>
  context.events.some(([, token]) => (token.type === "labelLink" || token.type === "labelImage") && !token._balanced);

/** Links a bare URL that full-width punctuation ends, and leaves any other to `remark-gfm`'s own construct. */
function boundedAutolink(token: "literalAutolinkHttp" | "literalAutolinkWww", follows: (previous: Code) => boolean): Construct {
  return {
    name: "svartzBoundedAutolink",
    previous: follows,
    tokenize(effects, ok, nok) {
      const context = this;
      let url = "";
      let left = 0;

      /** Reads ahead to the full-width punctuation. Only a check, so it consumes nothing. */
      const lookahead: Construct = {
        partial: true,
        tokenize(ahead, found, none) {
          let text = "";
          const read: State = (code) => {
            // Micromark's line endings and tabs are below zero, and the end of the file is null.
            if (code === null || code < 0) return none(code);
            const character = String.fromCharCode(code);
            if (/[\s<]/.test(character)) return none(code);
            if (FULL_WIDTH.includes(character)) {
              url = bareUrl(text) ?? "";
              if (!url) return none(code);
              ahead.exit(token);
              return found(code);
            }
            text += character;
            if (text.length === PREFIX_LENGTH && !PREFIX.test(text)) return none(code);
            ahead.consume(code);
            return read;
          };
          return (code) => {
            ahead.enter(token);
            return read(code);
          };
        },
      };

      const start: State = (code) => {
        effects.enter("literalAutolink");
        effects.enter(token);
        left = url.length;
        return take(code);
      };
      const take: State = (code) => {
        if (left === 0) {
          effects.exit(token);
          effects.exit("literalAutolink");
          return ok(code);
        }
        left -= 1;
        effects.consume(code);
        return take;
      };
      return (code) => follows(context.previous) && !inOpenLabel(context)
        ? effects.check(lookahead, start, nok)(code)
        : nok(code);
    },
  };
}

/** What may precede a URL, as GFM has it: a line start, or a character `allowed` matches. */
const after = (allowed: RegExp) => (previous: Code) =>
  previous === null || previous < 0 || allowed.test(String.fromCharCode(previous));
const http = boundedAutolink("literalAutolinkHttp", after(/[^a-z]/i));
const www = boundedAutolink("literalAutolinkWww", after(/[\s(*_[\]~]/));

function linkUrlsInText(tree: Root): void {
  findAndReplace(tree, [URL_IN_TEXT, (text: string) => {
    const url = bareUrl(text);
    if (!url) return false;
    const href = /^www/i.test(url) ? `http://${url}` : url;
    return [
      { type: "link", title: null, url: href, children: [{ type: "text", value: url }] },
      ...(url === text ? [] : [{ type: "text" as const, value: text.slice(url.length) }]),
    ];
  }], { ignore: ["link", "linkReference"] });
}

/** `remark-gfm`, whose bare URLs end at full-width punctuation. Takes the same options. */
export default function gfm(this: Processor, options?: Options | null): void {
  const data = this.data();
  // Each runs before remark-gfm's own: tree transforms run in the order given, and the last constructs given go first.
  (data.fromMarkdownExtensions ??= []).push({ transforms: [linkUrlsInText] });
  remarkGfm.call(this, options);
  // The character codes of `H`, `h`, `W` and `w`.
  data.micromarkExtensions!.push({ text: { 72: http, 104: http, 87: www, 119: www } });
}
