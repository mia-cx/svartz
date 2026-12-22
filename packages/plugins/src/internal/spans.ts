/**
 * Finding stretches of a page's text in one pass. A pattern such as `<!--[\s\S]*?-->` reads on to the end of the text
 * from every opening that nothing closes, so a long page takes ever longer. Browser-safe.
 */

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** What opens a stretch, and what closes it. */
type Marks = readonly [open: string, close: string];

/** Each stretch of `text` from one of the `marks`' openings to its first closing, from left to right. */
export function markedSpans(text: string, ...marks: readonly Marks[]): Span[] {
  const spans: Span[] = [];
  // Where each opening is next, or -1 once there is none that closes.
  const next = marks.map(([open]) => text.indexOf(open));
  for (;;) {
    const start = Math.min(...next.filter((at) => at >= 0));
    if (start === Infinity) return spans;
    const which = next.indexOf(start);
    const [open, close] = marks[which]!;
    const closing = text.indexOf(close, start + open.length);
    if (closing < 0) {
      // Nothing closes a later one either.
      next[which] = -1;
      continue;
    }
    const end = closing + close.length;
    spans.push({ start, end });
    for (const [index, [opening]] of marks.entries()) if (next[index]! >= 0 && next[index]! < end) next[index] = text.indexOf(opening, end);
  }
}

/** `text` with what `replace` gives for each of the `spans`, which follow each other. */
export function replaceSpans<Found extends Span>(text: string, spans: readonly Found[], replace: (raw: string, span: Found) => string): string {
  const parts: string[] = [];
  let at = 0;
  for (const span of spans) {
    const { start, end } = span;
    parts.push(text.slice(at, start), replace(text.slice(start, end), span));
    at = end;
  }
  return parts.join("") + text.slice(at);
}

/** Each HTML element in `markup`, from its tag to the first one that closes its name. `names` is a pattern of those to find. */
export function elementSpans(markup: string, names = "[a-z][\\w-]*"): Span[] {
  const closings = new Map<string, Span[]>();
  for (const { 0: tag, 1: name, index } of markup.matchAll(new RegExp(`</(${names})\\s*>`, "gi"))) {
    const known = closings.get(name!.toLowerCase());
    const closing = { start: index, end: index + tag.length };
    if (known) known.push(closing);
    else closings.set(name!.toLowerCase(), [closing]);
  }
  const spans: Span[] = [];
  if (!closings.size) return spans;
  /** How many closing tags of each name are behind the search. */
  const passed = new Map<string, number>();
  let tagEnd = -1;
  let after = 0;
  for (const { 0: tag, 1: name, index } of markup.matchAll(new RegExp(`<(${names})(?![\\w-])`, "gi"))) {
    if (index < after) continue;
    if (tagEnd < index + tag.length) tagEnd = markup.indexOf(">", index + tag.length);
    if (tagEnd < 0) break;
    const key = name!.toLowerCase();
    const ends = closings.get(key) ?? [];
    let at = passed.get(key) ?? 0;
    while (at < ends.length && ends[at]!.start <= tagEnd) at++;
    passed.set(key, at);
    if (at === ends.length) continue;
    after = ends[at]!.end;
    spans.push({ start: index, end: after });
  }
  return spans;
}

/** Those of the `spans`, which follow each other, that share text with the one from `start` to `end`. */
export function spansWithin(spans: readonly Span[], { start, end }: Span): Span[] {
  let [low, high] = [0, spans.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (spans[middle]!.end <= start) low = middle + 1;
    else high = middle;
  }
  const found: Span[] = [];
  for (let at = low; at < spans.length && spans[at]!.start < end; at++) found.push(spans[at]!);
  return found;
}

/** Whether `offset` is in one of the `spans`, which follow each other. */
export const isInSpans = (offset: number, spans: readonly Span[]): boolean => spansWithin(spans, { start: offset, end: offset + 1 }).length > 0;

/** Each opening tag of one of the `names`, such as `a|img`, up to the first `>`. Its attributes may show other tags. */
export function tagSpans(markup: string, names: string): Span[] {
  const spans: Span[] = [];
  let after = 0;
  for (const { 0: tag, index } of markup.matchAll(new RegExp(`<(?:${names})\\b`, "gi"))) {
    if (index < after) continue;
    const end = markup.indexOf(">", index + tag.length);
    if (end < 0) break;
    after = end + 1;
    spans.push({ start: index, end: after });
  }
  return spans;
}
