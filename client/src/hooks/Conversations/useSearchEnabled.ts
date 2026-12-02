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
  /**
   * Destructure the query fields the effect reads: calling
   * `searchEnabledQuery.refetch()` as a method makes exhaustive-deps require
   * the whole query object, whose identity changes on every fetch transition
   * and would re-run (and double-count) the retry logic below. The bare
   * `refetch` is the same stable function, so the effect depends on it
   * directly and behaves exactly as before.
   */
  const { data, dataUpdatedAt, error, isError, refetch } = searchEnabledQuery;
  const retriesRef = useRef(0);

  useEffect(() => {
    if (data === true) {
      retriesRef.current = 0;
      setSearch((prev) => ({ ...prev, enabled: true }));
      return;
    }
    if (data !== false && !isError) {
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
        void refetch();
      }, SEARCH_ENABLED_RETRY_MS);
      return () => window.clearTimeout(timer);
    }
    if (isError) {
      logger.error('Failed to get search enabled: ', error);
    }
    setSearch((prev) => ({ ...prev, enabled: false }));
  }, [data, dataUpdatedAt, error, isError, refetch, isAuthenticated, setSearch]);

  return searchEnabledQuery;
}
