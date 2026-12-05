import {base64ToBytes,bytesToBase64,derivePasscodeKey,verifyCanary} from "./appLock";
import type {PrivateVaultMeta} from "./privateVaultStorage";
export type VaultPasswordConfig=Pick<PrivateVaultMeta,"salt"|"ivB64"|"ciphertextB64"|"wrappedKey"|"wrapIv">;
const bytes=(s:string)=>new Uint8Array(base64ToBytes(s));
const aad=new TextEncoder().encode("TeleDrive.PrivateVault.password.v2");
async function rawLegacy(password:string,salt:Uint8Array<ArrayBuffer>){
 const base=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 return new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:600000,hash:"SHA-256"},base,256));
}
async function rawVaultKey(password:string,cfg:VaultPasswordConfig){
 if(Boolean(cfg.wrappedKey)!==Boolean(cfg.wrapIv))throw Error("Invalid vault password configuration");
 if(!cfg.wrappedKey)return rawLegacy(password,bytes(cfg.salt));
 const wrapping=await derivePasscodeKey(password,bytes(cfg.salt),600000);
 const raw=new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(cfg.wrapIv!),additionalData:aad},wrapping,bytes(cfg.wrappedKey)));
 if(raw.length!==32){raw.fill(0);throw Error("Invalid wrapped vault key");}
 return raw;
}
async function importKey(raw:Uint8Array<ArrayBuffer>){return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);}
export async function unlockVaultPassword(password:string,cfg:VaultPasswordConfig):Promise<CryptoKey>{
 const raw=await rawVaultKey(password,cfg);
 try{
  const key=await importKey(raw);
  if(!await verifyCanary(key,cfg.ivB64,cfg.ciphertextB64))throw Error("Incorrect vault password");
  return key;
 }finally{raw.fill(0);}
}
/** Password change only re-wraps the original content key; ciphertext is never rewritten. */
export async function changeVaultPassword(current:string,next:string,cfg:VaultPasswordConfig):Promise<VaultPasswordConfig>{
 if(next.length<12||next===current)throw Error("Invalid new password");
 const raw=await rawVaultKey(current,cfg);
 try{
  const key=await importKey(raw);
  if(!await verifyCanary(key,cfg.ivB64,cfg.ciphertextB64))throw Error("Incorrect vault password");
  const salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
  const wrapping=await derivePasscodeKey(next,salt,600000);
  const wrapped=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad},wrapping,raw);
  const result:VaultPasswordConfig={salt:bytesToBase64(salt),ivB64:cfg.ivB64,ciphertextB64:cfg.ciphertextB64,wrapIv:bytesToBase64(iv),wrappedKey:bytesToBase64(new Uint8Array(wrapped))};
  await unlockVaultPassword(next,result);
  return result;
 }finally{raw.fill(0);}
}
export function sameVaultContentKey(a:VaultPasswordConfig,b:VaultPasswordConfig){return a.ivB64===b.ivB64&&a.ciphertextB64===b.ciphertextB64;}
export function sameVaultPasswordConfig(a:VaultPasswordConfig,b:VaultPasswordConfig){return sameVaultContentKey(a,b)&&a.salt===b.salt&&a.wrappedKey===b.wrappedKey&&a.wrapIv===b.wrapIv;}
