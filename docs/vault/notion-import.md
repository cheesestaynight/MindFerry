# Import from Notion — batch import into the Library

Step 2 of the Obsidian-model plan (28/11/2026). One import = one Notion
export converted to Markdown, then loaded as Library documents under the
step-1 vault conventions (kind article, location inbox, `source_provider:
notion`, tags `notion` + the original tags, `[[links]]` kept verbatim).
Imported notes export back to `Sources/Web/` for now (the step-1 export
maps only Raindrop and Skyloom to their own folders; a `Sources/Notion/`
folder is a follow-up, see the note at the end).

## How it works

1. **Export from Notion.** Two routes, pick one:
   - **Export .zip (recommended for v1).** In Notion: Settings → Export
     all workspace content → format HTML, Include everything, Create
     folders for subpages. Needs a workspace admin. No token, no internet
     at conversion time. Databases are NOT preserved this way — each
     database page imports as one note, its rows do not become separate
     notes.
   - **Notion API.** A Notion integration (token) shared with the pages to
     import. Preserves databases, formulas, and relations — they become
     Obsidian Bases. Needs the integration token and internet.
2. **Convert with obsidian-importer.** Open the official Obsidian desktop
   plugin "Import notes" (obsidian-importer, open source) and choose the
   Notion importer: point it at the .zip (route 1) or connect the
   integration (route 2). The converter writes one Markdown file per page,
   with frontmatter (title, dates, tags, source URL), and copies
   attachments next to the files. This step runs inside the Obsidian
   desktop app — there is no CLI, so it is a manual step on a computer
   with Obsidian installed.
3. **Run the import.** Copy the Markdown folder into the backend container
   and run `api/server/scripts/import-notion.js` (see "Run it" below).
   Each file becomes one Library document; re-running the import is safe
   (the same file upserts the same document, and a title or author Vincent
   changed is kept).
4. **Verify.** The script prints created/updated/skipped/error counts and
   writes `import-manifest.json` into the input folder. The documents land
   in the Inbox, ready for Ask, and export under the vault rules.

## What Vincent must provide

- **The .zip route:** the Notion export .zip itself (or the converted
  Markdown folder, if he already ran obsidian-importer). Nothing else.
- **The API route:** the integration token, plus the list of pages shared
  with that integration. The token is pasted into Obsidian on his own
  computer, never sent to Kem.
- **Which pages:** if he does not want the whole workspace, say which
  pages (or the top-level folder) to import. Default is everything in the
  folder given to the script.

## Run it

Inside the backend container (same pattern as the sync scripts):

```sh
docker exec mindferry-backend node /app/api/server/scripts/import-notion.js --in <dir> [--user <id>] [--collection <name>]
docker exec mindferry-backend node /app/api/server/scripts/import-notion.js --in <dir> --dry-run
docker exec mindferry-backend node /app/api/server/scripts/import-notion.js --in <dir> --check
```

- `--in <dir>` is required: the folder of Markdown from obsidian-importer.
- `--user <id>` defaults to the owner's id (`6ab749ca509ec21a7a2594e9`).
- `--collection <name>` tags and groups the import as one collection
  (default: the top-level folder of each file, when it is in a subfolder).
- `--check` connects and reports how many files would be created vs
  updated, plus the library-cap headroom. `--dry-run` prints the mapping
  (path → create/update, title, tags) without writing. Both write nothing.
- Exit codes: 2 on a usage error (no `--in`, or `MONGO_URI` not set),
  1 on a fatal error, 0 on success. When the library is full the script
  refuses to start; when the cap is reached mid-import it stops and says
  how many files were left.

## Mapping (one file → one document)

| Markdown / frontmatter                        | Library document                                                                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| file body                                     | `text` (verbatim, `[[links]]` kept) and `contentHtml` (headings → h-tags, blocks → paragraphs) |
| `title:` or first `#` heading, else file name | `title`                                                                                        |
| `created:` / `date:` / file mtime             | `fetchedAt` and `source.lastUpdate`                                                            |
| `source_url:` / `notion_url:` / `url:`        | `normalizedUrl`; also the document identity when present                                       |
| `notion_id:` / `id:` / file path              | `source.externalId` (identity: Notion URL → page id → file path)                               |
| `tags:` (flow or block list)                  | `tags`, plus `notion` and `collection/<slug>`                                                  |
| top-level folder, or `--collection`           | `source.collection`                                                                            |
| —                                             | `kind: article`, `location: inbox`, `source.provider: notion`                                  |

Identity is `urlKey = sha256("notion:" + <stable id>)`, so a re-import of
the same export updates rather than duplicates. A file with no body text
is skipped as `empty`.

## Limits (honest)

- **Databases are not preserved by the .zip route.** Use the API route
  if the Notion databases matter (they become Bases, not Library
  documents — the script imports pages, not database rows).
- **Attachments are skipped in v1.** Images and files the converter copied
  are counted and reported, not attached to documents. Library documents
  hold text in v1; wiring resources in is a follow-up.
- **Unmapped Notion properties are dropped** from the document — the
  Markdown files stay the archive, so nothing is lost.
- **Notion block types the converter renders as plain text** (callouts,
  toggles, embeds) import as plain text; no special handling.
- **Export folder:** imported notes currently export back to
  `Sources/Web/` (the step-1 export only maps Raindrop and Skyloom to
  their own folders). Adding `Sources/Notion/` to `layoutDirForDoc` in
  `export-vault.js` is a three-line follow-up on the step-1 branch.

## What it does not do

- No live Notion API call from the server, no sync, no watch: each import
  is one explicit run over one folder.
- No agent involvement: importing only loads. The note-taking skill that
  processes the Inbox is step 3.
