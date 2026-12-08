import { Trans, useTranslation } from "react-i18next";
import { Check, Languages } from "lucide-react";
import { SUPPORTED_LANGUAGES } from "@/i18n";
import { cn } from "@/lib/utils";

export default function LanguageSection() {
  const { t, i18n } = useTranslation(["settings", "common"]);

  const currentLanguage = i18n.resolvedLanguage || i18n.language || "vi";

  return (
    <div className="space-y-6 select-none">
      <div className="space-y-1">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">
          {t("language.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("language.description")}
        </p>
      </div>

      <div className="p-6 border border-slate-200/90 dark:border-white/[0.06] rounded-2xl bg-white dark:bg-background shadow-xs space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {t("language.activeLanguage")}
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t("language.cardDescription")}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {SUPPORTED_LANGUAGES.map((lang) => {
            const isSelected = currentLanguage === lang.code;
            return (
              <button
                key={lang.code}
                type="button"
                lang={lang.code}
                className={cn(
                  "p-4 rounded-xl flex items-center justify-between gap-3 border text-left transition-all duration-200 cursor-pointer",
                  isSelected
                    ? "bg-accent/25 dark:bg-accent/40 border-[var(--td-action)] dark:border-[var(--td-action)] shadow-xs"
                    : "bg-muted/60 dark:bg-background border-slate-200/80 dark:border-white/[0.06] hover:border-slate-300 dark:hover:border-white/[0.1] hover:bg-muted dark:hover:bg-white/[0.04]"
                )}
                onClick={() => i18n.changeLanguage(lang.code)}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Languages
                    className={cn(
                      "h-4 w-4 shrink-0",
                      isSelected ? "text-primary" : "text-muted-foreground"
                    )}
                  />
                  <span
                    className={cn(
                      "text-xs font-semibold truncate",
                      isSelected ? "text-[#001D35] dark:text-[#C2E7FF]" : "text-foreground"
                    )}
                  >
                    {lang.label}
                  </span>
                </div>

                <div
                  className={cn(
                    "h-4 w-4 shrink-0 rounded-full flex items-center justify-center transition-all",
                    isSelected
                      ? "bg-[var(--td-action)] text-white dark:bg-[var(--td-action)] dark:text-white"
                      : "border border-slate-300 dark:border-white/[0.1]"
                  )}
                >
                  {isSelected && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Info Callout */}
      <div className="p-4 rounded-2xl bg-muted dark:bg-background border border-slate-200/60 dark:border-white/[0.06] text-xs text-muted-foreground leading-relaxed">
        💡 <Trans t={t} i18nKey="language.callout" components={{ strong: <strong /> }} />
      </div>
    </div>
  );
}
