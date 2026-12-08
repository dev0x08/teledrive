import {cacheAccount} from "@/lib/telegram/mediaDiskCache";
import {withinFolder} from "@/lib/secure/folderPrivacy";
import type {TeleFile} from "@/lib/types";
export type SmartPolicy={channels:string[];folders:string[]};
const key=(account:string)=>"td-smart-sync-v1:"+cacheAccount(account);
export function readSmartPolicy(account:string):SmartPolicy{
 try{const p=JSON.parse(localStorage.getItem(key(account))??"null");return {channels:Array.isArray(p?.channels)?p.channels.filter((x:unknown)=>typeof x==="string"&&(x==="me"||/^-100\d+$/.test(x))).slice(0,100):[],folders:Array.isArray(p?.folders)?p.folders.filter((x:unknown)=>typeof x==="string"&&x.startsWith("/")).slice(0,100):[]};}catch{return {channels:[],folders:[]};}
}
export function writeSmartPolicy(account:string,p:SmartPolicy){localStorage.setItem(key(account),JSON.stringify(p));window.dispatchEvent(new Event("td-smart-policy"));}
export function inSmartFolder(f:TeleFile,p:SmartPolicy){return !f.versionOf&&p.folders.some(root=>withinFolder(f.folderPath,root));}
