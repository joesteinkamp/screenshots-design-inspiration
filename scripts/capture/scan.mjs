// Second, independent check: reads the finished pixels. Anything legible that
// is not known-safe text blocks the image. Returns reason -> count, no text.
// Recognition mixes in Cyrillic and Greek letters that look Latin.
const ALIKE = Object.fromEntries([..."авекмнорстухіјѕαβεικνορτυχ"].map((c, i) => [c, "abekmhopctyxijsabeiknoptux"[i]]));
const fold = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[\p{L}\p{N}]+/gu, (w) => { const l = w.replace(/./gu, (c) => ALIKE[c] || c); return /^[a-z0-9]+$/.test(l) && /[a-z0-9]/.test(w) ? l : w; });
const tokens = (s) => fold(s).match(/[\p{L}\p{N}]+/gu) || [];
const squash = (s) => tokens(s).join("");

// Recognition sometimes drops a space. Accept only whole known words run together.
function joined(t, words) {
  const reach = [true];
  for (let i = 3; i <= t.length; i++)
    for (let j = 0; j <= i - 3 && !reach[i]; j++) if (reach[j] && words.has(t.slice(j, i))) reach[i] = true;
  return !!reach[t.length];
}

/**
 * `allow` is the app's own wording; `issued` is placeholder text we made up.
 * `strict` is for the second, closer look: every word must match exactly.
 */
export function scanLines(lines, { allow, issued }, privateTerms, strict = false) {
  const reasons = {};
  const add = (k) => (reasons[k] = (reasons[k] || 0) + 1);
  if (!lines.length) add("no-text-read");
  const made = new Set(issued.flatMap(tokens));
  const words = new Set([...allow.flatMap(tokens), ...made]);
  const terms = privateTerms.map(squash).filter(Boolean);
  for (const line of lines) {
    const all = tokens(line), flat = all.join("");
    if (terms.some((t) => flat.includes(t))) add("private-term");
    for (const m of line.matchAll(/[^\s@]+@([^\s@]+\.[a-z]{2,})/gi)) if (fold(m[1]) !== "example.com") add("email");
    let singles = 0;
    for (const [i, t] of all.entries()) {
      if (words.has(t)) continue;
      if (!strict) {
        // Icons are often misread as one character. Three or more is a spaced-out name or number.
        if (/^[a-z0-9]$/.test(t) && ++singles < 3) continue;
        if (/^[a-z]+$/.test(t) && joined(t, words)) continue;
        // A cell cut short: the last word may be the start of a placeholder.
        if (i === all.length - 1 && t.length >= 3 && /(\.{2,}|…)\s*$/.test(line) && [...made].some((w) => w.startsWith(t))) continue;
      }
      add("unexpected-text");
    }
  }
  return reasons;
}
