# Plan: one record per example

Planned by Claude Opus 5.6, executed by Claude Sonnet 5.6. Branch `ai/records`, worktree
`/Users/jj/.josephs-stuff/projects/screenshots-design-inspiration-records` (**W** below).

## The ask

1. Make every example reachable
2. Tell agents how to use a reference
3. Edit one record and generate the rest
4. Give every example a permanent ID
5. Give each example a title and description
6. Separate category from style

Not in scope: changing which UI tags the tagger picks, re-tagging, grouping the screenshot tags,
npm publish, push, PR, CHANGELOG (propose only), any dependency upgrade.

## Facts this rests on (checked 2027-01-01 at 02ecc908)

- 435 products, 9,593 tagged stills, 81 mp4s. `tags.json` and the `image_tags` in `index.html` match.
- `/api/products.json` lists 10 images per product on purpose: commit 0ee096bb capped it because
  the file was being truncated for readers.
- Filenames hold U+202F and other non-ASCII bytes. They must round-trip exactly.
- 14 PNGs in two subfolders of `Web/Bloomberg Terminal/` appear nowhere. 3 `.webp` stills are tagged
  but never rendered.
- Product `tags:` is one freeform list: 1,124 distinct values mixing category, style and UI pattern.
- Ruby is 2.6.10. CI uses Ruby 2.6 and Node 20.
- **Another agent is live** in `../screenshots-design-inspiration-claude`, editing `scripts/auto-tag.mjs`,
  `scripts/lib/tagger-model.sh`, `scripts/download-tagger-model.sh`, `scripts/start-local-tagger.sh`.
  Never touch that folder. In `auto-tag.mjs`, edit only what this plan needs and leave its model name,
  header comment, and request options alone. Do not edit the other three files.

## Design

### The record: `<Platform>/<Product>/gallery.json`

The only file anyone edits. Replaces `tags.json` and every descriptive field in `index.html`.

```json
{
  "name": "Airbnb",
  "category": "Travel & Hospitality",
  "styles": ["Minimalist", "Image-heavy"],
  "tags": ["Feedback", "Survey"],
  "screenshots": [
    {
      "id": "k7m2qx9d",
      "file": "Screen Shot 2020-05-25 at 10.05.56 PM.png",
      "title": "Article page with host avatar",
      "description": "One or two sentences.",
      "tags": ["Article Detail", "Button"],
      "form_factor": "tablet",
      "hash": "9f86d081884c7d65"
    }
  ]
}
```

- Key order as shown; 2-space indent; trailing newline; literal Unicode; `screenshots` sorted by `file`
  in code-unit order. Saving an unchanged record is byte-identical.
- `category` is one value or null. `form_factor` is `tablet`, `foldable`, or absent. `title` and
  `description` are absent until written, never empty strings. Videos (`.mp4`) are entries too.
- Example extensions: png jpg jpeg gif webp mp4, case-insensitive, top level of the folder, no dotfiles.

`index.html` becomes a page shell: `layout: gallery`, plus `redirect_from` where it exists (URL plumbing).

### IDs

- 8 characters, lowercase Crockford base32 (no i, l, o, u), from sha256 of
  `<Platform>/<Product>/<file>` with the path NFC-normalised. On collision append `#2`, `#3`... and rehash.
- **Assigned once, stored, never recomputed.** Being deterministic only makes the first migration re-runnable.
- `hash` is the first 16 hex characters of the file's sha256. When an entry's file is gone and an unrecorded
  file with the same hash exists anywhere, the entry moves there with its ID (rename, or move between products).
- File replaced in place: keep the ID, update the hash, print a notice to review title and description.

### Sync: `scripts/sync-records.mjs`

Default writes; `--check` writes nothing and exits 1 if anything would change. Idempotent. It:
adds entries for new files; carries IDs over renames; drops entries whose file is gone; creates a
missing `index.html` shell; absorbs old-style input (`tags.json`, and frontmatter `gallery-directory`,
`tags`, `image_tags`, `tablet_images`, `foldable_images`) then strips it, so contributors who follow
the old docs still work. Existing record values win over absorbed ones. A malformed file is an error
naming the file, and that product is left untouched.

### Product vocabulary

- `product_tags.csv` at the repo root, `Type,Tag,Description`, Type is `Category` or `Style`.
  About 15-25 categories and 20-40 styles.
- `product_tag_map.json`: every old product tag -> `{"to": "category"|"style"|"tag", "tag": "<canonical>"}`.
  Sync uses it when absorbing old tags. Duplicates merge; nothing else is dropped.
- `tags` keeps the rest: flows, patterns, audience.

### Generated at build, never committed

- A Ruby module `Jekyll::Records` loads every record once; a high-priority generator hydrates
  `page.data` (`gallery-directory`, `category`, `styles`, `tags`, `image_tags`, `tablet_images`,
  `foldable_images`, `screenshots`) so every existing reader has one source.
- `/api/products.json` keeps its current shape and 10-image cap, for MCP versions already installed.
  Its `tags` is category + styles + tags, de-duplicated. Nothing is removed from it.
- `/api/library.json`, new and complete, compact JSON:

```json
{
  "schema": 1,
  "generated_at": "...", "base_url": "...",
  "categories": {"Travel & Hospitality": 12}, "styles": {"Minimalist": 130},
  "tags": {"Survey": 3}, "screenshot_tags": {"Button": 8440},
  "products": [{
    "name": "", "platform": "Web", "path": "Web/Airbnb", "gallery_url": "/Web/Airbnb/",
    "category": "", "styles": [], "tags": [],
    "screenshots": [{"id": "", "file": "", "title": "", "description": "", "tags": [],
                     "form_factor": "tablet", "type": "image"}]
  }]
}
```
  `type` is `image` or `video`. `title`, `description`, `form_factor` are omitted when absent. No `hash`.

### Gallery site

- Every example has its ID as its HTML `id`, so `/Web/Airbnb/#k7m2qx9d` is a permanent link; the page
  scrolls to it, still lands correctly after images load, and marks it.
- `alt` is the title, falling back to "<Product> screenshot". Title and description show in the existing
  overlay on hover **and** keyboard focus, with a link to the example.
- Header shows Category, Style and Tags as labelled groups. `/tags/` is grouped the same way.
- Search index gains category, styles, titles and descriptions.
- Existing visual language and CSS variables only.

### MCP server

- Reads `/api/library.json`; on 404 falls back to `/api/products.json` (ids, titles absent).
- Every list tool takes `limit` and `offset` and returns `total`, `count`, `offset`, `next_offset` (null at end).
  `get_product_screenshots` pages through all of a product's examples; its limit stays 10 per call.
- New `get_screenshots` takes 1-10 ids. Unknown ids are reported, not silently dropped.
- `search_screenshots_by_tags` gains optional `query` over titles and descriptions; `tags` becomes optional,
  at least one required. `search_inspiration` and `browse_by_platform` gain `category` and `style`.
  `list_tags` returns categories and styles separately from tags.
- Product lists carry at most 10 examples each, so responses stay bounded. Keep `download_urls`.
- Videos return a URL, never base64.
- Server `instructions` hold the method for using a reference, and `get_product_screenshots` and
  `get_screenshots` repeat its two-line version in the result, because not every client shows instructions.

The method: say what you need (screen, job, constraints) -> search by screen type or title, then filter by
category for convention or style for look -> choose one close match and one that contrasts -> open the
images, never design from tags alone -> write down the specific thing borrowed from each (structure,
hierarchy, density, state handling) -> rebuild it with the user's own design system, content and brand;
do not copy logos, copy, or trade dress -> cite the example IDs used.

### Titles and descriptions

- Title: 3-8 words, at most 70 characters, sentence case, names the screen and what is distinctive, no
  product name. Description: 1-2 sentences, at most 280 characters: layout, pattern, notable state.
  Only what is visible. No personal names, emails, or account details; no praise words.
- Written by Sonnet 5.6 from labelled contact sheets to JSONL, merged by `scripts/apply-descriptions.mjs`,
  which enforces the limits, rejects unknown ids and email addresses, and never overwrites without `--force`.
- New screenshots: the tagger returns title and description in the same call as tags. `--count-untagged`
  still counts only missing tags, so merging does not make CI start a 9,600-image pass on its weak model.

## Work split (disjoint files)

| Task | Owns |
|---|---|
| R records | `scripts/` except the three files above, root `package.json` scripts, `.github/`, CONTRIBUTING.md, README outside the MCP section, all `gallery.json` / `index.html` / `tags.json` data |
| S site | `_plugins/`, `_layouts/`, `_includes/`, `_config.yml`, `tags.html`, `assets/css/style.scss`, `assets/grid-gallery/` |
| M mcp | `mcp-server/src`, `mcp-server/test`, test script and `.npmignore` needs, README MCP section |
| V vocabulary | `product_tags.csv`, `product_tag_map.json`, `product_categories.json` (path -> category, migration input) |
| D descriptions | scratch JSONL only; the lead merges |

Order: R, S, M, V in parallel against this contract -> lead runs the migration -> S verifies on real data
-> D pilot of about 150 examples, lead checks against the images -> D waves -> independent review -> fixes.
Only the lead commits.

## Three lenses

- **UX:** links to a single example, readable captions, category and style no longer mixed.
- **DX:** one file to edit; drop images in and sync does the rest; old habits still work.
- **AX:** ids to cite, paging with `next_offset`, a method in the response itself. Traded away: old MCP
  versions keep the 10-image view until users get the next npm release.

## Done when

1. `node scripts/sync-records.mjs --check` exits 0, and a second write run changes nothing.
2. Every example file on disk has exactly one entry with a unique id; the count in `library.json` equals the
   count on disk; paging an MCP product to the end returns every example.
3. Every old per-image tag is present in the new records (compared with master, zero lost).
4. Renaming a file and re-running sync keeps its id.
5. Every product has a category from the vocabulary; no category word is left in `styles`.
6. Every example has a title and description within limits.
7. Node tests, MCP tests, validator and a full `jekyll build` pass; gallery page checked in a browser.

**Falsifiers.** A hand edit to one `gallery.json` that does not show up in the page, search index and both API
files means item 3 failed. An id that changes after a rename, or after re-running on a fresh clone, means item 4
failed. In a random sample of 40 descriptions checked against the images, more than 2 stating something that
is not there means item 5 is not good enough to ship.

## Undo

Everything is on `ai/records`. `tags.json` contents stay in git history and are fully contained in the records.
