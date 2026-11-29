import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TAdminUserListResponse } from 'librechat-data-provider';
import { mockBridgeClient, mockLocalize } from 'test/bridgeMocks';

type Query = {
  data?: TAdminUserListResponse;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
};
let mockQuery: Query;
const mockMutate = jest.fn();

jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));
jest.mock('~/data-provider', () => ({
  useAdminUsersQuery: () => mockQuery,
  useSetAdminUserSubscriptionMutation: () => ({ mutate: mockMutate, isLoading: false }),
}));
jest.mock('@librechat/client', () => mockBridgeClient);

import AdminUsersView from '../AdminUsersView';

const response = (over: Partial<TAdminUserListResponse> = {}): TAdminUserListResponse => ({
  users: [
    {
      id: 'user-1',
      name: 'Vincent',
      username: 'vincent',
      email: 'owner@example.com',
      avatar: '',
      role: 'ADMIN',
      provider: 'local',
      createdAt: '2026-09-26T04:27:54.903Z',
      subscriptionPlan: 'founding',
      subscriptionStatus: 'active',
      currentPeriodEnd: '2026-12-25T21:38:58.418Z',
      tokenCredits: 5065840.6,
    },
    {
      id: 'user-2',
      name: 'Pro User',
      username: 'prouser',
      email: 'pro@example.com',
      avatar: '',
      role: 'USER',
      provider: 'local',
      createdAt: '2026-10-01T00:00:00.000Z',
      subscriptionPlan: 'pro',
      subscriptionStatus: 'trialing',
      tokenCredits: null,
    },
  ],
  total: 2,
  limit: 50,
  offset: 0,
  orphanBalances: [
    { userId: 'deleted-user-id', tokenCredits: 500000, lastRefill: '2026-11-20T00:00:00.000Z' },
  ],
  ...over,
});

beforeEach(() => {
  mockMutate.mockReset();
  mockQuery = { data: response(), isLoading: false, isError: false, refetch: jest.fn() };
});

describe('AdminUsersView', () => {
  it('shows each user with plan, balance and expiry', () => {
    render(<AdminUsersView />);
    expect(screen.getByText('Vincent')).toBeInTheDocument();
    expect(screen.getByText('owner@example.com')).toBeInTheDocument();
    expect(screen.getByText('5,065,840.6')).toBeInTheDocument();
    expect(screen.getByText('Pro User')).toBeInTheDocument();
    expect(screen.getByText('com_admin_users_balance_none')).toBeInTheDocument();
    const selects = screen.getAllByRole('combobox');
    expect(selects[0]).toHaveValue('founding');
    expect(selects[1]).toHaveValue('pro');
  });

  it('lists orphaned balances in their own section', () => {
    render(<AdminUsersView />);
    expect(screen.getByText('com_admin_users_orphan_title')).toBeInTheDocument();
    expect(screen.getByText('deleted-user-id')).toBeInTheDocument();
    expect(screen.getByText('500,000')).toBeInTheDocument();
  });

  it('shows a spinner while loading and an error with retry on failure', () => {
    mockQuery = { data: undefined, isLoading: true, isError: false, refetch: jest.fn() };
    const { rerender } = render(<AdminUsersView />);
    expect(screen.getByTestId('spinner')).toBeInTheDocument();

    mockQuery = { data: undefined, isLoading: false, isError: true, refetch: jest.fn() };
    rerender(<AdminUsersView />);
    expect(screen.getByText('com_admin_users_error')).toBeInTheDocument();
    fireEvent.click(screen.getByText('com_ui_retry'));
    expect(mockQuery.refetch).toHaveBeenCalled();
  });

  it('sends a plan change with a matching status', () => {
    render(<AdminUsersView />);
    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[1], { target: { value: 'free' } });
    expect(mockMutate).toHaveBeenCalledWith(
      { id: 'user-2', body: { plan: 'free', status: 'free' } },
      expect.anything(),
    );
  });

  it('does not send anything when the plan is unchanged', () => {
    render(<AdminUsersView />);
    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0], { target: { value: 'founding' } });
    expect(mockMutate).not.toHaveBeenCalled();
  });
});
