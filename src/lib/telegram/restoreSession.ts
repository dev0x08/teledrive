import { Api } from "telegram";
import { initClient, getClient } from "./client";
import { logger } from "@/lib/logger";
import { useAuthStore } from "../../stores/authStore";
import {
  getSecret,
  VAULT_KEY_API_ID,
  VAULT_KEY_API_HASH,
} from "../secure/vault";
import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_API_ID, DEFAULT_API_HASH } from "./config";
import { logVaultState } from "../runtime/bridge";

/**
 * Attempts to restore a previously saved Telegram session.
 *
 * Session token is stored via a dedicated Rust command (save_session) which
 * writes a simple JSON file in the app data dir. This is reliable and survives
 * dev-server restarts without any Stronghold overhead.
 *
 * Credentials (API ID / API Hash) are still read from the Stronghold vault so
 * users who configure custom credentials retain that preference.
 */
export async function restoreSession(): Promise<boolean> {
  logger.log("restoreSession: Starting session restoration...");
  try {
    // ── 1. Load the session token from the file-backed store ──────────────────
    let sessionString: string | null = null;
    let phoneNumber: string = "";

    try {
      const stored = await invoke<{ session: string | null; phone: string | null }>(
        "load_session"
      );
      sessionString = stored?.session ?? null;
      phoneNumber   = stored?.phone   ?? "";
      const maskedPhone = phoneNumber ? phoneNumber.slice(0, 4) + "****" + phoneNumber.slice(-4) : "empty";
      await logVaultState(
        `RESTORE_LAUNCH: hasSession=${!!sessionString} sessionLen=${sessionString?.length ?? 0} phone=${maskedPhone}`
      );
    } catch (loadErr: any) {
      await logVaultState(
        `RESTORE_LOAD_ERR: ${loadErr?.message ?? JSON.stringify(loadErr)}`
      );
      // If we can't load, fall through and return false
      return false;
    }

    if (!sessionString) {
      await logVaultState("RESTORE_DONE: No session stored.");
      return false;
    }

    // ── 2. Resolve API credentials (vault or built-in defaults) ───────────────
    let apiId   = DEFAULT_API_ID;
    let apiHash = DEFAULT_API_HASH;
    try {
      const storedApiIdStr  = await getSecret(VAULT_KEY_API_ID);
      const storedApiHash   = await getSecret(VAULT_KEY_API_HASH);
      if (storedApiIdStr) {
        const parsed = parseInt(storedApiIdStr, 10);
        if (!isNaN(parsed)) apiId = parsed;
      }
      if (storedApiHash) apiHash = storedApiHash;
    } catch {
      // Vault unavailable — built-in defaults already set above
    }

    // Set credentials in Zustand store
    useAuthStore.getState().setCredentials(apiId, apiHash);

    // ── 3. Re-initialise the Telegram client and verify the session ───────────
    await initClient(apiId, apiHash, sessionString);
    const client = getClient();

    await client.invoke(new Api.updates.GetState());
    useAuthStore.getState().setSession(sessionString, phoneNumber);
    await logVaultState("RESTORE_SUCCESS: Session restored successfully.");
    return true;
  } catch (error: any) {
    const reason = error?.errorMessage;
    if (["AUTH_KEY_UNREGISTERED", "AUTH_KEY_INVALID", "SESSION_REVOKED", "SESSION_EXPIRED", "USER_DEACTIVATED", "USER_DEACTIVATED_BAN"].includes(reason)) {
      await invoke("clear_session").catch(() => {});
      useAuthStore.getState().logout();
      await logVaultState(`RESTORE_FAIL: ${reason}. Cleared.`);
    } else {
      logger.warn("restoreSession: Authorization check failed, keeping saved session:", error);
    }
    return false;
  }
}
