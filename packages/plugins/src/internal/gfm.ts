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
  interface Token {
    _gfmAutolinkLiteralWalkedInto?: boolean;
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
const TRAIL = "!\"'*,.:;?]_~";
/** Whole runs of text that full-width punctuation ends, matched only from their start so each is read once. */
const BOUNDED_RUN = new RegExp(`(?<=^|[\\s<${FULL_WIDTH}])[^\\s<${FULL_WIDTH}]+(?=[${FULL_WIDTH}])`, "gu");
/** The text up to the first whitespace, `<` or full-width punctuation, so all that a URL at its start may take. */
const UNBROKEN_RUN = new RegExp(`^[^\\s<${FULL_WIDTH}]*`, "u");
/** Where `remark-gfm` starts a URL in text its tokenizer passed over: after `（`, or inside brackets that make no link. */
const URL_START_IN_TEXT = /(?<=^|[\s\p{P}\p{S}])(?:https?:\/\/[-\w]+\.|www\.)/giu;

const count = (text: string, character: string) => text.split(character).length - 1;

/** `text` without the punctuation GFM leaves out of a bare URL's end. */
function trimTrail(text: string): string {
  let end = text.length;
  let unopened: number | undefined;
  while (end > 0) {
    const last = text[end - 1]!;
    if (last === ")") {
      unopened ??= count(text, ")") - count(text, "(");
      if (unopened <= 0) break;
      unopened -= 1;
      end -= 1;
    } else if (last === ";") {
      // A character reference such as `&amp;` goes whole.
      let start = end - 1;
      while (/[a-z]/i.test(text[start - 1] ?? "")) start -= 1;
      end = start < end - 1 && text[start - 1] === "&" ? start - 1 : end - 1;
    } else if (TRAIL.includes(last)) end -= 1;
    else break;
  }
  return text.slice(0, end);
}

/** The bare URL that `text`, which runs up to full-width punctuation, starts with, or `undefined` when GFM links none. */
function bareUrl(text: string): string | undefined {
  // Most text that starts no URL fails here, before the rest of it is read.
  if (!HOST.test(text)) return;
  // `](` and `][` may close a label, so GFM ends a URL there.
  const label = text.search(/\][([]/);
  const url = trimTrail(label < 0 ? text : text.slice(0, label));
  const host = HOST.exec(url)?.[1];
  // GFM allows no underscore in a host's last two labels.
  if (!host || host.split(".").slice(-2).some((part) => part.includes("_"))) return;
  return url;
}

/** Whether an open `[` precedes, which may yet become a link: GFM links no bare URL there. */
function inOpenLabel({ events }: TokenizeContext): boolean {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const token = events[index]![1];
    if ((token.type === "labelLink" || token.type === "labelImage") && !token._balanced) return true;
    // Marked by an earlier scan, `remark-gfm`'s or this one, that found no open `[` before it.
    if (token._gfmAutolinkLiteralWalkedInto) break;
  }
  const last = events.at(-1);
  if (last) last[1]._gfmAutolinkLiteralWalkedInto = true;
  return false;
}

/** Text from `start`, where a URL seemed to begin, up to whitespace, `<` or full-width punctuation. */
interface Run {
  readonly start: number;
  readonly text: string;
  /** Whether full-width punctuation ends it. */
  readonly bounded: boolean;
}
/** The last run each tokenizer read ahead, so a run with many URL starts is read once. */
const runs = new WeakMap<TokenizeContext, Run>();

/** Links a bare URL that full-width punctuation ends, and leaves any other to `remark-gfm`'s own construct. */
function boundedAutolink(token: "literalAutolinkHttp" | "literalAutolinkWww", follows: (previous: Code) => boolean): Construct {
  return {
    name: "svartzBoundedAutolink",
    previous: follows,
    tokenize(effects, ok, nok) {
      const context = this;
      let offset = 0;
      let left = 0;

      /** Reads the run ahead. Only a check, so it consumes nothing. */
      const lookahead: Construct = {
        partial: true,
        tokenize(ahead, found, none) {
          let text = "";
          const read: State = (code) => {
            // Micromark's line endings and tabs are below zero, and the end of the file is null.
            const character = code === null || code < 0 ? " " : String.fromCharCode(code);
            const bounded = FULL_WIDTH.includes(character);
            if (bounded || /[\s<]/.test(character)) {
              runs.set(context, { start: offset, text, bounded });
              if (!bounded) return none(code);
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
        const run = runs.get(context)!;
        const url = run.bounded && !inOpenLabel(context) && bareUrl(run.text.slice(offset - run.start));
        if (!url) return nok(code);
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
      return (code) => {
        if (!follows(context.previous)) return nok(code);
        offset = context.now().offset;
        const run = runs.get(context);
        const known = run && run.start <= offset && offset < run.start + run.text.length;
        return known ? start(code) : effects.check(lookahead, start, nok)(code);
      };
    },
  };
}

/** What may precede a URL, as GFM has it: a line start, or a character `allowed` matches. */
const after = (allowed: RegExp) => (previous: Code) =>
  previous === null || previous < 0 || allowed.test(String.fromCharCode(previous));
const http = boundedAutolink("literalAutolinkHttp", after(/[^a-z]/i));
const www = boundedAutolink("literalAutolinkWww", after(/[\s(*_[\]~]/));

function linkUrlsInText(tree: Root): void {
  findAndReplace(tree, [BOUNDED_RUN, (run: string) => {
    for (const { index } of run.matchAll(URL_START_IN_TEXT)) {
      const url = bareUrl(run.slice(index));
      if (!url) continue;
      const text = (value: string) => (value ? [{ type: "text" as const, value }] : []);
      const href = /^www/i.test(url) ? `http://${url}` : url;
      return [
        ...text(run.slice(0, index)),
        { type: "link", title: null, url: href, children: text(url) },
        ...text(run.slice(index + url.length)),
      ];
    }
    return false;
  }], { ignore: ["link", "linkReference"] });
}

/** A tokenizer of remark-parse 8, which mdsvex bundles: it eats what it reads off the start of `value`. */
type LegacyTokenizer = (this: unknown, eat: unknown, value: string, silent?: boolean) => unknown;
interface LegacyParser {
  readonly prototype: { readonly inlineTokenizers: { url: LegacyTokenizer } };
}

/** Gives the parser that reads `.svx` notes the same end for a bare URL. It takes no micromark extensions, so it never sees those below. */
function boundLegacyUrls({ prototype: { inlineTokenizers } }: LegacyParser): void {
  const { url } = inlineTokenizers;
  const bounded: LegacyTokenizer = function (eat, value, silent) {
    return url.call(this, eat, UNBROKEN_RUN.exec(value)![0], silent);
  };
  // The parser also reads properties of the tokenizer: where to look for a URL, and that none starts inside a link.
  inlineTokenizers.url = Object.assign(bounded, url);
}

/** `remark-gfm`, whose bare URLs end at full-width punctuation. Takes the same options. */
export default function gfm(this: Processor, options?: Options | null): void {
  const { Parser } = this as { readonly Parser?: unknown };
  if (Parser) boundLegacyUrls(Parser as LegacyParser);
  const data = this.data();
  // Tree transforms run in the order given, so this one goes before remark-gfm's own.
  (data.fromMarkdownExtensions ??= []).push({ transforms: [linkUrlsInText] });
  remarkGfm.call(this, options);
  // The character codes of `H`, `h`, `W` and `w`, whose first construct is GFM's email addresses. Those keep precedence
  // (`www.support@example.org`), and bounded URLs come before GFM's own.
  const constructs = data.micromarkExtensions!.at(-1)!.text!;
  for (const [code, construct] of [[72, http], [104, http], [87, www], [119, www]] as const) {
    const [email, ...urls] = [constructs[code] ?? []].flat();
    constructs[code] = [...(email ? [email] : []), construct, ...urls];
  }
}
