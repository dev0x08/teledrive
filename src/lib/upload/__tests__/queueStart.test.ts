import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { processQueue } from "../uploadManager";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("@/lib/secure/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/secure/vault")>()),
  getSecret: async () => "-1001",
}));

afterEach(() => vi.unstubAllGlobals());

it.each(["pause", "session", "index"])("revalidates %s before claiming a pending upload", async (change) => {
  vi.stubGlobal("navigator", { onLine: true });
  useAuthStore.setState({ isAuthenticated: true, phoneNumber: "+1001", sessionString: "original" });
  useFileStore.setState({
    bootstrapComplete: true, indexLoadState: "ready",
    uploadQueue: [{ id: "pending", name: "file.txt", size: 1, status: "pending", progress: 0 }],
  });
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    if ("state" in (args ?? {}) && String((args as { state: string }).state).startsWith("PROCESS_QUEUE: Starting")) {
      if (change === "pause") useFileStore.getState().updateQueueItem("pending", { paused: true });
      if (change === "session") useAuthStore.setState({ sessionString: "replacement" });
      if (change === "index") useFileStore.setState({ indexLoadState: "loading" });
    }
    return undefined as never;
  });

  await processQueue();
  expect(useFileStore.getState().uploadQueue[0]?.status).toBe("pending");
});
