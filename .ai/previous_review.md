# Daily Repo Opportunity Scan: 2026-12-23

> No commits to `master` since `02ecc90` (2026-12-12). `.ai/previous_review.md` does not exist on `master`, so this run compares against the reports in all 22 open scan PRs (latest: #132, 2026-12-16). The findings below are in older code that earlier scans missed.

## 1. Net-New Opportunities (High Priority)
1. **The lightbox leaks key handlers and ignores filters.** `assets/grid-gallery/grid-gallery.js` (reproduced in Chromium):
   - Lines 63-67 add a `keydown` listener on every open, and `hide()` (line 109) never removes it. After closing, arrow keys still run the old handlers and throw; handlers pile up with each open.
   - `prev()`/`next()` walk raw DOM siblings, so arrows show images the filter chips have hidden. Pressing left on the first image throws.
   - **Fix:** one shared keydown handler, removed on close, and navigation over visible items only. **Value:** repairs the site's core browsing interaction, and makes the chips and lightbox agree.
2. **Auto-tagged screenshots will not publish themselves.** `.github/workflows/tag.yml` pushes with the default `GITHUB_TOKEN`, and GitHub does not start `push` workflows for those commits. The comments in `tag.yml:11` and `deploy.yml:20` say the opposite.
   - Not yet triggered: there has been no bot tag commit since the split on 2026-07-31, and today's run found no backlog. New tags will stay off the site and MCP index until the next human push.
   - **Fix:** after a tag commit, run `gh workflow run deploy.yml` (needs `actions: write`). **Value:** tagging to publishing works unattended.

## 2. Design System & UI Consistency
No new deviations: no UI files have changed since the last scan.

## 3. Status of Previous Flags
- **Reflected XSS in search: open, and missing from all four reports since #127.** First raised as unescaped `innerHTML` in #63, then as XSS in #103 and #127. `_includes/search-lunr.html:53` puts `?q=` straight into `innerHTML`. Reproduced locally: a crafted `/search/?q=` link runs script. **Top priority.**
- Public upload with no `storage.rules` in the repo (#63): **open**. Correction to #132: `upload.html` uses no Firebase Auth, so uploads are unauthenticated in the client. The deployed rules cannot be checked from here.
- `/upload/` reports to two GA4 properties (#132): **open**.
- Scan state never persists: **open**, 22 unmerged scan PRs before this one.
- Dependabot backlog with no `.github/dependabot.yml`: **open**.
- Hardcoded MCP `PLATFORMS`, unused `material-photo-gallery/` and `grid-gallery.min.*`, stray `Marketing/`, raw RGBA values: **open**.

## 4. Suggested Action/Execution Plan
```bash
claude -p "In _includes/search-lunr.html, render the query and all result fields with textContent/DOM nodes instead of innerHTML, allow only http(s) result URLs, and verify that /search/?q=<img src=x onerror=alert(1)> shows as literal text."
```
