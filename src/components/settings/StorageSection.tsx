import { useState, useCallback,useMemo } from "react";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { ScopedSmartTools } from "./SmartToolsSection";
import {useFolderPrivacy} from "@/lib/secure/folderPrivacy";
import {useAppLockStore} from "@/stores/appLockStore";
import {fileStats} from "@/lib/smart/fileManagement";
import { logger } from "@/lib/logger";
import { HardDrive, RefreshCw, Loader2, Files, Folder, Trash2, RotateCcw, Radio } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useFileStore } from "@/stores/fileStore";
import { useUIStore, type SyncIntervalMs } from "@/stores/uiStore";
import { readLastSync, runSyncTickOnce, useSyncStatus } from "@/lib/sync/remoteSync";
import { getStorageChannelId } from "@/lib/telegram/channelManager";
import { useRecoveryStore } from "@/stores/recoveryStore";
import { getSecret, VAULT_KEY_CHANNEL_ID, channelIdKey } from "@/lib/secure/vault";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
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
  const { t,i18n } = useTranslation("settings");
  const files = useFileStore((state) => state.files);
  const privacy=useFolderPrivacy(),locked=useAppLockStore(s=>s.isLocked);
  const indexQueueState = useFileStore((state) => state.indexQueueState);
  const indexQueueRetryInSec = useFileStore(
    (state) => state.indexQueueRetryInSec
  );
  const phoneNumber = useAuthStore((state) => state.phoneNumber);
  const syncBusy = useSyncStatus((state) => state.busy && state.account === phoneNumber);
  const syncStatus=useSyncStatus();
  const lastAutoSyncMs=useUIStore(s=>s.lastAutoSyncMs);
  const lastSync=syncStatus.account===phoneNumber?syncStatus.lastSuccess:readLastSync(phoneNumber);
  const syncIntervalMs = useUIStore((state) => state.syncIntervalMs);
  const setSyncIntervalMs = useUIStore((state) => state.setSyncIntervalMs);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const openRecovery = useRecoveryStore((s) => s.openFor);

  const detail=useMemo(()=>fileStats(locked||privacy.error||privacy.account!==phoneNumber?[]:files,privacy.roots),[files,privacy,locked,phoneNumber]);
  const activeFiles = files.filter((f) => !f.trashed && f.mime !== "inode/directory");
  const activeFolders = files.filter((f) => !f.trashed && f.mime === "inode/directory");
  const trashedItems = files.filter((f) => f.trashed);

  const totalSizeBytes = activeFiles.reduce((acc, f) => acc + safeSize(f.size), 0);
  const formattedSize = formatBytes(totalSizeBytes, t("storage.units.bytes"));

  const handleRecalculate = useCallback(async () => {
    const session=useAuthStore.getState().sessionString;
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
      // Refresh through the serialized revision-aware sync engine; never replace
      // local files directly while uploads or unsaved mutations are pending.
      if(useAuthStore.getState().phoneNumber!==phoneNumber||useAuthStore.getState().sessionString!==session)return;
      const before=readLastSync(phoneNumber);
      const changed=await runSyncTickOnce(channelId);
      if(useAuthStore.getState().phoneNumber!==phoneNumber||useAuthStore.getState().sessionString!==session)return;
      if(!changed&&readLastSync(phoneNumber)<=before){toast.info(t("account.profile.syncDeferred"));return;}
      toast.success(t("storage.toasts.refreshed"));
    } catch (err: unknown) {
      logger.error("[StorageSection] Recalculate failed:", err);
      toast.error(getErrorMessage(err, t("storage.toasts.refreshFailed")));
    } finally {
      setIsRefreshing(false);
    }
  }, [phoneNumber, t]);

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
          <Button variant="ghost" size="icon" disabled={busy||syncBusy} onClick={handleRecalculate} aria-label={t("storage.recalculate")} title={t("storage.recalculate")} className="shrink-0"><RefreshCw className={isRefreshing?"size-5 animate-spin":"size-5"}/></Button>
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
          <button type="button" role="switch" aria-label={t("account.profile.autoSync")} aria-checked={syncIntervalMs!==0} disabled={busy} onClick={()=>setSyncIntervalMs(syncIntervalMs===0?lastAutoSyncMs:0)} className={cn("relative w-12 h-7 rounded-full shrink-0",syncIntervalMs!==0?"bg-emerald-500":"bg-muted-foreground/40")}><span className={cn("absolute top-1 left-1 size-5 bg-white rounded-full shadow-sm transition-transform",syncIntervalMs!==0&&"translate-x-5")}/></button>
        </div>
        {syncIntervalMs!==0?<div className="border-t border-border pt-3 space-y-2"><p className="text-xs text-muted-foreground">{t("account.profile.cycle")}</p><div role="group" aria-label={t("account.profile.cycle")} className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">{intervals.map(o=><button key={o.value} type="button" aria-pressed={syncIntervalMs===o.value} onClick={()=>setSyncIntervalMs(o.value)} className={cn("h-[50px] min-w-0 text-center rounded-lg text-xs font-medium",syncIntervalMs===o.value?"bg-background shadow-sm text-primary":"text-muted-foreground")}>{o.label}</button>)}</div></div>:<Button type="button" variant="outline" disabled={busy||syncBusy} onClick={handleSyncNow} className="w-full min-h-11 rounded-xl"><RefreshCw className={isSyncingNow?"size-4 animate-spin":"size-4"}/>{t("storage.sync.syncNow")}</Button>}
        <div className="border-t border-border pt-3 flex flex-wrap justify-between gap-2 text-xs"><span className="text-muted-foreground">{t("account.profile.lastSync")}</span><span>{lastSync?new Date(lastSync).toLocaleString(i18n.language):t("account.profile.neverSynced")}</span></div>
        {syncBusy&&<p className="text-xs text-primary">{t("account.syncing")}</p>}
        {!syncBusy&&syncStatus.account===phoneNumber&&syncStatus.error&&<p className="text-xs text-destructive">{t("account.toasts.syncFailed")}</p>}
      </section>
      {/* FIX: Keep the storage breakdown collapsed below the primary controls. */}
      {!locked&&!privacy.error&&privacy.account===phoneNumber&&<details className="rounded-2xl border border-border bg-card px-3 space-y-3">
        <summary className="min-h-11 py-3 cursor-pointer font-semibold text-sm">{i18n.language.startsWith("vi")?"Thống kê theo loại tệp":"Storage by type"}</summary>
        {Object.entries(detail.categories).map(([kind,v],i)=><div key={kind} className="space-y-1"><div className="flex justify-between gap-2 text-xs"><span>{i18n.language.startsWith("vi")?["Ảnh","Nhạc","Video","Tệp nén","Tài liệu","Khác"][i]:kind} · {v.count}</span><span>{formatBytes(v.bytes,t("storage.units.bytes"))}</span></div><div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full bg-primary" style={{width:Math.min(100,100*v.bytes/Math.max(1,detail.active))+"%"}}/></div></div>)}
        <div className="border-t pt-2 space-y-1 text-xs">{[["Thùng rác","Trash",detail.trash],["Phiên bản","Versions",detail.versions],["Sao lưu","Backups",detail.backups],["Mã hóa","Encrypted",detail.encrypted]].map(([vi,en,n])=><div key={String(en)} className="flex justify-between"><span>{i18n.language.startsWith("vi")?vi:en}</span><span>{formatBytes(Number(n),t("storage.units.bytes"))}</span></div>)}</div>
        <h4 className="text-sm font-medium">{i18n.language.startsWith("vi")?"Thư mục cấp đầu":"Top-level folders"}</h4>{detail.folders.map(([name,n])=><div className="flex justify-between gap-2 text-xs" key={name}><span className="break-all">{name||"/"}</span><span className="shrink-0">{formatBytes(n,t("storage.units.bytes"))}</span></div>)}
        <p className="text-xs text-muted-foreground">{i18n.language.startsWith("vi")?"Dung lượng logic từ index; không phải bộ nhớ iPhone. Các nhóm sao lưu, phiên bản và mã hóa có thể chồng lấp. Không gồm thư mục bảo vệ.":"Logical index bytes, not device disk usage. Backup, version and encryption groups can overlap. Protected folders excluded."}</p>
      </details>}
      <p className="px-2 text-xs text-muted-foreground text-center">{t("storage.compact.limit")}</p>
      {!isTauriRuntime() && <ScopedSmartTools scope="cleanup"/>}
    </div>
  );
}
