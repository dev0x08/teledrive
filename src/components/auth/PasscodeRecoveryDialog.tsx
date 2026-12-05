import { useEffect,useRef,useState } from "react";
import { useTranslation } from "react-i18next";
import { Smartphone,ShieldCheck,KeyRound,ChevronRight,Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter } from "@/components/ui/dialog";
import type { DelayStatus } from "@/lib/secure/recoveryDelay";
import { createPasscodeRecovery } from "@/lib/secure/passcodeRecovery";
import { getErrorCode } from "@/lib/telegram/loginFlow";
import { parseFloodWaitSeconds } from "@/lib/telegram/rateLimit";

export function PasscodeRecoveryDialog({onClose}:{onClose:()=>void}){
 const {t}=useTranslation("settings");
 const [recovery]=useState(createPasscodeRecovery);
 const [step,setStep]=useState<"choose"|"code"|"password"|"pin">("choose");
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 const [pending,setPending]=useState<DelayStatus[]>([]),[cancelPending,setCancelPending]=useState(false);
 const [code,setCode]=useState(""),[length,setLength]=useState(5),[delivery,setDelivery]=useState("app");
 const [password,setPassword]=useState(""),[pinLength,setPinLength]=useState(6),[pin,setPin]=useState(""),[confirm,setConfirm]=useState("");
 const running=useRef(false),alive=useRef(true);
 const h=(key:string)=>t("security.recovery."+key);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;void recovery.close();};},[recovery]);
 const loadStatus=async(refresh=false)=>{const rows=await recovery.status(refresh);if(alive.current)setPending(rows);};
 useEffect(()=>{
  if(step!=="choose")return;
  let active=true;
  const tick=()=>{if(!running.current&&!document.hidden)void recovery.status().then(rows=>{if(active&&alive.current)setPending(rows);}).catch(()=>{});};
  tick();const timer=setInterval(tick,1000);return()=>{active=false;clearInterval(timer);};
 },[step,recovery]);
 const run=async(fn:()=>Promise<void>)=>{
  if(running.current)return;running.current=true;setBusy(true);setError("");
  try{await fn();}catch(e){
   if(!alive.current)return;
   const c=getErrorCode(e),flood=parseFloodWaitSeconds(e);
   setError(flood?t("security.recovery.wait",{seconds:flood}):c==="PHONE_CODE_INVALID"?h("invalidCode"):c==="PASSWORD_HASH_INVALID"?h("invalidPassword"):String(e).includes("RECOVERY_CLOCK")?h("clockUnavailable"):String(e).includes("RECOVERY_STORAGE")?h("storageUnavailable"):String(e).includes("RECOVERY_WAIT")?h("waitMinute"):String(e).includes("RECOVERY_EXPIRED")?h("expired"):String(e).includes("RECOVERY_UNSUPPORTED_CODE")?h("unsupported"):h("failed"));
  }finally{running.current=false;if(alive.current)setBusy(false);}
 };
 const close=()=>{if(!running.current){void recovery.close();onClose();}};
 const nextPin=()=>{setCode("");setPassword("");setStep("pin");};
 const waiting=async()=>{setCode("");setPassword("");setStep("choose");await loadStatus();};
 const showTime=(ms:number)=>{const sec=Math.ceil(ms/1000);return [Math.floor(sec/3600),Math.floor(sec%3600/60),sec%60].map(n=>String(n).padStart(2,"0")).join(":");};
 return <Dialog open onOpenChange={open=>{if(!open)close();}}>
  <DialogContent showCloseButton={!busy} onEscapeKeyDown={e=>{if(busy)e.preventDefault();}} onPointerDownOutside={e=>e.preventDefault()} className="max-w-sm rounded-2xl p-4">
   <DialogHeader><DialogTitle className="flex gap-2 items-center text-base"><KeyRound className="size-5 text-primary"/>{h(step==="choose"?"title":step==="pin"?"newPin":step==="password"?"password":"verifyCode")}</DialogTitle><DialogDescription className="text-xs">{h(step==="choose"?"choose":step==="pin"?"pinHint":step==="password"?"passwordHint":"codeHint")}</DialogDescription></DialogHeader>
   {step==="choose"&&<div className="rounded-xl border divide-y overflow-hidden">
    {recovery.deviceAvailable&&<button type="button" disabled={busy} className="flex items-center text-left w-full min-h-[54px] px-3 gap-3" onClick={()=>void run(async()=>{const result=await recovery.device(h("deviceReason"));if(result==="verified")nextPin();else if(result==="waiting")await waiting();else setError(h("failed"));})}><Smartphone className="size-5 text-primary"/><span className="flex-1"><span className="block">{h("device")}</span><span className="block text-xs text-muted-foreground">{h("deviceDelay")}</span></span><ChevronRight className="size-4"/></button>}
    <button type="button" disabled={busy||!recovery.telegramAvailable} className="flex items-center text-left w-full min-h-[54px] px-3 gap-3 disabled:opacity-50" onClick={()=>void run(async()=>{const sent=await recovery.sendCode();setLength(sent.length);setDelivery(sent.delivery);setStep("code");})}><ShieldCheck className="size-5 text-primary"/><span className="flex-1"><span className="block">{h("telegram")}</span><span className="block text-xs text-muted-foreground">{h("telegramDelay")}</span></span><ChevronRight className="size-4"/></button>
   </div>}
   {step==="choose"&&pending.length>0&&<section className="rounded-xl border p-3 space-y-3"><h4 className="text-sm font-medium">{h("pending")}</h4>{pending.map(row=><div key={row.method} className="space-y-1"><p className="text-xs text-muted-foreground">{h(row.method==="device_passcode"?"device":"telegram")}</p><p className="text-xl font-semibold tabular-nums">{row.remaining===null?h("checkTime"):row.remaining>0?showTime(row.remaining):h("checkAndVerify")}</p></div>)}<p className="text-xs text-muted-foreground">{h("pendingHint")}</p><Button type="button" variant="outline" className="w-full" disabled={busy} onClick={()=>void run(()=>loadStatus(true))}>{h("checkTime")}</Button>{cancelPending?<div className="space-y-2"><p className="text-xs">{h("cancelConfirm")}</p><Button type="button" variant="destructive" className="w-full" disabled={busy} onClick={()=>void run(async()=>{await recovery.cancelRequests();setCancelPending(false);await loadStatus();})}>{h("cancelRequest")}</Button><Button type="button" variant="ghost" className="w-full" onClick={()=>setCancelPending(false)}>{t("security.lockScreen.cancel")}</Button></div>:<Button type="button" variant="ghost" className="w-full text-destructive" disabled={busy} onClick={()=>setCancelPending(true)}>{h("cancelRequest")}</Button>}</section>}
   {step==="code"&&<form className="space-y-3" onSubmit={e=>{e.preventDefault();void run(async()=>{const result=await recovery.code(code);setCode("");if(result==="password")setStep("password");else if(result==="waiting")await waiting();else nextPin();});}}>
    <p className="text-xs text-muted-foreground">{recovery.phone} · {h("delivery."+delivery)}</p>
    <Input autoFocus aria-label={h("verifyCode")} value={code} type="text" inputMode="numeric" autoComplete="off" onChange={e=>setCode(e.target.value.replace(/\D/g,"").slice(0,length))} disabled={busy} className="h-12 text-center tracking-widest"/>
    <Button type="submit" disabled={busy||code.length!==length} className="w-full min-h-11">{h("verify")}</Button>
   </form>}
   {step==="password"&&<form className="space-y-3" onSubmit={e=>{e.preventDefault();void run(async()=>{const result=await recovery.password(password);if(result==="waiting")await waiting();else nextPin();});}}>
    <Input autoFocus type="password" autoComplete="off" aria-label={h("password")} value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/>
    <Button type="submit" disabled={busy||!password} className="w-full min-h-11">{h("verify")}</Button>
   </form>}
   {step==="pin"&&<form className="space-y-3" onSubmit={e=>{e.preventDefault();void run(async()=>{await recovery.save(pin,confirm);setPin("");setConfirm("");onClose();});}}>
    <div className="grid grid-cols-2 gap-2">{[6,8].map(n=><Button type="button" key={n} variant={pinLength===n?"default":"outline"} disabled={busy} onClick={()=>{setPinLength(n);setPin("");setConfirm("");}}>{t("security.dialog.pinDigits",{count:n})}</Button>)}</div>
    <Input autoFocus type="password" inputMode="numeric" autoComplete="off" aria-label={h("newPin")} placeholder={h("newPin")} value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,"").slice(0,pinLength))} disabled={busy}/>
    <Input type="password" inputMode="numeric" autoComplete="off" aria-label={h("confirmPin")} placeholder={h("confirmPin")} value={confirm} onChange={e=>setConfirm(e.target.value.replace(/\D/g,"").slice(0,pinLength))} disabled={busy}/>
    <Button type="submit" disabled={busy||pin.length!==pinLength||pin!==confirm} className="w-full min-h-11">{h("save")}</Button>
   </form>}
   {busy&&<div role="status" className="flex items-center justify-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-4 animate-spin"/>{h("working")}</div>}
   {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
   <DialogFooter><Button type="button" variant="outline" className="w-full min-h-11" disabled={busy} onClick={close}>{t("security.lockScreen.cancel")}</Button></DialogFooter>
  </DialogContent>
 </Dialog>;
}
