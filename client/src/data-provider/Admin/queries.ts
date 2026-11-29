import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { QueryObserverResult, UseQueryOptions } from '@tanstack/react-query';
import type t from 'librechat-data-provider';
import store from '~/store';

/** The admin user list: every user with plan, token balance and expiry. Never cached: the page is the operator's live view of who is using what. */
export const useAdminUsersQuery = (
  config?: UseQueryOptions<t.TAdminUserListResponse>,
): QueryObserverResult<t.TAdminUserListResponse> => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<t.TAdminUserListResponse>(
    [QueryKeys.adminUsers],
    () => dataService.getAdminUsers(),
    {
      refetchOnWindowFocus: true,
      cacheTime: 0,
      retry: false,
      ...config,
      enabled: (config?.enabled ?? true) === true && queriesEnabled,
    },
  );
};
