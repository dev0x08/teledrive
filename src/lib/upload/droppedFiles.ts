import { normalizeFolderPath } from "../utils";

export interface CollectedDropFile {
  file: File;
  relativePath?: string;
}

export interface CollectedDropTree {
  files: CollectedDropFile[];
  emptyFolderPaths: string[];
}

/**
 * Resolves the destination virtual folder path for a file uploaded from a
 * folder picker (`webkitRelativePath`) or recursive folder drag-and-drop.
 * E.g. `baseFolderPath = "/Work"`, `relativePath = "Photos/2026/a.jpg"`
 * returns `"/Work/Photos/2026"`.
 */
export function resolveRelativeUploadFolder(
  baseFolderPath: string,
  relativePath?: string | null
): string {
  const base = normalizeFolderPath(baseFolderPath);
  if (!relativePath) return base;

  const segments = relativePath
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "." && s !== "..");

  // Drop the trailing filename segment; only keep containing directories.
  if (segments.length <= 1) {
    return base;
  }

  const subDirs = segments.slice(0, -1).join("/");
  return normalizeFolderPath(base === "/" ? `/${subDirs}` : `${base}/${subDirs}`);
}

/**
 * Joins a relative folder path (e.g. `"EmptyDir/Sub"`) onto `baseFolderPath`.
 */
export function joinVirtualFolderPath(
  baseFolderPath: string,
  relativeFolderPath: string
): string {
  const base = normalizeFolderPath(baseFolderPath);
  const sub = normalizeFolderPath(relativeFolderPath);
  if (sub === "/") return base;
  return normalizeFolderPath(base === "/" ? sub : `${base}${sub}`);
}

interface DropEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (f: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: DropEntryLike[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
}

function readAllDirectoryEntries(
  reader: NonNullable<DropEntryLike["createReader"]> extends () => infer R ? R : never
): Promise<DropEntryLike[]> {
  return new Promise((resolve, reject) => {
    const all: DropEntryLike[] = [];
    const readNextBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(all);
            return;
          }
          all.push(...batch);
          readNextBatch();
        },
        // FIX: A directory read failure must not look like an empty or complete directory.
        reject
      );
    };
    readNextBatch();
  });
}

function readEntryAsFile(entry: DropEntryLike): Promise<File | null> {
  if (!entry.file) return Promise.resolve(null);
  // FIX: Stop the drop when a file entry cannot be read.
  return new Promise((resolve, reject) => entry.file!(resolve, reject));
}

async function walkDropEntry(
  entry: DropEntryLike,
  parentRelPath: string,
  out: CollectedDropTree
): Promise<void> {
  const relPath = parentRelPath ? `${parentRelPath}/${entry.name}` : entry.name;

  if (entry.isFile) {
    const file = await readEntryAsFile(entry);
    if (file) {
      out.files.push({
        file,
        relativePath: parentRelPath ? relPath : undefined,
      });
    }
    return;
  }

  if (entry.isDirectory && entry.createReader) {
    const children = await readAllDirectoryEntries(entry.createReader());
    if (children.length === 0) {
      out.emptyFolderPaths.push(`/${relPath}`);
      return;
    }
    for (const child of children) {
      await walkDropEntry(child, relPath, out);
    }
  }
}

/**
 * Walks dropped `DataTransfer` items synchronously before awaiting directory
 * traversal (browsers clear `DataTransferItemList` after the drop turn yields),
 * returning nested files with relative paths plus any empty directories.
 */
export async function collectDroppedFilesAndFolders(
  dataTransfer: Pick<DataTransfer, "items" | "files">
): Promise<CollectedDropTree> {
  const result: CollectedDropTree = { files: [], emptyFolderPaths: [] };

  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const sources: Array<DropEntryLike | File> = [];
  for (const item of items) {
    if (item.kind !== "file") continue;
    const getEntry = (item as unknown as { webkitGetAsEntry?: () => DropEntryLike | null })
      .webkitGetAsEntry;
    const entry = getEntry?.call(item);
    // FIX: Capture file-only items from mixed drops before the drop event expires.
    const source = entry ?? item.getAsFile();
    if (source) sources.push(source);
  }

  const droppedSources = sources.length > 0 ? sources : Array.from(dataTransfer.files ?? []);
  for (const source of droppedSources) {
    if ("isFile" in source) {
      await walkDropEntry(source, "", result);
    } else {
      const rel = source.webkitRelativePath;
      result.files.push({ file: source, relativePath: rel?.includes("/") ? rel : undefined });
    }
  }

  return result;
}

