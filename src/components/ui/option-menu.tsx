import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export type MenuOption={value:string;label:string;disabled?:boolean;className?:string};
export function OptionMenu({label,value,options,onChange,disabled,className}:{label:string;value:string;options:MenuOption[];onChange:(value:string)=>void;disabled?:boolean;className?:string}){
 const selected=options.find(o=>o.value===value);
 return <DropdownMenu modal={false}>
  <DropdownMenuTrigger asChild><Button type="button" variant="outline" aria-label={label} disabled={disabled} className={cn("min-h-11 justify-between rounded-xl gap-2 min-w-0",className)}><span className={cn("truncate text-left",selected?.className)}>{selected?.label??label}</span><ChevronDown className="size-4 shrink-0 opacity-60"/></Button></DropdownMenuTrigger>
  <DropdownMenuContent align="start" className="td-menu z-[70] w-[var(--radix-dropdown-menu-trigger-width)] min-w-40 max-w-[calc(100vw-1.5rem)]">
    <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
     {options.map(o=><DropdownMenuRadioItem key={o.value} value={o.value} disabled={o.disabled} className={cn("min-h-11 whitespace-normal break-words",o.value===value&&"bg-accent font-medium",o.className)}>{o.label}</DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  </DropdownMenuContent>
 </DropdownMenu>;
}
