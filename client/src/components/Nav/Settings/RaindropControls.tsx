import { useEffect, useMemo, useState } from "react";
import { dataService } from "librechat-data-provider";
import { Button, Skeleton, useToastContext } from "@librechat/client";
import { useLocalize } from "~/hooks";
import { NotificationSeverity } from "~/common";
import {
  useRaindropStatusQuery,
  useRaindropCollectionsQuery,
  useSyncRaindropMutation,
  useSetRaindropCollectionsMutation,
  useDisconnectRaindropMutation,
} from "~/data-provider";

/** Raindrop sync settings: connect, pick collections, sync now, disconnect. */
export function RaindropControls() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: status, isLoading, refetch } = useRaindropStatusQuery();
  const { data: collectionsData } = useRaindropCollectionsQuery(Boolean(status && status.connected));
  const [selected, setSelected] = useState<number[]>([]);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    if (status) {
      setSelected(status.collectionIds || []);
    }
  }, [status]);

  const syncRaindrop = useSyncRaindropMutation({
    onSuccess: () => {
      showToast({
        message: localize("com_ui_raindrop_sync_started"),
        severity: NotificationSeverity.SUCCESS,
      });
      refetch();
    },
    onError: () => {
      showToast({
        message: localize("com_ui_raindrop_sync_failed"),
        severity: NotificationSeverity.ERROR,
      });
    },
  });

  const saveCollections = useSetRaindropCollectionsMutation({
    onSuccess: () => {
      showToast({
        message: localize("com_ui_raindrop_collections_saved"),
        severity: NotificationSeverity.SUCCESS,
      });
      refetch();
    },
    onError: () => {
      showToast({
        message: localize("com_ui_raindrop_collections_save_failed"),
        severity: NotificationSeverity.ERROR,
      });
    },
  });

  const disconnect = useDisconnectRaindropMutation({
    onSuccess: (data) => {
      const deleted = (data as unknown as { deleted?: boolean } | null | undefined)?.deleted;
      if (deleted === false) {
        showToast({
          message: localize("com_ui_raindrop_disconnect_failed"),
          severity: NotificationSeverity.ERROR,
        });
      } else {
        showToast({
          message: localize("com_ui_raindrop_disconnected"),
          severity: NotificationSeverity.SUCCESS,
        });
      }
      setSelected([]);
      setConfirmingDisconnect(false);
      refetch();
    },
    onError: () => {
      showToast({
        message: localize("com_ui_raindrop_disconnect_failed"),
        severity: NotificationSeverity.ERROR,
      });
    },
  });

  const handleConnect = async () => {
    setConnecting(true);
    try {
      const { authorizeUrl } = await dataService.getRaindropConnect();
      window.location.href = authorizeUrl;
    } catch {
      showToast({
        message: localize("com_ui_raindrop_connect_failed"),
        severity: NotificationSeverity.ERROR,
      });
      setConnecting(false);
    }
  };

  const toggleCollection = (id: number) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // FIX (raindrop-20261119c): these hooks must run on every render, before any
  // early return below. They used to sit after the isLoading / !status /
  // !status.connected returns, so a render that started loading/disconnected
  // ran fewer hooks than the first connected render, and React threw
  // minified error #310 ("Rendered more hooks than during the previous render").
  const collections = collectionsData ? collectionsData.items : [];
  // Nested collections arrive flat with parentId (null for roots). Build the
  // tree so nested collections are visible and selectable, indented under
  // their parent with an expand/collapse control.
  const collectionById = useMemo(() => new Map(collections.map((c) => [c.id, c])), [collections]);
  const childrenByParent = useMemo(() => {
    const map = new Map<number | null, typeof collections>();
    for (const c of collections) {
      const parentId = c.parentId ?? null;
      const list = map.get(parentId) ?? [];
      list.push(c);
      map.set(parentId, list);
    }
    return map;
  }, [collections]);
  const rootCollections = useMemo(
    () => collections.filter((c) => c.parentId == null || !collectionById.has(c.parentId)),
    [collections, collectionById],
  );

  if (isLoading) {
    return <Skeleton className="h-16 w-full" />;
  }

  if (!status) {
    return null;
  }

  if (!status.connected) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-text-secondary">{localize("com_ui_raindrop_description")}</p>
        {status.tokenInvalid && (
          <p className="text-xs text-red-600">{localize("com_ui_raindrop_token_revoked")}</p>
        )}
        {!status.configured && (
          <p className="text-sm text-text-secondary">{localize("com_ui_raindrop_not_configured")}</p>
        )}
        <div>
          <Button onClick={handleConnect} disabled={!status.configured || connecting}>
            {localize("com_ui_raindrop_connect")}
          </Button>
        </div>
      </div>
    );
  }

  const toggleCollapsed = (id: number) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  };
  const renderCollectionRow = (collection: (typeof collections)[number], depth: number) => {
    const children = childrenByParent.get(collection.id) ?? [];
    const isCollapsed = collapsed[collection.id] ?? false;
    return (
      <div key={collection.id}>
        <div className="flex items-center gap-1" style={{ paddingLeft: depth * 14 }}>
          {children.length > 0 ? (
            <button
              type="button"
              onClick={() => toggleCollapsed(collection.id)}
              aria-label={isCollapsed ? "Expand sub-collections" : "Collapse sub-collections"}
              className="w-4 shrink-0 text-xs text-text-secondary hover:text-text-primary"
            >
              {isCollapsed ? "▸" : "▾"}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          <label className="flex flex-1 cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(collection.id)}
              onChange={() => toggleCollection(collection.id)}
            />
            {collection.title} ({collection.count})
          </label>
        </div>
        {!isCollapsed && children.map((child) => renderCollectionRow(child, depth + 1))}
      </div>
    );
  };
  const lastSync = status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString() : null;
  const counts = status.lastSyncCounts || {};
  const capLabel = status.libraryCap === -1 ? "Unlimited" : String(status.libraryCap);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-text-secondary">{localize("com_ui_raindrop_connected")}</p>
      <p className="text-sm text-text-secondary">
        {localize("com_ui_raindrop_library_count")}: {status.libraryCount} / {capLabel}
      </p>
      {lastSync && (
        <p className="text-sm text-text-secondary">
          {localize("com_ui_raindrop_last_sync")}: {lastSync}
        </p>
      )}
      {typeof counts.imported === "number" && (
        <p className="text-sm text-text-secondary">
          {localize("com_ui_raindrop_imported")}: {counts.imported}
        </p>
      )}
      {!status.isPro && (
        <p className="text-sm text-text-secondary">{localize("com_ui_raindrop_free_cap")}</p>
      )}
      {collections.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">{localize("com_ui_raindrop_collections")}</p>
          {rootCollections.map((collection) => renderCollectionRow(collection, 0))}
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => saveCollections.mutate(selected)}
              disabled={saveCollections.isLoading}
            >
              {localize("com_ui_raindrop_save_collections")}
            </Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => syncRaindrop.mutate({})} disabled={syncRaindrop.isLoading}>
          {localize("com_ui_raindrop_sync_now")}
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
            ? localize("com_ui_raindrop_disconnect_confirm_again")
            : localize("com_ui_raindrop_disconnect")}
        </Button>
      </div>
    </div>
  );
}
