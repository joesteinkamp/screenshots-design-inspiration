---
name: capture-screens
description: Capture product screenshots for the gallery from sites the user is signed in to, through Ardia or Playwright, with private content scrubbed, scanned and approved by a person before anything reaches the repo. Use for "capture Linear", "screenshot this app for the gallery", or "add screens from my account".
---

# Capture screens

The scripts enforce the privacy rules. Your job is to run them and keep page content out of the conversation.

## Never

- Open, read, snapshot or screenshot a signed-in page yourself with `ardia browse`, `playwright-cli`, a browser tool or an image read. Its content would enter the chat. Use `capture.mjs`, which prints only counts and reason codes.
- Read files under `~/.design-capture/` except `approved/`. They hold sign-ins, private URLs, private terms and unreviewed images. Never open `chrome-profile/` with another tool.
- Type into a sign-in page, or ask for a password. The user signs in.
- Run `review`, fake a terminal for it, or call `approve()`. Approval belongs to the user.
- Loosen a check to get an image through.
- Capture email, messages, banking, health, or an employer's or client's tools.

## Which browser

Runs on the user's own Mac. Set `browser` in the app's file:

| `browser` | Sign-ins it uses | Set up |
|---|---|---|
| `ardia` (default) | The ones already in Ardia, which must be running. Add `"ardiaProfile": "<name>"` for a profile other than the default. | None |
| `playwright` | Its own Chrome profile in `~/.design-capture/chrome-profile`. It does **not** see the user's everyday Chrome sign-ins. | Google Chrome and `playwright-cli` installed, then sign in once per site (step 3) |

Use Ardia instead when a site refuses Chrome without a window, or signs out whenever the browser quits. The Chrome profile keeps history and cached pages like any browser; the user can delete the folder to sign out of everything.

## Capture

1. Ask for what is missing: the app, the exact page URLs, the gallery folder (such as `Web/Linear`), and whether the account is `demo` or `real`. Prefer a demo account with made-up data. Check whether the app's terms allow automated capture, and tell the user what you found.
2. Have the user create these, or write them from what they give you:
   - `~/.design-capture/private-terms.txt`: one name, company or contact per line. Required. Ask the user to fill it in themselves rather than in chat.
   - `~/.design-capture/apps/<app>.json`:
     ```json
     { "gallery": "Web/Linear", "account": "demo", "browser": "ardia", "urls": ["https://…"], "allowText": ["My issues", "Cycles"], "allowSvg": [] }
     ```
     `allowText` is the app's own interface wording, matched as whole labels. Everything else becomes placeholder text. Photos, avatars, canvases and embeds always become grey boxes. So do drawings over 48px, such as charts, unless a CSS selector in `allowSvg` matches them.
3. Playwright only, first time: ask the user to run `node scripts/capture/capture.mjs login <app>`. Chrome opens; they sign in, then quit it with Cmd+Q.
4. `node scripts/capture/capture.mjs run <app>`
5. Ask the user to run `node scripts/capture/capture.mjs review` in their own terminal. It opens each image at full size.
6. On a branch, copy approved images from `~/.design-capture/approved/<gallery>/` into the same gallery folder, run `npm run sync -- --product "<gallery>"` and `npm run validate -- --dry-run`, and show the user the diff. Push only when asked.

Grey bars are lines the scan could not confirm, usually misread placeholder text. They are painted over and the finished image is scanned again. `run` and `review` say how many, so the user can look closely. A page with too many, or with text that looks new rather than misread, is blocked instead.

## Blocked pages

| Reason | Meaning |
|---|---|
| `unexpected-text` | Text that could not be confirmed as safe. Retry once; placeholder numbers change each time. If it repeats, try another screen of the app. |
| `private-term`, `email` | A private term or a real address was readable. |
| `still-exposed` | The re-check of the scrubbed copy found text it did not recognise. |
| `signed-out`, `redirected-elsewhere` | Ask the user to sign in: in Ardia, or with `login <app>` for Playwright. |
| `browser-profile-in-use`, `sign-in-chrome-already-open` | The sign-in Chrome is still open. Ask the user to quit it with Cmd+Q. |
| `browser-playwright-missing`, `chrome-missing` | Install `playwright-cli` or Google Chrome, or use Ardia. |
| `barcode` | A QR code or barcode was visible. It can hold a sign-in secret. |
| `wrong-page-size`, `wrong-tab`, `page-unreadable`, other `browser-…` | The browser could not open, size or read the page. With `ardiaProfile` set, check its name. Retry once, then report the code. |
| `no-text-read`, `scan-failed` | The image could not be checked, so it was dropped. |
