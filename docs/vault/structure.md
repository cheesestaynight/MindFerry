# Vault structure

The vault follows the kepano layout: five top-level folders, shallow by
design. Depth comes from `[[links]]` between notes, not from nested folders.

## Folders

- `Inbox/`: new material that has not been processed yet. A capture lands here
  first: a clipped page, a quick note, a Skyloom batch waiting to be sorted.
  Nothing stays in Inbox forever; processing moves it to Notes, Sources, or
  Projects, or deletes it.
- `Notes/`: processed notes. One idea per note. A note is short, has a clear
  title, and links to the notes it builds on and the sources it came from.
- `Maps/`: maps of content (MOCs). One map per topic, for example
  `Maps/Canada immigration.md`. A map is a list of `[[links]]` to the notes on
  that topic, grouped under short headings. Maps are the index, not a second
  copy of the content.
- `Sources/`: imported material, kept as it arrived. Sources are never edited
  in place. If a source needs a correction or a comment, write a Note that
  links to it instead. See "Where imports land" below.
- `Projects/`: notes tied to an active project, for example a research brief
  for a job application or a product launch. Project notes link back to the
  Notes and Sources they use, so a project can be archived without losing the
  underlying material.

## Naming rules

- File names are lowercase slugs: words joined with `-`, no spaces, no
  special characters. Example: `canada-study-permit-2026.md`.
- Keep names short and descriptive. If two notes would share a name, add a
  disambiguating word (`-ircc`, `-2026`), not a number, unless the number is
  part of the subject.
- Titles inside the file (the `title` frontmatter field) are written in normal
  case and may be longer than the file name.
- Dates in file names use `YYYY-MM-DD` and go at the end, for example
  `weekly-review-2026-11-28.md`. The `date` frontmatter field carries the same
  date.
- Never rename a file that other notes link to without updating the links.
  `[[links]]` use the file name, so a rename breaks every link that points
  at it.

## Links instead of deep folders

- Link with `[[note-title]]`, using the target file name without `.md`.
  Link to a section with `[[note-title#section]]` when the point lives under
  one heading.
- Prefer a link over a new subfolder. If a topic grows past about ten notes,
  make a Map note for it instead of a folder.
- Every note links to at least one other note or source. A note with no links
  is either still in Inbox or missing its connections.
- Backlinks are how a topic is found: open a note, follow its links out, and
  check what links back in. No separate index file is kept by hand.

## Tags

- Few tags, standard spelling. Use the short list below and add a new tag only
  when at least three notes need it.
- Standard tags: `immigration`, `job-search`, `research`, `product`,
  `trading`, `health`, `writing`, `skyloom`, `raindrop`, `brief`, `map`.
- Collection tags: Raindrop imports also carry a tag of the form
  `collection/<collection-slug>`, for example `collection/immigration`, so
  the collection survives as a tag even if the folder changes.
- Tags are lowercase, single words or `word-word`. No tag duplicates a folder
  name, except the `collection/...` tags, which exist to preserve the
  Raindrop collection.

## Where imports land

- Raindrop: `Sources/Raindrop/<collection>/`, one folder per Raindrop
  collection, named with the collection slug. The collection name is also kept
  in frontmatter (`collection` and `collection_id`) and as a
  `collection/<collection-slug>` tag, so no collection information is lost if
  the file moves.
- Skyloom: `Sources/Skyloom/<runId>/`, one folder per Skyloom run, one clip
  per file. The file name comes from the clip idea. See
  `templates/skyloom-clip.md` for the exact fields.
- Web saves with no provider (saveFromUrl and similar): `Sources/Web/`. These
  have no `source_provider` in frontmatter; the source URL is still recorded
  as `source_url`.
- Nothing else is imported automatically in v1. Notion and file imports are
  step 2, and they will land under `Sources/` in their own folders, following
  the same rule: one folder per import source, original material untouched.

## Frontmatter

Every file in the vault carries frontmatter. The fields depend on the kind of
file; see the templates in `templates/`. Two fields are on every file:

- `title`: the human-readable title.
- `trust`: `human_confirmed` for notes Vincent wrote or confirmed,
  `external` for anything imported from outside. Imported documents are
  always `external`; the export derives this, because the Library schema has
  no trust field. See `rules.md` for the trust levels.
