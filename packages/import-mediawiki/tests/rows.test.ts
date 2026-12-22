/**
 * Thousands of made-up infobox rows. Whatever a row says has to be in the note afterwards, in a field or in the text, and
 * every link has to lead where the wiki's did. Nothing here knows how the importer reads a row.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { importWiki } from "../src/index";
import { smallWiki } from "./wiki";

const ARTICLES = 400, SEED = 489;
const PARAMETERS = ["logo", "begun", "size", "friends", "league", "state", "motto", "site"];
const MAPPING = `
hold: [Secret case]
blank: [Unknown, None]
infoboxes:
  - template: Team
    type: team
    fields:
      logo: { field: avatar, kind: media }
      begun: { field: founded, kind: date }
      size: [{ field: member count, kind: number }, { field: counted on, kind: date }]
      friends: { field: allies, kind: links }
      league: [{ field: league, kind: link }, { field: joined, kind: date }]
      state: { field: status, kind: choice, options: [active, on hold] }
      motto: { field: motto, kind: text }
      site: { field: url, kind: url }
`;

/** Random numbers that are the same on every run. */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** One thing a row says, as the wiki shows it, and whether a note says it too. */
interface Said {
  readonly html: string;
  readonly isText: boolean;
  readonly isIn: (note: string) => boolean;
}

it(`keeps everything ${ARTICLES * PARAMETERS.length} random rows say, and follows links rather than their labels`, async () => {
  const random = randomNumbers(SEED);
  const below = (limit: number) => Math.floor(random() * limit);
  const oneOf = <T>(options: readonly T[]): T => options[below(options.length)]!;
  let count = 0;
  /** A word no other row has. */
  const word = (start: string) => `${start}${(count++).toString(26).replace(/\d/g, (digit) => "qrstuvwxyz"[Number(digit)]!)}`;
  /** What a link may lead to, and what's only ever a label. */
  const targets = new Set(["paris", "la commune", "active", "on hold"]), labels = new Set<string>();
  const label = () => {
    const own = word("Label");
    labels.add(own.toLowerCase());
    return own;
  };
  const has = (...words: string[]) => (note: string) => words.every((one) => note.includes(one));
  const linkTo = (target: string, shown: string) => (note: string) =>
    [`[[${target}|${shown}]]`, `[[${target}\\|${shown}]]`].some((link) => note.includes(link)) || (target === shown && note.includes(`[[${target}]]`));

  const makers: (() => Said)[] = [
    () => {
      const words = Array.from({ length: 1 + below(3) }, () => word("Name"));
      targets.add(words.join(" ").toLowerCase());
      const html = words.map((one) => (below(4) === 0 ? `<b>${one}</b>` : one)).join(" ");
      return { html, isText: true, isIn: has(...words) };
    },
    () => {
      const own = word("region");
      return { html: oneOf([`all over ${own}`, `<i>most</i> of the ${own}`, `${own}?`]), isText: true, isIn: has(own) };
    },
    () => {
      const target = oneOf(["Paris", "La Commune"]), shown = below(2) === 0 ? target : label();
      return { html: `<a rel="mw:WikiLink" href="./${target.replace(" ", "_")}">${shown}</a>`, isText: false, isIn: linkTo(target, shown) };
    },
    () => {
      const target = word("Unwritten"), shown = oneOf([target, label(), "Unknown", "Paris"]);
      targets.add(target.toLowerCase());
      return { html: `<a rel="mw:WikiLink" class="new" href="./${target}?action=edit&amp;redlink=1">${shown}</a>`, isText: false, isIn: linkTo(target, shown) };
    },
    () => {
      const url = `https://${word("site")}.example/`, shown = oneOf([url, `<i>${label()}</i>`, ""]);
      return { html: `<a rel="mw:ExtLink" href="${url}">${shown}</a>`, isText: false, isIn: has(url, shown.replace(/<[^>]*>/g, "")) };
    },
    () => {
      const shown = label();
      return { html: `<a href="./Rance_${"ARTICLE"}#Past">${shown}</a>`, isText: false, isIn: has(`[${shown}](#past)`) };
    },
    () => {
      const url = `https://files.example/${word("image")}.png`;
      return { html: `<img src="${url}" alt="">`, isText: false, isIn: has(url) };
    },
    () => {
      const own = word("note");
      return { html: `<sup class="mw-ref reference" typeof="mw:Extension/ref"><a href="#cite_note-${own}">[1]</a></sup>`, isText: false, isIn: has(`]: Says ${own}`) };
    },
    () => {
      const year = 1000 + (count++ % 9000), day = 1 + below(28);
      // A month and a year can pass for a name.
      for (const date of [`may ${year}`, `${day} may ${year}`, `may ${day}th`]) targets.add(date);
      return { html: oneOf([`${day} May ${year}`, `May ${day}th, ${year}`, `May ${year}`]), isText: true, isIn: has(String(year)) };
    },
    () => {
      const number = 100_000 + count++;
      const written = oneOf([String(number), number.toLocaleString("en")]);
      return { html: written, isText: true, isIn: (note) => note.replaceAll(",", "").includes(String(number)) };
    },
    () => {
      // Held names and mail addresses, as text, as a label, and as where a link leads.
      const own = word("Label"), name = oneOf(["Secret Case", "secret-case", "Secret%2DCase", "SECRETCASE", "Sécret case", `${own}@mail.example`]);
      labels.add(own.toLowerCase());
      const isIn = (note: string) => note.includes(name);
      return oneOf<() => Said>([
        () => ({ html: name, isText: true, isIn }),
        () => ({ html: `<a rel="mw:WikiLink" href="./Paris">${name}</a>`, isText: false, isIn }),
        () => ({ html: `<a rel="mw:ExtLink" href="https://chat.example/${own}">${name}</a>`, isText: false, isIn: (note) => isIn(note) && note.includes(own) }),
        () => ({ html: `<a rel="mw:WikiLink" class="new" href="./${encodeURIComponent(name.replace(" ", "_"))}?action=edit&amp;redlink=1">${own}</a>`, isText: false, isIn: has(own) }),
      ])();
    },
    () => {
      // Two addresses that only capitals tell apart, and a word beside a link that has it in its target.
      const own = word("Path");
      return oneOf<() => Said>([
        () => ({ html: `<a href="https://a.example/${own}">https://a.example/${own}</a> (<a href="https://a.example/${own.toLowerCase()}">https://a.example/${own.toLowerCase()}</a>)`, isText: false, isIn: has(own, own.toLowerCase()) }),
        () => {
          targets.add(`${own} group`.toLowerCase());
          labels.add("group");
          return { html: `${own} <a rel="mw:WikiLink" href="./${own}_Group">Group</a>`, isText: false, isIn: (note) => (note.match(new RegExp(own, "g")) ?? []).length > 1 };
        },
      ])();
    },
    () => {
      // The same number twice says more than once.
      const number = String(100_000 + count++);
      return { html: `${number} (${number})`, isText: true, isIn: (note) => (note.replaceAll(",", "").match(new RegExp(number, "g")) ?? []).length > 1 };
    },
    () => ({ html: oneOf([":)", "?", "–"]), isText: true, isIn: () => true }),
    () => ({ html: oneOf(["🇫🇷", "★", "→"]), isText: true, isIn: (note) => /🇫🇷|★|→/u.test(note) }),
    () => ({ html: oneOf(["active", "On Hold"]), isText: true, isIn: (note) => /active|on hold/i.test(note) }),
    () => ({ html: oneOf(["Unknown", "none", '"None"']), isText: true, isIn: () => true }),
  ];

  const rowsOf = new Map<string, { html: string; said: Said[] }[]>();
  const articles: Record<string, string> = { Paris: "<p>P</p>", "La Commune": "<p>L</p>", "Secret case": "<p>S</p>" };
  for (let article = 0; article < ARTICLES; article++) {
    const rows = PARAMETERS.map(() => {
      const said = Array.from({ length: 1 + below(4) }, () => oneOf(makers)());
      let html = said[0]!.html;
      for (const [index, next] of said.slice(1).entries()) {
        // Two texts side by side would be one, and so would say something else.
        const separators = said[index]!.isText && next.isText ? [", ", "; ", "<br>", " and ", " ("]
          : said[index]!.isText || next.isText ? [", ", " ", "<br>", " and ", " ("] : [", ", " ", "<br>", " and ", " &amp; ", ", y ", " et ", " und ", " ("];
        const separator = oneOf(separators);
        html += separator + next.html + (separator === " (" ? ")" : "");
      }
      return { html: (html + (below(8) === 0 ? " etc." : "")).replaceAll("Rance_ARTICLE", `Rance_${article}`), said };
    });
    rowsOf.set(`Rance ${article}`, rows);
    const parameters = Object.fromEntries(rows.map(({ html }, index) => [PARAMETERS[index]!, { wt: html }]));
    const data = JSON.stringify({ parts: [{ template: { target: { wt: "Team", href: "./Template:Team" }, params: parameters } }] }).replaceAll("'", "&#39;");
    articles[`Rance ${article}`] = `<p typeof="mw:Transclusion" about="#mwt1" data-mw='${data}'></p><aside class="portable-infobox" about="#mwt1"><h2 class="pi-title">T</h2></aside><h2 id="Past">Past</h2><p>Text</p>`;
  }
  const definition = `<title><default>Rance</default></title>${PARAMETERS.map((name) => `<data source="${name}"><label>${name}</label></data>`).join("")}`;
  const wiki = await smallWiki({
    articles, pages: { "Template:Team": `<p typeof="mw:Extension/infobox" data-mw='${JSON.stringify({ name: "infobox", body: { extsrc: definition } })}'></p>` },
    // The wiki lists an infobox's footnotes below it.
    intercept: ({ path: pathname, body }) => {
      if (!pathname.includes("/transform/")) return undefined;
      const { wikitext } = JSON.parse(body) as { wikitext: string };
      const notes = [...wikitext.matchAll(/#cite_note-(\w+)/g)].map(([, own]) => `<li id="cite_note-${own}"><span class="mw-reference-text">Says ${own}</span></li>`);
      return { body: `<body>${wikitext}<div class="mw-references-wrap"><ol class="mw-references references">${notes.join("")}</ol></div></body>` };
    },
  });
  const root = await mkdtemp(path.join(os.tmpdir(), "svartz-rows-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const vault = path.join(root, "vault"), mapping = path.join(root, "mapping.yaml");
  await writeFile(mapping, MAPPING);
  expect(await importWiki({ address: wiki.address, vault, mapping, accept: async () => true })).toMatchObject({ written: ARTICLES + 2, failed: 0 });

  const lost: string[] = [], astray: string[] = [], leaked: string[] = [];
  let fields = 0;
  for (const [title, rows] of rowsOf) {
    const written = await readFile(path.join(vault, `${title}.md`), "utf8");
    // Markdown escapes some characters, which readers don't see.
    const note = written.replace(/\\(?=[!-/:-@[-`{}~])/g, "");
    const frontmatter = note.split("\n---\n")[0]!;
    fields += frontmatter.split("\n").length - 3;
    for (const { html, said } of rows) if (!said.every(({ isIn }) => isIn(note))) lost.push(`${title}: ${html}`);
    for (const [link, target = ""] of frontmatter.matchAll(/\[\[([^\]|]+)[^\]]*\]\]/g)) {
      if (/s[eé]cret|@/i.test(decodeURIComponent(link))) leaked.push(`${title}: ${link}`);
      if (!targets.has(target.toLowerCase()) && !labels.has(target.toLowerCase())) astray.push(`${title}: ${link}`);
      // A label can name somebody only where the link leads to no page: its address then stays in the text.
      else if (labels.has(target.toLowerCase()) && !new RegExp(`\\[(?:\\*)?${target}(?:\\*)?\\]\\(https`).test(note)) astray.push(`${title}: ${link}`);
    }
  }
  expect({ lost: lost.slice(0, 5), astray: astray.slice(0, 5), leaked: leaked.slice(0, 5) }).toEqual({ lost: [], astray: [], leaked: [] });
  // The check means nothing if hardly any row became a field.
  expect(fields).toBeGreaterThan(ARTICLES);
}, 60_000);
