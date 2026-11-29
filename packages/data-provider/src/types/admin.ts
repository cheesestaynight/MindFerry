/** Admin user management: the wire shapes for GET /api/admin/users and
 *  POST /api/admin/users/:id/subscription. These mirror the data-schemas
 *  admin types (packages/data-schemas/src/types/admin.ts); data-provider has
 *  no data-schemas dependency, so the shapes are declared here and kept in
 *  sync by the admin users spec. */

/** One user row on the admin users page. */
export type TAdminUserListItem = {
  id: string;
  name: string;
  username: string;
  email: string;
  avatar: string;
  role: string;
  provider: string;
  createdAt?: string;
  updatedAt?: string;
  subscriptionPlan?: 'free' | 'pro' | 'founding';
  subscriptionStatus?: 'free' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'incomplete';
  /** ISO 8601 string; absent when the plan has no current period. */
  currentPeriodEnd?: string;
  /** ISO 8601 string; set while a Founding grant is locked in. */
  foundingLockedUntil?: string;
  /** Token credits from the user's Balance doc; null when the user has none. */
  tokenCredits?: number | null;
};

/** One Balance doc whose user no longer exists. Display-only. */
export type TAdminOrphanBalance = {
  userId: string;
  tokenCredits: number;
  /** ISO 8601 string; absent when the balance never refilled. */
  lastRefill?: string;
};

/** GET /api/admin/users response: the page plus orphan balances for cleanup review. */
export type TAdminUserListResponse = {
  users: TAdminUserListItem[];
  total: number;
  limit: number;
  offset: number;
  orphanBalances: TAdminOrphanBalance[];
};

/** POST /api/admin/users/:id/subscription body. No Stripe call is made. */
export type TAdminUserSubscriptionRequest = {
  plan?: 'free' | 'pro' | 'founding';
  status?: 'free' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'incomplete';
  currentPeriodEnd?: string | null;
  reason?: string;
};

/** POST /api/admin/users/:id/subscription response. */
export type TAdminUserSubscriptionResponse = {
  id: string;
  plan?: 'free' | 'pro' | 'founding';
  status?: 'free' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'incomplete';
  currentPeriodEnd?: string | null;
  foundingLockedUntil?: string | null;
};
