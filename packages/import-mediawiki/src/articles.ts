/** Reads a revision and converts it, keeping back what may not leave the wiki. */
import { Effect } from "effect";
import { isPageFailure, readRevision, type Wiki } from "./client";
import { convertArticle, type ConvertedArticle } from "./convert";
import { ConversionFailed, type WikiRequestFailed } from "./errors";
import { attribute, findElement, parseBody, relations, titleOf } from "./html";
import { decodeFully, linkChecker, type Held } from "./held";
import { infoboxFiller } from "./infobox";
import type { FilePlaces } from "./file-places";
import { MAIL, ruleFor } from "./fields";
import type { ResolvedMapping } from "./mapping";
import type { Note, Plan } from "./plan";

export interface ReaderContext {
  readonly wiki: Wiki;
  readonly plan: Plan;
  readonly hiddenCategories: ReadonlySet<string>;
  readonly mapping: Pick<ResolvedMapping, "infoboxes" | "blank">;
  readonly held: Held;
  /** Takes the addresses of people who edited without an account out of a text. */
  readonly clean: (text: string) => string;
  /** Holds the places of files that may come over. */
  readonly files?: FilePlaces;
}

/** What a revision left on its page. */
export type PageContent = ConvertedArticle | {
  /** The title of the page it sent readers on to. */
  readonly redirectTo: string;
};


/** Reads revisions of one wiki. What one infobox renders to is kept, since most edits leave it as it was. */
export function revisionReader({ wiki, plan, hiddenCategories, mapping, held, clean, files }: ReaderContext) {
  const heldTitle = (title: string) => {
    const target = plan.find(title);
    return target.kind === "left-out" && target.held ? target.title : undefined;
  };
  const blank = new Set(mapping.blank.map((word) => word.toLowerCase()));
  const mayName = (written: string) => {
    const name = decodeFully(written);
    return !held.isLike(name) && clean(name) === name && !MAIL.test(name);
  };
  const checkLink = linkChecker({ wiki, held, find: plan.find });
  const fillInfoboxes = infoboxFiller(wiki, heldTitle);

  return (note: Note, revision: number): Effect.Effect<PageContent, WikiRequestFailed | ConversionFailed> =>
    Effect.gen(function* () {
      const html = yield* readRevision(wiki, revision);
      const redirect = findElement(parseBody(html), (node) => relations(node).includes("mw:PageProp/redirect"));
      if (redirect) return { redirectTo: titleOf(attribute(redirect, "href") ?? "") };
      const rule = ruleFor(mapping.infoboxes, note.wikiTitle);
      const infoboxes = yield* fillInfoboxes(html, note.wikiTitle, rule);
      const article = yield* Effect.try({
        try: () => convertArticle({ html, infoboxes }, { wiki, plan, note, hiddenCategories, rule, blank, mayName, checkLink, clean, files }),
        catch: (cause) => new ConversionFailed({ message: `couldn't be converted (${String(cause)})` }),
      });
      const heldNames = new Set(infoboxes?.held);
      const cleanField = (value: string) => clean(held.withoutFiles(value, (name) => heldNames.add(name)));
      const markdown = clean(held.withoutFiles(article.markdown, (name) => heldNames.add(name)));
      return {
        ...article,
        markdown,
        fields: Object.fromEntries(Object.entries(article.fields).map(([name, value]) =>
          [name, typeof value === "number" ? value : typeof value === "string" ? cleanField(value) : value.map(cleanField)])),
        findings: [
          ...article.findings.map((finding) => ({ ...finding, name: clean(finding.kind === "held" ? finding.name : held.withoutFiles(finding.name)) })),
          ...[...heldNames].map((name) => ({ kind: "held" as const, name: clean(name) })),
          ...(infoboxes?.raw ? [{ kind: "raw-infobox" as const, name: "" }] : []),
        ],
      };
    });
}

/** Whether an error is one revision's own, so the rest can go on without it. */
export const isRevisionFailure = (error: WikiRequestFailed | ConversionFailed): boolean =>
  error instanceof ConversionFailed || isPageFailure(error);
