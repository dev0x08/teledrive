import { createDownloadWriteId } from "./downloadDestination";
import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/lib/logger";
import i18n from "@/i18n";
import { discardDownloadFile } from "./downloadStreamWriter";

const CHUNK_SIZE = 512 * 1024;

/** Writes binary data in bounded chunks through the native temporary-file writer. */
export async function saveBinaryFile(
  filePath: string,
  data: Uint8Array | ArrayBuffer | any
): Promise<void> {
  // Normalize input into a Uint8Array
  let bytes: Uint8Array;
  if (data instanceof Uint8Array) {
    bytes = data;
  } else if (data instanceof ArrayBuffer) {
    bytes = new Uint8Array(data);
  } else if (Array.isArray(data)) {
    bytes = new Uint8Array(data);
  } else if (data && typeof data === "object" && data.buffer instanceof ArrayBuffer) {
    bytes = new Uint8Array(
      data.buffer,
      typeof data.byteOffset === "number" ? data.byteOffset : 0,
      typeof data.byteLength === "number" ? data.byteLength : data.buffer.byteLength
    );
  } else if (data && typeof data === "object" && Array.isArray((data as any).data)) {
    bytes = new Uint8Array((data as any).data);
  } else {
    bytes = new Uint8Array(data);
  }

  const writeId = createDownloadWriteId();

  try {
    let offset = 0;
    do {
      const end = Math.min(offset + CHUNK_SIZE, bytes.byteLength);
      await invoke("write_file_chunk", {
        path: filePath,
        data: Array.from(bytes.subarray(offset, end)),
        append: offset > 0,
        writeId: writeId,
        done: end >= bytes.byteLength,
      });
      offset = end;
    } while (offset < bytes.byteLength);
  } catch (nativeErr: any) {
    await discardDownloadFile(filePath, writeId);
    logger.warn("[safeFileWriter] Native writer error, attempting fallback:", nativeErr);

    // Fallback: try plugin-fs if available in this environment
    try {
      const { writeFile } = await import("@tauri-apps/plugin-fs");
      await writeFile(filePath, bytes);
    } catch (fallbackErr: any) {
      logger.error("[safeFileWriter] Both native writer and fallback failed:", fallbackErr);
      throw new Error(
        i18n.t("messages:storage.saveFailed", { path: filePath })
      );
    }
  }
}
