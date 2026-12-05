import { invoke } from "@tauri-apps/api/core";
import { Api,type TelegramClient } from "telegram";
import { useAppLockStore } from "@/stores/appLockStore";
import { useAuthStore } from "@/stores/authStore";
import { createPasscodeConfig,saveAppLockConfig,loadAppLockConfig } from "./appLock";
import { recordSecurityEvent } from "./securityHistory";
import { createRecoveryClient,ensureConnected } from "../telegram/client";
import { getErrorCode,getMigrateDc,parseSentCode,maskPhone } from "../telegram/loginFlow";
import { safeComputeCheck,toBuffer } from "../telegram/srp-helper";
import { parseFloodWaitSeconds } from "../telegram/rateLimit";
import { getPlatform } from "../platform";
import { isTauriRuntime } from "../runtime/bridge";
import { authorizeDelay,verifyDelay,recoveryLockId,recoveryStatus,clearRecoveryRequests,serverRecoveryTime,monotonicMs,type DelayRecord } from "./recoveryDelay";
import i18n from "@/i18n";

export type RecoveryMethod="device_passcode"|"telegram";
const requestAfter=new Map<string,number>();
const normalize=(phone:string)=>phone.replace(/\D/g,"");
const ttl=5*60*1000;
export function createPasscodeRecovery(){
 const initial=useAppLockStore.getState(),auth=useAuthStore.getState(),config=initial.storedConfig;
 let closed=false,busy=false,client:TelegramClient|null=null,method:RecoveryMethod|null=null,verifiedUntil=0,delay:DelayRecord|null=null;
 const phone=auth.phoneNumber??"",lockId=config?recoveryLockId(config):"";
 let hash="",expires=0,attempts=0,expectedId="",authorized=false,passwordNeeded=false;
 const current=()=>!closed&&initial.enabled&&!!config&&useAppLockStore.getState().enabled&&useAppLockStore.getState().isLocked&&useAppLockStore.getState().storedConfig===config&&useAuthStore.getState().sessionString===auth.sessionString&&useAuthStore.getState().phoneNumber===auth.phoneNumber;
 const assert=()=>{if(!current())throw Error("RECOVERY_EXPIRED");};
 const exclusive=async<T>(fn:()=>Promise<T>):Promise<T>=>{if(busy)throw Error("RECOVERY_BUSY");assert();busy=true;try{return await fn();}catch(e){if(String(e).includes("RECOVERY_CLOCK"))recordSecurityEvent(phone,"recoveryClockFailed");throw e;}finally{busy=false;}};
 const cleanup=async()=>{
  const c=client;client=null;hash="";passwordNeeded=false;
  if(c){
   try{if(authorized)await Promise.race([c.invoke(new Api.auth.LogOut()),new Promise(resolve=>setTimeout(resolve,5000))]);}catch{/* Never affect active session. */}
   finally{await c.disconnect().catch(()=>{});}
  }
  authorized=false;
 };
 const grant=async(m:RecoveryMethod,strong=false)=>{
  assert();if(!phone)throw Error("RECOVERY_UNAVAILABLE");
  method=null;verifiedUntil=0;delay=null;
  if(!strong){
   const result=await authorizeDelay(phone,lockId,m,current);assert();
   if(result.created){recordSecurityEvent(phone,"recoveryRequested",{method:m});void invoke("notify_recovery_requested",{vietnamese:i18n.language.startsWith("vi")}).catch(()=>{});}
   if(!result.ready)return "waiting" as const;
   delay=result.record;
  }else await serverRecoveryTime(phone);
  const mono=await monotonicMs();assert();method=m;verifiedUntil=mono+ttl;
  return "verified" as const;
 };
 const verified=async()=>current()&&method!==null&&verifiedUntil>await monotonicMs()&&current();
 const verifyTelegram=async(result:unknown,strong=false)=>{
  if(!(result instanceof Api.auth.Authorization))throw Error("RECOVERY_NOT_AUTHORIZED");
  authorized=true;assert();
  if(!expectedId||String(result.user.id)!==expectedId){await cleanup();throw Error("RECOVERY_WRONG_ACCOUNT");}
  await cleanup();
  return grant("telegram",strong);
 };
 return {
  phone:auth.phoneNumber?maskPhone(auth.phoneNumber):"",
  deviceAvailable:getPlatform()==="ios"&&isTauriRuntime()&&!!phone,
  async status(refresh=false){assert();if(!phone)return [];try{const rows=await recoveryStatus(phone,lockId,refresh);assert();return rows;}catch(e){if(refresh&&String(e).includes("RECOVERY_CLOCK"))recordSecurityEvent(phone,"recoveryClockFailed");throw e;}},
  async cancelRequests(){return exclusive(async()=>{await clearRecoveryRequests(phone);assert();method=null;delay=null;verifiedUntil=0;recordSecurityEvent(phone,"recoveryCancelled");});},
  telegramAvailable:!!(auth.isAuthenticated&&auth.phoneNumber&&auth.apiId&&auth.apiHash&&auth.sessionString),
  async device(reason:string){return exclusive(async()=>{
   if(getPlatform()!=="ios"||!isTauriRuntime())throw Error("RECOVERY_UNAVAILABLE");
   if(!await invoke<boolean>("authenticate_device_owner",{reason,passcodeOnly:true,biometricsOnly:false})){
    recordSecurityEvent(auth.phoneNumber,"recoveryFailed",{method:"device_passcode"});return false;
   }
   return grant("device_passcode");
  });},
  async sendCode(){return exclusive(async()=>{
   if(!auth.isAuthenticated||!auth.phoneNumber||!auth.apiId||!auth.apiHash||!auth.sessionString)throw Error("RECOVERY_UNAVAILABLE");
   const phone=auth.phoneNumber;
   if((requestAfter.get(phone)??0)>await monotonicMs())throw Error("RECOVERY_WAIT");
   requestAfter.set(phone,await monotonicMs()+60000);
   await cleanup();assert();
   try{
    const active=await ensureConnected();const me=await active.getMe();
    if(!(me instanceof Api.User)||!me.phone||normalize(me.phone)!==normalize(phone))throw Error("RECOVERY_WRONG_ACCOUNT");
    expectedId=String(me.id);assert();
    const fresh=await createRecoveryClient(auth.apiId,auth.apiHash);
    if(!current()){await fresh.disconnect().catch(()=>{});throw Error("RECOVERY_EXPIRED");}
    client=fresh;
    const send=()=>fresh.invoke(new Api.auth.SendCode({phoneNumber:phone,apiId:auth.apiId!,apiHash:auth.apiHash!,settings:new Api.CodeSettings({currentNumber:false,allowAppHash:false})}));
    let result;try{result=await send();}catch(e){const dc=getMigrateDc(e);if(!dc)throw e;await (fresh as any)._switchDC(dc);result=await send();}
    if(result instanceof Api.auth.SentCodeSuccess){authorized=true;throw Error("RECOVERY_FRESH_CODE_REQUIRED");}
    assert();
    const info=parseSentCode(result);
    if(!info?.phoneCodeHash||!["app","sms","call"].includes(info.delivery)||info.codeLength<1)throw Error("RECOVERY_UNSUPPORTED_CODE");
    hash=info.phoneCodeHash;expires=await monotonicMs()+ttl;attempts=0;
    return {length:info.codeLength,delivery:info.delivery};
   }catch(e){const flood=parseFloodWaitSeconds(e);if(flood)requestAfter.set(phone,await monotonicMs()+flood*1000);await cleanup();throw e;}
  });},
  async code(code:string){return exclusive(async()=>{
   if(!client||!hash||passwordNeeded||await monotonicMs()>=expires||attempts>=5)throw Error("RECOVERY_EXPIRED");
   attempts++;
   try{const result=await client.invoke(new Api.auth.SignIn({phoneNumber:auth.phoneNumber!,phoneCodeHash:hash,phoneCode:code}));return await verifyTelegram(result);}
   catch(e){if(getErrorCode(e)==="SESSION_PASSWORD_NEEDED"){passwordNeeded=true;attempts=0;return "password" as const;}recordSecurityEvent(auth.phoneNumber,"recoveryFailed",{method:"telegram"});throw e;}
  });},
  async password(password:string){return exclusive(async()=>{
   if(!client||!passwordNeeded||await monotonicMs()>=expires||attempts>=5)throw Error("RECOVERY_EXPIRED");
   attempts++;
   try{
    const pwd=await client.invoke(new Api.account.GetPassword());
    const srp=await safeComputeCheck(pwd as any,password);
    assert();
    const result=await client.invoke(new Api.auth.CheckPassword({password:new Api.InputCheckPasswordSRP({srpId:srp.srpId??srp.srp_id??(pwd as any).srpId??(pwd as any).srp_id,A:toBuffer(srp.A),M1:toBuffer(srp.M1)})}));
    return await verifyTelegram(result,true);
   }catch(e){recordSecurityEvent(auth.phoneNumber,"recoveryFailed",{method:"telegram"});throw e;}
  });},
  async save(pin:string,confirmation:string){return exclusive(async()=>{
   if(!await verified()||!config||!method||!/^([0-9]{6}|[0-9]{8})$/.test(pin)||pin!==confirmation)throw Error("RECOVERY_EXPIRED");
   const source=method;
   const next=await createPasscodeConfig(pin,"pin",config);
   next.allowBiometricFallback=false;
   if(delay)await verifyDelay(phone,delay,current);else await serverRecoveryTime(phone);
   if(!await verified())throw Error("RECOVERY_EXPIRED");
   // Replace the verifier directly, never clear the existing lock or sign out.
   await saveAppLockConfig(next);
   const stored=await loadAppLockConfig();
   if(!stored||stored.canaryCiphertextB64!==next.canaryCiphertextB64)throw Error("RECOVERY_SAVE_FAILED");
   assert();
   useAppLockStore.setState({storedConfig:next,isConfigured:true,enabled:true,isLocked:false,mode:"custom_passcode",passcodeFormat:"pin",pinLength:pin.length,autoLockMinutes:next.autoLockMinutes,lockOnMinimize:next.lockOnMinimize,privacyShield:next.privacyShield,failedAttempts:0,lockoutRemainingSec:0});
   await clearRecoveryRequests(phone).catch(()=>{});
   recordSecurityEvent(auth.phoneNumber,"passcodeReset",{method:source,pinLength:pin.length});
   method=null;verifiedUntil=0;closed=true;
  });},
  async close(){closed=true;method=null;verifiedUntil=0;await cleanup();}
 };
}
