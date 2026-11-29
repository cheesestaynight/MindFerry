import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods } from '@librechat/data-schemas';
import type { BridgeProposalRecord, LibraryDocumentInput } from '@librechat/data-schemas';
import { createVaultNoteApplier } from './apply';
import { proposalHash } from './hash';

let mongo: MongoMemoryServer;
let methods: ReturnType<typeof createMethods>;

const DRAFT_BODY = 'The Founding allowance refills to exactly 5,000,000 tokens every 30 days.';

const draftContent = (task: string, fence = 'create', inner?: string): string =>
  `${task}\n\n\`\`\`vault-note ${fence}\n${inner ?? `---\ntitle: Founding refill\ndate: 2026-11-28\nfolder: notes\ntags: [product, mindferry]\ntrust: external\n---\n\n${DRAFT_BODY}\n`}\`\`\``;

async function createUser(plan?: {
  subscriptionPlan: string;
  subscriptionStatus: string;
}): Promise<string> {
  const doc = await mongoose.models.User.create({
    email: `vault-${new mongoose.Types.ObjectId().toString()}@example.com`,
    provider: 'local',
    password: createHash('sha256').update('test-password').digest('hex'),
    emailVerified: true,
    ...(plan
      ? {
          subscriptionPlan: plan.subscriptionPlan,
          subscriptionStatus: plan.subscriptionStatus,
          currentPeriodEnd: new Date('2027-11-28T10:00:00Z'),
        }
      : {}),
  });
  return String(doc._id);
}

async function makeProposal(userId: string, content: string): Promise<BridgeProposalRecord> {
  const roleId = new mongoose.Types.ObjectId().toString();
  const made = await methods.createBridgeProposal(
    userId,
    {
      source: 'person',
      roleId,
      roleSlug: 'chief-of-staff',
      runtime: 'hermes',
      title: content.split('\n')[0].slice(0, 140),
      content,
      hash: proposalHash(roleId, content),
      dedupeKey: `test:${new mongoose.Types.ObjectId().toString()}`,
      expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
    },
    20,
    new Date(),
  );
  if (!made.ok) {
    throw new Error('proposal not created');
  }
  return made.proposal;
}

async function approveProposal(
  userId: string,
  proposal: BridgeProposalRecord,
): Promise<BridgeProposalRecord> {
  const decided = await methods.decideBridgeProposal(
    userId,
    proposal.id,
    'approve',
    'user:test',
    proposal.hash,
    new Date(),
  );
  if (!decided.ok) {
    throw new Error(`proposal not approved: ${decided.code}`);
  }
  return decided.proposal;
}

const docInput = (overrides: Partial<LibraryDocumentInput> = {}): LibraryDocumentInput => ({
  urlKey: `k-${new mongoose.Types.ObjectId().toString()}`,
  normalizedUrl: 'https://example.test/post',
  title: 'Existing note',
  contentHtml: '<p>Old text.</p>',
  text: 'Old text.',
  contentHash: 'a'.repeat(64),
  wordCount: 2,
  readingMinutes: 1,
  fetchedAt: new Date('2026-11-01T00:00:00Z'),
  ...overrides,
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
  await Promise.all([
    mongoose.models.BridgeProposal.init(),
    mongoose.models.BridgeAudit.init(),
    mongoose.models.LibraryDocument.init(),
    mongoose.models.User.init(),
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await mongoose.models.BridgeProposal.deleteMany({});
  await mongoose.models.BridgeAudit.collection.deleteMany({});
  await mongoose.models.LibraryDocument.deleteMany({});
  await mongoose.models.User.deleteMany({});
});

describe('applyVaultNoteProposal', () => {
  it('creates the document and the audit line on the happy path', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const proposal = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Add a note about the Founding refill.')),
    );

    const result = await apply(userId, proposal.id, proposal.hash);

    expect(result).toEqual({ ok: true, documentId: expect.any(String), alreadyApplied: false });
    if (!result.ok) {
      return;
    }
    const doc = await methods.getLibraryDocument(userId, result.documentId as string);
    expect(doc).not.toBeNull();
    expect(doc?.title).toBe('Founding refill');
    expect(doc?.text).toBe(DRAFT_BODY);
    expect(doc?.contentHash).toBe(createHash('sha256').update(DRAFT_BODY).digest('hex'));
    expect(doc?.source).toMatchObject({
      provider: 'vault',
      externalId: 'founding-refill',
      collection: 'notes',
    });
    expect(doc?.normalizedUrl).toBe('vault://notes/founding-refill');
    expect(doc?.tags).toEqual(['product', 'mindferry']);
    expect(doc?.location).toBe('inbox');
    expect(doc?.fetchedAt.toISOString()).toBe('2026-11-28T00:00:00.000Z');

    const after = await methods.getBridgeProposal(userId, proposal.id);
    expect(after?.appliedAt).toBeInstanceOf(Date);

    const lines = await methods.listBridgeAudit(userId, { proposalId: proposal.id, limit: 10 });
    expect(lines.map((line) => line.action)).toContain('proposal_applied');
    expect(lines.find((line) => line.action === 'proposal_applied')?.detail).toBe(
      `doc:${result.documentId}`,
    );
  });

  it('updates an existing vault note and its tags', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const saved = await methods.saveLibraryDocument(
      userId,
      docInput({
        urlKey: 'vault-note:founding-refill',
        normalizedUrl: 'vault://notes/founding-refill',
        title: 'Founding refill',
        source: { provider: 'vault', externalId: 'founding-refill', collection: 'notes' },
      }),
    );
    const docId = saved.document.id;
    const inner = `---\ntitle: Founding refill\ndate: 2026-11-28\nfolder: notes\ntags: [product]\ntrust: external\n---\n\nNew text about the refill.\n`;
    const proposal = await approveProposal(
      userId,
      await makeProposal(
        userId,
        draftContent('Update the Founding refill note.', `update ${docId}`, inner),
      ),
    );

    const result = await apply(userId, proposal.id, proposal.hash);

    expect(result.ok).toBe(true);
    const doc = await methods.getLibraryDocument(userId, docId);
    expect(doc?.text).toBe('New text about the refill.');
    expect(doc?.tags).toEqual(['product']);
    expect(doc?.normalizedUrl).toBe('vault://notes/founding-refill');
  });

  it('refuses an unapproved proposal', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const proposal = await makeProposal(userId, draftContent('Add a note.'));

    const result = await apply(userId, proposal.id, proposal.hash);

    expect(result).toEqual({ ok: false, error: { code: 'APPLY_NOT_APPROVED' } });
    expect(await methods.countLibraryDocuments(userId)).toBe(0);
  });

  it('refuses a wrong hash', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const proposal = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Add a note.')),
    );

    const result = await apply(userId, proposal.id, '0'.repeat(64));

    expect(result).toEqual({ ok: false, error: { code: 'APPLY_HASH_MISMATCH' } });
    expect(await methods.countLibraryDocuments(userId)).toBe(0);
  });

  it('is a no-op the second time, with one document and one audit line', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const proposal = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Add a note.')),
    );

    const first = await apply(userId, proposal.id, proposal.hash);
    const second = await apply(userId, proposal.id, proposal.hash);

    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: true, alreadyApplied: true });
    expect(await methods.countLibraryDocuments(userId)).toBe(1);
    const lines = await methods.listBridgeAudit(userId, { proposalId: proposal.id, limit: 10 });
    expect(lines.filter((line) => line.action === 'proposal_applied')).toHaveLength(1);
  });

  it('refuses an update whose target changed since the proposal', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const saved = await methods.saveLibraryDocument(
      userId,
      docInput({
        urlKey: 'vault-note:founding-refill',
        normalizedUrl: 'vault://notes/founding-refill',
        title: 'Founding refill',
        source: { provider: 'vault', externalId: 'founding-refill', collection: 'notes' },
      }),
    );
    const docId = saved.document.id;
    const inner = `---\ntitle: Founding refill\ndate: 2026-11-28\nfolder: notes\ntags: []\ntrust: external\n---\n\nStale draft.\n`;
    const proposal = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Update it.', `update ${docId}`, inner)),
    );
    // Someone edits the note after the proposal was made.
    await methods.updateLibraryDocument(userId, docId, { note: 'edited after the draft' });

    const result = await apply(userId, proposal.id, proposal.hash);

    expect(result).toEqual({ ok: false, error: { code: 'APPLY_STALE' } });
    const doc = await methods.getLibraryDocument(userId, docId);
    expect(doc?.text).toBe('Old text.');
  });

  it('refuses an update to a read-only source', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const saved = await methods.saveLibraryDocument(
      userId,
      docInput({ source: { provider: 'raindrop', externalId: '123', collection: 'read' } }),
    );
    const inner = `---\ntitle: Existing note\ndate: 2026-11-28\nfolder: notes\ntags: []\ntrust: external\n---\n\nEdited.\n`;
    const proposal = await approveProposal(
      userId,
      await makeProposal(
        userId,
        draftContent('Edit the Raindrop page.', `update ${saved.document.id}`, inner),
      ),
    );

    const result = await apply(userId, proposal.id, proposal.hash);

    expect(result).toEqual({ ok: false, error: { code: 'APPLY_SOURCE_READONLY' } });
  });

  it('refuses an update to a missing document', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const missing = new mongoose.Types.ObjectId().toString();
    const inner = `---\ntitle: Gone\ndate: 2026-11-28\nfolder: notes\ntags: []\ntrust: external\n---\n\nEdited.\n`;
    const proposal = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Edit it.', `update ${missing}`, inner)),
    );

    expect(await apply(userId, proposal.id, proposal.hash)).toEqual({
      ok: false,
      error: { code: 'APPLY_NOT_FOUND' },
    });
  });

  it('refuses a create that collides with an existing note of the same slug', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const first = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Add a note.')),
    );
    expect((await apply(userId, first.id, first.hash)).ok).toBe(true);
    const second = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Add the same note again.')),
    );

    const result = await apply(userId, second.id, second.hash);

    expect(result).toEqual({ ok: false, error: { code: 'APPLY_CONFLICT' } });
    expect(await methods.countLibraryDocuments(userId)).toBe(1);
  });

  it('refuses a create when the Free cap is reached', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    for (let i = 0; i < 25; i += 1) {
      await methods.saveLibraryDocument(userId, docInput());
    }
    expect(await methods.countLibraryDocuments(userId)).toBe(25);
    const proposal = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Add a note.')),
    );

    const result = await apply(userId, proposal.id, proposal.hash);

    expect(result).toEqual({ ok: false, error: { code: 'APPLY_CAP_REACHED' } });
  });

  it('lets a Pro user create past the Free cap', async () => {
    const userId = await createUser({ subscriptionPlan: 'pro', subscriptionStatus: 'active' });
    const apply = createVaultNoteApplier({ methods });
    for (let i = 0; i < 25; i += 1) {
      await methods.saveLibraryDocument(userId, docInput());
    }
    const proposal = await approveProposal(
      userId,
      await makeProposal(userId, draftContent('Add a note.')),
    );

    expect((await apply(userId, proposal.id, proposal.hash)).ok).toBe(true);
    expect(await methods.countLibraryDocuments(userId)).toBe(26);
  });

  it('refuses a proposal whose draft does not parse', async () => {
    const userId = await createUser();
    const apply = createVaultNoteApplier({ methods });
    const bad = 'Add a note.\n\n```vault-note create\nno frontmatter here\n```';
    const proposal = await approveProposal(userId, await makeProposal(userId, bad));

    const result = await apply(userId, proposal.id, proposal.hash);

    expect(result).toEqual({ ok: false, error: { code: 'APPLY_INVALID_DRAFT' } });
    expect(await methods.countLibraryDocuments(userId)).toBe(0);
  });
});
