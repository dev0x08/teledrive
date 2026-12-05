import { useTranslation } from "react-i18next";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import MediaCacheSection from "./MediaCacheSection";
import AutoDownloadSection from "./AutoDownloadSection";
import StreamingSection from "./StreamingSection";

/** Device-only cache controls. Cloud storage and index sync live in StorageSection. */
export default function CacheSection() {
  const { t } = useTranslation("settings");
  if (!isTauriRuntime()) return null;
  return (
    <div className="max-w-2xl space-y-3 select-none">
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        {t("cache.description")}
      </p>
      <MediaCacheSection />
      <AutoDownloadSection />
      <StreamingSection />
    </div>
  );
}
