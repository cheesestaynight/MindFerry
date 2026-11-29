import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { dataService } from 'librechat-data-provider';
import { mockBridgeClient, mockLocalize } from 'test/bridgeMocks';

type SkyloomStatus = dataService.SkyloomStatus;

type StatusQuery = {
  data?: SkyloomStatus;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
};
let mockStatus: StatusQuery;
const mockConnectMutate = jest.fn();

jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));
jest.mock('~/data-provider', () => ({
  useSkyloomStatusQuery: () => mockStatus,
  useSyncSkyloomMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useConnectSkyloomMutation: () => ({ mutate: mockConnectMutate, isLoading: false }),
  useDisconnectSkyloomMutation: () => ({ mutate: jest.fn(), isLoading: false }),
}));
jest.mock('@librechat/client', () => ({
  ...mockBridgeClient,
  Skeleton: () => <div data-testid="skyloom-skeleton" />,
}));

import { SkyloomControls } from '../SkyloomControls';

const disconnected = (over: Partial<SkyloomStatus> = {}): SkyloomStatus => ({
  connected: false,
  configured: true,
  skyloomUrl: 'https://skyloom.example.com',
  skyloomUser: 'admin',
  lastSyncAt: null,
  lastSyncStatus: 'never',
  lastSyncCounts: {},
  libraryCount: 0,
  libraryCap: 25,
  isPro: false,
  ...over,
});

const passwordInput = () => document.querySelector('input[type="password"]') as HTMLInputElement;

beforeEach(() => {
  mockConnectMutate.mockReset();
  mockStatus = { data: disconnected(), isLoading: false, isError: false, refetch: jest.fn() };
});

describe('SkyloomControls', () => {
  it('pre-fills URL + username from the stored connection and keeps the password empty', () => {
    render(<SkyloomControls />);
    expect(screen.getByPlaceholderText('https://skyloom.example.com')).toHaveValue(
      'https://skyloom.example.com',
    );
    expect(screen.getByPlaceholderText('admin')).toHaveValue('admin');
    expect(passwordInput()).toHaveValue('');
  });

  it('enables Connect once a password is typed and sends the stored URL + username', () => {
    render(<SkyloomControls />);
    const connectButton = screen.getByRole('button', { name: 'com_ui_skyloom_connect' });
    expect(connectButton).toBeDisabled();
    fireEvent.change(passwordInput(), { target: { value: 'correct-password' } });
    expect(connectButton).toBeEnabled();
    fireEvent.click(connectButton);
    expect(mockConnectMutate).toHaveBeenCalledWith({
      skyloomUrl: 'https://skyloom.example.com',
      skyloomUser: 'admin',
      password: 'correct-password',
    });
  });

  it('renders the reconnect form (not nothing) when the status fails to load', () => {
    mockStatus = { data: undefined, isLoading: false, isError: true, refetch: jest.fn() };
    render(<SkyloomControls />);
    expect(screen.getByText('com_ui_skyloom_status_failed')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('https://skyloom.example.com')).toBeInTheDocument();
    expect(passwordInput()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_skyloom_connect' })).toBeDisabled();
  });

  it('shows the auth-invalid message with the stored URL pre-filled', () => {
    mockStatus = {
      data: disconnected({ authInvalid: true }),
      isLoading: false,
      isError: false,
      refetch: jest.fn(),
    };
    render(<SkyloomControls />);
    expect(screen.getByText('com_ui_skyloom_auth_failed')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('https://skyloom.example.com')).toHaveValue(
      'https://skyloom.example.com',
    );
  });

  it('shows a skeleton while loading', () => {
    mockStatus = { data: undefined, isLoading: true, isError: false, refetch: jest.fn() };
    render(<SkyloomControls />);
    expect(screen.getByTestId('skyloom-skeleton')).toBeInTheDocument();
  });

  it('shows the connected view when connected', () => {
    mockStatus = {
      data: disconnected({
        connected: true,
        lastSyncAt: '2026-11-28T12:00:00.000Z',
        lastSyncCounts: { imported: 3 },
      }),
      isLoading: false,
      isError: false,
      refetch: jest.fn(),
    };
    render(<SkyloomControls />);
    expect(
      screen.getByText('com_ui_skyloom_connected_to:https://skyloom.example.com'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_skyloom_sync_now' })).toBeInTheDocument();
  });
});
