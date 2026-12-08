import {useEffect,useState} from "react";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFileStore} from "@/stores/fileStore";
import {useFolderPrivacy,withinFolder,isFolderEntry,fullFolderPath} from "@/lib/secure/folderPrivacy";
import {isBackupItem} from "@/lib/backup/visibility";
import {cacheAccount} from "@/lib/telegram/mediaDiskCache";
import type {TeleFile} from "@/lib/types";
export type Collection={id:string;name:string;kind:"album"|"playlist";items:string[]};
export type MediaVisit={id:string;at:number};
export type LibraryState={collections:Collection[];pins:string[];tags:Record<string,string[]>;history:MediaVisit[];historyEnabled:boolean};
export const LIBRARY_EVENT="td-media-library";
const empty=():LibraryState=>({collections:[],pins:[],tags:{},history:[],historyEnabled:true});
const key=(account:string)=>"td-library-v1:"+cacheAccount(account);
const validId=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=256&&!["__proto__","constructor","prototype"].includes(v);
const label=(v:unknown):v is string=>typeof v==="string"&&v.trim().length>0&&v.length<=60;
const ids=(v:unknown,max:number)=>Array.isArray(v)?[...new Set(v.filter(validId))].slice(0,max):[];
export function parseLibrary(raw:unknown):LibraryState{
 if(!raw||typeof raw!=="object")return empty();
 const p=raw as Partial<LibraryState>,out=empty();
 if(Array.isArray(p.collections)){const seen=new Set<string>();for(const c of p.collections){if(!c||!validId(c.id)||seen.has(c.id)||!label(c.name)||!["album","playlist"].includes(c.kind))continue;seen.add(c.id);out.collections.push({id:c.id,name:c.name,kind:c.kind,items:ids(c.items,500)});if(out.collections.length===100)break;}}
 out.pins=ids(p.pins,100);
 if(p.tags&&typeof p.tags==="object"&&!Array.isArray(p.tags)){out.tags=Object.fromEntries(Object.entries(p.tags).filter(([id])=>validId(id)).slice(0,2000).map(([id,t])=>[id,Array.isArray(t)?[...new Set(t.filter(label).map(x=>x.trim()))].slice(0,10):[]]));}
 if(Array.isArray(p.history)){const seen=new Set<string>();out.history=p.history.filter(x=>x&&validId(x.id)&&Number.isSafeInteger(x.at)&&x.at>0).sort((a,b)=>b.at-a.at).filter(x=>{if(seen.has(x.id))return false;seen.add(x.id);return true;}).slice(0,200);}
 out.historyEnabled=p.historyEnabled!==false;if(!out.historyEnabled)out.history=[];
 return out;
}
export function readLibrary(account:string){try{return parseLibrary(JSON.parse(localStorage.getItem(key(account))??"null"));}catch{return empty();}}
export function libraryAccess(account:string,session?:string|null){
 const a=useAuthStore.getState(),p=useFolderPrivacy.getState();return a.isAuthenticated&&a.phoneNumber===account&&(session===undefined||a.sessionString===session)&&!useAppLockStore.getState().isLocked&&!document.hidden&&p.account===account&&!p.error&&useFileStore.getState().indexLoadState==="ready"&&useFileStore.getState().bootstrapComplete;
}
export function libraryEligible(f:TeleFile,roots:string[]){
 return !f.trashed&&!f.enc&&!f.versionOf&&!isBackupItem(f)&&!roots.some(r=>withinFolder(isFolderEntry(f)?fullFolderPath(f):f.folderPath,r));
}
export function resolveLibraryFile(account:string,id:string){
 if(!libraryAccess(account))return undefined;
 const file=useFileStore.getState().files.find(f=>f.id===id);
 return file&&libraryEligible(file,useFolderPrivacy.getState().roots)?file:undefined;
}
export function mutateLibrary(account:string,change:(s:LibraryState)=>LibraryState,session?:string|null){
 if(!libraryAccess(account,session))throw Error("Library unavailable");
 const next=parseLibrary(change(readLibrary(account)));localStorage.setItem(key(account),JSON.stringify(next));window.dispatchEvent(new Event(LIBRARY_EVENT));return next;
}
export function useLibrary(account:string|null){
 const [state,setState]=useState(()=>({account,value:account?readLibrary(account):empty()}));
 useEffect(()=>{const update=()=>setState({account,value:account?readLibrary(account):empty()});update();window.addEventListener(LIBRARY_EVENT,update);return()=>window.removeEventListener(LIBRARY_EVENT,update);},[account]);return state.account===account?state.value:empty();
}
export function collectionKindMatches(file:TeleFile,kind:Collection["kind"]){return !isFolderEntry(file)&&file.mime.toLowerCase().startsWith(kind==="album"?"image/":"audio/");}
export function appendVisit(state:LibraryState,id:string,at:number):LibraryState{return !state.historyEnabled?state:{...state,history:[{id,at},...state.history.filter(x=>x.id!==id)].slice(0,200)};}
export function recordMediaVisit(id:string){
 const a=useAuthStore.getState(),account=a.phoneNumber;if(!account)return;
 const file=resolveLibraryFile(account,id);if(!file||! /^(image|audio|video)\//i.test(file.mime))return;
 try{const state=readLibrary(account);if(!state.historyEnabled)return;mutateLibrary(account,s=>appendVisit(s,id,Date.now()),a.sessionString);}catch{/* History is optional. */}
}
export function toggleFolderPin(account:string,id:string){
 const file=resolveLibraryFile(account,id);if(!file||!isFolderEntry(file))throw Error("Folder unavailable");
 return mutateLibrary(account,s=>({...s,pins:s.pins.includes(id)?s.pins.filter(x=>x!==id):[...s.pins,id]}));
}
