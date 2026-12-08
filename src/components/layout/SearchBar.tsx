import { useDeferredValue, useMemo, useState, type FormEvent } from "react";
import { Download, LibraryBig, Star, Terminal, Wrench, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useFileStore } from "@/stores/fileStore";
import { fuzzySearch } from "@/lib/search/searchEngine";
import { FileIcon } from "../files/FileIcon";
import type { TeleFile } from "@/lib/types";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useFolderPrivacy, fileBlocked, fullFolderPath, isFolderEntry, withinFolder } from "@/lib/secure/folderPrivacy";
import { isBackupItem } from "@/lib/backup/visibility";
import { isTauriRuntime } from "@/lib/runtime/bridge";

export default function SearchBar({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const { t } = useTranslation("drive");
  const files = useFileStore((state) => state.files);
  const authenticated = useAuthStore((state) => state.isAuthenticated);
  const account = useAuthStore((state) => state.phoneNumber);
  const locked = useAppLockStore((state) => state.isLocked);
  const privacy = useFolderPrivacy();
  const deferredQuery = useDeferredValue(query);

  const searchable = useMemo(() => {
    if (!authenticated || !account || locked || privacy.error || privacy.account !== account) return [];
    return files.filter((file) =>
      !file.trashed && !file.versionOf && !isBackupItem(file) && !fileBlocked(file, privacy) &&
      !(isFolderEntry(file) && privacy.roots.some((root) =>
        withinFolder(fullFolderPath(file), root) && !privacy.unlocked.includes(root),
      )),
    );
  }, [files, locked, privacy, account, authenticated]);

  const quickResults = useMemo(() => {
    const value = deferredQuery.trim();
    return value ? fuzzySearch(searchable, value).slice(0, 5) : [];
  }, [searchable, deferredQuery]);

  const shortcuts = [
    { path: "/drive/starred", label: t("nav.starred"), icon: Star },
    ...(isTauriRuntime() ? [{ path: "/drive/offline", label: t("search.offline"), icon: Download }] : []),
    { path: "/drive/library", label: t("search.mediaLibrary"), icon: LibraryBig },
    { path: "/drive/file-tools", label: t("search.fileTools"), icon: Wrench },
  ];

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const value = query.trim();
    if (!value) return;
    navigate(`/drive/search?q=${encodeURIComponent(value)}`);
    onClose();
  };

  const openResult = (file: TeleFile) => {
    const auth = useAuthStore.getState();
    if (!auth.isAuthenticated || auth.phoneNumber !== account || useAppLockStore.getState().isLocked ||
        !searchable.includes(file) || fileBlocked(file)) return;
    onClose();
    if (isFolderEntry(file)) {
      navigate("/drive/folder" + fullFolderPath(file).split("/").map(encodeURIComponent).join("/"));
    } else {
      window.dispatchEvent(new CustomEvent("teledrive-preview-file", { detail: file }));
    }
  };

  return (
    <div className="relative min-w-0 w-full" onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    }}>
      <form onSubmit={handleSubmit} role="search" className="td-search flex items-center gap-2 px-3 min-h-11">
        <Terminal aria-hidden="true" className="size-5 shrink-0 text-primary" />
        <input
          id="main-search-input"
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          autoFocus
          aria-label={t("search.placeholder")}
          placeholder={t("search.placeholder")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent border-0 outline-none focus-visible:outline-none text-base font-mono text-foreground placeholder:text-muted-foreground"
        />
        {query && (
          <Button type="button" variant="ghost" size="icon" aria-label={t("search.clear")}
            onClick={() => setQuery("")} className="size-9 shrink-0">
            <X aria-hidden="true" className="size-4" />
          </Button>
        )}
      </form>

      <div className="td-menu td-command-results absolute inset-x-0 top-full mt-2 overflow-y-auto z-50">
        {!query.trim() ? (
          <nav aria-label={t("search.shortcuts")} className="grid grid-cols-2 gap-1 p-1.5">
            {shortcuts.map(({ path, label, icon: Icon }) => (
              <Link key={path} to={path} onClick={onClose} className="td-command-link">
                <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />
                <span>{label}</span>
              </Link>
            ))}
          </nav>
        ) : deferredQuery === query && quickResults.length ? (
          <ul className="divide-y divide-border">
            {quickResults.map((file) => (
              <li key={file.id}>
                <button type="button" onClick={() => openResult(file)} className="td-command-link w-full">
                  <FileIcon name={file.name} mime={file.mime} size="sm" className="shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{file.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {isFolderEntry(file) ? t("search.folder") : t("search.fileIn", {
                        location: file.folderPath === "/" ? t("nav.myDrive") : file.folderPath,
                      })}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : deferredQuery === query ? (
          <p role="status" className="p-3 text-xs text-muted-foreground">{t("search.noResults")}</p>
        ) : null}
      </div>
    </div>
  );
}
