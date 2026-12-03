import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { useAuthStore } from "@/stores/authStore";
import { normalizeFolderPath } from "@/lib/utils";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import type { TeleFile } from "@/lib/types";

const storageKey=(account:string)=>"td-folder-privacy-v1:"+account;
export function withinFolder(path:string, root:string):boolean {
 const p=normalizeFolderPath(path), r=normalizeFolderPath(root);
 return r==="/"||p===r||p.startsWith(r+"/");
}
export function isFolderEntry(file:TeleFile):boolean {
 return file.mime==="inode/directory"||file.mime==="application/x-directory";
}
export function fullFolderPath(file:TeleFile):string {
 return normalizeFolderPath(file.folderPath+"/"+file.name);
}
type State={account:string|null;roots:string[];unlocked:string[];error:boolean;revision:number};
export const useFolderPrivacy=create<State>(()=>({account:null,roots:[],unlocked:[],error:false,revision:0}));
function load(account:string|null){
 let roots:string[]=[];let error=false;
 if(account)try{const r=JSON.parse(localStorage.getItem(storageKey(account))||"[]");if(!Array.isArray(r)||r.some(x=>typeof x!=="string"||!x.startsWith("/")||x==="/"))throw Error();roots=r.map(normalizeFolderPath);}catch{error=true;}
 useFolderPrivacy.setState(s=>({account,roots,unlocked:[],error,revision:s.revision+1}));
}
export function initializeFolderPrivacy(){
 load(useAuthStore.getState().phoneNumber);
 const unsub=useAuthStore.subscribe((n,p)=>{if(n.phoneNumber!==p.phoneNumber||n.isAuthenticated!==p.isAuthenticated)load(n.isAuthenticated?n.phoneNumber:null);});
 const relock=()=>{useFolderPrivacy.setState(s=>({unlocked:[],revision:s.revision+1}));};
 const hide=()=>{if(document.hidden)relock();};
 document.addEventListener("visibilitychange",hide);
 return()=>{unsub();document.removeEventListener("visibilitychange",hide);relock();};
}
export function protectedRoots(path:string, state=useFolderPrivacy.getState()){
 return state.roots.filter(r=>withinFolder(path,r)&&!state.unlocked.includes(r));
}
export function folderBlocked(path:string,state=useFolderPrivacy.getState()){
 return state.error||protectedRoots(path,state).length>0;
}
export function fileBlocked(file:TeleFile,state=useFolderPrivacy.getState()){
 return folderBlocked(file.folderPath,state);
}
export function folderMutationBlocked(file:TeleFile,state=useFolderPrivacy.getState()){
 if(fileBlocked(file,state))return true;
 return isFolderEntry(file)&&state.roots.some(r=>withinFolder(r,fullFolderPath(file)));
}
export function assertMessageAllowed(files:TeleFile[],channelId:string,messageId:number){
 if(useFolderPrivacy.getState().error)throw Error("Folder privacy configuration is unavailable");
 if(files.some(f=>canonicalChannelId(f.channelId)===canonicalChannelId(channelId)&&(f.messageId===messageId||f.segments?.some(s=>s.messageId===messageId))&&fileBlocked(f)))throw Error("Folder is locked");
}
export async function authenticateFolder(path:string,action:"unlock"|"protect"|"remove",reason:string){
 const before=useFolderPrivacy.getState(),p=normalizeFolderPath(path);
 if(!before.account||before.error||p==="/")return false;
 if(!await invoke<boolean>("authenticate_device_owner",{reason}))return false;
 const current=useFolderPrivacy.getState();
 if(before.account!==current.account||before.revision!==current.revision)return false;
 if(action==="unlock"){
  const targets=protectedRoots(p,current);
  useFolderPrivacy.setState({unlocked:[...new Set([...current.unlocked,...targets])]});return true;
 }
 const roots=action==="protect"?[...new Set([...current.roots,p])]:current.roots.filter(r=>r!==p);
 localStorage.setItem(storageKey(current.account!),JSON.stringify(roots));
 useFolderPrivacy.setState(s=>({roots,unlocked:s.unlocked.filter(r=>r!==p),revision:s.revision+1}));return true;
}
