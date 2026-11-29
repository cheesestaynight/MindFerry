/**
 * The apply gate (Obsidian model, step 3): the ONLY way a Library document is created or changed
 * from an agent proposal. It runs inside decide(), after Vincent approves a proposal, and nowhere
 * else. It takes a proposal id and the hash the approval named — never free-form agent content —
 * and parses the draft from the STORED proposal content only.
 *
 * Gates, in order: the proposal must exist, be approved, and carry the hash the approval named
 * (recomputed from the stored content, so a tampered record is caught); the draft must parse; a
 * create must not collide with an existing note of the same slug and must fit the person's
 * library cap; an update must target a note that exists, is not a read-only source, and has not
 * changed since the proposal was created. The proposal is marked applied atomically, so a retry
 * is a no-op that returns the same success. The audit ledger gets a `proposal_applied` line with
 * the document id, append-only, like every other bridge audit line.
 *
 * Expected failures are typed discriminated results; only operational failures (database,
 * provider) throw.
 */
import type { TVaultNoteApplyCode, VaultNoteApplyResult } from 'librechat-data-provider';
import type { LibraryDocumentInput } from '@librechat/data-schemas';
import type { AllMethods } from '@librechat/data-schemas';
import type { Entitlement, EntitlementUser } from '../../billing/entitlement';
import type { VaultNoteDraft } from './vaultNote';
import {
  countWords,
  markdownToHtml,
  parseVaultNoteDraftFromContent,
  readingMinutes,
  sha256Hex,
  vaultNoteSlug,
  vaultNoteUrl,
  vaultNoteUrlKey,
} from './vaultNote';
import { getEntitlement as defaultGetEntitlement } from '../../billing/entitlement';
import { proposalHash } from './hash';

/** Sources an approved draft may never edit in place: they are mirrors of somewhere else. */
const READONLY_SOURCE_PROVIDERS = ['raindrop', 'skyloom', 'notion'] as const;

/** The data methods the apply gate needs. The handlers pass the full methods object. */
export type VaultNoteApplierMethods = Pick<
  AllMethods,
  | 'getBridgeProposal'
  | 'markBridgeProposalApplied'
  | 'appendBridgeAudit'
  | 'saveLibraryDocument'
  | 'updateLibraryDocument'
  | 'getLibraryDocument'
  | 'getLibraryDocumentByUrlKey'
  | 'countLibraryDocuments'
  | 'getUserById'
>;

export interface VaultNoteApplierDeps {
  methods: VaultNoteApplierMethods;
  /** Pure function; injected so tests can set the cap without building plan fixtures. */
  getEntitlement?: (user: EntitlementUser) => Entitlement;
}

function failed(code: TVaultNoteApplyCode): VaultNoteApplyResult {
  return { ok: false, error: { code } };
}

export function createVaultNoteApplier(deps: VaultNoteApplierDeps) {
  const { methods } = deps;
  const getEntitlement = deps.getEntitlement ?? defaultGetEntitlement;

  return async function applyVaultNoteProposal(
    userId: string,
    proposalId: string,
    expectedHash: string,
  ): Promise<VaultNoteApplyResult> {
    // Re-read the stored proposal: the decision below rests on what is stored, not on what the
    // caller believed when it asked.
    const proposal = await methods.getBridgeProposal(userId, proposalId);
    if (!proposal) {
      return failed('APPLY_NOT_FOUND');
    }
    if (proposal.status !== 'approved') {
      return failed('APPLY_NOT_APPROVED');
    }
    if (
      proposal.hash !== expectedHash ||
      proposalHash(proposal.roleId, proposal.content) !== expectedHash
    ) {
      return failed('APPLY_HASH_MISMATCH');
    }
    if (proposal.appliedAt) {
      return { ok: true, alreadyApplied: true };
    }

    const parsed = parseVaultNoteDraftFromContent(proposal.content);
    if (!parsed || !parsed.ok) {
      return failed('APPLY_INVALID_DRAFT');
    }
    const draft = parsed.draft;

    // An update names its target by id and must find it unchanged since the proposal was made.
    let existingUrlKey: string | null = null;
    let existingNormalizedUrl: string | null = null;
    if (draft.action === 'update') {
      const existing = await methods.getLibraryDocument(userId, draft.documentId as string);
      if (!existing) {
        return failed('APPLY_NOT_FOUND');
      }
      if (
        existing.source?.provider &&
        (READONLY_SOURCE_PROVIDERS as readonly string[]).includes(existing.source.provider)
      ) {
        return failed('APPLY_SOURCE_READONLY');
      }
      if (existing.updatedAt.getTime() > proposal.createdAt.getTime()) {
        return failed('APPLY_STALE');
      }
      existingUrlKey = existing.urlKey;
      existingNormalizedUrl = existing.normalizedUrl;
    } else {
      const slug = vaultNoteSlug(draft.title);
      const urlKey = vaultNoteUrlKey(slug);
      const clash = await methods.getLibraryDocumentByUrlKey(userId, urlKey);
      if (clash) {
        return failed('APPLY_CONFLICT');
      }
      const user = await methods.getUserById(userId, [
        'subscriptionPlan',
        'subscriptionStatus',
        'currentPeriodEnd',
        'trialEnd',
        'graceUntil',
        'foundingLockedUntil',
      ]);
      if (!user) {
        return failed('APPLY_NOT_FOUND');
      }
      const cap = getEntitlement(user).libraryCap;
      if (cap !== Number.POSITIVE_INFINITY) {
        const count = await methods.countLibraryDocuments(userId);
        if (count >= cap) {
          return failed('APPLY_CAP_REACHED');
        }
      }
    }

    const saved = await methods.saveLibraryDocument(
      userId,
      toLibraryInput(draft, {
        urlKey: existingUrlKey ?? vaultNoteUrlKey(vaultNoteSlug(draft.title)),
        normalizedUrl:
          existingNormalizedUrl ?? vaultNoteUrl(draft.folder, vaultNoteSlug(draft.title)),
      }),
    );
    // A create that found an existing document means another apply won the race after the
    // pre-check; the upsert already overwrote it, so refuse loudly rather than marking applied.
    if (draft.action === 'create' && !saved.created) {
      return failed('APPLY_CONFLICT');
    }
    if (draft.action === 'update') {
      // A re-save never changes the tags the person has set; the approved draft's tags are the
      // change, so they go through the patch path.
      await methods.updateLibraryDocument(userId, saved.document.id, { tags: draft.tags });
    }

    const applied = await methods.markBridgeProposalApplied(userId, proposal.id);
    if (!applied) {
      // Another apply marked it first (the atomic filter lost the race); the document was
      // already written by this run, so report success without a second audit line.
      return { ok: true, documentId: saved.document.id, alreadyApplied: true };
    }
    await methods.appendBridgeAudit(userId, {
      proposalId: proposal.id,
      roleSlug: proposal.roleSlug,
      action: 'proposal_applied',
      actor: 'system',
      detail: `doc:${saved.document.id}`,
    });
    return { ok: true, documentId: saved.document.id, alreadyApplied: false };
  };
}

function toLibraryInput(
  draft: VaultNoteDraft,
  identity: { urlKey: string; normalizedUrl: string },
): LibraryDocumentInput {
  const words = countWords(draft.body);
  const slug = vaultNoteSlug(draft.title);
  return {
    urlKey: identity.urlKey,
    normalizedUrl: identity.normalizedUrl,
    kind: 'article',
    title: draft.title,
    contentHtml: markdownToHtml(draft.body),
    text: draft.body,
    contentHash: sha256Hex(draft.body),
    wordCount: words,
    readingMinutes: readingMinutes(words),
    // The note's own date, at midnight UTC, like the Notion import's file dates.
    fetchedAt: new Date(`${draft.date}T00:00:00.000Z`),
    location: 'inbox',
    source: { provider: 'vault', externalId: slug, collection: draft.folder },
    tags: draft.tags,
  };
}
