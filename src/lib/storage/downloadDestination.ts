const activeContentUris = new Set<string>();

/** Local writes use separate temp files. Android providers require an exclusive destination. */
export function beginDownloadWrite(path: string) {
  const contentUri = path.startsWith("content://");
  if (contentUri && activeContentUris.has(path)) {
    throw new Error("The destination already has a download in progress");
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (contentUri) activeContentUris.add(path);

  return {
    id,
    release() {
      if (contentUri) activeContentUris.delete(path);
    },
  };
}
