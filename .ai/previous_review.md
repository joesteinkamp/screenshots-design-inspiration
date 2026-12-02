# Daily Repo Opportunity Scan: 2026-12-02

> No commits since `c2000d1` (2026-10-12), which is 51 days. Nothing changed in the last 24h. This run compares against the 2026-11-25 report on the unmerged branch `claude/sweet-maxwell-sin41e` (PR #128), because `.ai/previous_review.md` has never reached `master`.

## 1. Net-New Opportunities (High Priority)
No significant new opportunities detected today in the code itself.

The one new finding is a workflow problem: **this scan's own state never persists.** There are 19 open `claude/sweet-maxwell-*` PRs (#119–#128 and earlier). None has merged, so every run starts as a "baseline" and has no real diff. **Unlock:** merge one scan PR (or commit `.ai/previous_review.md` straight to `master`), then close the rest. Until that happens, the comparison step of this routine does nothing.

## 2. Design System & UI Consistency
- No new drift.
- Correction to the 11-25 report: `assets/grid-gallery/grid-gallery.min.{js,css}` are **not** 0-byte files (2.2 KB and 2.0 KB). They are still unreferenced, because `head.html:18`, `index.html:67` and `_layouts/gallery.html:143` load the non-minified files. `material-photo-gallery.css` is 2.8 KB, not empty. The recommendation to delete them still stands.
- The hardcoded `rgba(99, 102, 241, …)` is wider than previously reported: 9 occurrences in `style.scss` (lines 224, 225, 400, 606, 731, 752, 766, 938, 941). The `--primary-rgb` token refactor is still the fix.

## 3. Status of Previous Flags
- MCP `PLATFORMS` hardcoded in `mcp-server/src/types.ts:5`: **open**.
- Unused `material-photo-gallery/` and `grid-gallery.min.*`: **open**.
- Stray `Marketing/` directory (a single PNG, not in `platforms:`): **open**.
- `grid-gallery.css` duplicates the site token palette: **open**.
- Raw RGBA instead of a primary token: **open** (9 sites).

## 4. Suggested Action/Execution Plan
```bash
claude -p "Replace hardcoded PLATFORMS in mcp-server/src/types.ts with a prebuild-generated list read from ../_config.yml 'platforms:' (fail loud like scripts/lib/platforms.mjs), delete assets/material-photo-gallery/ and assets/grid-gallery/grid-gallery.min.*, then run the mcp-server build to verify."
```
