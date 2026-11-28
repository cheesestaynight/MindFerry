import type { Document } from 'mongoose';

/** One processed Stripe webhook event, for idempotent webhook handling (MindFerry billing v1). */
export interface IStripeEvent extends Document {
  eventId: string;
  type: string;
  processedAt: Date;
}
