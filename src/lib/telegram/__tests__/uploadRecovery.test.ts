import { describe, expect, it } from "vitest";
import { recoverTaggedUploads } from "../uploadRecovery";

const uploadId = "12345678-1234-4234-8234-123456789abc";
function segment(id: number, seg: number, overrides = {}) {
  const prefix = seg === 0 ? "teledrive_file:" : "teledrive_file_part:";
  return {
    id,
    message: prefix + JSON.stringify({ folder: "/Videos", uploadId, name: "clip.mp4", seg, totalSegs: 2, ...overrides }),
    media: { document: { size: 100, mimeType: "video/mp4" } },
  };
}

describe("raw upload recovery", () => {
  it("recovers all ordered segments with the full file size", () => {
    expect(recoverTaggedUploads([segment(42, 1), segment(40, 0)], "channel")).toMatchObject([{
      messageId: 40,
      size: 200,
      name: "clip.mp4",
      segments: [{ messageId: 40, size: 100 }, { messageId: 42, size: 100 }],
    }]);
  });

  it("skips incomplete, unrelated, duplicate, and legacy multipart records", () => {
    expect(recoverTaggedUploads([segment(40, 0)], "channel")).toEqual([]);
    expect(recoverTaggedUploads([
      segment(40, 0), segment(42, 1, { uploadId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    ], "channel")).toEqual([]);
    expect(recoverTaggedUploads([segment(40, 0), segment(42, 1), segment(43, 1)], "channel")).toEqual([]);
    expect(recoverTaggedUploads([
      segment(40, 0, { uploadId: undefined }), segment(42, 1, { uploadId: undefined }),
    ], "channel")).toEqual([]);
  });

  it("keeps encrypted plaintext size separate from the wire sizes", () => {
    const enc = { v: 1, s: "salt", plainSize: 150 };
    expect(recoverTaggedUploads([segment(40, 0, { enc }), segment(42, 1, { enc })], "channel"))
      .toMatchObject([{ size: 150, enc, segments: [{ size: 100 }, { size: 100 }] }]);
  });
});
