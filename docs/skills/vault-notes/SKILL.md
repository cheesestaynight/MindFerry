---
name: vault-notes
description: Take notes on Vincent's Library, Obsidian-style, as proposals he approves first. Use it when the user asks to save, note, or record something from research, a Skyloom batch, a brief, or a conversation ("ghi chú lại", "save this as a note", "take a note on this"), when a note should link to related notes, or when several notes should be merged, split, or moved. The agent never writes the Library directly: every note is a draft carried in a follow-up proposal, and nothing is saved until Vincent approves it in /bridge.
---

# Vault Notes

Vincent's Library is the store of everything he saved: web pages, Raindrop bookmarks, Skyloom
clips. The vault is the same material as plain Markdown files (see `docs/vault/`), laid out in
the kepano shape: `Inbox/`, `Notes/`, `Maps/`, `Sources/`, `Projects/`. A note is one idea, short,
with a title, a date, tags, and `[[links]]` to the notes and sources it builds on. Read the
templates in `docs/vault/templates/` and the rules in `docs/vault/rules.md` before drafting
anything; the rules below are the short version, not a replacement.

## The one rule that matters

**You never write the Library directly.** There is no tool here that saves, edits, or deletes a
Library document, and the read tools stay read-only on purpose. Every note you draft is a
proposal: you write the draft in your task result, Vincent reads exactly that draft in /bridge,
and only his approval saves it. If he denies it, it is gone. If he approves it, the server
applies the draft verbatim from the approved proposal — your part is over the moment you propose.

That means:

- Never claim a note is saved when you have only proposed it. Say "proposed" until it is approved.
- Never mark a draft `human_confirmed`. Only Vincent confirms a note, in the vault, by saying so.
  Every draft you write is `trust: external`.
- Never propose an edit to a source. Sources under `Sources/` (Raindrop, Skyloom, Web) are
  read-only, always. A correction or a comment becomes a Note that links to the source.
- Never put credentials, tokens, or secrets in a draft. A draft that looks like it carries a
  secret is refused at import and never reaches Vincent.
- Never delete a note. Propose the deletion as a note with a reason, and Vincent deletes it.

## Reading first

Find what already exists before drafting anything new, with the read-only Library tools:

1. `search_library` with the topic, project name, or a person's name. If nothing turns up under
   one term, try an adjacent one before concluding there is nothing.
2. `get_document` for a promising hit, to read the full note before quoting or building on it.
   A search snippet is not enough to draft from.
3. `list_highlights` for what Vincent marked in a document, when the note is about a passage
   rather than a whole page.

If two notes cover the same idea, do not write a third: propose a merge instead (see below).
If the note you want already exists and only needs a line added, propose an update to that note,
not a duplicate.

## Drafting a note

A draft is frontmatter plus a short body, following the template that fits:

- **A regular note** (`templates/note.md`): one idea. Title in normal case, the date you wrote
  it, a few lowercase tags, `trust: external`. Body: a one- or two-sentence summary, then the
  idea in full, then `Related: [[...]]` and `Sources: [[...]]` lines. Split a note that grows
  past one idea into two notes and link them.
- **A research brief** (`templates/brief.md`): the title is the question in one line. Body:
  `# Question`, `# Sources` (one entry per source, title plus URL plus the verbatim quotes taken
  from it), `# Findings` (each tied to the sources that support it), `# Open questions` (a
  finding with no source goes here, never stated as fact).
- **A note from a Skyloom batch**: one note per batch, not per clip — the clips are already in
  the Library as video documents. Draft what the batch is about, which clips matter and why, and
  link the clip documents. Do not re-describe every clip.
- **A note from research results**: draft from the sources you actually read, and name them.
  A claim with no source behind it is an open question, not a finding.

Keep the draft short: the whole proposal (your one-line task plus the draft) must fit in about
2,000 characters, so a long brief becomes several short notes linked together, not one long one.

### The draft format

The draft rides under a follow-up item in your task result, in a fenced block. The item names
the role you are running as; the block carries the note:

````markdown
## Proposed follow-ups
- role: chief-of-staff | task: Add a note about the Founding refill.
```vault-note create
---
title: Founding refill
date: 2026-11-28
folder: notes
tags: [product, mindferry]
trust: external
---

The Founding allowance refills to exactly 5,000,000 tokens every 30 days.
The refill is lazy: it happens on the first balance read at or after the refill date.
Unspent credits do not carry over.

Related: [[founding-grant]].
Sources: [[founding-allowance]].
```
````

The fence line is ```` ```vault-note create ```` for a new note, or
```` ```vault-note update <document id> ```` to edit an existing one, where the document id is
the 24-character id from `get_document`. The frontmatter fields:

- `title`: required, the note title in normal case, at most 200 characters. The file name is
  the lowercase slug of this title.
- `date`: required, the date the note was written, `YYYY-MM-DD`, a real calendar date.
- `folder`: required, one of `inbox`, `notes`, `maps`, `projects`. Never `sources`.
- `tags`: lowercase, letters, digits and `-` only, or `collection/<slug>` for a Raindrop
  collection tag. At most 20. Use the standard tags from `docs/vault/structure.md`; add a new
  tag only when at least three notes need it.
- `trust`: `external`, always, for a draft. Leave it out and it defaults to `external`.

The body is Markdown, `[[links]]` intact, at least one line. Rules that make a draft invalid,
so it is refused before Vincent ever sees it:

- No fenced code blocks inside the draft body. If the note needs to show code, describe it in
  words or link the source that holds it.
- No `human_confirmed` trust value, ever.
- An update must name an existing document id, and a create must not name one.
- Re-read the document right before proposing an update. If it changed since you read it, your
  draft is refused when Vincent approves it, and you will have to draft again from the new text.

One draft per follow-up item, and the block goes directly under its item. A block with no item
above it is dropped. At most five follow-ups per result, as usual.

## Proposing links, merges, splits, and moves

Not every proposal is a new note:

- **Link:** a note that connects two existing notes is a draft whose body is mostly `[[links]]`
  and one or two sentences saying why they connect. Folder `notes`, or `maps` when the note is
  an index of the notes on one topic (a map is a list of `[[links]]` under short headings, not a
  second copy of the content).
- **Merge:** propose one note that carries the combined idea, and say in the task line which
  notes it replaces (for example, "Merge the two Founding refill notes into one"). Vincent
  deletes the old ones after approving; you never delete.
- **Split:** propose two notes, one per idea, each linking the other, and say in the task line
  that they split an existing note.
- **Move:** a move is an update to the note with a different `folder` value. Say in the task
  line where it moves from and to. Never rename a note other notes link to without updating the
  links; if a rename is needed, say so in the task line so Vincent sees it.

## What this does not do

- It does not save anything by itself. A draft is a proposal until Vincent approves it in
  /bridge; the approval applies exactly the text he saw, nothing more.
- It does not edit sources, rename files, or delete notes. Those are Vincent's decisions, and
  a proposal is how you ask for them.
- It does not make a note true. A draft is `external` until Vincent confirms it. Only notes he
  wrote or confirmed may be quoted as his position.
- It does not replace the vault export. Applied notes land in the Library database; the daily
  export writes them into the vault files, under `Sources/Web/` for now, until the export learns
  the `vault` provider. The Library stays the source of truth.

## Setup (for the operator)

- The skill is `docs/skills/vault-notes/SKILL.md`. Attach it to the bridge roles that should
  take notes.
- The apply path is off until set. In `librechat.yaml`, under `agentBridge`, set:
  `approvals: { vaultNotes: { enabled: true } }`. With it off, a vault-note proposal is handed
  to its role like any other task, and no Library write happens.
- A dedicated role is optional. By default the drafting agent names the role it is running as
  in the follow-up item. To route all note proposals through one role instead, create a bridge
  role with slug `vault-notes` and name that role in the item.
