import { Sun, Moon, Laptop, Check } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";
import { useUIStore } from "@/stores/uiStore";
import { cn } from "@/lib/utils";

export default function AppearanceSection() {
  const { t } = useTranslation("settings");
  const theme = useUIStore((state) => state.theme);
  const setTheme = useUIStore((state) => state.setTheme);

  const themeOptions = [
    {
      label: t("appearance.themes.light.label"),
      value: "light" as const,
      icon: Sun,
      description: t("appearance.themes.light.description"),
      preview: {
        bg: "bg-[#F8FAFD]",
        surface: "bg-white border-slate-200",
        sidebar: "bg-[#F8FAFD] border-slate-200/70",
        accent: "bg-[var(--td-action)]",
      },
    },
    {
      label: t("appearance.themes.dark.label"),
      value: "dark" as const,
      icon: Moon,
      description: t("appearance.themes.dark.description"),
      preview: {
        bg: "bg-[#000000]",
        surface: "bg-background border-white/[0.06]",
        sidebar: "bg-[#0a0a0a] border-white/[0.06]",
        accent: "bg-[var(--td-action)]",
      },
    },
    {
      label: t("appearance.themes.system.label"),
      value: "system" as const,
      icon: Laptop,
      description: t("appearance.themes.system.description"),
      preview: {
        bg: "bg-gradient-to-r from-[#F8FAFD] to-[#000000]",
        surface: "bg-gradient-to-r from-white to-[#0c0d0f] border-slate-300 dark:border-white/[0.06]",
        sidebar: "bg-gradient-to-r from-[#F8FAFD] to-[#0a0a0a]",
        accent: "bg-[var(--td-action)]",
      },
    },
  ];

  return (
    <div className="space-y-6 select-none">
      <div className="space-y-1">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">
          {t("appearance.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("appearance.description")}
        </p>
      </div>

      <div className="p-6 border border-slate-200/90 dark:border-white/[0.06] rounded-2xl bg-white dark:bg-background shadow-xs space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {t("appearance.themeMode.title")}
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t("appearance.themeMode.description")}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          {themeOptions.map((opt) => {
            const Icon = opt.icon;
            const isSelected = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={cn(
                  "p-4 rounded-xl flex flex-col items-start gap-3 border text-left transition-all duration-200 cursor-pointer relative group",
                  isSelected
                    ? "bg-accent/25 dark:bg-accent/40 border-[var(--td-action)] dark:border-[var(--td-action)] shadow-xs"
                    : "bg-muted/60 dark:bg-background border-slate-200/80 dark:border-white/[0.06] hover:border-slate-300 dark:hover:border-white/[0.1] hover:bg-muted dark:hover:bg-white/[0.04]"
                )}
                onClick={() => setTheme(opt.value)}
              >
                {/* Visual mini UI mock preview */}
                <div className={cn("w-full h-16 rounded-lg p-1.5 flex gap-1.5 border overflow-hidden", opt.preview.surface)}>
                  <div className={cn("w-1/4 h-full rounded border flex flex-col gap-1 p-1", opt.preview.sidebar)}>
                    <div className={cn("h-1.5 w-full rounded-full", opt.preview.accent)} />
                    <div className="h-1 w-3/4 rounded-full bg-slate-300/60 dark:bg-slate-600/60" />
                    <div className="h-1 w-1/2 rounded-full bg-slate-300/40 dark:bg-slate-600/40" />
                  </div>
                  <div className={cn("flex-1 h-full rounded flex flex-col justify-between p-1.5", opt.preview.bg)}>
                    <div className="flex gap-1">
                      <div className="h-1.5 w-6 rounded bg-slate-300/70 dark:bg-slate-600/70" />
                      <div className="h-1.5 w-4 rounded bg-slate-300/40 dark:bg-slate-600/40" />
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      <div className="h-4 rounded bg-slate-200/80 dark:bg-slate-700/80" />
                      <div className="h-4 rounded bg-slate-200/80 dark:bg-slate-700/80" />
                    </div>
                  </div>
                </div>

                {/* Title & selection indicator */}
                <div className="flex items-center justify-between w-full pt-0.5">
                  <div className="flex items-center gap-2">
                    <Icon className={cn("h-4 w-4", isSelected ? "text-primary" : "text-muted-foreground")} />
                    <span className={cn("text-xs font-semibold", isSelected ? "text-[#001D35] dark:text-[#C2E7FF]" : "text-foreground")}>
                      {opt.label}
                    </span>
                  </div>

                  <div className={cn(
                    "h-4 w-4 rounded-full flex items-center justify-center transition-all",
                    isSelected ? "bg-[var(--td-action)] text-white dark:bg-[var(--td-action)] dark:text-white" : "border border-slate-300 dark:border-white/[0.1]"
                  )}>
                    {isSelected && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                  </div>
                </div>

                <p className="text-[11px] text-muted-foreground leading-tight line-clamp-2">
                  {opt.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Info Callout */}
      <div className="p-4 rounded-2xl bg-muted dark:bg-background border border-slate-200/60 dark:border-white/[0.06] text-xs text-muted-foreground leading-relaxed">
        💡 <Trans t={t} i18nKey="appearance.callout" components={{ strong: <strong /> }} />
      </div>
    </div>
  );
}
