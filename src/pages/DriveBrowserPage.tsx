import { normalizeFolderPath } from "@/lib/utils";
import { processQueue } from "@/lib/upload/uploadManager";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useFolderPrivacy, folderBlocked, authenticateFolder } from "@/lib/secure/folderPrivacy";
import { toast } from "sonner";
import { useParams } from "react-router-dom";
import {useAuthStore} from "@/stores/authStore";
import {useFileStore} from "@/stores/fileStore";
import {useLibrary,toggleFolderPin,libraryEligible} from "@/lib/smart/collections";
import {isFolderEntry,fullFolderPath} from "@/lib/secure/folderPrivacy";
import {Pin} from "lucide-react";
import { FileBrowser } from "@/components/files/FileBrowser";

interface DriveBrowserPageProps {
  root?: boolean;
}

export default function DriveBrowserPage({ root = false }: DriveBrowserPageProps) {
  const { "*": path } = useParams();
  const folderPath = normalizeFolderPath(root ? "/" : path ? `/${path}` : "/");

  const { t,i18n }=useTranslation("settings");
  const vi=i18n.language.startsWith("vi"),account=useAuthStore(s=>s.phoneNumber),library=useLibrary(account),files=useFileStore(s=>s.files);
  const state=useFolderPrivacy();
  const blocked=folderBlocked(folderPath,state);
  const protect=state.roots.includes(folderPath);
  const pin=files.find(f=>isFolderEntry(f)&&fullFolderPath(f)===folderPath&&libraryEligible(f,state.roots));
  const action=async (kind:"unlock"|"protect"|"remove")=>{try{if(!await authenticateFolder(folderPath,kind,t("security.advanced.folderAuth")))toast.error(t("security.advanced.folderDenied"));else void processQueue();}catch{toast.error(t("security.advanced.folderDenied"));}};
  if(blocked)return <section className="p-5 space-y-3"><h2 className="font-semibold">{t("security.advanced.folderLocked")}</h2><Button disabled={state.error} onClick={()=>void action("unlock")}>{t("security.advanced.folderUnlock")}</Button></section>;
  return <div className="flex flex-col min-h-full">{folderPath!=="/"&&<div className="px-3 pt-2 space-y-1"><p className="text-xs text-muted-foreground">{t("security.advanced.folderHint")}</p><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={()=>void action(protect?"remove":"protect")}>{t(protect?"security.advanced.folderRemove":"security.advanced.folderProtect")}</Button>{account&&pin&&<Button variant="outline" size="sm" aria-pressed={library.pins.includes(pin.id)} onClick={()=>{try{toggleFolderPin(account,pin.id);}catch{toast.error(vi?"Không thể ghim thư mục":"Cannot pin folder");}}}><Pin className="size-4"/>{library.pins.includes(pin.id)?(vi?"Bỏ ghim":"Unpin"):(vi?"Ghim thư mục":"Pin folder")}</Button>}</div></div>}<FileBrowser folderPath={folderPath} mode="drive" /></div>;
}
