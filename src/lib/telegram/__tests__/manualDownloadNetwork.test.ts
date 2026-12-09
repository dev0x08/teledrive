import { afterEach, describe, expect, it, vi } from "vitest";
import { createDownloadNetworkGate } from "../manualDownloadNetwork";
import { refreshNetwork } from "../autoDownloadPolicy";
import { askCellularConsent } from "../streamingPolicy";

vi.mock("@/lib/platform", () => ({ getPlatform: () => "ios" }));
vi.mock("@/lib/runtime/bridge", () => ({ isTauriRuntime: () => true }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: { getState: () => ({ phoneNumber: "+1000", sessionString: "active" }) },
}));
vi.mock("sonner", () => ({ toast: { info: vi.fn() } }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("../autoDownloadPolicy", () => ({ refreshNetwork: vi.fn() }));
vi.mock("../streamingPolicy", () => ({ askCellularConsent: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("manual iOS downloads", () => {
  it("requires per-download consent before using cellular", async () => {
    vi.mocked(refreshNetwork).mockResolvedValue("cellular");
    vi.mocked(askCellularConsent).mockResolvedValue(false);
    await expect(createDownloadNetworkGate("photo.jpg", 1024)!()).rejects.toHaveProperty("name", "AbortError");
    expect(askCellularConsent).toHaveBeenCalledWith("photo.jpg", 1024, expect.any(AbortSignal), "download");

    vi.mocked(askCellularConsent).mockResolvedValue(true);
    const check = createDownloadNetworkGate("clip.mp4", 2048)!;
    await check();
    await check();
    expect(askCellularConsent).toHaveBeenCalledTimes(2);
  });

  it("pauses after switching from Wi-Fi to data and resumes on Wi-Fi", async () => {
    vi.useFakeTimers();
    vi.mocked(refreshNetwork).mockResolvedValue("wifi");
    const check = createDownloadNetworkGate("clip.mp4", 2048)!;
    await check();

    vi.mocked(refreshNetwork).mockResolvedValue("cellular");
    let resumed = false;
    const pending = check().then(() => { resumed = true; });
    await vi.advanceTimersByTimeAsync(1000);
    expect(resumed).toBe(false);
    expect(askCellularConsent).not.toHaveBeenCalled();

    vi.mocked(refreshNetwork).mockResolvedValue("wifi");
    await vi.advanceTimersByTimeAsync(500);
    await pending;
    expect(resumed).toBe(true);
  });
});
