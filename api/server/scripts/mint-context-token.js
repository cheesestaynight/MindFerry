// Mint / revoke Unified Context API (L3 v1) tokens. Runs ONLY on the VPS,
// inside the backend container where mongoose and MONGO_URI are available.
// The token value is printed exactly once, to stdout; everything else
// goes to stderr. Only the SHA-256 hash is stored in context_tokens.
//
//   mint:   node api/server/scripts/mint-context-token.js mint \
//             --name ceo-readonly --owner <userId> \
//             --projects sbuddy,petvee,boetha --trust human_confirmed,agent \
//             --kinds note,thread [--expires 2027-01-01T00:00:00.000Z]
//   revoke: node api/server/scripts/mint-context-token.js revoke --id <tokenId>
//           node api/server/scripts/mint-context-token.js revoke --token mfctx_...
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      out[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    } else {
      out._.push(a);
    }
  }
  return out;
}

function loadMongoUri() {
  if (process.env.MONGO_URI) {
    return process.env.MONGO_URI;
  }
  const candidates = [
    path.join(process.cwd(), '.env'),
    '/opt/agents/mindferry/.env',
    path.join(__dirname, '..', '..', '..', '..', '.env'),
  ];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const m = text.match(/^MONGO_URI=(.+)$/m);
      if (m) {
        return m[1].trim().replace(/^"|"$/g, '');
      }
    } catch {
      // try next candidate
    }
  }
  throw new Error('MONGO_URI not found in environment or .env');
}

function list(value) {
  return value
    ? value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    : [];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (cmd !== 'mint' && cmd !== 'revoke') {
    console.error('usage: mint-context-token.js <mint|revoke> [options]');
    process.exitCode = 2;
    return;
  }
  const uri = loadMongoUri();
  await mongoose.connect(uri);
  try {
    const col = mongoose.connection.db.collection('context_tokens');
    if (cmd === 'mint') {
      const ownerId = args.owner;
      if (!ownerId) {
        throw new Error('--owner <userId> is required');
      }
      const token = 'mfctx_' + crypto.randomBytes(32).toString('base64url');
      const record = {
        id: crypto.randomUUID(),
        name: args.name || 'context-token',
        ownerId,
        tokenHash: crypto.createHash('sha256').update(token, 'utf8').digest('hex'),
        scopes: {
          projects: list(args.projects),
          trust: list(args.trust),
          kinds: list(args.kinds).length ? list(args.kinds) : ['note', 'thread'],
        },
        createdAt: new Date(),
        expiresAt: args.expires ? new Date(args.expires) : null,
        revokedAt: null,
        lastUsedAt: null,
      };
      await col.insertOne(record);
      // Token printed exactly once, on stdout. Metadata on stderr.
      console.log(token);
      console.error(`minted id=${record.id} name=${record.name} ownerId=${record.ownerId}`);
    } else {
      let filter = null;
      if (args.id) {
        filter = { id: args.id };
      } else if (args.token) {
        filter = {
          tokenHash: crypto.createHash('sha256').update(args.token, 'utf8').digest('hex'),
        };
      } else {
        throw new Error('revoke needs --id <tokenId> or --token <token>');
      }
      const res = await col.updateOne(filter, { $set: { revokedAt: new Date() } });
      console.error(`revoked modified=${res.modifiedCount}`);
      if (res.modifiedCount === 0) {
        process.exitCode = 1;
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((e) => {
  console.error(`mint-context-token: ${e.message}`);
  process.exitCode = 1;
});
