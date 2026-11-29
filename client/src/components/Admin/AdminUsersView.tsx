import { useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import type t from 'librechat-data-provider';
import { useAdminUsersQuery, useSetAdminUserSubscriptionMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

type Plan = 'free' | 'pro' | 'founding';
const PLANS: Plan[] = ['free', 'pro', 'founding'];

function formatCredits(value: number | null | undefined): string {
  if (value == null) {
    return '';
  }
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function formatDate(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString();
}

/** Who is using MindFerry, which plan they are on, and how many tokens they have left. Admin only. */
export default function AdminUsersView() {
  const localize = useLocalize();
  const [savingId, setSavingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useAdminUsersQuery();
  const setSubscription = useSetAdminUserSubscriptionMutation();

  const changePlan = (user: t.TAdminUserListItem, plan: Plan) => {
    if (plan === user.subscriptionPlan) {
      return;
    }
    setSavingId(user.id);
    setNotice(null);
    setSubscription.mutate(
      {
        id: user.id,
        body: { plan, status: plan === 'free' ? 'free' : 'active' },
      },
      {
        onSuccess: () => {
          setNotice(localize('com_admin_users_plan_updated', { 0: user.name || user.email }));
        },
        onError: () => {
          setNotice(localize('com_admin_users_plan_update_failed'));
        },
        onSettled: () => {
          setSavingId(null);
        },
      },
    );
  };

  return (
    <div
      className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col gap-8 overflow-y-auto px-4 py-6"
      data-testid="admin-users-view"
    >
      <header className="flex flex-col gap-1">
        <h1 className="text-text-primary text-xl font-semibold">
          {localize('com_admin_users_title')}
        </h1>
        <p className="text-text-secondary text-sm">{localize('com_admin_users_subtitle')}</p>
      </header>

      {isLoading && (
        <div
          className="flex justify-center py-10"
          role="status"
          aria-label={localize('com_ui_loading')}
        >
          <Spinner />
        </div>
      )}

      {isError && (
        <div
          role="alert"
          className="border-border-light bg-surface-primary flex flex-col items-start gap-3 rounded-xl border p-4"
        >
          <p className="text-text-primary text-sm">{localize('com_admin_users_error')}</p>
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}

      {notice != null && (
        <p role="status" className="text-text-secondary text-sm">
          {notice}
        </p>
      )}

      {data != null && (
        <>
          {data.users.length === 0 ? (
            <p className="text-text-secondary text-sm">{localize('com_admin_users_empty')}</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-text-secondary border-border-light border-b">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {localize('com_admin_users_user')}
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {localize('com_admin_users_role')}
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {localize('com_admin_users_plan')}
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {localize('com_admin_users_balance')}
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {localize('com_admin_users_expires')}
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {localize('com_admin_users_created')}
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    <span className="sr-only">{localize('com_admin_users_plan')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.users.map((user) => (
                  <tr key={user.id} className="border-border-light border-b">
                    <td className="py-2 pr-3">
                      <div className="text-text-primary font-medium">{user.name || user.email}</div>
                      <div className="text-text-secondary text-xs">{user.email}</div>
                    </td>
                    <td className="text-text-primary py-2 pr-3">{user.role}</td>
                    <td className="text-text-primary py-2 pr-3">
                      {user.subscriptionPlan ?? localize('com_admin_users_no_plan')}
                      {user.subscriptionStatus != null &&
                        user.subscriptionStatus !== user.subscriptionPlan && (
                          <div className="text-text-secondary text-xs">
                            {user.subscriptionStatus}
                          </div>
                        )}
                    </td>
                    <td className="text-text-primary py-2 pr-3">
                      {user.tokenCredits == null
                        ? localize('com_admin_users_balance_none')
                        : formatCredits(user.tokenCredits)}
                    </td>
                    <td className="text-text-primary py-2 pr-3">
                      {user.currentPeriodEnd
                        ? formatDate(user.currentPeriodEnd)
                        : localize('com_admin_users_expires_none')}
                    </td>
                    <td className="text-text-primary py-2 pr-3">{formatDate(user.createdAt)}</td>
                    <td className="py-2">
                      <select
                        value={user.subscriptionPlan ?? 'free'}
                        disabled={savingId === user.id}
                        onChange={(event) => changePlan(user, event.target.value as Plan)}
                        aria-label={localize('com_admin_users_change_plan', {
                          0: user.name || user.email,
                        })}
                        className="bg-surface-primary text-text-primary border-border-light rounded-lg border px-2 py-1 text-sm"
                      >
                        {PLANS.map((plan) => (
                          <option key={plan} value={plan}>
                            {plan}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {data.orphanBalances.length > 0 && (
            <section className="flex flex-col gap-2">
              <h2 className="text-text-primary text-base font-semibold">
                {localize('com_admin_users_orphan_title')}
              </h2>
              <p className="text-text-secondary text-sm">
                {localize('com_admin_users_orphan_note')}
              </p>
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="text-text-secondary border-border-light border-b">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {localize('com_admin_users_user')}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {localize('com_admin_users_balance')}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {localize('com_admin_users_created')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.orphanBalances.map((orphan) => (
                    <tr key={orphan.userId} className="border-border-light border-b">
                      <td className="text-text-primary py-2 pr-3 font-mono text-xs">
                        {orphan.userId}
                      </td>
                      <td className="text-text-primary py-2 pr-3">
                        {formatCredits(orphan.tokenCredits)}
                      </td>
                      <td className="text-text-primary py-2">{formatDate(orphan.lastRefill)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </div>
  );
}
