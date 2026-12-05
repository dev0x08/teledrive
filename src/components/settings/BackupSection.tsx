import { useEffect, useState } from "react";
import { logger } from "@/lib/logger";
import { Trans, useTranslation } from "react-i18next";
import {
  Clock,
  RefreshCw,
  History,
  ChevronDown,
  Check,
  X,
  Folder,
  FileX2,
  Plus,
  ArrowRight,
  Shield,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useBackupSchedule } from "@/hooks/useBackupSchedule";
import { useBackupFolders } from "@/hooks/useBackupFolders";
import { useBackupRunner } from "@/hooks/useBackupRunner";
import { useBackupProgressStore } from "@/stores/backupProgressStore";
import { formatDistanceToNow } from "@/lib/utils";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";

import { onManifestCorruptChange, rebuildManifest } from "@/lib/backup/manifest";
import { formatClock, formatRemaining, useNow } from "@/lib/backup/waitFormat";
import { isWebRuntime } from "@/lib/runtime/bridge";
import { isIOSBackup,PHOTO_ROOT,VIDEO_ROOT,isPhotoRoot,photoPermission,pickIOSBackupFolder,forgetIOSBackupFolder,iosBackupSession,type PhotoPermission } from "@/lib/backup/iosSources";
import { useLicenseStore } from "@/stores/licenseStore";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { useAuthStore } from "@/stores/authStore";
import { Image,Video,Wifi } from "lucide-react";
const INTERVAL_PRESETS: Array<{
  value: string;
  labelKey: string;
  minutes: number | null;
}> = [
  { value: "off", labelKey: "backup.cadence.off", minutes: null },
  { value: "1h", labelKey: "backup.ios.every1h", minutes: 60 },
  { value: "6h", labelKey: "backup.cadence.every6h", minutes: 360 },
  { value: "12h", labelKey: "backup.cadence.every12h", minutes: 720 },
  { value: "24h", labelKey: "backup.cadence.every24h", minutes: 1440 },
];

const MAX_FOLDERS = 5;
const MAX_EXCLUDES = 20;

export default function BackupSection() {
  const { t } = useTranslation("settings");
  const navigate = useNavigate();
  const {
    intervalMinutes,
    lastBackupAt,
    lastAttemptAt,
    lastResult: persistedResult,
    isRunning: scheduleIsRunning,
    setIntervalMinutes,
  } = useBackupSchedule();
  const {
    paths,
    excludes,
    isSaving,
    removeFolder,
    addExclude,
    removeExclude,
  } = useBackupFolders();
  const {
    isRunning: runnerIsRunning,
    runNow: runRunnerNow,
    cancel,
  } = useBackupRunner();

  // Read the latest result from the global progress store so we can
  // show it inline below the Run-now button.
  const liveResult = useBackupProgressStore((s) => s.lastResult);
  const backupError = useBackupProgressStore((s) => s.error);
  const waitingUntil = useBackupProgressStore((s) => s.waitingUntil);
  const now = useNow(waitingUntil !== null);
  const [corruptChannel, setCorruptChannel] = useState<string | null>(null);
  const [rebuilding, setRebuilding] = useState(false);

  useEffect(
    () =>
      onManifestCorruptChange((channelId, quarantineKey) => {
        setCorruptChannel((current) =>
          quarantineKey !== null ? channelId : current === channelId ? null : current,
        );
      }),
    [],
  );

  async function handleRebuildManifest() {
    if (!corruptChannel) return;
    setRebuilding(true);
    try {
      await rebuildManifest(corruptChannel);
      toast.success(t("backup.rebuildManifestDone"));
      void runRunnerNow();
    } catch (err) {
      logger.warn("[BackupSection] manifest rebuild failed:", err);
      toast.error(t("backup.rebuildManifestFailed"));
    } finally {
      setRebuilding(false);
    }
  }
  const runCounts = liveResult
    ? {
        uploaded: liveResult.filesUploaded,
        skipped: liveResult.filesSkipped,
        failed: liveResult.filesFailed,
      }
    : persistedResult
      ? {
          uploaded: persistedResult.uploaded,
          skipped: persistedResult.skipped,
          failed: persistedResult.failed,
        }
      : null;
  const runStatus = liveResult?.status ?? persistedResult?.status ?? null;
  const missingRoots =
    liveResult?.missingRoots ?? persistedResult?.missingRoots ?? [];

  const [excludeDraft, setExcludeDraft] = useState("");
  const [pendingInterval, setPendingInterval] = useState<string | null>(null);
  const [excludesOpen, setExcludesOpen] = useState(false);
  const isRunning = scheduleIsRunning || runnerIsRunning;
  const ios=isIOSBackup();
  const account=useAuthStore(s=>s.phoneNumber);
  const encryptionReady=useEncryptionStore(s=>Boolean(s.configured&&s.masterKey&&s.config));
  const setFolders=useLicenseStore(s=>s.setProBackupFolders);
  const [permission,setPermission]=useState<PhotoPermission>("notDetermined");
  const [sourceBusy,setSourceBusy]=useState(false);
  const folderPaths=paths.filter(p=>!isPhotoRoot(p));
  useEffect(()=>{
    if(!ios||!account)return;
    let alive=true;
    const refresh=()=>{if(!document.hidden)void photoPermission().then(p=>{if(alive)setPermission(p);}).catch(()=>{});};
    refresh();document.addEventListener("visibilitychange",refresh);
    return()=>{alive=false;document.removeEventListener("visibilitychange",refresh);};
  },[ios,account]);
  async function changeSource(root:string){
    if(sourceBusy||isRunning)return;
    setSourceBusy(true);
    try{
      const session=iosBackupSession();
      if(paths.includes(root)){await setFolders({paths:paths.filter(p=>p!==root),excludes});return;}
      const p=await photoPermission(true);setPermission(p);
      if(p!=="authorized"&&p!=="limited"){toast.error(t("backup.ios.permissionDenied"));return;}
      if(session.valid())await setFolders({paths:[...paths,root],excludes});
    }catch(err){toast.error(err instanceof Error?err.message:String(err));}finally{setSourceBusy(false);}
  }
  async function chooseFolder(){
    if(sourceBusy||isRunning||folderPaths.length>=MAX_FOLDERS)return;
    setSourceBusy(true);
    try{
      const session=iosBackupSession(),path=await pickIOSBackupFolder();
      if(path&&session.valid()&&!paths.includes(path))await setFolders({paths:[...paths,path],excludes});
    }catch(err){toast.error(err instanceof Error?err.message:String(err));}finally{setSourceBusy(false);}
  }
  async function removeSource(path:string){
    if(sourceBusy||isRunning)return;
    if(!ios){removeFolder(path);return;}
    setSourceBusy(true);
    try{
      const session=iosBackupSession();await forgetIOSBackupFolder(path);
      if(session.valid())await setFolders({paths:paths.filter(p=>p!==path),excludes});
    }catch(err){toast.error(err instanceof Error?err.message:String(err));}finally{setSourceBusy(false);}
  }

  const currentPreset =
    INTERVAL_PRESETS.find((p) => p.minutes === intervalMinutes)?.value ?? "off";

  async function handleChange(value: string) {
    const preset = INTERVAL_PRESETS.find((p) => p.value === value);
    if (!preset) return;
    setPendingInterval(value);
    try {
      await setIntervalMinutes(preset.minutes);
    } catch (err) {
      logger.warn("[BackupSection] setIntervalMinutes failed:", err);
    } finally {
      setPendingInterval(null);
    }
  }

  function handleAddExclude() {
    if (excludes.length >= MAX_EXCLUDES) {
      toast.warning(t("backup.toasts.maxExcludes", { count: MAX_EXCLUDES }));
      return;
    }
    addExclude(excludeDraft);
    setExcludeDraft("");
  }

  async function handleRunNow() {
    if (paths.length === 0) {
      toast.warning(t("backup.toasts.noFolders"));
      return;
    }
    try {
      await runRunnerNow();
    } catch (err) {
      logger.warn("[BackupSection] runNow failed:", err);
    }
  }

  const lastBackupLabel = lastBackupAt
    ? t("backup.lastBackupAgo", { time: formatDistanceToNow(lastBackupAt) })
    : t("backup.never");
  const lastAttemptLabel = lastAttemptAt
    ? t("backup.lastAttemptAgo", { time: formatDistanceToNow(lastAttemptAt) })
    : null;

  const currentLabelKey =
    INTERVAL_PRESETS.find((p) => p.value === currentPreset)?.labelKey ?? "backup.cadence.off";

  return (
    <div className="space-y-3 select-none max-w-xl mx-auto">
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">{t(ios?"backup.ios.intro":"backup.compact.intro")}</p>
        <div className="rounded-xl border border-sky-500/15 bg-sky-500/5 p-3 flex items-start gap-2">
          <Shield className="size-4 text-sky-600 dark:text-sky-300 shrink-0 mt-0.5"/>
          <p className="text-xs leading-relaxed text-muted-foreground">{t(ios?"backup.ios.scopeNotice":"backup.compact.iosNotice")}</p>
        </div>

      {ios&&<section className="rounded-2xl border border-border bg-card p-3 space-y-2">
        <h4 className="text-sm font-semibold">{t("backup.ios.library")}</h4>
        {([{root:PHOTO_ROOT,Icon:Image,key:"photos"},{root:VIDEO_ROOT,Icon:Video,key:"videos"}] as const).map(({root,Icon,key})=><button type="button" key={root} role="switch" aria-checked={paths.includes(root)} disabled={isRunning||sourceBusy} onClick={()=>void changeSource(root)} className="flex min-h-[50px] items-center gap-3 w-full text-left"><Icon className="size-5 text-blue-500"/><span className="flex-1 text-sm">{t("backup.ios."+key)}</span><span className={cn("relative w-12 h-7 shrink-0 rounded-full",paths.includes(root)?"bg-emerald-500":"bg-muted-foreground/40")}><span className={cn("absolute left-1 top-1 size-5 rounded-full bg-white transition-transform",paths.includes(root)&&"translate-x-5")}/></span></button>)}
        {permission==="limited"&&<p className="text-xs text-amber-600">{t("backup.ios.limited")}</p>}
        {permission==="denied"&&<p className="text-xs text-destructive">{t("backup.ios.permissionDenied")}</p>}
      </section>}
      {ios&&<section className="rounded-2xl border border-border bg-card p-3 space-y-2">
        <div className="flex items-center gap-3 min-h-10"><Wifi className="size-5 text-blue-500"/><span className="flex-1 text-sm">{t("backup.ios.wifiOnly")}</span></div>
        <div className="flex items-center gap-3 min-h-10 border-t pt-2"><Shield className="size-5 text-blue-500"/><span className="flex-1 text-sm">{t(encryptionReady?"backup.ios.encryptionReady":"backup.ios.encryptionRequired")}</span></div>
      </section>}
      {/* Source folders Card */}
      <div
        id="backup-folders"
        className="p-3.5 bg-card border border-border/60 rounded-2xl space-y-3">
        <div className="flex items-start gap-2.5">
          <div className="size-8 rounded-xl bg-sky-500/10 flex items-center justify-center text-[#1677ed] dark:text-sky-300 shrink-0">
            <Folder className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-sm font-semibold text-[#1F1F1F] dark:text-[#E3E3E3]">
                {t("backup.folders.title")}
              </h4>
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#060709] border border-transparent dark:border-white/[0.06] text-[#444746] dark:text-[#C4C7C5]">
                {folderPaths.length}/{MAX_FOLDERS}
              </span>
              {isSaving && (
                <span className="text-[11px] text-[#747775] italic">
                  {t("backup.folders.saving")}
                </span>
              )}
            </div>
            <p className="text-xs text-[#444746] dark:text-[#C4C7C5] leading-relaxed">
              {t("backup.compact.foldersHint")}
            </p>
            {folderPaths.length === 0 ? (
              <p className="text-xs text-[#747775] italic py-1">
                {t("backup.compact.emptyFolders")}
              </p>
            ) : (
              <ul className="space-y-2">
                {folderPaths.map((p) => (
                  <li
                    key={p}
                    className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#060709] border border-slate-200/70 dark:border-white/[0.06] text-xs"
                  >
                    <Folder className="h-4 w-4 text-[#0B57D0] dark:text-[#8ab4f8] shrink-0" />
                    <span
                      className="flex-1 truncate font-mono text-[11px] text-[#1F1F1F] dark:text-[#E3E3E3]"
                      title={p}
                    >
                      {p}
                    </span>
                    <button
                      type="button"
                      disabled={isRunning||sourceBusy} onClick={() => void removeSource(p)}
                      className="h-6 w-6 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center text-[#747775] hover:text-rose-600 transition-colors"
                      aria-label={t("backup.remove", { item: p })}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {ios&&<Button type="button" variant="outline" className="w-full min-h-11" disabled={isRunning||sourceBusy||folderPaths.length>=MAX_FOLDERS} onClick={()=>void chooseFolder()}><Plus className="size-4"/>{t("backup.ios.chooseFolder")}</Button>}
          </div>
        </div>
      </div>

      {/* Exclude patterns: optional advanced settings */}
      <div className="p-3.5 bg-card border border-border/60 rounded-2xl space-y-3">
        <div className="flex items-start gap-2.5">
          <div className="size-8 rounded-xl bg-sky-500/10 flex items-center justify-center text-[#1677ed] dark:text-sky-300 shrink-0">
            <FileX2 className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0 space-y-2">
            <button type="button" aria-expanded={excludesOpen} onClick={() => setExcludesOpen(v => !v)} className="flex w-full min-h-9 items-center gap-2 text-left">
              <span className="flex-1 text-sm font-semibold text-foreground">{t("backup.compact.excludes")}</span>
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#060709] border border-transparent dark:border-white/[0.06] text-[#444746] dark:text-[#C4C7C5]">
                {excludes.length}/{MAX_EXCLUDES}
              </span>
              <ChevronDown className={cn("size-4 text-muted-foreground transition-transform shrink-0", excludesOpen && "rotate-180")}/>
            </button>
            {excludesOpen && <div className="space-y-2">
            <p className="text-xs text-[#444746] dark:text-[#C4C7C5] leading-relaxed">
              <Trans
                t={t}
                i18nKey="backup.excludes.description"
                components={{
                  code: <code className="text-[11px] bg-slate-100 dark:bg-[#060709] px-1.5 py-0.5 rounded border border-slate-200/60 dark:border-white/[0.06]" />,
                }}
              />
            </p>
            {excludes.length === 0 ? (
              <p className="text-xs text-[#747775] italic py-1">
                {t("backup.excludes.empty")}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {excludes.map((p) => (
                  <li
                    key={p}
                    className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#060709] border border-slate-200/70 dark:border-white/[0.06] text-xs"
                  >
                    <span
                      className="flex-1 truncate font-mono text-[11px] text-[#1F1F1F] dark:text-[#E3E3E3]"
                      title={p}
                    >
                      {p}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeExclude(p)}
                      className="h-7 w-7 sm:h-6 sm:w-6 rounded-full hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center text-[#747775] hover:text-rose-600 transition-colors cursor-pointer"
                      aria-label={t("backup.remove", { item: p })}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2 pt-1">
              <Input
                value={excludeDraft}
                onChange={(e) => setExcludeDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddExclude();
                  }
                }}
                placeholder={t("backup.excludes.placeholder")}
                disabled={excludes.length >= MAX_EXCLUDES}
                inputMode="text"
                autoComplete="off"
                enterKeyHint="done"
                className="h-9 text-xs font-mono rounded-xl flex-1 bg-slate-50 dark:bg-[#060709] border-slate-300 dark:border-white/[0.08] focus:bg-white dark:focus:bg-[#0a0b0d]"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={handleAddExclude}
                disabled={
                  excludes.length >= MAX_EXCLUDES ||
                  excludeDraft.trim().length === 0
                }
                className="rounded-full text-xs font-medium border-slate-300 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.06] text-slate-700 dark:text-slate-200 cursor-pointer h-9 px-3.5"
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                {t("backup.excludes.add")}
              </Button>
            </div>
            </div>}
          </div>
        </div>
      </div>

      {/* Cadence Card */}
      <div className="p-3.5 bg-card border border-border/60 rounded-2xl space-y-3">
        <div className="flex items-start gap-2.5">
          <div className="size-8 rounded-xl bg-sky-500/10 flex items-center justify-center text-[#1677ed] dark:text-sky-300 shrink-0">
            <Clock className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-sm font-semibold text-[#1F1F1F] dark:text-[#E3E3E3]">
                {t("backup.cadence.title")}
              </h4>
              {intervalMinutes !== null && (
                <span className="bg-blue-50 dark:bg-[#004A77]/30 text-[#0B57D0] dark:text-[#8ab4f8] border border-blue-200/60 dark:border-[#1a73e8]/30 font-medium text-[11px] px-2.5 py-0.5 rounded-full">
                  {t("backup.cadence.active")}
                </span>
              )}
            </div>
            <p className="text-xs text-[#444746] dark:text-[#C4C7C5] leading-relaxed">
              {t("backup.compact.cadenceHint")}
            </p>
            <div className="pt-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    disabled={pendingInterval !== null || (paths.length === 0 && intervalMinutes === null)}
                    className="w-full sm:w-56 rounded-xl min-h-11 text-sm font-medium justify-between border-slate-300 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.06] text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Clock className="h-4 w-4 text-[#747775] dark:text-[#9aa0a6]" />
                      {t(currentLabelKey)}
                    </span>
                    <ChevronDown className="h-4 w-4 text-[#747775] dark:text-[#9aa0a6]" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="w-56 rounded-2xl bg-white dark:bg-[#0d0e11] border-slate-200 dark:border-white/[0.08] p-1.5 shadow-lg"
                >
                  {INTERVAL_PRESETS.map((p) => {
                    const isCurrent = p.value === currentPreset;
                    return (
                      <DropdownMenuItem
                        key={p.value}
                        onSelect={() => handleChange(p.value)}
                        className="rounded-xl text-xs font-medium cursor-pointer dark:hover:bg-white/[0.06] text-slate-700 dark:text-slate-200"
                      >
                        <span className="flex-1">{t(p.labelKey)}</span>
                        {isCurrent && (
                          <Check className="h-4 w-4 text-[#0B57D0] dark:text-[#8ab4f8]" />
                        )}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>

        {/* Last run + Run now / Cancel */}
        <div className="flex flex-col gap-2 pt-3 border-t border-slate-200/80 dark:border-white/[0.06]">
          <div className="flex flex-col gap-0.5 text-xs text-[#747775] dark:text-[#9aa0a6] min-w-0">
            <div className="flex items-center gap-2">
              <History className="h-3.5 w-3.5 shrink-0" />
              <span>
                <span className="font-medium text-[#1F1F1F] dark:text-[#E3E3E3]">
                  {t("backup.lastBackup")}
                </span>{" "}
                {lastBackupLabel}
              </span>
            </div>
            {lastAttemptLabel && runStatus && (
              <div className="pl-5 text-[11px]">
                {t("backup.lastAttempt")} {lastAttemptLabel} ·{" "}
                <span
                  className={
                    runStatus === "failed"
                      ? "text-rose-600 dark:text-rose-400"
                      : runStatus === "cancelled"
                        ? "text-slate-500"
                        : "text-[#444746] dark:text-[#C4C7C5]"
                  }
                >
                  {t(`backup.runStatus.${runStatus}`)}
                </span>
              </div>
            )}
            {runCounts && (
              <div className="pl-5 text-[11px]">
                {runCounts.uploaded > 0 && (
                  <span>{t("backup.lastResult.uploaded", { count: runCounts.uploaded })}</span>
                )}
                {runCounts.skipped > 0 && (
                  <span>{t("backup.lastResult.unchanged", { count: runCounts.skipped })}</span>
                )}
                {runCounts.failed > 0 && (
                  <span className="text-amber-600 dark:text-amber-400">
                    {t("backup.lastResult.failed", { count: runCounts.failed })}
                  </span>
                )}

              </div>
            )}
            {!isRunning && backupError && (
              <div role="alert" className="pl-5 text-[11px] text-rose-600 dark:text-rose-400">
                {backupError}
              </div>
            )}
            {missingRoots.length > 0 && (
              <div
                role="alert"
                className="mt-1 ml-5 flex flex-wrap items-center gap-2 rounded-xl border border-amber-300/60 bg-amber-50/80 dark:border-amber-700/40 dark:bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{t("backup.missingRoots", { count: missingRoots.length })}</span>
                <button
                  type="button"
                  onClick={() =>
                    document
                      .getElementById("backup-folders")
                      ?.scrollIntoView({ behavior: "smooth", block: "center" })
                  }
                  className="font-semibold underline underline-offset-2 hover:no-underline"
                >
                  {t("backup.editFolders")}
                </button>
              </div>
            )}
            {corruptChannel && (
              <div
                role="alert"
                className="mt-1 ml-5 flex flex-wrap items-center gap-2 rounded-xl border border-rose-300/60 bg-rose-50/80 dark:border-rose-700/40 dark:bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-800 dark:text-rose-200"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{t("backup.manifestCorrupt")}</span>
                <button
                  type="button"
                  disabled={rebuilding || isRunning}
                  onClick={() => void handleRebuildManifest()}
                  className="font-semibold underline underline-offset-2 hover:no-underline cursor-pointer disabled:cursor-default disabled:opacity-50"
                >
                  {t("backup.rebuildManifest")}
                </button>
              </div>
            )}
            {isRunning && waitingUntil !== null && (
              <div role="status" className="pl-5 text-[11px] text-amber-700 dark:text-amber-300 font-medium">
                {t("backup.waitingTelegram", {
                  time: formatClock(waitingUntil),
                  remaining: formatRemaining(waitingUntil - now),
                })}
              </div>
            )}
            {isRunning && waitingUntil === null && (
              <div className="pl-5 text-[11px] text-[#0B57D0] dark:text-[#8ab4f8] font-medium">
                {t("backup.progressHint")}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 w-full">
            {isRunning && (
              <Button
                size="sm"
                variant="ghost"
                onClick={cancel}
                className="rounded-full text-xs font-medium h-9 px-4 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
              >
                {t("backup.cancel")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              className="flex-1 rounded-xl min-h-11 text-sm font-semibold bg-[#1677ed] hover:bg-[#1066d4] text-white hover:text-white border-0 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
              onClick={handleRunNow}
              disabled={isRunning || sourceBusy || paths.length === 0 || isWebRuntime() || (ios&&!encryptionReady)}
            >
              {isRunning ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin text-[#0B57D0] dark:text-[#8ab4f8]" />
                  {t("backup.running")}
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5 text-[#0B57D0] dark:text-[#8ab4f8]" />
                  {t("backup.runNow")}
                </>
              )}
            </Button>
          </div>
        </div>
      </div>

      <button type="button" onClick={() => navigate("/drive/backups")} className="flex w-full items-center gap-2.5 rounded-2xl border border-border/60 bg-card px-3.5 min-h-12 text-left">
        <Shield className="size-5 text-[#1677ed] dark:text-sky-300"/>
        <span className="flex-1 text-sm font-medium text-foreground">{t("backup.viewBackups")}</span>
        <ArrowRight className="size-4 text-muted-foreground"/>
      </button>
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">{t("backup.compact.scheduleNote")}</p>
    </div>
  );
}
