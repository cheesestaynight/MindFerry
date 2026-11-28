import mongoose from 'mongoose';
import { logger } from '@librechat/data-schemas';
import { AccessRoleIds, PrincipalType, ResourceType } from 'librechat-data-provider';
import type { Types } from 'mongoose';
import type { AppConfig } from '@librechat/data-schemas';
import { AccessControlService } from '~/acl/accessControlService';

/**
 * B5 — public shared links are OFF by default.
 *
 * A newly created shared link is private: it is only visible to its owner (and
 * to principals the owner explicitly grants). It becomes public only after the
 * owner enables public sharing in a separate, explicitly confirmed step.
 * Enabling is rate limited per user so a compromised account cannot publish
 * links in bulk.
 *
 * Chosen rate limit: at most 10 public-link enables per user per rolling hour
 * (`maxEnablesPerHour: 10`, window 1 hour). Set `maxEnablesPerHour: 0` to
 * disable the limit. Configure via `librechat.yaml`:
 * `interface.sharedLinks.publicLinks: { defaultPublic, requireConfirmation,
 * maxEnablesPerHour }`, or via the `SHARED_LINKS_PUBLIC_*` env vars below.
 */

export const PUBLIC_LINK_RATE_LIMIT_WINDOW_MS: number = 60 * 60 * 1000;

export const PUBLIC_LINK_CONFIRMATION_REQUIRED_CODE: string = 'PUBLIC_LINK_CONFIRMATION_REQUIRED';
export const PUBLIC_LINK_RATE_LIMIT_CODE: string = 'PUBLIC_LINK_RATE_LIMIT';

export interface PublicLinkPolicy {
  /** New links are public at creation only when an admin opts in. Default false. */
  defaultPublic: boolean;
  /** Enabling public sharing requires an explicit `confirm: true`. Default true. */
  requireConfirmation: boolean;
  /** Max public-link enables per user per rolling hour. 0 disables the limit. */
  maxEnablesPerHour: number;
  /** Rate-limit window in milliseconds. */
  windowMs: number;
}

export const DEFAULT_PUBLIC_LINK_POLICY: PublicLinkPolicy = {
  defaultPublic: false,
  requireConfirmation: true,
  maxEnablesPerHour: 10,
  windowMs: PUBLIC_LINK_RATE_LIMIT_WINDOW_MS,
};

export interface PublicLinkPolicyError {
  status: number;
  code: string;
  message: string;
  retryAfterSeconds?: number;
}

interface RawPublicLinkConfig {
  defaultPublic?: unknown;
  requireConfirmation?: unknown;
  maxEnablesPerHour?: unknown;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asNonNegativeInt(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(0, Math.floor(parsed));
}

function envBoolean(name: string): boolean | undefined {
  const raw = process.env[name];
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  return undefined;
}

function envInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Resolve the public-link policy from `librechat.yaml` (`interface.sharedLinks.publicLinks`), with env overrides. */
export function resolvePublicLinkPolicy(appConfig?: AppConfig): PublicLinkPolicy {
  const sharedLinks = (appConfig as { interfaceConfig?: { sharedLinks?: unknown } } | undefined)
    ?.interfaceConfig?.sharedLinks;
  const raw =
    typeof sharedLinks === 'object' && sharedLinks !== null
      ? (sharedLinks as { publicLinks?: unknown }).publicLinks
      : undefined;
  const config = (raw ?? {}) as RawPublicLinkConfig;
  const policy: PublicLinkPolicy = {
    defaultPublic: asBoolean(config.defaultPublic, DEFAULT_PUBLIC_LINK_POLICY.defaultPublic),
    requireConfirmation: asBoolean(
      config.requireConfirmation,
      DEFAULT_PUBLIC_LINK_POLICY.requireConfirmation,
    ),
    maxEnablesPerHour: asNonNegativeInt(
      config.maxEnablesPerHour,
      DEFAULT_PUBLIC_LINK_POLICY.maxEnablesPerHour,
    ),
    windowMs: DEFAULT_PUBLIC_LINK_POLICY.windowMs,
  };
  const envDefault = envBoolean('SHARED_LINKS_PUBLIC_DEFAULT');
  if (envDefault !== undefined) {
    policy.defaultPublic = envDefault;
  }
  const envConfirmation = envBoolean('SHARED_LINKS_PUBLIC_REQUIRE_CONFIRMATION');
  if (envConfirmation !== undefined) {
    policy.requireConfirmation = envConfirmation;
  }
  const envMax = envInt('SHARED_LINKS_PUBLIC_MAX_PER_HOUR');
  if (envMax !== undefined) {
    policy.maxEnablesPerHour = Math.max(0, envMax);
  }
  return policy;
}

export function getPublicLinkRateLimitWindowStart(now: Date, policy: PublicLinkPolicy): Date {
  return new Date(now.getTime() - policy.windowMs);
}

/** The enable step is a confirmation: without an explicit `confirm: true` it is refused. */
export function assertPublicLinkConfirmation(
  body: unknown,
  policy: PublicLinkPolicy,
): PublicLinkPolicyError | null {
  if (!policy.requireConfirmation) {
    return null;
  }
  const confirmed = (body as { confirm?: unknown } | null | undefined)?.confirm === true;
  if (confirmed) {
    return null;
  }
  return {
    status: 400,
    code: PUBLIC_LINK_CONFIRMATION_REQUIRED_CODE,
    message:
      'Making a shared link public requires explicit confirmation. Send { "confirm": true } to confirm that this conversation link should be visible to anyone with the link.',
  };
}

/** Refuse the enable when the user already enabled the maximum allowed links in the window. */
export function assertPublicLinkRateLimit(
  enabledCount: number,
  policy: PublicLinkPolicy,
  now: Date = new Date(),
  oldestEnabledAt?: Date | null,
): PublicLinkPolicyError | null {
  if (policy.maxEnablesPerHour <= 0) {
    return null;
  }
  if (enabledCount < policy.maxEnablesPerHour) {
    return null;
  }
  let retryAfterSeconds = Math.ceil(policy.windowMs / 1000);
  if (oldestEnabledAt) {
    const retryAt = oldestEnabledAt.getTime() + policy.windowMs;
    retryAfterSeconds = Math.max(1, Math.ceil((retryAt - now.getTime()) / 1000));
  }
  return {
    status: 429,
    code: PUBLIC_LINK_RATE_LIMIT_CODE,
    message: `Public link limit reached: at most ${policy.maxEnablesPerHour} public links can be enabled per hour per user. Try again later.`,
    retryAfterSeconds,
  };
}

let _aclService: AccessControlService | undefined;

function getAclService(): AccessControlService {
  if (!_aclService) {
    _aclService = new AccessControlService(mongoose);
  }
  return _aclService;
}

export interface GrantPublicLinkAccessInput {
  sharedLinkId: Types.ObjectId | string;
  userId: string;
  expiredAt?: Date | null;
}

/** Grant the anonymous PUBLIC principal viewer access to a shared link. */
export async function grantPublicLinkAccess({
  sharedLinkId,
  userId,
  expiredAt,
}: GrantPublicLinkAccessInput): Promise<void> {
  await getAclService().grantPermission({
    principalType: PrincipalType.PUBLIC,
    principalId: null,
    resourceType: ResourceType.SHARED_LINK,
    resourceId: sharedLinkId,
    accessRoleId: AccessRoleIds.SHARED_LINK_VIEWER,
    grantedBy: userId,
    expiredAt: expiredAt ?? undefined,
  });
}

/**
 * Remove the anonymous PUBLIC grant from a shared link.
 * Best effort: the `publicEnabledAt` marker on the share is the authoritative gate, so a
 * stale PUBLIC grant alone can never make a private link public again.
 */
export async function revokePublicLinkAccess(
  sharedLinkId: Types.ObjectId | string,
  userId: string,
): Promise<void> {
  try {
    await getAclService().bulkUpdateResourcePermissions({
      resourceType: ResourceType.SHARED_LINK,
      resourceId: sharedLinkId.toString(),
      revokedPrincipals: [{ type: PrincipalType.PUBLIC }],
      grantedBy: userId,
    });
  } catch (error) {
    logger.warn('[shared-links] Failed to revoke PUBLIC access for shared link', error);
  }
}
