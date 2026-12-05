import { useState, useCallback } from "react";
import { logger } from "@/lib/logger";
import { HardDrive, RefreshCw, Loader2, Files, Folder, Trash2, RotateCcw, Radio } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useFileStore } from "@/stores/fileStore";
import { useUIStore, type SyncIntervalMs } from "@/stores/uiStore";
import { loadIndexOutcome } from "@/lib/storage/metadataStore";
import { readLastSync, runSyncTickOnce, useSyncStatus } from "@/lib/sync/remoteSync";
import { retryIndexDiscovery } from "@/lib/telegram/bootstrap";
import { getStorageChannelId } from "@/lib/telegram/channelManager";
import { useRecoveryStore } from "@/stores/recoveryStore";
import { getSecret, VAULT_KEY_CHANNEL_ID, channelIdKey } from "@/lib/secure/vault";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";
import { OptionMenu } from "@/components/ui/option-menu";
import { getErrorMessage } from "@/lib/utils";
import { toast } from "sonner";

function formatBytes(bytes: number, byteUnit: string): string {
  if (!bytes || !isFinite(bytes) || bytes <= 0) return `0 ${byteUnit}`;
  const k = 1024;
  const sizes = [byteUnit, "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  const value = parseFloat((bytes / Math.pow(k, i)).toFixed(2));
  return `${value} ${sizes[i]}`;
}

function safeSize(raw: unknown): number {
  if (raw == null) return 0;
  const n = Number(raw);
  return isFinite(n) && n >= 0 ? n : 0;
}

export default function StorageSection() {
  const { t } = useTranslation("settings");
  const files = useFileStore((state) => state.files);
  const setFiles = useFileStore((state) => state.setFiles);
  const indexQueueState = useFileStore((state) => state.indexQueueState);
  const indexQueueRetryInSec = useFileStore(
    (state) => state.indexQueueRetryInSec
  );
  const phoneNumber = useAuthStore((state) => state.phoneNumber);
  const syncBusy = useSyncStatus((state) => state.busy && state.account === phoneNumber);
  const syncIntervalMs = useUIStore((state) => state.syncIntervalMs);
  const setSyncIntervalMs = useUIStore((state) => state.setSyncIntervalMs);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const openRecovery = useRecoveryStore((s) => s.openFor);

  const activeFiles = files.filter((f) => !f.trashed && f.mime !== "inode/directory");
  const activeFolders = files.filter((f) => !f.trashed && f.mime === "inode/directory");
  const trashedItems = files.filter((f) => f.trashed);

  const totalSizeBytes = activeFiles.reduce((acc, f) => acc + safeSize(f.size), 0);
  const formattedSize = formatBytes(totalSizeBytes, t("storage.units.bytes"));

  const handleRecalculate = useCallback(async () => {
    setIsRefreshing(true);
    try {
      let channelId: string | null = null;
      if (phoneNumber) {
        channelId = await getSecret(channelIdKey(phoneNumber));
      }
      if (!channelId) {
        channelId = await getSecret(VAULT_KEY_CHANNEL_ID);
      }
      if (!channelId) {
        toast.error(t("storage.toasts.channelNotInitialised"));
        return;
      }
      const outcome = await loadIndexOutcome(channelId);
      if (outcome.status !== "ready") {
        retryIndexDiscovery(channelId);
        toast.error(t("storage.toasts.indexIncomplete"));
        return;
      }
      let freshFiles = outcome.files;
      try {
        const { syncOfflineStatusWithDisk } = await import("@/lib/storage/offlineStorage");
        freshFiles = await syncOfflineStatusWithDisk(freshFiles);
      } catch (err) {
        logger.warn("[StorageSection] Failed to sync offline status with disk:", err);
      }
      setFiles(freshFiles);
      toast.success(t("storage.toasts.refreshed"));
    } catch (err: unknown) {
      logger.error("[StorageSection] Recalculate failed:", err);
      toast.error(getErrorMessage(err, t("storage.toasts.refreshFailed")));
    } finally {
      setIsRefreshing(false);
    }
  }, [setFiles, phoneNumber, t]);

  const handleOpenRecovery = useCallback(async () => {
    let channelId: string | null = null;
    if (phoneNumber) {
      channelId = await getSecret(channelIdKey(phoneNumber));
    }
    if (!channelId) {
      channelId = await getSecret(VAULT_KEY_CHANNEL_ID);
    }
    if (!channelId) {
      toast.error(t("storage.toasts.channelNotInitialised"));
      return;
    }
    openRecovery(channelId);
  }, [openRecovery, phoneNumber, t]);

  const handleSyncNow = useCallback(async () => {
    const auth = useAuthStore.getState();
    if (!auth.isAuthenticated || auth.phoneNumber !== phoneNumber) return;
    const isCurrentSession = () => {
      const current = useAuthStore.getState();
      return current.isAuthenticated && current.phoneNumber === phoneNumber && current.sessionString === auth.sessionString;
    };
    setIsSyncingNow(true);
    try {
      const channelId = await getStorageChannelId(phoneNumber);
      if (!isCurrentSession()) return;
      if (!channelId) {
        toast.error(t("storage.toasts.channelNotInitialised"));
        return;
      }
      const before = useSyncStatus.getState();
      const lastSuccess = Math.max(readLastSync(phoneNumber), before.account === phoneNumber ? before.lastSuccess : 0);
      const changed = await runSyncTickOnce(channelId);
      if (!isCurrentSession()) return;
      const after = useSyncStatus.getState();
      // FIX: A skipped tick also returns false, so check whether it actually completed.
      if (changed) toast.success(t("storage.sync.syncedChanges"));
      else if (after.account === phoneNumber && after.lastSuccess > lastSuccess) {
        toast.info(t("storage.sync.upToDate"));
      } else toast.info(t("account.profile.syncDeferred"));
    } catch (err: unknown) {
      if (!isCurrentSession()) return;
      logger.error("[StorageSection] Manual sync failed:", err);
      toast.error(
        err instanceof Error
          ? err.message
          : t("storage.toasts.refreshFailed"),
      );
    } finally {
      setIsSyncingNow(false);
    }
  }, [phoneNumber, t]);

  const busy = isRefreshing || isSyncingNow;
  const stats = [
    { icon: Files, label: t("storage.compact.files"), count: activeFiles.length, color: "text-blue-600 dark:text-blue-400" },
    { icon: Folder, label: t("storage.compact.folders"), count: activeFolders.length, color: "text-amber-600 dark:text-amber-400" },
    { icon: Trash2, label: t("storage.compact.trash"), count: trashedItems.length, color: "text-rose-600 dark:text-rose-400" },
  ];
  // FIX: Match the intervals supported by the store and Telegram account settings.
  const intervals: {value: SyncIntervalMs; label: string}[] = [
    {value: 300000, label: t("storage.sync.every5m")},
    {value: 600000, label: t("account.profile.minutes", { count: 10 })},
    {value: 1800000, label: t("account.profile.minutes", { count: 30 })},
    {value: 0, label: t("storage.sync.manual")},
  ];
  return (
    <div className="max-w-2xl space-y-3 select-none">
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">{t("storage.compact.cloudScope")}</p>
      <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center gap-3">
          <div className="size-11 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0"><HardDrive className="size-5"/></div>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">{t("storage.compact.used")}</p>
            <p className="text-2xl font-semibold tracking-tight tabular-nums">{isRefreshing ? <span className="inline-flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin"/>{t("storage.calculating")}</span> : formattedSize}</p>
          </div>
          <Button variant="ghost" size="icon" disabled={busy} onClick={handleRecalculate} aria-label={t("storage.recalculate")} title={t("storage.recalculate")} className="shrink-0"><RefreshCw className={isRefreshing?"size-5 animate-spin":"size-5"}/></Button>
        </div>
        <div className="grid grid-cols-3 divide-x divide-border rounded-xl bg-muted/60 py-3">
          {stats.map(stat => <div key={stat.label} className="flex min-w-0 flex-col items-center gap-1 px-1 text-center">
            <stat.icon className={`size-4 ${stat.color}`}/>
            <span className="text-lg font-semibold leading-tight tabular-nums">{isRefreshing ? "…" : stat.count}</span>
            <span className="text-xs text-muted-foreground">{stat.label}</span>
          </div>)}
        </div>
        <Button variant="outline" size="sm" disabled={busy} onClick={handleOpenRecovery} className="w-full rounded-xl min-h-10 gap-2"><RotateCcw className="size-4"/>{t("storage.compact.recover")}</Button>
        {(indexQueueState === "saving" || (indexQueueState === "retrying" && indexQueueRetryInSec > 0)) && (
          <p role="status" aria-live="polite" className="text-xs text-muted-foreground">{indexQueueState === "retrying" ? t("storage.indexSave.retrying", {seconds:indexQueueRetryInSec}) : t("storage.indexSave.saving")}</p>
        )}
      </section>
      <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="size-9 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0"><Radio className="size-4"/></div>
            <h3 className="font-semibold text-sm">{t("storage.compact.sync")}</h3>
          </div>
          <Button variant="outline" size="sm" disabled={busy || syncBusy} onClick={handleSyncNow} className="rounded-xl min-h-9 gap-1.5 shrink-0">
            <RefreshCw className={isSyncingNow?"size-4 animate-spin":"size-4"}/>{t("storage.sync.syncNow")}
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <span className="text-sm text-muted-foreground">{t("storage.compact.interval")}</span>
          <OptionMenu label={t("storage.sync.title")} value={String(syncIntervalMs)} options={intervals.map(o=>({value:String(o.value),label:o.label}))} onChange={v=>{const option=intervals.find(o=>String(o.value)===v);if(option)setSyncIntervalMs(option.value);}} className="max-w-[60%]"/>
        </div>
      </section>
      <p className="px-2 text-xs text-muted-foreground text-center">{t("storage.compact.limit")}</p>
    </div>
  );
}
