import type { Document } from 'mongoose';

/** One processed Stripe webhook event, for idempotent webhook handling (MindFerry billing v1). */
export interface IStripeEvent extends Document {
  eventId: string;
  type: string;
  processedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** One Stripe webhook event as the admin read-only list returns it. */
export interface StripeEventItem {
  id: string;
  eventId: string;
  type: string;
  processedAt: Date | null;
  createdAt: Date;
}
