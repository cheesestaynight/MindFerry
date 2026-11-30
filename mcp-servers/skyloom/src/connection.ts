/**
 * Mongo connection + the shared SkyloomConnection credential store.
 *
 * The bridge is the SECOND consumer of the document Phase 2a defines
 * (`skyloomConnections`): one row per user, `passwordEnc` encrypted with
 * `encryptV2`. No second credential store is built here. This deployment is
 * single-user, so the bridge loads the single connection document; zero or
 * more than one document is a configuration error, reported plainly.
 *
 * `decryptV2` (packages/data-schemas) reads CREDS_KEY/CREDS_IV from the
 * process env at import time; the spawned MCP process receives them through
 * the `env` block in librechat.yaml (`{{MONGO_URI}}` etc. are resolved by
 * LibreChat's processMCPEnv before spawn — the stdio transport's default
 * environment only inherits HOME/PATH/etc., never MONGO_URI or CREDS_KEY).
 */
import mongoose from 'mongoose';
import { decryptV2 } from '@librechat/data-schemas';
import { SkyloomBridgeError } from './types';
import type { SkyloomConnectionDoc } from './types';

const SKYLOOM_DEFAULT_USER = 'admin';

const connectionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true, index: true },
    skyloomUrl: { type: String, required: true },
    skyloomUser: { type: String, default: SKYLOOM_DEFAULT_USER },
    passwordEnc: { type: String, default: '' },
    lastSyncAt: { type: Date },
    lastSyncStatus: { type: String, default: 'never' },
    lastSyncCounts: { type: mongoose.Schema.Types.Mixed, default: {} },
    lastSyncRunId: { type: String, default: '' },
  },
  { timestamps: true, collection: 'skyloomConnections' },
);

export interface SkyloomConnectionModel {
  findOne: (filter: Record<string, unknown>) => {
    lean: () => Promise<SkyloomConnectionDoc | null>;
  };
  countDocuments: (filter: Record<string, unknown>) => Promise<number>;
}

export function getSkyloomConnectionModel(): SkyloomConnectionModel {
  return (
    (mongoose.models.SkyloomConnection as unknown as SkyloomConnectionModel | undefined) ??
    (mongoose.model('SkyloomConnection', connectionSchema) as unknown as SkyloomConnectionModel)
  );
}

let connectPromise: Promise<typeof mongoose> | null = null;

/** Connect once per process; later calls reuse the same connection. */
export function connectMongo(uri: string): Promise<typeof mongoose> {
  if (!connectPromise) {
    connectPromise = mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  }
  return connectPromise;
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  connectPromise = null;
}

/**
 * Load the single Skyloom connection. `userIdHint` (SKYLOOM_USER_ID) pins one
 * user when set; otherwise exactly one document must exist.
 */
export async function loadSkyloomConnection(userIdHint?: string): Promise<SkyloomConnectionDoc> {
  const model = getSkyloomConnectionModel();
  if (userIdHint) {
    const doc = await model.findOne({ userId: new mongoose.Types.ObjectId(userIdHint) }).lean();
    if (!doc || !doc.passwordEnc) {
      throw new SkyloomBridgeError(
        'SKYLOOM_NOT_CONNECTED',
        'Skyloom is not connected for this user. Connect it in Settings → Connectors first.',
      );
    }
    return doc;
  }
  const count = await model.countDocuments({});
  if (count === 0) {
    throw new SkyloomBridgeError(
      'SKYLOOM_NOT_CONNECTED',
      'Skyloom is not connected. Connect it in Settings → Connectors first.',
    );
  }
  if (count > 1) {
    throw new SkyloomBridgeError(
      'SKYLOOM_MULTIPLE_CONNECTIONS',
      'More than one Skyloom connection is stored; the bridge serves one user only. Set SKYLOOM_USER_ID to pick one.',
    );
  }
  const doc = await model.findOne({}).lean();
  if (!doc || !doc.passwordEnc) {
    throw new SkyloomBridgeError(
      'SKYLOOM_NOT_CONNECTED',
      'Skyloom is not connected. Connect it in Settings → Connectors first.',
    );
  }
  return doc;
}

/** Decrypt the stored Skyloom web password. The cleartext is never logged. */
export async function decryptConnectionPassword(connection: SkyloomConnectionDoc): Promise<string> {
  return decryptV2(connection.passwordEnc);
}

/** Normalize a Skyloom server URL. Plain http is allowed only for localhost. */
export function normalizeSkyloomUrl(raw: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SkyloomBridgeError('SKYLOOM_INVALID_URL', 'A Skyloom server URL is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new SkyloomBridgeError('SKYLOOM_INVALID_URL', 'Skyloom server URL is not a valid URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SkyloomBridgeError('SKYLOOM_INVALID_URL', 'Skyloom server URL must be http(s).');
  }
  if (
    parsed.protocol === 'http:' &&
    parsed.hostname !== 'localhost' &&
    parsed.hostname !== '127.0.0.1' &&
    parsed.hostname !== '[::1]'
  ) {
    throw new SkyloomBridgeError(
      'SKYLOOM_INVALID_URL',
      'Skyloom server URL must be https unless it is localhost.',
    );
  }
  parsed.hash = '';
  parsed.search = '';
  let out = parsed.toString();
  if (out.endsWith('/')) {
    out = out.slice(0, -1);
  }
  return out;
}
