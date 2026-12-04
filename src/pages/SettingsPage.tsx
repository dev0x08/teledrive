import SecurityHistorySection from "@/components/settings/SecurityHistorySection";
import { useState } from "react";
import { logger } from "@/lib/logger";
import { LogOut } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, Smartphone, Eye, HardDrive, Database, Info, Shield, Languages, Lock } from "lucide-react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { Button } from "@/components/ui/button";
import TelegramAccountSection from "@/components/settings/TelegramAccountSection";
import AppearanceSection from "@/components/settings/AppearanceSection";
import LanguageSection from "@/components/settings/LanguageSection";
import StorageSection from "@/components/settings/StorageSection";
import CacheSection from "@/components/settings/CacheSection";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import BackupSection from "@/components/settings/BackupSection";
import PrivateVaultSection from "@/components/settings/PrivateVaultSection";
import SecuritySection from "@/components/settings/SecuritySection";
import AboutSection from "@/components/settings/AboutSection";
import RecoveryDialog from "@/components/settings/RecoveryDialog";

type SectionType = "history" | "vault" | "account" | "backup" | "security" | "storage" | "cache" | "about";

export default function SettingsPage() {
  const { t } = useTranslation("settings");
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [params]=useSearchParams();

  // Default active section is Telegram Account
  const [activeSection, setActiveSection] = useState<SectionType>("account");

  // For mobile navigation flow: nav list -> tap -> shows content screen with a back button to nav list
  const [mobileShowContent, setMobileShowContent] = useState(()=>params.get("section")==="account");
  const [securitySub,setSecuritySub]=useState<"appearance"|"language"|"lock"|null>(null);

  const sections = [
    {
      id: "account" as const,
      label: t("nav.account"),
      icon: Smartphone,
      component: TelegramAccountSection,
    },
    {
      id: "backup" as const,
      label: t("nav.backup"),
      icon: Shield,
      component: BackupSection,
    },
    {
      id: "security" as const,
      label: t("nav.security"),
      icon: Lock,
      component: SecuritySection,
    },
    { id: "history" as const, label: t("security.advanced.securityHistory"), icon: Shield, component: SecurityHistorySection },
    { id: "vault" as const, label: t("security.advanced.vaultTitle"), icon: Lock, component: PrivateVaultSection },
    {
      id: "storage" as const,
      label: t("nav.storage"),
      icon: HardDrive,
      component: StorageSection,
    },
    ...(isTauriRuntime() ? [{
      id: "cache" as const,
      label: t("nav.cache"),
      icon: Database,
      component: CacheSection,
    }] : []),
    {
      id: "about" as const,
      label: t("nav.about"),
      icon: Info,
      component: AboutSection,
    },
  ];

  const ActiveComponent = sections.find((s) => s.id === activeSection)?.component || TelegramAccountSection;

  const handleMobileSelect = (secId: SectionType) => {
    setActiveSection(secId);
    setSecuritySub(null);
    setMobileShowContent(true);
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
    <div className="flex flex-col h-[100dvh] min-h-[100dvh] overflow-hidden bg-background text-foreground select-none">
      {/* Topbar Settings Header */}
      <header className="flex items-center gap-3 px-4 md:px-6 h-[calc(3.5rem+var(--safe-area-top,0px))] md:h-16 pt-[var(--safe-area-top,0px)] md:pt-0 shrink-0 bg-background border-b md:border-b-0 border-slate-200/60 dark:border-white/[0.04]">
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full h-10 w-10 hover:bg-accent dark:hover:bg-[#1f2124] text-[#444746] dark:text-[#C4C7C5] hover:text-[#1F1F1F] dark:hover:text-[#E3E3E3] cursor-pointer transition-colors"
          onClick={() => {
            if(activeSection==="security"&&securitySub){setSecuritySub(null);}
            else if (isMobile && mobileShowContent) {
              setMobileShowContent(false);
            } else {
              navigate("/drive/my-drive");
            }
          }}
          title={t("page.backToDrive")}
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="flex items-center gap-2.5">
          <img src="/teledrive.png" alt="TeleDrive" className="h-7 w-7 object-contain" />
          <h2 className="text-lg font-semibold tracking-tight text-[#1F1F1F] dark:text-[#E3E3E3]">
            {isMobile && mobileShowContent
              ? (activeSection==="security"&&securitySub?t(securitySub==="lock"?"security.title":"nav."+securitySub):sections.find((s) => s.id === activeSection)?.label) ?? t("page.title")
              : t("page.title")}
          </h2>
        </div>
      </header>

      {/* Main settings body */}
      <div className="flex-1 flex overflow-hidden">
        {/* Desktop Split View: Nav List */}
        {(!isMobile || !mobileShowContent) && (
          <aside className="w-full md:w-64 shrink-0 overflow-y-auto px-3 py-2 pb-[max(var(--safe-area-bottom,1.5rem),1.5rem)] md:pb-2 flex flex-col">
            <div className={isMobile ? "rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden mt-2" : "space-y-1"}>
              {sections.map((sec) => {
                const Icon = sec.icon;
                const isSelected = activeSection === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    aria-current={!isMobile && isSelected ? "page" : undefined}
                    onClick={() => (isMobile ? handleMobileSelect(sec.id) : (setSecuritySub(null),setActiveSection(sec.id)))}
                    className={`w-full flex items-center justify-between gap-3.5 px-4 min-h-14 md:min-h-10 rounded-none md:rounded-full text-sm font-medium transition-colors text-left cursor-pointer ${
                      isSelected && !isMobile
                        ? "bg-accent dark:bg-accent/60 text-accent-foreground dark:text-accent-foreground font-semibold"
                        : "text-[#444746] dark:text-[#C4C7C5] hover:bg-accent dark:hover:bg-white/[0.04] active:bg-accent dark:active:bg-white/[0.06] hover:text-[#1F1F1F] dark:hover:text-[#E3E3E3]"
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <Icon className={`h-5 w-5 md:h-4.5 md:w-4.5 shrink-0 ${isSelected && !isMobile ? "text-[#0B57D0] dark:text-[#8ab4f8]" : "text-[#444746] dark:text-[#C4C7C5]"}`} />
                      <span className="min-w-0 break-words">{sec.label}</span>
                    </div>
                    <ChevronRight className="h-4 w-4 text-[#747775]/60 dark:text-[#9aa0a6]/60 shrink-0 md:hidden" />
                  </button>
                );
              })}
            </div>
            <div className="mt-3 rounded-2xl border border-border bg-card shrink-0">
              <button type="button" onClick={() => setLogoutDialogOpen(true)} className="w-full flex items-center gap-3.5 px-4 min-h-14 md:min-h-10 rounded-2xl text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/20 transition-colors text-left">
                <LogOut className="h-5 w-5 shrink-0" />
                {t("logout.button")}
              </button>
            </div>
          </aside>
        )}

        {/* Settings Panel Content Area */}
        {(!isMobile || mobileShowContent) && (
          <div className="flex-1 overflow-hidden md:mr-4 md:mb-4 md:rounded-3xl bg-surface dark:bg-surface border-0 md:border md:border-slate-200/60 md:dark:border-white/[0.04] shadow-xs flex flex-col">
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 md:p-8 pb-[max(var(--safe-area-bottom,1.5rem),1.5rem)] md:pb-8">
              <div key={activeSection} className="max-w-3xl animate-fade-in">
                {activeSection!=="security"?<ActiveComponent/>:securitySub==="appearance"?<AppearanceSection/>:securitySub==="language"?<LanguageSection/>:securitySub==="lock"?<SecuritySection/>:<div className="max-w-xl rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
                  {([{id:"appearance",icon:Eye,label:t("nav.appearance")},{id:"language",icon:Languages,label:t("nav.language")},{id:"lock",icon:Lock,label:t("security.title")}] as const).map(item=><button key={item.id} type="button" onClick={()=>setSecuritySub(item.id)} className="w-full flex items-center gap-3 min-h-14 px-4 text-left hover:bg-muted/50"><item.icon className="size-5 text-muted-foreground shrink-0"/><span className="flex-1 min-w-0 text-sm font-medium">{item.label}</span><ChevronRight className="size-4 text-muted-foreground"/></button>)}
                </div>}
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
