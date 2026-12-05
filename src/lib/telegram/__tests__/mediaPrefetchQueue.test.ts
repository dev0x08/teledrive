import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { invoke } from "@tauri-apps/api/core";
import { MEDIA_BLOCK, setMediaBudget } from "../mediaDiskCache";
import { enqueueMedia, removeCachedMedia, useMediaPrefetch } from "../mediaPrefetch";
import type { TeleFile } from "@/lib/types";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => []),
}));
vi.mock("@/lib/runtime/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runtime/bridge")>()),
  isTauriRuntime: () => true,
}));
vi.mock("@/lib/secure/folderPrivacy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/secure/folderPrivacy")>()),
  useFolderPrivacy: { getState: () => ({ account: "+15550000000", roots: [] }) },
}));

const file: TeleFile = {
  id: "photo",
  channelId: "me",
  messageId: 51,
  name: "photo.jpg",
  mime: "image/jpeg",
  size: MEDIA_BLOCK,
  folderPath: "/",
  uploadedAt: 1,
};
const account = "+15550000000";

describe("media prefetch queue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    useAuthStore.setState({ phoneNumber: account, sessionString: "original", isAuthenticated: false });
    useAppLockStore.setState({ isLocked: false });
  });

  it.each(["session", "lock"])("does not delete cached files after a %s change", async (change) => {
    const removal = removeCachedMedia(account, ["image"]);
    if (change === "session") useAuthStore.setState({ sessionString: "replacement" });
    else useAppLockStore.setState({ isLocked: true });

    await expect(removal).rejects.toThrow("Cache unavailable");
    expect(invoke).not.toHaveBeenCalledWith("remove_media_cache", expect.anything());
  });

  afterEach(() => {
    useAuthStore.setState({ phoneNumber: null });
    vi.unstubAllGlobals();
  });

  it("only queues explicitly requested offline media and never restores old automatic jobs", async () => {
    enqueueMedia(account,"me",[file]);
    expect(useMediaPrefetch.getState().files).toBe(0);
    enqueueMedia(account,"me",[file],true);
    expect(useMediaPrefetch.getState().files).toBe(1);
    await removeCachedMedia(account,["image"]);
    expect(useMediaPrefetch.getState().files).toBe(0);
    enqueueMedia(account,"me",[file]);
    expect(useMediaPrefetch.getState().files).toBe(0);
    enqueueMedia(account,"me",[file],true);
    expect(useMediaPrefetch.getState().files).toBe(1);
  });
  it("rejects offline jobs that cannot fit in the disk budget instead of downloading only a prefix",()=>{
    const gib=1024**3;
    setMediaBudget(account,2);
    enqueueMedia(account,"me",[{...file,size:3*gib,mime:"video/mp4",name:"video.mp4"}],true);
    expect(useMediaPrefetch.getState().planned).toBe(0);
  });
});
