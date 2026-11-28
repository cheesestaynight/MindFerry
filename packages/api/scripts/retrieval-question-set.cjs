#!/usr/bin/env node

// MindFerry retrieval question set (finish-line A4).
//
// Runs the 15 standard questions in retrieval-question-set.json against the
// live library through searchLibraryDocuments, the same function Ask uses
// (MongoDB $text pool, re-ranked by textScore + title / substance / depth /
// coverage bonuses). Retrieval ranking ONLY: no LLM calls, no Ask calls,
// no writes to the database, $0 cost.
//
// Pass = every expected document at rank 1 in the top 10 (limit 10,
// minWordCount 20, the same parameters Ask retrieval uses). Exit code is 0
// when all 15 pass, 1 when any expected document is not at rank 1.
// The run hash (SHA-256 of the ordered result ids per question) must be
// identical across runs; if it is not, the cause is an unstable tie-break
// in the ranking, not the ranking weights, and the fix is a deterministic
// secondary sort, never a weight change.
//
// Run from /opt/agents/mindferry (needs MONGO_URI, as in the backend):
//   docker compose exec -T backend node packages/api/scripts/retrieval-question-set.cjs
// Override the library owner with LIBRARY_USER_ID. By default the owner is
// auto-discovered as the user with the most library documents.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const dataSchemas = require('@librechat/data-schemas');

const DATA_PATH = path.join(__dirname, 'retrieval-question-set.json');
const LIMIT = 10;
const MIN_WORD_COUNT = 20;

function fail(message) {
  console.error('ERROR: ' + message);
  process.exit(2);
}

async function resolveUserId(LibraryDocument) {
  if (process.env.LIBRARY_USER_ID) {
    return process.env.LIBRARY_USER_ID;
  }
  const owners = await LibraryDocument.aggregate([
    { $group: { _id: '$userId', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 1 },
  ]);
  if (!owners.length) {
    fail('library is empty, cannot auto-discover the library owner');
  }
  return String(owners[0]._id);
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    fail('MONGO_URI is not set (run inside the backend container, see the header)');
  }
  const data = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  const questions = data.questions;
  if (!Array.isArray(questions) || questions.length !== 15) {
    fail('expected 15 questions in ' + DATA_PATH);
  }
  await mongoose.connect(uri);
  let LibraryDocument;
  if (typeof dataSchemas.createLibraryDocumentModel === 'function') {
    LibraryDocument = dataSchemas.createLibraryDocumentModel(mongoose);
  } else {
    dataSchemas.createModels(mongoose);
    LibraryDocument = mongoose.models.LibraryDocument;
  }
  await LibraryDocument.init();
  const methods = dataSchemas.createMethods(mongoose);
  const userId = await resolveUserId(LibraryDocument);
  const total = await LibraryDocument.countDocuments({ userId: new mongoose.Types.ObjectId(userId) });
  console.log('Library user: ' + userId + ' (' + total + ' documents)');

  const expectedIds = questions.map(function (q) { return new mongoose.Types.ObjectId(q.expectedDocumentId); });
  const found = await LibraryDocument.countDocuments({ userId: new mongoose.Types.ObjectId(userId), _id: { $in: expectedIds } });
  if (found !== questions.length) {
    fail('only ' + found + ' of ' + questions.length + ' expected documents are in this library; the question set is stale');
  }
  let passed = 0;
  const hashInput = [];
  for (const q of questions) {
    const results = await methods.searchLibraryDocuments(userId, q.question, LIMIT, { minWordCount: MIN_WORD_COUNT });
    const rank = results.findIndex(function (r) { return String(r.id) === q.expectedDocumentId; });
    const top = results.slice(0, 3).map(function (r, i) { return (i + 1) + '. ' + (r.title || '').slice(0, 60) + ' (' + r.wordCount + 'w)'; }).join(' | ');
    const status = rank === 0 ? 'PASS' : 'FAIL';
    if (rank === 0) {
      passed += 1;
    }
    console.log('#' + q.id + ' [' + status + '] expected rank ' + (rank === -1 ? 'MISS' : rank + 1) + '/' + results.length + ' - ' + q.expectedTitle.slice(0, 60) + ' (' + q.expectedWordCount + 'w)');
    console.log('    Q: ' + q.question);
    console.log('    top 3: ' + top);
    hashInput.push({ id: q.id, results: results.map(function (r) { return String(r.id); }) });
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify(hashInput)).digest('hex');
  console.log('Run hash: ' + hash);
  console.log('Result: ' + passed + '/' + questions.length + ' expected documents at rank 1');
  await mongoose.disconnect();
  process.exit(passed === questions.length ? 0 : 1);
}

main().catch(function (err) {
  console.error(err);
  process.exit(2);
});
