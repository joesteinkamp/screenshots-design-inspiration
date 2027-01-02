#!/usr/bin/env node

/**
 * mark-tablet-screenshots.mjs
 *
 * Sets `"form_factor": "tablet"` in gallery.json on the screenshots that are
 * tablet-shaped rather than phone-shaped.
 *
 * Why this exists: platform (the directory) tells us iOS vs Android, but not
 * phone vs tablet, and iPad captures live inside iOS galleries alongside iPhone
 * ones. The gallery layout gives phone screenshots a narrow grid column sized
 * for a 9:19.5 frame; an iPad screenshot squeezed into that column renders
 * uselessly small. Jekyll can't measure image dimensions without an extra gem,
 * so record the classification at authoring time instead.
 *
 * Classification is by aspect ratio, not by device resolution, so it keeps
 * working for devices we haven't seen. Phone portrait screenshots cluster at
 * 0.46-0.56 (w/h) and tablet portrait at 0.75 (3:4), a wide and stable gap.
 * Landscape captures are deliberately left alone — they have their own
 * pre-existing layout behavior and aren't what this flag is for.
 *
 * Usage:
 *   node scripts/mark-tablet-screenshots.mjs             # report only
 *   node scripts/mark-tablet-screenshots.mjs --write      # update gallery.json
 */

import { markFormFactor } from "./lib/form-factor.mjs";
import { loadPhonePlatforms, repoRoot } from "./lib/platforms.mjs";

// Portrait, but meaningfully wider than any phone. Upper bound keeps squares
// and landscape out.
const TABLET_MIN_RATIO = 0.62;
const TABLET_MAX_RATIO = 1.05;

async function main() {
  const root = repoRoot();
  await markFormFactor(root, {
    // Only phone platforms give screenshots a narrow column, so the flag is
    // meaningless anywhere else.
    platforms: loadPhonePlatforms(root),
    factor: "tablet",
    matches: (width, height) => {
      const ratio = width / height;
      return ratio >= TABLET_MIN_RATIO && ratio <= TABLET_MAX_RATIO;
    },
    write: process.argv.includes("--write"),
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
