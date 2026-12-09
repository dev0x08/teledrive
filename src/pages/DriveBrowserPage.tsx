import { normalizeFolderPath } from "@/lib/utils";
import { processQueue } from "@/lib/upload/uploadManager";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useFolderPrivacy, folderBlocked, authenticateFolder } from "@/lib/secure/folderPrivacy";
import { toast } from "sonner";
import { useParams,useNavigate } from "react-router-dom";
import {useAppLockStore} from "@/stores/appLockStore";
import {useAuthStore} from "@/stores/authStore";
import {useFileStore} from "@/stores/fileStore";
import {useLibrary,toggleFolderPin,libraryEligible} from "@/lib/smart/collections";
import {isFolderEntry,fullFolderPath} from "@/lib/secure/folderPrivacy";
import {Pin,Cloud} from "lucide-react";
import {fileStats} from "@/lib/smart/fileManagement";
import {useMemo} from "react";
import { FileBrowser } from "@/components/files/FileBrowser";

interface DriveBrowserPageProps {
  root?: boolean;
}

export default function DriveBrowserPage({ root = false }: DriveBrowserPageProps) {
  const { "*": path } = useParams();
  const navigate=useNavigate(),locked=useAppLockStore(s=>s.isLocked),ready=useFileStore(s=>s.indexLoadState==="ready");
  const folderPath = normalizeFolderPath(root ? "/" : path ? `/${path}` : "/");

  const { t,i18n }=useTranslation("settings");
  const vi=i18n.language.startsWith("vi"),account=useAuthStore(s=>s.phoneNumber),library=useLibrary(account),files=useFileStore(s=>s.files);
  const state=useFolderPrivacy();
  const blocked=folderBlocked(folderPath,state);
  const stats=useMemo(()=>fileStats(ready&&!locked&&!state.error&&state.account===account?files:[],state.roots),[ready,locked,state,account,files]);
  const protect=state.roots.includes(folderPath);
  const pin=files.find(f=>isFolderEntry(f)&&fullFolderPath(f)===folderPath&&libraryEligible(f,state.roots));
  const action=async (kind:"unlock"|"protect"|"remove")=>{try{if(!await authenticateFolder(folderPath,kind,t("security.advanced.folderAuth")))toast.error(t("security.advanced.folderDenied"));else void processQueue();}catch{toast.error(t("security.advanced.folderDenied"));}};
  if(blocked)return <section className="p-5 space-y-3"><h2 className="font-semibold">{t("security.advanced.folderLocked")}</h2><Button disabled={state.error} onClick={()=>void action("unlock")}>{t("security.advanced.folderUnlock")}</Button></section>;
  return <div className="flex flex-col min-h-full">{folderPath==="/"&&!locked&&ready&&state.account===account&&!state.error&&<section className="px-3 md:px-6 pt-3"><div className="td-panel p-4 flex items-center gap-3"><div className="size-12 rounded-2xl bg-accent text-accent-foreground flex items-center justify-center shrink-0"><Cloud className="size-6"/></div><div className="min-w-0 flex-1"><p className="text-xs text-muted-foreground">{vi?"Dung lượng Drive":"Drive storage"}</p><p className="text-2xl font-bold tracking-tight tabular-nums">{stats.active>=1024**3?(stats.active/1024**3).toFixed(2)+" GB":(stats.active/1024**2).toFixed(1)+" MB"}</p><p className="text-xs text-muted-foreground">{stats.count} {vi?"tệp · không gồm thư mục bảo vệ":"files · excludes protected folders"}</p></div><Button variant="outline" size="sm" onClick={()=>navigate("/settings?section=storage")}>{vi?"Chi tiết":"Details"}</Button></div></section>}{folderPath!=="/"&&<div className="px-3 pt-2 space-y-1"><p className="text-xs text-muted-foreground">{t("security.advanced.folderHint")}</p><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={()=>void action(protect?"remove":"protect")}>{t(protect?"security.advanced.folderRemove":"security.advanced.folderProtect")}</Button>{account&&pin&&<Button variant="outline" size="sm" aria-pressed={library.pins.includes(pin.id)} onClick={()=>{try{toggleFolderPin(account,pin.id);}catch{toast.error(vi?"Không thể ghim thư mục":"Cannot pin folder");}}}><Pin className="size-4"/>{library.pins.includes(pin.id)?(vi?"Bỏ ghim":"Unpin"):(vi?"Ghim thư mục":"Pin folder")}</Button>}</div></div>}<FileBrowser folderPath={folderPath} mode="drive" /></div>;
}
