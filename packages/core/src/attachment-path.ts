/**
 * Which of `paths`, a vault's published attachments, `name` in the frontmatter of the note at `notePath` means: a file
 * from the note's folder, then from the vault's root, then the only one with that file name. Case-insensitive, and
 * `name` may be percent-encoded. A leading `/` means the vault's root.
 */
export function attachmentPath(paths: readonly string[], notePath: string, name: string): string | undefined {
  // A `#` or `?` may belong to the file name, as in `Map #2.png`, so the whole name comes before the one cut there.
  const spellings = [name, name.split(/[?#]/, 1)[0]!]
    .flatMap((spelling) => [decoded(spelling), spelling])
    .map((spelling) => spelling.replaceAll("\\", "/").toLowerCase());
  const folder = notePath.toLowerCase().split("/").slice(0, -1);
  const find = (path: string) => paths.find((candidate) => candidate.toLowerCase() === path);
  for (const spelling of spellings) {
    const found = (spelling.startsWith("/") ? undefined : find(joined(folder, spelling))) ?? find(joined([], spelling));
    if (found) return found;
  }
  for (const spelling of spellings) {
    const named = paths.filter((path) => fileName(path.toLowerCase()) === fileName(spelling));
    if (named.length === 1) return named[0];
  }
  return undefined;
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** `path` from `folder`, with `.` and `..` resolved; `..` stops at the vault's root. */
function joined(folder: readonly string[], path: string): string {
  const segments = [...folder];
  for (const segment of path.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment && segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

/** A name with a bare `%` isn't encoded, so it stays as written. */
function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
