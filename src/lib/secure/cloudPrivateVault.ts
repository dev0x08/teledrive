import { Api, utils } from "telegram";
import { getClient } from "@/lib/telegram/client";
import { uploadFileToTelegram } from "@/lib/telegram/uploader";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { base64ToBytes, bytesToBase64, verifyCanary } from "./appLock";
import { sameVaultPasswordConfig,sameVaultContentKey,type VaultPasswordConfig } from "./privateVaultPassword";
import { readPrivateBody, type PrivateVaultEntry, type PrivateVaultMeta } from "./privateVaultStorage";

export const PRIVATE_VAULT_CHANNEL = "TeleDrive Private Vault";
const PREFIX = "tdv1:";
const LIMIT = 64 * 1024 * 1024;
const HEADER_LIMIT = 64 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const bytes = (s: string) => new Uint8Array(base64ToBytes(s));
const aad = (id: string, part: string) => encoder.encode(id + ":" + part);
const uuid = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
type Config = VaultPasswordConfig;
type Check = () => void;
type RemoteDoc = { id: number; media: Api.TypeMessageMedia; document: Api.Document };
type Cloud = { channel: string; config: Config | null; configId?:number; docs: Map<string, RemoteDoc[]>; deletes: Map<string, string[]> };
const configOf = (v: Config): Config => ({salt:v.salt,ivB64:v.ivB64,ciphertextB64:v.ciphertextB64,...(v.wrappedKey?{wrappedKey:v.wrappedKey,wrapIv:v.wrapIv}:{})});
function parseConfig(raw: string): Config {
 const value=JSON.parse(raw) as Config;
 if(typeof value.salt!=="string"||typeof value.ivB64!=="string"||typeof value.ciphertextB64!=="string"||value.salt.length>100||value.ivB64.length>40||value.ciphertextB64.length>1024||bytes(value.salt).length!==32||bytes(value.ivB64).length!==12||bytes(value.ciphertextB64).length<16)throw Error("Invalid cloud vault configuration");
 if((value.wrappedKey!==undefined||value.wrapIv!==undefined)&&(typeof value.wrappedKey!=="string"||typeof value.wrapIv!=="string"||value.wrappedKey.length>100||value.wrapIv.length>40||bytes(value.wrappedKey).length!==48||bytes(value.wrapIv).length!==12))throw Error("Invalid wrapped vault key");
 return configOf(value);
}
const equalConfig=sameVaultPasswordConfig;
function isPrivateOwner(entity: unknown): entity is Api.Channel {
 return entity instanceof Api.Channel && Boolean(entity.creator && entity.broadcast && !entity.username && !(entity.usernames??[]).some(u=>u.active));
}
async function locate(check:Check, create=false):Promise<string|null>{
 const client=getClient(),found=new Set<string>();
 for(const folder of [0,1]){
  check();
  // iterDialogs, rather than a single page, prevents duplicate creation on large accounts.
  for await(const dialog of client.iterDialogs({folder})){
   check();
   if(dialog.title!==PRIVATE_VAULT_CHANNEL)continue;
   if(!isPrivateOwner(dialog.entity))throw Error("Unsafe private vault channel");
   found.add(canonicalChannelId(String(dialog.id)));
  }
 }
 if(found.size>1)throw Error("Multiple private vault channels; resolve manually");
 if(found.size===1)return [...found][0];
 if(!create)return null;
 check();
 const result=await client.invoke(new Api.channels.CreateChannel({title:PRIVATE_VAULT_CHANNEL,about:"Encrypted TeleDrive private vault. Keep all encrypted records.",broadcast:true}));
 check();
 if(!(result instanceof Api.Updates || result instanceof Api.UpdatesCombined))throw Error("Channel creation not confirmed");
 const entity=result.chats.find(isPrivateOwner);
 if(!entity)throw Error("Private channel creation not confirmed");
 return canonicalChannelId(utils.getPeerId(entity));
}
async function scan(channel:string,check:Check):Promise<Cloud>{
 const client=getClient();
 check();
 const entity=await client.getEntity(channel);
 if(!isPrivateOwner(entity)||entity.title!==PRIVATE_VAULT_CHANNEL)throw Error("Vault channel is no longer private, owned or correctly named");
 const out:Cloud={channel,config:null,docs:new Map(),deletes:new Map()};
 let configId=Number.POSITIVE_INFINITY;
 for await(const msg of client.iterMessages(channel,{})){
  check();
  const caption=msg.message??"";
  if(caption.startsWith(PREFIX+"config:")){
   const cfg=parseConfig(caption.slice((PREFIX+"config:").length));
   // Message IDs provide a shared ordering even when both devices saw an
   // empty channel. The first published configuration owns the vault.
   if(!out.config || msg.id<configId){
    out.config=cfg;
    configId=msg.id;
    out.configId=msg.id;
   }
  }else if(caption.startsWith(PREFIX+"file:")){
   const id=caption.slice((PREFIX+"file:").length);
   if(!uuid(id)||!(msg.media instanceof Api.MessageMediaDocument)||!(msg.media.document instanceof Api.Document))throw Error("Invalid vault document");
   const document=msg.media.document;
   const name=document.attributes.find(a=>a instanceof Api.DocumentAttributeFilename);
   if(!(name instanceof Api.DocumentAttributeFilename)||name.fileName!==id+".tdv"||Number(document.size)>LIMIT+HEADER_LIMIT+20||Number(document.size)<20)throw Error("Invalid vault document metadata");
   const list=out.docs.get(id)??[];list.push({id:msg.id,media:msg.media,document});out.docs.set(id,list);
  }else if(caption.startsWith(PREFIX+"delete:")){
   const match=/^tdv1:delete:([0-9a-f-]{36}):([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/i.exec(caption);
   if(!match||!uuid(match[1])||caption.length>512)throw Error("Invalid vault deletion record");
   const list=out.deletes.get(match[1])??[];list.push(match[2]+":"+match[3]);out.deletes.set(match[1],list);
  }
 }
 if(!out.config&&(out.docs.size||out.deletes.size))throw Error("Vault configuration missing");
 return out;
}
export async function discoverCloudVault(check:Check):Promise<Config|null>{
 const channel=await locate(check);
 if(!channel)return null;
 const remote=await scan(channel,check);
 if(!remote.config)throw Error("Cloud vault channel has no configuration");
 return remote.config;
}
export async function readCloudVaultConfig(channel:string,check:Check):Promise<Config>{
 const remote=await scan(channel,check);
 if(!remote.config)throw Error("Cloud vault configuration missing");
 return remote.config;
}
/** Update the authoritative config message in place; do not delete or rewrite file records. */
export async function updateCloudVaultPassword(vault:PrivateVaultMeta,next:Config,key:CryptoKey,check:Check){
 if(!vault.cloudChannel||!sameVaultContentKey(vault,next)||!await verifyCanary(key,next.ivB64,next.ciphertextB64))throw Error("Invalid vault password change");
 const channel=vault.cloudChannel;
 const remote=await scan(channel,check);
 if(!remote.config||!equalConfig(remote.config,vault)||!Number.isSafeInteger(remote.configId))throw Error("Cloud vault changed; unlock again");
 check();
 await getClient().editMessage(channel,{message:remote.configId!,text:PREFIX+"config:"+JSON.stringify(configOf(next))});
 check();
 const confirmed=await scan(channel,check);
 if(!confirmed.config||!equalConfig(confirmed.config,next)||confirmed.configId!==remote.configId)throw Error("Vault password change not confirmed");
}
export async function encodeVaultRecord(entry:PrivateVaultEntry,body:ArrayBuffer,key:CryptoKey):Promise<Blob>{
 if(!uuid(entry.id)||body.byteLength>LIMIT+HEADER_LIMIT+20)throw Error("Invalid vault record");
 let e=entry,data=body;
 if(entry.legacy){
  const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(entry.bodyIv)},key,body);
  if(raw.byteLength<4)throw Error("Invalid legacy vault");
  const n=new DataView(raw).getUint32(0);
  if(n>raw.byteLength-4||n>HEADER_LIMIT)throw Error("Invalid legacy name");
  const name=raw.slice(4,4+n),plain=raw.slice(4+n);
  if(plain.byteLength>LIMIT)throw Error("Vault file too large");
  const ni=crypto.getRandomValues(new Uint8Array(12)),bi=crypto.getRandomValues(new Uint8Array(12));
  const nameCipher=await crypto.subtle.encrypt({name:"AES-GCM",iv:ni,additionalData:aad(entry.id,"name")},key,name);
  data=await crypto.subtle.encrypt({name:"AES-GCM",iv:bi,additionalData:aad(entry.id,"body")},key,plain);
  e={id:entry.id,bodyIv:bytesToBase64(bi),nameIv:bytesToBase64(ni),nameCipher};
 }
 if(!e.nameIv||!e.nameCipher||bytes(e.bodyIv).length!==12||bytes(e.nameIv).length!==12||data.byteLength>LIMIT+16)throw Error("Invalid encrypted record");
 // Authenticate before copying; only ciphertext is included in the envelope.
 await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(e.bodyIv),additionalData:aad(e.id,"body")},key,data);
 await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(e.nameIv),additionalData:aad(e.id,"name")},key,e.nameCipher);
 const header=encoder.encode(JSON.stringify({v:1,id:e.id,bodyIv:e.bodyIv,nameIv:e.nameIv,nameCipher:bytesToBase64(new Uint8Array(e.nameCipher))}));
 if(header.length>HEADER_LIMIT)throw Error("Vault header too large");
 const size=new Uint8Array(4);new DataView(size.buffer).setUint32(0,header.length);
 return new Blob([size,header,data],{type:"application/octet-stream"});
}
export async function decodeVaultRecord(id:string,raw:ArrayBuffer,key:CryptoKey){
 if(!uuid(id)||raw.byteLength<20||raw.byteLength>LIMIT+HEADER_LIMIT+20)throw Error("Invalid vault record");
 const n=new DataView(raw).getUint32(0);
 if(n<2||n>HEADER_LIMIT||n+20>raw.byteLength)throw Error("Invalid vault header");
 const h=JSON.parse(decoder.decode(raw.slice(4,4+n)));
 if(h.v!==1||h.id!==id||typeof h.bodyIv!=="string"||typeof h.nameIv!=="string"||typeof h.nameCipher!=="string"||bytes(h.bodyIv).length!==12||bytes(h.nameIv).length!==12)throw Error("Invalid vault identity");
 const nameCipher=bytes(h.nameCipher).buffer,body=raw.slice(4+n);
 if(body.byteLength>LIMIT+16)throw Error("Vault file too large");
 const name=decoder.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(h.nameIv),additionalData:aad(id,"name")},key,nameCipher));
 await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(h.bodyIv),additionalData:aad(id,"body")},key,body);
 return {entry:{id,bodyIv:h.bodyIv,nameIv:h.nameIv,nameCipher} satisfies PrivateVaultEntry,body,name};
}
export async function makeVaultTombstone(id:string,key:CryptoKey):Promise<string>{
 if(!uuid(id))throw Error("Invalid vault identity");
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(id,"delete")},key,encoder.encode("deleted"));
 return bytesToBase64(iv)+":"+bytesToBase64(new Uint8Array(ct));
}
export async function checkTombstone(id:string,record:string,key:CryptoKey){
 const [iv,ct]=record.split(":");
 if(!iv||!ct||bytes(iv).length!==12)throw Error("Invalid tombstone");
 if(decoder.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(iv),additionalData:aad(id,"delete")},key,bytes(ct)))!=="deleted")throw Error("Invalid tombstone");
}
type Restored = Awaited<ReturnType<typeof decodeVaultRecord>>;
type Persist = (next:PrivateVaultMeta, previousRevision:number, restored:Restored[], removed:string[])=>Promise<void>;
async function readRemote(doc:RemoteDoc,id:string,key:CryptoKey,check:Check):Promise<Restored>{
 check();
 const raw=await getClient().downloadMedia(doc.media,{});
 check();
 if(!(raw instanceof Uint8Array)||raw.byteLength!==Number(doc.document.size))throw Error("Incomplete vault download");
 return decodeVaultRecord(id,new Uint8Array(raw).buffer,key);
}
const docIdentity=(doc:RemoteDoc)=>String(doc.id)+":"+String(doc.document.id)+":"+String(doc.document.size);
export async function syncCloudVault(account:string,vault:PrivateVaultMeta,key:CryptoKey,check:Check,progress:(done:number,total:number)=>void,persist:Persist){
 const client=getClient();
 check();
 // Once linked, never silently create a replacement for a deleted/renamed channel.
 const channel=vault.cloudChannel||await locate(check,true);
 if(!channel)throw Error("Vault channel unavailable");
 let remote=await scan(channel,check);
 if(!remote.config){
  if(vault.cloudChannel)throw Error("Cloud vault configuration missing");
  check();
  await client.sendMessage(channel,{message:PREFIX+"config:"+JSON.stringify(configOf(vault))});
  remote=await scan(channel,check);
 }
 if(!remote.config||!equalConfig(remote.config,vault)||!await verifyCanary(key,remote.config.ivB64,remote.config.ciphertextB64))throw Error("Cloud vault differs from local vault");
 let current=vault;
 async function commit(patch:Partial<PrivateVaultMeta>,restored:Restored[]=[],removed:string[]=[]){
  check();
  const next={...current,...patch,revision:current.revision+1};
  await persist(next,current.revision,restored,removed);
  current=next;
  check();
 }
 const tombstones={...(vault.tombstones??{})};
 for(const [id,records] of remote.deletes){
  for(const record of records){check();await checkTombstone(id,record,key);}
  tombstones[id]=records[0];
 }
 for(const [id,record] of Object.entries(tombstones)){
  check();
  await checkTombstone(id,record,key);
  if(!remote.deletes.has(id))await client.sendMessage(channel,{message:PREFIX+"delete:"+id+":"+record});
 }
 const removed=vault.items.filter(e=>Boolean(tombstones[e.id])).map(e=>e.id);
 const local=vault.items.filter(e=>!tombstones[e.id]);
 const verified={...(vault.cloudVerified??{})};
 for(const id of Object.keys(verified))if(tombstones[id]||!remote.docs.has(id))delete verified[id];
 await commit({items:local,tombstones,cloudChannel:channel,cloudVerified:verified},[],removed);
 // Only delete the authenticated ciphertext belonging to an authenticated deletion record.
 // Retain tombstones so stale devices cannot resurrect the deleted file.
 for(const [id,docs] of remote.docs){
  if(!tombstones[id])continue;
  for(const doc of docs){
   await readRemote(doc,id,key,check);
   check();
   await client.deleteMessages(channel,[doc.id],{revoke:true});
  }
 }
 const localIds=new Set(local.map(e=>e.id));
 const upload=local.filter(e=>!remote.docs.has(e.id));
 const download=[...remote.docs.entries()].filter(([id])=>!tombstones[id]&&!localIds.has(id));
 const verify=local.filter(e=>{const docs=remote.docs.get(e.id);return docs?.length&&verified[e.id]!==docIdentity(docs[0]);});
 const total=upload.length+download.length+verify.length;
 let done=0;progress(done,total);
 for(const e of verify){
  const doc=remote.docs.get(e.id)![0];
  // Never trust a caption alone as proof that the remote file was backed up.
  const record=await readRemote(doc,e.id,key,check);
  // Nonlegacy files use immutable IDs; compare their authenticated ciphertext.
  if(!e.legacy){
   const body=await readPrivateBody(account,e.id);
   const a=new Uint8Array(body),b=new Uint8Array(record.body);
   if(e.bodyIv!==record.entry.bodyIv||e.nameIv!==record.entry.nameIv||!e.nameCipher||!record.entry.nameCipher||a.length!==b.length||a.some((v,i)=>v!==b[i])||bytesToBase64(new Uint8Array(e.nameCipher))!==bytesToBase64(new Uint8Array(record.entry.nameCipher)))throw Error("Conflicting encrypted vault record");
  }
  verified[e.id]=docIdentity(doc);await commit({cloudVerified:{...verified}});progress(++done,total);
 }
 for(const e of upload){
  check();
  const blob=await encodeVaultRecord(e,await readPrivateBody(account,e.id),key);
  check();
  const file=new File([blob],e.id+".tdv",{type:"application/octet-stream"});
  const sent=await uploadFileToTelegram(channel,file.name,file.size,file,"/",undefined,undefined,false,null,{allowMultiSegment:false,privateVaultCaption:PREFIX+"file:"+e.id,waitUntilReady:async()=>check()});
  check();
  if(!(sent?.media instanceof Api.MessageMediaDocument)||!(sent.media.document instanceof Api.Document)||Number(sent.media.document.size)!==file.size)throw Error("Vault upload not confirmed");
  verified[e.id]=String(sent.id)+":"+String(sent.media.document.id)+":"+String(sent.media.document.size);
  await commit({cloudVerified:{...verified}});progress(++done,total);
 }
 // Commit each restored ciphertext independently, keeping memory bounded and
 // retaining already restored files if a later download is interrupted.
 for(const [id,docs] of download){
  const record=await readRemote(docs[0],id,key,check);
  verified[id]=docIdentity(docs[0]);
  await commit({items:[...current.items,record.entry],cloudVerified:{...verified}},[record]);
  progress(++done,total);
 }
 check();
}
