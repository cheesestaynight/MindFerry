import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { dataService } from 'librechat-data-provider';
import { useGetBillingPlans, useGetBillingSubscription } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { Button, Skeleton } from '@librechat/client';
import type { TBillingPlanId } from 'librechat-data-provider';

type Interval = 'monthly' | 'yearly';

export function PricingRoute() {
  const localize = useLocalize();
  const [searchParams] = useSearchParams();
  const [interval, setInterval] = useState<Interval>('monthly');
  const [pendingPlan, setPendingPlan] = useState<TBillingPlanId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const plansQuery = useGetBillingPlans();
  const subscriptionQuery = useGetBillingSubscription();
  const plans = plansQuery.data?.plans ?? [];
  const subscription = subscriptionQuery.data;
  const checkoutResult = searchParams.get('checkout');

  const startCheckout = async (plan: 'pro' | 'founding') => {
    setError(null);
    setPendingPlan(plan);
    try {
      const { url } = await dataService.createBillingCheckout({ plan, interval });
      window.location.href = url;
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 409) {
        setError(localize('com_billing_founding_full'));
      } else if (status === 503) {
        setError(localize('com_billing_stripe_not_configured'));
      } else {
        setError(localize('com_billing_checkout_failed'));
      }
      setPendingPlan(null);
    }
  };

  if (plansQuery.isLoading || subscriptionQuery.isLoading) {
    return (
      <div className='mx-auto w-full max-w-5xl px-4 py-10'>
        <Skeleton className='mb-4 h-8 w-64' />
        <Skeleton className='h-64 w-full' />
      </div>
    );
  }

  const pro = plans.find((p) => p.id === 'pro');
  const founding = plans.find((p) => p.id === 'founding');
  const free = plans.find((p) => p.id === 'free');
  const currentPlan = subscription?.plan ?? 'free';
  const trialDays = plansQuery.data?.trialDays ?? 30;

  const planPrice = (monthly: number, yearly?: number) => {
    if (interval === 'yearly' && yearly) {
      return '$' + (yearly / 12).toFixed(2) + ' ' + localize('com_billing_per_month_billed_yearly');
    }
    return '$' + monthly.toFixed(2) + ' ' + localize('com_billing_per_month');
  };

  return (
    <div className='mx-auto w-full max-w-5xl px-4 py-10'>
      <h1 className='text-2xl font-semibold'>{localize('com_billing_pricing_title')}</h1>
      <p className='text-text-secondary mt-2'>{localize('com_billing_pricing_subtitle')}</p>
      {checkoutResult === 'success' && (
        <p role='status' className='mt-4 rounded-md bg-green-100 px-3 py-2 text-green-900 dark:bg-green-900/40 dark:text-green-100'>
          {localize('com_billing_checkout_success')}
        </p>
      )}
      {checkoutResult === 'cancelled' && (
        <p role='status' className='mt-4 rounded-md bg-amber-100 px-3 py-2 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100'>
          {localize('com_billing_checkout_cancelled')}
        </p>
      )}
      {error && (
        <p role='alert' className='mt-4 rounded-md bg-red-100 px-3 py-2 text-red-900 dark:bg-red-900/40 dark:text-red-100'>
          {error}
        </p>
      )}
      <div className='mt-6 flex gap-2' role='group' aria-label={localize('com_billing_interval')}>
        <Button variant={interval === 'monthly' ? 'default' : 'outline'} onClick={() => setInterval('monthly')}>
          {localize('com_billing_monthly')}
        </Button>
        <Button variant={interval === 'yearly' ? 'default' : 'outline'} onClick={() => setInterval('yearly')}>
          {localize('com_billing_yearly')}
        </Button>
      </div>
      <div className='mt-6 grid gap-4 md:grid-cols-3'>
        <section className='rounded-lg border p-5' aria-label={localize('com_billing_plan_free')}>
          <h2 className='text-lg font-semibold'>{localize('com_billing_plan_free')}</h2>
          <p className='mt-2 text-2xl font-bold'>$0</p>
          <p className='text-text-secondary mt-1 text-sm'>{localize('com_billing_free_blurb')}</p>
          <ul className='mt-4 list-disc space-y-1 pl-5 text-sm'>
            <li>{localize('com_billing_free_library', { cap: free?.libraryCap ?? 25 })}</li>
            <li>{localize('com_billing_free_ai')}</li>
          </ul>
          {currentPlan === 'free' ? (
            <Button className='mt-5 w-full' disabled>{localize('com_billing_current_plan')}</Button>
          ) : (
            <Link to='/pricing' className='mt-5 block text-center text-sm underline'>
              {localize('com_billing_downgrade_note')}
            </Link>
          )}
        </section>
        <section className='rounded-lg border p-5' aria-label={localize('com_billing_plan_pro')}>
          <h2 className='text-lg font-semibold'>{localize('com_billing_plan_pro')}</h2>
          <p className='mt-2 text-2xl font-bold'>{pro ? planPrice(pro.monthly, pro.yearly) : ''}</p>
          <p className='text-text-secondary mt-1 text-sm'>{localize('com_billing_pro_blurb', { days: trialDays })}</p>
          <ul className='mt-4 list-disc space-y-1 pl-5 text-sm'>
            <li>{localize('com_billing_pro_library')}</li>
            <li>{localize('com_billing_pro_ai')}</li>
            <li>{localize('com_billing_pro_archive')}</li>
          </ul>
          {currentPlan === 'pro' ? (
            <Button className='mt-5 w-full' disabled>{localize('com_billing_current_plan')}</Button>
          ) : (
            <Button className='mt-5 w-full' onClick={() => startCheckout('pro')} disabled={pendingPlan !== null}>
              {pendingPlan === 'pro' ? localize('com_billing_redirecting') : localize('com_billing_choose_pro')}
            </Button>
          )}
        </section>
        <section className='rounded-lg border p-5' aria-label={localize('com_billing_plan_founding')}>
          <h2 className='text-lg font-semibold'>{localize('com_billing_plan_founding')}</h2>
          <p className='mt-2 text-2xl font-bold'>{founding ? '$' + founding.monthly.toFixed(2) + ' ' + localize('com_billing_per_month') : ''}</p>
          <p className='text-text-secondary mt-1 text-sm'>{localize('com_billing_founding_blurb')}</p>
          <ul className='mt-4 list-disc space-y-1 pl-5 text-sm'>
            <li>{localize('com_billing_founding_slots', { left: founding?.slotsLeft ?? 0, total: founding?.slots ?? 25 })}</li>
            <li>{localize('com_billing_founding_lock', { months: founding?.lockMonths ?? 12 })}</li>
            <li>{localize('com_billing_pro_ai')}</li>
          </ul>
          {currentPlan === 'founding' ? (
            <Button className='mt-5 w-full' disabled>{localize('com_billing_current_plan')}</Button>
          ) : (
            <Button className='mt-5 w-full' onClick={() => startCheckout('founding')} disabled={pendingPlan !== null || (founding?.slotsLeft ?? 0) <= 0}>
              {pendingPlan === 'founding' ? localize('com_billing_redirecting') : localize('com_billing_choose_founding')}
            </Button>
          )}
        </section>
      </div>
    </div>
  );
}
