// Second, independent check: reads the finished pixels. Anything legible that
// is not known-safe text blocks the image. Returns reason -> count, no text.
// Recognition mixes in Cyrillic and Greek letters that look Latin.
const ALIKE = Object.fromEntries([..."авекмнорстухіјѕαβεικνορτυχ"].map((c, i) => [c, "abekmhopctyxijsabeiknoptux"[i]]));
const fold = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[\p{L}\p{N}]+/gu, (w) => { const l = w.replace(/./gu, (c) => ALIKE[c] || c); return /^[a-z0-9]+$/.test(l) && /[a-z0-9]/.test(w) ? l : w; });
export const tokens = (s) => fold(s).match(/[\p{L}\p{N}]+/gu) || [];
const squash = (s) => tokens(s).join("");

// Recognition sometimes drops a space. Accept only whole known words run together.
function joined(t, words) {
  const reach = [true];
  for (let i = 3; i <= t.length; i++)
    for (let j = 0; j <= i - 3 && !reach[i]; j++) if (reach[j] && words.has(t.slice(j, i))) reach[i] = true;
  return !!reach[t.length];
}

function edits(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}
/**
 * False if a line holds text that looks new, not a misread or cut-off safe word.
 * One to three Latin letters or digits prove nothing: garbled icons read that way.
 */
export function nearMiss(line, { allow, issued }) {
  const words = [...new Set([...allow, ...issued].flatMap(tokens))];
  return tokens(line).every((t) => t.length === 1 || /^[a-z0-9]{1,3}$/.test(t) || /^[2347]+$/.test(t) || words.some((w) =>
    w === t || (w.startsWith(t) && issued.some((s) => tokens(s).includes(w))) || edits(t, w) <= (t.length >= 8 ? 2 : t.length >= 4 ? 1 : 0)));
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
