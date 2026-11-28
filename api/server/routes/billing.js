/**
 * MindFerry billing routes (billing v1).
 *
 * POST /api/billing/checkout     - create a Stripe Checkout Session (auth)
 * POST /api/billing/portal       - create a Stripe Billing Portal session (auth)
 * GET  /api/billing/subscription - derived subscription/entitlement (auth, never Stripe IDs)
 * GET  /api/billing/plans        - public plan prices + founding slots left
 * POST /api/billing/webhook      - Stripe webhook (NO auth; Stripe signature auth)
 *
 * All Stripe values come from env only (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
 * STRIPE_PRICE_PRO_MONTHLY, STRIPE_PRICE_PRO_YEARLY, STRIPE_PRICE_FOUNDING_MONTHLY,
 * STRIPE_PORTAL_RETURN_URL). No test keys are hard-coded anywhere.
 */
const express = require('express');
const mongoose = require('mongoose');
const Stripe = require('stripe');
const { createModels } = require('@librechat/data-schemas');
const {
  getEntitlement,
  FOUNDING_SLOT_LIMIT,
  TRIAL_DAYS,
  GRACE_DAYS,
  AI_CREDITS_MONTHLY,
  PRO_MONTHLY_PRICE_USD,
  PRO_YEARLY_PRICE_USD,
  FOUNDING_MONTHLY_PRICE_USD,
  FOUNDING_LOCK_MONTHS,
} = require('@librechat/api');
const { createTransaction } = require('~/models');
const { getAppConfig } = require('~/server/services/Config');
const { getBalanceConfig } = require('@librechat/api');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const logger = require('~/utils/logger');

const router = express.Router();
const { User, StripeEvent } = createModels(mongoose);

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    return null;
  }
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

function stripeNotConfigured(res) {
  return res.status(503).json({
    code: 'STRIPE_NOT_CONFIGURED',
    message: 'Billing is not set up yet. Stripe keys are not configured.',
  });
}

/** Atomic founding-slot counter (single doc in the `counters` collection). */
function foundingCounters() {
  return mongoose.connection.db.collection('counters');
}

// A3: the Founding counter's source of truth is the number of users with a
// real Founding grant (subscriptionPlan === 'founding'). Abandoned/test
// checkouts only increment the stored `counters.foundingSlots.claimed` value
// and never create such a user, so they must not count. Reconcile the stored
// counter to the real count whenever it has drifted, and return that count.
async function getFoundingClaimedCount() {
  return User.countDocuments({ subscriptionPlan: 'founding' });
}

async function reconcileFoundingCounter() {
  const realCount = await getFoundingClaimedCount();
  const stored = await foundingCounters().findOne({ _id: 'foundingSlots' });
  if (!stored || stored.claimed !== realCount) {
    await foundingCounters().updateOne(
      { _id: 'foundingSlots' },
      { $set: { claimed: realCount } },
      { upsert: true },
    );
  }
  return realCount;
}

async function foundingSlotsLeft() {
  const claimed = await reconcileFoundingCounter();
  return Math.max(0, FOUNDING_SLOT_LIMIT - claimed);
}

/**
 * Atomically claim one founding slot. Returns true when a slot was claimed.
 * If the counter has drifted above the real number of founding users, it is
 * repaired to the real count and the claim is retried once.
 */
async function claimFoundingSlot() {
  // Start from the real grant count so a stale counter inflated by abandoned
  // or test checkouts cannot block (or over-count) a real claim.
  await reconcileFoundingCounter();
  const counters = foundingCounters();
  const result = await counters.findOneAndUpdate(
    { _id: 'foundingSlots', claimed: { $lt: FOUNDING_SLOT_LIMIT } },
    { $inc: { claimed: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  if (result) {
    return true;
  }
  const used = await User.countDocuments({ subscriptionPlan: 'founding' });
  if (used < FOUNDING_SLOT_LIMIT) {
    await counters.updateOne({ _id: 'foundingSlots' }, { $set: { claimed: used } }, { upsert: true });
    const retry = await counters.findOneAndUpdate(
      { _id: 'foundingSlots', claimed: { $lt: FOUNDING_SLOT_LIMIT } },
      { $inc: { claimed: 1 } },
      { returnDocument: 'after' },
    );
    return Boolean(retry);
  }
  return false;
}

async function releaseFoundingSlot() {
  await foundingCounters().updateOne(
    { _id: 'foundingSlots', claimed: { $gt: 0 } },
    { $inc: { claimed: -1 } },
  );
}

/**
 * Grant the monthly AI allowance as Balance tokenCredits. Best-effort: the
 * Balance system must be enabled in app config (librechat.yaml `balance`);
 * when it is not enabled there is nothing to grant and this is a no-op.
 *
 * Idempotency: Stripe delivers checkout.session.completed,
 * customer.subscription.created and invoice.payment_succeeded for the same
 * subscription within seconds of each other, and every one of those handlers
 * reaches this grant. The in-memory 'was active' check in
 * applySubscriptionFromStripe cannot dedupe them because the events are
 * handled concurrently. So the grant is claimed exactly once per
 * (subscription, billing period) in the StripeEvent collection, whose unique
 * index on eventId makes the claim atomic: the first handler to insert the
 * claim grants, the others see the duplicate key and skip. A new billing
 * period gets a new key, so monthly renewals still grant. The period in the
 * key is derived from the subscription object alone (subscription item
 * period, then trial start), the one value every handler sees. Deriving it
 * per handler from different sources creates two keys for one subscription
 * and the grant is paid twice, so no handler may substitute its own
 * period (e.g. the invoice line period) for the subscription's.
 */
async function grantAiAllowance(userId, plan, subscription) {
  try {
    const appConfig = await getAppConfig();
    const balanceConfig = getBalanceConfig(appConfig);
    if (!balanceConfig?.enabled) {
      logger.debug('[billing] Balance not enabled, skipping AI allowance grant');
      return;
    }
    const amount = AI_CREDITS_MONTHLY[plan] ?? AI_CREDITS_MONTHLY.free;
    // The billing period must be derived from the subscription object alone,
    // the one value every handler sees. In this Stripe API version the
    // subscription no longer carries current_period_start/end at the top
    // level (they live on the subscription item), so the previous code fell
    // back to 'initial' here while the invoice handler used the invoice
    // line period: two different claim keys for one subscription, and the
    // grant was paid twice. The invoice line period is not used either: it
    // is only known to the invoice handler, and a multi-line (proration)
    // invoice could point at a different period than the subscription.
    const period =
      subscription?.items?.data?.[0]?.current_period_start ??
      subscription?.current_period_start ??
      subscription?.trial_start ??
      subscription?.current_period_end ??
      subscription?.items?.data?.[0]?.current_period_end ??
      'initial';
    const allowanceKey = subscription?.id ? `ai-allowance:${subscription.id}:${period}` : null;
    if (allowanceKey) {
      try {
        await StripeEvent.create({
          eventId: allowanceKey,
          type: 'ai_allowance',
          processedAt: new Date(),
        });
      } catch (error) {
        if (error?.code === 11000) {
          logger.debug(`[billing] AI allowance already granted for ${allowanceKey}, skipping`);
          return;
        }
        throw error;
      }
    }
    try {
      await createTransaction({
        user: userId,
        tokenType: 'credits',
        context: 'billing',
        rawAmount: amount,
        balance: balanceConfig,
      });
    } catch (error) {
      // Release the claim so a later retry or redelivery can still grant.
      if (allowanceKey) {
        await StripeEvent.deleteOne({ eventId: allowanceKey });
      }
      throw error;
    }
    logger.info(`[billing] Granted ${amount} AI tokenCredits to user ${userId} (plan ${plan})`);
  } catch (error) {
    logger.error('[billing] Failed to grant AI allowance', error);
  }
}
function toDateFromUnix(seconds) {
  return seconds ? new Date(seconds * 1000) : undefined;
}

/** Apply a Stripe subscription object onto a user doc (in-memory; caller saves). */
function applySubscriptionToUser(user, subscription, plan) {
  user.stripeCustomerId = subscription.customer;
  user.stripeSubscriptionId = subscription.id;
  user.subscriptionStatus = subscription.status;
  if (plan) {
    user.subscriptionPlan = plan;
  }
  user.currentPeriodEnd = toDateFromUnix(subscription.current_period_end || subscription.items?.data?.[0]?.current_period_end || subscription.trial_end);
  if (subscription.trial_end) {
    user.trialEnd = toDateFromUnix(subscription.trial_end);
  }
  if (subscription.status === 'past_due') {
    const graceMs = GRACE_DAYS * 24 * 60 * 60 * 1000;
    user.graceUntil = new Date(Date.now() + graceMs);
  } else if (subscription.status === 'active' || subscription.status === 'trialing') {
    user.graceUntil = undefined;
  }
  if (user.subscriptionPlan === 'founding' && !user.foundingLockedUntil) {
    const lockedUntil = new Date();
    lockedUntil.setMonth(lockedUntil.getMonth() + FOUNDING_LOCK_MONTHS);
    user.foundingLockedUntil = lockedUntil;
  }
}

/** Public plan list (prices are display values; Stripe Price IDs stay server-side). */
router.get('/plans', async (req, res, next) => {
  try {
    const slotsLeft = await foundingSlotsLeft();
    return res.status(200).json({
      plans: [
        { id: 'free', name: 'Free', monthly: 0, yearly: 0, libraryCap: 25 },
        { id: 'pro', name: 'Pro', monthly: PRO_MONTHLY_PRICE_USD, yearly: PRO_YEARLY_PRICE_USD },
        {
          id: 'founding',
          name: 'Founding',
          monthly: FOUNDING_MONTHLY_PRICE_USD,
          slots: FOUNDING_SLOT_LIMIT,
          slotsLeft,
          lockMonths: FOUNDING_LOCK_MONTHS,
        },
      ],
      trialDays: TRIAL_DAYS,
    });
  } catch (error) {
    return next(error);
  }
});

/** Derived subscription/entitlement for the signed-in user. Never returns Stripe IDs. */
router.get('/subscription', requireJwtAuth, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id).lean();
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    const entitlement = getEntitlement(user);
    return res.status(200).json({
      plan: entitlement.plan,
      status: entitlement.status,
      isPro: entitlement.isPro,
      inTrial: entitlement.inTrial,
      inGrace: entitlement.inGrace,
      currentPeriodEnd: user.currentPeriodEnd || null,
      trialEnd: user.trialEnd || null,
      graceUntil: user.graceUntil || null,
      foundingLockedUntil: user.foundingLockedUntil || null,
      libraryCap: entitlement.libraryCap === Number.POSITIVE_INFINITY ? null : entitlement.libraryCap,
      aiCreditsMonthly: entitlement.aiCreditsMonthly,
      aiCreditsDailyBurst: entitlement.aiCreditsDailyBurst,
      foundingSlotsLeft: await foundingSlotsLeft(),
    });
  } catch (error) {
    return next(error);
  }
});

/** Create a Stripe Checkout Session for a plan. Founding is 409 when slots are full. */
router.post('/checkout', requireJwtAuth, async (req, res, next) => {
  try {
    const stripe = getStripe();
    if (!stripe) {
      return stripeNotConfigured(res);
    }
    const plan = req.body?.plan;
    const interval = req.body?.interval || 'monthly';
    if (plan !== 'pro' && plan !== 'founding') {
      return res.status(400).json({ message: 'plan must be pro or founding' });
    }
    if (plan === 'founding' && interval !== 'monthly') {
      return res.status(400).json({ message: 'founding is monthly only' });
    }
    const priceId =
      plan === 'founding'
        ? process.env.STRIPE_PRICE_FOUNDING_MONTHLY
        : interval === 'yearly'
          ? process.env.STRIPE_PRICE_PRO_YEARLY
          : process.env.STRIPE_PRICE_PRO_MONTHLY;
    if (!priceId) {
      return stripeNotConfigured(res);
    }
    let slotClaimed = false;
    if (plan === 'founding') {
      slotClaimed = await claimFoundingSlot();
      if (!slotClaimed) {
        return res.status(409).json({
          code: 'FOUNDING_SLOTS_FULL',
          message: 'Founding slots are full. Pro is still available.',
        });
      }
    }
    const user = await User.findById(req.user.id).select("+stripeCustomerId");
    if (!user) {
      if (slotClaimed) {
        await releaseFoundingSlot();
      }
      return res.status(404).json({ message: 'User not found' });
    }
    let customerId = user.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        metadata: { userId: String(user._id) },
      });
      customerId = customer.id;
      user.stripeCustomerId = customerId;
      await user.save();
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      subscription_data: {
        trial_period_days: (plan === 'pro' || plan === 'founding') ? TRIAL_DAYS : undefined,
        metadata: { userId: String(user._id), plan },
      },
      metadata: { userId: String(user._id), plan },
      success_url: 'https://mindferry.boetha.com/pricing?checkout=success',
      cancel_url: 'https://mindferry.boetha.com/pricing?checkout=cancelled',
    });
    return res.status(200).json({ url: session.url });
  } catch (error) {
    return next(error);
  }
});

/** Create a Stripe Billing Portal session for the signed-in user. */
router.post('/portal', requireJwtAuth, async (req, res, next) => {
  try {
    const stripe = getStripe();
    if (!stripe) {
      return stripeNotConfigured(res);
    }
    const user = await User.findById(req.user.id).select("+stripeCustomerId").lean();
    if (!user || !user.stripeCustomerId) {
      return res.status(404).json({ message: 'No Stripe customer found for this user' });
    }
    const portal = await stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: process.env.STRIPE_PORTAL_RETURN_URL || 'https://mindferry.boetha.com/',
    });
    return res.status(200).json({ url: portal.url });
  } catch (error) {
    return next(error);
  }
});

/**
 * Stripe webhook. NO requireJwtAuth: auth is the Stripe signature.
 * Idempotency: the event is claimed in the StripeEvent collection first
 * (findOneAndUpdate + upsert); a redelivery finds the claim and is a no-op.
 * If processing fails after the claim, the claim is removed so a Stripe
 * retry can reprocess the event.
 */
router.post('/webhook', async (req, res) => {
  const stripe = getStripe();
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).json({ code: 'STRIPE_NOT_CONFIGURED' });
  }
  const signature = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (error) {
    logger.error('[billing] Webhook signature verification failed', error);
    return res.status(400).json({ message: 'Invalid signature' });
  }
  const existingClaim = await StripeEvent.findOne({ eventId: event.id });  if (existingClaim) {    logger.debug('[billing] Duplicate webhook event ignored: ' + event.id);    return res.status(200).json({ received: true, duplicate: true });  }  try {    await StripeEvent.findOneAndUpdate(      { eventId: event.id },      { $setOnInsert: { eventId: event.id, type: event.type, processedAt: new Date() } },      { upsert: true, new: true },    );  } catch (error) {    logger.error('[billing] Failed to claim webhook event', error);    return res.status(500).json({ message: 'Failed to record webhook event' });  }  try {
    await handleWebhookEvent(stripe, event);
    return res.status(200).json({ received: true });
  } catch (error) {
    logger.error('[billing] Webhook handler failed for event ' + event.id, error);
    await StripeEvent.deleteOne({ eventId: event.id });
    return res.status(500).json({ message: 'Webhook handler failed' });
  }
});

async function handleWebhookEvent(stripe, event) {
  const data = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = data;
      if (session.mode !== 'subscription' || !session.subscription) {
        return;
      }
      const subscription = await stripe.subscriptions.retrieve(session.subscription);
      await applySubscriptionFromStripe(subscription, session.metadata?.plan);
      return;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      await applySubscriptionFromStripe(data, data.metadata?.plan);
      return;
    }
    case 'customer.subscription.deleted': {
      const user = await User.findOne({ stripeSubscriptionId: data.id });
      if (!user) {
        return;
      }
      user.subscriptionStatus = 'canceled';
user.subscriptionPlan = 'free';
      user.currentPeriodEnd = toDateFromUnix(data.current_period_end);
      if (user.subscriptionPlan === 'founding') {
        await releaseFoundingSlot();
      }
      await user.save();
      return;
    }
    case 'invoice.payment_succeeded': {
      const invoice = data;
      const subscriptionId = invoice.subscription || invoice.parent?.subscription_details?.subscription; if (subscriptionId) {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        const user = await User.findOne({ stripeSubscriptionId: subscription.id });
    if (user && (subscription.status === 'active' || subscription.status === 'trialing')) {
      await grantAiAllowance(user._id, user.subscriptionPlan, subscription);
    }
      }
      return;
    }
    case 'invoice.payment_failed': {
      const invoice = data;
      const subscriptionId = invoice.subscription || invoice.parent?.subscription_details?.subscription; if (subscriptionId) {
        const user = await User.findOne({ stripeSubscriptionId: subscriptionId });
        if (user) {
          user.subscriptionStatus = 'past_due';
          user.graceUntil = new Date(Date.now() + GRACE_DAYS * 24 * 60 * 60 * 1000);
          await user.save();
        }
      }
      return;
    }
    case 'customer.subscription.trial_will_end': {
      logger.info('[billing] Trial ending soon for subscription ' + data.id);
      return;
    }
    default: {
      logger.debug('[billing] Unhandled webhook event: ' + event.type);
    }
  }
}

/** Look up the user for a Stripe subscription, sync fields, grant AI allowance on activation. */
async function applySubscriptionFromStripe(subscription, plan) {
  let user = await User.findOne({ stripeCustomerId: subscription.customer });
  if (!user && subscription.metadata && subscription.metadata.userId) {
    user = await User.findById(subscription.metadata.userId);
  }
  if (!user) {
    logger.warn('[billing] No user found for subscription ' + subscription.id);
    return;
  }
  const wasActive = user.subscriptionStatus === 'active' || user.subscriptionStatus === 'trialing';
  applySubscriptionToUser(user, subscription, plan);
  await user.save();
  const nowActive = subscription.status === 'active' || subscription.status === 'trialing';
  if (nowActive && !wasActive) {
    await grantAiAllowance(user._id, user.subscriptionPlan, subscription);
  }
}

module.exports = router;
module.exports.getFoundingClaimedCount = getFoundingClaimedCount;
module.exports.reconcileFoundingCounter = reconcileFoundingCounter;
module.exports.foundingSlotsLeft = foundingSlotsLeft;
module.exports.claimFoundingSlot = claimFoundingSlot;
module.exports.releaseFoundingSlot = releaseFoundingSlot;
module.exports.grantAiAllowance = grantAiAllowance;
