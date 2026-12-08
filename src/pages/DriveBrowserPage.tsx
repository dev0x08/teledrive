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
import {useLibrary,toggleFolderPin,libraryEligible,resolveLibraryFile} from "@/lib/smart/collections";
import {isFolderEntry,fullFolderPath} from "@/lib/secure/folderPrivacy";
import {Pin} from "lucide-react";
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
  const protect=state.roots.includes(folderPath);
  const pinned=ready&&!locked&&!state.error&&state.account===account?library.pins.flatMap(id=>{const f=files.find(x=>x.id===id&&isFolderEntry(x)&&libraryEligible(x,state.roots));return f?[f]:[];}):[];
  const pin=files.find(f=>isFolderEntry(f)&&fullFolderPath(f)===folderPath&&libraryEligible(f,state.roots));
  const action=async (kind:"unlock"|"protect"|"remove")=>{try{if(!await authenticateFolder(folderPath,kind,t("security.advanced.folderAuth")))toast.error(t("security.advanced.folderDenied"));else void processQueue();}catch{toast.error(t("security.advanced.folderDenied"));}};
  if(blocked)return <section className="p-5 space-y-3"><h2 className="font-semibold">{t("security.advanced.folderLocked")}</h2><Button disabled={state.error} onClick={()=>void action("unlock")}>{t("security.advanced.folderUnlock")}</Button></section>;
  return <div className="flex flex-col min-h-full">{folderPath==="/"&&pinned.length>0&&<div className="px-3 pt-3 space-y-1"><p className="text-xs font-medium text-muted-foreground">{vi?"Truy cập nhanh":"Quick access"}</p><div className="flex gap-2 overflow-x-auto pb-1">{pinned.map(f=><Button key={f.id} size="sm" variant="outline" className="max-w-[180px] shrink-0 rounded-xl" onClick={()=>{const live=account?resolveLibraryFile(account,f.id):undefined;if(live&&isFolderEntry(live))navigate("/drive/folder"+fullFolderPath(live).split("/").map(encodeURIComponent).join("/"));}}><Pin className="size-4"/><span className="truncate">{f.name}</span></Button>)}</div></div>}{folderPath!=="/"&&<div className="px-3 pt-2 space-y-1"><p className="text-xs text-muted-foreground">{t("security.advanced.folderHint")}</p><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={()=>void action(protect?"remove":"protect")}>{t(protect?"security.advanced.folderRemove":"security.advanced.folderProtect")}</Button>{account&&pin&&<Button variant="outline" size="sm" aria-pressed={library.pins.includes(pin.id)} onClick={()=>{try{toggleFolderPin(account,pin.id);}catch{toast.error(vi?"Không thể ghim thư mục":"Cannot pin folder");}}}><Pin className="size-4"/>{library.pins.includes(pin.id)?(vi?"Bỏ ghim":"Unpin"):(vi?"Ghim thư mục":"Pin folder")}</Button>}</div></div>}<FileBrowser folderPath={folderPath} mode="drive" /></div>;
}
