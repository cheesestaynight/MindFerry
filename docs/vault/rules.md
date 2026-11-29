# Vault rules

These rules govern the vault in v1. They exist because the vault is a copy of
the Library and because agents will eventually write here: the rules make it
possible to trust what is in the vault and to undo anything that goes wrong.

## Agent rule: propose-only (v1)

- The agent never overwrites an original. Sources under `Sources/` are
  read-only for the agent, always. A correction or a comment becomes a Note
  that links to the source.
- Every agent edit is a draft plus a diff. The agent writes the proposed
  version as a new file (or a clearly marked draft section), shows exactly
  what changed, and waits. Nothing is applied until Vincent approves it.
- Approval is explicit and per change. Approving one draft does not approve
  the next one, and does not approve the same change applied to other notes.
- The agent never edits the Library database directly from the vault. Vault
  edits, once approved, are applied through the normal MindFerry flows, so the
  Library keeps its own history.

## Trust levels

- `human_confirmed`: Vincent wrote it, or Vincent read it and confirmed it.
  Only human-confirmed notes may be quoted as his position. A note becomes
  human-confirmed only by his explicit confirmation, never by the agent
  deciding it looks right.
- `external`: imported from outside MindFerry, or written by an agent from
  outside material. All Library documents are `external`, because they were
  imported from Raindrop, Skyloom, or the web. Agent drafts are `external`
  until Vincent confirms them.
- Trust is a property of the note, not of the folder. A human-confirmed note
  can live next to an external source; the frontmatter says which is which.
- When in doubt, mark `external`. Downgrading trust is cheap; claiming
  human confirmation that never happened is not.

## Audit: append-only

- Every agent action on the vault is recorded in an append-only audit log:
  what was proposed, which files it touched, the diff, and whether Vincent
  approved or rejected it.
- Audit entries are never edited or deleted. A mistake is corrected by a new
  entry, not by rewriting the old one.
- Rejections are recorded too, with the reason when Vincent gives one, so the
  agent does not propose the same change again.

## Backup and snapshot rule

- The vault is exported daily and pushed to the private repo
  `mindferry-vault`. See `README.md` for the schedule.
- Before any batch of agent edits (a bulk rewrite, a re-tagging pass, a
  re-organisation), take a snapshot first: a dated export committed to
  `mindferry-vault`. The snapshot is the undo button.
- No bulk edit runs without a snapshot taken in the same session. If the
  snapshot step fails, the bulk edit does not run.
- Restore means re-importing an older export. It never means hand-editing the
  live Library to match an old file.

## Permission levels

- Level 1, propose-only (v1, the only level active): the agent proposes
  drafts and diffs. Vincent approves each change. The agent writes nothing
  into the vault or the Library on its own.
- Level 2, edit own notes: the agent may edit notes it created itself,
  without per-change approval. Not active in v1, and only ever enabled by
  Vincent for a specific purpose.
- Level 3, edit the whole vault: the agent may edit any note, including
  human-confirmed ones. Not active in v1, and only ever enabled by Vincent
  explicitly, for a bounded task, with a snapshot taken first.

Levels are per task, not permanent. Turning a level on for one job does not
leave it on for the next.

## What the agent never does

- Never overwrites a source file under `Sources/`.
- Never renames a file that other notes link to without updating the links.
- Never marks a note `human_confirmed`.
- Never deletes a note. Deletion is Vincent's decision; the agent proposes
  deletion as a draft with a reason, and Vincent deletes it.
- Never puts credentials, tokens, or secrets in the vault. The vault repo is
  private, but it is still a plain-text repo; secrets do not belong in it.
