import { useState } from 'react';
import { Link } from 'react-router-dom';
import { dataService } from 'librechat-data-provider';
import { useGetBillingSubscription } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { Button, Skeleton } from '@librechat/client';

/** Current plan in Settings > Account > Billing. Always shown. */
export function SubscriptionControls() {
  const localize = useLocalize();
  const [portalPending, setPortalPending] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const { data: subscription, isLoading } = useGetBillingSubscription();

  const openPortal = async () => {
    setPortalError(null);
    setPortalPending(true);
    try {
      const { url } = await dataService.createBillingPortal();
      window.location.href = url;
    } catch {
      setPortalError(localize('com_billing_portal_failed'));
      setPortalPending(false);
    }
  };

  if (isLoading || !subscription) {
    return <Skeleton className='h-16 w-full' />;
  }

  const planLabel = localize('com_billing_plan_' + subscription.plan);
  const statusLabel = localize('com_billing_status_' + subscription.status);
  const periodEnd = subscription.currentPeriodEnd
    ? new Date(subscription.currentPeriodEnd).toLocaleDateString()
    : null;
  const trialEnd = subscription.trialEnd ? new Date(subscription.trialEnd).toLocaleDateString() : null;

  return (
    <div className='flex flex-col gap-2'>
      <p className='text-sm'>
        <span className='font-medium'>{planLabel}</span>
        {' — '}
        <span>{statusLabel}</span>
        {periodEnd && <span>{' — '}{localize('com_billing_renews', { date: periodEnd })}</span>}
      </p>
      {subscription.inTrial && trialEnd && (
        <p className='text-sm text-amber-700 dark:text-amber-300'>
          {localize('com_billing_trial_ends', { date: trialEnd })}
        </p>
      )}
      {subscription.inGrace && subscription.graceUntil && (
        <p className='text-sm text-amber-700 dark:text-amber-300'>
          {localize('com_billing_grace_ends', { date: new Date(subscription.graceUntil).toLocaleDateString() })}
        </p>
      )}
      {subscription.status === 'canceled' && periodEnd && (
        <p className='text-sm'>{localize('com_billing_canceled_until', { date: periodEnd })}</p>
      )}
      {portalError && <p role='alert' className='text-sm text-red-600 dark:text-red-400'>{portalError}</p>}
      <div className='flex flex-wrap gap-2'>
        {subscription.isPro && (
          <Button variant='outline' onClick={openPortal} disabled={portalPending}>
            {portalPending ? localize('com_billing_redirecting') : localize('com_billing_manage')}
          </Button>
        )}
        <Link to='/pricing'>
          <Button variant={subscription.isPro ? 'ghost' : 'default'}>{localize('com_billing_view_plans')}</Button>
        </Link>
      </div>
    </div>
  );
}
