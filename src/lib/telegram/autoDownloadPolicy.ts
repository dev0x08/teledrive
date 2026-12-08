import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { cacheAccount } from "./mediaDiskCache";
export type NetworkKind="wifi"|"cellular"|"offline"|"unknown"|"constrained";
export type MediaKind="image"|"audio"|"video";
export type Profile={enabled:boolean;image:number;audio:number;video:number};
export type Policy={wifi:Profile;cellular:Profile};
export const LIMITS=[0,2,8,16,32,128,512,1024,2048,5120] as const;
export const defaults=():Policy=>({wifi:{enabled:true,image:32,audio:5120,video:5120},cellular:{enabled:false,image:2,audio:2,video:2}});
const key=(account:string)=>"td-auto-media-v1:"+cacheAccount(account);
export function readPolicy(account:string):Policy{
 const d=defaults();
 try{
  const raw=JSON.parse(localStorage.getItem(key(account))||"null");
  for(const n of ["wifi","cellular"] as const){
   const p=raw?.[n];if(typeof p?.enabled==="boolean")d[n].enabled=p.enabled;
   for(const k of ["image","audio","video"] as const)if(LIMITS.some(v=>v===p?.[k]))d[n][k]=p[k];
  }
 }catch{}
 return d;
}
export const useAutoDownload=create<{network:NetworkKind;revision:number}>(()=>({network:"unknown",revision:0}));
export function savePolicy(account:string,p:Policy){localStorage.setItem(key(account),JSON.stringify(p));useAutoDownload.setState(s=>({revision:s.revision+1}));}
// The native path describes the actual interface. WebKit's online flag can
// lag during handover; use it only if native detection is inconclusive.
export function resolveNetworkKind(raw:unknown,browserOnline:boolean|undefined):NetworkKind{
 if(raw==="wifi"||raw==="cellular"||raw==="offline"||raw==="constrained")return raw;
 return browserOnline===false?"offline":"unknown";
}

/** Manual downloads may use any connected interface, including Low Data Mode. */
export function canTransferManually(network: NetworkKind, browserOnline?: boolean): boolean {
  return network === "unknown" ? browserOnline !== false : network !== "offline";
}
let networkRequest:Promise<NetworkKind>|null=null;
export function refreshNetwork():Promise<NetworkKind>{
 if(networkRequest)return networkRequest;
 const task=(async()=>{
  let raw:unknown;
  try{raw=await invoke<string>("media_network_status");}catch{}
  const network=resolveNetworkKind(raw,typeof navigator==="undefined"?undefined:navigator.onLine);
  if(useAutoDownload.getState().network!==network)useAutoDownload.setState({network});
  return network;
 })();
 networkRequest=task;
 void task.finally(()=>{if(networkRequest===task)networkRequest=null;}).catch(()=>{});
 return task;
}
export function allowedBytes(policy:Policy,network:NetworkKind,kind:MediaKind,size:number,manualFull=false){
 if(network!=="wifi"&&network!=="cellular")return 0;
 const p=policy[network];
 // Whole-source requests may exceed the normal cap but never override off.
 if(!p.enabled||p[kind]===0)return 0;
 if(manualFull&&network==="wifi")return size;
 return Math.min(size,p[kind]*1024**2);
}
export function plannedBytes(policy:Policy,kind:MediaKind,size:number,manualFull=false){
 return Math.max(allowedBytes(policy,"wifi",kind,size,manualFull),allowedBytes(policy,"cellular",kind,size));
}
