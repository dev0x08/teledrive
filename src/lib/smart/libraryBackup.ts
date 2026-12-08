import {derivePasscodeKey,bytesToBase64,base64ToBytes} from "@/lib/secure/appLock";
import {cacheAccount} from "@/lib/telegram/mediaDiskCache";
import {parseLibrary,readLibrary,libraryEligible,libraryAccess,mutateLibrary,type LibraryState} from "./collections";
import {useFileStore} from "@/stores/fileStore";
import {useFolderPrivacy} from "@/lib/secure/folderPrivacy";
import {useUIStore} from "@/stores/uiStore";
import {ensureConnected} from "@/lib/telegram/client";
import {useAuthStore} from "@/stores/authStore";
const MAX=128*1024,CHUNK=3000,MARK="TDLIBRARYBACKUPV1",PART="TDLIBRARYPARTV1",ROUNDS=600000;
const aad=new TextEncoder().encode("TeleDrive library backup v1");
export type Preferences={theme:"light"|"dark"|"system";viewMode:"grid"|"list";sortBy:string};
export type LibraryBackup={v:1;account:string;at:number;library:Pick<LibraryState,"collections"|"pins"|"tags">;prefs:Preferences};
const SORTS=["name_asc","name_desc","date_asc","date_desc","size_asc","size_desc","type_asc","type_desc"];
export function parseLibraryBackup(raw:unknown):LibraryBackup{
 if(!raw||typeof raw!=="object")throw Error("Invalid backup");
 const p=raw as LibraryBackup;
 if(p.v!==1||typeof p.account!=="string"||!/^[a-f0-9]{64}$/.test(p.account)||!Number.isSafeInteger(p.at)||p.at<=0||!p.library||!Array.isArray(p.library.collections)||!Array.isArray(p.library.pins)||!p.library.tags||!p.prefs||!["light","dark","system"].includes(p.prefs.theme)||!["grid","list"].includes(p.prefs.viewMode)||!SORTS.includes(p.prefs.sortBy))throw Error("Invalid backup");
 const s=parseLibrary(p.library);return {v:1,account:p.account,at:p.at,library:{collections:s.collections,pins:s.pins,tags:s.tags},prefs:{theme:p.prefs.theme,viewMode:p.prefs.viewMode,sortBy:p.prefs.sortBy}};
}
function filtered(account:string,lib:LibraryBackup["library"]){
 const eligible=new Set(useFileStore.getState().files.filter(f=>libraryEligible(f,useFolderPrivacy.getState().roots)).map(f=>f.id));
 return {collections:lib.collections.map(c=>({...c,items:c.items.filter(id=>eligible.has(id))})),pins:lib.pins.filter(id=>eligible.has(id)),tags:Object.fromEntries(Object.entries(lib.tags).filter(([id])=>eligible.has(id)))};
}
export function captureLibrary(account:string,session:string|null):LibraryBackup{
 if(!libraryAccess(account,session))throw Error("Session changed");
 const s=readLibrary(account),ui=useUIStore.getState();
 return parseLibraryBackup({v:1,account:cacheAccount(account),at:Date.now(),library:filtered(account,s),prefs:{theme:ui.theme,viewMode:ui.viewMode,sortBy:SORTS.includes(ui.sortBy)?ui.sortBy:"name_asc"}});
}
export async function encryptLibraryBackup(raw:LibraryBackup,password:string){
 if(password.length<12)throw Error("Password too short");
 const plain=new TextEncoder().encode(JSON.stringify(parseLibraryBackup(raw)));if(plain.length>MAX)throw Error("Backup too large");
 const salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12)),key=await derivePasscodeKey(password,salt,ROUNDS);
 const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad},key,plain);
 return JSON.stringify({v:1,salt:bytesToBase64(salt),iv:bytesToBase64(iv),cipher:bytesToBase64(new Uint8Array(cipher))});
}
export async function decryptLibraryBackup(text:string,password:string){
 if(text.length>MAX*2||password.length<12)throw Error("Invalid backup");
 const p=JSON.parse(text);if(p.v!==1||typeof p.salt!=="string"||typeof p.iv!=="string"||typeof p.cipher!=="string")throw Error("Invalid envelope");
 const salt=new Uint8Array(base64ToBytes(p.salt)),iv=new Uint8Array(base64ToBytes(p.iv)),cipher=new Uint8Array(base64ToBytes(p.cipher));
 if(salt.length!==32||iv.length!==12||cipher.length<17||cipher.length>MAX+16)throw Error("Invalid envelope");
 const key=await derivePasscodeKey(password,salt,ROUNDS),data=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:aad},key,cipher);
 return parseLibraryBackup(JSON.parse(new TextDecoder().decode(data)));
}
export function applyLibraryBackup(account:string,session:string|null,raw:LibraryBackup,expected:string){
 if(!libraryAccess(account,session)||raw.account!==cacheAccount(account)||JSON.stringify(readLibrary(account))!==expected)throw Error("Library changed");
 const backup=parseLibraryBackup(raw),lib=filtered(account,backup.library);
 // Preserve local history and never restore authentication or security settings.
 mutateLibrary(account,s=>({...s,...lib}),session);
 const ui=useUIStore.getState();ui.setTheme(backup.prefs.theme);ui.setViewMode(backup.prefs.viewMode);ui.setSortBy(backup.prefs.sortBy);
}
type Manifest={id:string;parts:number[]};
function parseManifest(s:string):Manifest{
 if(!s.startsWith(MARK+"\n"))throw Error("Invalid manifest");
 const p=JSON.parse(s.slice(MARK.length+1));if(!/^[a-f0-9-]{36}$/.test(p.id)||!Array.isArray(p.parts)||p.parts.length<1||p.parts.length>Math.ceil(MAX*2/CHUNK)||new Set(p.parts).size!==p.parts.length||p.parts.some((n:unknown)=>typeof n!=="number"||!Number.isSafeInteger(n)||n<=0))throw Error("Invalid manifest");return p;
}
function guard(account:string,session:string|null,signal:AbortSignal){if(signal.aborted||!libraryAccess(account,session))throw Error("Session changed");}
export async function publishLibraryBackup(account:string,session:string|null,encrypted:string,signal:AbortSignal){
 guard(account,session,signal);if(!encrypted||encrypted.length>MAX*2)throw Error("Backup limit");
 const client=await ensureConnected(),id=crypto.randomUUID(),parts:number[]=[];
 for(let offset=0;offset<encrypted.length;offset+=CHUNK){guard(account,session,signal);
  const m=await client.sendMessage("me",{message:PART+"\n"+id+"\n"+parts.length+"\n"+encrypted.slice(offset,offset+CHUNK),parseMode:undefined});guard(account,session,signal);
  const mid=Number(m.id);if(!Number.isSafeInteger(mid)||mid<=0)throw Error("Invalid message");parts.push(mid);
 }
 guard(account,session,signal);await client.sendMessage("me",{message:MARK+"\n"+JSON.stringify({id,parts}),parseMode:undefined});guard(account,session,signal);
}
export async function fetchLatestLibraryBackup(account:string,session:string|null,signal:AbortSignal){
 guard(account,session,signal);const client=await ensureConnected();guard(account,session,signal);
 const rows=await client.getMessages("me",{search:MARK,limit:20});guard(account,session,signal);
 const latest=rows.filter(m=>m.message?.startsWith(MARK+"\n")).sort((a,b)=>Number(b.id)-Number(a.id))[0];if(!latest)throw Error("No backup");
 const manifest=parseManifest(latest.message),parts:string[]=[];
 for(let i=0;i<manifest.parts.length;i+=20){guard(account,session,signal);const batch=manifest.parts.slice(i,i+20),messages=await client.getMessages("me",{ids:batch});guard(account,session,signal);
  for(let j=0;j<batch.length;j++){const m=messages.find(x=>Number(x.id)===batch[j]),prefix=PART+"\n"+manifest.id+"\n"+(i+j)+"\n";if(!m?.message?.startsWith(prefix))throw Error("Missing backup part");parts.push(m.message.slice(prefix.length));}
 }
 const encrypted=parts.join("");if(encrypted.length>MAX*2)throw Error("Backup limit");return encrypted;
}
