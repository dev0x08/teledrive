import React, { useState, useDeferredValue, useMemo } from "react";
import { Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useFileStore } from "@/stores/fileStore";
import { fuzzySearch } from "@/lib/search/searchEngine";
import { FileIcon } from "../files/FileIcon";
import { TeleFile } from "@/lib/types";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFolderPrivacy,fileBlocked,fullFolderPath,isFolderEntry,withinFolder} from "@/lib/secure/folderPrivacy";
import {isBackupItem} from "@/lib/backup/visibility";

export default function SearchBar({ autoFocus, onBlur }: { autoFocus?: boolean; onBlur?: () => void }) {
  const [query, setQuery] = useState("");
  const [isFocused, setIsFocused] = useState(false);
  const navigate = useNavigate();
  const { t } = useTranslation("drive");
  
  const files = useFileStore((state) => state.files);
  const authenticated=useAuthStore(s=>s.isAuthenticated),account=useAuthStore(s=>s.phoneNumber),locked=useAppLockStore(s=>s.isLocked),privacy=useFolderPrivacy();

  // Defer the fuzzy-search computation so the input stays responsive
  const deferredQuery = useDeferredValue(query);

  // Memoize non-trashed files so keystrokes don't re-filter on every render
  const nonTrashedFiles = useMemo(() => !authenticated||!account||locked||privacy.error||privacy.account!==account?[]:files.filter(f=>!f.trashed&&!f.versionOf&&!isBackupItem(f)&&!fileBlocked(f,privacy)&&!(isFolderEntry(f)&&privacy.roots.some(r=>withinFolder(fullFolderPath(f),r)&&!privacy.unlocked.includes(r)))), [files,locked,privacy,account,authenticated]);

  // Get top 5 fuzzy match quick results for non-trashed files
  const quickResults = useMemo(
    () =>
      deferredQuery.trim()
        ? fuzzySearch(nonTrashedFiles, deferredQuery).slice(0, 5)
        : [],
    [nonTrashedFiles, deferredQuery]
  );

  // Whether search results are stale (input faster than search)
  const isStale = deferredQuery !== query;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      navigate(`/drive/search?q=${encodeURIComponent(query.trim())}`);
      setIsFocused(false);
    }
  };

  const handleClear = () => {
    setQuery("");
  };

  const handleQuickResultClick = (file: TeleFile) => {
    if(useAppLockStore.getState().isLocked||useAuthStore.getState().phoneNumber!==account||!nonTrashedFiles.some(f=>f.id===file.id)||fileBlocked(file))return;
    setQuery("");
    setIsFocused(false);
    
    const isDir = file.mime === "inode/directory" || file.mime === "application/x-directory";
    if (isDir) {
      // Navigate to the virtual folder
      navigate("/drive/folder"+fullFolderPath(file).split("/").map(encodeURIComponent).join("/"));
    } else {
      // Trigger global preview event
      const event = new CustomEvent("teledrive-preview-file", { detail: file });
      window.dispatchEvent(event);
    }
  };

  return (
    <div className="relative w-full">
      <form
        onSubmit={handleSubmit}
        className={`td-search relative flex items-center w-full h-11 md:h-12 transition-colors px-3.5 md:px-4.5 ${
          isFocused
            ? "bg-white dark:bg-card border-transparent shadow-[0_1px_3px_0_rgba(60,64,67,0.3),0_4px_8px_3px_rgba(60,64,67,0.15)] dark:shadow-[0_1px_3px_0_rgba(0,0,0,0.6)] ring-1 ring-black/5 dark:ring-white/5"
            : "bg-accent hover:bg-[#e1e8f5] dark:bg-secondary dark:hover:bg-muted border-transparent shadow-xs"
        }`}
      >
        <Search className="h-4.5 w-4.5 md:h-5 md:w-5 text-[#444746] dark:text-[#c4c7c5] mr-2 md:mr-3 shrink-0" />
        
        <input
          id="main-search-input"
          type="search"
          aria-label={t("search.placeholder")}
          placeholder={t("search.placeholder")}
          value={query}
          autoFocus={autoFocus}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => {
            setTimeout(() => {
              setIsFocused(false);
              onBlur?.();
            }, 200);
          }}
          className="w-full h-full bg-transparent border-0 outline-none focus:outline-none focus:ring-0 px-0 text-sm text-foreground placeholder:text-muted-foreground"
        />

        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={handleClear}
            className="h-7 w-7 rounded-full hover:bg-black/5 dark:hover:bg-[#1f2124] text-[#444746] hover:text-[#1f1f1f] dark:text-[#c4c7c5] dark:hover:text-[#e3e3e3] shrink-0 ml-1 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </form>

      {/* Inline Quick Search Results Suggestion Dropdown */}
      {isFocused && query.trim() !== "" && (
        <div className={`absolute left-0 right-0 top-full mt-2 bg-white dark:bg-popover border border-slate-200/80 dark:border-white/[0.06] shadow-2xl rounded-2xl overflow-hidden z-50 animate-fade-in py-1.5 transition-opacity duration-150 ${isStale ? "opacity-60" : "opacity-100"}`}>
          {quickResults.length > 0 ? (
            <div>
              <div className="px-4 py-2 text-[11px] font-semibold text-[#444746] dark:text-[#c4c7c5] uppercase tracking-wider">
                {t("search.matchingHeader")}
              </div>
              {quickResults.map((file) => {
                const isDir = file.mime === "inode/directory" || file.mime === "application/x-directory";
                return (
                  <div
                    key={file.id}
                    onMouseDown={(e) => e.preventDefault()} // prevent input blur from unmounting suggestions prematurely
                    onClick={() => handleQuickResultClick(file)}
                    role="button" tabIndex={0} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();handleQuickResultClick(file);}}}
                    className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent dark:hover:bg-muted cursor-pointer transition-colors"
                  >
                    <FileIcon name={file.name} mime={file.mime} size="sm" className="p-0.5 rounded shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold text-[#1f1f1f] dark:text-[#e3e3e3] truncate">
                        {file.name}
                      </div>
                      <div className="text-[10px] text-[#444746] dark:text-[#c4c7c5] truncate">
                        {isDir ? t("search.folder") : t("search.fileIn", { location: file.folderPath === "/" ? t("nav.myDrive") : file.folderPath })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="px-4 py-4 text-xs text-center text-[#444746] dark:text-[#c4c7c5] font-medium">
              {t("search.noResults")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
