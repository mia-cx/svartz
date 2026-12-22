/** The notes the importer writes about the import itself: what needs a person's eye, and the licence the text is under. */
import { articleAddress, type Wiki } from "./client";
import type { Finding, FindingKind } from "./convert";
import { frontmatter, ORIGIN_FIELD } from "./frontmatter";
import { megabytes } from "./file-moves";
import type { Caught } from "./gate";
import { LICENCE_NOTE, REPORT_NOTE, type Note, type Plan } from "./plan";

/** Past this many, a list of articles says how many more there are. */
const LISTED = 10;

/** The edits an import with history brought over. */
export interface HistoryCounts {
  readonly imported: number;
  /** How many people with an account made them. */
  readonly authors: number;
  /** How many were made without an account, or by someone the wiki hides. */
  readonly anonymous: number;
  /** How many the wiki hides, which stayed there. */
  readonly hidden: number;
  /** Edits credited without what they changed, because the wiki didn't deliver it or it couldn't be converted. */
  readonly unread: number;
  /** Edit summaries left out because they may name something held or an address. */
  readonly withheldSummaries: number;
}

/** An article whose note changed in the vault since it was imported. */
export interface LocalChange {
  readonly title: string;
  readonly isDeleted: boolean;
  /** How many newer edits the wiki has, which stayed there. */
  readonly withheld: number;
}

/** What became of the wiki's files. */
export interface FileOutcome {
  /** How many were uploaded, and how large they are together. */
  readonly brought: number;
  readonly bytes: number;
  /** Files that keep their address on the wiki, and the notes that show them. */
  readonly staying: readonly FileProblem[];
  /** Files that notes name and the site doesn't show. */
  readonly missing: readonly FileProblem[];
  /** Files with a new version that only a person can tell where it goes. */
  readonly unclear: readonly FileProblem[];
}

export interface FileProblem {
  readonly name: string;
  readonly reason: string;
  readonly notes: readonly Note[];
}

export interface ReportInput {
  readonly wiki: Wiki;
  readonly plan: Plan;
  readonly date: string;
  readonly written: readonly Note[];
  readonly existing: readonly Note[];
  readonly nameTaken: readonly Note[];
  /** Articles whose notes changed here since the last import. */
  readonly changedHere?: readonly LocalChange[];
  /** Held articles whose edits are in the repository from before they were held. */
  readonly heldHere?: readonly string[];
  readonly history?: HistoryCounts;
  /** For an import that brings files. */
  readonly files?: FileOutcome;
  readonly failed: readonly { readonly note: Note; readonly reason: string }[];
  readonly findings: readonly { readonly note: Note; readonly finding: Finding }[];
  /** What the last check took out. */
  readonly caught: readonly Caught[];
}

const link = (note: Note) => `[[${note.path}]]`;
const count = (amount: number, one: string, many = `${one}s`) => `${amount} ${amount === 1 ? one : many}`;
export const escape = (value: string) => value.replace(/[\\`*_[\]<>#$=%|~]/g, "\\$&");

const problem = ({ name, reason, notes }: FileProblem) => `${escape(name)}: ${escape(reason)}${notes.length > 0 ? `, in ${articles(notes)}` : ""}`;
const articles = (notes: readonly Note[]) =>
  notes.slice(0, LISTED).map(link).join(", ") + (notes.length > LISTED ? ` and ${notes.length - LISTED} more` : "");

const FINDINGS: Record<Exclude<FindingKind, "held" | "wiki-address">, readonly [heading: string, explanation: string]> = {
  template: ["Templates", "The mapping doesn't cover these. Articles keep what each one showed, as ordinary text."],
  extension: ["Extensions", "The importer has no rule for these. Articles keep what each one showed."],
  "unmapped-parameter": ["Infobox values without a field", "The mapping file has no field for these. What the wiki showed of them stays in the article."],
  "unread-value": ["Infobox values to fill in by hand", "Their fields can't hold these as the wiki writes them, so they stay in the article's infobox."],
  "missing-file": ["Missing files", "Articles use these files and the wiki doesn't have them."],
  "raw-infobox": ["Infoboxes kept as wikitext", "The wiki wouldn't render their values, so links in them are still written its way."],
  "wiki-error": ["Errors on the wiki", "The wiki showed these messages inside articles, so the notes hold them too."],
  "html-table": ["Tables kept as HTML", "Markdown has no merged cells, coloured cells, or lists and captioned images inside a cell."],
  "gallery-link": ["Links in gallery captions", "A gallery's captions are plain text, so these lost their links."],
  "left-out-article": ["Links to articles left out", "These links show as missing until the article comes over."],
  "unwritten-article": ["Links to articles nobody wrote", "They were red links on the wiki."],
};

const CAUGHT: Record<Caught["kind"], string> = { address: "The address of someone without an account", link: "A link to the source wiki" };
const PLACES: Record<Caught["place"], string> = { text: "in", name: "in a file's name", message: "in an edit summary", author: "in an author's name" };

/** The import report. Private, so it never reaches the published site. */
export function writeReport({ wiki, plan, date, written, existing, nameTaken, changedHere = [], heldHere = [], history, files, failed, findings, caught }: ReportInput): string {
  const sections: string[] = [];
  const section = (heading: string, explanation: string, items: readonly string[]) => {
    if (items.length > 0) sections.push(`## ${heading}\n\n${explanation}\n\n${items.map((item) => `- ${item}`).join("\n")}`);
  };

  section("Not imported", "The wiki didn't deliver these, or they couldn't be converted. Import again to retry them.",
    failed.map(({ note, reason }) => `${escape(note.title)}: ${escape(reason)}`));
  section("Name taken", "These didn't come over: a note that isn't from this wiki has their name. Rename the note and import again.",
    nameTaken.map((note) => `${escape(note.title)}: ${link(note)}`));
  section("Changed here", "These changed in the vault since they were imported, and were left as they are.",
    changedHere.map(({ title, isDeleted, withheld }) =>
      `${escape(title)}${isDeleted ? ", deleted here" : ""}${withheld > 0 ? `, with ${count(withheld, "newer edit")} on the wiki` : ""}`));
  section("Held, but here already", "An earlier import brought these over, and git keeps every version. To take them out, start again in a new repository.",
    heldHere.map(escape));
  section("Files still on the wiki", "These didn't come over, so notes show them from the wiki's address, and lose them when it closes.",
    (files?.staying ?? []).map(problem));
  section("Files missing here", "Notes name these, and the site has nothing to show for them.", (files?.missing ?? []).map(problem));
  section("Files to compare with the wiki", "Notes only say which content they show, so nothing tells whether these got the new version there. Put it in by hand where they did.", (files?.unclear ?? []).map(problem));
  // A partial import may link to something held that it didn't ask for.
  const heldTitles = [...new Set([...plan.held, ...findings.flatMap(({ finding }) => (finding.kind === "held" ? [finding.name] : []))])];
  // Which notes a held article or file was linked from says where the text may still mention it.
  section("Held", "The mapping file holds these for a decision. Links to them became plain text, in earlier edits too.", heldTitles.map((name) => {
    const from = [...new Set(findings.filter(({ finding }) => finding.kind === "held" && finding.name === name).map(({ note }) => note))];
    return escape(name) + (from.length > 0 ? `, linked from ${articles(from)}` : "");
  }));
  const addresses = new Map<Note, Set<string>>();
  for (const { note, finding } of findings) {
    if (finding.kind === "wiki-address") addresses.set(note, (addresses.get(note) ?? new Set()).add(finding.name));
  }
  section("Links to the source wiki left out", "While the mapping file holds something, only links that plainly lead elsewhere stay. These kept their labels, and may be worth a look.",
    [...addresses].map(([note, urls]) => `${link(note)}, ${count(urls.size, "link")}`));
  const catches = caught.map(({ kind, place, file }) => `${CAUGHT[kind]}, ${PLACES[place]}${file === undefined ? "" : ` [[${file.replace(/\.[^./]+$/, "")}]]`}`);
  section("Caught at the last check", "The rules for articles missed these, so a last check took them out. They never reached a file or commit.",
    [...new Set(catches)].map((item) => `${item}: ${count(catches.filter((other) => other === item).length, "time")}`));
  section("Skipped", "The mapping file leaves these out.", plan.skipped.map(escape));
  section("Already in the vault", "These were here before, and were left as they are.", existing.map(link));
  section("Renamed", "A file can't have the article's name, or another note had it. The old name still finds the note.",
    plan.renamed.map((note) => `${escape(note.title)} is now ${link(note)}`));
  section("Empty articles", "The wiki has nothing in these.", written.filter((note) => note.page.empty).map(link));
  section("Redirects left out", "They lead to no imported article.",
    plan.deadRedirects.map(({ from, to }) => `${escape(from)} → ${escape(to)}`));

  for (const [kind, [heading, explanation]] of Object.entries(FINDINGS)) {
    const byName = new Map<string, Set<Note>>();
    for (const { note, finding } of findings) {
      if (finding.kind === kind) byName.set(finding.name, (byName.get(finding.name) ?? new Set()).add(note));
    }
    section(heading, explanation, [...byName].map(([name, notes]) => [name, [...notes]] as const)
      .sort(([a, one], [b, other]) => other.length - one.length || a.localeCompare(b))
      .flatMap(([name, notes]) => (name ? [`${escape(name)}, in ${articles(notes)}`] : notes.map(link))));
  }

  const people = history && count(history.authors, "person", "people");
  const edits = history && (history.anonymous > 0
    ? ` They came with ${count(history.imported, "edit")}: ${history.imported - history.anonymous} by ${people}, and ${history.anonymous} made without an account.`
    : ` They came with ${count(history.imported, "edit")} by ${people}.`) +
    `${history.hidden > 0 ? ` The wiki hides ${count(history.hidden, "edit")}, which stayed there.` : ""}` +
    `${history.unread > 0 ? ` ${count(history.unread, "edit")} couldn't be read, so only the author is credited.` : ""}` +
    `${history.withheldSummaries > 0 ? ` ${count(history.withheldSummaries, "edit summary was", "edit summaries were")} left out, because they may name something held or an address.` : ""}`;
  const summary = `${count(written.length, "article")} imported from [${escape(wiki.name)}](${articleAddress(wiki, wiki.mainPage)}) on ${date}.${edits ?? ""}` +
    `${files && files.brought > 0 ? ` ${count(files.brought, "file")} came over, ${megabytes(files.bytes)} together.` : ""}`;
  return `${frontmatter({ title: REPORT_NOTE, private: true, [ORIGIN_FIELD]: wikiOrigin(wiki) })}\n${[summary, ...sections].join("\n\n")}\n`;
}

/**
 * The wiki's own name in what an import writes, for what comes from no page of it. It's the address that revisions have
 * too, since the one of articles changes when a wiki gives them shorter ones.
 */
export const wikiOrigin = (wiki: Wiki) => wiki.indexUrl;

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
/** `1 March 2026`, for readers. One with dashes breaks in the middle at the end of a line. */
export const readableDate = (date: Date): string => DATE.format(date);

/** The note that credits the source wiki, published with the articles because their licence asks for it. */
export function writeLicence(wiki: Wiki, date: string, withHistory: boolean): string {
  const { name, url } = wiki.licence;
  const source = `[${escape(wiki.name)}](${articleAddress(wiki, wiki.mainPage)})`;
  const terms = name || url
    ? `The articles imported from ${source} are available under ${url ? `[${escape(name || url)}](${url})` : `the licence ${escape(name)}`}.`
    : `The articles in this vault come from ${source}, which states no licence for them.`;
  return `${frontmatter({ title: LICENCE_NOTE, [ORIGIN_FIELD]: wikiOrigin(wiki) })}\n${terms} Each article's history on that wiki names the people who wrote it` +
    `${withHistory ? ", and so does its history here" : ""}.\n\n` +
    `They were converted to Markdown on ${readableDate(new Date(date))} and may have changed since.\n`;
}
