# Daily Repo Opportunity Scan: 2026-12-09

> No commits to `master` since `c2000d1` (2026-10-12), which is 58 days. Nothing changed in the last 24h. This run compares against the 2026-12-02 report on the unmerged branch `claude/sweet-maxwell-thlli9` (PR #129).

## 1. Net-New Opportunities (High Priority)
No significant new opportunities detected today.

## 2. Design System & UI Consistency
No new drift. All earlier findings are unchanged: 9 hardcoded `rgba(99, 102, 241, …)` in `assets/css/style.scss`, plus the unused `grid-gallery.min.*` and `material-photo-gallery/` assets.

## 3. Status of Previous Flags
- Scan state never persists. There are now 20 open `claude/sweet-maxwell-*` PRs (#63–#129), and none has merged: **open, getting worse** by one PR per run.
- Dependabot backlog with no `.github/dependabot.yml`: **open**. 13 PRs, including the `zod` 4 major bump (#124).
- MCP `PLATFORMS` hardcoded in `mcp-server/src/types.ts:5`: **open**.
- Unused `material-photo-gallery/` and `grid-gallery.min.*`: **open**.
- Stray `Marketing/` directory: **open**.
- `grid-gallery.css` duplicates the site token palette: **open**.
- Raw RGBA instead of a `--primary-rgb` token: **open** (9 sites).

## 4. Suggested Action/Execution Plan
```bash
gh pr merge 130 --squash && for n in 129 128 127 126 125 120 119 116 105 103 101 100 96 90 89 88 84 73 68 63; do gh pr close $n --delete-branch; done
```
