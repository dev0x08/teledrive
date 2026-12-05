import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, platform } = vi.hoisted(() => ({ invoke: vi.fn(), platform: vi.fn(()=>"desktop") }));
vi.mock("@/lib/platform",()=>({getPlatform:platform}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/runtime/bridge", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/runtime/bridge")>(), isTauriRuntime: () => true }));

import { useAppLockStore } from "../appLockStore";

describe("useAppLockStore", () => {
  let mockVault: Record<string, string> = {};

  beforeEach(() => {
    mockVault = {};
    platform.mockReturnValue("desktop");
    invoke.mockReset();
    invoke.mockImplementation(async (command: string, args: any) => {
      if (command === "save_vault_value") {
        mockVault[args.key] = args.value;
        return null;
      }
      if (command === "load_vault_value") {
        return mockVault[args.key] ?? null;
      }
      if (command === "delete_vault_value") {
        delete mockVault[args.key];
        return null;
      }
      if (command === "check_biometrics_available") {
        return { available: true, biometry_type: "touch_id" };
      }
      if (command === "authenticate_device_owner") {
        return true;
      }
      return null;
    });

    useAppLockStore.setState({
      isInitialized: false,
      isConfigured: false,
      enabled: false,
      isLocked: false,
      failedAttempts: 0,
      lockoutRemainingSec: 0,
      storedConfig: null,
      biometricsAvailable:false,
      biometricsType:"none",
      mode:"device_biometric",
    });
  });

  it("initializes as unconfigured when no vault entry exists", async () => {
    await useAppLockStore.getState().init();
    const state = useAppLockStore.getState();

    expect(state.isInitialized).toBe(true);
    expect(state.isConfigured).toBe(false);
    expect(state.enabled).toBe(false);
    expect(state.isLocked).toBe(false);
  });

  it("enables device biometrics mode and handles lock/unlock", async () => {
    const success = await useAppLockStore.getState().enableDeviceBiometrics({ autoLockMinutes: 5 });
    expect(success).toBe(true);

    const state = useAppLockStore.getState();
    expect(state.enabled).toBe(true);
    expect(state.mode).toBe("device_biometric");

    // Lock the app
    useAppLockStore.getState().lockNow();
    expect(useAppLockStore.getState().isLocked).toBe(true);

    // Unlock with biometrics
    const unlocked = await useAppLockStore.getState().unlockWithBiometrics();
    expect(unlocked).toBe(true);
    expect(useAppLockStore.getState().isLocked).toBe(false);
  });

  it("rejects unlock if the locked configuration is missing", async () => {
    useAppLockStore.setState({ enabled: true, isLocked: true, mode: "custom_passcode", storedConfig: null });
    expect((await useAppLockStore.getState().unlockWithPasscode("1234")).success).toBe(false);
    expect(await useAppLockStore.getState().unlockWithBiometrics()).toBe(false);
    expect(useAppLockStore.getState().isLocked).toBe(true);
  });

  it("sets custom PIN and verifies unlockWithPasscode", async () => {
    const success = await useAppLockStore.getState().setCustomPasscode("135790", "pin");
    expect(success).toBe(true);

    useAppLockStore.getState().lockNow();
    expect(useAppLockStore.getState().isLocked).toBe(true);

    // Wrong PIN
    const wrongRes = await useAppLockStore.getState().unlockWithPasscode("999999");
    expect(wrongRes.success).toBe(false);
    expect(wrongRes.error).toBe("invalid_passcode");
    expect(useAppLockStore.getState().isLocked).toBe(true);
    expect(useAppLockStore.getState().failedAttempts).toBe(1);

    // Correct PIN
    const rightRes = await useAppLockStore.getState().unlockWithPasscode("135790");
    expect(rightRes.success).toBe(true);
    expect(useAppLockStore.getState().isLocked).toBe(false);
    expect(useAppLockStore.getState().failedAttempts).toBe(0);
  });

  it.each(["123456", "01234567"])("handles PIN %s with dynamic length", async (pin) => {
    const success = await useAppLockStore.getState().setCustomPasscode(pin, "pin");
    expect(success).toBe(true);
    expect(useAppLockStore.getState().pinLength).toBe(pin.length);

    useAppLockStore.getState().lockNow();
    expect(useAppLockStore.getState().isLocked).toBe(true);

    const rightRes = await useAppLockStore.getState().unlockWithPasscode(pin);
    expect(rightRes.success).toBe(true);
    expect(useAppLockStore.getState().isLocked).toBe(false);
  });

  it.each(["1234", "12345", "1234567", "123456789", "abcdef"])("rejects new invalid PIN %s", async (pin) => {
    expect(await useAppLockStore.getState().setCustomPasscode(pin, "pin")).toBe(false);
    expect(useAppLockStore.getState().storedConfig).toBeNull();
  });

  it("disables app lock cleanly", async () => {
    await useAppLockStore.getState().enableDeviceBiometrics();
    expect(useAppLockStore.getState().enabled).toBe(true);

    await useAppLockStore.getState().disableAppLock();
    const state = useAppLockStore.getState();
    expect(state.enabled).toBe(false);
    expect(state.isConfigured).toBe(false);
    expect(state.isLocked).toBe(false);
  });
  it("requires a recovery PIN before enabling biometrics on iOS",async()=>{
    platform.mockReturnValue("ios");
    await useAppLockStore.getState().init();
    expect(await useAppLockStore.getState().enableDeviceBiometrics()).toBe(false);
    expect(useAppLockStore.getState().enabled).toBe(false);
    expect(await useAppLockStore.getState().setCustomPasscode("135790","pin")).toBe(true);
    const prior=useAppLockStore.getState().storedConfig;
    expect(await useAppLockStore.getState().enableDeviceBiometrics()).toBe(true);
    expect(useAppLockStore.getState().storedConfig).toMatchObject({mode:"custom_passcode",allowBiometricFallback:true,canaryCiphertextB64:prior?.canaryCiphertextB64});
    useAppLockStore.getState().lockNow();
    invoke.mockImplementationOnce(async()=>false);
    expect(await useAppLockStore.getState().unlockWithBiometrics()).toBe(false);
    expect(useAppLockStore.getState().isLocked).toBe(true);
    expect((await useAppLockStore.getState().unlockWithPasscode("135790")).success).toBe(true);
  });
  it("keeps recovery PIN if biometric activation is declined",async()=>{
    platform.mockReturnValue("ios");
    await useAppLockStore.getState().init();
    await useAppLockStore.getState().setCustomPasscode("01234567","pin");
    invoke.mockImplementationOnce(async()=>false);
    expect(await useAppLockStore.getState().enableDeviceBiometrics()).toBe(false);
    expect(useAppLockStore.getState().storedConfig?.mode).toBe("custom_passcode");
    useAppLockStore.getState().lockNow();
    expect(await useAppLockStore.getState().disableAppLock()).toBe(false);
    expect((await useAppLockStore.getState().unlockWithPasscode("01234567")).success).toBe(true);
  });
  it("preserves PIN and auto lock settings on method change",async()=>{
    await useAppLockStore.getState().init();
    await useAppLockStore.getState().setCustomPasscode("123456","pin",{autoLockMinutes:10});
    await useAppLockStore.getState().enableDeviceBiometrics();
    await useAppLockStore.getState().updateSettings({allowBiometricFallback:false});
    expect(useAppLockStore.getState().autoLockMinutes).toBe(10);
    useAppLockStore.getState().lockNow();
    expect((await useAppLockStore.getState().unlockWithPasscode("123456")).success).toBe(true);
  });

});
