# Plan: find products, create accounts, capture screens

Status: capture is built for Ardia and Playwright. Tested on fake pages, including one behind a sign-in, and on a few public sites. The other two stages are proposals.

```
find (crawler, exists) -> user picks -> account (assisted) -> seed made-up data -> capture (built) -> user approves -> PR
```

Three stages, each usable alone, each ending at a choice the user makes.

## 1. Find products

Keep the weekly crawler (`scripts/crawl-candidates.mjs`, PR #66). Don't build another.

- Problem seen: most rows in the 2026-12-28 list are Show HN experiments, not products with an interface worth collecting.
- Change: rank candidates by "has an app you can sign up for", and mark free plan, card required, and gallery category. Show a short list to pick from.
- The crawler's rule that it never takes screenshots stays. Capture runs only on products the user picked.

## 2. Create accounts (assisted)

- The script opens the signup page in Ardia and fills in the name and a dedicated address. The user accepts the terms, solves any CAPTCHA, verifies the address and presses the final button.
- Never: card-required trials, phone-number workarounds, CAPTCHA solving, several accounts on one service, or an account where the terms forbid it.
- Passwords are generated and kept in the user's password manager. Nothing goes in the repo, a config file or the chat.
- Use a separate Ardia profile so these sign-ins never mix with personal ones.
- After signup, fill the workspace with made-up data. That makes demo captures look real and leaves nothing private to scrub.
- Keep a private ledger in `~/.design-capture/`: product, address used, date, how to delete the account.

## 3. Capture

See `.claude/skills/capture-screens/SKILL.md`.

## Three lenses

- **User:** three decisions per product: pick, finish signup, approve images.
- **Developer:** plain Node and one Swift file; nothing added to `package.json`; the Playwright option uses the installed `playwright-cli`. macOS only, because scanning uses Apple's on-device text recognition.
- **Agent:** reason codes instead of page text, so an agent can act on a failure without seeing private content.

## What would prove this wrong

- Capture: any fake private string, or any write to the fake editor, gets past `scripts/capture/test/`. Or real apps are blocked so often that fixing `allowText` takes longer than taking screenshots by hand.
- Accounts: most picked products need a card, a work address or a sales call, so assisted signup rarely finishes.
- Finding: fewer than a couple of picks from a month of ranked lists.

## Known limits

- No one has yet reviewed a capture of a real signed-in app. Real apps will look different in places: photos, charts, masked icons and numbered lists are simplified.
- The scan is a backstop, not proof: it can miss very faint or very short text. Replacing the text comes first, and a person looks last.
- Some busy marketing pages are still blocked.
- Small icons (up to 48px) and plain coloured boxes are kept as they are.
- Opening a page can still mark things as read or show the user as online.
- The approval step stops mistakes, not a program already running as the user.

## Rejected

- Unattended signup: it means accepting contracts on the user's behalf and getting around bot checks.
- Replacing text in the live page: editors can treat it as the user's edit and save it. Capture only reads the live page and photographs a scrubbed copy in a separate blank tab.
- Swapping a scrubbed copy into the live tab (first version): an independent review showed apps that find nodes by id would save placeholder text over real data.
- Copying the page's CSS and filtering it (second version): a second review drew private text and shapes with CSS the filter did not know. The copy now carries only an approved list of measured styles.
- `playwright-cli` for capture: it prints page titles and saves page snapshots to disk. The Playwright library does neither.
- Blocking a page for any unconfirmed line: text recognition misreads a few placeholders on every dense page, so almost no real page passed.
- Blurring: it can miss things, and it makes poor design reference.
