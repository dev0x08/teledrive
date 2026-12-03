import { normalizeFolderPath } from "@/lib/utils";
import { processQueue } from "@/lib/upload/uploadManager";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useFolderPrivacy, folderBlocked, authenticateFolder } from "@/lib/secure/folderPrivacy";
import { toast } from "sonner";
import { useParams } from "react-router-dom";
import { FileBrowser } from "@/components/files/FileBrowser";

interface DriveBrowserPageProps {
  root?: boolean;
}

export default function DriveBrowserPage({ root = false }: DriveBrowserPageProps) {
  const { "*": path } = useParams();
  const folderPath = normalizeFolderPath(root ? "/" : path ? `/${path}` : "/");

  const { t }=useTranslation("settings");
  const state=useFolderPrivacy();
  const blocked=folderBlocked(folderPath,state);
  const protect=state.roots.includes(folderPath);
  const action=async (kind:"unlock"|"protect"|"remove")=>{try{if(!await authenticateFolder(folderPath,kind,t("security.advanced.folderAuth")))toast.error(t("security.advanced.folderDenied"));else void processQueue();}catch{toast.error(t("security.advanced.folderDenied"));}};
  if(blocked)return <section className="p-5 space-y-3"><h2 className="font-semibold">{t("security.advanced.folderLocked")}</h2><Button disabled={state.error} onClick={()=>void action("unlock")}>{t("security.advanced.folderUnlock")}</Button></section>;
  return <div className="flex flex-col min-h-full">{folderPath!=="/"&&<div className="px-3 pt-2 space-y-1"><p className="text-xs text-muted-foreground">{t("security.advanced.folderHint")}</p><Button variant="outline" size="sm" onClick={()=>void action(protect?"remove":"protect")}>{t(protect?"security.advanced.folderRemove":"security.advanced.folderProtect")}</Button></div>}<FileBrowser folderPath={folderPath} mode="drive" /></div>;
}
