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

/** A credit up to the articles, which is what a later import knows it by. */
function creditOf({ file, version: { at, uploader, licence } }: PlacedFile, host: string): string {
  const terms = licence && (licence.url ? `[${escape(licence.name || licence.url)}](${licence.url})` : escape(licence.name));
  return `- [${escape(file.name)}](${file.page.replaceAll("(", "%28").replaceAll(")", "%29")}) by ${escape(author(uploader, host).name)}, ${at.toISOString().slice(0, 10)}${terms ? `, ${terms}` : ""}.`;
}

/**
 * The note with a credit for each of `placed`. `last` is what it says by now: its lines stay, whoever wrote them, since
 * the wiki may not have the files any more. `shownIn` gives the notes that show a file.
 */
export function writeFileCredits(wiki: Wiki, placed: readonly PlacedFile[], shownIn: (reference: string) => readonly ShowingNote[], last?: string): string {
  const host = new URL(wiki.articleUrl).hostname;
  const current = last ?? `${frontmatter({ title: FILE_NOTE, [ORIGIN_FIELD]: wikiOrigin(wiki) })}\nThe pictures and other files in these articles come from ` +
    `[${escape(wiki.name)}](${articleAddress(wiki, wiki.mainPage)}), by the people named here. A licence is named where the file's page on that wiki states one.\n\n`;
  const lines = new Map<string, Set<string>>();
  for (const each of placed) {
    const credit = creditOf(each, host);
    if (current.includes(credit)) continue;
    const links = lines.get(credit) ?? new Set();
    for (const note of shownIn(each.reference)) links.add(linkTo(note));
    lines.set(credit, links);
  }
  const added = [...lines].sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([credit, links]) => `${credit}${links.size > 0 ? ` Shown in ${[...links].sort().join(", ")}.` : ""}\n`);
  return added.length === 0 ? current : `${current.replace(/\n*$/, last === undefined ? "\n\n" : "\n")}${added.join("")}`;
}
