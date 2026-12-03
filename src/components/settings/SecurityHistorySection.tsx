import { useTranslation } from "react-i18next";
import { useLocalHistory, clearHistory } from "@/hooks/useLocalHistory";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";
import { useConfirmAction } from "@/components/ui/use-confirm-action";
import { ShieldCheck, History } from "lucide-react";
import { toast } from "sonner";

export function HistoryList({ category }: {category:"security"|"transfer"}) {
 const {t,i18n}=useTranslation("settings");
 const account=useAuthStore(s=>s.phoneNumber);
 const rows=useLocalHistory(category);
 const confirmation=useConfirmAction();
 return <section className="space-y-3">
 <div className="flex items-center justify-end gap-2">
 <Button variant="outline" size="sm" disabled={!rows.length} type="button" onClick={()=>{if(account)confirmation.request({title:t("security.advanced.clearHistory"),description:t("security.advanced.clearConfirm"),label:t("security.advanced.clearHistory"),run:()=>{try{clearHistory(account,category);}catch{toast.error(t("security.advanced.vaultError"));}}});}}>{t("security.advanced.clearHistory")}</Button></div>
 {!rows.length?<div className="rounded-2xl border border-border bg-card py-10 flex flex-col items-center gap-3"><div className="size-12 rounded-xl bg-muted flex items-center justify-center text-muted-foreground">{category==="security"?<ShieldCheck className="size-6"/>:<History className="size-6"/>}</div><p className="text-sm text-muted-foreground">{t("security.advanced.noHistory")}</p></div>:<div className="divide-y border rounded-xl bg-card">{rows.map(r=><div key={r.id+":"+r.status} className="p-3 flex items-center justify-between gap-3"><div><p className="text-sm font-medium">{category==="transfer"?t("security.advanced."+r.kind)+" · ":""}{t("security.advanced.events."+r.status)}</p><p className="text-xs text-muted-foreground">{new Date(r.at).toLocaleString(i18n.language)}</p></div>{typeof r.size==="number"&&<span className="text-xs text-muted-foreground">{(r.size/1048576).toFixed(2)} MB</span>}</div>)}</div>}
 {confirmation.dialog}
 </section>;
}
export default function SecurityHistorySection(){return <HistoryList category="security"/>;}
