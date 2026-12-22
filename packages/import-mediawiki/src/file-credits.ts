/**
 * The note that credits the wiki's files, published with the articles: who uploaded each one, when, its page on the
 * wiki and its licence. It names the articles that show each file, so the note is among their backlinks.
 */
import { articleAddress, type Wiki } from "./client";
import { author } from "./credit";
import type { PlacedFile } from "./file-moves";
import { frontmatter, ORIGIN_FIELD } from "./frontmatter";
import { FILE_NOTE } from "./plan";
import { escape, readableDate, wikiOrigin } from "./report";

/** A note that shows a file: its path without its ending, and its title when that's another. */
export interface ShowingNote {
  readonly path: string;
  readonly title?: string;
  /** Set when the note showed the same content before, and maybe under this file's name: it's new here only if it was credited to one of these. */
  readonly insteadOf?: readonly PlacedFile[];
}

type CreditedFile = PlacedFile & { readonly isCredited: boolean };

const linkTo = ({ path, title }: ShowingNote) => `[[${path}${title === undefined || /[[\]|]/.test(title) ? "" : `|${title}`}]]`;

/** What a file is listed under: the first letter of its name, or one heading for all others. */
const OTHERS = "0–9";
function letterOf(line: string): string {
  const first = [...line.replace(/^- \[\\?/, "").normalize("NFD").toUpperCase()][0] ?? "";
  return /\p{L}/u.test(first) ? first : OTHERS;
}
const LETTER = new RegExp(`^## (\\p{L}|${OTHERS})$`, "u");

/** Puts a new credit under its letter, wherever somebody moved that. */
function insert(lines: string[], credit: string) {
  const letter = letterOf(credit);
  const headings = lines.flatMap((line, index) => { const found = LETTER.exec(line)?.[1]; return found === undefined ? [] : [{ letter: found, index }]; });
  const own = headings.find((heading) => heading.letter === letter);
  if (own) {
    const next = lines.findIndex((line, index) => index > own.index && line.startsWith("## "));
    const end = lines.findLastIndex((line, index) => index < (next < 0 ? lines.length : next) && line !== "");
    lines.splice(end + 1, 0, ...(end === own.index ? ["", credit] : [credit]));
    return;
  }
  const later = headings.find((heading) => heading.letter.localeCompare(letter, "en") > 0);
  if (later) lines.splice(later.index, 0, `## ${letter}`, "", credit, "");
  else lines.push("", `## ${letter}`, "", credit);
}

/** A credit's parts: who made the file and its terms, and before that what tells its line from any other. */
function creditOf({ file, version: { at, uploader, licence } }: PlacedFile, host: string) {
  const terms = licence && (licence.url ? `[${escape(licence.name || licence.url)}](${licence.url})` : escape(licence.name));
  const link = `](${file.page.replaceAll("(", "%28").replaceAll(")", "%29")})`;
  const date = `, ${readableDate(at)}`, name = escape(author(uploader, host).name);
  return { link, date, name, text: `- [${escape(file.name)}${link} by ${name}${date}${terms ? `, ${terms}` : ""}.` };
}

const linksTo = (line: string, { path }: ShowingNote): boolean => line.includes(`[[${path}]]`) || line.includes(`[[${path}|`);

/** Adds the notes that `line` doesn't link yet, whatever else somebody made of it. */
function withLinks(line: string, notes: readonly ShowingNote[]): string {
  const added = notes.filter((note) => !linksTo(line, note)).map(linkTo).sort();
  if (added.length === 0) return line;
  return / Shown in .*\]\]\.$/.test(line) ? `${line.slice(0, -1)}, ${added.join(", ")}.` : `${line} Shown in ${added.join(", ")}.`;
}

/**
 * The note with a credit for each of `placed`. `last` is what it says by now: its lines stay as they are, whoever wrote
 * them, since the wiki may not have the files any more. They only get the articles that show the file since, which
 * `shownIn` gives. One that `isCredited` had its line before: when somebody took that out, only an article that newly
 * shows the file brings it back.
 */
export function writeFileCredits(wiki: Wiki, placed: readonly CreditedFile[], shownIn: (file: CreditedFile) => readonly ShowingNote[], last?: string): string {
  const host = new URL(wiki.articleUrl).hostname;
  const statesLicence = placed.some(({ version }) => version.licence);
  const lines = last?.replace(/\n+$/, "").split("\n") ?? [
    ...frontmatter({ title: FILE_NOTE, [ORIGIN_FIELD]: wikiOrigin(wiki) }).trimEnd().split("\n"), "",
    `The pictures and other files in these articles come from [${escape(wiki.name)}](${articleAddress(wiki, wiki.mainPage)}). Here is who uploaded each one there, and when. ` +
      `A file's name leads to its page on that wiki.${statesLicence ? " Its licence is named where that page states one." : ""}`,
  ];
  const added = new Map<string, string>();
  for (const each of placed) {
    const { link, date, name, text } = creditOf(each, host);
    const isCreditedTo = (other: PlacedFile, note: ShowingNote) => lines.some((line) => line.includes(creditOf(other, host).link) && linksTo(line, note));
    const notes = shownIn(each).filter((note) => note.insteadOf?.some((other) => isCreditedTo(other, note)) ?? true);
    const own = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.includes(link));
    // The same person may have uploaded two versions on one day, and somebody may have corrected the name or the date.
    const known = own.find(({ line }) => line.includes(date) && line.includes(name)) ?? (each.isCredited ? own.find(({ line }) => line.includes(date)) ?? own[0] : undefined);
    if (known) lines[known.index] = withLinks(known.line, notes);
    else if (!each.isCredited || notes.length > 0) added.set(text, withLinks(added.get(text) ?? text, notes));
  }
  for (const credit of [...added.values()].sort((a, b) => a.localeCompare(b, "en"))) insert(lines, credit);
  return `${lines.join("\n")}\n`;
}
