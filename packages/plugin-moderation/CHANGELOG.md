# @svartz/plugin-moderation

## 2.8.0

### Minor Changes

- f14178c: An account's page in the Suspensions panel lists what the account uploaded, on a vault with `@svartz/plugin-media`, for moderators who hold `media:uploads:delete`. They see which pages show each file, look at a picture only if they choose to, and remove several at once. Suspending an account still removes nothing by itself.
- 3a95a0a: The Reports panel covers three more cases. A moderator can unhide a comment they or someone else hid, from its report, open or closed. A report about a submission's merge commit offers to suspend whoever sent the submission. **Close submission** goes once the pull request is closed or retargeted to another branch, and one retargeted after the panel was shown comes back to the panel with a message instead of an error.
- d6b25ba: Readers can report an uploaded image, video or PDF from **Report** on the page that shows it, on a vault with `@svartz/plugin-media`, which ships in a later release. Moderators see who uploaded it and which pages use it, look at it only if they choose to, and remove it from the whole site at once. A removed file can be allowed again from the same report.

  A server plugin can offer functions to the vault's other plugins as `provides`, which they read with `context.provided(id)`, so neither has to depend on the other. `sameSitePath` in `@svartz/core` checks a form's `returnTo`.

- 7621cb5: Wiki pages carry notices. `notices: [stub]` in a page's frontmatter shows a compact banner above the article, and `> [!stub]` flags one section. Stub, outdated, disputed, needs sources and ongoing work without setup, and a note in the vault's `notices/` folder replaces one or adds another. Each notice has a page that lists what carries it, and the moderation plugin's new Page notices panel links them from the dashboard.

  A hidden password-protected note always keeps its address: no list, alias, version or other vault's redirect takes it, and the sitemap no longer names it. In the editor's Split preview, clicking a linked image in a gallery opens only the lightbox.

  Theme authors: an extension's `routes` add pages at addresses of the theme's own, and `getContentPage()` from `@svartz/ui` gives a content component the site and the title of the page it's on. A plugin's browser script names that page with `render(html, { title })`.

### Patch Changes

- 3efc878: Signing in, commenting on a passage and reporting work in Safari 16. Comments didn't load there at all, and the sign-in and report dialogs could fail to open. Cards, the toolbar and the comment form look and behave the same as in newer browsers, from the keyboard too.

  Plugin authors: `keepPopovers(opener)` from `@svartz/auth/browser` remembers the popovers a control sits in before a modal dialog hides them, and returns a function that opens them again. An open comment card, toolbar or form now has `data-open`; style that instead of `:popover-open`, which makes Safari 16 drop the rule.

- Updated dependencies [440c7b6]
- Updated dependencies [1918a88]
- Updated dependencies [d137c69]
- Updated dependencies [493573f]
- Updated dependencies [8b8c070]
- Updated dependencies [6ce65c6]
- Updated dependencies [4c07d2f]
- Updated dependencies [af1a4d2]
- Updated dependencies [bf6292f]
- Updated dependencies [a4280f5]
- Updated dependencies [b72eee9]
- Updated dependencies [7629825]
- Updated dependencies [df64d04]
- Updated dependencies [c6e4e97]
- Updated dependencies [4da2c13]
- Updated dependencies [2fb3674]
- Updated dependencies [eee55fc]
- Updated dependencies [62aa3d0]
- Updated dependencies [1c80f13]
- Updated dependencies [b09c085]
- Updated dependencies [2b5c31a]
- Updated dependencies [2cb56ca]
- Updated dependencies [6a98d3d]
- Updated dependencies [5b9f083]
- Updated dependencies [1a10fbb]
- Updated dependencies [3a95a0a]
- Updated dependencies [9fe40e3]
- Updated dependencies [4da2c13]
- Updated dependencies [3efc878]
- Updated dependencies [ccd6cec]
- Updated dependencies [d6b25ba]
- Updated dependencies [4955ebd]
- Updated dependencies [2cba00c]
- Updated dependencies [7621cb5]
- Updated dependencies [00524b9]
- Updated dependencies [62a4843]
- Updated dependencies [4986b9c]
  - @svartz/plugin-submissions@2.8.0
  - @svartz/plugins@2.8.0
  - @svartz/auth@2.8.0
  - @svartz/core@2.8.0
  - @svartz/plugin-annotations@2.8.0

## 2.7.0

### Patch Changes

- Updated dependencies [a766950]
- Updated dependencies [0b7e0ca]
- Updated dependencies [38c347c]
- Updated dependencies [5411016]
  - @svartz/core@2.7.0
  - @svartz/plugin-submissions@2.7.0
  - @svartz/auth@2.7.0
  - @svartz/plugin-annotations@2.7.0

## 2.6.0

### Patch Changes

- dbf8b88: Svartz's plugin packages carry the npm keyword `svartz-plugin`, and its themes `svartz-theme`, so an npm search for either keyword finds them. Tag your own Svartz plugin or theme the same way to be found beside them.
- Updated dependencies [1ddaf7e]
- Updated dependencies [b7f2573]
- Updated dependencies [dbf8b88]
- Updated dependencies [8f0291d]
- Updated dependencies [ba0f490]
  - @svartz/auth@2.6.0
  - @svartz/plugin-submissions@2.6.0
  - @svartz/plugin-annotations@2.6.0
  - @svartz/core@2.6.0

## 2.5.0

### Minor Changes

- 7e8db9e: The community wiki plugins are on npm. `@svartz/plugin-submissions` turns readers' edits and new pages into commits or pull requests, `@svartz/plugin-history` gives every page a history with diffs and the wiki a Recent changes list, and `@svartz/plugin-moderation` lets readers report problems and moderators handle them from the dashboard. They ship in the fixed version group with the rest of Svartz.

### Patch Changes

- Updated dependencies [03747e2]
- Updated dependencies [7f28eb7]
- Updated dependencies [3c812b2]
- Updated dependencies [bfa472d]
- Updated dependencies [8c57dcf]
- Updated dependencies [8677494]
- Updated dependencies [22acec7]
- Updated dependencies [34fe812]
- Updated dependencies [c2b0f0d]
- Updated dependencies [11aedab]
- Updated dependencies [7119bad]
- Updated dependencies [142f796]
- Updated dependencies [142f796]
- Updated dependencies [e44be06]
- Updated dependencies [b82cf41]
- Updated dependencies [f6cf60e]
- Updated dependencies [e42d690]
- Updated dependencies [5178445]
- Updated dependencies [03747e2]
- Updated dependencies [a863185]
- Updated dependencies [7e8db9e]
- Updated dependencies [3aac18d]
- Updated dependencies [8c57dcf]
- Updated dependencies [2c11831]
  - @svartz/auth@2.5.0
  - @svartz/plugin-annotations@2.5.0
  - @svartz/core@2.5.0
  - @svartz/plugin-submissions@2.5.0
