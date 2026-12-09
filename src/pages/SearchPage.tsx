import { useSearchParams } from "react-router-dom";
import { FileBrowser } from "@/components/files/FileBrowser";
import { ScopedSmartTools } from "@/components/settings/SmartToolsSection";

export default function SearchPage() {
  const [searchParams] = useSearchParams();
  const query = searchParams.get("q") || "";

  return <div className="flex flex-col min-h-full"><div className="px-3 pt-3"><ScopedSmartTools scope="search" initialQuery={query}/></div><FileBrowser mode="search" searchQuery={query} /></div>;
}
