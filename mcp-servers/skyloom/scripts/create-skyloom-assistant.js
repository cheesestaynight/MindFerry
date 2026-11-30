#!/usr/bin/env node
/**
 * Create the dedicated "Skyloom" Assistant in MindFerry (Mongo `agents`).
 *
 * The Assistant only becomes usable once the Skyloom MCP server is deployed
 * (its 7 tools resolve from the `skyloom` server in librechat.yaml). Until
 * then the document is inert: it lists tool names no server provides yet.
 * Run the live insert as part of the deploy, not before it.
 *
 * Usage (inside the mindferry-backend container, which has MONGO_URI):
 *   node mcp-servers/skyloom/scripts/create-skyloom-assistant.js --check
 *   node mcp-servers/skyloom/scripts/create-skyloom-assistant.js --live
 *
 * --check prints the exact document and exits without writing. --live inserts
 * it once; re-running --live finds the existing Skyloom agent and exits 0
 * without duplicating. Requires the built dist (npm run build:mcp-skyloom)
 * for the system prompt + tool names. NEVER prints secrets.
 */
'use strict';

const crypto = require('node:crypto');
const mongoose = require('mongoose');

const {
  SKYLOOM_ASSISTANT_NAME,
  SKYLOOM_ASSISTANT_DESCRIPTION,
  SKYLOOM_SYSTEM_PROMPT,
  SKYLOOM_TOOL_NAMES,
  SKYLOOM_SERVER_NAME,
} = require('../dist/assistant.js');

const OWNER_ID = '6ab749ca509ec21a7a2594e9'; // Vincent, innovatorslab.sky@gmail.com
const PROVIDER = 'anthropic';
const MODEL = 'claude-haiku-4-5-20251001'; // same model as Ask (A6), cheap + proven

const NANOID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
function newAgentId() {
  let id = 'agent_';
  const bytes = crypto.randomBytes(21);
  for (const byte of bytes) {
    id += NANOID_ALPHABET[byte % 64];
  }
  return id;
}

function buildDoc(authorName) {
  return {
    id: newAgentId(),
    name: SKYLOOM_ASSISTANT_NAME,
    description: SKYLOOM_ASSISTANT_DESCRIPTION,
    instructions: SKYLOOM_SYSTEM_PROMPT,
    provider: PROVIDER,
    model: MODEL,
    tools: [...SKYLOOM_TOOL_NAMES],
    mcpServerNames: [SKYLOOM_SERVER_NAME],
    author: new mongoose.Types.ObjectId(OWNER_ID),
    ...(authorName ? { authorName } : {}),
  };
}

async function main() {
  const live = process.argv.includes('--live');
  const check = process.argv.includes('--check') || !live;
  if (!process.env.MONGO_URI) {
    console.error('MONGO_URI is required (run inside the mindferry-backend container).');
    process.exit(2);
  }
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  const agents = db.collection('agents');
  const users = db.collection('users');

  const existing = await agents.findOne({
    author: new mongoose.Types.ObjectId(OWNER_ID),
    name: SKYLOOM_ASSISTANT_NAME,
  });
  if (existing) {
    console.log('Skyloom Assistant already exists:');
    console.log(
      JSON.stringify(
        { id: existing.id, name: existing.name, provider: existing.provider, model: existing.model, tools: existing.tools },
        null,
        2,
      ),
    );
    await mongoose.disconnect();
    process.exit(0);
  }

  const owner = await users.findOne({ _id: new mongoose.Types.ObjectId(OWNER_ID) }, { projection: { name: 1, username: 1 } });
  const doc = buildDoc(owner && (owner.name || owner.username));
  if (check) {
    console.log('DRY RUN - the document that would be inserted:');
    console.log(JSON.stringify({ ...doc, author: OWNER_ID }, null, 2));
    await mongoose.disconnect();
    process.exit(0);
  }

  await agents.insertOne(doc);
  console.log('Skyloom Assistant created:');
  console.log(JSON.stringify({ id: doc.id, name: doc.name, provider: doc.provider, model: doc.model, tools: doc.tools }, null, 2));
  await mongoose.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
