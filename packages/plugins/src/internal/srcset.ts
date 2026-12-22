/** Reading and rewriting an image's `srcset`, for the build, the editor preview and Markdown copies alike. Browser-safe. */

const isHtmlSpace = (char: string | undefined) => char === " " || char === "\t" || char === "\n" || char === "\f" || char === "\r";

/**
 * A `srcset` value's candidates as the HTML spec reads them: a URL is a run of non-whitespace minus trailing commas,
 * so a comma inside one stays put, and its descriptors run to the next comma outside parentheses.
 */
function srcsetCandidates(value: string): { url: string; descriptors: string }[] {
  const candidates: { url: string; descriptors: string }[] = [];
  let at = 0;
  while (at < value.length) {
    while (isHtmlSpace(value[at]) || value[at] === ",") at++;
    if (at >= value.length) break;
    const start = at;
    while (at < value.length && !isHtmlSpace(value[at])) at++;
    let url = value.slice(start, at);
    if (url.endsWith(",")) {
      while (url.endsWith(",")) url = url.slice(0, -1);
      candidates.push({ url, descriptors: "" });
      continue;
    }
    const descriptorsStart = at;
    for (let depth = 0; at < value.length && (value[at] !== "," || depth > 0); at++) {
      if (value[at] === "(") depth++;
      else if (value[at] === ")") depth--;
    }
    // Only HTML whitespace goes: without its nonbreaking space, a descriptor browsers reject would become valid.
    candidates.push({ url, descriptors: value.slice(descriptorsStart, at).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "") });
    at++;
  }
  return candidates;
}

/** A `srcset` with each image's URL replaced by what `url` gives for it, its descriptors kept. */
export const mapSrcset = (value: string, url: (url: string) => string): string =>
  srcsetCandidates(value).map((candidate) => [url(candidate.url), candidate.descriptors].filter(Boolean).join(" ")).join(", ");
