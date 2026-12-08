import React from "react";
import { Link, useLocation } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import { Cloud, Settings } from "lucide-react";
import { NewActionButton } from "./NewActionButton";
import { cn } from "@/lib/utils";

interface DriveSidebarProps {
  navItems: Array<{
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    path: string;
    badge: number | null;
    dropTarget: string | null;
  }>;
  formattedUsedSize: string;
  isMobile: boolean;
  setSidebarOpen: (open: boolean) => void;
  draggedItemIds: string[];
  actionableSidebarPaths: Set<string>;
  sidebarDragOverPath: string | null;
  setSidebarDragOverPath: (path: string | null) => void;
  handleSidebarDragOver: (e: React.DragEvent, path: string) => void;
  handleSidebarDragEnter: (e: React.DragEvent, path: string) => void;
  handleSidebarDragLeave: (e: React.DragEvent) => void;
  handleSidebarDrop: (e: React.DragEvent, path: string) => void;
}

export const DriveSidebar = React.memo(function DriveSidebar({
  navItems,
  formattedUsedSize,
  isMobile,
  setSidebarOpen,
  draggedItemIds,
  actionableSidebarPaths,
  sidebarDragOverPath,
  setSidebarDragOverPath,
  handleSidebarDragOver,
  handleSidebarDragEnter,
  handleSidebarDragLeave,
  handleSidebarDrop,
}: DriveSidebarProps) {
  const location = useLocation();
  const { t,i18n } = useTranslation("drive");
  const vi=i18n.language.startsWith("vi");
  const groups=[{label:vi?"Không gian làm việc":"Workspace",paths:["/drive/my-drive","/drive/channels","/drive/transfers"]},{label:vi?"Thư viện":"Library",paths:["/drive/library","/drive/offline","/drive/file-tools","/drive/recent","/drive/starred"]},{label:vi?"Quản lý":"Manage",paths:["/drive/archived","/drive/trash","/drive/backups"]}];

  return (
    <div className="flex flex-col h-full bg-background select-none">
      {/* Google Drive "+ New" button — Desktop only (Mobile uses the FAB) */}
      {!isMobile && (
        <div className="px-4 pt-3 pb-3">
          <NewActionButton />
        </div>
      )}

      {/* Navigation items: Google Drive full-rounded pills */}
      <nav className="flex-1 px-3 py-2 space-y-2 overflow-y-auto">
        {groups.map(group=><section key={group.label} className="space-y-1"><h3 className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{group.label}</h3>{navItems.filter(item=>group.paths.includes(item.path)).map((item) => {
          const Icon = item.icon;
          const isActive =
            location.pathname === item.path ||
            (item.path === "/drive/my-drive" && location.pathname.startsWith("/drive/folder/")) ||
            (item.path === "/drive/backups" && location.pathname.startsWith("/drive/backups"));
          return (
            <Link
              key={item.path}
              to={item.path}
              aria-current={isActive?"page":undefined}
              onClick={() => isMobile && setSidebarOpen(false)}
              onDragOver={(e) => handleSidebarDragOver(e, item.path)}
              onDragEnter={(e) => handleSidebarDragEnter(e, item.path)}
              onDragLeave={handleSidebarDragLeave}
              onDrop={(e) => handleSidebarDrop(e, item.path)}
              onMouseEnter={() => {
                if (draggedItemIds.length > 0 && actionableSidebarPaths.has(item.path)) {
                  setSidebarDragOverPath(item.path);
                }
              }}
              onMouseLeave={() => {
                if (draggedItemIds.length > 0 && sidebarDragOverPath === item.path) {
                  setSidebarDragOverPath(null);
                }
              }}
              data-drop-target={item.dropTarget ?? undefined}
              className={cn(
                "td-nav-item flex items-center gap-3 px-3 h-12 sm:h-11 rounded-xl text-sm font-medium transition-colors select-none cursor-pointer",
                isActive
                  ? "bg-accent text-accent-foreground font-semibold dark:bg-accent dark:text-accent-foreground"
                  : sidebarDragOverPath === item.path
                  ? "bg-accent/70 text-accent-foreground dark:bg-accent/70 dark:text-accent-foreground"
                  : "text-[#444746] dark:text-[#c4c7c5] hover:bg-accent dark:hover:bg-card hover:text-[#1f1f1f] dark:hover:text-[#e3e3e3]"
              )}
            >
              <Icon
                className={cn(
                  "h-5 w-5 sm:h-4.5 sm:w-4.5 shrink-0",
                  isActive
                    ? "text-accent-foreground dark:text-accent-foreground"
                    : "text-[#444746] dark:text-[#c4c7c5]"
                )}
              />
              <span className="flex-1 truncate">{item.label}</span>
              {typeof item.badge === "number" && item.badge > 0 && (
                <span className="text-[11px] font-semibold opacity-70 px-1.5 py-0.5 rounded-full">
                  {item.badge}
                </span>
              )}
            </Link>
          );
        })}</section>)}

        {/* Settings item in mobile drawer */}
        {isMobile && (
          <div className="pt-2 mt-2 border-t border-slate-200/50 dark:border-white/[0.04]">
            <Link
              to="/settings"
              onClick={() => setSidebarOpen(false)}
              className={cn(
                "flex items-center gap-3.5 px-4 h-11 rounded-full text-sm font-medium transition-colors select-none cursor-pointer",
                location.pathname === "/settings"
                  ? "bg-accent text-accent-foreground font-semibold dark:bg-accent dark:text-accent-foreground"
                  : "text-[#444746] dark:text-[#c4c7c5] hover:bg-accent dark:hover:bg-card"
              )}
            >
              <Settings className="h-5 w-5 shrink-0 text-[#444746] dark:text-[#c4c7c5]" />
              <span className="flex-1 truncate">{t("nav.settings") ?? "Settings"}</span>
            </Link>
          </div>
        )}
      </nav>

      {/* Storage panel: Google Drive Cloud Storage meter */}
      <div className="px-5 pb-[max(var(--safe-area-bottom,0px),24px)] pt-3.5 space-y-2.5 select-none border-t border-slate-200/50 dark:border-white/[0.04]">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#444746] dark:text-[#c4c7c5]">
          <Cloud className="h-4.5 w-4.5 text-[#0b57d0] dark:text-[#a8c7fa]" />
          <span>{t("sidebar.storage")}</span>
        </div>

        {/* Telegram cloud has no known quota denominator; avoid fake progress. */}

        <div className="flex flex-col gap-0.5">
          <span className="text-xs text-[#444746] dark:text-[#c4c7c5]">
            <Trans
              t={t}
              i18nKey="sidebar.usedOfUnlimited"
              values={{ size: formattedUsedSize }}
              components={{ strong: <strong className="font-semibold text-[#1f1f1f] dark:text-[#e3e3e3]" /> }}
            />
          </span>
          <span className="text-[11px] text-[#0b57d0] dark:text-[#a8c7fa] font-medium">
            {t("sidebar.telegramCloudStorage")}
          </span>
        </div>
      </div>
    </div>
  );
});
