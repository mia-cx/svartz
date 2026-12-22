/**
 * The note that credits the wiki's files, published with the articles: who uploaded each one, when, its page on the
 * wiki and its licence. It names the articles that show each file, so the note is among their backlinks.
 */
import { articleAddress, type Wiki } from "./client";
import { author } from "./credit";
import type { PlacedFile } from "./file-moves";
import { frontmatter, ORIGIN_FIELD } from "./frontmatter";
import { FILE_NOTE } from "./plan";
import { escape, wikiOrigin } from "./report";

/** A note that shows a file: its path without its ending, and its title when that's another. */
export interface ShowingNote {
  readonly path: string;
  readonly title?: string;
}

const linkTo = ({ path, title }: ShowingNote) => `[[${path}${title === undefined || /[[\]|]/.test(title) ? "" : `|${title}`}]]`;

/** A credit's parts: who made the file and its terms, and before that what tells its line from any other. */
function creditOf({ file, version: { at, uploader, licence } }: PlacedFile, host: string) {
  const terms = licence && (licence.url ? `[${escape(licence.name || licence.url)}](${licence.url})` : escape(licence.name));
  const link = `](${file.page.replaceAll("(", "%28").replaceAll(")", "%29")})`;
  const date = at.toISOString().slice(0, 10), name = escape(author(uploader, host).name);
  return { link, date, name, text: `- [${escape(file.name)}${link} by ${name}, ${date}${terms ? `, ${terms}` : ""}.` };
}

/** Adds the notes that `line` doesn't link yet, whatever else somebody made of it. */
function withLinks(line: string, notes: readonly ShowingNote[]): string {
  const added = notes.filter(({ path }) => !line.includes(`[[${path}]]`) && !line.includes(`[[${path}|`)).map(linkTo).sort();
  if (added.length === 0) return line;
  return / Shown in .*\]\]\.$/.test(line) ? `${line.slice(0, -1)}, ${added.join(", ")}.` : `${line} Shown in ${added.join(", ")}.`;
}

/**
 * The note with a credit for each of `placed`. `last` is what it says by now: its lines stay as they are, whoever wrote
 * them, since the wiki may not have the files any more. They only get the articles that show the file since, which
 * `shownIn` gives. A file among `credited`, by reference, had its line before: when somebody took that out, only an
 * article that newly shows the file brings it back.
 */
export function writeFileCredits(wiki: Wiki, placed: readonly PlacedFile[], credited: ReadonlySet<string>, shownIn: (reference: string) => readonly ShowingNote[], last?: string): string {
  const host = new URL(wiki.articleUrl).hostname;
  const lines = last?.replace(/\n+$/, "").split("\n") ?? [];
  const added = new Map<string, string>();
  for (const each of placed) {
    const { link, date, name, text } = creditOf(each, host), notes = shownIn(each.reference);
    const own = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.includes(link));
    // The same person may have uploaded two versions on one day, and somebody may have corrected the name or the date.
    const known = own.find(({ line }) => line.includes(date) && line.includes(name)) ?? (credited.has(each.reference) ? own.find(({ line }) => line.includes(date)) ?? own[0] : undefined);
    if (known) lines[known.index] = withLinks(known.line, notes);
    else if (!credited.has(each.reference) || notes.length > 0) added.set(text, withLinks(added.get(text) ?? text, notes));
  }
  const fresh = [...added.values()].sort((a, b) => a.localeCompare(b, "en"));
  if (last !== undefined) return `${[...lines, ...fresh].join("\n")}\n`;
  return `${frontmatter({ title: FILE_NOTE, [ORIGIN_FIELD]: wikiOrigin(wiki) })}\nThe pictures and other files in these articles come from ` +
    `[${escape(wiki.name)}](${articleAddress(wiki, wiki.mainPage)}), by the people named here. A licence is named where the file's page on that wiki states one.\n\n${fresh.join("\n")}\n`;
}
