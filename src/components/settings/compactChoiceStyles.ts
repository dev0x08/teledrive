import { cn } from "@/lib/utils";

export const compactChoiceGroup="grid gap-1 rounded-2xl border border-border bg-muted p-1 items-stretch";
export const compactChoiceClass=(selected:boolean)=>cn(
 "flex w-full min-w-0 h-[50px] min-h-[50px] flex-col items-center justify-center gap-1 rounded-xl px-1.5 py-1 text-center text-xs sm:text-sm font-medium leading-tight [overflow-wrap:anywhere] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 disabled:cursor-not-allowed",
 selected?"bg-background text-primary shadow-sm ring-1 ring-border/50":"text-muted-foreground hover:text-foreground"
);
