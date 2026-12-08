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
import { TerminalPinInput } from "@/components/auth/TerminalPin";
import { useAppLockStore } from "@/stores/appLockStore";
import { toast } from "sonner";


interface ChangePasscodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  format?: "pin" | "alphanumeric";
}

export function ChangePasscodeDialog({
  open,
  onOpenChange,
  format = "pin",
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
      <DialogContent className="td-passcode-dialog max-w-sm p-4 sm:p-5 bg-popover border border-slate-200 dark:border-white/10 shadow-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2.5 mb-1">
            <div className="h-9 w-9 rounded-lg border border-border bg-accent text-primary flex items-center justify-center shrink-0">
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
              ? t("security.dialog.pinHint")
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
              {storedConfig?.passcodeFormat === "pin" ? (
                <TerminalPinInput value={currentPass} length={storedConfig.pinLength ?? 4} onChange={setCurrentPass}
                  label={t("security.dialog.currentPass")} disabled={isSubmitting} />
              ) : (
                <Input type="password" aria-label={t("security.dialog.currentPass")} autoComplete="off"
                  autoCorrect="off" autoCapitalize="none" spellCheck={false} value={currentPass} disabled={isSubmitting}
                  onChange={(event) => setCurrentPass(event.target.value)} required className="td-passphrase h-11" />
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t("security.dialog.newPass", "New Passcode")}
            </label>
            {format === "pin" ? <TerminalPinInput value={newPass} length={pinLength} onChange={setNewPass} label={t("security.dialog.newPass")} disabled={isSubmitting} /> : <Input type="password" aria-label={t("security.dialog.newPass")} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} disabled={isSubmitting} value={newPass} onChange={e => setNewPass(e.target.value)} required className="td-passphrase h-11" />}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t("security.dialog.confirmPass", "Confirm New Passcode")}
            </label>
            {format === "pin" ? <TerminalPinInput value={confirmPass} length={pinLength} onChange={setConfirmPass} label={t("security.dialog.confirmPass")} disabled={isSubmitting} /> : <Input type="password" aria-label={t("security.dialog.confirmPass")} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} disabled={isSubmitting} value={confirmPass} onChange={e => setConfirmPass(e.target.value)} required className="td-passphrase h-11" />}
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
