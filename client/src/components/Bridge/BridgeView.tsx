import { useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import {
  useBridgeApprovalsQuery,
  useBridgeOverviewQuery,
  useBridgeRolesQuery,
} from '~/data-provider';
import DashboardsPanel from './DashboardsPanel';
import ApprovalsPanel from './ApprovalsPanel';
import ResultDialog from './ResultDialog';
import { bridgeErrorCode, bridgeErrorKey } from './errors';
import NewTaskForm from './NewTaskForm';
import RolesPanel from './RolesPanel';
import AgentCards from './AgentCards';
import { useLocalize } from '~/hooks';
import TaskList from './TaskList';

type BridgeTab = 'agents' | 'approvals';

/** The agents that share a task folder with this server: how they are, what is queued, what came back. */
export default function BridgeView() {
  const localize = useLocalize();
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<BridgeTab>('agents');
  const { data, isLoading, isError, error, refetch, isFetching } = useBridgeOverviewQuery();
  const rolesQuery = useBridgeRolesQuery();
  const approvals = useBridgeApprovalsQuery();
  /**
   * The Approvals tab only exists while approvals are on: the queue answers 404 while they are off,
   * so there is nothing to show and no badge to count.
   */
  const approvalsOff =
    approvals.isError && bridgeErrorCode(approvals.error) === 'BRIDGE_DISABLED';
  const pending = approvals.data?.pending ?? 0;
  const showApprovals = tab === 'approvals' && !approvalsOff;

  return (
    <div
      className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col gap-8 overflow-y-auto px-4 py-6"
      data-testid="bridge-view"
    >
      <header className="flex flex-col gap-1">
        <h1 className="text-text-primary text-xl font-semibold">{localize('com_bridge_title')}</h1>
        <p className="text-text-secondary text-sm">{localize('com_bridge_subtitle')}</p>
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
          data-testid="bridge-error"
        >
          <p className="text-text-primary text-sm">
            {localize(bridgeErrorKey(error, 'com_bridge_error_load'))}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            {isFetching && <Spinner className="mr-1.5 h-4 w-4" />}
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}

      {data && (
        <>
          <div
            role="tablist"
            aria-label={localize('com_bridge_tabs')}
            className="flex flex-wrap gap-2"
            data-testid="bridge-tabs"
          >
            <Button
              type="button"
              size="sm"
              variant="outline-toggle"
              role="tab"
              aria-selected={tab === 'agents'}
              onClick={() => setTab('agents')}
              data-testid="bridge-tab-agents"
            >
              {localize('com_bridge_tab_agents')}
            </Button>
            {!approvalsOff && (
              <Button
                type="button"
                size="sm"
                variant="outline-toggle"
                role="tab"
                aria-selected={tab === 'approvals'}
                onClick={() => setTab('approvals')}
                data-testid="bridge-tab-approvals"
              >
                {localize('com_bridge_tab_approvals')}
                {pending > 0 && (
                  <span
                    className="ml-1.5 rounded-full border border-border-light px-1.5 text-xs"
                    data-testid="bridge-approvals-badge"
                    aria-label={localize('com_bridge_approvals_pending_badge', { 0: pending })}
                  >
                    {pending}
                  </span>
                )}
              </Button>
            )}
          </div>
          {showApprovals ? (
            <ApprovalsPanel onOpenResult={setOpenId} />
          ) : (
            <>
              <AgentCards status={data.status} />
              <RolesPanel maxTaskChars={data.limits.maxTaskChars} />
              <NewTaskForm
                maxTaskChars={data.limits.maxTaskChars}
                maxFieldChars={data.limits.maxFieldChars}
              />
              <TaskList tasks={data.tasks} runs={rolesQuery.data?.runs ?? []} truncated={data.truncated} onOpen={setOpenId} />
              <DashboardsPanel dashboards={data.dashboards} tunnelCommand={data.tunnelCommand} />
            </>
          )}
        </>
      )}

      <ResultDialog id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
