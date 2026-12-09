import { toast } from "sonner";
import i18n from "@/i18n";
import { getPlatform } from "@/lib/platform";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { useAuthStore } from "@/stores/authStore";
import { refreshNetwork } from "./autoDownloadPolicy";
import { askCellularConsent } from "./streamingPolicy";

// FIX: A manual iOS download can use data only after consent for that transfer.
export function createDownloadNetworkGate(name: string, size: number, signal?: AbortSignal) {
  if (!isTauriRuntime() || getPlatform() !== "ios") return undefined;

  const auth = useAuthStore.getState();
  const valid = () => {
    const current = useAuthStore.getState();
    return !signal?.aborted && current.phoneNumber === auth.phoneNumber && current.sessionString === auth.sessionString;
  };

  let started = false;
  let approved = false;
  let waitingNotice = false;
  const promptSignal = signal ?? new AbortController().signal;

  return async () => {
    while (valid()) {
      const network = await refreshNetwork();
      if (!valid()) break;
      if (network === "wifi" || (approved && (network === "cellular" || network === "constrained"))) {
        started = true;
        waitingNotice = false;
        return;
      }

      if (!started && (network === "cellular" || network === "constrained")) {
        if (!await askCellularConsent(name, size, promptSignal, "download")) break;
        approved = true;
        continue;
      }

      if (!waitingNotice) {
        waitingNotice = true;
        toast.info(i18n.t("drive:media.downloadWaitingWifi"));
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new DOMException("Download cancelled", "AbortError");
  };
}
