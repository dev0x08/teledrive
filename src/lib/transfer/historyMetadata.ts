import { getFileCategory, getFileExtension } from "@/lib/files/fileUtils";

export type TransferFileDetails={name?:string;mime?:string;historyFolders?:string[];hiddenName?:boolean};
type PrivacyScope={roots:readonly string[];error:boolean};
function inside(path:string,root:string){
 const p=path.replace(/\/+$/,"")||"/",r=root.replace(/\/+$/,"")||"/";
 return r==="/"||p===r||p.startsWith(r+"/");
}
export function historyMetadataAllowed(folders:readonly string[]|undefined,scope:PrivacyScope){
 return !scope.error&&(!scope.roots.length||Boolean(folders?.length)&&!folders!.some(p=>scope.roots.some(r=>inside(p,r))));
}
export function captureTransferDetails(name:string|undefined,mime:string|undefined,folders:string[]|undefined,scope:PrivacyScope):TransferFileDetails{
 if(!historyMetadataAllowed(folders,scope))return {hiddenName:true};
 const safeName=typeof name==="string"&&name.trim()?name:undefined;
 const safeMime=typeof mime==="string"&&mime.trim()?mime:undefined;
 return {...(safeName?{name:safeName}:{}),...(safeMime?{mime:safeMime}:{}),...(folders?.length?{historyFolders:[...new Set(folders)]}:{})};
}
export function transferFileType(name?:string,mime?:string){
 if(!name&&!mime)return null;
 const actualMime=(mime??"").split(";")[0].trim().toLowerCase();
 const rawExtension=name?getFileExtension(name):"";
 const extension=/^[a-z0-9][a-z0-9_+-]{0,15}$/i.test(rawExtension)?rawExtension.toUpperCase():undefined;
 const category=getFileCategory(name??"",actualMime);
 // Prefer the original filename extension, not a guessed extension from file size.
 return {category,format:extension||(actualMime&&actualMime!=="application/octet-stream"?actualMime:undefined)};
}
