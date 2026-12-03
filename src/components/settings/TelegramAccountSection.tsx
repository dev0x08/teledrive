import { useState, useEffect } from "react";
import { logger } from "@/lib/logger";
import { useTranslation } from "react-i18next";
import {
  Smartphone,
  Database,
  RefreshCw,
  Copy,
  Check,
  Info,
  ChevronDown,
  ChevronRight,
  Loader2,
  LogOut,
} from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import {
  deleteSecret,
  getSecret,
  VAULT_KEY_SESSION,
  VAULT_KEY_CHANNEL_ID,
  channelIdKey,
} from "@/lib/secure/vault";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";

export default function TelegramAccountSection() {
  const { t } = useTranslation("settings");
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const phoneNumber = useAuthStore((state) => state.phoneNumber);
  const logout = useAuthStore((state) => state.logout);

  const [channelId, setChannelId] = useState<string | null>(null);
  const [channelName, setChannelName] = useState<string | null>(null);
  const [channelLoading, setChannelLoading] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const handleCopyChannelId = async () => {
    if (!channelId) return;
    try {
      await navigator.clipboard.writeText(channelId);
      setCopiedId(true);
      toast.success(t("account.toasts.channelIdCopied"));
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      toast.error(t("account.compact.copyFailed"));
    }
  };

  const handleSyncNow = async () => {
    if (!channelId || isSyncing) return;
    setIsSyncing(true);
    try {
      const { runSyncTickOnce } = await import("@/lib/sync/remoteSync");
      const changed = await runSyncTickOnce(channelId);
      if (changed) {
        toast.success(t("account.toasts.syncSuccess"));
      } else {
        toast.info(t("account.toasts.alreadyUpToDate"));
      }
    } catch (err: any) {
      toast.error(err?.message || t("account.toasts.syncFailed"));
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    let alive = true;
    setChannelId(null);
    setChannelName(null);
    setAdvanced(false);
    setIsDialogOpen(false);
    setLogoutOpen(false);
    setChannelLoading(Boolean(isAuthenticated && phoneNumber));
    async function loadChannel() {
      if (!phoneNumber) return;
      try {
        const saved = await getSecret(channelIdKey(phoneNumber)) || await getSecret(VAULT_KEY_CHANNEL_ID);
        if (!alive || useAuthStore.getState().phoneNumber !== phoneNumber) return;
        setChannelId(saved || null);
        if (!saved) return;
        // Resolve the actual title; never label a custom channel "TeleDrive Storage".
        const { getClient } = await import("@/lib/telegram/client");
        const { canonicalChannelId } = await import("@/lib/telegram/peerId");
        const entity = await getClient().getEntity(canonicalChannelId(saved));
        if (alive && useAuthStore.getState().phoneNumber === phoneNumber && "title" in entity && typeof entity.title === "string") {
          setChannelName(entity.title);
        }
      } catch (err) {
        logger.warn("Unable to load storage channel details:", err);
      } finally {
        if (alive) setChannelLoading(false);
      }
    }
    if (isAuthenticated && phoneNumber) void loadChannel();
    return () => { alive = false; };
  }, [isAuthenticated, phoneNumber]);

  const handleDisconnect = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      // Push any queued index state before the client is destroyed.
      const { flushAllQueues } = await import("@/lib/storage/indexQueue");
      const flushResults = await flushAllQueues();
      const flushFailed = flushResults.filter((r) => r.status === "failed");
      if (flushFailed.length > 0) {
        logger.error("Index flush failed on logout:", flushFailed);
      }

      const { logoutTelegram } = await import("@/lib/telegram/logout");
      await logoutTelegram();

      await invoke("clear_session_only").catch((e: any) =>
        logger.warn("clear_session_only failed:", e)
      );

      await deleteSecret(VAULT_KEY_SESSION).catch(() => {});

      logout({ preserveCache: flushFailed.length > 0 });
      const { stopIndexRetries } = await import("@/lib/telegram/bootstrap");
      stopIndexRetries();
      const { useFileStore } = await import("@/stores/fileStore");
      useFileStore.setState({
        files: [],
        selectedIds: [],
        selectedIdsSet: new Set(),
        currentFolder: "/",
        bootstrapComplete: false,
        indexLoadState: "loading",
        indexLoadError: null,
      });

      toast.success(t("account.toasts.disconnected"));
      setLogoutOpen(false);
      navigate("/auth", { replace: true });
    } catch (err) {
      logger.error("Failed to disconnect:", err);
      toast.error(t("account.toasts.disconnectFailed"));
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <div className="space-y-4 select-none max-w-xl mx-auto">
      {!isAuthenticated ? (
        <section className="rounded-2xl border border-border/60 bg-card p-5 text-center space-y-3">
          <div className="size-12 mx-auto rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-300 flex items-center justify-center"><Smartphone className="size-6"/></div>
          <h3 className="font-semibold text-foreground">{t("account.notConnected.title")}</h3>
          <p className="text-sm text-muted-foreground">{t("account.compact.connectHint")}</p>
          <Button type="button" className="w-full min-h-11 rounded-xl bg-[#1677ed] text-white hover:bg-[#1066d4]" onClick={() => navigate("/auth")}>{t("account.notConnected.connect")}</Button>
        </section>
      ) : (
        <>
          <section className="rounded-2xl border border-border/60 bg-card overflow-hidden">
            <div className="flex items-center gap-3 p-3.5">
              <div className="size-11 rounded-2xl bg-sky-500/10 text-[#1677ed] dark:text-sky-300 flex items-center justify-center shrink-0"><Smartphone className="size-5"/></div>
              <div className="min-w-0 flex-1">
                <p className="text-base font-semibold text-foreground break-all">{phoneNumber}</p>
                <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 mt-0.5"><span className="size-1.5 rounded-full bg-emerald-500 shrink-0"/>{t("account.compact.connected")}</p>
              </div>
            </div>
          </section>

          <div className="space-y-1.5">
            <h3 className="px-1 text-xs font-medium text-muted-foreground uppercase tracking-wide">{t("account.compact.storage")}</h3>
            <section className="rounded-2xl border border-border/60 bg-card overflow-hidden divide-y divide-border/60">
              <div className="flex items-center gap-3 px-3.5 py-3">
                <div className="size-9 rounded-xl bg-blue-500/10 text-[#1677ed] dark:text-sky-300 flex items-center justify-center shrink-0"><Database className="size-5"/></div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground truncate" title={channelName || undefined}>{channelName || (channelId ? t("account.compact.linkedChannel") : channelLoading ? t("account.channel.loading") : t("account.compact.noChannel"))}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t("account.compact.storageHint")}</p>
                </div>
                {channelId && <Check className="size-4 text-emerald-500 shrink-0" aria-hidden="true"/>}
              </div>
              <button type="button" disabled={!channelId || isSyncing || isResetting} onClick={handleSyncNow} className="flex w-full items-center gap-3 min-h-12 px-3.5 py-2 text-left hover:bg-muted/40 disabled:opacity-50">
                <RefreshCw className={cn("size-4 text-[#1677ed] dark:text-sky-300 shrink-0", isSyncing && "animate-spin")}/>
                <span className="flex-1 text-sm font-medium text-foreground">{t(isSyncing ? "account.syncing" : "account.syncNow")}</span>
                {isSyncing ? <Loader2 className="size-4 animate-spin text-muted-foreground"/> : <ChevronRight className="size-4 text-muted-foreground"/>}
              </button>
              <button type="button" aria-expanded={advanced} aria-controls="telegram-storage-advanced" onClick={() => setAdvanced(v => !v)} className="flex w-full items-center gap-3 min-h-12 px-3.5 py-2 text-left hover:bg-muted/40">
                <Info className="size-4 text-muted-foreground shrink-0"/>
                <span className="flex-1 text-sm font-medium text-foreground">{t("account.compact.advanced")}</span>
                <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", advanced && "rotate-180")}/>
              </button>
              {advanced && <div id="telegram-storage-advanced" className="px-3.5 py-3 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1"><p className="text-xs text-muted-foreground">{t("account.channel.id")}</p><p className="text-sm font-mono break-all text-foreground mt-0.5">{channelId || "—"}</p></div>
                  {channelId && <button type="button" onClick={handleCopyChannelId} className="size-11 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-muted" aria-label={t("account.channel.copyId")}>{copiedId ? <Check className="size-4 text-emerald-500"/> : <Copy className="size-4"/>}</button>}
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">{t("account.compact.keepChannel")}</p>
                <Button type="button" variant="outline" disabled={isSyncing || isResetting} className="w-full min-h-11 rounded-xl text-sm" onClick={() => setIsDialogOpen(true)}>{t("account.compact.relink")}</Button>
              </div>}
            </section>
            <p className="px-1 text-xs leading-relaxed text-muted-foreground">{t("account.compact.explanation")}</p>
          </div>

          <section className="rounded-2xl border border-border/60 bg-card overflow-hidden">
            <button type="button" disabled={isLoggingOut || isResetting || isSyncing} onClick={() => setLogoutOpen(true)} className="w-full flex items-center gap-3 min-h-12 px-3.5 py-3 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-500/5 disabled:opacity-50">
              <LogOut className="size-5 shrink-0"/><span className="flex-1 text-sm font-medium">{t("account.compact.logout")}</span><ChevronRight className="size-4 opacity-60"/>
            </button>
          </section>
        </>
      )}

      <Dialog open={logoutOpen} onOpenChange={(open) => { if (!isLoggingOut) setLogoutOpen(open); }}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-2xl p-4" showCloseButton={!isLoggingOut} onEscapeKeyDown={(event) => { if (isLoggingOut) event.preventDefault(); }} onPointerDownOutside={(event) => { if (isLoggingOut) event.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle>{t("account.compact.logout")}</DialogTitle>
            <DialogDescription>{t("logout.description")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="!grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" className="min-h-11 rounded-xl" autoFocus disabled={isLoggingOut} onClick={() => setLogoutOpen(false)}>{t("logout.cancel")}</Button>
            <Button type="button" variant="destructive" className="min-h-11 rounded-xl" disabled={isLoggingOut} onClick={handleDisconnect}>{t(isLoggingOut ? "logout.loggingOut" : "account.compact.logout")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Change storage channel dialog */}
      <Dialog open={isDialogOpen} onOpenChange={open => { if (!isResetting) setIsDialogOpen(open); }}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-2xl p-4" showCloseButton={!isResetting}>
          <DialogHeader>
            <DialogTitle className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
              {t("account.compact.relink")}
            </DialogTitle>
            <DialogDescription className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
              {t("account.compact.relinkDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-xs text-amber-800 dark:text-amber-300 leading-relaxed font-medium">
            {t("account.compact.relinkWarning")}
          </div>
          <DialogFooter className="!grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              className="rounded-xl text-xs font-medium border-slate-300 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.06]"
              disabled={isResetting}
              onClick={() => setIsDialogOpen(false)}
            >
              {t("account.switchDialog.cancel")}
            </Button>
            <Button
              className="rounded-xl bg-primary hover:bg-primary/85 text-primary-foreground dark:bg-blue-600 dark:hover:bg-blue-500 font-medium text-xs cursor-pointer border-0 shadow-sm"
              disabled={isResetting || isSyncing || !phoneNumber}
              onClick={async () => {
                if (!phoneNumber || isResetting || useAuthStore.getState().phoneNumber !== phoneNumber) return;
                setIsResetting(true);
                try {
                  // Clear local link only; never delete Telegram messages or channels.
                  const legacy = await getSecret(VAULT_KEY_CHANNEL_ID);
                  if (useAuthStore.getState().phoneNumber !== phoneNumber) return;
                  if (legacy && legacy === channelId) await deleteSecret(VAULT_KEY_CHANNEL_ID);
                  await deleteSecret(channelIdKey(phoneNumber));
                  setIsDialogOpen(false);
                  // Keep displaying the still-active channel until the app restarts.
                  toast.success(t("account.toasts.channelReset"));
                } catch (err) {
                  logger.error("Failed to reset storage channel:", err);
                  toast.error(t("account.toasts.channelResetFailed"));
                } finally {
                  setIsResetting(false);
                }
              }}
            >
              {t("account.switchDialog.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
