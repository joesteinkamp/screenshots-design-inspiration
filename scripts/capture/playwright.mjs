// Runs the capture script from capture.mjs in Google Chrome through Playwright.
// It supplies the same few functions Ardia does, so both browsers share one
// privacy path. Script on stdin, JSON reply on stdout, fixed codes only.
//
// Uses the Playwright library, not playwright-cli: the CLI prints page titles
// and addresses, and saves page snapshots to disk.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const reply = (o) => process.stdout.write(JSON.stringify(o));
const fail = (code) => reply({ success: false, code });

function library() {
  const near = [import.meta.url];
  for (const d of (process.env.PATH || "").split(path.delimiter)) {
    const f = path.join(d, "playwright-cli");
    if (fs.existsSync(f)) near.push(fs.realpathSync(f));
  }
  for (const from of near) try { return createRequire(from)("playwright-core"); } catch { /* try the next place */ }
}

const pw = library();
if (!pw) fail("playwright-missing");
else {
  setTimeout(() => process.exit(1), 110000).unref(); // leaving also ends Chrome
  let context;
  // The Chrome from the page before may still be closing: try again before giving up.
  for (let left = 3; !context && left--; ) try {
    context = await pw.chromium.launchPersistentContext(process.argv[2], {
      channel: "chrome", headless: true, viewport: null, acceptDownloads: false,
      chromiumSandbox: true, // off by default in the library; these are signed-in pages
      // Without these two, Chrome cannot read the cookies saved when the user signed in.
      ignoreDefaultArgs: ["--use-mock-keychain", "--password-store=basic"],
    });
  } catch (e) {
    if (left) await new Promise((r) => setTimeout(r, 1500));
    else fail(/existing browser session|already in use|ProcessSingleton/i.test(e.message) ? "profile-in-use" : "did-not-start");
  }
  if (context) {
    try {
      let cdp;
      const openTab = async (url) => {
        const p = await context.newPage();
        cdp = await context.newCDPSession(p);
        if (url !== "about:blank") await p.goto(url);
        return p;
      };
      const browse = async (_, method, args = "{}") => ({ data: { result: await cdp.send(method, JSON.parse(args)) } });
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const AsyncFunction = (async () => {}).constructor;
      const value = await new AsyncFunction("openTab", "closeTab", "browse", "sleep", fs.readFileSync(0, "utf8"))(openTab, (p) => p.close(), browse, sleep);
      reply({ success: true, data: { value } });
    } catch (e) { fail(e.name === "TimeoutError" ? "timeout" : "error"); } // messages can quote the address
    finally { await context.close().catch(() => {}); }
  }
}
