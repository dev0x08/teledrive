import { getClient } from "./client";
import { useAuthStore } from "@/stores/authStore";
const MARKER="TELEDRIVETAGV1";
const storeKey=(account:string)=>"td:channel-tag-events:v1:"+account;
const validKey=(key:string)=>/^(?:me|-100\d+):\d+$/.test(key);
const validTag=(tag:string)=>["","personal","work","important"].includes(tag);
type TagEvent={key:string;tag:string;at:number;id:string;pending?:boolean};
type TagEvents=Record<string,TagEvent>;
function valid(e:unknown):e is TagEvent{
 if(!e||typeof e!=="object")return false;
 const v=e as TagEvent;
 return typeof v.key==="string"&&validKey(v.key)&&typeof v.tag==="string"&&validTag(v.tag)&&Number.isSafeInteger(v.at)&&v.at>=0&&typeof v.id==="string"&&/^[\w-]{1,100}$/.test(v.id);
}
function read(account:string):TagEvents{
 const raw=localStorage.getItem(storeKey(account));
 if(raw){const data=JSON.parse(raw);if(!Array.isArray(data))throw Error("Invalid tag store");const events:TagEvents={};for(const e of data)if(valid(e))events[e.key]=e;return events;}
 const old=JSON.parse(localStorage.getItem("td:channel-tags:"+account)||"{}") as Record<string,string>;
 const events:TagEvents={};
 for(const [key,tag] of Object.entries(old))if(validKey(key)&&validTag(tag)&&tag)events[key]={key,tag,at:0,id:crypto.randomUUID(),pending:true};
 save(account,events);return events;
}
function save(account:string,events:TagEvents){localStorage.setItem(storeKey(account),JSON.stringify(Object.values(events)));}
function visible(events:TagEvents):Record<string,string>{
 return Object.fromEntries(Object.values(events).filter(e=>e.tag).map(e=>[e.key,e.tag]));
}
export function getChannelTags(account:string){return visible(read(account));}
export function changeChannelTag(account:string,key:string,tag:string){
 if(!validKey(key)||!validTag(tag))throw Error("Invalid tag");
 const events=read(account);
 events[key]={key,tag,at:Math.max(Date.now(),(events[key]?.at??0)+1),id:crypto.randomUUID(),pending:true};save(account,events);return visible(events);
}
function newer(a:TagEvent,b:TagEvent|undefined){
 return !b||a.at>b.at||(a.at===b.at&&a.id>b.id);
}
/** Explicit, account-scoped synchronization to the user's own Saved Messages.
 * Only channel/message IDs and color labels are sent; no filenames or file contents.
 * Tombstones retain removed labels, and stable IDs make repeated sends idempotent.
 */
export async function syncChannelTags(account:string):Promise<Record<string,string>>{
 const ensure=()=>{if(useAuthStore.getState().phoneNumber!==account)throw Error("Account changed");};
 ensure();const client=getClient();if(!client.connected)await client.connect();
 const remote:TagEvents={};let cursor=0;
 while(true){
  ensure();const page=await client.getMessages("me",{search:MARKER,limit:100,offsetId:cursor});
  ensure();if(!page.length)break;
  const oldest=Math.min(...page.map(m=>Number(m.id)).filter(n=>Number.isSafeInteger(n)&&n>0));
  if(!Number.isFinite(oldest)||(cursor&&oldest>=cursor))throw Error("Tag sync pagination failed");
  cursor=oldest;
  for(const m of page){
   const text=typeof m.message==="string"?m.message:"";
   if(!text.startsWith(MARKER+"\n"))continue;
   try{const data=JSON.parse(text.slice(MARKER.length+1));if(Array.isArray(data))for(const e of data)if(valid(e)&&newer(e,remote[e.key]))remote[e.key]={key:e.key,tag:e.tag,at:e.at,id:e.id};}catch{/* Ignore unrelated or malformed messages. */}
  }
 }
 const events=read(account);
 for(const e of Object.values(remote))if(newer(e,events[e.key])||events[e.key]?.id===e.id)events[e.key]=e;
 save(account,events);
 const pending=Object.values(events).filter(e=>e.pending);
 for(let i=0;i<pending.length;i+=20){
  ensure();const batch=pending.slice(i,i+20).map(({key,tag,at,id})=>({key,tag,at,id}));
  await client.sendMessage("me",{message:MARKER+"\n"+JSON.stringify(batch),parseMode:undefined});
  ensure();const current=read(account);
  for(const e of batch)if(current[e.key]?.id===e.id)current[e.key]={...e,pending:false};
  save(account,current);
 }
 return visible(read(account));
}
