/**
 * The history pages over Svartz's real server router, reading a mirror the submissions plugin's webhook route filled,
 * with GitHub replayed through the submissions plugin's fake exchanges.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADA,
  API,
  backfill,
  commitExchange,
  compareExchange,
  contentExchange,
  createSite,
  DIRECT_COMMIT,
  disposeSites,
  firstToken,
  GITHUB_WEB,
  GRACE as GRACE_SIGN_IN,
  historyExchange,
  INSTALLATION_TOKEN,
  moreFiles,
  NOTE,
  replayGitHub,
  rows,
  text,
  unchangedExchange,
  type Exchange,
  type TestCommit,
} from "./harness";

afterEach(async () => {
  await disposeSites();
  vi.unstubAllGlobals();
});

const HISTORY = "/wiki/-/history/guide/";
const GUIDE_PATH = "content/guide.md";
const SECRET_PATH = "content/secret.md";
const GRACE = { name: "Grace Hopper", email: "grace@example.com", login: "grace" };

/**
 * The guide's commits, oldest first: Grace adds it beside a hidden note; Ada saves from the site, which commits
 * {@link DIRECT_COMMIT}; someone copies everything git says about Ada's save into a commit of their own.
 */
function guideCommits(adaId: string): { added: TestCommit; saved: TestCommit; forged: TestCommit } {
  const ada = { name: "Ada Lovelace", email: "ada@users.noreply.wiki.example" };
  const trailers = `Co-authored-by: Ada Lovelace <583231+ada@users.noreply.github.com>\nSvartz-Account: ${adaId}`;
  return {
    added: { sha: "a".repeat(40), message: "Add guide and secret plans", at: 0, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH, SECRET_PATH] },
    // As the site committed it, by the App's bot.
    saved: { sha: DIRECT_COMMIT, message: `Edit ${GUIDE_PATH}\n\n${NOTE}\n\n${trailers}`, at: 30, author: ada, files: [GUIDE_PATH] },
    // Ada's address, her trailer, and the App's bot as committer, but the site never made it.
    forged: { sha: "c".repeat(40), message: `Fix typo\n\nRemoved the forum.\n\n${trailers}`, at: 45, author: ada, files: [GUIDE_PATH] },
  };
}

describe("/-/history/<page>", () => {
  // Proves a page's changes list in GitHub's order with authors resolved under the trust rule and summaries from the
  // files the mirror knows, a page of GitHub's list at a time.
  it("lists a page's changes from GitHub's list, with what the mirror knows of each", async () => {
    const site = await createSite();
    const ada = await site.signUp(ADA);
    await site.adaCommits(ada);
    const { added, saved, forged } = guideCommits(ada.id);
    await site.push([added, saved, forged]);
    const older: TestCommit = { sha: "d".repeat(40), message: "Start the guide", at: -60, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };

    const github = replayGitHub([firstToken, historyExchange(GUIDE_PATH, [forged, saved, added]), ...backfill([forged, saved, added])], INSTALLATION_TOKEN);
    const first = await site.page(HISTORY);
    await site.settle();
    expect(github.pending).toEqual([]);
    replayGitHub([historyExchange(GUIDE_PATH, [older], { page: 2 })], INSTALLATION_TOKEN);
    // Pages count from 1, as GitHub's do: the first is the history page itself, and `?page=2` the next.
    const back = await site.page(`${HISTORY}?page=2`);

    expect(first?.title).toBe("History of Guide");
    expect(rows(first)).toEqual([
      // Everything git says is Ada's, but the site has no record of making it: shown as its git author.
      "19 Nov 2026, 10:45 UTC Ada Lovelace Fix typo",
      // The site recorded committing it: Ada's account, with the note she wrote as its summary.
      "19 Nov 2026, 10:30 UTC Ada Lovelace Reputation 0 @ada Added the time it takes.",
      // It also changed a note the site hides, so its summary stays out.
      "19 Nov 2026, 10:00 UTC Grace Hopper grace on GitHub",
    ]);
    // Older than the mirror holds, so its files aren't known and its summary stays out.
    expect(rows(back)).toEqual(["19 Nov 2026, 09:00 UTC Grace Hopper grace on GitHub"]);
    expect(back?.html).toContain(`href="${HISTORY}">Newer changes`);
    expect(back?.html).not.toContain("Older changes");
    for (const page of [first, back]) expect(page?.html.toLowerCase()).not.toContain("secret");
  });

  // Proves a reader can't make the site spend the requests it keeps for saves: once GitHub says the allowance is at
  // the reserve, history asks nothing more and says GitHub isn't answering.
  it("stops asking GitHub at the reserve the plugin keeps for saves", async () => {
    const site = await createSite();
    const commit: TestCommit = { sha: "e".repeat(40), message: "Start the guide", at: 0, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };
    const reset = String(Math.floor(Date.now() / 1000) + 3600);
    const github = replayGitHub([
      firstToken,
      historyExchange(GUIDE_PATH, [commit], { headers: { "x-ratelimit-remaining": "100", "x-ratelimit-reset": reset } }),
    ], INSTALLATION_TOKEN);

    expect(rows(await site.page(HISTORY))).toEqual(["19 Nov 2026, 10:00 UTC Grace Hopper grace on GitHub"]);
    const paused = await site.page(`${HISTORY}?page=2`);
    await site.settle();

    expect(text(paused!.html)).toContain("GitHub isn't answering right now, so this page's changes can't be shown.");
    expect(github.requests).toHaveLength(2);
  });

  // Proves the last page reaches change 1,000 and no further: a full page 10 links to GitHub for older changes.
  it("sends readers to GitHub after the tenth page", async () => {
    const site = await createSite();
    const commits = Array.from({ length: 100 }, (_, index): TestCommit => ({
      sha: (index + 1).toString(16).padStart(40, "0"), message: "Edit the guide", at: -index, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH],
    }));
    replayGitHub([firstToken, historyExchange(GUIDE_PATH, commits, { page: 10 })], INSTALLATION_TOKEN);

    const last = await site.page(`${HISTORY}?page=10`);
    await site.settle();

    expect(rows(last)).toHaveLength(100);
    expect(last?.html).toContain(">Older changes on GitHub<");
    expect(last?.html).not.toContain("page=11");
    expect(last?.html).toContain(`href="${HISTORY}?page=9">Newer changes`);
  });

  // Proves a revision parameter reaches only commits on the content branch, and a page parameter only published pages.
  it.each([
    ["a hidden note", "/wiki/-/history/secret/"],
    ["a page that isn't published", "/wiki/-/history/nowhere/"],
    ["a revision that isn't a commit id", `${HISTORY}?to=HEAD~1`],
    ["a page number past the cap", `${HISTORY}?page=11`],
    ["page 0, since pages count from 1", `${HISTORY}?page=0`],
    ["a commit GitHub doesn't hold on the branch, as a fork's", `${HISTORY}?to=${"f".repeat(40)}`],
  ])("answers 404 for %s", async (_case, path) => {
    const site = await createSite();
    replayGitHub([
      firstToken,
      {
        request: { method: "GET", url: `${API}/compare/${"f".repeat(40)}...main?per_page=1` },
        authorization: `Bearer ${INSTALLATION_TOKEN}`,
        response: { status: 404, json: { message: "Not Found" } },
      } satisfies Exchange,
    ], INSTALLATION_TOKEN);
    expect(await site.page(path)).toBeUndefined();
  });
});

describe("/-/history/<page>?to=<sha>", () => {
  const ADDED = "---\ntitle: Guide\n---\n\n# Guide\n\nSet up the wiki.\n\nAsk on the forum.\n";
  const SAVED = "---\ntitle: Guide\n---\n\n# Guide\n\nSet up the wiki in five minutes.\n\nAsk on the forum.\n\n<script>alert(1)</script>\n<img src=\"x.png\" onerror=\"alert(1)\">\n";

  // Proves the diff shows what changed in the source line by line, and the newer revision rendered with the build's
  // Markdown steps, sanitized as the site sanitizes notes.
  it("shows what changed in the source, and the revision rendered and sanitized", async () => {
    const site = await createSite();
    const { added, saved } = guideCommits("0b9f6c1e");
    await site.push([added, saved]);
    replayGitHub([firstToken, historyExchange(GUIDE_PATH, [saved, added]), ...backfill([saved, added])], INSTALLATION_TOKEN);
    await site.page(HISTORY);
    await site.settle();

    replayGitHub([
      historyExchange(GUIDE_PATH, [saved, added], { from: saved.sha, perPage: 2 }),
      contentExchange(GUIDE_PATH, saved.sha, SAVED),
      contentExchange(GUIDE_PATH, added.sha, ADDED),
    ], INSTALLATION_TOKEN);
    const diff = await site.page(`${HISTORY}?to=${saved.sha}`);

    expect(diff?.title).toBe("Changes to Guide");
    // Each row's cells: the line before, the line after, the change, and the text.
    const lines = [...diff!.html.matchAll(/<tr data-kind="\w+">(.*?)<\/tr>/g)]
      .map(([, row]) => row!.split("</td>").map(text).filter(Boolean).join(" | "));
    expect(lines).toEqual([
      "4 | 4",
      "5 | 5 | # Guide",
      "6 | 6",
      "7 | −Removed | Set up the wiki.",
      "7 | +Added | Set up the wiki in five minutes.",
      "8 | 8",
      "9 | 9 | Ask on the forum.",
      "10 | +Added",
      "11 | +Added | <script>alert(1)</script>",
      "12 | +Added | <img src=\"x.png\" onerror=\"alert(1)\">",
    ]);
    const rendered = diff!.html.split('<div class="sv-prose sv-history-rendered">')[1]!;
    expect(rendered).toContain("Set up the wiki in five minutes.");
    expect(rendered).toMatch(/<h1 id="guide">Guide/);
    // Relative to the page, as on the site, and without its handler.
    expect(rendered).toContain('<img src="/wiki/guide/x.png">');
    expect(diff!.html).not.toMatch(/<script|onerror="/i);
  });

  // Proves a revision the build would have hidden shows nothing of its content, though the page is public now.
  it("never shows a revision the build would have hidden", async () => {
    const site = await createSite();
    const { added, saved } = guideCommits("0b9f6c1e");
    await site.push([added, saved]);
    replayGitHub([firstToken, historyExchange(GUIDE_PATH, [saved, added]), ...backfill([saved, added])], INSTALLATION_TOKEN);
    await site.page(HISTORY);
    await site.settle();

    replayGitHub([
      contentExchange(GUIDE_PATH, saved.sha, ADDED),
      contentExchange(GUIDE_PATH, added.sha, "---\nprivate: true\n---\n\nThe launch date is the 3rd.\n"),
    ], INSTALLATION_TOKEN);
    const diff = await site.page(`${HISTORY}?from=${added.sha}&to=${saved.sha}`);

    expect(text(diff!.html)).toContain("One of these revisions wasn't public, so its content isn't shown.");
    expect(diff!.html).not.toContain("launch");
    expect(diff!.html).not.toContain("Ask on the forum");
  });
});

describe("/-/changes/", () => {
  // Proves Recent changes lists every change to a published page with its pages and author, and nothing of a note
  // the site hides: not a change to it alone, not its name, not the summary of a change that touched it.
  it("lists changes to published pages, and nothing of hidden ones", async () => {
    const site = await createSite();
    const ada = await site.signUp(ADA);
    await site.adaCommits(ada);
    const { added, saved, forged } = guideCommits(ada.id);
    const hiddenOnly: TestCommit = { sha: "9".repeat(40), message: "Plan the secret launch", at: 50, author: GRACE, committer: GITHUB_WEB, files: [SECRET_PATH] };
    await site.push([added, saved, forged, hiddenOnly]);
    replayGitHub([firstToken, ...backfill([hiddenOnly, forged, saved, added])], INSTALLATION_TOKEN);

    const changes = await site.page("/wiki/-/changes/");
    await site.settle();

    expect(changes?.title).toBe("Recent changes");
    expect(text(changes!.html)).toContain("19 November 2026");
    expect(rows(changes)).toEqual([
      "10:45 UTC Guide (changes, history) Ada Lovelace Fix typo",
      "10:30 UTC Guide (changes, history) Ada Lovelace Reputation 0 @ada Added the time it takes.",
      "10:00 UTC Guide (changes, history) Grace Hopper grace on GitHub",
    ]);
    expect(changes!.html).toContain(`href="${HISTORY}?to=${saved.sha}">changes`);
    expect(changes!.html.toLowerCase()).not.toMatch(/secret|launch/);
  });
});

describe("the order of changes", () => {
  // A parent and its child committed in the same second, the child's sha sorting first.
  const start: TestCommit = { sha: "5".repeat(40), message: "Start the guide", at: 0, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };
  const parent: TestCommit = { sha: "f".repeat(40), message: "Expand the guide", at: 30, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };
  const child: TestCommit = { sha: "a".repeat(40), message: "Tidy the guide", at: 30, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };

  // Proves a page's changes, and the revision each one is compared with, follow the branch's ancestry rather than
  // commit times, which tie or go backwards.
  it("follows the branch, not commit times", async () => {
    const site = await createSite();
    await site.push([start, parent, child]);
    replayGitHub([firstToken, historyExchange(GUIDE_PATH, [child, parent, start]), ...backfill([child, parent, start])], INSTALLATION_TOKEN);
    await site.page(HISTORY);
    await site.settle();

    replayGitHub([
      historyExchange(GUIDE_PATH, [child, parent, start]),
      historyExchange(GUIDE_PATH, [parent, start], { from: parent.sha, perPage: 2 }),
      contentExchange(GUIDE_PATH, parent.sha, "# Guide\n\nExpanded.\n"),
      contentExchange(GUIDE_PATH, start.sha, "# Guide\n"),
    ], INSTALLATION_TOKEN);
    const history = await site.page(HISTORY);
    const diff = await site.page(`${HISTORY}?to=${parent.sha}`);

    expect(rows(history)).toEqual([
      "19 Nov 2026, 10:30 UTC Grace Hopper grace on GitHub Tidy the guide",
      "19 Nov 2026, 10:30 UTC Grace Hopper grace on GitHub Expand the guide",
      "19 Nov 2026, 10:00 UTC Grace Hopper grace on GitHub Start the guide",
    ]);
    expect(history!.html).toContain(`href="${HISTORY}?from=${parent.sha}&#38;to=${child.sha}"`);
    expect(history!.html).toContain(`href="${HISTORY}?from=${start.sha}&#38;to=${parent.sha}"`);
    expect(text(diff!.html)).toContain("From 19 Nov 2026, 10:00 UTC Grace Hopper grace on GitHub Start the guide To 19 Nov 2026, 10:30 UTC Grace Hopper grace on GitHub Expand the guide");
  });
});

describe("the requests a page view makes", () => {
  // Proves one page view can compare two revisions the mirror doesn't hold, on a site that leaves the content branch
  // to the repository's default: the branch's name, then each revision's branch check, commit and file.
  it("compares two revisions the mirror doesn't hold", async () => {
    const site = await createSite({ defaultBranch: true });
    const ada = { name: "Ada Lovelace", email: "ada@users.noreply.wiki.example" };
    const older: TestCommit = { sha: "1".repeat(40), message: `Edit ${GUIDE_PATH}\n\nStarted.\n\nSvartz-Account: 0b9f6c1e`, at: 0, author: ada, files: [GUIDE_PATH] };
    const newer: TestCommit = { sha: "2".repeat(40), message: `Edit ${GUIDE_PATH}\n\nExpanded.\n\nSvartz-Account: 0b9f6c1e`, at: 30, author: ada, files: [GUIDE_PATH] };
    const github = replayGitHub([
      firstToken,
      { request: { method: "GET", url: API }, authorization: `Bearer ${INSTALLATION_TOKEN}`, response: { status: 200, json: { full_name: "wikiplace/wikiplace.live", default_branch: "main" } } },
      compareExchange(newer.sha), commitExchange(newer),
      compareExchange(older.sha), commitExchange(older),
      contentExchange(GUIDE_PATH, newer.sha, "# Guide\n\nExpanded.\n"), contentExchange(GUIDE_PATH, older.sha, "# Guide\n"),
    ], INSTALLATION_TOKEN);

    const diff = await site.page(`${HISTORY}?from=${older.sha}&to=${newer.sha}`);

    expect(github.pending).toEqual([]);
    expect(text(diff!.html)).toContain("The page at 19 Nov 2026, 10:30 UTC Guide Expanded.");
  });

  // Proves a diff says nothing about the earlier revision it couldn't read: GitHub stops answering after the later
  // one, and the page doesn't claim the note didn't exist before it.
  it("doesn't call a page new when the earlier revision couldn't be read", async () => {
    const site = await createSite();
    const older: TestCommit = { sha: "3".repeat(40), message: "Start the guide", at: 0, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };
    const newer: TestCommit = { sha: "4".repeat(40), message: "Expand the guide", at: 30, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };
    const reset = String(Math.floor(Date.now() / 1000) + 3600);
    replayGitHub([
      firstToken,
      compareExchange(newer.sha), commitExchange(newer, { "x-ratelimit-remaining": "100", "x-ratelimit-reset": reset }),
    ], INSTALLATION_TOKEN);

    const diff = await site.page(`${HISTORY}?from=${older.sha}&to=${newer.sha}`);
    await site.settle();

    expect(text(diff!.html)).toContain("GitHub isn't answering right now, so these revisions can't be shown.");
    expect(text(diff!.html)).not.toContain("The page didn't exist yet.");
  });
});

describe("a commit GitHub lists more than a page of files for", () => {
  // Its first page holds the public guide and files outside the vault; the hidden note is on the next.
  const big: TestCommit = {
    sha: "b16".padEnd(40, "0"),
    message: "Plan the secret launch, and tidy the guide",
    at: 20,
    author: GRACE,
    committer: GITHUB_WEB,
    files: [GUIDE_PATH, ...Array.from({ length: 299 }, (_, index) => `assets/${index}.png`)],
  };
  const start: TestCommit = { sha: "5".repeat(40), message: "Start the guide", at: 0, author: GRACE, committer: GITHUB_WEB, files: [GUIDE_PATH] };

  // Proves a commit whose files GitHub didn't list in full keeps its summary out, read from GitHub on a diff.
  it("shows no summary on a diff of it read from GitHub", async () => {
    const site = await createSite();
    replayGitHub([
      firstToken,
      compareExchange(big.sha), commitExchange(big, moreFiles(big.sha)),
      compareExchange(start.sha), commitExchange(start),
      contentExchange(GUIDE_PATH, big.sha, "# Guide\n\nTidied.\n"), contentExchange(GUIDE_PATH, start.sha, "# Guide\n"),
    ], INSTALLATION_TOKEN);

    const diff = await site.page(`${HISTORY}?from=${start.sha}&to=${big.sha}`);

    expect(text(diff!.html)).toContain("From 19 Nov 2026, 10:00 UTC Grace Hopper grace on GitHub Start the guide To 19 Nov 2026, 10:20 UTC Grace Hopper grace on GitHub Source");
    expect(diff!.html.toLowerCase()).not.toContain("secret");
  });

  // Proves the mirror keeps a cut-short file list as a part, so its summary stays out of the history once backfilled.
  it("shows no summary of it once the mirror has read its files", async () => {
    const site = await createSite();
    replayGitHub([firstToken, historyExchange(GUIDE_PATH, [big]), ...backfill([big]), commitExchange(big, moreFiles(big.sha))], INSTALLATION_TOKEN);
    await site.page(HISTORY);
    await site.settle();

    replayGitHub([historyExchange(GUIDE_PATH, [big])], INSTALLATION_TOKEN);
    const history = await site.page(HISTORY);

    expect(rows(history)).toEqual(["19 Nov 2026, 10:20 UTC Grace Hopper grace on GitHub"]);
  });
});

describe("who made a change", () => {
  // Proves git metadata never names an account: a commit carrying a site save's author address, trailer and
  // committer, which the site has no record of making, shows as its git author on every page.
  it("shows a commit that copies a site save as its git author, on every page", async () => {
    const site = await createSite();
    const ada = await site.signUp(ADA);
    await site.adaCommits(ada);
    const { saved, forged } = guideCommits(ada.id);
    await site.push([saved, forged]);
    replayGitHub([firstToken, historyExchange(GUIDE_PATH, [forged, saved]), ...backfill([forged, saved])], INSTALLATION_TOKEN);
    const history = await site.page(HISTORY);
    await site.settle();
    const changes = await site.page("/wiki/-/changes/");
    replayGitHub([contentExchange(GUIDE_PATH, forged.sha, "# Guide\n"), contentExchange(GUIDE_PATH, saved.sha, "# Guide\n\nAsk on the forum.\n")], INSTALLATION_TOKEN);
    const diff = await site.page(`${HISTORY}?from=${saved.sha}&to=${forged.sha}`);

    expect(rows(history)).toEqual([
      "19 Nov 2026, 10:45 UTC Ada Lovelace Fix typo",
      `19 Nov 2026, 10:30 UTC Ada Lovelace Reputation 0 @ada ${NOTE}`,
    ]);
    expect(rows(changes)).toEqual([
      "10:45 UTC Guide (changes, history) Ada Lovelace Fix typo",
      `10:30 UTC Guide (changes, history) Ada Lovelace Reputation 0 @ada ${NOTE}`,
    ]);
    expect(text(diff!.html)).toContain(`From 19 Nov 2026, 10:30 UTC Ada Lovelace Reputation 0 @ada ${NOTE} To 19 Nov 2026, 10:45 UTC Ada Lovelace Fix typo`);
  });

  // Proves a submission merged on GitHub is credited to the account that sent it from the site, by its merge commit,
  // while the commits inside the pull request show as git made them.
  it("credits a merged submission's merge commit to the account that sent it", async () => {
    const site = await createSite();
    const grace = await site.signUp(GRACE_SIGN_IN);
    await site.graceOpensPullRequest(grace);
    const inside: TestCommit = {
      sha: "4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f",
      message: `Edit ${GUIDE_PATH}\n\n${NOTE}`,
      at: 0,
      author: { name: "Grace Hopper", email: "2+grace@users.noreply.github.com", login: "grace" },
      committer: GITHUB_WEB,
      files: [GUIDE_PATH],
    };
    const merge: TestCommit = {
      sha: "e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0",
      message: "Merge pull request #42 from wikiplace/svartz/submission/edit/wiki-guide\n\nEdit content/guide.md",
      at: 40,
      author: { name: "Mia", email: "mia@example.com", login: "mia" },
      committer: GITHUB_WEB,
      files: [GUIDE_PATH],
    };
    await site.merged(merge.sha);
    await site.push([inside, merge]);
    replayGitHub([firstToken, historyExchange(GUIDE_PATH, [merge, inside]), ...backfill([merge, inside])], INSTALLATION_TOKEN);

    expect(rows(await site.page(HISTORY))).toEqual([
      "19 Nov 2026, 10:40 UTC Grace Hopper Reputation 0 @grace Merge pull request #42 from wikiplace/svartz/submission/edit/wiki-guide",
      `19 Nov 2026, 10:00 UTC Grace Hopper grace on GitHub Edit ${GUIDE_PATH}`,
    ]);
  });
});

// Proves a view of a page whose changes GitHub says are the same costs a 304 and shows the same list, that a new change
// replaces the list and its validator together, and that no other page is asked with this one's.
it("asks GitHub for a page's changes conditionally, and shows the list it kept when they haven't changed", async () => {
  const site = await createSite();
  const { added, saved } = guideCommits("nobody");
  const setup: TestCommit = { ...added, sha: "d".repeat(40), files: ["content/setup.md"] };
  const view = async (exchanges: Exchange[], path = HISTORY) => {
    const github = replayGitHub(exchanges, INSTALLATION_TOKEN);
    const shown = rows(await site.page(path));
    await site.settle();
    expect(github.pending).toEqual([]);
    return shown;
  };

  const first = await view([firstToken, historyExchange(GUIDE_PATH, [added], { headers: { etag: 'W/"one"' } }), ...backfill([added])]);
  expect(first).toHaveLength(1);
  expect(await view([unchangedExchange(GUIDE_PATH, 'W/"one"')])).toEqual(first);
  expect(await view([historyExchange("content/setup.md", [setup], { headers: { etag: 'W/"setup"' } })], "/wiki/-/history/setup/")).toHaveLength(1);
  const second = await view([historyExchange(GUIDE_PATH, [saved, added], { ifNoneMatch: 'W/"one"', headers: { etag: 'W/"two"' } })]);
  expect(second).toHaveLength(2);
  expect(await view([unchangedExchange(GUIDE_PATH, 'W/"two"')])).toEqual(second);
});
