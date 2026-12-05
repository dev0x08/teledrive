import {invoke} from "@tauri-apps/api/core";
import {Api} from "telegram";
import {sha256} from "@noble/hashes/sha256";
import {bytesToHex} from "@noble/hashes/utils";
import {getPlatform} from "../platform";
import {isTauriRuntime} from "../runtime/bridge";
import {ensureConnected} from "../telegram/client";
import type {StoredAppLockConfig} from "./appLock";

export type DelayMethod="device_passcode"|"telegram";
export const RECOVERY_WAIT_MS:Record<DelayMethod,number>={device_passcode:86400000,telegram:43200000};
export type DelayRecord={id:string;lockId:string;method:DelayMethod;started:number;due:number};
export type DelayStatus={method:DelayMethod;remaining:number|null;ready:boolean};
type Records=Partial<Record<DelayMethod,DelayRecord>>;
const methods:DelayMethod[]=["device_passcode","telegram"];
const digest=(s:string)=>bytesToHex(sha256(new TextEncoder().encode(s)));
const keyFor=(phone:string)=>digest("td-pin-recovery:"+phone.replace(/\D/g,""));
export function recoveryLockId(config:StoredAppLockConfig){
 return digest(JSON.stringify([config.mode,config.saltB64??null,config.canaryCiphertextB64??null,config.recoveryEpoch??null,config.mode==="device_biometric"?config.updatedAt:null]));
}
function ios(){return isTauriRuntime()&&getPlatform()==="ios";}
let queue:Promise<unknown>=Promise.resolve();
function serialized<T>(fn:()=>Promise<T>):Promise<T>{const p=queue.then(fn,fn);queue=p.catch(()=>{});return p;}
async function read(phone:string):Promise<Records>{
 const key=keyFor(phone);
 let raw:unknown;
 if(ios())raw=await invoke("recovery_keychain",{op:"get",key});
 else{const str=await invoke<string|null>("load_vault_value",{key:"recovery:"+key});raw=str===null?null:JSON.parse(str);}
 if(raw===null)return {};
 if(typeof raw!=="object"||Array.isArray(raw))throw Error("RECOVERY_STORAGE");
 const obj=raw as Records;
 for(const method of methods){const x=obj[method];if(x!==undefined&&(!x||typeof x.id!=="string"||typeof x.lockId!=="string"||x.method!==method||!Number.isSafeInteger(x.started)||x.started<=0||x.due!==x.started+RECOVERY_WAIT_MS[method]))throw Error("RECOVERY_STORAGE");}
 return obj;
}
async function write(phone:string,records:Records){
 const key=keyFor(phone),value=JSON.stringify(records);
 if(ios()){if(await invoke("recovery_keychain",{op:"set",key,value})!==true)throw Error("RECOVERY_STORAGE");}
 else await invoke("save_vault_value",{key:"recovery:"+key,value});
}
export async function clearRecoveryRequests(phone:string|null|undefined){
 if(!phone)return;
 await serialized(async()=>{const key=keyFor(phone);if(ios()){if(await invoke("recovery_keychain",{op:"delete",key})!==true)throw Error("RECOVERY_STORAGE");}else await invoke("delete_vault_value",{key:"recovery:"+key});});
 anchors.delete(keyFor(phone));
}
export async function monotonicMs():Promise<number>{
 const n=ios()?await invoke<number>("recovery_monotonic_ms"):performance.now();
 if(!Number.isFinite(n)||n<0)throw Error("RECOVERY_CLOCK");
 return n;
}
const anchors=new Map<string,{server:number;mono:number}>();
// Direct authenticated MTProto RPC; no cached config/timeOffset or device wall clock.
export async function serverRecoveryTime(phone:string):Promise<number>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const work=(async()=>{const client=await ensureConnected();const result=await client.invoke(new Api.help.GetConfig());
   if(!Number.isSafeInteger(result.date)||result.date<1577836800||result.testMode||result.expires<result.date)throw Error("RECOVERY_CLOCK");
   return result.date*1000;
  })();
  const server=await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("RECOVERY_CLOCK")),12000);})]);
  const mono=await monotonicMs();
  const previous=anchors.get(keyFor(phone));
  // Reject backwards server readings rather than extrapolating authorization.
  if(previous&&server+2000<previous.server)throw Error("RECOVERY_CLOCK");
  anchors.set(keyFor(phone),{server,mono});
  return server;
 }catch{throw Error("RECOVERY_CLOCK");}finally{if(timer!==undefined)clearTimeout(timer);}
}
export function delayRemaining(record:DelayRecord,server:number){return Math.max(0,record.due-server);}
export async function recoveryStatus(phone:string,lockId:string,refresh=false):Promise<DelayStatus[]>{
 const records=await serialized(()=>read(phone));
 const rows=methods.map(m=>records[m]).filter((x):x is DelayRecord=>!!x&&x.lockId===lockId);
 if(!rows.length)return [];
 const online=refresh?await serverRecoveryTime(phone):null;
 const anchor=anchors.get(keyFor(phone)),mono=await monotonicMs();
 const estimate=online??(anchor&&mono>=anchor.mono?anchor.server+mono-anchor.mono:null);
 return rows.map(x=>({method:x.method,remaining:estimate===null?null:delayRemaining(x,estimate),ready:online!==null&&online>=x.due}));
}
export async function authorizeDelay(phone:string,lockId:string,method:DelayMethod,valid:()=>boolean){
 const server=await serverRecoveryTime(phone);
 return serialized(async()=>{
  if(!valid())throw Error("RECOVERY_EXPIRED");
  const records=await read(phone);if(!valid())throw Error("RECOVERY_EXPIRED");
  const existing=records[method];
  if(existing?.lockId===lockId){
   if(server<existing.started-2000)throw Error("RECOVERY_CLOCK");
   return {record:existing,ready:server>=existing.due,created:false};
  }
  // Round start up by one second to avoid early release from integer server timestamps.
  const started=server+1000;
  const record:DelayRecord={id:crypto.randomUUID(),lockId,method,started,due:started+RECOVERY_WAIT_MS[method]};
  await write(phone,{...records,[method]:record});
  return {record,ready:false,created:true};
 });
}
export async function verifyDelay(phone:string,record:DelayRecord,valid:()=>boolean){
 const server=await serverRecoveryTime(phone);
 await serialized(async()=>{const stored=(await read(phone))[record.method];
  if(!valid()||!stored||stored.id!==record.id||stored.lockId!==record.lockId||stored.due!==record.due||server<stored.due)throw Error("RECOVERY_EXPIRED");
 });
}
