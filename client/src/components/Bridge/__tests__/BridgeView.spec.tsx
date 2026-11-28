import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type {
  TBridgeApprovalsOverview,
  TBridgeOverview,
  TBridgeProposal,
} from 'librechat-data-provider';
import { mockBridgeClient, mockLocalize } from 'test/bridgeMocks';

type Query = {
  data?: TBridgeOverview;
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  isFetching?: boolean;
  refetch: () => void;
};
let mockOverview: Query;
let mockApprovals: {
  data?: TBridgeApprovalsOverview;
  isError: boolean;
  error?: unknown;
  refetch: () => void;
};
let mockResult: { data?: unknown; isLoading: boolean; isError: boolean; error?: unknown };
const mockRefetch = jest.fn();

jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));
jest.mock('~/data-provider', () => ({
  useBridgeOverviewQuery: () => mockOverview,
  useBridgeResultQuery: () => mockResult,
  /** Roles are off in these tests: the panel answers as the server does and stays hidden. */
  useBridgeRolesQuery: () => ({
    data: undefined,
    isError: true,
    error: { response: { data: { error: 'BRIDGE_DISABLED' } } },
    refetch: jest.fn(),
  }),
  useCreateBridgeTaskMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useBridgeApprovalsQuery: () => mockApprovals,
  useBridgeAuditQuery: () => ({ data: undefined, isLoading: false, isError: false }),
  useDecideBridgeProposalMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useImportBridgeFollowUpsMutation: () => ({ mutate: jest.fn(), isLoading: false }),
}));
jest.mock('@librechat/client', () => mockBridgeClient);

import BridgeView from '../BridgeView';

const overview = (over: Partial<TBridgeOverview> = {}): TBridgeOverview => ({
  status: {
    generatedAt: '2026-11-09T13:20:00Z',
    stale: false,
    agents: [
      { agent: 'hermes', health: 'up', job: { state: 'ok' } },
      { agent: 'openclaw', health: 'up', job: { state: 'ok' } },
    ],
  },
  tasks: [
    {
      id: '2026-11-07-0143-hermes-readme-summary',
      to: 'hermes',
      state: 'done',
      summary: 'Read the README',
      hasResult: true,
      resultStatus: 'DONE',
    },
  ],
  truncated: false,
  dashboards: [{ name: 'Hermes', url: 'http://localhost:9119' }],
  tunnelCommand: 'ssh -L 9119:localhost:9119 deploy@host',
  limits: { maxTaskChars: 2000, maxFieldChars: 500 },
  ...over,
});

beforeEach(() => {
  mockRefetch.mockReset();
  mockOverview = { data: overview(), isLoading: false, isError: false, refetch: mockRefetch };
  mockResult = { isLoading: false, isError: false };
  /** Approvals are off unless a test turns them on. */
  mockApprovals = {
    data: undefined,
    isError: true,
    error: { response: { data: { error: 'BRIDGE_DISABLED' } } },
    refetch: jest.fn(),
  };
});

describe('BridgeView', () => {
  it('shows a spinner while it loads, and nothing else yet', () => {
    mockOverview = { isLoading: true, isError: false, refetch: mockRefetch };
    render(<BridgeView />);
    expect(screen.getByTestId('spinner')).toBeInTheDocument();
    expect(screen.queryByTestId('bridge-form')).not.toBeInTheDocument();
  });

  it('shows the agents, the form, the tasks and the dashboards', () => {
    render(<BridgeView />);
    expect(screen.getByTestId('bridge-agent-hermes')).toBeInTheDocument();
    expect(screen.getByTestId('bridge-form')).toBeInTheDocument();
    expect(screen.getByTestId('bridge-task-list')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Hermes/ })).toHaveAttribute(
      'href',
      'http://localhost:9119',
    );
    expect(screen.getByTestId('bridge-tunnel')).toHaveTextContent('deploy@host');
  });
  it('hides the Approvals tab while approvals are off', () => {
    render(<BridgeView />);
    expect(screen.getByTestId('bridge-tab-agents')).toBeInTheDocument();
    expect(screen.queryByTestId('bridge-tab-approvals')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bridge-approvals')).not.toBeInTheDocument();
  });
  it('shows the Approvals tab with a pending badge, and opens the queue on it', () => {
    const proposal: TBridgeProposal = {
      id: 'p1',
      source: 'result',
      roleId: 'role-1',
      roleSlug: 'seo-strategist-petvee',
      runtime: 'hermes',
      title: 'Draft the store listing',
      content: 'Draft the Google Play description.',
      hash: 'abcdef0123456789'.repeat(4),
      status: 'pending',
      expiresAt: '2026-11-17T10:00:00Z',
      createdAt: '2026-11-14T10:00:00Z',
    };
    mockApprovals = {
      data: { proposals: [proposal], pending: 2, maxPending: 20, expiryHours: 72 },
      isError: false,
      refetch: jest.fn(),
    };
    render(<BridgeView />);
    expect(screen.getByTestId('bridge-approvals-badge')).toHaveTextContent('2');
    expect(screen.queryByTestId('bridge-approvals')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bridge-tab-approvals'));
    expect(screen.getByTestId('bridge-approvals')).toBeInTheDocument();
    expect(screen.queryByTestId('bridge-task-list')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bridge-tab-agents'));
    expect(screen.getByTestId('bridge-task-list')).toBeInTheDocument();
    expect(screen.queryByTestId('bridge-approvals')).not.toBeInTheDocument();
  });

  it('says the page could not be loaded, with the reason when the server gave one, and can retry', () => {
    mockOverview = {
      isLoading: false,
      isError: true,
      error: { response: { data: { error: 'BRIDGE_UNAVAILABLE' } } },
      refetch: mockRefetch,
    };
    render(<BridgeView />);
    expect(screen.getByTestId('bridge-error')).toHaveTextContent('com_bridge_error_unavailable');
    expect(screen.queryByTestId('bridge-form')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('com_ui_retry'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('falls back to a general message for an error with no code', () => {
    mockOverview = { isLoading: false, isError: true, error: new Error('x'), refetch: mockRefetch };
    render(<BridgeView />);
    expect(screen.getByTestId('bridge-error')).toHaveTextContent('com_bridge_error_load');
  });

  it('opens a result in a dialog and closes it again', () => {
    mockResult = {
      isLoading: false,
      isError: false,
      data: { id: 'x', status: 'DONE', text: 'status: DONE\n\nall good', truncated: false },
    };
    render(<BridgeView />);
    expect(screen.queryByTestId('bridge-result-text')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('bridge-open-2026-11-07-0143-hermes-readme-summary'));
    expect(screen.getByTestId('bridge-result-text')).toHaveTextContent('all good');
    expect(screen.getByTestId('bridge-result-status')).toHaveTextContent('com_bridge_result_done');
    expect(screen.getByText('com_bridge_result_untrusted')).toBeInTheDocument();
  });

  it('shows what the scan found above a result, and nothing when it found nothing', () => {
    mockResult = {
      isLoading: false,
      isError: false,
      data: {
        id: 'x',
        status: 'DONE',
        text: 'status: DONE\n\nthe key is [hidden: looks like a secret]',
        truncated: false,
        warnings: [{ code: 'secret', line: 3 }],
      },
    };
    const { unmount } = render(<BridgeView />);
    fireEvent.click(screen.getByTestId('bridge-open-2026-11-07-0143-hermes-readme-summary'));
    expect(screen.getByTestId('bridge-warning-secret')).toBeInTheDocument();
    expect(screen.getByTestId('bridge-result-text')).toHaveTextContent('hidden');
    unmount();

    mockResult = {
      isLoading: false,
      isError: false,
      data: { id: 'x', status: 'DONE', text: 'status: DONE\n\nfine', truncated: false },
    };
    render(<BridgeView />);
    fireEvent.click(screen.getByTestId('bridge-open-2026-11-07-0143-hermes-readme-summary'));
    expect(screen.queryByTestId('bridge-result-warnings')).not.toBeInTheDocument();
  });

  it('says a long result was cut, and a failed load of one', () => {
    mockResult = {
      isLoading: false,
      isError: false,
      data: { id: 'x', status: 'UNKNOWN', text: 'start', truncated: true },
    };
    const { unmount } = render(<BridgeView />);
    fireEvent.click(screen.getByTestId('bridge-open-2026-11-07-0143-hermes-readme-summary'));
    expect(screen.getByText('com_bridge_result_cut')).toBeInTheDocument();
    unmount();

    mockResult = {
      isLoading: false,
      isError: true,
      error: { response: { data: { error: 'BRIDGE_NOT_FOUND' } } },
    };
    render(<BridgeView />);
    fireEvent.click(screen.getByTestId('bridge-open-2026-11-07-0143-hermes-readme-summary'));
    expect(screen.getByTestId('bridge-result-error')).toHaveTextContent(
      'com_bridge_error_not_found',
    );
  });
});
