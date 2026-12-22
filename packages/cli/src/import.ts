/** `svartz import`: asks, shows progress and reports. The import itself is `@svartz/import-mediawiki`'s. */
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { confirm, isCancel } from "@clack/prompts";
import type * as Importer from "@svartz/import-mediawiki";
import { FILE_TARGETS, keepsUploads, openFileStorage, type FileTarget, type OpenStorage } from "./import-files";

const IMPORTER = "@svartz/import-mediawiki";

export interface ImportFlags {
  readonly vault: string;
  readonly mapping?: string;
  readonly page: readonly string[];
  readonly history: boolean;
  readonly files?: string;
  readonly config?: string;
  readonly yes?: boolean;
}

/** The importer the project installed. It's a package of its own, so sites that never import don't carry it. */
async function loadImporter(): Promise<typeof Importer> {
  let entry: string;
  try {
    entry = createRequire(path.resolve("package.json")).resolve(IMPORTER);
  } catch {
    throw new Error(`Importing needs ${IMPORTER}. Install it in this project first, for example with "npm install -D ${IMPORTER}".`);
  }
  return import(pathToFileURL(entry).href) as Promise<typeof Importer>;
}

const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? "" : "s"}`;

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
/** Past this many, the offer says how many more files stay behind. */
const LISTED = 20;

/** What happens to the files the articles show. `place` is where they go. */
function describeFiles({ count: amount, bytes, staying, missing }: Importer.FileOffer, place: string): string {
  const listed = staying.slice(0, LISTED).map(({ name, reason }) => `  ${name}: ${reason}`);
  return [
    amount > 0 ? `${count(amount, "file")} (${megabytes(bytes)}) to upload to ${place}.` : `No new files to upload to ${place}.`,
    ...(staying.length > 0 ? [`${count(staying.length, "file")} can't come over. Articles keep showing ${staying.length === 1 ? "it" : "them"} from the wiki:`, ...listed] : []),
    ...(staying.length > LISTED ? [`  and ${staying.length - LISTED} more`] : []),
    ...(missing.length > 0 ? [`${count(missing.length, "file")} that notes show already can't be had from anywhere. The report lists ${missing.length === 1 ? "it" : "them"}.`] : []),
  ].join("\n");
}

/**
 * What the importer is about to do and the licence it does it under, as shown before anything is written. `place` is
 * where files go, for an import that brings them. `leavesFiles` says the site could keep them and this import doesn't.
 */
export function describeOffer(offer: Importer.ImportOffer, vault: string, place?: string, leavesFiles = false): string {
  const { name, url } = offer.licence;
  const left = [offer.held && `holds ${offer.held}`, offer.skipped && `skips ${offer.skipped}`].filter(Boolean);
  return [
    name || url
      ? `${offer.wiki} publishes its articles under this licence:\n\n  ${[name, url].filter(Boolean).join("\n  ")}\n`
      : `${offer.wiki} states no licence for its articles. Ask its admins before you publish them.\n`,
    `${count(offer.articles, "article")}${offer.edits === undefined ? "" : `, with ${count(offer.edits, "new edit")} as commits,`} to import into ${vault}.${left.length > 0 ? ` The mapping file ${left.join(" and ")}.` : ""}`,
    ...(offer.files && place !== undefined ? [describeFiles(offer.files, place)] : []),
    ...(leavesFiles ? ["Articles will show their files from the wiki, and lose them when it closes. To bring the files too, answer no and add --files site."] : []),
  ].join("\n");
}

/** Imports `address` and says how it went. Sets a failing exit code when an article didn't come over. */
export async function importCommand(address: string, flags: ImportFlags): Promise<void> {
  const { importWiki } = await loadImporter();
  if (flags.files !== undefined && !(FILE_TARGETS as readonly string[]).includes(flags.files)) {
    throw new Error(`--files takes "site", for the site's storage on Cloudflare, or "local", for the one svartz dev uses. It got "${flags.files}".`);
  }
  const open = flags.files === undefined ? undefined : await openFileStorage(flags.files as FileTarget, flags.vault, flags.config);
  try {
    await importInto(importWiki, address, flags, open);
  } finally {
    await open?.close();
  }
}

async function importInto(importWiki: typeof Importer.importWiki, address: string, flags: ImportFlags, open: OpenStorage | undefined): Promise<void> {
  const terminal = process.stdin.isTTY && process.stdout.isTTY;
  // The commits can't be changed later, so whoever runs this should know now.
  const leavesFiles = !open && await keepsUploads(flags.vault, flags.config);
  const result = await importWiki({
    address,
    files: open?.storage,
    vault: path.resolve(flags.vault),
    mapping: flags.mapping,
    only: flags.page,
    history: flags.history,
    accept: async (offer) => {
      if (terminal) process.stdout.write("\r\x1b[K");
      console.log(describeOffer(offer, flags.vault, open?.place, leavesFiles));
      if (flags.yes) return true;
      if (!terminal) throw new Error("Nothing imported. Add --yes to accept the licence without being asked.");
      const answer = await confirm({ message: "Import under this licence?" });
      return !isCancel(answer) && answer;
    },
    onArticle: terminal
      ? (title, index, total) => process.stdout.write(`\r\x1b[K[${index + 1}/${total}] ${title}`)
      : undefined,
    onFile: terminal
      ? (name, index, total) => process.stdout.write(`\r\x1b[K[${index + 1}/${total}] Uploading ${name}`)
      : undefined,
  });
  if (terminal) process.stdout.write("\r\x1b[K");
  if (!result) {
    console.log("Nothing imported.");
    return;
  }

  console.log(`Imported ${count(result.written, "article")} into ${flags.vault}.`);
  if (result.updated > 0) console.log(`Updated ${count(result.updated, "article")}.`);
  if (result.edits && result.edits.imported > 0) {
    const { imported, anonymous } = result.edits;
    console.log(`Committed ${count(imported, "edit")}${anonymous > 0 ? `, ${anonymous} of them anonymous` : ""}.`);
  }
  if (result.files && result.files.brought > 0) console.log(`Uploaded ${count(result.files.brought, "file")}, ${megabytes(result.files.bytes)}.`);
  if (result.files && result.files.staying > 0) console.error(`${count(result.files.staying, "file")} stayed on the wiki. See the report.`);
  if (result.files && result.files.missing > 0) console.error(`${count(result.files.missing, "file")} that notes show ${result.files.missing === 1 ? "is" : "are"} missing on the site. See the report.`);
  if (result.existing > 0) console.log(`${count(result.existing, "note")} already there, left unchanged.`);
  if (result.changedHere > 0) {
    console.error(`${count(result.changedHere, "article")} changed here since the last import, left unchanged.` +
      (result.withheld > 0 ? ` ${count(result.withheld, "newer edit")} stayed on the wiki.` : ""));
  }
  if (result.heldHere > 0) {
    console.error(`${count(result.heldHere, "held article")} came over in an earlier import, so the repository still has it. See the report.`);
  }
  if (result.nameTaken > 0) {
    console.error(`${count(result.nameTaken, "article")} didn't come over: a note that isn't from this wiki has the name.`);
    process.exitCode = 1;
  }
  if (result.failed > 0) {
    console.error(`${count(result.failed, "article")} didn't come over. Run the import again to retry.`);
    process.exitCode = 1;
  }
  console.log(`What needs a look: ${path.relative(process.cwd(), result.report)}`);
}
