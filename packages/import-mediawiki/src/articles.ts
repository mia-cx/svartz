/** Reads a revision and converts it, keeping back what may not leave the wiki. */
import { Effect } from "effect";
import { isPageFailure, readRevision, type Wiki } from "./client";
import { convertArticle, type ConvertedArticle } from "./convert";
import { withoutAddresses } from "./credit";
import { ConversionFailed, type WikiRequestFailed } from "./errors";
import { findElement, parseBody, relations } from "./html";
import { infoboxFiller } from "./infobox";
import type { Note, Plan } from "./plan";

export interface ReaderContext {
  readonly wiki: Wiki;
  readonly plan: Plan;
  readonly hiddenCategories: ReadonlySet<string>;
  readonly heldFiles: ReadonlySet<string>;
  /** The addresses of people who edited without an account. */
  readonly addresses: ReadonlySet<string>;
}

/** What a revision left on its page. */
export type PageContent = "redirect" | ConvertedArticle;

/** A title however a text spells it: with spaces, underscores or `%20`, in any case. */
export const spellings = (names: readonly string[]): RegExp | undefined => {
  if (names.length === 0) return undefined;
  const escaped = names.map((name) => name.split(/[ _]+/).map((word) =>
    `(?:${word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}|${encodeURIComponent(word).replace(/[.*()]/g, "\\$&")})`).join("(?:[ _]|%20)+"));
  return new RegExp(escaped.join("|"), "giu");
};

/** Reads revisions of one wiki. What one infobox renders to is kept, since most edits leave it as it was. */
export function revisionReader({ wiki, plan, hiddenCategories, heldFiles, addresses }: ReaderContext) {
  const fillInfoboxes = infoboxFiller(wiki);
  const heldNames = spellings([...heldFiles]);
  const clean = (text: string) => withoutAddresses(heldNames ? text.replace(heldNames, "held file") : text, addresses);

  return (note: Note, revision: number): Effect.Effect<PageContent, WikiRequestFailed | ConversionFailed> =>
    Effect.gen(function* () {
      const html = yield* readRevision(wiki, revision);
      if (findElement(parseBody(html), (node) => relations(node).includes("mw:PageProp/redirect"))) return "redirect" as const;
      const infoboxes = yield* fillInfoboxes(html, note.page.title);
      const article = yield* Effect.try({
        try: () => convertArticle({ html, infoboxHtml: infoboxes?.html }, { wiki, plan, note, hiddenCategories, heldFiles }),
        catch: (cause) => new ConversionFailed({ message: `couldn't be converted (${String(cause)})` }),
      });
      return {
        ...article,
        markdown: clean(article.markdown),
        findings: [
          ...article.findings.map((finding) => (finding.kind === "held" ? finding : { ...finding, name: clean(finding.name) })),
          ...(infoboxes?.raw ? [{ kind: "raw-infobox" as const, name: "" }] : []),
        ],
      };
    });
}

/** Whether an error is one revision's own, so the rest can go on without it. */
export const isRevisionFailure = (error: WikiRequestFailed | ConversionFailed): boolean =>
  error instanceof ConversionFailed || isPageFailure(error);
