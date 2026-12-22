/** Reads a revision and converts it, keeping back what may not leave the wiki. */
import { Effect } from "effect";
import { isPageFailure, readRevision, type History, type Wiki } from "./client";
import { convertArticle, type ConvertedArticle } from "./convert";
import { ConversionFailed, type WikiRequestFailed } from "./errors";
import { findElement, parseBody, relations } from "./html";
import { heldAddresses, type Held } from "./held";
import { infoboxFiller } from "./infobox";
import type { Note, Plan } from "./plan";

export interface ReaderContext {
  readonly wiki: Wiki;
  readonly plan: Plan;
  readonly history: History;
  readonly hiddenCategories: ReadonlySet<string>;
  readonly held: Held;
  /** Takes the addresses of people who edited without an account out of a text. */
  readonly clean: (text: string) => string;
}

/** What a revision left on its page. */
export type PageContent = "redirect" | ConvertedArticle;

/** Reads revisions of one wiki. What one infobox renders to is kept, since most edits leave it as it was. */
export function revisionReader({ wiki, plan, history, hiddenCategories, held, clean }: ReaderContext) {
  const heldTitle = (title: string) => {
    const target = plan.find(title);
    return target.kind === "left-out" && target.held ? target.title : undefined;
  };
  const leadsTo = history.revisions.map((revision) => ({ ...revision, held: heldTitle(revision.title) }));
  const heldAt = heldAddresses({
    wiki, held, heldTitle,
    pages: new Map(leadsTo.map(({ page, held: name }) => [page, name])), revisions: new Map(leadsTo.map(({ id, held: name }) => [id, name])),
  });
  const fillInfoboxes = infoboxFiller(wiki, heldTitle);

  return (note: Note, revision: number): Effect.Effect<PageContent, WikiRequestFailed | ConversionFailed> =>
    Effect.gen(function* () {
      const html = yield* readRevision(wiki, revision);
      if (findElement(parseBody(html), (node) => relations(node).includes("mw:PageProp/redirect"))) return "redirect" as const;
      const infoboxes = yield* fillInfoboxes(html, note.wikiTitle);
      const article = yield* Effect.try({
        try: () => convertArticle({ html, infoboxHtml: infoboxes?.html }, { wiki, plan, note, hiddenCategories, heldAt, clean }),
        catch: (cause) => new ConversionFailed({ message: `couldn't be converted (${String(cause)})` }),
      });
      const heldNames = new Set(infoboxes?.held);
      const markdown = clean(held.withoutFiles(article.markdown, (name) => heldNames.add(name)));
      return {
        ...article,
        markdown,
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
