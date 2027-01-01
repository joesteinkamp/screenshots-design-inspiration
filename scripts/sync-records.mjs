#!/usr/bin/env node

/**
 * sync-records.mjs
 *
 * Makes every `<Platform>/<Product>/gallery.json` match the image and video
 * files next to it: adds new ones, keeps ids across renames and moves, drops
 * deleted ones, and absorbs old-style tags.json / frontmatter.
 *
 * Usage:
 *   node scripts/sync-records.mjs                          # write changes
 *   node scripts/sync-records.mjs --check                  # write nothing
 *   node scripts/sync-records.mjs --product "Web/Airbnb"   # one product
 *
 * Exit codes:
 *   0 — done (or, with --check, nothing would change)
 *   1 — a product could not be read and was left untouched, or --check found
 *       changes; every other product is still written
 *   2 — nothing was written (missing or invalid vocabulary, bad arguments)
 */

import path from "node:path";
import { repoRoot } from "./lib/platforms.mjs";
import { applySync, planSync } from "./lib/sync.mjs";

function parseArgs(args) {
  const flags = { check: false, product: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--check") flags.check = true;
    else if (args[i] === "--product" && args[i + 1]) flags.product = args[++i];
    // A misspelled --check must not turn into a write run.
    else throw new Error(`Unknown argument "${args[i]}". Use --check and --product "Web/Airbnb".`);
  }
  return flags;
}

try {
  const flags = parseArgs(process.argv.slice(2));
  const root = repoRoot();
  const plan = planSync(root, flags);
  const relative = (file) => path.relative(root, file);

  for (const notice of plan.notices) console.log(`  ${notice}`);
  for (const error of plan.errors) console.error(`  [ERROR] ${error.message} (left untouched)`);

  if (flags.check) {
    for (const w of plan.writes) console.log(`  would write ${relative(w.path)}`);
    for (const d of plan.deletes) console.log(`  would delete ${relative(d.path)}`);
  } else {
    applySync(plan);
  }

  const changes = plan.writes.length + plan.deletes.length;
  console.log(
    changes === 0
      ? "Records are up to date."
      : `${plan.writes.length} file(s) ${flags.check ? "would be " : ""}written, ` +
          `${plan.deletes.length} ${flags.check ? "would be " : ""}deleted.`
  );
  process.exitCode = plan.errors.length || (flags.check && changes) ? 1 : 0;
} catch (err) {
  console.error(err.message);
  process.exitCode = 2;
}
