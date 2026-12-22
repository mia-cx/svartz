/**
 * Where articles show or link to files. An article is converted before anybody knows whether its files come over, so
 * the converter writes a place for each one, and the import fills it in right before the text is written down.
 */
import { randomBytes } from "node:crypto";
import type { Wiki } from "./client";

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

const withoutScheme = (url: string) => url.replace(/^https?:/i, "");

/** The file an address in one of the wiki's own upload folders is of, or of a thumbnail of. */
export function uploadedFile(wiki: Wiki, address: string): string | undefined {
  const original = withoutScheme(originalFile(address.replace(/[?#].*$/s, "")));
  const folder = wiki.uploads.map((each) => `${withoutScheme(each).replace(/\/+$/, "")}/`).find((each) => original.startsWith(each));
  // Its older versions are in here, under names of their own.
  if (folder === undefined || original.startsWith(`${folder}archive/`)) return undefined;
  const name = original.split("/").at(-1)!;
  try {
    return decodeURIComponent(name).replaceAll("_", " ") || undefined;
  } catch {
    return name.replaceAll("_", " ");
  }
}
