/**
 * Where articles show or link to files. An article is converted before anybody knows whether its files come over, so
 * the converter writes a place for each one, and the import fills it in right before the text is written down.
 */
import { createHash, randomBytes } from "node:crypto";

/** A file of the wiki, where an article shows it or links to it. */
export interface FileUse {
  /** Its name on the wiki, without its namespace. */
  readonly name: string;
  /** Its address there, which stays when the file doesn't come over. */
  readonly address: string;
  /** Whether only the address says it's this file, which another wiki's file of the same name does too. */
  readonly byAddress?: boolean;
  /** How wide the article shows it in pixels, at most. It never grows past its own size. */
  readonly width?: number;
}

export class FilePlaces {
  /** New each time, and all letters, so nothing an article says can be one, nor pass for an address. */
  private readonly place = `svartz-file-${[...randomBytes(16)].map((byte) => String.fromCharCode(97 + byte % 26)).join("")}:`;
  private readonly places = new RegExp(`${this.place}(\\d+)`, "g");
  private readonly uses: FileUse[] = [];
  private readonly numbers = new Map<string, number>();

  /** What to write where a file's address goes, in Markdown, HTML or a field alike. */
  hold(use: FileUse): string {
    const key = JSON.stringify([use.name, use.address, use.width, use.byAddress]);
    const number = this.numbers.get(key) ?? this.uses.push(use) - 1;
    this.numbers.set(key, number);
    return this.place + number;
  }

  /** The files a text shows or links to. */
  in(text: string): FileUse[] {
    return [...new Set([...text.matchAll(this.places)].map(([, number]) => Number(number)))].flatMap((number) => this.uses[number] ?? []);
  }

  /** The text with every place filled in. */
  fill(text: string, address: (use: FileUse) => string): string {
    return text.replace(this.places, (place, number: string) => {
      const use = this.uses[Number(number)];
      return use ? address(use) : place;
    });
  }
}

/** The file a thumbnail was made from: `/thumb/a/ab/Map.png/250px-Map.png` → `/a/ab/Map.png`. */
export const originalFile = (url: string): string => url.replace(/\/thumb\/(.+)\/[^/]+$/, "/$1");

/**
 * The file an address on the wiki's file server is of. MediaWiki sorts uploads into folders named after the MD5 of
 * their name, which tells them from any other address.
 */
export function uploadedFile(address: string): string | undefined {
  const [, folder, encoded] = /\/[0-9a-f]\/([0-9a-f]{2})\/([^/]+)$/.exec(originalFile(address.replace(/[?#].*$/s, ""))) ?? [];
  if (folder === undefined || encoded === undefined) return undefined;
  let name = encoded;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    // As it's written, then.
  }
  return createHash("md5").update(name.replaceAll(" ", "_")).digest("hex").startsWith(folder) ? name.replaceAll("_", " ") : undefined;
}
