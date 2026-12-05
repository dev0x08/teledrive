import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppLockStore } from "@/stores/appLockStore";
import { toast } from "sonner";


// One native password input keeps iOS numeric keyboard, editing and paste working.
// Decorative cells never expose the actual digits.
function PinCells({ value, length, onChange, label, disabled }: {
  value: string; length: number; onChange: (value: string) => void; label: string; disabled: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className="relative w-full">
      <div aria-hidden="true" className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${length}, minmax(0, 1fr))` }}>
        {Array.from({ length }, (_, i) => (
          <div key={i} className={`min-w-0 h-11 rounded-lg border flex items-center justify-center text-lg font-bold bg-card ${focused && i === Math.min(value.length, length - 1) ? "border-primary ring-1 ring-primary" : "border-border"}`}>
            {i < value.length ? "●" : ""}
          </div>
        ))}
      </div>
      <input aria-label={label} type="password" inputMode="numeric" autoComplete="off"
        autoCorrect="off" spellCheck={false} value={value} disabled={disabled}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={e => onChange(e.target.value.replace(/[^0-9]/g, "").slice(0, length))}
        className="absolute inset-0 w-full h-full opacity-0 text-base cursor-text"
      />
    </div>
  );
}

interface ChangePasscodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  format?: "pin" | "alphanumeric";
  enableBiometricsAfterSave?: boolean;
}

export function ChangePasscodeDialog({
  open,
  onOpenChange,
  format = "pin",
  enableBiometricsAfterSave = false,
}: ChangePasscodeDialogProps) {
  const { t } = useTranslation("settings");

  const isConfigured = useAppLockStore((s) => s.isConfigured);
  const storedConfig = useAppLockStore((s) => s.storedConfig);
  const setCustomPasscode = useAppLockStore((s) => s.setCustomPasscode);

  const [pinLength, setPinLength] = useState<6 | 8>(6);
  const [currentPass, setCurrentPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const hasExistingCustom =
    isConfigured && storedConfig?.mode === "custom_passcode";

  const handleClose = (force=false) => {
    if(isSubmitting&&!force)return;
    setPinLength(6);
    setCurrentPass("");
    setNewPass("");
    setConfirmPass("");
    setErrorMsg(null);
    setIsSubmitting(false);
    onOpenChange(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMsg(null);

    if (format === "pin") {
      if (!/^\d+$/.test(newPass) || newPass.length !== pinLength) {
        setErrorMsg(t("security.errors.pinFormat"));
        return;
      }
    } else {
      if (newPass.length < 6) {
        setErrorMsg(
          t("security.errors.passphraseLength", "Passphrase must be at least 6 characters.")
        );
        return;
      }
    }

    if (newPass !== confirmPass) {
      setErrorMsg(t("security.errors.mismatch", "Passcodes do not match."));
      return;
    }

    setIsSubmitting(true);
    try {
      if (hasExistingCustom && storedConfig) {
        const { verifyPasscode } = await import("@/lib/secure/appLock");
        if (!await verifyPasscode(currentPass, storedConfig)) {
          setErrorMsg(t("security.errors.wrongCurrentPass", "Current passcode is incorrect."));
          return;
        }
        if (useAppLockStore.getState().storedConfig !== storedConfig || useAppLockStore.getState().isLocked) return;
      }
      const ok = await setCustomPasscode(newPass, format);
      if (ok) {
        if(enableBiometricsAfterSave){
          try{await useAppLockStore.getState().enableDeviceBiometrics();}catch{/* PIN remains enabled even if the native prompt fails. */}
        }
        toast.success(t("security.toasts.passcodeSaved", "App lock passcode updated successfully!"));
        handleClose(true);
      } else {
        setErrorMsg(t("security.errors.saveFailed", "Failed to save new passcode."));
      }
    } catch {
      setErrorMsg(t("security.errors.saveFailed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next=>{if(!next)handleClose();}}>
      <DialogContent className="rounded-2xl max-w-sm sm:max-w-md p-6 bg-white dark:bg-[#0E1015] border border-slate-200 dark:border-white/10 shadow-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2.5 mb-1">
            <div className="h-9 w-9 rounded-full bg-[#E8F0FE] dark:bg-[#0B57D0]/20 text-[#0B57D0] dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
              <KeyRound className="h-5 w-5" />
            </div>
            <DialogTitle className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
              {hasExistingCustom
                ? t("security.dialog.changeTitle", "Change Passcode")
                : t("security.dialog.setTitle", "Set App Lock Passcode")}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs text-slate-500 dark:text-slate-400">
            {format === "pin"
              ? t("security.pinRecovery.setupHint")
              : t("security.dialog.passphraseHint", "Enter a master passphrase.")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 my-2">
          {format === "pin" && <div role="group" aria-label={t("security.dialog.pinHint")} className="grid grid-cols-2 gap-2">
            {([6, 8] as const).map(n => <Button key={n} type="button" variant={pinLength === n ? "default" : "outline"} aria-pressed={pinLength === n} disabled={isSubmitting} onClick={() => { setPinLength(n); setNewPass(""); setConfirmPass(""); setErrorMsg(null); }}>{t("security.dialog.pinDigits", { count: n })}</Button>)}
          </div>}
          {hasExistingCustom && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {t("security.dialog.currentPass", "Current Passcode")}
              </label>
              <Input
                type="password"
                inputMode={storedConfig?.passcodeFormat === "pin" ? "numeric" : "text"}
                maxLength={storedConfig?.passcodeFormat === "pin" ? (storedConfig.pinLength ?? 4) : undefined}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={currentPass}
                onChange={(e) => setCurrentPass(e.target.value)}
                placeholder="••••"
                required
                className="h-11 rounded-xl text-sm"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t("security.dialog.newPass", "New Passcode")}
            </label>
            {format === "pin" ? <PinCells value={newPass} length={pinLength} onChange={setNewPass} label={t("security.dialog.newPass")} disabled={isSubmitting} /> : <Input type="password" autoComplete="off" value={newPass} onChange={e => setNewPass(e.target.value)} required className="h-11 rounded-xl text-base" />}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t("security.dialog.confirmPass", "Confirm New Passcode")}
            </label>
            {format === "pin" ? <PinCells value={confirmPass} length={pinLength} onChange={setConfirmPass} label={t("security.dialog.confirmPass")} disabled={isSubmitting} /> : <Input type="password" autoComplete="off" value={confirmPass} onChange={e => setConfirmPass(e.target.value)} required className="h-11 rounded-xl text-base" />}
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/40 text-xs text-rose-600 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          <DialogFooter className="!flex !flex-row !justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting} onClick={()=>handleClose()}
              className="!w-auto rounded-full px-4 cursor-pointer"
            >
              {t("security.dialog.cancel", "Cancel")}
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || (hasExistingCustom && !currentPass) || newPass !== confirmPass || (format === "pin" ? newPass.length !== pinLength : newPass.length < 6)}
              className="!w-auto rounded-full px-4 bg-primary text-primary-foreground cursor-pointer"
            >
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <span>{t("security.dialog.save", "Save Passcode")}</span>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
