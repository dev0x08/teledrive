import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import {
  discardDownloadFile,
  finalizeDownloadFile,
  writeDownloadChunk,
} from "../downloadStreamWriter";

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
});

describe("writeDownloadChunk", () => {
  it("streams local chunks through the native temp writer", async () => {
    await writeDownloadChunk("/tmp/file.bin", new Uint8Array([1, 2]), false, "write-id");

    expect(invokeMock).toHaveBeenCalledWith("write_file_chunk", {
      path: "/tmp/file.bin",
      writeId: "write-id",
      data: [1, 2],
      append: false,
      done: false,
      sync: false,
    });
  });

});

describe("finalizeDownloadFile", () => {
  it("commits the temporary file", async () => {
    await finalizeDownloadFile("/tmp/file.bin", "write-id");
    expect(invokeMock).toHaveBeenCalledWith("write_file_chunk", {
      path: "/tmp/file.bin",
      writeId: "write-id",
      data: [],
      append: true,
      done: true,
      sync: true,
    });


  });
});

describe("discardDownloadFile", () => {
  it("removes the temporary file", async () => {
    await discardDownloadFile("/tmp/file.bin", "write-id");
    expect(invokeMock).toHaveBeenCalledWith("write_file_chunk", {
      path: "/tmp/file.bin",
      writeId: "write-id",
      data: [],
      append: true,
      discard: true,
    });


  });

  it("does not throw when cleanup fails", async () => {
    invokeMock.mockRejectedValueOnce(new Error("boom"));
    await expect(discardDownloadFile("/tmp/file.bin", "write-id")).resolves.toBeUndefined();
  });
});
