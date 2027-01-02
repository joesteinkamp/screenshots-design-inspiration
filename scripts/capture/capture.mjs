#!/usr/bin/env node
// Logged-in capture with privacy checks. See .claude/skills/capture-screens.
//   capture.mjs login <app> sign in once, for apps captured with Playwright
//   capture.mjs run <app>   capture, scrub and scan the app's listed URLs
//   capture.mjs review      a person approves or rejects each image (terminal only)
//   capture.mjs status      counts only
// Prints counts and reason codes, never page text or URLs.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { nearMiss, scanLines, tokens } from "./scan.mjs";

process.umask(0o077);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const HOME = path.resolve(process.env.DESIGN_CAPTURE_HOME || path.join(os.homedir(), ".design-capture"));
const dir = (...p) => { const d = path.join(HOME, ...p); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };
const sha = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const SESSION = "capture-" + process.pid;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const closeSession = () => spawnSync("ardia", ["browse", "--session", SESSION, "close"], { stdio: "ignore", timeout: 15000 });
const DENY = /(^|\.)(mail\.google|outlook\.(live|office|office365)|mail\.yahoo|mail\.proton|messages\.google|web\.whatsapp|fastmail|mail\.zoho)\.(com|me)$|^outlook\.cloud\.microsoft$|(^|\.)icloud\.com$/;
const SIGN_IN = /(^|[/_-])(log[-_]?[io]n|sign[-_]?in|sessions?\/new|sso|o?auth2?|authenticate|authorize|identifier)([/_.-]|$)/i;
const UI = ("Home|Search|Settings|Help|Inbox|Notifications|Projects|Teams|Members|Dashboard|Reports|Calendar|Tasks|" +
  "Files|Templates|Favorites|Archive|Trash|Share|Edit|Save|Cancel|Delete|Create|New|Add|Filter|Sort|Group|View|" +
  "Export|Import|Invite|Upgrade|Log out|Sign out|Profile|Account|Billing|Status|Priority|Assignee|Due date|Name|" +
  "Description|Comments|Activity|Today|Yesterday|Tomorrow|All|None|More|Less|Back|Next|Done|In progress|To do|Backlog|Submit|Reset").split("|");

function assertOutsideGit() {
  for (let d = HOME; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) throw new Error("capture-home-inside-git-repo");
    if (d === path.dirname(d)) return;
  }
}
function vision(...args) {
  const src = path.join(HERE, "vision.swift");
  const bin = path.join(dir("bin"), "vision-" + sha(src).slice(0, 12));
  if (!fs.existsSync(bin)) {
    const tmp = bin + "." + process.pid;
    execFileSync("swiftc", ["-O", src, "-o", tmp], { stdio: "pipe" });
    fs.renameSync(tmp, bin);
  }
  return execFileSync(bin, args, { encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 24 });
}
function privateTerms() {
  const f = path.join(HOME, "private-terms.txt");
  const t = fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#")) : [];
  if (!t.length) throw new Error("private-terms-missing");
  return t;
}
/** Sign-ins for Playwright live here, apart from the user's everyday Chrome. */
const profile = () => dir("chrome-profile");
function checkUrl(url) {
  const u = new URL(url), local = u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !local) throw new Error("url-not-https");
  if (DENY.test(u.hostname.replace(/\.$/, ""))) throw new Error("host-never-captured");
  return { u, local };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
/** A killed run can leave an unreviewed image. Every command clears those first. */
function clearStale() {
  for (const name of fs.readdirSync(dir("raw"))) {
    const f = path.join(HOME, "raw", name), old = Date.now() - (fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 600000;
    if (old || !alive(Number(name.split("-")[0]))) fs.rmSync(f, { force: true }); // age too: process ids get reused
  }
}
/** Clears a line only if the second reading saw as many words as the first, and about as many letters. */
const count = (lines) => lines.flatMap(tokens).filter((t) => t.length > 1 || /[^a-z0-9]/.test(t)).length;
const letters = (lines) => lines.flatMap(tokens).join("").length;
export const clearedBy = (lines, known, terms, first = "") => !!lines?.length && count(lines) >= Math.max(1, count([first])) && letters(lines) >= letters([first]) - 2 && !Object.keys(scanLines(lines, known, terms, true)).length;
function scanFile(png, known, terms) {
  try {
    const { codes, lines: seen, also } = JSON.parse(vision("ocr", png));
    if (codes) return { reasons: { barcode: codes } }; // can hold a sign-in secret no one can see
    const check = (lines, strict) => scanLines(lines, known, terms, strict);
    // Recognition sometimes garbles a clear line. Look again, closer, at that exact
    // spot; it is cleared only if every word there is then known exactly.
    const unsure = seen.filter((l) => Object.keys(check([l.text])).join() === "unexpected-text");
    const again = unsure.length && unsure.length <= 40 ? JSON.parse(vision("reread", png, JSON.stringify(unsure.map((l) => l.box)))) : [];
    const cleared = new Set(unsure.filter((_, i) => clearedBy(again[i], known, terms, unsure[i].text)));
    const left = seen.filter((l) => !cleared.has(l));
    const unknown = left.filter((l) => Object.keys(check([l.text])).length);
    const reasons = seen.length && !left.length ? {} : check(left.map((l) => l.text));
    // A private term or address counts in any reading, even one that was not used above.
    for (const [k, v] of Object.entries(check([...also, ...again.flat()]))) if (/^(private-term|email)$/.test(k)) reasons[k] ??= v;
    return { reasons, unknown, lines: seen.length };
  } catch { return { reasons: { "scan-failed": 1 } }; }
}
/**
 * On a dense page a few placeholder words are always misread. Rather than trust
 * them, paint over each line that could not be confirmed and scan the new image
 * from scratch. Lines that look like new text rather than a misread, beyond a
 * few garbled icons on a big page, mean the scrub itself may have failed. So do
 * too many lines of any kind. Then the page stays blocked.
 */
function scanAndCover(png, known, terms) {
  let s = scanFile(png, known, terms), covered = 0, odd = 0;
  const share = (x) => Math.floor((s.lines || 0) * x), limit = share(0.25), oddLimit = share(0.03);
  for (let round = 0; round < 4 && Object.keys(s.reasons).join() === "unexpected-text"; round++) {
    covered += s.unknown.length;
    odd += s.unknown.filter((l) => !nearMiss(l.text, known)).length;
    if (!s.unknown.length || covered > limit || odd > oddLimit) break;
    try { vision("cover", png, JSON.stringify(s.unknown.map((l) => l.box))); } catch { return { reasons: { "scan-failed": 1 }, covered }; }
    s = scanFile(png, known, terms);
  }
  return { reasons: s.reasons, covered };
}

/** Returns { ok, reasons, image?, known? }. `test` options work only on 127.0.0.1. */
export function captureOne(url, cfg, test = {}) {
  const { u, local } = checkUrl(url);
  if (Object.keys(test).length && !local) throw new Error("test-options-only-work-on-fixtures");
  const scrub = test.scrub ?? true;
  const terms = privateTerms();
  clearStale();
  const raw = path.join(dir("raw"), `${process.pid}-${randomUUID()}.png`);
  const allow = [...UI, ...(cfg.allowText || [])];
  const J = JSON.stringify, vp = cfg.viewport || { width: 1440, height: 900 };
  // Sent over stdin so the URL is never written to disk.
  const script = `
${fs.readFileSync(path.join(HERE, "page.js"), "utf8")}
const vp = ${J(vp)};
// Sized while blank, so the app never sees a resize.
// openTab, not withTab: only openTab makes its tab the one browse("cdp") acts on.
async function open(url, scale = 1) {
  // The copy never needs the app's sign-in, so only the live page uses a named profile.
  const name = ${J(cfg.browser !== "playwright" && cfg.ardiaProfile || null)};
  let p;
  if (url && name) {
    const { tabId, targetId } = (await browse("tab", "new", "--profile", name, "--background", "about:blank")).data;
    await browse("tab", tabId); // without this, browse("cdp") reports the tab as gone
    p = await getTabByTargetId(targetId);
  } else p = await openTab("about:blank");
  const size = () => browse("cdp", "Emulation.setDeviceMetricsOverride", JSON.stringify({ ...vp, deviceScaleFactor: scale, mobile: false }));
  try { await p.setViewportSize(vp); if (scale !== 1) await size(); } catch (e) {
    // Ardia refuses this on tabs it has marked as shown; size the page through DevTools instead.
    if (e.code !== "viewport_needs_hidden_tab" && e.code !== "viewport_unsupported") throw e;
    await size();
  }
  if (url) await p.goto(url);
  return p;
}
// Returned in the reply, not saved by the browser, so a killed run cannot leave one behind.
async function shoot() {
  const r = await browse("cdp", "Page.captureScreenshot", '{"format":"png"}');
  return r.data?.data || r.data?.result?.data || null;
}
const live = await open(${J(url)});
await sleep(${cfg.settleMs ?? 2500});
const cdp = async (m, a) => { const r = await browse("cdp", m, JSON.stringify(a || {})); return r.data?.result ?? r.data; };
const tree = await cdp("Page.getFrameTree");
// In a separate JavaScript world: the app's overrides of built-in functions
// are neither called nor able to change what is read.
const world = await cdp("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: "capture" });
const read = async (expression) => {
  const got = await cdp("Runtime.evaluate", { contextId: world.executionContextId, returnByValue: true, expression });
  return got?.result?.value ?? got?.value;
};
const at = await read("({ host: location.host, path: location.pathname, width: innerWidth })");
if (!at) return { reason: "page-unreadable" };
if (at.host !== ${J(u.host)}) return { reason: "redirected-elsewhere" };
if (at.path !== ${J(u.pathname)} && ${SIGN_IN}.test(at.path)) return { reason: "signed-out" };
const moved = at.path.replace(/[/]$/, "") !== ${J(u.pathname.replace(/\/$/, ""))};
if (at.width !== vp.width) return { reason: "wrong-page-size" };
if (!${scrub}) return { png: await shoot(), exposed: 0, issued: [] };
const page = await read("(" + readPage + ")(" + ${J(J({ allow, allowSvg: cfg.allowSvg || [] }))} + ")");
if (!page?.root) return { reason: "page-unreadable" };
const probe = ${local} ? await live.evaluate(() => window.__fixture || null) : null;
await closeTab(live);
const copy = await open(null, 2); // sharper text to scan, and a better picture
if (!(await copy.evaluate((w) => innerWidth === w && devicePixelRatio === 2, vp.width))) return { reason: "wrong-page-size" };
if (${!!test.forgetPlaceholders}) page.issued = [];
const [exposed, spelled] = await copy.evaluate(drawCopy, page);
if (exposed) return { reason: "still-exposed" };
await sleep(200);
// Ask the tab about to be photographed, not the handle, that it is the blank one.
const shown = await browse("cdp", "Runtime.evaluate", '{"expression":"location.href","returnByValue":true}');
if ((shown.data?.result?.result ?? shown.data?.result)?.value !== "about:blank") return { reason: "wrong-tab" };
return { png: await shoot(), exposed, moved, spelled, issued: page.issued, counts: page.counts, probe };`;
  try {
    const [cmd, ...args] = cfg.browser === "playwright" ? [process.execPath, path.join(HERE, "playwright.mjs"), profile()]
      : ["ardia", "browse", "script", "--session", SESSION, "--close", "--json", "--max-output", "0"];
    const r = spawnSync(cmd, args, { input: script, encoding: "utf8", maxBuffer: 1 << 28, timeout: 120000 });
    let out;
    try { out = JSON.parse(r.stdout); } catch { return { ok: false, reasons: { "browser-unreadable-reply": 1 } }; }
    if (!out.success) return { ok: false, reasons: { ["browser-" + (/^[\w-]+$/.test(out.code) ? out.code : "error")]: 1 } };
    const v = out.data.value;
    if (v?.reason) return { ok: false, reasons: { [v.reason]: 1 } };
    if (!Number.isInteger(v?.exposed) || !Array.isArray(v.issued)) return { ok: false, reasons: { "browser-unreadable-reply": 1 } };
    if (!v.png) return { ok: false, reasons: { "no-image": 1 } };
    fs.writeFileSync(raw, Buffer.from(v.png, "base64"));
    const known = { allow, issued: v.issued };
    const { reasons, covered = 0 } = scanAndCover(raw, known, terms);
    const ok = !Object.keys(reasons).length;
    return { ok, reasons, covered, moved: !!v.moved, spelled: v.spelled, known, counts: v.counts, probe: v.probe, image: ok || local ? fs.readFileSync(raw) : undefined };
  } finally { fs.rmSync(raw, { force: true }); }
}

const pending = () => fs.readdirSync(dir("pending")).filter((f) => f.endsWith(".json")).map((f) => path.join(HOME, "pending", f))
  .filter((f) => fs.existsSync(f.replace(/json$/, "png")));
function queue(app, gallery, { image, known, covered, moved }) {
  const base = path.join(dir("pending"), randomUUID());
  const sha256 = createHash("sha256").update(image).digest("hex");
  fs.writeFileSync(base + ".json", JSON.stringify({ app, gallery, known, covered, moved, sha256 })); // note first: no image without one
  fs.writeFileSync(base + ".png", image);
}
/** Scans again rather than trusting a note that says it was scanned. */
export function recheck(metaFile, seenSha) {
  const m = JSON.parse(fs.readFileSync(metaFile, "utf8")), png = metaFile.replace(/json$/, "png"), now = sha(png);
  if (now !== m.sha256 || (seenSha && seenSha !== now)) throw new Error("image-changed-since-scan");
  const { reasons } = scanFile(png, m.known, privateTerms());
  if (reasons["scan-failed"]) throw new Error("scan-failed");
  if (Object.keys(reasons).length) throw new Error("image-fails-scan");
  return now;
}
export function approve(metaFile, seenSha) {
  if (!seenSha) throw new Error("image-not-reviewed");
  recheck(metaFile, seenSha);
  const m = JSON.parse(fs.readFileSync(metaFile, "utf8")), png = metaFile.replace(/json$/, "png");
  const slug = m.app.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const dest = path.join(dir("approved", ...m.gallery.split("/")), `${slug}-${new Date().toISOString().slice(0, 10)}-${m.sha256.slice(0, 8)}.png`);
  vision("clean", png, dest);
  fs.rmSync(png); fs.rmSync(metaFile);
  return dest;
}
function readConfig(app) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(HOME, "apps", app + ".json"), "utf8")); }
  catch (e) { throw new Error(e.code === "ENOENT" ? "app-config-missing" : "app-config-invalid"); }
  if (!/^(Web|iOS|Android|Email)\/[^/.][^/]*$/.test(cfg.gallery || "")) throw new Error("bad-gallery");
  if (!["demo", "real"].includes(cfg.account)) throw new Error("account-must-be-demo-or-real");
  if (!["ardia", "playwright"].includes(cfg.browser ??= "ardia")) throw new Error("browser-must-be-ardia-or-playwright");
  if (!Array.isArray(cfg.urls) || !cfg.urls.length) throw new Error("no-urls");
  return cfg;
}
// Anything that is not one of our fixed codes could quote private data.
const code = (e) => (/^[a-z-]+$/.test(e.message) || e.message.startsWith("usage:") ? e.message : "unexpected-error");

/** Ordinary Chrome with no automation attached. The user types; nothing here reads the page. */
function login(cfg) {
  if (cfg.browser !== "playwright") throw new Error("login-is-only-for-playwright");
  if (!fs.existsSync(CHROME)) throw new Error("chrome-missing");
  const { u } = checkUrl(cfg.urls[0]);
  let lock; // a link named "<computer>-<process id>" while Chrome is open
  try { lock = fs.readlinkSync(path.join(profile(), "SingletonLock")); } catch { /* not open */ }
  if (lock && alive(Number(lock.split("-").at(-1)))) throw new Error("sign-in-chrome-already-open");
  console.log("Sign in in the new Chrome window, then quit that Chrome with Cmd+Q.");
  // Site address only: the full one could hold a private name, and arguments show in the process list.
  spawnSync(CHROME, [`--user-data-dir=${profile()}`, "--no-first-run", "--no-default-browser-check", u.origin], { stdio: "ignore" });
  console.log("closed; now use: run <app>");
}

const notes = ({ covered, moved }) => [covered && ` (${covered} unconfirmed lines painted grey: look closely)`, moved && " (the app opened a different page than the one listed)"].filter(Boolean).join("");

async function main([cmd, app]) {
  assertOutsideGit();
  clearStale();
  if (cmd === "run" || cmd === "login") {
    if (!/^[\w .-]+$/.test(app || "") || app.startsWith(".")) throw new Error("usage: run <app> | login <app>");
    const cfg = readConfig(app);
    if (cmd === "login") return login(cfg);
    let bad = 0;
    for (const [i, url] of cfg.urls.entries()) {
      let r;
      try { r = captureOne(url, cfg); } catch (e) { r = { ok: false, reasons: { [code(e)]: 1 } }; }
      if (r.ok) queue(app, cfg.gallery, r); else bad++;
      console.log(`page ${i + 1}: ${r.ok ? "waiting for review" + notes(r) : "BLOCKED " + JSON.stringify(r.reasons)}`);
    }
    closeSession();
    process.exitCode = bad ? 1 : 0;
  } else if (cmd === "review") {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("review-needs-a-person-at-a-terminal");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try { for (const f of pending()) {
      const png = f.replace(/json$/, "png");
      let seen;
      try { seen = recheck(f); } catch (e) {
        if (!/^image-(changed-since|fails)-scan$/.test(e.message)) throw e; // our problem, not the image's: keep it
        fs.rmSync(png); fs.rmSync(f); console.log("deleted before review: " + code(e)); continue;
      }
      spawnSync("open", [png]);
      const m = JSON.parse(fs.readFileSync(f, "utf8"));
      const a = (await rl.question(`${m.app}${notes(m)}: publish this image? [y]es / [n]o, delete / [s]kip: `)).trim().toLowerCase();
      if (a === "y") { try { console.log("approved → " + approve(f, seen)); } catch (e) { console.log("NOT approved: " + code(e)); } }
      else if (a === "n") { fs.rmSync(png); fs.rmSync(f); console.log("deleted"); }
    } } finally { rl.close(); } // an open prompt would keep this running after an error
  } else if (cmd === "status") console.log(`${pending().length} waiting for review`);
  else throw new Error("usage: capture.mjs login <app> | run <app> | review | status");
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch((e) => { console.error(code(e)); process.exitCode = 2; });
