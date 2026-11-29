import { createHash } from 'node:crypto';

/**
 * The hash bound to a stored bridge proposal: what Vincent saw, in one line. An approval must
 * name it, and the apply gate recomputes it from the stored record, so a tampered record is
 * caught. Lives here, not in the service, so the apply gate can use it without importing the
 * service (which would be a circular import: the service calls the applier).
 */
export function proposalHash(roleId: string, content: string): string {
  return createHash('sha256').update(`bridge-proposal-v1\n${roleId}\n${content}`).digest('hex');
}
