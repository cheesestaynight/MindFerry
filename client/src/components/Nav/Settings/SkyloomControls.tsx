import { useState } from 'react';
import { Button, Input, Skeleton, useToastContext } from '@librechat/client';
import {
  useSkyloomStatusQuery,
  useSyncSkyloomMutation,
  useConnectSkyloomMutation,
  useDisconnectSkyloomMutation,
} from '~/data-provider';
import { NotificationSeverity } from '~/common';
import { useLocalize } from '~/hooks';

/** Skyloom sync settings: connect with the server URL + web credentials, sync now, disconnect. */
export function SkyloomControls() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: status, isLoading, refetch } = useSkyloomStatusQuery();
  const [skyloomUrl, setSkyloomUrl] = useState('');
  const [skyloomUser, setSkyloomUser] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  const syncSkyloom = useSyncSkyloomMutation({
    onSuccess: () => {
      showToast({
        message: localize('com_ui_skyloom_sync_started'),
        severity: NotificationSeverity.SUCCESS,
      });
      refetch();
    },
    onError: () => {
      showToast({
        message: localize('com_ui_skyloom_sync_failed'),
        severity: NotificationSeverity.ERROR,
      });
    },
  });

  const connect = useConnectSkyloomMutation({
    onSuccess: () => {
      showToast({
        message: localize('com_ui_skyloom_connected'),
        severity: NotificationSeverity.SUCCESS,
      });
      setPassword('');
      refetch();
    },
    onError: () => {
      showToast({
        message: localize('com_ui_skyloom_connect_failed'),
        severity: NotificationSeverity.ERROR,
      });
    },
  });

  const disconnect = useDisconnectSkyloomMutation({
    onSuccess: (data) => {
      const deleted = (data as unknown as { deleted?: boolean } | null | undefined)?.deleted;
      if (deleted === false) {
        showToast({
          message: localize('com_ui_skyloom_disconnect_failed'),
          severity: NotificationSeverity.ERROR,
        });
      } else {
        showToast({
          message: localize('com_ui_skyloom_disconnected'),
          severity: NotificationSeverity.SUCCESS,
        });
      }
      setConfirmingDisconnect(false);
      refetch();
    },
    onError: () => {
      showToast({
        message: localize('com_ui_skyloom_disconnect_failed'),
        severity: NotificationSeverity.ERROR,
      });
    },
  });

  if (isLoading) {
    return <Skeleton className="h-16 w-full" />;
  }

  if (!status) {
    return null;
  }

  if (!status.connected) {
    const canConnect = skyloomUrl.trim().length > 0 && password.length > 0;
    return (
      <div className="flex flex-col gap-3">
        <p className="text-text-secondary text-sm">{localize('com_ui_skyloom_description')}</p>
        {status.authInvalid && (
          <p className="text-status-error-strong text-xs">
            {localize('com_ui_skyloom_auth_failed')}
          </p>
        )}
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_ui_skyloom_server_url')}
          <Input
            type="text"
            value={skyloomUrl}
            onChange={(event) => setSkyloomUrl(event.target.value)}
            placeholder="https://skyloom.example.com"
            autoComplete="off"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_ui_skyloom_username')}
          <Input
            type="text"
            value={skyloomUser}
            onChange={(event) => setSkyloomUser(event.target.value)}
            placeholder="admin"
            autoComplete="off"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_ui_skyloom_password')}
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="off"
          />
        </label>
        <div>
          <Button
            onClick={() =>
              connect.mutate({
                skyloomUrl: skyloomUrl.trim(),
                skyloomUser: skyloomUser.trim() || 'admin',
                password,
              })
            }
            disabled={!canConnect || connect.isLoading}
          >
            {localize('com_ui_skyloom_connect')}
          </Button>
        </div>
      </div>
    );
  }

  const lastSync = status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString() : null;
  const counts = status.lastSyncCounts || {};
  const capLabel = status.libraryCap === -1 ? 'Unlimited' : String(status.libraryCap);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-secondary text-sm">
        {localize('com_ui_skyloom_connected_to', { 0: status.skyloomUrl || '' })}
      </p>
      <p className="text-text-secondary text-sm">
        {localize('com_ui_skyloom_library_count')}: {status.libraryCount} / {capLabel}
      </p>
      {lastSync && (
        <p className="text-text-secondary text-sm">
          {localize('com_ui_skyloom_last_sync')}: {lastSync}
        </p>
      )}
      {typeof counts.imported === 'number' && (
        <p className="text-text-secondary text-sm">
          {localize('com_ui_skyloom_imported')}: {counts.imported}
        </p>
      )}
      {!status.isPro && (
        <p className="text-text-secondary text-sm">{localize('com_ui_skyloom_free_cap')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => syncSkyloom.mutate({})} disabled={syncSkyloom.isLoading}>
          {localize('com_ui_skyloom_sync_now')}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            if (!confirmingDisconnect) {
              setConfirmingDisconnect(true);
              return;
            }
            setConfirmingDisconnect(false);
            disconnect.mutate();
          }}
          disabled={disconnect.isLoading}
        >
          {confirmingDisconnect
            ? localize('com_ui_skyloom_disconnect_confirm_again')
            : localize('com_ui_skyloom_disconnect')}
        </Button>
      </div>
    </div>
  );
}
