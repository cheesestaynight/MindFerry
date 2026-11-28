import { Link } from 'react-router-dom';
import { useGetBillingSubscription, useLibraryCountQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Status banner for the library: past-due grace, trial ending within 3 days,
 * or the Free library cap. Renders nothing when nothing applies.
 */
export function SubscriptionBanner() {
  const localize = useLocalize();
  const { data: subscription } = useGetBillingSubscription();
  const { data: count } = useLibraryCountQuery();
  if (!subscription) {
    return null;
  }
  let message: string | null = null;
  if (subscription.inGrace && subscription.graceUntil) {
    message = localize('com_billing_past_due_banner', {
      date: new Date(subscription.graceUntil).toLocaleDateString(),
    });
  } else if (subscription.inTrial && subscription.trialEnd) {
    const daysLeft = Math.ceil((new Date(subscription.trialEnd).getTime() - Date.now()) / DAY_MS);
    if (daysLeft <= 3) {
      message = localize('com_billing_trial_ending', {
        date: new Date(subscription.trialEnd).toLocaleDateString(),
      });
    }
  }
  if (!message && !subscription.isPro && subscription.libraryCap !== null) {
    const total = count?.count ?? 0;
    if (total >= subscription.libraryCap) {
      message = localize('com_billing_library_cap_reached', { cap: subscription.libraryCap });
    }
  }
  if (!message) {
    return null;
  }
  return (
    <p role='status' className='mb-4 rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/40 dark:text-amber-100'>
      {message}{' '}
      <Link to='/pricing' className='underline'>
        {localize('com_billing_view_plans')}
      </Link>
    </p>
  );
}
