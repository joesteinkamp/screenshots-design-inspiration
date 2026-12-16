# Daily Repo Opportunity Scan: 2026-12-16

> One commit on `master` since the last scan: `02ecc90` (#131, 2026-12-12), which switches the site to GA4 `gtag.js`. This run compares against the 2026-12-09 report on the unmerged branch `claude/sweet-maxwell-hszkin` (PR #130).

## 1. Net-New Opportunities (High Priority)
- **The upload page now loads two GA4 properties.** `upload.html` uses `layout: default`, which includes `_includes/footer.html:22-29` and so loads `gtag` with `G-39P737YGW2`. The page also starts Firebase Analytics (`upload.html:37,52,57`) with a different property, `G-V0753XTJQB`. As a result, `/upload/` pageviews are split across two properties, and the funnel from browse to upload can't be followed in one place. **Fix:** remove `getAnalytics` from `upload.html` (Firebase Auth and Storage don't need it), or point both at one property. That gives one source of truth for upload conversion.

## 2. Design System & UI Consistency
No new drift. #131 touched only analytics markup. These earlier findings are unchanged: 9 hardcoded `rgba(99, 102, 241, …)` values in `assets/css/style.scss`, the unused `grid-gallery.min.*` and `material-photo-gallery/` assets, and the token palette duplicated in `grid-gallery.css`.

## 3. Status of Previous Flags
- Scan state never persists: **open, getting worse.** There are now 21 open `claude/sweet-maxwell-*` PRs and none has merged. This run starts a new branch from `master` again.
- Dependabot backlog with no `.github/dependabot.yml`: **open** (includes the `zod` 4 major bump, #124).
- MCP `PLATFORMS` hardcoded in `mcp-server/src/types.ts:5`: **open**.
- Unused `material-photo-gallery/` and `grid-gallery.min.*`, stray `Marketing/`, raw RGBA instead of `--primary-rgb`: **open**.
- Dead `UA-` analytics: **resolved** by #131. The new snippet is gated on `JEKYLL_ENV=production`, which `deploy.yml:86` sets.

## 4. Suggested Action/Execution Plan
```bash
claude -p "In upload.html remove the Firebase getAnalytics import, call, and measurementId so /upload/ reports only to the site-wide GA4 property in _config.yml; verify Firebase auth and storage still initialize."
```
