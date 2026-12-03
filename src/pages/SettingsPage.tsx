import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, Smartphone, Eye, HardDrive, Info, Shield, Languages, Lock, SlidersHorizontal } from "lucide-react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { isDesktopStartupSupported } from "@/lib/runtime/desktopStartup";
import { Button } from "@/components/ui/button";
import TelegramAccountSection from "@/components/settings/TelegramAccountSection";
import GeneralSection from "@/components/settings/GeneralSection";
import AppearanceSection from "@/components/settings/AppearanceSection";
import LanguageSection from "@/components/settings/LanguageSection";
import StorageSection from "@/components/settings/StorageSection";
import BackupSection from "@/components/settings/BackupSection";
import SecuritySection from "@/components/settings/SecuritySection";
import AboutSection from "@/components/settings/AboutSection";
import RecoveryDialog from "@/components/settings/RecoveryDialog";

type SectionType = "account" | "backup" | "security" | "general" | "appearance" | "language" | "storage" | "about";

export default function SettingsPage() {
  const { t } = useTranslation("settings");
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  // Default active section is Telegram Account
  const [activeSection, setActiveSection] = useState<SectionType>("account");

  // For mobile navigation flow: nav list -> tap -> shows content screen with a back button to nav list
  const [mobileShowContent, setMobileShowContent] = useState(false);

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
      label: t("nav.security", "Security & App Lock"),
      icon: Lock,
      component: SecuritySection,
    },
    ...(isDesktopStartupSupported()
      ? [
          {
            id: "general" as const,
            label: t("nav.general", "General"),
            icon: SlidersHorizontal,
            component: GeneralSection,
          },
        ]
      : []),
    {
      id: "appearance" as const,
      label: t("nav.appearance"),
      icon: Eye,
      component: AppearanceSection,
    },
    {
      id: "language" as const,
      label: t("nav.language"),
      icon: Languages,
      component: LanguageSection,
    },
    {
      id: "storage" as const,
      label: t("nav.storage"),
      icon: HardDrive,
      component: StorageSection,
    },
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
    setMobileShowContent(true);
  };

  return (
    <div className="flex flex-col h-[100dvh] min-h-[100dvh] overflow-hidden bg-background text-foreground select-none">
      {/* Topbar Settings Header */}
      <header className="flex items-center gap-3 px-4 md:px-6 h-[calc(3.5rem+var(--safe-area-top,0px))] md:h-16 pt-[var(--safe-area-top,0px)] md:pt-0 shrink-0 bg-background border-b md:border-b-0 border-slate-200/60 dark:border-white/[0.04]">
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full h-10 w-10 hover:bg-[#EDF2FC] dark:hover:bg-[#1f2124] text-[#444746] dark:text-[#C4C7C5] hover:text-[#1F1F1F] dark:hover:text-[#E3E3E3] cursor-pointer transition-colors"
          onClick={() => {
            if (isMobile && mobileShowContent) {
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
              ? sections.find((s) => s.id === activeSection)?.label ?? t("page.title")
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
                    onClick={() => (isMobile ? handleMobileSelect(sec.id) : setActiveSection(sec.id))}
                    className={`w-full flex items-center justify-between gap-3.5 px-4 min-h-14 md:min-h-10 rounded-none md:rounded-full text-sm font-medium transition-colors text-left cursor-pointer ${
                      isSelected && !isMobile
                        ? "bg-[#C2E7FF] dark:bg-[#004A77]/60 text-[#001D35] dark:text-[#C2E7FF] font-semibold"
                        : "text-[#444746] dark:text-[#C4C7C5] hover:bg-[#F0F4F9] dark:hover:bg-white/[0.04] active:bg-[#F0F4F9] dark:active:bg-white/[0.06] hover:text-[#1F1F1F] dark:hover:text-[#E3E3E3]"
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

          </aside>
        )}

        {/* Settings Panel Content Area */}
        {(!isMobile || mobileShowContent) && (
          <div className="flex-1 overflow-hidden md:mr-4 md:mb-4 md:rounded-3xl bg-surface dark:bg-surface border-0 md:border md:border-slate-200/60 md:dark:border-white/[0.04] shadow-xs flex flex-col">
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 md:p-8 pb-[max(var(--safe-area-bottom,1.5rem),1.5rem)] md:pb-8">
              <div key={activeSection} className="max-w-3xl animate-fade-in">
                <ActiveComponent />
              </div>
            </div>
          </div>
        )}
      </div>

      <RecoveryDialog />
    </div>
  );
}
