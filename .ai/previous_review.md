# Daily Repo Opportunity Scan: 2026-12-30

> No commits to `master` since `02ecc90` (2026-12-12). `.ai/previous_review.md` is still missing from `master`, so this run compares against the 23 open scan PRs (latest: #133, 2026-12-23). The findings below are in older code that earlier scans missed.

## 1. Net-New Opportunities (High Priority)
1. **The product crawler discards last week's candidates every Monday.** `.github/workflows/crawl.yml` starts from `master`, where `crawler/seen.json` is empty, then force-pushes over `crawler/candidates` (PR #66, open since 2026-07-20, 24 force-pushes).
   - Only the newest manifest survives, and dedupe never carries over: `microsandbox` and `Memorable` are in both the 12-21 and 12-28 lists.
   - **Fix:** before crawling, restore `crawler/` from `origin/crawler/candidates` if that branch exists. **Value:** candidates accumulate until someone reviews them.
   - **Do not merge #66 yet.** `domainOf()` (`scripts/crawl-candidates.mjs`) reduces GitHub-hosted projects to `github.com`, and the 12-28 list has one. Merging would mark all of `github.com` as seen and block most of the GitHub source (first raised in #68). Exempt shared hosts (`github.com`, `github.io`, `vercel.app`) first.
2. **The MCP server's main screenshot tool cannot reach most of the library.** `_plugins/products_json.rb:42` keeps only the first 10 images per gallery (`images.take(10)`), and `get_product_screenshots` reads only that list and has no offset.
   - 271 of 435 galleries exceed 10 images, so 5,976 of 9,590 images (62%) are out of its reach. Tagged ones can still be found through `search_screenshots_by_tags`.
   - **Fix:** export every image, add `offset` to the tool, and cap `download_urls` in `productSummary()` so list responses stay small. **Value:** agents can page through whole galleries.
3. **The same tool silently picks one platform.** 39 product names exist on more than one platform. With no `platform` given, `mcp-server/src/tools.ts:120` returns the first match: "ChatGPT" gives Android and never mentions Web. **Fix:** list the other platforms in the response.

## 2. Design System & UI Consistency
No new deviations: no UI files have changed since the last scan.

## 3. Status of Previous Flags
- **Reflected XSS in search: open, top priority.** `_includes/search-lunr.html:53` still puts `?q=` into `innerHTML`. The code is unchanged since #133 reproduced it.
- Lightbox key-handler leak, and arrows ignoring filters (#133): **open**.
- Auto-tag commits will not trigger a deploy (#133): **open**, not yet triggered.
- Unauthenticated upload with no `storage.rules` in the repo (#63): **open**.
- `/upload/` reports to two GA4 properties (#132): **open**.
- Crawler's fixed source order starves Product Hunt and GitHub (#126): **open**. The 12-28 list is 2 YC and 13 Show HN.
- Scan state never persists: **open**, 23 unmerged scan PRs before this one.
- No `.github/dependabot.yml`, hardcoded MCP `PLATFORMS`, unused `material-photo-gallery/` and `grid-gallery.min.*`, stray `Marketing/`, raw RGBA values: **open**.

## 4. Suggested Action/Execution Plan
```bash
claude -p "In _includes/search-lunr.html, render the query and all result fields with textContent/DOM nodes instead of innerHTML, allow only http(s) or site-relative result URLs, and verify that /search/?q=<img src=x onerror=alert(1)> shows as literal text."
```
