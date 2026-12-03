import { HistoryList } from "@/components/settings/SecurityHistorySection";
import { useTranslation } from "react-i18next";
import { UploadProgressPanel } from "@/components/upload/UploadProgressPanel";
import { useFileStore } from "@/stores/fileStore";
import { useTransferStore } from "@/stores/transferStore";
export default function TransferCenterPage() {
 const {t}=useTranslation("drive");
 const uploads=useFileStore(s=>s.uploadQueue);
 const downloads=useTransferStore(s=>s.downloads);
 return <section className="p-4 space-y-4"><h1 className="text-xl font-semibold">{t("smart.transfers")}</h1>
 <div className="grid grid-cols-2 gap-3"><div className="border rounded-xl p-4">{t("transfers.uploads")}<p className="text-2xl font-semibold">{uploads.length}</p></div><div className="border rounded-xl p-4">{t("transfers.downloads")}<p className="text-2xl font-semibold">{downloads.length}</p></div></div>
 {!uploads.length&&!downloads.length?<p className="text-sm text-muted-foreground">{t("smart.noTransfers")}</p>:<UploadProgressPanel embedded/>}<HistoryList category="transfer"/></section>;
}
