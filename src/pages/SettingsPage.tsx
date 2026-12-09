import { TerminalMark } from "@/components/layout/TerminalMark";
import SmartToolsSection, { OfflineSyncSection } from "@/components/settings/SmartToolsSection";
import LibraryBackupSection from "@/components/settings/LibraryBackupSection";
import SecurityHistorySection from "@/components/settings/SecurityHistorySection";
import { useState } from "react";
import { logger } from "@/lib/logger";
import { LogOut } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, Smartphone, HardDrive, Database, Info, Shield, Lock, RefreshCw, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import TelegramAccountSection from "@/components/settings/TelegramAccountSection";
import StorageSection from "@/components/settings/StorageSection";
import CacheSection from "@/components/settings/CacheSection";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import BackupSection from "@/components/settings/BackupSection";
import PrivateVaultSection from "@/components/settings/PrivateVaultSection";
import SettingsSecuritySection from "@/components/settings/SettingsSecuritySection";
import AboutSection from "@/components/settings/AboutSection";
import RecoveryDialog from "@/components/settings/RecoveryDialog";

export default function SettingsPage() {
  const { t } = useTranslation("settings");
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  // FIX: Keep Telegram first and group settings with related actions.
  const groups = [
    { id: "account", label: t("nav.account"), icon: Smartphone, component: TelegramAccountSection },
    {
      id: "sync", label: t("nav.sync"), icon: RefreshCw,
      children: [
        { id: "backup", label: t("nav.backup"), icon: Shield, component: BackupSection },
        ...(isTauriRuntime() ? [{ id: "offlineSync", label: t("nav.offlineSync"), icon: RefreshCw, component: OfflineSyncSection }] : []),
        { id: "libraryBackup", label: t("nav.librarySync"), icon: Database, component: LibraryBackupSection },
      ],
    },
    {
      id: "deviceStorage", label: t("nav.deviceStorage"), icon: HardDrive,
      children: [
        { id: "storage", label: t("nav.storage"), icon: HardDrive, component: StorageSection },
        ...(isTauriRuntime() ? [{ id: "cache", label: t("nav.cache"), icon: Database, component: CacheSection }] : []),
      ],
    },
    {
      id: "protection", label: t("nav.security"), icon: Lock,
      children: [
        { id: "security", label: t("nav.general"), icon: Lock, component: SettingsSecuritySection },
        { id: "vault", label: t("security.advanced.vaultTitle"), icon: Lock, component: PrivateVaultSection },
        { id: "history", label: t("security.advanced.securityHistory"), icon: Shield, component: SecurityHistorySection },
      ],
    },
    {
      id: "more", label: t("nav.more"), icon: Info,
      children: [
        { id: "smart", label: t("nav.smartTools"), icon: Wrench, component: SmartToolsSection },
        { id: "about", label: t("nav.about"), icon: Info, component: AboutSection },
      ],
    },
  ];

  const requested = params.get("section");
  const activeGroup = groups.find((group) => group.id === requested);
  const parent = groups.find((group) => group.children?.some((section) => section.id === requested));
  const activeSection = activeGroup ?? parent?.children?.find((section) => section.id === requested);
  const ActiveComponent = activeSection?.component;
  const rows = activeGroup?.children ?? groups;

  const selectSection = (id?: string) => {
    const next = new URLSearchParams(params);
    if (id) next.set("section", id);
    else next.delete("section");
    setParams(next, { replace: true });
  };

  // Logout state
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      // Step 0: Push any queued index state while the client is still alive.
      // A failed flush keeps the queue/stuck state for a later retry.
      const { flushAllQueues } = await import("@/lib/storage/indexQueue");
      const flushResults = await flushAllQueues();
      const flushFailed = flushResults.filter((r) => r.status === "failed");
      if (flushFailed.length > 0) {
        logger.error("Index flush failed on logout:", flushFailed);
      }

      // Step 1: Log out on the server first so Telegram returns a future auth
      // token, then disconnect and destroy the GramJS client singleton.
      const { logoutTelegram } = await import("@/lib/telegram/logout");
      await logoutTelegram();

      // Step 2: Clear the Rust session file — but KEEP the phone number.
      //
      // We call `clear_session_only` (not `clear_session`) so the session file
      // becomes { session: null, phone: "+91..." }.
      //
      // Why keep the phone?
      //   Channel IDs are stored in the vault under per-phone keys:
      //     "telegram_channel_id_+918653420095"
      //     "telegram_channel_id_+14155551234"
      //   On the next login, bootstrapTeleDrive(phone) looks up THAT account's
      //   channel and finds all previously uploaded files — even if a different
      //   account was used in between.
      //
      // Why NOT delete channel IDs?
      //   They are NOT credentials. Deleting them forces a dialog search on
      //   next login where GramJS returns BigInt IDs in a different format,
      //   causing metadataStore to fail to resolve the channel → empty drive.
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("clear_session_only").catch((e: unknown) =>
        logger.warn("clear_session_only failed (non-fatal):", e)
      );

      // Step 3: Also wipe the vault's secondary session backup.
      //         Leave VAULT_KEY_PHONE and all channel ID entries intact.
      const { deleteSecret, VAULT_KEY_SESSION } = await import("@/lib/secure/vault");
      await deleteSecret(VAULT_KEY_SESSION).catch(() => {});

      // Step 4: Reset in-memory stores
      const { useAuthStore } = await import("@/stores/authStore");
      const { useFileStore } = await import("@/stores/fileStore");
      const { stopIndexRetries } = await import("@/lib/telegram/bootstrap");
      useAuthStore.getState().logout({ preserveCache: flushFailed.length > 0 });
      stopIndexRetries();
      // Reset both gates — see TelegramAccountSection.handleDisconnect.
      useFileStore.setState({
        files: [],
        selectedIds: [],
        selectedIdsSet: new Set(),
        currentFolder: "/",
        bootstrapComplete: false,
        indexLoadState: "loading",
        indexLoadError: null,
      });

      // (Backend license session removed — nothing to wipe)
    } catch (err) {
      logger.error("Logout error:", err);
    } finally {
      setIsLoggingOut(false);
      navigate("/auth", { replace: true });
    }
  };


  return (
    <div className="td-settings flex flex-col h-[100dvh] overflow-hidden select-none">
      {/* Topbar Settings Header */}
      <header className="td-topbar flex items-center gap-3 px-4 h-[calc(3.5rem+var(--safe-area-top,0px))] pt-[var(--safe-area-top,0px)] shrink-0">
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full h-10 w-10 hover:bg-accent dark:hover:bg-muted text-muted-foreground hover:text-foreground dark:hover:text-foreground cursor-pointer transition-colors"
          onClick={() => {
            if (activeSection) {
              selectSection(parent?.id);
            } else {
              navigate("/drive/my-drive");
            }
          }}
          aria-label={activeSection ? t("page.backToSettings", { title: parent?.label ?? t("page.title") }) : t("page.backToDrive")}
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="flex items-center gap-2.5">
          <TerminalMark className="size-7" />
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            {activeSection?.label ?? t("page.title")}
          </h2>
        </div>
      </header>

      {/* Main settings body */}
      <div className="flex-1 flex overflow-hidden">
        {/* Settings navigation */}
        {!ActiveComponent && (
          <aside key={activeGroup?.id ?? "root"} className="td-surface w-full overflow-y-auto px-3 py-2 pb-[max(var(--safe-area-bottom,1.5rem),1.5rem)]">
            <div className="td-panel max-w-2xl mx-auto divide-y divide-border overflow-hidden mt-2">
              {rows.map((sec) => {
                const Icon = sec.icon;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => selectSection(sec.id)}
                    className="w-full flex items-center justify-between gap-3.5 px-4 min-h-14 text-sm font-medium text-left text-foreground hover:bg-accent active:bg-accent transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <span className="size-9 rounded-xl bg-accent text-accent-foreground flex items-center justify-center shrink-0"><Icon className="size-5"/></span>
                      <span className="min-w-0 break-words">{sec.label}</span>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground/60 dark:text-muted-foreground/60 shrink-0" />
                  </button>
                );
              })}
            </div>
            {!activeSection && <div className="td-panel mt-3 max-w-2xl mx-auto">
              <button type="button" onClick={() => setLogoutDialogOpen(true)} className="w-full flex items-center gap-3.5 px-4 min-h-14 rounded-xl text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/20 transition-colors text-left">
                <LogOut className="h-5 w-5 shrink-0" />
                {t("logout.button")}
              </button>
            </div>}
          </aside>
        )}

        {/* Settings Panel Content Area */}
        {ActiveComponent && (
          <div className="td-surface flex-1 overflow-hidden flex flex-col">
            <div className="flex-1 overflow-y-auto p-4 sm:px-6 pb-[max(var(--safe-area-bottom,1.5rem),1.5rem)]">
              <div key={activeSection.id} className="max-w-3xl mx-auto">
                <ActiveComponent />
              </div>
            </div>
          </div>
        )}
      </div>

      <Dialog open={logoutDialogOpen} onOpenChange={(open) => { if (!isLoggingOut) setLogoutDialogOpen(open); }}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-2xl p-5" onEscapeKeyDown={(event) => { if (isLoggingOut) event.preventDefault(); }} onPointerDownOutside={(event) => { if (isLoggingOut) event.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle>{t("logout.title")}</DialogTitle>
            <DialogDescription>{t("logout.description")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" autoFocus disabled={isLoggingOut} onClick={() => setLogoutDialogOpen(false)}>{t("logout.cancel")}</Button>
            <Button type="button" variant="destructive" disabled={isLoggingOut} onClick={handleLogout}>{t(isLoggingOut ? "logout.loggingOut" : "logout.confirm")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RecoveryDialog />
    </div>
  );
}
