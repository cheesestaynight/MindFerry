import { RefreshCw } from "lucide-react";
import { Button, useToastContext } from "@librechat/client";
import { useSyncRaindropMutation, useRaindropStatusQuery } from "~/data-provider";
import { useLocalize } from "~/hooks";
import { NotificationSeverity } from "~/common";

/** Starts a Raindrop sync from the Library view. Only shown when Raindrop is connected. */
export default function RaindropSyncButton() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: status } = useRaindropStatusQuery();
  const syncRaindrop = useSyncRaindropMutation({
    onSuccess: () => {
      showToast({
        message: localize("com_ui_raindrop_sync_started"),
        severity: NotificationSeverity.SUCCESS,
      });
    },
    onError: () => {
      showToast({
        message: localize("com_ui_raindrop_sync_failed"),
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
      onClick={() => syncRaindrop.mutate({})}
      disabled={syncRaindrop.isLoading}
    >
      <RefreshCw className="mr-2 h-4 w-4" />
      {localize("com_ui_raindrop_sync_now")}
    </Button>
  );
}
