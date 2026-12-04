import { beginDownloadWrite } from "./downloadDestination";
import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/lib/logger";
import i18n from "@/i18n";
import {
  discardDownloadFile,
  finalizeDownloadFile,
  writeDownloadChunk,
} from "./downloadStreamWriter";

// 512KB chunk size ensures fast, reliable serialization across all platforms
const CHUNK_SIZE = 512 * 1024;

/**
 * Safely writes a binary buffer to disk.
 * Bypasses @tauri-apps/plugin-fs bugs, capability scopes, and Windows WebView2
 * binary POST payload limitations ('unexpected invoke body').
 */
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

  // Android's save dialog returns a Storage Access Framework URI (`content://…`).
  // Stream through our native Rust FD writer so large files don't blow WebView
  // postMessage limits and DocumentProviders never see unsupported `wa`/`wt` modes.
  const writer = beginDownloadWrite(filePath);
  if (filePath.startsWith("content://")) {
    try {
      if (bytes.byteLength === 0) {
        await writeDownloadChunk(filePath, new Uint8Array(0), false, writer.id);
        await finalizeDownloadFile(filePath, writer.id);
        return;
      }
      let offset = 0;
      let first = true;
      while (offset < bytes.byteLength) {
        const end = Math.min(offset + CHUNK_SIZE, bytes.byteLength);
        await writeDownloadChunk(filePath, bytes.subarray(offset, end), !first, writer.id);
        first = false;
        offset = end;
      }
      await finalizeDownloadFile(filePath, writer.id);
      return;
    } catch (uriErr: any) {
      await discardDownloadFile(filePath, writer.id);
      logger.error("[safeFileWriter] Failed to write content URI:", uriErr);
      throw new Error(
        i18n.t("messages:storage.saveFailed", { path: filePath })
      );
    } finally {
      writer.release();
    }
  }

  try {
    let offset = 0;
    do {
      const end = Math.min(offset + CHUNK_SIZE, bytes.byteLength);
      await invoke("write_file_chunk", {
        path: filePath,
        data: Array.from(bytes.subarray(offset, end)),
        append: offset > 0,
        writeId: writer.id,
        done: end >= bytes.byteLength,
      });
      offset = end;
    } while (offset < bytes.byteLength);
  } catch (nativeErr: any) {
    await discardDownloadFile(filePath, writer.id);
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
