import { invoke } from "@tauri-apps/api/core";
import { logger } from "@/lib/logger";

/** Writes one chunk to the temporary file for this transfer. */
export async function writeDownloadChunk(
  targetPath: string,
  chunk: Uint8Array,
  append: boolean,
  writeId: string,
): Promise<void> {
  await invoke("write_file_chunk", {
    path: targetPath,
    writeId,
    data: Array.from(chunk),
    append,
    done: false,
    sync: false,
  });
}

/** Commits the temporary file to its destination. */
export async function finalizeDownloadFile(targetPath: string, writeId: string): Promise<void> {
  await invoke("write_file_chunk", {
    path: targetPath,
    writeId,
    data: [],
    append: true,
    done: true,
    sync: true,
  });
}

/** Drops partial data so a cancelled/failed download leaves no file behind. */
export async function discardDownloadFile(targetPath: string, writeId: string): Promise<void> {
  try {
    await invoke("write_file_chunk", {
      path: targetPath,
      writeId,
      data: [],
      append: true,
      discard: true,
    });
  } catch (err) {
    logger.warn(
      "[downloadStreamWriter] Failed to discard partial download:",
      err
    );
  }
}
