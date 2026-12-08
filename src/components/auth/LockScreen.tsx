import { TerminalMark } from "@/components/layout/TerminalMark";
import React, { useState, useEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Lock,
  Fingerprint,
  ScanFace,
  AlertTriangle,
  Eye,
  EyeOff,
  Loader2,
} from "lucide-react";
import { useAppLockStore } from "@/stores/appLockStore";
import { PasscodeRecoveryDialog } from "./PasscodeRecoveryDialog";
import { PinKeypad } from "./PinKeypad";
import { TerminalPinReadout } from "./TerminalPin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { isTauriRuntime } from "@/lib/runtime/bridge";

export function LockScreen() {
  const { t } = useTranslation("settings");

  const isLocked = useAppLockStore((s) => s.isLocked);
  const enabled = useAppLockStore((s) => s.enabled);
  const mode = useAppLockStore((s) => s.mode);
  const fallbackEnabled = useAppLockStore(s => Boolean(s.storedConfig?.allowBiometricFallback && s.biometricsAvailable));
  const passcodeFormat = useAppLockStore((s) => s.passcodeFormat);
  const pinLength = useAppLockStore((s) => s.pinLength);
  const lockoutRemainingSec = useAppLockStore((s) => s.lockoutRemainingSec);
  const biometricsType = useAppLockStore((s) => s.biometricsType);
  const BioIcon = biometricsType === "face_id" ? ScanFace : Fingerprint;
  const unlockWithBiometrics = useAppLockStore((s) => s.unlockWithBiometrics);
  const unlockWithPasscode = useAppLockStore((s) => s.unlockWithPasscode);

  const [pinDigits, setPinDigits] = useState<string[]>([]);
  const [passphrase, setPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [shake, setShake] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [forgotDialogOpen, setForgotDialogOpen] = useState(false);

  const autoBiometricsTriggered = useRef(false);
  const bioPending=useRef(false);
  const [bioBusy,setBioBusy]=useState(false);
  const [showPin,setShowPin]=useState(false);
  const canUseBiometrics=mode==="device_biometric"||fallbackEnabled;
  const [preferPin,setPreferPin]=useState(false);
  const pinVisible=mode==="custom_passcode"&&(!fallbackEnabled||showPin||preferPin);
  const runBiometrics=useCallback(async()=>{
    if(bioPending.current||useAppLockStore.getState().lockoutRemainingSec>0)return;
    autoBiometricsTriggered.current=true;bioPending.current=true;setBioBusy(true);setErrorMessage(null);
    try{
      if(!await unlockWithBiometrics()&&useAppLockStore.getState().isLocked){
        setShowPin(true);
        setErrorMessage(t(useAppLockStore.getState().mode==="custom_passcode"?"security.pinRecovery.usePinAfterFailure":"security.pinRecovery.legacyBioFailure"));
      }
    }catch{
      if(useAppLockStore.getState().isLocked){setShowPin(true);setErrorMessage(t("security.pinRecovery.bioFailed"));}
    }finally{bioPending.current=false;setBioBusy(false);}
  },[unlockWithBiometrics,t]);
  useEffect(()=>{
    if(!isLocked){setShowPin(false);setPreferPin(false);setPinDigits([]);setPassphrase("");setErrorMessage(null);}
  },[isLocked]);

  // Auto-trigger biometric prompt once the window is actually visible.
  // Prevents OS Touch ID / Windows Hello prompts from popping up when launched minimized to tray.
  useEffect(() => {
    if (!isLocked) {
      autoBiometricsTriggered.current = false;
      return;
    }
    if (!enabled || !canUseBiometrics || preferPin || forgotDialogOpen || autoBiometricsTriggered.current) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unlistenFocus: (() => void) | null = null;

    const triggerIfVisible = async () => {
      if (cancelled || autoBiometricsTriggered.current) return;
      let visible = typeof document !== "undefined" ? !document.hidden : true;
      if (visible && isTauriRuntime()) {
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          visible = await getCurrentWindow().isVisible();
        } catch {
          // Fall back to document visibility in non-window test environments
        }
      }
      if (!visible || cancelled || autoBiometricsTriggered.current) return;
      autoBiometricsTriggered.current = true;
      timer = setTimeout(() => {
        if (!cancelled) {
          void runBiometrics();
        }
      }, 300);
    };

    void triggerIfVisible();

    const handleVisibleOrFocus = () => {
      void triggerIfVisible();
    };
    window.addEventListener("focus", handleVisibleOrFocus);
    document.addEventListener("visibilitychange", handleVisibleOrFocus);

    if (isTauriRuntime()) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) =>
          getCurrentWindow().onFocusChanged(({ payload: focused }) => {
            if (focused) {
              void triggerIfVisible();
            }
          })
        )
        .then((unlisten) => {
          if (cancelled) {
            unlisten();
          } else {
            unlistenFocus = unlisten;
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", handleVisibleOrFocus);
      document.removeEventListener("visibilitychange", handleVisibleOrFocus);
      if (unlistenFocus) unlistenFocus();
    };
  }, [isLocked, enabled, canUseBiometrics, preferPin, forgotDialogOpen, runBiometrics]);

  // Trigger shake animation on error
  const triggerShake = useCallback(() => {
    setShake(true);
    setTimeout(() => setShake(false), 500);
  }, []);

  // Handle PIN digit input
  const handleDigit = useCallback(
    async (digit: string) => {
      if (isSubmitting || bioPending.current || lockoutRemainingSec > 0) return;
      setErrorMessage(null);

      const targetLength = pinLength || 4;
      const nextDigits = [...pinDigits, digit];
      if (nextDigits.length <= targetLength) {
        setPinDigits(nextDigits);

        // Auto-submit when target PIN length is reached
        if (nextDigits.length === targetLength) {
          setIsSubmitting(true);
          const pinStr = nextDigits.join("");
          const res = await unlockWithPasscode(pinStr);

          if (!res.success) {
            triggerShake();
            setTimeout(() => {
              setPinDigits([]);
              setIsSubmitting(false);
            }, 300);

            if (res.error === "cooldown") {
              setErrorMessage(
                t("security.lockScreen.cooldown", {
                  seconds: res.lockoutSec ?? 30,
                  defaultValue: `Too many attempts. Try again in ${res.lockoutSec ?? 30}s.`,
                })
              );
            } else {
              setErrorMessage(
                t("security.lockScreen.wrongPin", "Incorrect PIN. Please try again.")
              );
            }
          } else {
            setPinDigits([]);
            setIsSubmitting(false);
          }
        }
      }
    },
    [pinDigits, isSubmitting, lockoutRemainingSec, pinLength, unlockWithPasscode, triggerShake, t]
  );

  const handlePinSubmit = useCallback(async () => {
    if (pinDigits.length !== (pinLength || 4) || isSubmitting || bioPending.current || lockoutRemainingSec > 0) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    const pinStr = pinDigits.join("");
    const res = await unlockWithPasscode(pinStr);

    if (!res.success) {
      triggerShake();
      setTimeout(() => {
        setPinDigits([]);
        setIsSubmitting(false);
      }, 300);

      if (res.error === "cooldown") {
        setErrorMessage(
          t("security.lockScreen.cooldown", {
            seconds: res.lockoutSec ?? 30,
            defaultValue: `Too many attempts. Try again in ${res.lockoutSec ?? 30}s.`,
          })
        );
      } else {
        setErrorMessage(
          t("security.lockScreen.wrongPin", "Incorrect PIN. Please try again.")
        );
      }
    } else {
      setPinDigits([]);
      setIsSubmitting(false);
    }
  }, [pinDigits, isSubmitting, lockoutRemainingSec, pinLength, unlockWithPasscode, triggerShake, t]);

  const handleBackspace = useCallback(() => {
    if (isSubmitting || pinDigits.length === 0) return;
    setErrorMessage(null);
    setPinDigits((prev) => prev.slice(0, prev.length - 1));
  }, [isSubmitting, pinDigits.length]);

  const handlePassphraseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passphrase.trim() || isSubmitting || bioPending.current || lockoutRemainingSec > 0) return;

    setIsSubmitting(true);
    setErrorMessage(null);
    const res = await unlockWithPasscode(passphrase.trim());

    if (!res.success) {
      triggerShake();
      setIsSubmitting(false);
      if (res.error === "cooldown") {
        setErrorMessage(
          t("security.lockScreen.cooldown", {
            seconds: res.lockoutSec ?? 30,
            defaultValue: `Too many attempts. Try again in ${res.lockoutSec ?? 30}s.`,
          })
        );
      } else {
        setErrorMessage(
          t("security.lockScreen.wrongPasscode", "Incorrect passcode. Please try again.")
        );
      }
    } else {
      setPassphrase("");
      setIsSubmitting(false);
    }
  };

  if (!isLocked || !enabled) return null;

  const biometryLabel =
    biometricsType === "touch_id"
      ? t("security.lockScreen.touchId", "Unlock with Touch ID")
      : biometricsType === "face_id"
      ? t("security.lockScreen.faceId", "Unlock with Face ID")
      : t("security.lockScreen.deviceCreds", "Unlock with Device Password");

  return (
    <div className="td-lock fixed inset-0 z-50 flex flex-col items-center justify-between px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-10 select-none backdrop-blur-3xl animate-in fade-in duration-200 overflow-y-auto max-h-screen">
      {/* Top TeleDrive emblem & header */}
      <div className="w-full flex items-center justify-between max-w-sm sm:max-w-md">
        <div className="flex items-center gap-2.5">
          <TerminalMark className="size-8" />
          <span className="td-brand-name text-base font-semibold text-foreground">
            TeleDrive
          </span>
        </div>

        <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 dark:bg-white/[0.06] border border-slate-200/80 dark:border-white/[0.08] text-xs font-medium text-slate-600 dark:text-slate-300">
          <Lock className="h-3 w-3 text-primary" />
          <span>{t("security.lockScreen.lockedBadge", "Locked")}</span>
        </div>
      </div>

      {/* Main Lock Content */}
      <div
        className={cn(
          "w-full max-w-sm sm:max-w-md flex flex-col items-center text-center my-auto",
          shake && "animate-shake"
        )}
      >
        {/* Animated Avatar / Lock Icon */}
        <div className="relative mb-3">
          <div className="size-14 rounded-xl border border-border bg-accent text-primary flex items-center justify-center shadow-inner">
            {canUseBiometrics&&!pinVisible ? (
              <BioIcon className="size-7 stroke-[1.6]" />
            ) : (
              <Lock className="size-7 stroke-[1.8]" />
            )}
          </div>
        </div>

        <h1 className="text-xl font-bold tracking-tight text-foreground mb-4">
          {t(pinVisible?"security.pinRecovery.enterPin":"security.lockScreen.title")}
        </h1>

        {/* Lockout alert */}
        {lockoutRemainingSec > 0 && (
          <div
            role="alert"
            aria-live="assertive"
            className="w-full mb-6 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/50 flex items-center gap-2.5 text-rose-700 dark:text-rose-300 text-xs text-left"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {t("security.lockScreen.cooldown", {
                seconds: lockoutRemainingSec,
                defaultValue: `Too many failed attempts. Try again in ${lockoutRemainingSec}s.`,
              })}
            </span>
          </div>
        )}

        {/* Error message */}
        {errorMessage && lockoutRemainingSec === 0 && (
          <div
            role="alert"
            aria-live="assertive"
            className="w-full mb-4 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 text-amber-700 dark:text-amber-300 text-xs"
          >
            {errorMessage}
          </div>
        )}

        {/* Biometrics Mode */}
        {canUseBiometrics && !pinVisible && (
          <div className="w-full flex flex-col items-center gap-3">
            <Button
              type="button"
              disabled={isSubmitting || bioBusy || lockoutRemainingSec > 0}
              onClick={() => void runBiometrics()}
              className="w-full h-12 rounded-xl bg-primary hover:bg-primary/85 text-primary-foreground font-medium text-sm flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-all active:scale-98 outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 dark:focus-visible:ring-ring/60 focus-visible:ring-offset-2"
            >
              <BioIcon className="h-5 w-5" />
              <span>{biometryLabel}</span>
            </Button>

          </div>
        )}

        {mode==="custom_passcode"&&fallbackEnabled&&!pinVisible&&<Button type="button" variant="outline" disabled={bioBusy} onClick={()=>{setPreferPin(true);setShowPin(true);setErrorMessage(null);}} className="w-full min-h-11 mt-3">{t("security.pinRecovery.enterPin")}</Button>}
        {pinVisible&&fallbackEnabled&&<Button type="button" variant="ghost" disabled={bioBusy||isSubmitting||lockoutRemainingSec>0} onClick={()=>void runBiometrics()} className="gap-2 min-h-11 mb-3"><BioIcon className="size-5"/>{biometryLabel}</Button>}
        {/* Custom Passcode Mode */}
        {pinVisible && passcodeFormat === "pin" && (
          <div className="td-passcode-panel">
            <TerminalPinReadout length={pinLength || 4} entered={pinDigits.length} />
            {/* Virtual Keypad */}
            <PinKeypad
              onDigit={handleDigit}
              onBackspace={handleBackspace}
              onSubmit={handlePinSubmit}
              canSubmit={pinDigits.length === (pinLength || 4)}
              disabled={isSubmitting || bioBusy || lockoutRemainingSec > 0}
            />
          </div>
        )}

        {/* Custom Passcode Mode (Alphanumeric) */}
        {pinVisible && passcodeFormat === "alphanumeric" && (
          <form onSubmit={handlePassphraseSubmit} className="td-passcode-panel w-full">
            <div className="relative">
              <Input
                type={showPassphrase ? "text" : "password"}
                placeholder={t("security.lockScreen.enterPassphrase", "Enter master passphrase")}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                autoFocus
                disabled={isSubmitting || bioBusy || lockoutRemainingSec > 0}
                aria-label={t("security.lockScreen.enterPassphrase")}
                autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
                className="td-passphrase h-12 pl-4 pr-11"
              />
              <button
                type="button"
                onClick={() => setShowPassphrase(!showPassphrase)}
                aria-label={t(showPassphrase ? "security.lockScreen.hidePassphrase" : "security.lockScreen.showPassphrase")}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                {showPassphrase ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            <Button
              type="submit"
              disabled={isSubmitting || !passphrase.trim() || lockoutRemainingSec > 0}
              className="w-full h-11 rounded-xl bg-primary hover:bg-primary/85 text-primary-foreground font-medium text-sm flex items-center justify-center gap-2 cursor-pointer shadow-xs"
            >
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <span>{t("security.lockScreen.unlockBtn", "Unlock")}</span>
              )}
            </Button>
          </form>
        )}
      </div>

      {/* Footer / Forgot Passcode recovery action */}
      <div className="w-full flex items-center justify-center max-w-sm sm:max-w-md">
        <button
          type="button"
          disabled={bioBusy||isSubmitting} onClick={() => {setPreferPin(true);setForgotDialogOpen(true);}}
          className="text-xs font-medium text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer transition-colors px-2.5 py-1 rounded-lg outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:focus-visible:ring-ring/50"
        >
          {t("security.lockScreen.forgot", "Forgot passcode?")}
        </button>
      </div>

      {forgotDialogOpen&&<PasscodeRecoveryDialog onClose={()=>setForgotDialogOpen(false)}/>}
    </div>
  );
}
