import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, EmptyState } from "@librechat/client";
import {
  Archive,
  CheckCircle2,
  CircleAlert,
  CircleHelp,
  Clock,
  Inbox,
  Loader2,
  Pause,
} from "lucide-react";
import type {
  TBridgeAgent,
  TBridgeRun,
  TBridgeRunStatus,
  TBridgeTask,
  TBridgeTaskState,
} from "librechat-data-provider";
import type { LucideIcon } from "lucide-react";
import type { TranslationKeys } from "~/hooks";
import { useLocalize } from "~/hooks";
import { whenLabel } from "./format";

// Every status either list can carry: a task state or a role run status.
type HistoryStatus = TBridgeTaskState | TBridgeRunStatus;

const STATE: Record<HistoryStatus, { key: TranslationKeys; icon: LucideIcon }> = {
  queued: { key: "com_bridge_state_queued", icon: Clock },
  running: { key: "com_bridge_state_running", icon: Loader2 },
  done: { key: "com_bridge_state_done", icon: CheckCircle2 },
  failed: { key: "com_bridge_state_failed", icon: CircleAlert },
  archived: { key: "com_bridge_state_archived", icon: Archive },
  paused: { key: "com_bridge_run_paused", icon: Pause },
  unknown: { key: "com_bridge_run_unknown", icon: CircleHelp },
};

const PRIORITY: Record<NonNullable<TBridgeTask["priority"]>, TranslationKeys> = {
  low: "com_bridge_priority_low",
  normal: "com_bridge_priority_normal",
  high: "com_bridge_priority_high",
};

const AGENT_NAMES: Record<TBridgeAgent | "app", string> = {
  hermes: "Hermes",
  openclaw: "OpenClaw",
  app: "App",
};

type StatusFilter = "all" | "running" | "done" | "failed";
type AgentFilter = "all" | TBridgeAgent;

// One row of the merged history: a task, a role run, or both when they are
// the same work recorded twice. Tasks carry the priority and the result;
// runs add the role, the error and the finish time.
type HistoryRow = {
  // Stable key: the task id, or run:<run id> when no task file exists.
  key: string;
  // Task file id; opens the result dialog.
  id?: string;
  summary: string;
  status: HistoryStatus;
  agent: TBridgeAgent | "app";
  roleSlug?: string;
  priority?: TBridgeTask["priority"];
  created?: string;
  createdMs?: number;
  finishedAt?: string;
  error?: string;
  stuck?: boolean;
  hasResult: boolean;
  conversationId?: string;
};

// "45s", "12m 30s", "1h 5m" - for elapsed time and durations.
function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return hours + "h " + minutes + "m";
  }
  if (minutes > 0) {
    return minutes + "m " + seconds + "s";
  }
  return seconds + "s";
}

// Merge the task list and the role runs into one de-duplicated history.
// A role run that handed work to a task file (run.taskId) is the same work
// as that task, so the two records become one row. Running rows come
// first, then newest first.
function mergeHistory(tasks: TBridgeTask[], runs: TBridgeRun[]): HistoryRow[] {
  const byTaskId = new Map<string, HistoryRow>();
  const rows: HistoryRow[] = tasks.map((task) => {
    const row: HistoryRow = {
      key: task.id,
      id: task.id,
      summary: task.summary,
      status: task.state,
      agent: task.to,
      priority: task.priority,
      created: task.created,
      createdMs: task.created ? new Date(task.created).getTime() : undefined,
      stuck: task.stuck,
      hasResult: task.hasResult,
    };
    byTaskId.set(task.id, row);
    return row;
  });
  for (const run of runs) {
    const existing = run.taskId ? byTaskId.get(run.taskId) : undefined;
    if (existing) {
      existing.roleSlug = run.roleSlug;
      if (run.runtime !== "app") {
        existing.agent = run.runtime;
      }
      if (run.status !== "unknown") {
        existing.status = run.status;
      }
      if (run.error) {
        existing.error = run.error;
      }
      if (run.finishedAt) {
        existing.finishedAt = run.finishedAt;
      }
      if (run.conversationId) {
        existing.conversationId = run.conversationId;
      }
      existing.stuck = existing.stuck || run.stuck;
      existing.hasResult =
        existing.hasResult || run.status === "done" || run.status === "failed";
      continue;
    }
    rows.push({
      key: "run:" + run.id,
      id: run.taskId,
      summary: run.summary,
      status: run.status,
      agent: run.runtime,
      roleSlug: run.roleSlug,
      created: run.createdAt,
      createdMs: new Date(run.createdAt).getTime(),
      finishedAt: run.finishedAt,
      error: run.error,
      stuck: run.stuck,
      hasResult: run.status === "done" || run.status === "failed",
      conversationId: run.conversationId,
    });
  }
  return rows.sort((a, b) => {
    const aRunning = a.status === "running" ? 0 : 1;
    const bRunning = b.status === "running" ? 0 : 1;
    if (aRunning !== bRunning) {
      return aRunning - bRunning;
    }
    return (b.createdMs ?? 0) - (a.createdMs ?? 0);
  });
}

// Status filter: running covers work still in flight (queued or paused too).
function matchesStatus(row: HistoryRow, filter: StatusFilter): boolean {
  if (filter === "all") {
    return true;
  }
  if (filter === "running") {
    return row.status === "running" || row.status === "queued" || row.status === "paused";
  }
  if (filter === "done") {
    return row.status === "done" || row.status === "archived";
  }
  return row.status === "failed";
}

function FilterChip({
  pressed,
  onClick,
  testId,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline-toggle"
      aria-pressed={pressed}
      onClick={onClick}
      data-testid={testId}
    >
      {children}
    </Button>
  );
}

function HistoryRow({
  row,
  now,
  onOpen,
}: {
  row: HistoryRow;
  now: number;
  onOpen: (id: string) => void;
}) {
  const localize = useLocalize();
  const state = STATE[row.status];
  const StateIcon = state.icon;
  const created = whenLabel(row.created);
  const duration =
    row.finishedAt && row.createdMs !== undefined
      ? formatDuration(new Date(row.finishedAt).getTime() - row.createdMs)
      : undefined;
  const elapsed =
    row.status === "running" && row.createdMs !== undefined
      ? formatDuration(now - row.createdMs)
      : undefined;
  const resultId = row.id && row.hasResult ? row.id : undefined;
  return (
    <li
      className="border-border-light bg-surface-primary flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid={"bridge-task-" + row.key}
    >
      <div className="min-w-0 flex-1">
        <p className="text-text-primary text-sm break-words">
          {row.summary || localize("com_bridge_no_summary")}
        </p>
        <p className="text-text-secondary mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="flex items-center gap-1" data-testid="bridge-task-state">
            <StateIcon className="h-3.5 w-3.5" aria-hidden="true" />
            {localize(state.key)}
          </span>
          {row.roleSlug && <span>{row.roleSlug}</span>}
          <span>{localize("com_bridge_for", { 0: AGENT_NAMES[row.agent] })}</span>
          {row.priority && <span>{localize(PRIORITY[row.priority])}</span>}
          {created && <span>{created}</span>}
          <span>{localize("com_bridge_duration", { 0: duration ?? "—" })}</span>
          {elapsed && (
            <span className="text-text-primary" data-testid="bridge-task-elapsed">
              {localize("com_bridge_running_for", { 0: elapsed })}
            </span>
          )}
          {row.status === "failed" && row.error && (
            <span className="text-text-primary" data-testid="bridge-task-error">
              {localize("com_bridge_run_error", { 0: row.error })}
            </span>
          )}
          {row.stuck && (
            <span className="text-text-primary" data-testid="bridge-task-stuck">
              {localize("com_bridge_task_stuck")}
            </span>
          )}
          {row.conversationId && (
            <Link
              to={"/c/" + encodeURIComponent(row.conversationId)}
              className="text-text-primary underline"
            >
              {localize("com_bridge_run_open")}
            </Link>
          )}
        </p>
      </div>
      {resultId ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onOpen(resultId)}
          aria-label={localize("com_bridge_view_result_for", { 0: row.summary || resultId })}
          data-testid={"bridge-open-" + resultId}
        >
          {localize("com_bridge_view_result")}
        </Button>
      ) : (
        <span className="text-text-tertiary text-xs">{localize("com_bridge_no_result")}</span>
      )}
    </li>
  );
}

export default function TaskList({
  tasks,
  runs,
  truncated,
  onOpen,
}: {
  tasks: TBridgeTask[];
  runs: TBridgeRun[];
  truncated: boolean;
  onOpen: (id: string) => void;
}) {
  const localize = useLocalize();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [agentFilter, setAgentFilter] = useState<AgentFilter>("all");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const rows = useMemo(() => mergeHistory(tasks, runs), [tasks, runs]);
  const roleSlugs = useMemo(() => {
    const slugs = new Set<string>();
    for (const row of rows) {
      if (row.roleSlug) {
        slugs.add(row.roleSlug);
      }
    }
    return Array.from(slugs).sort();
  }, [rows]);
  const visible = rows.filter(
    (row) =>
      matchesStatus(row, statusFilter) &&
      (agentFilter === "all" || row.agent === agentFilter) &&
      (roleFilter === "all" || row.roleSlug === roleFilter),
  );
  return (
    <section aria-labelledby="bridge-tasks-heading" className="flex flex-col gap-3">
      <h2 id="bridge-tasks-heading" className="text-text-primary text-lg font-semibold">
        {localize("com_bridge_tasks")}
      </h2>
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <div
          role="group"
          aria-label={localize("com_bridge_filter_status")}
          className="flex items-center gap-1.5"
        >
          <span className="text-text-secondary text-xs">
            {localize("com_bridge_filter_status")}
          </span>
          <FilterChip
            pressed={statusFilter === "all"}
            onClick={() => setStatusFilter("all")}
            testId="bridge-filter-status-all"
          >
            {localize("com_ui_all_proper")}
          </FilterChip>
          <FilterChip
            pressed={statusFilter === "running"}
            onClick={() => setStatusFilter("running")}
            testId="bridge-filter-status-running"
          >
            {localize("com_bridge_state_running")}
          </FilterChip>
          <FilterChip
            pressed={statusFilter === "done"}
            onClick={() => setStatusFilter("done")}
            testId="bridge-filter-status-done"
          >
            {localize("com_bridge_state_done")}
          </FilterChip>
          <FilterChip
            pressed={statusFilter === "failed"}
            onClick={() => setStatusFilter("failed")}
            testId="bridge-filter-status-failed"
          >
            {localize("com_bridge_state_failed")}
          </FilterChip>
        </div>
        <div
          role="group"
          aria-label={localize("com_bridge_filter_agent")}
          className="flex items-center gap-1.5"
        >
          <span className="text-text-secondary text-xs">
            {localize("com_bridge_filter_agent")}
          </span>
          <FilterChip
            pressed={agentFilter === "all"}
            onClick={() => setAgentFilter("all")}
            testId="bridge-filter-agent-all"
          >
            {localize("com_ui_all_proper")}
          </FilterChip>
          <FilterChip
            pressed={agentFilter === "hermes"}
            onClick={() => setAgentFilter("hermes")}
            testId="bridge-filter-agent-hermes"
          >
            Hermes
          </FilterChip>
          <FilterChip
            pressed={agentFilter === "openclaw"}
            onClick={() => setAgentFilter("openclaw")}
            testId="bridge-filter-agent-openclaw"
          >
            OpenClaw
          </FilterChip>
        </div>
        {roleSlugs.length > 0 && (
          <div
            role="group"
            aria-label={localize("com_bridge_filter_role")}
            className="flex items-center gap-1.5"
          >
            <span className="text-text-secondary text-xs">
              {localize("com_bridge_filter_role")}
            </span>
            <FilterChip
              pressed={roleFilter === "all"}
              onClick={() => setRoleFilter("all")}
              testId="bridge-filter-role-all"
            >
              {localize("com_bridge_filter_all_roles")}
            </FilterChip>
            {roleSlugs.map((slug) => (
              <FilterChip
                key={slug}
                pressed={roleFilter === slug}
                onClick={() => setRoleFilter(slug)}
                testId={"bridge-filter-role-" + slug}
              >
                {slug}
              </FilterChip>
            ))}
          </div>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={localize("com_bridge_tasks_empty")}
          description={localize("com_bridge_tasks_empty_hint")}
        />
      ) : visible.length === 0 ? (
        <p className="text-text-secondary text-sm" data-testid="bridge-no-match">
          {localize("com_bridge_tasks_no_match")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="bridge-task-list">
          {visible.map((row) => (
            <HistoryRow key={row.key} row={row} now={now} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {truncated && (
        <p className="text-text-tertiary text-xs" data-testid="bridge-truncated">
          {localize("com_bridge_tasks_truncated")}
        </p>
      )}
    </section>
  );
}
