import type { TeleFile, TeleFileEncryption } from "../types";
import { normalizeFolderPath } from "../utils";

type UploadMessage = {
  id?: number;
  date?: number;
  message?: string;
  text?: string;
  media?: { document?: { size?: unknown; mimeType?: string; attributes?: unknown[] } };
};

type Part = { index: number; total: number; file: TeleFile };

export function isTaggedUpload(message: UploadMessage): boolean {
  return /^teledrive_file(?:_part)?:/.test((message.message ?? message.text ?? "").trim());
}

/** Recover only complete, unambiguous uploads from raw Telegram messages. */
export function recoverTaggedUploads(messages: UploadMessage[], channelId: string): TeleFile[] {
  const files: TeleFile[] = [];
  const groups = new Map<string, Part[]>();
  const seen = new Set<number>();

  for (const msg of messages) {
    if (!msg || !isTaggedUpload(msg)) continue;
    const document = msg.media?.document;
    const messageId = Number(msg.id);
    const size = Number(document?.size);
    if (!document || !Number.isSafeInteger(messageId) || messageId <= 0 ||
        !Number.isSafeInteger(size) || size <= 0 || seen.has(messageId)) continue;
    seen.add(messageId);

    const caption = (msg.message ?? msg.text ?? "").trim();
    let meta;
    try {
      meta = JSON.parse(caption.slice(caption.indexOf(":") + 1));
    } catch {
      continue;
    }
    if (typeof meta?.folder !== "string") continue;

    const filename = document.attributes?.find(
      (attribute): attribute is { fileName: string } =>
        typeof attribute === "object" && attribute !== null &&
        "fileName" in attribute && typeof attribute.fileName === "string",
    )?.fileName;
    const name = typeof meta.name === "string" && meta.name ? meta.name : filename || `file-${messageId}`;
    let enc: TeleFileEncryption | undefined;
    if (meta.enc !== undefined) {
      if (meta.enc?.v !== 1 || typeof meta.enc.s !== "string" || !meta.enc.s ||
          !Number.isSafeInteger(meta.enc.plainSize) || meta.enc.plainSize <= 0) continue;
      enc = { v: 1, s: meta.enc.s, plainSize: meta.enc.plainSize };
    } else if (/\.tde$/i.test(filename ?? "")) {
      // A legacy ciphertext record has no usable key metadata in its caption.
      continue;
    }
    const file: TeleFile = {
      id: `recovered_${messageId}`,
      name,
      size: enc?.plainSize ?? size,
      mime: document.mimeType || "application/octet-stream",
      folderPath: normalizeFolderPath(meta.folder),
      messageId,
      channelId,
      uploadedAt: (Number(msg.date) || 0) * 1000,
      starred: false,
      trashed: false,
      archived: false,
      ...(enc && { enc }),
    };
    if (!caption.startsWith("teledrive_file_part:") &&
        meta.uploadId === undefined && meta.totalSegs === undefined && meta.seg === undefined) {
      files.push(file);
      continue;
    }

    if (typeof meta.uploadId !== "string" || !/^[a-f0-9-]{36}$/i.test(meta.uploadId) ||
        !Number.isSafeInteger(meta.totalSegs) || meta.totalSegs < 2 ||
        !Number.isSafeInteger(meta.seg) || meta.seg < 0 || meta.seg >= meta.totalSegs ||
        (meta.seg === 0) === caption.startsWith("teledrive_file_part:")) continue;
    const group = groups.get(meta.uploadId) ?? [];
    group.push({ index: meta.seg, total: meta.totalSegs, file: { ...file, size } });
    groups.set(meta.uploadId, group);
  }

  for (const group of groups.values()) {
    group.sort((a, b) => a.index - b.index);
    const first = group[0];
    if (group.length !== first.total || group.some((part, index) =>
      part.index !== index || part.total !== first.total ||
      part.file.folderPath !== first.file.folderPath ||
      JSON.stringify(part.file.enc) !== JSON.stringify(first.file.enc)
    )) continue;
    const segments = group.map(({ file }) => ({ messageId: file.messageId, size: file.size }));
    const size = first.file.enc?.plainSize ?? segments.reduce((sum, part) => sum + part.size, 0);
    if (!Number.isSafeInteger(size)) continue;
    files.push({ ...first.file, size, segments });
  }
  return files;
}
