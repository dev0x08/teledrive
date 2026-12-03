import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { HistoryList } from "@/components/settings/SecurityHistorySection";
import { useTranslation } from "react-i18next";
import { UploadProgressPanel } from "@/components/upload/UploadProgressPanel";
import { useFileStore } from "@/stores/fileStore";
import { useTransferStore } from "@/stores/transferStore";
export default function TransferCenterPage() {
 const {t}=useTranslation("drive");
 const account=useAuthStore(s=>s.phoneNumber);
 const [notify,setNotify]=useState(false);
 useEffect(()=>{setNotify(!!account&&localStorage.getItem("td-notify-transfers:"+account)==="1");},[account]);
 const toggleNotify=async()=>{if(!account)return;try{if(!notify)await invoke("request_transfer_notifications");localStorage.setItem("td-notify-transfers:"+account,notify?"0":"1");setNotify(!notify);}catch{toast.error(t("smart.notifyUnavailable"));}};
 const uploads=useFileStore(s=>s.uploadQueue);
 const downloads=useTransferStore(s=>s.downloads);
 return <section className="p-4 space-y-4"><h1 className="text-xl font-semibold">{t("smart.transfers")}</h1>
 <div className="grid grid-cols-2 gap-3"><div className="border rounded-xl p-4">{t("transfers.uploads")}<p className="text-2xl font-semibold">{uploads.length}</p></div><div className="border rounded-xl p-4">{t("transfers.downloads")}<p className="text-2xl font-semibold">{downloads.length}</p></div></div>
 {!uploads.length&&!downloads.length?<p className="text-sm text-muted-foreground">{t("smart.noTransfers")}</p>:<UploadProgressPanel embedded/>}<Button variant="outline" onClick={()=>void toggleNotify()}>{t(notify?"smart.notifyOff":"smart.notifyOn")}</Button><HistoryList category="transfer"/></section>;
}
