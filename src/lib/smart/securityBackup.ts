import {derivePasscodeKey,bytesToBase64,base64ToBytes} from "@/lib/secure/appLock";
export type SecurityPreferences={account:string;createdAt:number;appLock:boolean;autoLockMinutes:number;lockOnMinimize:boolean;privacyShield:boolean;encryptionConfigured:boolean;alerts:boolean};
const rounds=600000;
const aad=new TextEncoder().encode("TeleDrive security preferences v1");
export function parseSecurityPreferences(raw:unknown):SecurityPreferences{
 if(!raw||typeof raw!=="object")throw Error("Invalid preferences");
 const p=raw as SecurityPreferences;
 if(typeof p.account!=="string"||!/^[a-f0-9]{64}$/.test(p.account)||!Number.isSafeInteger(p.createdAt)||p.createdAt<=0||![-1,0,1,5,10,15,30,60].includes(p.autoLockMinutes)||[p.appLock,p.lockOnMinimize,p.privacyShield,p.encryptionConfigured,p.alerts].some(v=>typeof v!=="boolean"))throw Error("Invalid preferences");
 // Deliberate allowlist: never include verifier, PIN, session, key, recovery grant or token.
 return {account:p.account,createdAt:p.createdAt,appLock:p.appLock,autoLockMinutes:p.autoLockMinutes,lockOnMinimize:p.lockOnMinimize,privacyShield:p.privacyShield,encryptionConfigured:p.encryptionConfigured,alerts:p.alerts};
}
export async function encryptSecurityPreferences(raw:SecurityPreferences,password:string){
 if(password.length<12)throw Error("Password must contain at least 12 characters");
 const data=parseSecurityPreferences(raw),salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await derivePasscodeKey(password,salt,rounds);
 const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad},key,new TextEncoder().encode(JSON.stringify(data)));
 return JSON.stringify({v:1,kdf:"PBKDF2-SHA256",iterations:rounds,salt:bytesToBase64(salt),iv:bytesToBase64(iv),ciphertext:bytesToBase64(new Uint8Array(ct))});
}
export async function decryptSecurityPreferences(text:string,password:string){
 if(text.length>65536)throw Error("Oversized backup");
 const raw=JSON.parse(text);
 if(raw?.v!==1||raw.kdf!=="PBKDF2-SHA256"||raw.iterations!==rounds||typeof raw.salt!=="string"||typeof raw.iv!=="string"||typeof raw.ciphertext!=="string")throw Error("Invalid backup");
 const salt=new Uint8Array(base64ToBytes(raw.salt)),iv=new Uint8Array(base64ToBytes(raw.iv)),ct=new Uint8Array(base64ToBytes(raw.ciphertext));
 if(salt.length!==32||iv.length!==12||ct.length<17||ct.length>16384)throw Error("Invalid backup");
 const key=await derivePasscodeKey(password,salt,rounds);
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:aad},key,ct);
 return parseSecurityPreferences(JSON.parse(new TextDecoder().decode(plain)));
}
export function strongerPreferences(current:{autoLockMinutes:number;lockOnMinimize:boolean;privacyShield:boolean},backup:SecurityPreferences){
 const mins=current.autoLockMinutes;
 return {autoLockMinutes:backup.autoLockMinutes>=0&&(mins<0||backup.autoLockMinutes<mins)?backup.autoLockMinutes:mins,lockOnMinimize:current.lockOnMinimize||backup.lockOnMinimize,privacyShield:current.privacyShield||backup.privacyShield};
}
