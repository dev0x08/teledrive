import { create } from "zustand";
import { cacheAccount } from "./mediaDiskCache";
import { refreshNetwork, type NetworkKind } from "./autoDownloadPolicy";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import i18n from "@/i18n";

export type StreamingPolicy={wifi:boolean;cellular:boolean;warn:boolean};
export const streamingDefaults=():StreamingPolicy=>({wifi:true,cellular:false,warn:true});
const key=(account:string)=>"td-stream-policy-v1:"+cacheAccount(account);
export function readStreamingPolicy(account:string):StreamingPolicy{
 const p=streamingDefaults();
 try{const raw=JSON.parse(localStorage.getItem(key(account))||"null");for(const k of ["wifi","cellular","warn"] as const)if(typeof raw?.[k]==="boolean")p[k]=raw[k];}catch{}
 return p;
}
export const useStreamingPolicy=create<{revision:number}>(()=>({revision:0}));
export function saveStreamingPolicy(account:string,p:StreamingPolicy){
 localStorage.setItem(key(account),JSON.stringify(p));useStreamingPolicy.setState(s=>({revision:s.revision+1}));
}
export function streamingDecision(p:StreamingPolicy,n:NetworkKind,approved=false):"allow"|"warn"|"block"{
 if(n==="wifi")return p.wifi?"allow":"block";
 if(n==="cellular"&&p.cellular)return p.warn&&!approved?"warn":"allow";
 return "block";
}
type Prompt={id:number;name:string;size:number;kind:"stream"|"download"};
export const useStreamingPrompt=create<{prompt:Prompt|null}>(()=>({prompt:null}));
let sequence=0;
let pending:{id:number;finish:(ok:boolean)=>void}|null=null;
export function answerStreamingPrompt(id:number,ok:boolean){if(pending?.id===id)pending.finish(ok);}
export function cancelStreamingPrompt(){pending?.finish(false);}
export function askCellularConsent(name:string,size:number,signal:AbortSignal,kind:Prompt["kind"]="stream"):Promise<boolean>{
 if(document.hidden||signal.aborted||useAppLockStore.getState().isLocked)return Promise.resolve(false);
 if(pending&&kind==="download")return Promise.resolve(false);
 cancelStreamingPrompt();
 return new Promise(resolve=>{
  const id=++sequence;
  const cancel=()=>finish(false);
  const finish=(ok:boolean)=>{if(pending?.id!==id)return;pending=null;signal.removeEventListener("abort",cancel);useStreamingPrompt.setState({prompt:null});resolve(ok);};
  pending={id,finish};signal.addEventListener("abort",cancel,{once:true});useStreamingPrompt.setState({prompt:{id,name,size,kind}});
 });
}
export function createStreamingGate(account:string,name:string,size:number,signal:AbortSignal){
 const session=useAuthStore.getState().sessionString;
 let approved=false,request:Promise<boolean>|null=null;
 const valid=()=>!signal.aborted&&useAuthStore.getState().isAuthenticated&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session;
 return async()=>{
  if(!valid())throw new DOMException("Playback cancelled","AbortError");
  const network=await refreshNetwork();
  if(!valid())throw new DOMException("Playback cancelled","AbortError");
  let decision=streamingDecision(readStreamingPolicy(account),network,approved);
  if(decision==="warn"){
   if(!request)request=askCellularConsent(name,size,signal);
   const task=request;const ok=await task;if(request===task)request=null;
   if(!ok||!valid())throw Error(i18n.t("drive:media.streamCancelled"));
   approved=true;
   decision=streamingDecision(readStreamingPolicy(account),await refreshNetwork(),approved);
  }
  if(!valid())throw new DOMException("Playback cancelled","AbortError");
  if(decision!=="allow")throw Error(i18n.t("drive:media.streamBlocked"));
 };
}
