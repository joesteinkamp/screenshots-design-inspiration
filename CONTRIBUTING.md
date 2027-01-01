# Contributing

Thanks for contributing screenshots!

## Adding a new product

1. Make a folder named after the app under `Web/`, `iOS/`, `Android/` or `Email/`.
2. Drop in the images.

That's it. After your PR is merged, a bot gives each screenshot a permanent ID and creates the folder's `gallery.json` and `index.html`. The auto-tagger adds tags, titles and descriptions later, usually within a few hours.

The platform folder is the only thing that records a screenshot's platform. An app with iOS and Android screenshots gets a folder under each, with the same name.

Files that count: `png`, `jpg`, `jpeg`, `gif`, `webp` and `mp4`, directly inside the product folder. Subfolders and files starting with a dot are ignored.

## Adding, renaming or removing screenshots

Add, rename, delete or move the files. A renamed or moved file keeps its ID, title, description and tags, as long as its contents did not change. If you replace a file under the same name, it keeps its ID, so check that its title and description still fit.

If the same change also edits that product's `gallery.json`, run `npm run sync` first. Otherwise the PR check reports the old file name as missing.

To rename a product folder, move the whole folder, including `gallery.json`.

## Editing details

`<Platform>/<Product>/gallery.json` is the only file to edit. The page, search and API are generated from it. Leave `index.html` alone: it is just the page shell.

```json
{
  "name": "Airbnb",
  "category": "Travel & Hospitality",
  "styles": ["Minimalist", "Image-heavy"],
  "tags": ["Feedback", "Survey"],
  "screenshots": [
    {
      "id": "k7m2qx9d",
      "file": "Screen Shot 2020-05-25 at 10.05.56 PM.png",
      "title": "Article page with host avatar",
      "description": "A centered article with the host's avatar beside the byline.",
      "tags": ["Article Detail", "Button"],
      "hash": "9f86d081884c7d65"
    }
  ]
}
```

| Field | What it is |
|---|---|
| `name` | The app name shown in the page heading. |
| `category` | One Category from [`product_tags.csv`](product_tags.csv), or `null`. |
| `styles` | Styles from [`product_tags.csv`](product_tags.csv). |
| `tags` | Anything else about the product: flows, patterns, audience. |
| `screenshots[].id` | Permanent. Never change or copy it; links point at it. |
| `screenshots[].file` | The file name, exactly as on disk. |
| `screenshots[].title` | 3-8 words, at most 70 characters, sentence case. Names the screen and what is distinctive, without the product name. |
| `screenshots[].description` | 1-2 sentences, at most 280 characters: layout, pattern, notable state. Only what is visible. No names, emails or account details. |
| `screenshots[].tags` | Tags from [`screenshot_tags.csv`](screenshot_tags.csv). |
| `screenshots[].form_factor` | `tablet` or `foldable`, or left out. |
| `screenshots[].hash` | Written by sync, to follow renames. Don't edit it. |

Leave `title`, `description` and `form_factor` out entirely when you have nothing for them.

macOS puts a narrow no-break space (U+202F) in screenshot names, before `PM` for example. It looks like a normal space but isn't one. Don't retype file names; let sync write them.

## Checking your change

You don't have to run anything. If you want to:

```bash
npm install
npm run sync         # update gallery.json files to match the images
npm run sync:check   # report what would change, write nothing
npm run validate     # check records and page frontmatter
npm test             # tests for the tooling
```

`npm run sync -- --product "Web/Airbnb"` limits it to one product.

## What happens on your PR

1. `pr-validate.yml` checks every `gallery.json` and `index.html` you changed.
2. A summary comment lists errors and warnings. Only errors fail the check. Warnings include unrecorded files and tags that are not in the CSV.
3. Fixable YAML mistakes in `index.html` get inline suggestions you can commit with one click.

## What happens after your PR is merged

Two bot commits may follow:

- **Sync**, during the deploy: `chore(bot): sync gallery records [skip ci] [skip-recency]`.
- **Auto-tagging**, on its own schedule every 6 hours, because the vision model is too slow to run in the deploy: `chore(bot): auto-tag screenshots [skip-recency]`.

You can also run the tagger yourself; see [Auto-tagging screenshots](README.md#auto-tagging-screenshots).

## Old instructions still work

An `index.html` with `gallery-directory`, `tags` or `image_tags`, or a `tags.json`, is read into `gallery.json` by the next sync and then removed. For the name, category, per-screenshot tags and form factor, what is already in `gallery.json` wins. Product styles and tags are combined.
