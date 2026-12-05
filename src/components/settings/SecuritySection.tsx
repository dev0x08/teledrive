import { useState } from "react";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { getPlatform } from "@/lib/platform";
import { useTranslation } from "react-i18next";
import {
  Shield,
  Fingerprint,
  ScanFace,
  KeyRound,
  ChevronDown,
  Check,
} from "lucide-react";
import { useAppLockStore } from "@/stores/appLockStore";
import { ChangePasscodeDialog } from "./ChangePasscodeDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";

export default function SecuritySection({compact=false}:{compact?:boolean}={}) {
  const { t } = useTranslation("settings");

  const encryptionReady = useEncryptionStore(s => s.configured && Boolean(s.activeChannelId));
  const encryptUploads = useEncryptionStore(s => s.encryptNewUploads);
  const encryptionUnlocked = useEncryptionStore(s => s.unlocked&&Boolean(s.masterKey));
  const encryptionAuto = useEncryptionStore(s => s.config?.mode === "auto");
  const [encryptionBusy,setEncryptionBusy] = useState(false);
  const changeEncryption = async () => {
    if (encryptionBusy || !encryptionReady) return;
    setEncryptionBusy(true);
    try { await useEncryptionStore.getState().setEncryptNewUploads(!encryptUploads); }
    catch { toast.error(t("security.advanced.encryptionFailed")); }
    finally { setEncryptionBusy(false); }
  };
  const mobile = getPlatform() !== "desktop";
  const biometryType = useAppLockStore((s) => s.biometricsType);
  const biometricsAvailable = useAppLockStore((s) => s.biometricsAvailable);
  const BioIcon = biometryType === "face_id" ? ScanFace : Fingerprint;
  const enabled = useAppLockStore((s) => s.enabled);
  const fallbackEnabled = useAppLockStore(s => Boolean(s.storedConfig?.allowBiometricFallback));
  const mode = useAppLockStore((s) => s.mode);
  const autoLockMinutes = useAppLockStore((s) => s.autoLockMinutes);
  const lockOnMinimize = useAppLockStore((s) => s.lockOnMinimize);
  const privacyShield = useAppLockStore((s) => s.privacyShield);

  const enableDeviceBiometrics = useAppLockStore((s) => s.enableDeviceBiometrics);
  const disableAppLock = useAppLockStore((s) => s.disableAppLock);
  const updateSettings = useAppLockStore((s) => s.updateSettings);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [authBusy,setAuthBusy]=useState(false);
  const hasPasscode=enabled&&mode==="custom_passcode";
  const bioLabel=biometryType==="face_id"||getPlatform()==="ios"?t("security.pinRecovery.useFaceId"):t("security.pinRecovery.useBiometrics");

  const openPin=()=>setDialogOpen(true);
  const handleToggleEnable = async () => {
    if(authBusy)return;
    if(enabled){
      setAuthBusy(true);
      try{if(await disableAppLock())toast.success(t("security.toasts.disabled"));}finally{setAuthBusy(false);}
    }else openPin();
  };
  const handleToggleBiometrics = async () => {
    if(authBusy||!hasPasscode)return;
    setAuthBusy(true);
    try{
      if(fallbackEnabled){await updateSettings({allowBiometricFallback:false});return;}
      if(!biometricsAvailable||!await enableDeviceBiometrics())toast.error(t("security.pinRecovery.bioFailed"));
    }catch{toast.error(t("security.pinRecovery.bioFailed"));}finally{setAuthBusy(false);}
  };
  const handleEncryptionAction=async()=>{
    if(encryptionBusy||!encryptionReady)return;
    setEncryptionBusy(true);
    const before=useEncryptionStore.getState();
    try{
      if(encryptionAuto){
        const channel=before.activeChannelId;
        if(!channel)return;
        const {getIndexQueue}=await import("@/lib/storage/indexQueue");
        if(useEncryptionStore.getState().activeChannelId!==channel||useAppLockStore.getState().isLocked)return;
        const remote=getIndexQueue(channel).getVaultMetadata();
        if(remote?.mode==="auto"&&remote.accountKeyB64&&remote.saltB64===before.config?.saltB64){
          if(!await before.restoreAutoKey(channel,remote))throw Error("Key verification failed");
        }else{
          const {runSyncTickOnce}=await import("@/lib/sync/remoteSync");
          if(useEncryptionStore.getState().activeChannelId!==channel||useAppLockStore.getState().isLocked)return;
          await runSyncTickOnce(channel);
        }
        if(useEncryptionStore.getState().activeChannelId===channel&&useEncryptionStore.getState().unlocked)toast.success(t("security.pinRecovery.keyReady"));
        else throw Error("Key not restored");
      }else if(encryptionUnlocked){await before.lock();}
      else {await before.requestUnlock();}
    }catch{toast.error(t("security.advanced.encryptionFailed"));}
    finally{setEncryptionBusy(false);}
  };

  const cadenceOptions = mobile ? [
    { value: 0, label: t("security.cadence.backgroundImmediate", "Immediately on leaving app") },
    { value: 5, label: t("security.cadence.background5", "After 5 minutes") },
    { value: 10, label: t("security.cadence.background10", "After 10 minutes") },
    { value: 30, label: t("security.cadence.background30", "After 30 minutes") },
  ] : [
    { value: 0, label: t("security.cadence.immediate", "Immediately when minimized") },
    { value: 1, label: t("security.cadence.1m", "After 1 minute of inactivity") },
    { value: 5, label: t("security.cadence.5m", "After 5 minutes of inactivity (Recommended)") },
    { value: 15, label: t("security.cadence.15m", "After 15 minutes of inactivity") },
    { value: 60, label: t("security.cadence.1h", "After 1 hour of inactivity") },
    { value: -1, label: t("security.cadence.never", "Never (Only manual lock)") },
  ];

  const currentCadenceLabel =
    cadenceOptions.find((c) => c.value === autoLockMinutes)?.label ??
    cadenceOptions.find((c) => c.value === 5)!.label;

  return (
    <div className={cn("select-none max-w-2xl",compact?"space-y-3":"space-y-6")}>
      {/* Title Header */}
      {compact?<h3 className="px-1 text-xs font-semibold text-muted-foreground">{t("compactSettings.appLock")}</h3>:<div className="space-y-1">
        <h2 className="text-xl font-semibold tracking-tight text-[#1F1F1F] dark:text-[#E3E3E3] flex items-center gap-2">
          <Shield className="h-5 w-5 text-[#0B57D0] dark:text-[#8ab4f8]" />
          <span>{t("security.title", "Security & App Lock")}</span>
        </h2>
        <p className="text-sm text-[#444746] dark:text-[#C4C7C5]">
          {t("security.description", "Protect TeleDrive on this device when you step away.")}
        </p>
      </div>}

      <div className="rounded-2xl border border-border bg-card divide-y divide-border">
        <div className="flex min-h-[50px] items-center justify-between gap-3 px-3">
          <span className="text-sm font-medium">{t("security.enableLock")}</span>
          <button type="button" role="switch" aria-checked={enabled} aria-label={t("security.enableLock")} disabled={authBusy||dialogOpen} onClick={()=>void handleToggleEnable()} className={cn("relative w-11 h-6 rounded-full shrink-0 disabled:opacity-50",enabled?"bg-primary":"bg-muted-foreground/40")}><span className={cn("absolute left-1 top-1 size-4 rounded-full bg-white transition-transform",enabled&&"translate-x-5")}/></button>
        </div>
        {enabled&&<button type="button" disabled={authBusy||dialogOpen} onClick={openPin} className="flex min-h-[50px] w-full items-center gap-3 px-3 text-left">
          <KeyRound className="size-5 shrink-0 text-muted-foreground"/><span className="flex-1 text-sm font-medium">{t(hasPasscode?"security.methods.changePasscode":"security.pinRecovery.createPasscode")}</span>{!hasPasscode&&<span className="text-xs text-amber-600">{t("security.pinRecovery.required")}</span>}<ChevronRight className="size-4 text-muted-foreground"/>
        </button>}
        {hasPasscode&&<div className="flex min-h-[50px] items-center gap-3 px-3">
          <BioIcon className="size-5 shrink-0 text-muted-foreground"/><span className="flex-1 text-sm font-medium">{bioLabel}</span>
          <button type="button" role="switch" aria-checked={fallbackEnabled} aria-label={bioLabel} disabled={authBusy||dialogOpen||(!biometricsAvailable&&!fallbackEnabled)} onClick={()=>void handleToggleBiometrics()} className={cn("relative w-11 h-6 rounded-full shrink-0 disabled:opacity-50",fallbackEnabled?"bg-primary":"bg-muted-foreground/40")}><span className={cn("absolute left-1 top-1 size-4 rounded-full bg-white transition-transform",fallbackEnabled&&"translate-x-5")}/></button>
        </div>}
      </div>
      {enabled&&(
        <div className="space-y-3 animate-in fade-in duration-200">
          {/* Auto-Lock Cadence Settings */}
          <div className="p-4 sm:p-5 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-card shadow-xs space-y-4">


            {/* Dropdown for auto-lock minutes */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-white">
                  {t("security.cadence.title", "Auto-Lock Timeout")}
                </div>

              </div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full sm:w-auto min-h-11 justify-between gap-3 rounded-xl text-sm font-medium cursor-pointer"
                  >
                    <span>{currentCadenceLabel}</span>
                    <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-[var(--radix-dropdown-menu-trigger-width)] min-w-56">
                  {cadenceOptions.map((opt) => (
                    <DropdownMenuItem
                      key={opt.value}
                      onSelect={() => {
                        const updates: any = { autoLockMinutes: opt.value };
                        updates.lockOnMinimize = opt.value === 0;
                        void updateSettings(updates);
                      }}
                      className={cn("cursor-pointer flex items-center justify-between gap-3", autoLockMinutes === opt.value && "bg-accent font-semibold")}
                    >
                      <span>{opt.label}</span>
                      {autoLockMinutes === opt.value && <Check className="h-3.5 w-3.5" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {!mobile && (
            <div className="border-t border-slate-100 dark:border-white/[0.06] pt-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-white">
                  {t("security.options.lockOnMinimize", "Lock on Minimize")}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {t(
                    "security.options.lockOnMinimizeDesc",
                    "Lock immediately when the application window is minimized or hidden."
                  )}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={lockOnMinimize}
                aria-label={t("security.options.lockOnMinimize", "Lock on Minimize")}
                onClick={() => void updateSettings({ lockOnMinimize: !lockOnMinimize })}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                  lockOnMinimize ? "bg-primary" : "bg-slate-300 dark:bg-white/20"
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out",
                    lockOnMinimize ? "translate-x-4" : "translate-x-0"
                  )}
                />
              </button>
            </div>

            )}
            <div className="border-t border-slate-100 dark:border-white/[0.06] pt-3 flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-white">
                  {t("security.options.privacyShield", "Window Privacy Shield")}
                </div>

              </div>
              <button
                type="button"
                role="switch"
                aria-checked={privacyShield}
                aria-label={t("security.options.privacyShield", "Window Privacy Shield")}
                onClick={() => void updateSettings({ privacyShield: !privacyShield })}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                  privacyShield ? "bg-primary" : "bg-slate-300 dark:bg-white/20"
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out",
                    privacyShield ? "translate-x-4" : "translate-x-0"
                  )}
                />
              </button>
            </div>
          </div>


        </div>
      )}

      <section className="border border-border rounded-2xl bg-card p-3 space-y-3">
        <h3 className="font-semibold text-sm">{t("security.advanced.encryption")}</h3>
        <p className="text-xs text-muted-foreground">{t("security.pinRecovery.encryptionScope")}</p>
        <div className="flex items-center gap-3 min-h-[50px]">
          <span className="flex-1 text-sm">{t("security.advanced.encryptUploads")}</span>
          <button type="button" role="switch" aria-label={t("security.advanced.encryptUploads")} aria-checked={encryptUploads} disabled={!encryptionReady || encryptionBusy} onClick={()=>void changeEncryption()} className={cn("relative w-11 h-6 rounded-full shrink-0 disabled:opacity-50",encryptUploads?"bg-primary":"bg-muted-foreground/40")}><span className={cn("absolute top-1 left-1 size-4 rounded-full bg-white transition-transform",encryptUploads&&"translate-x-5")}/></button>
        </div>
        <div className="border-t border-border pt-3 space-y-2">
          <div className="flex items-center gap-2"><Shield className="size-4 text-primary"/><span className="flex-1 text-sm font-medium">{t("security.pinRecovery.keyStatus")}</span><span className={cn("text-xs font-medium",encryptionUnlocked?"text-emerald-600":"text-muted-foreground")}>{t(!encryptionReady?"security.pinRecovery.keyUnavailable":encryptionUnlocked?"security.pinRecovery.keyReady":"security.pinRecovery.keyLocked")}</span></div>
          <p className="text-xs text-muted-foreground">{t(encryptionAuto?"security.pinRecovery.autoKeyHint":"security.pinRecovery.manualKeyHint")}</p>
          {encryptionReady&&(!encryptionAuto||!encryptionUnlocked)&&<Button type="button" variant="outline" disabled={encryptionBusy} onClick={()=>void handleEncryptionAction()} className="w-full min-h-[50px] whitespace-normal">{t(encryptionAuto?"security.pinRecovery.restoreKey":encryptionUnlocked?"security.advanced.lockEncryption":"security.pinRecovery.unlockKey")}</Button>}
        </div>
      </section>
      {/* Change Passcode Modal */}
      <ChangePasscodeDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        format="pin"
      />
    </div>
  );
}
