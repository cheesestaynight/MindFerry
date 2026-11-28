/**
 * B5: public links default OFF, explicit confirmation before enabling, and a
 * per-user rate limit on enables (default 10 per rolling hour).
 * Policy, confirmation, and rate-limit helpers are pure; grant/revoke use the
 * real ACL service against an in-memory MongoDB (same setup as service.test.ts).
 */
import mongoose, { Types, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods } from '@librechat/data-schemas';
import { PrincipalType, AccessRoleIds } from 'librechat-data-provider';
import type { AppConfig, IAclEntry } from '@librechat/data-schemas';
import {
  DEFAULT_PUBLIC_LINK_POLICY,
  PUBLIC_LINK_CONFIRMATION_REQUIRED_CODE,
  PUBLIC_LINK_RATE_LIMIT_CODE,
  resolvePublicLinkPolicy,
  getPublicLinkRateLimitWindowStart,
  assertPublicLinkConfirmation,
  assertPublicLinkRateLimit,
  grantPublicLinkAccess,
  revokePublicLinkAccess,
} from './publicLinks';

const ENV_KEYS = [
  'SHARED_LINKS_PUBLIC_DEFAULT',
  'SHARED_LINKS_PUBLIC_REQUIRE_CONFIRMATION',
  'SHARED_LINKS_PUBLIC_MAX_PER_HOUR',
] as const;

let mongoServer: MongoMemoryServer;
let AclEntry: Model<IAclEntry>;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  const methods = createMethods(mongoose);
  await methods.seedDefaultRoles();
  AclEntry = mongoose.models.AclEntry as Model<IAclEntry>;
}, 60000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await AclEntry.deleteMany({});
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
});

function appConfigWith(publicLinks: unknown): AppConfig {
  return {
    interfaceConfig: { sharedLinks: { publicLinks } },
  } as unknown as AppConfig;
}

describe('resolvePublicLinkPolicy', () => {
  it('defaults to public OFF, confirmation required, 10 enables per hour', () => {
    expect(resolvePublicLinkPolicy()).toEqual({
      defaultPublic: false,
      requireConfirmation: true,
      maxEnablesPerHour: 10,
      windowMs: 60 * 60 * 1000,
    });
    expect(resolvePublicLinkPolicy()).toEqual(DEFAULT_PUBLIC_LINK_POLICY);
  });

  it('reads publicLinks from librechat.yaml interface.sharedLinks', () => {
    const policy = resolvePublicLinkPolicy(
      appConfigWith({ defaultPublic: true, requireConfirmation: false, maxEnablesPerHour: 3 }),
    );
    expect(policy).toEqual({
      defaultPublic: true,
      requireConfirmation: false,
      maxEnablesPerHour: 3,
      windowMs: 60 * 60 * 1000,
    });
  });

  it('ignores invalid yaml values and falls back to defaults', () => {
    const policy = resolvePublicLinkPolicy(
      appConfigWith({ defaultPublic: 'yes', requireConfirmation: 1, maxEnablesPerHour: 'nope' }),
    );
    expect(policy.defaultPublic).toBe(false);
    expect(policy.requireConfirmation).toBe(true);
    expect(policy.maxEnablesPerHour).toBe(10);
  });

  it('clamps a negative yaml limit to 0 (limit disabled)', () => {
    const policy = resolvePublicLinkPolicy(appConfigWith({ maxEnablesPerHour: -5 }));
    expect(policy.maxEnablesPerHour).toBe(0);
  });

  it('lets env vars override yaml', () => {
    process.env.SHARED_LINKS_PUBLIC_DEFAULT = 'true';
    process.env.SHARED_LINKS_PUBLIC_REQUIRE_CONFIRMATION = 'false';
    process.env.SHARED_LINKS_PUBLIC_MAX_PER_HOUR = '2';
    const policy = resolvePublicLinkPolicy(
      appConfigWith({ defaultPublic: false, maxEnablesPerHour: 10 }),
    );
    expect(policy).toEqual({
      defaultPublic: true,
      requireConfirmation: false,
      maxEnablesPerHour: 2,
      windowMs: 60 * 60 * 1000,
    });
  });

  it('ignores invalid env values', () => {
    process.env.SHARED_LINKS_PUBLIC_DEFAULT = 'maybe';
    process.env.SHARED_LINKS_PUBLIC_MAX_PER_HOUR = 'not-a-number';
    const policy = resolvePublicLinkPolicy();
    expect(policy.defaultPublic).toBe(false);
    expect(policy.maxEnablesPerHour).toBe(10);
  });
});

describe('assertPublicLinkConfirmation', () => {
  const policy = { ...DEFAULT_PUBLIC_LINK_POLICY };

  it('requires an explicit { confirm: true } when confirmation is required', () => {
    const error = assertPublicLinkConfirmation({}, policy);
    expect(error).toMatchObject({
      status: 400,
      code: PUBLIC_LINK_CONFIRMATION_REQUIRED_CODE,
    });
    expect(error?.message).toMatch(/confirm/i);
    expect(assertPublicLinkConfirmation({ confirm: false }, policy)?.status).toBe(400);
    expect(assertPublicLinkConfirmation({ confirm: 'true' }, policy)?.status).toBe(400);
  });

  it('passes with { confirm: true }', () => {
    expect(assertPublicLinkConfirmation({ confirm: true }, policy)).toBeNull();
  });

  it('passes without confirmation when the policy does not require it', () => {
    const noConfirm = { ...policy, requireConfirmation: false };
    expect(assertPublicLinkConfirmation({}, noConfirm)).toBeNull();
    expect(assertPublicLinkConfirmation(undefined, noConfirm)).toBeNull();
  });
});

describe('assertPublicLinkRateLimit', () => {
  const now = new Date('2026-11-24T00:00:00.000Z');
  const policy = { ...DEFAULT_PUBLIC_LINK_POLICY };

  it('allows enables below the limit', () => {
    expect(assertPublicLinkRateLimit(0, policy, now)).toBeNull();
    expect(assertPublicLinkRateLimit(9, policy, now)).toBeNull();
  });

  it('blocks the 11th enable in the rolling hour with a clear error', () => {
    const error = assertPublicLinkRateLimit(10, policy, now);
    expect(error).toMatchObject({
      status: 429,
      code: PUBLIC_LINK_RATE_LIMIT_CODE,
    });
    expect(error?.message).toMatch(/10/);
    expect(error?.retryAfterSeconds).toBeGreaterThan(0);
    expect(error?.retryAfterSeconds).toBeLessThanOrEqual(3600);
  });

  it('counts from the oldest enable when one is given', () => {
    const oldest = new Date(now.getTime() - 30 * 60 * 1000);
    const error = assertPublicLinkRateLimit(10, policy, now, oldest);
    expect(error?.retryAfterSeconds).toBe(30 * 60);
  });

  it('never blocks when the limit is 0 (disabled)', () => {
    const disabled = { ...policy, maxEnablesPerHour: 0 };
    expect(assertPublicLinkRateLimit(100, disabled, now)).toBeNull();
  });
});

describe('getPublicLinkRateLimitWindowStart', () => {
  it('returns one window before now', () => {
    const now = new Date('2026-11-24T12:00:00.000Z');
    expect(getPublicLinkRateLimitWindowStart(now, DEFAULT_PUBLIC_LINK_POLICY)).toEqual(
      new Date('2026-11-24T11:00:00.000Z'),
    );
  });
});

describe('grantPublicLinkAccess / revokePublicLinkAccess', () => {
  const userId = new Types.ObjectId().toString();
  const sharedLinkId = new Types.ObjectId();

  it('grants and revokes the anonymous PUBLIC viewer grant', async () => {
    await grantPublicLinkAccess({ sharedLinkId, userId });
    const granted = await AclEntry.find({
      resourceId: sharedLinkId,
      principalType: PrincipalType.PUBLIC,
    }).lean();
    expect(granted).toHaveLength(1);
    const viewerRole = (await mongoose.models.AccessRole.findOne({
      accessRoleId: AccessRoleIds.SHARED_LINK_VIEWER,
    }).lean()) as unknown as { _id: { toString(): string } } | null;
    expect(viewerRole).not.toBeNull();
    expect(granted[0]?.roleId?.toString()).toBe(viewerRole?._id?.toString());

    await revokePublicLinkAccess(sharedLinkId, userId);
    const revoked = await AclEntry.find({
      resourceId: sharedLinkId,
      principalType: PrincipalType.PUBLIC,
    }).lean();
    expect(revoked).toHaveLength(0);
  });

  it('revoke is a no-op when no PUBLIC grant exists', async () => {
    await expect(revokePublicLinkAccess(sharedLinkId, userId)).resolves.toBeUndefined();
  });
});
