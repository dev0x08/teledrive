import { useTranslation } from "react-i18next";
import { useLocalHistory, clearHistory } from "@/hooks/useLocalHistory";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";

export function HistoryList({ category }: {category:"security"|"transfer"}) {
 const {t,i18n}=useTranslation("settings");
 const account=useAuthStore(s=>s.phoneNumber);
 const rows=useLocalHistory(category);
 return <section className="space-y-3">
 <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">{t("security.advanced."+ (category==="security"?"securityHistory":"transferHistory"))}</h3>
 <Button variant="outline" size="sm" disabled={!rows.length} onClick={()=>{if(account&&window.confirm(t("security.advanced.clearConfirm")))clearHistory(account,category);}}>{t("security.advanced.clearHistory")}</Button></div>
 {!rows.length?<p className="text-sm text-muted-foreground">{t("security.advanced.noHistory")}</p>:<div className="divide-y border rounded-xl bg-card">{rows.map(r=><div key={r.id+":"+r.status} className="p-3 flex items-center justify-between gap-3"><div><p className="text-sm font-medium">{category==="transfer"?t("security.advanced."+r.kind)+" · ":""}{t("security.advanced.events."+r.status)}</p><p className="text-xs text-muted-foreground">{new Date(r.at).toLocaleString(i18n.language)}</p></div>{typeof r.size==="number"&&<span className="text-xs text-muted-foreground">{(r.size/1048576).toFixed(2)} MB</span>}</div>)}</div>}
 </section>;
}
export default function SecurityHistorySection(){return <HistoryList category="security"/>;}
