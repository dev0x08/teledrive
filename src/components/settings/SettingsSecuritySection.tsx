import { useTranslation } from "react-i18next";
import { Sun, Moon, Smartphone } from "lucide-react";
import { useUIStore } from "@/stores/uiStore";
import { SUPPORTED_LANGUAGES } from "@/i18n";
import { cn } from "@/lib/utils";
import SecuritySection from "./SecuritySection";

const themes=[{value:"light",icon:Sun},{value:"dark",icon:Moon},{value:"system",icon:Smartphone}] as const;
const optionClass=(selected:boolean)=>cn(
 "flex min-w-0 min-h-11 items-center justify-center gap-1.5 rounded-lg px-1.5 py-2 text-center text-xs sm:text-sm font-medium leading-tight [overflow-wrap:anywhere] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
 selected?"bg-background text-primary shadow-sm ring-1 ring-border/50":"text-muted-foreground hover:text-foreground"
);
export default function SettingsSecuritySection(){
 const {t,i18n}=useTranslation("settings");
 const theme=useUIStore(s=>s.theme);
 const setTheme=useUIStore(s=>s.setTheme);
 const language=i18n.resolvedLanguage||i18n.language||"vi";
 return <div className="space-y-4 max-w-2xl">
  <section aria-labelledby="settings-theme-title" className="space-y-2">
   <h3 id="settings-theme-title" className="px-1 text-xs font-semibold text-muted-foreground">{t("nav.appearance")}</h3>
   <div role="group" aria-labelledby="settings-theme-title" className="grid grid-cols-3 gap-1 rounded-2xl border border-border bg-muted p-1">
    {themes.map(({value,icon:Icon})=><button key={value} type="button" aria-pressed={theme===value} className={optionClass(theme===value)} onClick={()=>setTheme(value)}><Icon className="size-4 shrink-0"/><span className="min-w-0">{t("compactSettings.theme."+value)}</span></button>)}
   </div>
  </section>
  <section aria-labelledby="settings-language-title" className="space-y-2">
   <h3 id="settings-language-title" className="px-1 text-xs font-semibold text-muted-foreground">{t("nav.language")}</h3>
   <div role="group" aria-labelledby="settings-language-title" className="grid grid-cols-2 gap-1 rounded-2xl border border-border bg-muted p-1">
    {SUPPORTED_LANGUAGES.map(({code})=><button key={code} type="button" lang={code} aria-pressed={language===code} className={optionClass(language===code)} onClick={()=>void i18n.changeLanguage(code)}>{t("compactSettings.language."+code)}</button>)}
   </div>
  </section>
  <SecuritySection compact/>
 </div>;
}
