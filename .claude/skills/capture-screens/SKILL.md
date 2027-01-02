---
name: capture-screens
description: Capture product screenshots for the gallery from sites the user is signed in to in Ardia, with private content scrubbed, scanned and approved by a person before anything reaches the repo. Use for "capture Linear", "screenshot this app for the gallery", or "add screens from my account".
---

# Capture screens

The scripts enforce the privacy rules. Your job is to run them and keep page content out of the conversation.

## Never

- Open, read, snapshot or screenshot a signed-in page yourself with `ardia browse`, a browser tool or an image read. Its content would enter the chat. Use `capture.mjs`, which prints only counts and reason codes.
- Read files under `~/.design-capture/` except `approved/`. They hold private URLs, private terms and unreviewed images.
- Run `review`, fake a terminal for it, or call `approve()`. Approval belongs to the user.
- Loosen a check to get an image through.
- Capture email, messages, banking, health, or an employer's or client's tools.

## Capture

1. Ask for what is missing: the app, the exact page URLs, the gallery folder (such as `Web/Linear`), and whether the account is `demo` or `real`. Prefer a demo account with made-up data. Check whether the app's terms allow automated capture, and tell the user what you found.
2. Have the user create these, or write them from what they give you:
   - `~/.design-capture/private-terms.txt`: one name, company or contact per line. Required. Ask the user to fill it in themselves rather than in chat.
   - `~/.design-capture/apps/<app>.json`:
     ```json
     { "gallery": "Web/Linear", "account": "demo", "urls": ["https://…"], "allowText": ["My issues", "Cycles"], "allowSvg": [] }
     ```
     `allowText` is the app's own interface wording, matched as whole labels. Everything else becomes placeholder text. Photos, avatars, canvases and embeds always become grey boxes. So do drawings over 48px, such as charts, unless a CSS selector in `allowSvg` matches them.
3. `node scripts/capture/capture.mjs run <app>`
4. Ask the user to run `node scripts/capture/capture.mjs review` in their own terminal. It opens each image at full size.
5. On a branch, copy approved images from `~/.design-capture/approved/<gallery>/` into the same gallery folder, run `npm run sync -- --product "<gallery>"` and `npm run validate -- --dry-run`, and show the user the diff. Push only when asked.

## Blocked pages

| Reason | Meaning |
|---|---|
| `unexpected-text` | Readable text that isn't known to be safe. Often an interface label missing from `allowText`; ask the user which. |
| `private-term`, `email` | A private term or a real address was readable. |
| `still-exposed` | The re-check of the scrubbed copy found text it did not recognise. |
| `redirected-elsewhere` | Usually signed out. Ask the user to sign in. |
| `barcode` | A QR code or barcode was visible. It can hold a sign-in secret. |
| `wrong-page-size`, `browser-…` | Ardia could not open or size the page. Retry once, then report the code. |
| `no-text-read`, `scan-failed` | The image could not be checked, so it was dropped. |
