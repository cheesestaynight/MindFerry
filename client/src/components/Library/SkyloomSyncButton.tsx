import { RefreshCw } from 'lucide-react';
import { Button, useToastContext } from '@librechat/client';
import { useSyncSkyloomMutation, useSkyloomStatusQuery } from '~/data-provider';
import { NotificationSeverity } from '~/common';
import { useLocalize } from '~/hooks';

/** Starts a Skyloom sync from the Library view. Only shown when Skyloom is connected. */
export default function SkyloomSyncButton() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: status } = useSkyloomStatusQuery();
  const syncSkyloom = useSyncSkyloomMutation({
    onSuccess: () => {
      showToast({
        message: localize('com_ui_skyloom_sync_started'),
        severity: NotificationSeverity.SUCCESS,
      });
    },
    onError: () => {
      showToast({
        message: localize('com_ui_skyloom_sync_failed'),
        severity: NotificationSeverity.ERROR,
      });
    },
  });

  if (!status || !status.connected) {
    return null;
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => syncSkyloom.mutate({})}
      disabled={syncSkyloom.isLoading}
    >
      <RefreshCw className="mr-2 h-4 w-4" />
      {localize('com_ui_skyloom_sync_now')}
    </Button>
  );
}
