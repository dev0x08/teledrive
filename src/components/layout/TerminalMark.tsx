import { Terminal } from "lucide-react";
import { cn } from "@/lib/utils";

export function TerminalMark({ className }: { className?: string }) {
  return <span className={cn("td-brand-mark", className)} aria-hidden="true"><Terminal /></span>;
}
