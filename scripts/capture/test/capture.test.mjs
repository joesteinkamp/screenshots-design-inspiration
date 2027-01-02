// Needs macOS and a running Ardia. Opens only a fake page on 127.0.0.1.
//   node --test scripts/capture/test/capture.test.mjs
// Faster: run groups side by side with DC_GROUP=1/4 ... 4/4.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), cli = path.join(here, "../capture.mjs");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "dc-test-"));
process.env.DESIGN_CAPTURE_HOME = home;
fs.writeFileSync(path.join(home, "private-terms.txt"), "Zebulon Quill\n");
// One compiled scanner shared by every group.
const bin = path.join(os.tmpdir(), "dc-test-bin-" + process.getuid());
fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
fs.symlinkSync(bin, path.join(home, "bin"));
const { captureOne, approve, clearedBy, closeSession } = await import("../capture.mjs");
const { scanLines } = await import("../scan.mjs");

const [group, groups] = (process.env.DC_GROUP || "1/1").split("/").map(Number);
let n = 0;
const test = (name, fn) => { if (n++ % groups === group - 1) nodeTest(name, fn); };

// In a child process, because captureOne blocks this one.
let child, base;
before(async () => {
  child = spawn(process.execPath, ["-e", `const h=require("fs").readFileSync(${JSON.stringify(path.join(here, "fixture.html"))});let saves=[];
    require("http").createServer((q,r)=>{
      if(q.url==="/save"){let b="";q.on("data",d=>b+=d).on("end",()=>{saves.push(b);r.end()});return}
      if(q.url==="/saves")return r.end(JSON.stringify(saves));
      if(q.url==="/style.css")return r.writeHead(200,{"content-type":"text/css"}).end(".linked{background:#f00}");
      if(q.url==="/away")return r.writeHead(302,{location:"http://localhost:"+q.socket.localPort+"/?only=clean"}).end();
      r.writeHead(200,{"content-type":"text/html"}).end(h)}).listen(0,function(){console.log(this.address().port)})`]);
  base = "http://127.0.0.1:" + await new Promise((r) => child.stdout.once("data", (d) => r(String(d).trim())));
});
after(() => { closeSession(); child.kill(); fs.rmSync(home, { recursive: true, force: true }); });

const shot = (only, test, extra) => {
  const r = captureOne(`${base}/?only=${only}`, { settleMs: 900, ...extra }, test);
  if (process.env.DC_KEEP && r.image && !test) fs.writeFileSync(path.join(process.env.DC_KEEP, only + ".png"), r.image);
  return r;
};
/** Every fake private string contains "canary". Look for it both ways up. */
function readable(png) {
  const f = path.join(home, `read-${Math.random()}.png`), v = fs.readdirSync(bin).map((x) => path.join(bin, x)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  fs.writeFileSync(f, png);
  const one = () => spawnSync(v, ["ocr", f], { encoding: "utf8" }).stdout;
  const up = one(); spawnSync("sips", ["-r", "180", f]);
  return up + one();
}
const passes = (r) => { assert.deepEqual(r.reasons, {}); assert.equal(r.ok, true); assert.doesNotMatch(readable(r.image), /canary/i); };
const run = (...a) => spawnSync(process.execPath, [cli, ...a], { encoding: "utf8", env: process.env });
/** Counts strongly red pixels, the colour of the fake face. */
function red(png) {
  const f = path.join(home, `red-${Math.random()}.png`), b = f.replace(/png$/, "bmp");
  fs.writeFileSync(f, png);
  spawnSync("sips", ["-s", "format", "bmp", f, "--out", b]);
  const d = fs.readFileSync(b), step = d.readUInt16LE(28) / 8;
  let c = 0;
  for (let i = d.readUInt32LE(10); i + 2 < d.length; i += step) if (d[i + 2] > 180 && d[i + 1] < 90 && d[i] < 90) c++;
  return c;
}

const SURFACES = ["text", "email", "phone", "cjk", "input", "placeholder", "textarea", "select", "openShadow", "closedShadow", "svg",
  "pseudo", "attr", "background", "image", "canvas", "iframe", "rerender", "inputRerender", "editor", "saveById", "optionLabel",
  "marker", "listString", "counterStyle"];
for (const s of SURFACES) {
  test(`${s}: scrubbed page passes`, () => passes(shot(s)));
  test(`${s}: with scrubbing off, the scan alone blocks it`, () => {
    const r = shot(s, { scrub: false });
    assert.ok(r.reasons["unexpected-text"], JSON.stringify(r.reasons));
  });
}
for (const s of ["photoInput", "photoContent", "photoMask", "photoFilter", "photoLetter", "photoMarker", "photoClosed", "photoDrawing", "photoOverflow", "photoClip", "photoLayers"])
  test(`${s}: a picture without text is not in the image`, () => {
    assert.ok(red(shot(s, { scrub: false }).image) > 300, "fixture must show the picture");
    const r = shot(s); passes(r);
    assert.ok(red(r.image) <= (s === "photoOverflow" ? 80 * 80 : 0), "drawn outside its icon box"); // a 40px icon, at double size
  });
for (const s of ["bodyBefore", "nestedCounter", "beforeMarker"])
  test(`${s}: text drawn by CSS is not in the image, even upside down`, () => {
    assert.match(readable(shot(s, { scrub: false }).image), /canary/i, "fixture must show the text");
    passes(shot(s));
  });
for (const s of ["okTruncated", "okNumbered", "okDate", "okDetails", "okTable", "okKanban"])
  test(`${s}: ordinary markup is not blocked`, () => { for (let i = 0; i < 2; i++) passes(shot(s)); });
test("styles from another site's stylesheet are kept", () => { const r = shot("linkedStyle"); passes(r); assert.ok(red(r.image) > 300); });
// Recognition can miss these, so the scrub has to catch them by itself.
for (const s of ["upsideDown", "faint", "emoji", "skinTone"])
  test(`${s}: replaced even where the scan cannot read it`, () => { const r = shot(s); passes(r); assert.ok(r.counts.text >= 1); });
test("several icon-font characters are replaced, one is kept", () => { const r = shot("iconFont"); passes(r); assert.equal(r.counts.text, 1); });
test("a QR code built from table cells is blocked", () => assert.ok(shot("qr").reasons.barcode));
test("a page that overrides built-in functions changes nothing and sees no calls", () => { const r = shot("tamper"); passes(r); assert.equal(r.probe.calls, 0); });
test("the second look needs exact words", () => {
  const known = { allow: ["Share"], issued: ["Willow maple"] };
  assert.equal(clearedBy(["Willow maple"], known, ["x y"]), true);
  for (const bad of [[], undefined, ["da"], ["Marple"], ["Willow J"]]) assert.equal(clearedBy(bad, known, ["x y"]), false);
});
test("a page with only safe text passes unchanged", () => { const r = shot("clean"); passes(r); assert.equal(r.counts.text, 0); });
test("all surfaces together pass", () => passes(shot("all")));
test("a 6,000-row page passes", () => { const r = shot("big"); passes(r); assert.ok(r.counts.text >= 6000); });
test("an approved drawing is kept and its text replaced", () => { const r = shot("svg", undefined, { allowSvg: ["svg"] }); passes(r); assert.equal(r.counts.boxed, 0); });
test("the live page is never changed", () => { for (const s of ["editor", "all"]) { const { saves, resizes, fetches } = shot(s).probe; assert.deepEqual({ saves, resizes, fetches }, { saves: 0, resizes: 0, fetches: 0 }); } });
test("an app saving by id only ever saves the real text", async () => {
  shot("saveById");
  const saves = await (await fetch(base + "/saves")).json();
  assert.ok(saves.length > 3);
  assert.deepEqual([...new Set(saves)], ["Canarydoc Baker real words"]);
});
test("the re-check of the drawn copy blocks unknown text", () => assert.ok(shot("text", { forgetPlaceholders: true }).reasons["still-exposed"]));
test("a redirect to another host is blocked", () =>
  assert.deepEqual(captureOne(`${base}/away`, { settleMs: 300 }).reasons, { "redirected-elsewhere": 1 }));
test("the scan rejects near misses and short numbers", () => {
  const known = { allow: ["Yesterday", "Billing", "Share"], issued: ["Cottonwood 58"] };
  for (const bad of ["Ester", "Bill Ling", "Shane", "06 12 34", "5 1 7 5", "Jo Wu", "Cottonwod", "12/04/85", "山田"]) assert.ok(scanLines([bad], known, ["x y"])["unexpected-text"], bad);
  assert.deepEqual(scanLines(["Billing Share", "Cottonwood 58", "BillingShare"], known, ["x y"]), {});
  assert.ok(scanLines(["Zebulon Quill"], { allow: ["Zebulon Quill"], issued: [] }, ["Zebulon Quill"])["private-term"]);
  assert.equal(scanLines(["jo@corp.com"], known, ["x y"]).email, 1);
  assert.ok(scanLines([], known, ["x y"])["no-text-read"]);
});
test("checks cannot be disabled, or mail opened, on real hosts", () => {
  assert.throws(() => captureOne("https://example.com", {}, { scrub: false }), /fixtures/);
  assert.throws(() => captureOne("https://mail.google.com/mail", {}), /never-captured/);
  assert.throws(() => captureOne("http://example.com", {}), /https/);
});
test("run, then approve: queued, rescanned, renamed, and nothing private printed", () => {
  fs.mkdirSync(path.join(home, "apps"), { recursive: true });
  fs.writeFileSync(path.join(home, "apps/Fix.json"), JSON.stringify({ gallery: "Web/Fix", account: "demo", settleMs: 900, urls: [`${base}/?only=text`, `${base}/?only=clean`] }));
  const r = run("run", "Fix");
  assert.equal(r.stdout, "page 1: waiting for review\npage 2: waiting for review\n");
  assert.equal(r.stderr, "");
  assert.deepEqual(fs.readdirSync(path.join(home, "raw")), []);
  const [a, b] = fs.readdirSync(path.join(home, "pending")).filter((f) => f.endsWith("json")).map((f) => path.join(home, "pending", f));
  const sum = (f) => JSON.parse(fs.readFileSync(f)).sha256;
  const out = approve(a, sum(a));
  assert.match(path.basename(out), /^fix-\d{4}-\d\d-\d\d-[0-9a-f]{8}\.png$/);
  // Changed image; then an unscanned image with a matching note.
  const png = b.replace(/json$/, "png"), seen = sum(b);
  fs.writeFileSync(png, shot("text", { scrub: false }).image);
  assert.throws(() => approve(b, seen), /changed/);
  const m = JSON.parse(fs.readFileSync(b));
  m.sha256 = spawnSync("shasum", ["-a", "256", png], { encoding: "utf8" }).stdout.slice(0, 64);
  fs.writeFileSync(b, JSON.stringify(m));
  assert.throws(() => approve(b, m.sha256), /fails-scan/);
});
test("a killed run leaves nothing, and an image left mid-scan is cleared by the next command", async () => {
  fs.mkdirSync(path.join(home, "apps"), { recursive: true });
  fs.writeFileSync(path.join(home, "apps/Kill.json"), JSON.stringify({ gallery: "Web/Kill", account: "demo", settleMs: 900, urls: [`${base}/?only=text`] }));
  const c = spawn(process.execPath, [cli, "run", "Kill"], { env: process.env, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 700)); c.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 2500));
  spawnSync("ardia", ["browse", "--session", "capture-" + c.pid, "close"], { stdio: "ignore" });
  const left = fs.readdirSync(path.join(home, "raw"));
  assert.deepEqual(left, []);
  // Killed while scanning: the image is there, its owner is not.
  fs.writeFileSync(path.join(home, "raw", c.pid + "-x.png"), "x");
  const reused = path.join(home, "raw", process.pid + "-old.png"); // id in use again, file long dead
  fs.writeFileSync(reused, "x"); fs.utimesSync(reused, 1, 1);
  run("status");
  assert.equal(fs.existsSync(reused), false);
  assert.equal(fs.existsSync(path.join(home, "raw", c.pid + "-x.png")), false);
});
test("errors print fixed codes only", () => {
  fs.mkdirSync(path.join(home, "apps"), { recursive: true });
  fs.writeFileSync(path.join(home, "apps/Bad.json"), '{"urls":[https://private.example/acct');
  const r = run("run", "Bad");
  assert.equal(r.stderr, "app-config-invalid\n"); assert.equal(r.stdout, "");
});
test("review refuses without a terminal", () => assert.match(run("review").stderr, /person-at-a-terminal/));
