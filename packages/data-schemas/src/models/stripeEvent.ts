import type { Model } from 'mongoose';
import type * as t from '~/types';
import stripeEventSchema from '~/schema/stripeEvent';

/**
 * Stripe webhook events are global (one Stripe account for the whole app), so
 * tenant isolation is intentionally NOT applied here, unlike per-user models.
 */
export function createStripeEventModel(
  mongoose: typeof import('mongoose'),
): Model<t.IStripeEvent> {
  return (
    mongoose.models.StripeEvent ||
    mongoose.model<t.IStripeEvent>('StripeEvent', stripeEventSchema)
  );
}
