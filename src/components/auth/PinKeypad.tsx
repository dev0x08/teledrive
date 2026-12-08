import { useEffect } from "react";
import { Delete, CornerDownLeft } from "lucide-react";
import { useTranslation } from "react-i18next";

interface PinKeypadProps {
  onDigit: (digit: string) => void;
  onBackspace: () => void;
  onSubmit: () => void;
  disabled?: boolean;
  canSubmit?: boolean;
}

const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

export function PinKeypad({ onDigit, onBackspace, onSubmit, disabled = false, canSubmit = true }: PinKeypadProps) {
  const { t } = useTranslation("settings");

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (disabled || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        onDigit(event.key);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        onBackspace();
      } else if (event.key === "Enter" && canSubmit && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        onSubmit();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [disabled, canSubmit, onDigit, onBackspace, onSubmit]);

  return (
    <div className="td-pin-keypad">
      {DIGITS.map((digit) => (
        <button key={digit} type="button" disabled={disabled} onClick={() => onDigit(digit)} className="td-pin-key">
          {digit}
        </button>
      ))}
      <button type="button" disabled={disabled} onClick={onBackspace} aria-label={t("security.lockScreen.deleteDigit")} className="td-pin-key td-pin-key-action">
        <Delete aria-hidden="true" className="size-5" />
      </button>
      <button type="button" disabled={disabled} onClick={() => onDigit("0")} className="td-pin-key">0</button>
      <button type="button" disabled={disabled || !canSubmit} onClick={onSubmit} aria-label={t("security.lockScreen.unlockBtn")} className="td-pin-key td-pin-key-enter">
        <CornerDownLeft aria-hidden="true" className="size-5" />
      </button>
    </div>
  );
}
