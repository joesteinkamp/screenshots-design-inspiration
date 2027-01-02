#!/usr/bin/env node

/**
 * mark-foldable-screenshots.mjs
 *
 * Sets `"form_factor": "foldable"` in gallery.json on the screenshots captured
 * on an unfolded foldable's inner display, so the gallery can give them a wider
 * column than a phone-shaped shot.
 *
 * Why this exists: the directory tells us the platform (Android) but not the
 * form factor, and an unfolded foldable capture is nearly square — squeezed
 * into the narrow phone column it renders tiny, the same problem the tablet flag
 * solves for iPad captures inside iOS galleries. Jekyll can't measure image
 * dimensions without an extra gem, so record the classification at authoring
 * time instead. This is the foldable sibling of
 * scripts/mark-tablet-screenshots.mjs.
 *
 * Classification is by resolution, not by a hand-maintained file list, so it
 * keeps working for screenshots we haven't seen. Two facts make it robust:
 *   1. Foldables are an Android form factor, so we only look inside Android
 *      galleries — that keeps iPad (iOS) captures out of the foldable bucket.
 *      A screenshot has one form_factor, and foldable wins over tablet.
 *   2. An unfolded inner display is nearly square. Measured short/long edge
 *      ratios cluster high and tight:
 *        Galaxy Z Fold 3/4/5   2176x1812  -> 0.833
 *        Galaxy Z Fold 6       2160x1856  -> 0.859
 *        Pixel Fold (2023)     2208x1840  -> 0.833
 *        OnePlus Open          2440x2268  -> 0.930
 *        Pixel 9 Pro Fold      2152x2076  -> 0.965
 *      Android phone shots (portrait OR landscape) sit at 0.46-0.56, a wide and
 *      stable gap below. Folded / cover-screen captures are even narrower and
 *      are deliberately left alone — they render fine in the phone column and
 *      aren't what this flag is for.
 *
 * The min-edge floor keeps square icons, logos, and other small square assets
 * out; anything near-square but below it is reported, never silently dropped.
 *
 * Usage:
 *   node scripts/mark-foldable-screenshots.mjs             # report only
 *   node scripts/mark-foldable-screenshots.mjs --write     # update gallery.json
 */

import { markFormFactor } from "./lib/form-factor.mjs";
import { repoRoot } from "./lib/platforms.mjs";

// Foldables are an Android form factor. Scoping detection here is what keeps
// iPad captures from being read as foldables.
const FOLDABLE_PLATFORMS = ["Android"];

// Nearly square. An unfolded inner display's short/long edge ratio is >= ~0.72
// across every current foldable (see header); phone shots sit far below at
// ~0.5. Orientation-independent, so it catches portrait and landscape captures
// alike.
const FOLDABLE_MIN_RATIO = 0.72;

// Below this short edge a near-square image is almost certainly an icon, logo,
// or other asset rather than a real inner-display capture. Native foldable
// captures have a short edge well over 1500px; the floor stays generous so a
// mildly downscaled contribution still qualifies.
const FOLDABLE_MIN_SHORT_EDGE = 800;

async function main() {
  const skippedTooSmall = [];
  await markFormFactor(repoRoot(), {
    platforms: FOLDABLE_PLATFORMS,
    factor: "foldable",
    replaces: ["tablet"],
    matches: (width, height, label) => {
      const shortEdge = Math.min(width, height);
      if (shortEdge / Math.max(width, height) < FOLDABLE_MIN_RATIO) return false;
      if (shortEdge < FOLDABLE_MIN_SHORT_EDGE) {
        skippedTooSmall.push(`${label} (${width}x${height})`);
        return false;
      }
      return true;
    },
    write: process.argv.includes("--write"),
  });

  if (skippedTooSmall.length) {
    console.log(
      `\n${skippedTooSmall.length} near-square image(s) skipped as below the ` +
        `${FOLDABLE_MIN_SHORT_EDGE}px short-edge floor (raise FOLDABLE_MIN_SHORT_EDGE if any are real captures):`
    );
    for (const s of skippedTooSmall) console.log(`  ${s}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
