# MindFerry Vault

The MindFerry vault is the Markdown export of Vincent's Library: every document
he saved from the web, Raindrop, or Skyloom, written out as one plain Markdown
file per document, in a folder layout a person (or an agent) can read without
MindFerry running. It is the backup of the Library and the working surface for
notes, briefs, and maps built on top of it.

This is step 1 of the Obsidian-model plan (28/11/2026): a sample vault with
structure, rules, and templates, plus the export script that fills it. The
vault is a copy, not the source of truth. The Library database stays the source
of truth; the vault is rebuilt from it by export.

## Layout (kepano model)

```
Inbox/      New material, not yet processed. One idea per file, or one raw capture.
Notes/      Processed notes. One idea per note, linked with [[links]], not deep folders.
Maps/       Maps of content (MOCs): one map per topic, linking the notes on that topic.
Sources/    Imported material, kept as it arrived. Never edited in place.
  Raindrop/<collection>/   One folder per Raindrop collection, collection kept as-is.
  Skyloom/<runId>/         One folder per Skyloom run, one clip per file.
  Web/                     Web saves with no provider (saveFromUrl and similar).
Projects/   Notes tied to an active project, linked back to Notes and Sources.
```

Full naming and placement rules: `structure.md`. Agent rules: `rules.md`.
Templates for new notes: `templates/`.

## How the export works

`api/server/scripts/export-vault.js` reads Library documents from MongoDB and
writes one Markdown file per document into the layout above.

- Only Vincent's documents are exported. The script filters on
  `userId = ObjectId("6ab749ca509ec21a7a2594e9")` (the owner account). The 37
  orphan documents that belong to test users are excluded by that filter, so
  they never land in the vault.
- Filenames come from the document title (lowercase slug, max about 80
  characters). Two documents with the same slug get `-2`, `-3`, and so on, in
  a stable order, so a re-export writes the same filenames.
- Frontmatter carries the document metadata: title, kind, source provider,
  source URL, source external id, collection, tags, trust, date, word count,
  and reading minutes. Video documents also carry `media_path` and `media_url`.
- The body is the document text verbatim. `[[links]]` are preserved exactly as
  written, never rewritten. A personal note, a summary, or Raindrop
  highlights are appended as `## Note`, `## Summary`, and `## Highlights`
  sections, only when present.
- Every export also writes `export-manifest.json` in the output directory:
  when it ran, whose documents it holds, counts by provider and by kind, and
  the path, urlKey, and sha256 of every file written.

Trust is derived, not stored: the Library schema has no trust field. Every
Library document is imported from an outside source, so the export marks all
of them `trust: external`, following the L3 classification rule. A note only
becomes `human_confirmed` when Vincent writes or confirms it himself, in the
vault, under the rules in `rules.md`.

Run it inside the backend container:

```
docker exec mindferry-backend node /app/api/server/scripts/export-vault.js --out /app/uploads/vault-export
```

Useful modes:

- `--check`: connect, count Vincent's documents by provider and kind, exit
  without writing anything.
- `--dry-run`: connect, count, and print the file list that would be written
  (path and urlKey only, no document text), without writing anything.
- `--out <dir>`: output directory. Default is `<repo>/uploads/vault-export`
  (`/app/uploads/vault-export` inside the container).

The script exits with code 2 when `MONGO_URI` is not set, and code 1 on a
fatal error.

## Backup policy

- Daily export: the export runs once a day and the result is pushed to the
  private GitHub repo `mindferry-vault`. The repo holds exported Markdown
  only, never credentials or tokens.
- Snapshot before bulk edits: before any batch of agent edits, take a snapshot
  (a dated export committed to `mindferry-vault`) so the pre-edit state can be
  restored by re-importing the older files.
- Restore means re-importing an older export. The vault is a copy; restoring
  never edits the live Library directly, it goes through import, so the
  Library keeps its own history.

## What is NOT in v1

- Bases: filtered Library views by tag, trust, and kind. Planned, not built.
  For now, filtering is by folder and tag only.
- Canvas: an infinite canvas is out of scope. Topic maps are plain Map notes
  under `Maps/`, written as lists of `[[links]]`.
- 1-click clipper: saving a web page still goes through the existing
  save-from-URL flow. A one-click clipper is step 2.
- Agent skill: the agent does not write to the vault yet. Agent edits are
  propose-only in v1, per `rules.md`. The note-taking skill for /bridge is
  step 3 (`docs/skills/vault-notes/SKILL.md`): an agent drafts a note in a
  follow-up proposal, Vincent approves it in /bridge, and the server applies
  the approved draft to the Library. Applied notes export under `Sources/Web/`
  until the export learns the `vault` provider.
- Two-way sync with the Obsidian app: the vault is exported Markdown. Opening
  it in Obsidian works for reading and linking, but edits made there do not
  flow back into MindFerry in v1.

## Files in this folder

- `README.md` (this file): overview, export, backup policy.
- `structure.md`: folder layout, naming rules, links, tags, import placement.
- `rules.md`: agent rules, trust levels, permission levels, backup rule.
- `templates/note.md`: regular note.
- `templates/web-source.md`: web source.
- `templates/brief.md`: research brief.
- `templates/skyloom-clip.md`: Skyloom clip.
