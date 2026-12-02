import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import useSearchEnabled from '../useSearchEnabled';
import store from '~/store';

const mockGetSearchEnabled = jest.fn<Promise<boolean>, []>();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getSearchEnabled: () => mockGetSearchEnabled(),
    },
  };
});

jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils'),
  logger: { error: jest.fn() },
}));

const useProbe = () => {
  const query = useSearchEnabled(true);
  const search = useRecoilValue(store.search);
  return { query, search };
};

const renderProbe = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useProbe(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <RecoilRoot>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </RecoilRoot>
    ),
  });
};

describe('useSearchEnabled', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockGetSearchEnabled.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows search as soon as the backend says it is enabled', async () => {
    mockGetSearchEnabled.mockResolvedValue(true);
    const { result } = renderProbe();

    await waitFor(() => expect(result.current.search.enabled).toBe(true));
    expect(mockGetSearchEnabled).toHaveBeenCalledTimes(1);
  });

  it('retries a transient "not enabled" answer instead of hiding search for the session', async () => {
    mockGetSearchEnabled.mockResolvedValueOnce(false).mockResolvedValue(true);
    const { result } = renderProbe();

    await waitFor(() => expect(mockGetSearchEnabled).toHaveBeenCalledTimes(1));
    expect(result.current.search.enabled).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await waitFor(() => expect(result.current.search.enabled).toBe(true));
    expect(mockGetSearchEnabled).toHaveBeenCalledTimes(2);
  });

  it('settles on disabled after bounded retries when the backend stays down', async () => {
    mockGetSearchEnabled.mockResolvedValue(false);
    const { result } = renderProbe();

    await waitFor(() => expect(mockGetSearchEnabled).toHaveBeenCalledTimes(1));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await act(async () => {
        jest.advanceTimersByTime(5000);
      });
      await waitFor(() =>
        expect(mockGetSearchEnabled).toHaveBeenCalledTimes(2 + attempt),
      );
    }
    await waitFor(() => expect(result.current.search.enabled).toBe(false));
    await act(async () => {
      jest.advanceTimersByTime(60000);
    });
    expect(mockGetSearchEnabled).toHaveBeenCalledTimes(4);
  });
});
