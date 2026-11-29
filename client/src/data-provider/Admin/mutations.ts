import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MutationKeys, QueryKeys, dataService } from 'librechat-data-provider';
import type { UseMutationResult } from '@tanstack/react-query';
import type t from 'librechat-data-provider';

/** Manually sets one user's plan/status, then refreshes the user list whether it worked or was refused. */
export const useSetAdminUserSubscriptionMutation = (
  options?: t.MutationOptions<
    t.TAdminUserSubscriptionResponse,
    { id: string; body: t.TAdminUserSubscriptionRequest }
  >,
): UseMutationResult<
  t.TAdminUserSubscriptionResponse,
  unknown,
  { id: string; body: t.TAdminUserSubscriptionRequest },
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation(
    ({ id, body }: { id: string; body: t.TAdminUserSubscriptionRequest }) =>
      dataService.setAdminUserSubscription(id, body),
    {
      mutationKey: [MutationKeys.setAdminUserSubscription],
      ...options,
      onSettled: (data, error, variables, context) => {
        queryClient.invalidateQueries([QueryKeys.adminUsers]);
        options?.onSettled?.(data, error, variables, context);
      },
    },
  );
};
