import { create } from "zustand";
import { useAuthStore } from "./authStore";
import { recordSecurityEvent,type SecurityDetail } from "@/lib/secure/securityHistory";
const audit=(status:string,detail?:SecurityDetail,account=useAuthStore.getState().phoneNumber)=>recordSecurityEvent(account,status,detail);
function bioMethod(type:string):SecurityDetail["method"]{return type==="face_id"?"face_id":type==="touch_id"?"touch_id":"biometric";}
import { getPlatform } from "@/lib/platform";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { logger } from "@/lib/logger";
import {
  type AppLockMode,
  type PasscodeFormat,
  type StoredAppLockConfig,
  DEFAULT_AUTO_LOCK_MINUTES,
  loadAppLockConfig,
  saveAppLockConfig,
  clearAppLockConfig,
  createBiometricConfig,
  createPasscodeConfig,
  verifyPasscode,
  calculateLockoutPenalty,
} from "@/lib/secure/appLock";

export interface BiometricInfo {
  available: boolean;
  biometry_type: "touch_id" | "face_id" | "system_password" | "generic_biometric" | "none";
}

export interface AppLockStoreState {
  isInitialized: boolean;
  isConfigured: boolean;
  enabled: boolean;
  isLocked: boolean;
  lockReason: "manual" | "background";
  mode: AppLockMode;
  passcodeFormat: PasscodeFormat;
  pinLength: number;
  autoLockMinutes: number;
  lockOnMinimize: boolean;
  privacyShield: boolean;
  failedAttempts: number;
  lockoutRemainingSec: number;
  biometricsAvailable: boolean;
  biometricsType: string;
  storedConfig: StoredAppLockConfig | null;

  // Actions
  init: () => Promise<void>;
  enableDeviceBiometrics: (options?: Partial<StoredAppLockConfig>) => Promise<boolean>;
  setCustomPasscode: (
    passcode: string,
    format: PasscodeFormat,
    options?: Partial<StoredAppLockConfig>
  ) => Promise<boolean>;
  disableAppLock: () => Promise<boolean>;
  updateSettings: (partial: Partial<StoredAppLockConfig>) => Promise<void>;
  unlockWithBiometrics: () => Promise<boolean>;
  unlockWithPasscode: (
    passcode: string
  ) => Promise<{ success: boolean; error?: "cooldown" | "invalid_passcode"; lockoutSec?: number }>;
  lockNow: (reason?: "manual"|"idle"|"background") => void;
  lockForBackground: () => void;
  resetAppLockOnLogout: () => Promise<void>;
}

let lockoutTimer: ReturnType<typeof setInterval> | null = null;

export const useAppLockStore = create<AppLockStoreState>((set, get) => ({
  isInitialized: false,
  isConfigured: false,
  enabled: false,
  isLocked: false,
  lockReason: "manual",
  mode: "device_biometric",
  passcodeFormat: "pin",
  pinLength: 4,
  autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
  lockOnMinimize: false,
  privacyShield: true,
  failedAttempts: 0,
  lockoutRemainingSec: 0,
  biometricsAvailable: false,
  biometricsType: "none",
  storedConfig: null,

  init: async () => {
    let bioInfo: BiometricInfo = { available: false, biometry_type: "none" };

    if (isTauriRuntime()) {
      try {
        bioInfo = await invoke<BiometricInfo>("check_biometrics_available");
      } catch (err) {
        logger.warn("[AppLock] check_biometrics_available failed:", err);
      }
    }

    const config = await loadAppLockConfig();

    if (!config || !config.enabled) {
      set({
        isInitialized: true,
        isConfigured: Boolean(config),
        enabled: false,
        isLocked: false,
        biometricsAvailable: bioInfo.available,
        biometricsType: bioInfo.biometry_type,
        storedConfig: config,
      });
      return;
    }

    // App lock is enabled!
    const now = Date.now();
    let lockoutRemaining = 0;
    if (config.lockoutUntilMs > now) {
      lockoutRemaining = Math.ceil((config.lockoutUntilMs - now) / 1000);
      startLockoutCountdown(config.lockoutUntilMs);
    }

    set({
      isInitialized: true,
      isConfigured: true,
      enabled: true,
      isLocked: true, // Lock immediately on fresh launch
      lockReason: "manual",
      mode: config.mode,
      passcodeFormat: config.passcodeFormat ?? "pin",
      pinLength: config.pinLength ?? 4,
      autoLockMinutes: getPlatform() !== "desktop" && ![0, 5, 10, 30].includes(config.autoLockMinutes) ? 5 : config.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES,
      lockOnMinimize: config.lockOnMinimize ?? false,
      privacyShield: config.privacyShield ?? true,
      failedAttempts: config.failedAttempts ?? 0,
      lockoutRemainingSec: lockoutRemaining,
      biometricsAvailable: bioInfo.available,
      biometricsType: bioInfo.biometry_type,
      storedConfig: config,
    });
    audit("locked",{reason:"startup"});
  },

  enableDeviceBiometrics: async (options) => {
    // On mobile a verified app PIN must exist before enabling biometric convenience.
    const initial=get().storedConfig;
    const account=useAuthStore.getState().phoneNumber;
    if(get().isLocked)return false;
    if(getPlatform()!=="desktop"&&initial?.mode!=="custom_passcode")return false;
    if(initial?.mode==="custom_passcode"){
      await get().updateSettings({allowBiometricFallback:true});
      return Boolean(get().storedConfig?.allowBiometricFallback);
    }
    // Native authentication must actually succeed before enabling biometric lock.
    if (!isTauriRuntime()) return false;
    // If running in Tauri, attempt a test prompt to ensure device credentials work
    if (isTauriRuntime()) {
      try {
        const ok = await invoke<boolean>("authenticate_device_owner", {
          reason: "Enable TeleDrive App Lock",
        });
        if (!ok) return false;
      } catch (err) {
        logger.error("[AppLock] Device biometric verification failed on enable:", err);
        return false;
      }
    }

    const current = get().storedConfig;
    if(current!==initial||get().isLocked)return false;
    const config = createBiometricConfig({
      autoLockMinutes: options?.autoLockMinutes ?? current?.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES,
      lockOnMinimize: options?.lockOnMinimize ?? current?.lockOnMinimize ?? false,
      privacyShield: options?.privacyShield ?? current?.privacyShield ?? true,
    });

    await saveAppLockConfig(config);

    set({
      isConfigured: true,
      enabled: true,
      mode: "device_biometric",
      autoLockMinutes: config.autoLockMinutes,
      lockOnMinimize: config.lockOnMinimize,
      privacyShield: config.privacyShield,
      failedAttempts: 0,
      lockoutRemainingSec: 0,
      storedConfig: config,
    });

    audit("enabled",{method:"device_auth"},account);
    return true;
  },

  setCustomPasscode: async (passcode, format, options) => {
    if(get().isLocked)return false;
    if (format === "pin" && !/^(?:[0-9]{6}|[0-9]{8})$/.test(passcode)) return false;
    const current = get().storedConfig;
    const account=useAuthStore.getState().phoneNumber;
    const config = await createPasscodeConfig(passcode, format, {
      autoLockMinutes: options?.autoLockMinutes ?? current?.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES,
      lockOnMinimize: options?.lockOnMinimize ?? current?.lockOnMinimize ?? false,
      privacyShield: options?.privacyShield ?? current?.privacyShield ?? true,
    });

    config.allowBiometricFallback=current?.mode==="custom_passcode"&&Boolean(current.allowBiometricFallback);
    if(get().isLocked||get().storedConfig!==current)return false;
    await saveAppLockConfig(config);

    set({
      isConfigured: true,
      enabled: true,
      mode: "custom_passcode",
      passcodeFormat: format,
      pinLength: format === "pin" ? passcode.length : 4,
      autoLockMinutes: config.autoLockMinutes,
      lockOnMinimize: config.lockOnMinimize,
      privacyShield: config.privacyShield,
      failedAttempts: 0,
      lockoutRemainingSec: 0,
      storedConfig: config,
    });

    audit(current?.mode==="custom_passcode"?"passcodeChanged":"passcodeCreated",{method:format==="pin"?"pin":"passphrase",...(format==="pin"?{pinLength:passcode.length}:{})},account);
    if(!current?.enabled)audit("enabled",{method:format==="pin"?"pin":"passphrase"},account);
    return true;
  },

  disableAppLock: async () => {
    if(get().isLocked)return false;
    const account=useAuthStore.getState().phoneNumber;
    await clearAppLockConfig();
    if (lockoutTimer) {
      clearInterval(lockoutTimer);
      lockoutTimer = null;
    }
    set({
      isConfigured: false,
      enabled: false,
      isLocked: false,
      failedAttempts: 0,
      lockoutRemainingSec: 0,
      storedConfig: null,
    });
    audit("disabled",undefined,account);
    return true;
  },

  updateSettings: async (partial) => {
    const current = get().storedConfig;
    const account=useAuthStore.getState().phoneNumber;
    if (!current) return;
    if (get().isLocked) return;
    if (partial.allowBiometricFallback === true) {
      if (!get().biometricsAvailable || current.mode !== "custom_passcode" || !isTauriRuntime()) return;
      try { if (!await invoke<boolean>("authenticate_device_owner", { reason: "Enable biometric unlock", biometricsOnly: true })) return; } catch { return; }
      if (get().isLocked || get().storedConfig !== current) return;
    }
    const updated: StoredAppLockConfig = {
      ...current,
      ...(partial.autoLockMinutes!==undefined?{autoLockMinutes:partial.autoLockMinutes}:{}),
      ...(partial.lockOnMinimize!==undefined?{lockOnMinimize:partial.lockOnMinimize}:{}),
      ...(partial.privacyShield!==undefined?{privacyShield:partial.privacyShield}:{}),
      ...(partial.allowBiometricFallback!==undefined&&current.mode==="custom_passcode"?{allowBiometricFallback:partial.allowBiometricFallback}:{}),
      updatedAt: Date.now(),
    };
    await saveAppLockConfig(updated);
    set({
      autoLockMinutes: updated.autoLockMinutes,
      lockOnMinimize: updated.lockOnMinimize,
      privacyShield: updated.privacyShield,
      storedConfig: updated,
    });
    if(Boolean(current.allowBiometricFallback)!==Boolean(updated.allowBiometricFallback))audit(updated.allowBiometricFallback?"bioEnabled":"bioDisabled",{method:bioMethod(get().biometricsType)},account);
    if(current.autoLockMinutes!==updated.autoLockMinutes)audit("timeoutChanged",{minutes:updated.autoLockMinutes},account);
    if(current.privacyShield!==updated.privacyShield)audit("privacyChanged",{enabled:updated.privacyShield},account);
  },

  unlockWithBiometrics: async () => {
    const state = get();
    const account=useAuthStore.getState().phoneNumber;
    const method=state.mode==="device_biometric"?"device_auth":bioMethod(state.biometricsType);
    if (!state.enabled || !state.isLocked) return true;

    if (!state.storedConfig || (state.mode !== "device_biometric" && (!state.biometricsAvailable || !state.storedConfig.allowBiometricFallback)) || state.lockoutRemainingSec > 0 || state.storedConfig.lockoutUntilMs > Date.now()) return false;

    if (isTauriRuntime()) {
      try {
        const ok = await invoke<boolean>("authenticate_device_owner", {
          reason: "Unlock TeleDrive",
          biometricsOnly: state.mode === "custom_passcode",
        });
        if (ok && get().storedConfig === state.storedConfig && get().enabled && get().isLocked) {
          if (state.storedConfig && state.storedConfig.failedAttempts > 0) {
            const updated = { ...state.storedConfig, failedAttempts: 0, lockoutUntilMs: 0 };
            await saveAppLockConfig(updated);
            set({ storedConfig: updated, failedAttempts: 0, lockoutRemainingSec: 0 });
          }
          set({ isLocked: false });
          audit("unlocked",{method},account);
          return true;
        }
      } catch (err) {
        logger.warn("[AppLock] Biometric unlock rejected or failed:", err);
      }
      if(get().isLocked&&get().storedConfig===state.storedConfig)audit("bioFailed",{method},account);
      return false;
    }

    return false;
  },

  unlockWithPasscode: async (passcode) => {
    const state = get();
    const account=useAuthStore.getState().phoneNumber;
    const method=state.passcodeFormat==="pin"?"pin":"passphrase";
    if (!state.enabled || !state.isLocked) return { success: true };

    const now = Date.now();
    if (state.storedConfig && state.storedConfig.lockoutUntilMs > now) {
      const remaining = Math.ceil((state.storedConfig.lockoutUntilMs - now) / 1000);
      return { success: false, error: "cooldown", lockoutSec: remaining };
    }

    if (!state.storedConfig || state.mode !== "custom_passcode") {
      return { success: false, error: "invalid_passcode" };
    }

    const isValid = await verifyPasscode(passcode, state.storedConfig);

    if (get().storedConfig !== state.storedConfig || !get().isLocked) return { success: false, error: "invalid_passcode" };
    if (isValid) {
      const updated: StoredAppLockConfig = {
        ...state.storedConfig,
        recoveryEpoch: crypto.randomUUID(),
        failedAttempts: 0,
        lockoutUntilMs: 0,
      };
      await saveAppLockConfig(updated);
      set({
        isLocked: false,
        failedAttempts: 0,
        lockoutRemainingSec: 0,
        storedConfig: updated,
      });
      if(account)void import("@/lib/secure/recoveryDelay").then(m=>m.clearRecoveryRequests(account)).catch(()=>{});
      audit("unlocked",{method},account);
      return { success: true };
    }

    // Passcode incorrect!
    const newFailures = (state.storedConfig.failedAttempts || 0) + 1;
    const penaltyMs = calculateLockoutPenalty(newFailures);
    const lockoutUntilMs = penaltyMs > 0 ? now + penaltyMs : 0;
    const lockoutSec = Math.ceil(penaltyMs / 1000);

    const updated: StoredAppLockConfig = {
      ...state.storedConfig,
      failedAttempts: newFailures,
      lockoutUntilMs,
    };
    await saveAppLockConfig(updated);

    if (lockoutUntilMs > 0) {
      startLockoutCountdown(lockoutUntilMs);
    }

    set({
      failedAttempts: newFailures,
      lockoutRemainingSec: lockoutSec,
      storedConfig: updated,
    });

    audit("failed",{method,attempts:newFailures,...(lockoutSec>0?{cooldownSec:lockoutSec}:{})},account);
    return {
      success: false,
      error: lockoutSec > 0 ? "cooldown" : "invalid_passcode",
      lockoutSec,
    };
  },

  lockNow: (reason="manual") => {
    if (get().enabled&&!get().isLocked){set({ isLocked: true, lockReason: reason==="background"?"background":"manual" });audit("locked",{reason});}
  },
  lockForBackground: () => {
    if (get().enabled && !get().isLocked){set({ isLocked: true, lockReason: "background" });audit("locked",{reason:"background"});}
  },

  resetAppLockOnLogout: async () => {
    await clearAppLockConfig();
    if (lockoutTimer) {
      clearInterval(lockoutTimer);
      lockoutTimer = null;
    }
    set({
      isConfigured: false,
      enabled: false,
      isLocked: false,
      failedAttempts: 0,
      lockoutRemainingSec: 0,
      storedConfig: null,
    });
  },
}));

function startLockoutCountdown(lockoutUntilMs: number) {
  if (lockoutTimer) {
    clearInterval(lockoutTimer);
  }

  const update = () => {
    if(useAppLockStore.getState().storedConfig&&useAppLockStore.getState().storedConfig!.lockoutUntilMs!==lockoutUntilMs){if(lockoutTimer)clearInterval(lockoutTimer);lockoutTimer=null;return;}
    const diff = lockoutUntilMs - Date.now();
    if (diff <= 0) {
      if (lockoutTimer) clearInterval(lockoutTimer);
      lockoutTimer = null;
      useAppLockStore.setState({ lockoutRemainingSec: 0 });
    } else {
      useAppLockStore.setState({ lockoutRemainingSec: Math.ceil(diff / 1000) });
    }
  };

  update();
  lockoutTimer = setInterval(update, 1000);
}
