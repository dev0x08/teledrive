import { useEffect,useRef,useState } from "react";
import { useTranslation } from "react-i18next";
import { Smartphone,ShieldCheck,KeyRound,ChevronRight,Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter } from "@/components/ui/dialog";
import { createPasscodeRecovery } from "@/lib/secure/passcodeRecovery";
import { getErrorCode } from "@/lib/telegram/loginFlow";
import { parseFloodWaitSeconds } from "@/lib/telegram/rateLimit";

export function PasscodeRecoveryDialog({onClose}:{onClose:()=>void}){
 const {t}=useTranslation("settings");
 const [recovery]=useState(createPasscodeRecovery);
 const [step,setStep]=useState<"choose"|"code"|"password"|"pin">("choose");
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 const [code,setCode]=useState(""),[length,setLength]=useState(5),[delivery,setDelivery]=useState("app");
 const [password,setPassword]=useState(""),[pinLength,setPinLength]=useState(6),[pin,setPin]=useState(""),[confirm,setConfirm]=useState("");
 const running=useRef(false),alive=useRef(true);
 const h=(key:string)=>t("security.recovery."+key);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;void recovery.close();};},[recovery]);
 const run=async(fn:()=>Promise<void>)=>{
  if(running.current)return;running.current=true;setBusy(true);setError("");
  try{await fn();}catch(e){
   if(!alive.current)return;
   const c=getErrorCode(e),flood=parseFloodWaitSeconds(e);
   setError(flood?t("security.recovery.wait",{seconds:flood}):c==="PHONE_CODE_INVALID"?h("invalidCode"):c==="PASSWORD_HASH_INVALID"?h("invalidPassword"):String(e).includes("RECOVERY_WAIT")?h("waitMinute"):String(e).includes("RECOVERY_EXPIRED")?h("expired"):String(e).includes("RECOVERY_UNSUPPORTED_CODE")?h("unsupported"):h("failed"));
  }finally{running.current=false;if(alive.current)setBusy(false);}
 };
 const close=()=>{if(!running.current){void recovery.close();onClose();}};
 const nextPin=()=>{setCode("");setPassword("");setStep("pin");};
 return <Dialog open onOpenChange={open=>{if(!open)close();}}>
  <DialogContent showCloseButton={!busy} onEscapeKeyDown={e=>{if(busy)e.preventDefault();}} onPointerDownOutside={e=>e.preventDefault()} className="max-w-sm rounded-2xl p-4">
   <DialogHeader><DialogTitle className="flex gap-2 items-center text-base"><KeyRound className="size-5 text-primary"/>{h(step==="choose"?"title":step==="pin"?"newPin":step==="password"?"password":"verifyCode")}</DialogTitle><DialogDescription className="text-xs">{h(step==="choose"?"choose":step==="pin"?"pinHint":step==="password"?"passwordHint":"codeHint")}</DialogDescription></DialogHeader>
   {step==="choose"&&<div className="rounded-xl border divide-y overflow-hidden">
    {recovery.deviceAvailable&&<button type="button" disabled={busy} className="flex items-center text-left w-full min-h-[54px] px-3 gap-3" onClick={()=>void run(async()=>{if(await recovery.device(h("deviceReason")))nextPin();else setError(h("failed"));})}><Smartphone className="size-5 text-primary"/><span className="flex-1">{h("device")}</span><ChevronRight className="size-4"/></button>}
    <button type="button" disabled={busy||!recovery.telegramAvailable} className="flex items-center text-left w-full min-h-[54px] px-3 gap-3 disabled:opacity-50" onClick={()=>void run(async()=>{const sent=await recovery.sendCode();setLength(sent.length);setDelivery(sent.delivery);setStep("code");})}><ShieldCheck className="size-5 text-primary"/><span className="flex-1">{h("telegram")}</span><ChevronRight className="size-4"/></button>
   </div>}
   {step==="code"&&<form className="space-y-3" onSubmit={e=>{e.preventDefault();void run(async()=>{const result=await recovery.code(code);setCode("");if(result==="password")setStep("password");else nextPin();});}}>
    <p className="text-xs text-muted-foreground">{recovery.phone} · {h("delivery."+delivery)}</p>
    <Input autoFocus aria-label={h("verifyCode")} value={code} type="text" inputMode="numeric" autoComplete="off" onChange={e=>setCode(e.target.value.replace(/\D/g,"").slice(0,length))} disabled={busy} className="h-12 text-center tracking-widest"/>
    <Button type="submit" disabled={busy||code.length!==length} className="w-full min-h-11">{h("verify")}</Button>
   </form>}
   {step==="password"&&<form className="space-y-3" onSubmit={e=>{e.preventDefault();void run(async()=>{await recovery.password(password);nextPin();});}}>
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
