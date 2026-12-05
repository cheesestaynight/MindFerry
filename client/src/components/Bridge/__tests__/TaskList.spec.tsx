import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { TBridgeRun, TBridgeTask } from 'librechat-data-provider';
import { mockBridgeClient, mockLocalize } from 'test/bridgeMocks';

jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));
jest.mock('@librechat/client', () => mockBridgeClient);

import TaskList from '../TaskList';

const task = (over: Partial<TBridgeTask>): TBridgeTask => ({
  id: '2026-11-07-0143-hermes-readme-summary',
  to: 'hermes',
  state: 'done',
  summary: 'Read the README',
  hasResult: true,
  resultStatus: 'DONE',
  priority: 'normal',
  created: '2026-11-07T01:43:00Z',
  ...over,
});

const run = (over: Partial<TBridgeRun> = {}): TBridgeRun => ({
  id: 'run-1',
  roleId: 'role-1',
  roleSlug: 'researcher',
  runtime: 'app',
  summary: 'Compare two vendors',
  status: 'running',
  counted: true,
  conversationId: 'convo-1',
  createdAt: '2026-11-11T09:00:00Z',
  ...over,
});

const hostRun = (over: Partial<TBridgeRun> = {}): TBridgeRun =>
  run({
    id: 'run-h',
    roleId: 'role-h',
    roleSlug: 'seo-strategist',
    runtime: 'hermes',
    conversationId: undefined,
    taskId: '2026-11-13-0900-hermes-seo-strategist-sbuddy-plan',
    status: 'done',
    ...over,
  });

describe('TaskList', () => {
  it('lists each task with its state, agent and priority', () => {
    render(<TaskList runs={[]} tasks={[task({})]} truncated={false} onOpen={jest.fn()} />);
    const row = screen.getByTestId('bridge-task-2026-11-07-0143-hermes-readme-summary');
    expect(row).toHaveTextContent('Read the README');
    expect(row).toHaveTextContent('com_bridge_state_done');
    expect(row).toHaveTextContent('com_bridge_for:Hermes');
    expect(row).toHaveTextContent('com_bridge_priority_normal');
  });

  it.each([
    ['queued', 'com_bridge_state_queued'],
    ['running', 'com_bridge_state_running'],
    ['failed', 'com_bridge_state_failed'],
    ['archived', 'com_bridge_state_archived'],
  ] as const)('labels a %s task', (state, label) => {
    render(
      <TaskList
        runs={[]}
        tasks={[task({ state, hasResult: false })]}
        truncated={false}
        onOpen={jest.fn()}
      />,
    );
    expect(screen.getByTestId('bridge-task-state')).toHaveTextContent(label);
  });

  it('opens a result only for a task that has one', () => {
    const onOpen = jest.fn();
    render(
      <TaskList
        runs={[]}
        tasks={[
          task({}),
          task({
            id: '2026-11-08-0900-openclaw-wait',
            to: 'openclaw',
            state: 'queued',
            hasResult: false,
          }),
        ]}
        truncated={false}
        onOpen={onOpen}
      />,
    );
    fireEvent.click(screen.getByTestId('bridge-open-2026-11-07-0143-hermes-readme-summary'));
    expect(onOpen).toHaveBeenCalledWith('2026-11-07-0143-hermes-readme-summary');
    expect(
      screen.queryByTestId('bridge-open-2026-11-08-0900-openclaw-wait'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('com_bridge_no_result')).toBeInTheDocument();
  });

  it('says a task that has been running for an hour with no result may be stuck, and moves nothing', () => {
    const onOpen = jest.fn();
    render(
      <TaskList
        runs={[]}
        tasks={[
          task({
            state: 'running',
            hasResult: false,
            resultStatus: undefined,
            stuck: true,
          }),
        ]}
        truncated={false}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByTestId('bridge-task-stuck')).toHaveTextContent('com_bridge_task_stuck');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('shows no stuck hint for a task that is not marked', () => {
    render(
      <TaskList
        runs={[]}
        tasks={[task({ state: 'running', hasResult: false })]}
        truncated={false}
        onOpen={jest.fn()}
      />,
    );
    expect(screen.queryByTestId('bridge-task-stuck')).not.toBeInTheDocument();
  });

  it('says what to do when there are no tasks', () => {
    render(<TaskList runs={[]} tasks={[]} truncated={false} onOpen={jest.fn()} />);
    expect(screen.getByTestId('empty-state')).toHaveTextContent('com_bridge_tasks_empty');
    expect(screen.queryByTestId('bridge-task-list')).not.toBeInTheDocument();
  });

  it('says when only the newest tasks are shown', () => {
    render(<TaskList runs={[]} tasks={[task({})]} truncated={true} onOpen={jest.fn()} />);
    expect(screen.getByTestId('bridge-truncated')).toBeInTheDocument();
  });

  it('renders a task summary as plain text, not markup', () => {
    render(
      <TaskList
        runs={[]}
        tasks={[task({ summary: '<img src=x onerror=alert(1)> <b>bold</b>' })]}
        truncated={false}
        onOpen={jest.fn()}
      />,
    );
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
  });

  /**
   * Role runs live here, not in RolesPanel: the history merges tasks and runs
   * into one list, so a run without a task file is its own row.
   */
  describe('runs', () => {
    it('lists a run with its state and a link to its chat', () => {
      render(
        <MemoryRouter>
          <TaskList
            runs={[run({ counted: false })]}
            tasks={[]}
            truncated={false}
            onOpen={jest.fn()}
          />
        </MemoryRouter>,
      );
      const row = screen.getByTestId('bridge-task-run:run-1');
      expect(within(row).getByTestId('bridge-task-state')).toHaveTextContent(
        'com_bridge_state_running',
      );
      expect(within(row).getByText('com_bridge_run_open')).toHaveAttribute('href', '/c/convo-1');
    });

    it('shows a paused run with its paused state', () => {
      render(
        <MemoryRouter>
          <TaskList
            runs={[run({ status: 'paused' })]}
            tasks={[]}
            truncated={false}
            onOpen={jest.fn()}
          />
        </MemoryRouter>,
      );
      expect(screen.getByTestId('bridge-task-state')).toHaveTextContent('com_bridge_run_paused');
    });

    it('shows a failure by its code, never raw text', () => {
      render(
        <MemoryRouter>
          <TaskList
            runs={[run({ status: 'failed', error: 'run_error' })]}
            tasks={[]}
            truncated={false}
            onOpen={jest.fn()}
          />
        </MemoryRouter>,
      );
      expect(screen.getByTestId('bridge-task-error')).toHaveTextContent(
        'com_bridge_run_error:run_error',
      );
    });

    it('opens the result of a finished host run, and links to no chat', () => {
      const onOpen = jest.fn();
      render(
        <MemoryRouter>
          <TaskList runs={[hostRun()]} tasks={[]} truncated={false} onOpen={onOpen} />
        </MemoryRouter>,
      );
      const row = screen.getByTestId('bridge-task-run:run-h');
      expect(within(row).queryByText('com_bridge_run_open')).not.toBeInTheDocument();
      fireEvent.click(
        within(row).getByTestId('bridge-open-2026-11-13-0900-hermes-seo-strategist-sbuddy-plan'),
      );
      expect(onOpen).toHaveBeenCalledWith('2026-11-13-0900-hermes-seo-strategist-sbuddy-plan');
    });

    it('offers no result until the run has one', () => {
      render(
        <MemoryRouter>
          <TaskList
            runs={[hostRun({ status: 'running' })]}
            tasks={[]}
            truncated={false}
            onOpen={jest.fn()}
          />
        </MemoryRouter>,
      );
      expect(
        screen.queryByTestId('bridge-open-2026-11-13-0900-hermes-seo-strategist-sbuddy-plan'),
      ).not.toBeInTheDocument();
    });

    it('says a run may be stuck', () => {
      render(
        <MemoryRouter>
          <TaskList
            runs={[hostRun({ status: 'running', stuck: true })]}
            tasks={[]}
            truncated={false}
            onOpen={jest.fn()}
          />
        </MemoryRouter>,
      );
      expect(screen.getByTestId('bridge-task-stuck')).toHaveTextContent('com_bridge_task_stuck');
    });
  });
});
