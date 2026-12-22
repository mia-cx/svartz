/** The notes the importer writes about the import itself: what needs a person's eye, and the licence the text is under. */
import type { Wiki } from "./client";
import type { Finding, FindingKind } from "./convert";
import { frontmatter } from "./frontmatter";
import { LICENCE_NOTE, REPORT_NOTE, type Note, type Plan } from "./plan";

/** Past this many, a list of articles says how many more there are. */
const LISTED = 10;

export interface ReportInput {
  readonly wiki: Wiki;
  readonly plan: Plan;
  readonly date: string;
  readonly written: readonly Note[];
  readonly existing: readonly Note[];
  readonly failed: readonly { readonly note: Note; readonly reason: string }[];
  readonly findings: readonly { readonly note: Note; readonly finding: Finding }[];
}

const link = (note: Note) => `[[${note.path}]]`;
const count = (amount: number, one: string, many = `${one}s`) => `${amount} ${amount === 1 ? one : many}`;
const escape = (value: string) => value.replace(/[\\`*_[\]<>#$=%|~]/g, "\\$&");

const articles = (notes: readonly Note[]) =>
  notes.slice(0, LISTED).map(link).join(", ") + (notes.length > LISTED ? ` and ${notes.length - LISTED} more` : "");

const FINDINGS: Record<FindingKind, readonly [heading: string, explanation: string]> = {
  template: ["Templates", "The mapping doesn't cover these. Articles keep what each one showed, as ordinary text."],
  extension: ["Extensions", "The importer has no rule for these. Articles keep what each one showed."],
  "missing-file": ["Missing files", "Articles use these files and the wiki doesn't have them."],
  "raw-infobox": ["Infoboxes kept as wikitext", "The wiki wouldn't render their values, so links in them are still written its way."],
  "wiki-error": ["Errors on the wiki", "The wiki showed these messages inside articles, so the notes hold them too."],
  "html-table": ["Tables kept as HTML", "Markdown has no merged cells, coloured cells, or lists and captioned images inside a cell."],
  "left-out-article": ["Links to articles left out", "These links show as missing until the article comes over."],
  "unwritten-article": ["Links to articles nobody wrote", "They were red links on the wiki."],
};

/** The import report. Private, so it never reaches the published site. */
export function writeReport({ wiki, plan, date, written, existing, failed, findings }: ReportInput): string {
  const sections: string[] = [];
  const section = (heading: string, explanation: string, items: readonly string[]) => {
    if (items.length > 0) sections.push(`## ${heading}\n\n${explanation}\n\n${items.map((item) => `- ${item}`).join("\n")}`);
  };

  section("Not imported", "The wiki didn't deliver these, or they couldn't be converted. Import again to retry them.",
    failed.map(({ note, reason }) => `${escape(note.page.title)}: ${escape(reason)}`));
  section("Held", "The mapping file holds these for a decision.", plan.held.map(escape));
  section("Skipped", "The mapping file leaves these out.", plan.skipped.map(escape));
  section("Already in the vault", "A note with this name was there before, and was left as it is.", existing.map(link));
  section("Renamed", "A file can't have the article's name, or another note had it. The old name still finds the note.",
    plan.renamed.map((note) => `${escape(note.page.title)} is now ${link(note)}`));
  section("Empty articles", "The wiki has nothing in these.", written.filter((note) => note.page.empty).map(link));
  section("Redirects left out", "They lead to no imported article.",
    plan.deadRedirects.map(({ from, to }) => `${escape(from)} → ${escape(to)}`));

  for (const [kind, [heading, explanation]] of Object.entries(FINDINGS)) {
    const byName = new Map<string, Note[]>();
    for (const { note, finding } of findings) {
      if (finding.kind === kind) byName.set(finding.name, [...byName.get(finding.name) ?? [], note]);
    }
    section(heading, explanation, [...byName]
      .sort(([a, one], [b, other]) => other.length - one.length || a.localeCompare(b))
      .flatMap(([name, notes]) => (name ? [`${escape(name)}, in ${articles(notes)}`] : notes.map(link))));
  }

  const summary = `${count(written.length, "article")} imported from [${escape(wiki.name)}](${homeUrl(wiki)}) on ${date}.`;
  return `${frontmatter({ title: REPORT_NOTE, private: true })}\n${[summary, ...sections].join("\n\n")}\n`;
}

const homeUrl = (wiki: Wiki) => wiki.articleUrl.replace("$1", () => encodeURIComponent(wiki.mainPage.replaceAll(" ", "_")));

/** The note that credits the source wiki, published with the articles because their licence asks for it. */
export function writeLicence(wiki: Wiki, date: string): string {
  const { name, url } = wiki.licence;
  const source = `[${escape(wiki.name)}](${homeUrl(wiki)})`;
  const terms = name || url
    ? `The articles imported from ${source} are available under ${url ? `[${escape(name || url)}](${url})` : `the licence ${escape(name)}`}.`
    : `The articles in this vault come from ${source}, which states no licence for them.`;
  return `${frontmatter({ title: LICENCE_NOTE })}\n${terms} Each article's history on that wiki names the people who wrote it.\n\n` +
    `They were converted to Markdown on ${date} and may have changed since.\n`;
}
