import { afterEach, describe, expect, it, vi } from "vitest";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { useLicenseStore } from "@/stores/licenseStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { refreshNetwork } from "@/lib/telegram/autoDownloadPolicy";
import { applyIntervalChange, checkDueBackup, ensureTickListenerStarted, stopBackupSchedule } from "../scheduler";
import { startBackup } from "../controller";
import { loadDueState } from "../schedule";
import { isIOSBackup } from "../iosSources";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("../../runtime/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../runtime/bridge")>()),
  isWebRuntime: () => false,
}));
vi.mock("../controller", () => ({ isBackupRunning: () => false, startBackup: vi.fn() }));
vi.mock("../iosSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../iosSources")>()), isIOSBackup: vi.fn(() => false),
}));
vi.mock("@/lib/telegram/autoDownloadPolicy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/telegram/autoDownloadPolicy")>()),
  refreshNetwork: vi.fn(async () => "wifi"),
}));
vi.mock("../schedule", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../schedule")>()), loadDueState: vi.fn(),
}));
vi.mock("../../secure/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../secure/vault")>()), getSecret: async () => "-1001",
}));
vi.mock("@/stores/licenseStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/licenseStore")>()), getBackupScheduleEnabledAt: () => 1,
}));

afterEach(async () => {
  await stopBackupSchedule();
  vi.mocked(isIOSBackup).mockReturnValue(false);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("backup tick listener", () => {
  it("removes a stale listener when mount, cleanup and remount overlap", async () => {
    let resolveFirst!: (unlisten: UnlistenFn) => void;
    const unlistenFirst = vi.fn();
    const unlistenSecond = vi.fn();
    vi.mocked(listen)
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(unlistenSecond);

    const firstStart = ensureTickListenerStarted();
    await stopBackupSchedule();
    await ensureTickListenerStarted();
    resolveFirst(unlistenFirst);
    await firstStart;

    expect(unlistenFirst).toHaveBeenCalledOnce();
    expect(unlistenSecond).not.toHaveBeenCalled();
    await stopBackupSchedule();
    expect(unlistenSecond).toHaveBeenCalledOnce();
  });
});

it("restarts the same interval after an overlapping stop", async () => {
  await applyIntervalChange(60);
  vi.mocked(invoke).mockClear();
  let finishStop!: () => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => {
    finishStop = () => resolve(undefined);
  }));

  const stop = stopBackupSchedule();
  const restart = applyIntervalChange(60);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("stop_backup_scheduler"));
  expect(invoke).toHaveBeenCalledTimes(1);
  finishStop();
  await Promise.all([stop, restart]);

  expect(invoke).toHaveBeenNthCalledWith(2, "start_backup_scheduler", { intervalMinutes: 60 });
});

it.each(["none", "account", "schedule", "network"])("checks the current settings after loading the backup state (%s)", async (change) => {
  useAuthStore.setState({ phoneNumber: "+1001", sessionString: "first", isAuthenticated: true });
  useFileStore.setState({ indexLoadState: "ready" });
  useLicenseStore.setState({
    license: { id: "local", plan: "PRO", purchasedAt: null, expiresAt: null, scheduledBackupIntervalMinutes: 60 },
    backupFolders: { paths: ["/documents"], excludes: [] },
  });
  let finishRead!: (value: Awaited<ReturnType<typeof loadDueState>>) => void;
  vi.mocked(loadDueState).mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
  if (change === "network") {
    vi.stubGlobal("document", { hidden: false });
    vi.mocked(isIOSBackup).mockReturnValue(true);
    vi.mocked(refreshNetwork).mockResolvedValueOnce("wifi").mockResolvedValueOnce("cellular");
    useAppLockStore.setState({ isLocked: false });
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    useEncryptionStore.setState({ masterKey: key });
  }

  const check = checkDueBackup();
  await vi.waitFor(() => expect(loadDueState).toHaveBeenCalledWith("-1001"));
  if (change === "account") useAuthStore.setState({ phoneNumber: "+1002", sessionString: "second" });
  if (change === "schedule") useLicenseStore.setState({ license: null });
  finishRead({ lastSuccessAt: Date.now() - 7_200_000, lastAttemptAt: null, lastResult: null });

  await expect(check).resolves.toBe(change === "none");
  expect(startBackup).toHaveBeenCalledTimes(change === "none" ? 1 : 0);
});
