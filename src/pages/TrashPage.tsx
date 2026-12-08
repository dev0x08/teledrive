import { FileBrowser } from "@/components/files/FileBrowser";
import TrashRetention from "@/components/files/TrashRetention";

export default function TrashPage() {
  return <div className="flex flex-col min-h-full"><TrashRetention/><FileBrowser mode="trash" /></div>;
}

