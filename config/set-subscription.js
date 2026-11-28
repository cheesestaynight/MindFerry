/**
 * Manually set a user's subscription plan/status (no Stripe call).
 * Usage: npm run set-subscription <email> <plan> [status] [reason]
 * plan: free | pro | founding; status: free | trialing | active | past_due | canceled | incomplete
 */
const path = require('path');
const mongoose = require('mongoose');
const { FOUNDING_LOCK_MONTHS } = require('@librechat/api');
const { User } = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { askQuestion, silentExit } = require('./helpers');
const connect = require('./connect');

const PLANS = ['free', 'pro', 'founding'];
const STATUSES = ['free', 'trialing', 'active', 'past_due', 'canceled', 'incomplete'];

(async () => {
  await connect();

  console.purple('---------------------------');
  console.purple('Set a user subscription (manual)');
  console.purple('---------------------------');

  let email = '';
  let plan = '';
  let status = '';
  let reason = '';
  if (process.argv.length >= 4) {
    email = process.argv[2];
    plan = process.argv[3];
    status = process.argv[4] || '';
    reason = process.argv[5] || '';
  } else {
    console.orange('Usage: npm run set-subscription <email> <plan> [status] [reason]');
  }

  if (!email || !email.includes('@')) {
    email = await askQuestion('Email:');
  }
  if (!PLANS.includes(plan)) {
    plan = await askQuestion('Plan (free, pro, founding):');
  }
  if (status && !STATUSES.includes(status)) {
    console.red('Invalid status: ' + status);
    silentExit(1);
  }
  if (!PLANS.includes(plan)) {
    console.red('Invalid plan: ' + plan);
    silentExit(1);
  }

  const user = await User.findOne({ email });
  if (!user) {
    console.red('User not found: ' + email);
    silentExit(1);
  }
  const before = user.subscriptionPlan + '/' + user.subscriptionStatus;
  user.subscriptionPlan = plan;
  user.subscriptionStatus = status || (plan === 'free' ? 'free' : 'active');
  if (plan === 'founding' && !user.foundingLockedUntil) {
    const lockedUntil = new Date();
    lockedUntil.setMonth(lockedUntil.getMonth() + FOUNDING_LOCK_MONTHS);
    user.foundingLockedUntil = lockedUntil;
  }
  await user.save();
  console.green('Subscription updated for ' + email);
  console.green('  before: ' + before);
  console.green('  after:  ' + user.subscriptionPlan + '/' + user.subscriptionStatus);
  if (reason) {
    console.green('  reason: ' + reason);
  }
  silentExit(0);
})();

process.on('uncaughtException', (err) => {
  if (err.message === 'fetch failed') {
    console.red('Error: fetch failed, check your connection and try again.');
    silentExit(1);
  }
});
