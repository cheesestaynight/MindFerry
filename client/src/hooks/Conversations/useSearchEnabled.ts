import { useEffect, useRef } from 'react';
import { useSetRecoilState } from 'recoil';
import { useGetSearchEnabledQuery } from '~/data-provider';
import { logger } from '~/utils';
import store from '~/store';

/** How long to wait before asking again after a "not enabled" answer. */
const SEARCH_ENABLED_RETRY_MS = 5000;
/** Bounded retries: a search backend that stays down still ends up disabled. */
const SEARCH_ENABLED_MAX_RETRIES = 3;

export default function useSearchEnabled(isAuthenticated: boolean) {
  const setSearch = useSetRecoilState(store.search);
  const searchEnabledQuery = useGetSearchEnabledQuery({ enabled: isAuthenticated });
  const retriesRef = useRef(0);

  useEffect(() => {
    if (searchEnabledQuery.data === true) {
      retriesRef.current = 0;
      setSearch((prev) => ({ ...prev, enabled: true }));
      return;
    }
    if (searchEnabledQuery.data !== false && !searchEnabledQuery.isError) {
      return;
    }
    /**
     * One "not enabled" answer can be a transient search-backend failure, and
     * the query never refetches on its own: ask again a few times before
     * hiding the search field for the rest of the session.
     */
    if (isAuthenticated && retriesRef.current < SEARCH_ENABLED_MAX_RETRIES) {
      retriesRef.current += 1;
      const timer = window.setTimeout(() => {
        void searchEnabledQuery.refetch();
      }, SEARCH_ENABLED_RETRY_MS);
      return () => window.clearTimeout(timer);
    }
    if (searchEnabledQuery.isError) {
      logger.error('Failed to get search enabled: ', searchEnabledQuery.error);
    }
    setSearch((prev) => ({ ...prev, enabled: false }));
  }, [
    searchEnabledQuery.data,
    searchEnabledQuery.dataUpdatedAt,
    searchEnabledQuery.error,
    searchEnabledQuery.isError,
    searchEnabledQuery.refetch,
    isAuthenticated,
    setSearch,
  ]);

  return searchEnabledQuery;
}
