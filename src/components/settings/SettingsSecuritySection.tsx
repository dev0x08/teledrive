import { useTranslation } from "react-i18next";
import { Sun, Moon, Smartphone } from "lucide-react";
import { useUIStore } from "@/stores/uiStore";
import { SUPPORTED_LANGUAGES } from "@/i18n";
import { cn } from "@/lib/utils";
import { compactChoiceClass, compactChoiceGroup } from "./compactChoiceStyles";
import SecuritySection from "./SecuritySection";
import { ScopedSmartTools } from "./SmartToolsSection";

const themes=[{value:"light",icon:Sun},{value:"dark",icon:Moon},{value:"system",icon:Smartphone}] as const;
export default function SettingsSecuritySection(){
 const {t,i18n}=useTranslation("settings");
 const theme=useUIStore(s=>s.theme);
 const setTheme=useUIStore(s=>s.setTheme);
 const language=i18n.resolvedLanguage||i18n.language||"vi";
 return <div className="space-y-4 max-w-2xl">
  <section aria-labelledby="settings-theme-title" className="space-y-2">
   <h3 id="settings-theme-title" className="px-1 text-xs font-semibold text-muted-foreground">{t("nav.appearance")}</h3>
   <div role="group" aria-labelledby="settings-theme-title" className={cn(compactChoiceGroup,"grid-cols-3")}>
    {themes.map(({value,icon:Icon})=><button key={value} type="button" aria-pressed={theme===value} className={compactChoiceClass(theme===value)} onClick={()=>setTheme(value)}><Icon className="size-4 shrink-0"/><span className="min-w-0">{t("compactSettings.theme."+value)}</span></button>)}
   </div>
  </section>
  <section aria-labelledby="settings-language-title" className="space-y-2">
   <h3 id="settings-language-title" className="px-1 text-xs font-semibold text-muted-foreground">{t("nav.language")}</h3>
   <div role="group" aria-labelledby="settings-language-title" className={cn(compactChoiceGroup,"grid-cols-2")}>
    {SUPPORTED_LANGUAGES.map(({code})=><button key={code} type="button" lang={code} aria-pressed={language===code} className={compactChoiceClass(language===code)} onClick={()=>void i18n.changeLanguage(code)}><span className="w-full min-w-0 text-center">{t("compactSettings.language."+code)}</span></button>)}
   </div>
  </section>
  <SecuritySection compact/>
  <ScopedSmartTools scope="security"/>
 </div>;
}
