<!--
  Template: Skyloom clip.
  One clip is one Library document. Every field below matches
  mapRunItemToDocument in api/server/services/skyloomMap.js (Skyloom sync):
  - url_key and source_url: the pseudo URL skyloom://<runId>/videos/NNN.mp4,
    where NNN is the zero-padded clip number inside the run (001, 002, ...).
    It is a stable key, not a playable link; playback uses media_url below.
  - kind: video. One clip is one video file.
  - title: the clip idea, verbatim. The file name is the lowercase slug of
    this title.
  - site_name: Skyloom.
  - text (the body below): the idea plus the run metadata, one line each:
    Idea, Provider, Cost, Skyloom run, Created, Batch, Clip. The text is
    what Ask searches; keep the lines in this order so exports stay stable.
  - content_hash: sha256 of "pseudoUrl|idea|provider|costMicro", the same
    input mapRunItemToDocument hashes. It changes when any of those four
    changes, so a re-sync can tell a changed clip from an unchanged one.
  - word_count: the word count of the text lines.
  - reading_minutes: 1. No clip duration is exposed by the Skyloom
    history API, so every clip reads as a minute; the value is fixed,
    not computed.
  - fetched_at: the Skyloom run creation time (run createdAt), not the time
    the sync ran.
  - tags: [skyloom]. No other tags are added by the sync.
  - source.provider: skyloom.
  - source.external_id: <runId>/<file>, for example <runId>/videos/001.mp4.
  - source.collection: <runId>. The run id is the collection, so clips from
    one run stay together under Sources/Skyloom/<runId>/.
  - source.last_update: the run createdAt. Skyloom exposes no separate
    update time, so the sync stores createdAt here too.
  - source.media_path: <userId>/<runId>/videos/NNN.mp4, the stored file
    path inside the media store.
  - media_url: /api/library/documents/<id>/media, the playback URL. <id> is
    the Library document id assigned when the clip was imported; it is not
    known until import, so this field is filled in by the export, not by
    the sync.
  Schema note: on the branch this template was written from, the Library
  schema (packages/data-schemas/src/schema/libraryDocument.ts) allows
  source.provider only as 'raindrop' and kind only as article, pdf, epub,
  or manual, so kind 'video' and provider 'skyloom' need the Skyloom sync
  branch to extend the schema first. The values above are the intended
  ones; the export script already handles provider 'skyloom' and kind
  'video' when they appear in stored documents.
  Verification note: verified field by field against the real
  mapRunItemToDocument in api/server/services/skyloomMap.js on the
  Skyloom sync branch (kem/skyloom-library-sync) on 28/11/2026:
  every exported field above matches (pseudo URL, kind, title,
  siteName, text lines, contentHash input, readingMinutes,
  fetchedAt, tags, source fields, media_path).
-->
---
title: ""
kind: video
url_key: "skyloom://<runId>/videos/NNN.mp4"
source_url: "skyloom://<runId>/videos/NNN.mp4"
site_name: Skyloom
content_hash: ""
word_count: 0
reading_minutes: 1
fetched_at: ""
tags: [skyloom]
trust: external
source:
  provider: skyloom
  external_id: "<runId>/videos/NNN.mp4"
  collection: "<runId>"
  last_update: ""
  media_path: "<userId>/<runId>/videos/NNN.mp4"
media_url: "/api/library/documents/<id>/media"
---

Idea:

Provider:

Cost:

Skyloom run:

Created:

Batch:

Clip:
