/**
 * Fetches a wiki's files. The wiki names the address of each one, and a redirect names the next, so either could send
 * the importer to a machine on the network it runs on.
 */
import { isIP } from "node:net";

/** An address that isn't on the public internet, or an answer that's larger than it may be. */
export class Refused extends Error {}

const MOST_REDIRECTS = 5;
/** An answer in place of a file, such as one that asks to wait, may be longer than the file. */
const LONGEST_ERROR = 64 * 1024;

/** Whether a host's name is one the public internet has. What it leads to is the business of whoever chose the wiki. */
const isPublic = (hostname: string): boolean =>
  hostname.includes(".") && isIP(hostname.replace(/^\[|\]$/g, "")) === 0 && !/\.(?:local|internal|localhost|lan|home|arpa)\.?$/i.test(hostname);

/**
 * Gets `url` as `fetch` does, with every redirect checked. `trusted` is the wiki's own host, which may be anywhere,
 * since a person named it. `most` is how many bytes the file may have, whatever the wiki says of its size.
 */
export async function fetchPublic(url: string, init: { headers: Record<string, string>; signal: AbortSignal }, trusted: string, most: number, redirects = 0): Promise<Response> {
  const { protocol, host, hostname } = new URL(url);
  if (!/^https?:$/.test(protocol) || (host !== trusted && !isPublic(hostname))) throw new Refused(`${url} isn't a public address`);
  const answer = await fetch(url, { ...init, redirect: "manual" });
  const next = answer.headers.get("location");
  if ([301, 302, 303, 307, 308].includes(answer.status) && next !== null) {
    await answer.body?.cancel();
    if (redirects === MOST_REDIRECTS) throw new Refused(`${url} redirects too often`);
    return fetchPublic(new URL(next, url).href, init, trusted, most, redirects + 1);
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of (answer.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    bytes += chunk.byteLength;
    // Leaving the loop ends the download.
    if (bytes > (answer.ok ? most : LONGEST_ERROR)) throw new Refused(`${url} is larger than the wiki says`);
    chunks.push(chunk);
  }
  return new Response(answer.body && new Blob(chunks as Uint8Array<ArrayBuffer>[]), { status: answer.status, headers: answer.headers });
}
