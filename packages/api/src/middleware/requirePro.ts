import mongoose from 'mongoose';
import type { NextFunction, Request, Response } from 'express';
import { createModels } from '@librechat/data-schemas';
import { getEntitlement, type EntitlementUser } from '../billing/entitlement';
import { FREE_LIBRARY_DOC_CAP } from '../billing/pricing';

/** Pro-only feature ids, as used by the 402 UPGRADE_REQUIRED responses. */
export type ProFeature = 'askLibrary' | 'newsletter' | 'export' | 'archiveSearch' | 'pro';

const FEATURE_MESSAGES: Record<ProFeature, string> = {
  askLibrary: 'Ask your library requires a Pro plan.',
  newsletter: 'The newsletter inbox requires a Pro plan.',
  export: 'Export requires a Pro plan.',
  archiveSearch: 'Archive search requires a Pro plan.',
  pro: 'This feature requires a Pro plan.',
};

function entitlementFor(req: Request) {
  const user = req.user as EntitlementUser | undefined;
  return { user, entitlement: user ? getEntitlement(user) : undefined };
}

/**
 * Gate a Pro-only feature. Runs after requireJwtAuth (which sets req.user).
 * Free users get 402 + { code: 'UPGRADE_REQUIRED', feature }.
 */
export function requirePro(feature: ProFeature): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction) => {
    const { user, entitlement } = entitlementFor(req);
    if (!user || !entitlement) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    const allowed =
      feature === 'askLibrary'
        ? entitlement.canAskLibrary
        : feature === 'newsletter'
          ? entitlement.canNewsletter
          : feature === 'export'
            ? entitlement.canExport
            : feature === 'archiveSearch'
              ? entitlement.canArchiveSearch
              : entitlement.isPro;
    if (allowed) {
      return next();
    }
    return res.status(402).json({
      code: 'UPGRADE_REQUIRED',
      feature,
      message: FEATURE_MESSAGES[feature],
    });
  };
}

/**
 * Enforce the Free library cap (25 documents). Pro/Founding are unlimited.
 * Runs after requireJwtAuth. Uses the same count as the library service
 * (LibraryDocument countDocuments by userId). Deleting a document frees a slot.
 */
export async function requireLibraryCap(req: Request, res: Response, next: NextFunction) : Promise<void> {
  const { user, entitlement } = entitlementFor(req);
  if (!user || !entitlement) {
    res.status(401).json({ message: 'Unauthorized' });
return;
  }
  if (entitlement.libraryCap === Number.POSITIVE_INFINITY) {
    return next();
  }
  try {
    const { LibraryDocument } = createModels(mongoose);
    const count = await LibraryDocument.countDocuments({
      userId: new mongoose.Types.ObjectId((user as { id: string }).id),
    });
    if (count >= entitlement.libraryCap) {
      res.status(402).json({
        code: 'LIBRARY_LIMIT_REACHED',
        message: `Free plan allows ${FREE_LIBRARY_DOC_CAP} library documents. Upgrade to Pro to save more.`,
        count,
        cap: FREE_LIBRARY_DOC_CAP,
      });
return;
    }
    return next();
  } catch (error) {
    return next(error);
  }
}
