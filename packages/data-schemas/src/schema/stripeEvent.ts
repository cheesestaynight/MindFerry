import { Schema } from 'mongoose';
import type * as t from '~/types';

/**
 * Stripe webhook event log for idempotency (MindFerry billing v1).
 * The webhook handler claims an event with findOneAndUpdate + upsert before
 * processing it, so a redelivered event is a no-op instead of a double charge.
 */
const stripeEventSchema: Schema<t.IStripeEvent> = new Schema<t.IStripeEvent>(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    type: {
      type: String,
      required: true,
    },
    processedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true },
);

stripeEventSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

export default stripeEventSchema;
