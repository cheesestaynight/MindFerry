import type { IStripeEvent, StripeEventItem } from '~/types';

export interface StripeEventMethods {
  /** Newest first, at most `limit` rows (default 50, capped at 100). Read-only. */
  listStripeEvents: (limit?: number) => Promise<StripeEventItem[]>;
}

export function createStripeEventMethods(
  mongoose: typeof import('mongoose'),
): StripeEventMethods {
  async function listStripeEvents(limit = 50): Promise<StripeEventItem[]> {
    const capped = Math.min(Math.max(Math.floor(limit) || 50, 1), 100);
    const docs = (await mongoose.models.StripeEvent.find({})
      .sort({ createdAt: -1, _id: -1 })
      .limit(capped)
      .lean()) as unknown as IStripeEvent[];
    return docs.map((doc) => ({
      id: String(doc._id),
      eventId: doc.eventId,
      type: doc.type,
      processedAt: doc.processedAt ?? null,
      createdAt: doc.createdAt,
    }));
  }

  return {
    listStripeEvents,
  };
}
