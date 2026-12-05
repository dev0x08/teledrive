import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { TeleFile } from "@/lib/types";
import { useFileStore } from "@/stores/fileStore";
import { useFileActions } from "../useFileActions";
import { enqueueSave } from "@/lib/storage/indexQueue";
import { folderIdForPath, reconstructMissingFolders } from "@/lib/storage/metadataStore";
import { ensureDroppedEmptyFolders } from "@/lib/upload/uploadManager";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("@/stores/fileStore", async (importOriginal) => {
  const { useFileStore: store } = await importOriginal<typeof import("@/stores/fileStore")>();
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) =>
    selector(store.getState());
  return { useFileStore: Object.assign(select, store) };
});
vi.mock("@/stores/authStore", async (importOriginal) => {
  const { useAuthStore: store } = await importOriginal<typeof import("@/stores/authStore")>();
  const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) =>
    selector(store.getState());
  return { useAuthStore: Object.assign(select, store) };
});
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/lib/secure/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/secure/vault")>()),
  getSecret: async () => "-1001",
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/storage/indexQueue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage/indexQueue")>()),
  enqueueSave: vi.fn(async () => undefined),
}));

beforeEach(() => {
  vi.clearAllMocks();
  useFileStore.setState({ bootstrapComplete: true, indexLoadState: "ready" });
});

describe("renameFile", () => {
  it("leaves both folders intact when the destination folder already exists", async () => {
    const source: TeleFile = {
      id: "source", name: "Source", folderPath: "/", mime: "inode/directory",
      size: 0, messageId: 0, channelId: "-1001", uploadedAt: 1,
    };
    const destination = { ...source, id: "destination", name: "Destination" };
    const files = [source, destination];
    useFileStore.setState({ files });

    await useFileActions().renameFile(source.id, " Destination ");

    expect(toast.info).toHaveBeenCalledWith("actions.folder.alreadyExists");
    expect(toast.success).not.toHaveBeenCalled();
    expect(useFileStore.getState().files).toEqual(files);
  });
});

describe("reusing a vacated folder path", () => {
  const original: TeleFile = {
    id: folderIdForPath("/Docs"), name: "Renamed", folderPath: "/", mime: "inode/directory",
    size: 0, messageId: 0, channelId: "-1001", uploadedAt: 1,
  };

  it("creates a new folder without reusing the renamed folder's ID", async () => {
    useFileStore.setState({ files: [original], currentFolder: "/" });
    await useFileActions().createFolder("Docs");
    const files = useFileStore.getState().files;
    expect(files.map((file) => file.name)).toEqual(["Renamed", "Docs"]);
    expect(new Set(files.map((file) => file.id)).size).toBe(2);
  });

  it("assigns a separate ID when reconstructing a folder at the original path", () => {
    const document = { ...original, id: "note", name: "note.txt", mime: "text/plain", folderPath: "/Docs" };
    const { healedFiles } = reconstructMissingFolders([original, document], "-1001");
    expect(healedFiles.find((file) => file.name === "Docs")?.id).toBe(`${original.id}_1`);
  });

  it("repairs an existing collision without changing folder paths or file membership", () => {
    const recreated = { ...original, name: "Docs" };
    const document = { ...original, id: "note", name: "note.txt", mime: "text/plain", folderPath: "/Docs" };
    const { healedFiles, changed } = reconstructMissingFolders([original, recreated, document], "-1001");
    expect(changed).toBe(true);
    expect(healedFiles).toEqual([original, { ...recreated, id: `${original.id}_1` }, document]);
    expect(reconstructMissingFolders(healedFiles, "-1001").changed).toBe(false);
  });

  it("reports a failed empty-folder commit and accepts a later drop", async () => {
    const { setFiles } = useFileStore.getState();
    const error = new Error("Commit failed");
    useFileStore.setState({ files: [original], setFiles: () => { throw error; } });
    try {
      await expect(ensureDroppedEmptyFolders(["/Docs"], "/")).rejects.toBe(error);
    } finally {
      useFileStore.setState({ setFiles });
    }
    await ensureDroppedEmptyFolders(["/Docs"], "/");
    const files = useFileStore.getState().files;
    expect(files.map((file) => file.name)).toEqual(["Renamed", "Docs"]);
    expect(new Set(files.map((file) => file.id)).size).toBe(2);
  });
});

describe("moveMultipleFilesOrFolders", () => {
  function folder(id: string, name: string, folderPath = "/"): TeleFile {
    return {
      id, name, folderPath, mime: "inode/directory", size: 0,
      messageId: 0, channelId: "-1001", uploadedAt: 1,
    };
  }

  it.each([false, true])("rejects destination path collisions (both selected: %s)", async (bothSelected) => {
    const files = [folder("target", "Target"), folder("source", "Docs", "/Other"),
      folder("existing", "Docs", bothSelected ? "/Elsewhere" : "/Target")];
    useFileStore.setState({ files });

    await useFileActions().moveMultipleFilesOrFolders(bothSelected ? ["source", "existing"] : ["source"], "/Target");

    expect(toast.error).toHaveBeenCalledWith("actions.folder.alreadyExists");
    expect(enqueueSave).not.toHaveBeenCalled();
    expect(useFileStore.getState().files).toEqual(files);
  });

  it.each([false, true])("moves legacy duplicate entries alongside the selected folder (both selected: %s)", async (bothSelected) => {
    const files = [folder("target", "Target"), folder("source", "Docs"),
      folder("duplicate", "Docs"), folder("child", "Child", "/Docs")];
    useFileStore.setState({ files });

    await useFileActions().moveMultipleFilesOrFolders(bothSelected ? ["source", "duplicate"] : ["source"], "/Target");

    expect(enqueueSave).toHaveBeenCalledWith("-1001", [files[0],
      { ...files[1], folderPath: "/Target" }, { ...files[2], folderPath: "/Target" },
      { ...files[3], folderPath: "/Target/Docs" }], expect.anything());
  });
});
