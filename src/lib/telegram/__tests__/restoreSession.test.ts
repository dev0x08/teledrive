import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { Api } from "telegram";
import { restoreSession } from "../restoreSession";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) =>
    cmd === "load_session" ? { session: "saved-session", phone: "+12345" } : undefined
  ),
}));
vi.mock("../client", () => ({
  initClient: vi.fn(),
  getClient: () => ({ invoke: rpc }),
}));
vi.mock("../../runtime/bridge", () => ({ logVaultState: vi.fn() }));
vi.mock("../../secure/vault", () => ({ getSecret: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReset();
});

it("keeps the saved session when the authorization RPC times out", async () => {
  rpc.mockRejectedValue(new Error("network timeout"));
  await expect(restoreSession()).resolves.toBe(false);
  expect(rpc).toHaveBeenCalledWith(expect.any(Api.updates.GetState));
  expect(invoke).not.toHaveBeenCalledWith("clear_session");
});

it("clears the saved session when Telegram confirms revocation", async () => {
  rpc.mockRejectedValue({ errorMessage: "SESSION_REVOKED" });
  await expect(restoreSession()).resolves.toBe(false);
  expect(invoke).toHaveBeenCalledWith("clear_session");
});
