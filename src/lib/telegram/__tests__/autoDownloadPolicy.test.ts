import {describe,it,expect} from "vitest";
import {defaults,allowedBytes,plannedBytes,resolveNetworkKind} from "../autoDownloadPolicy";
const M=1024**2;
describe("automatic media policy",()=>{
 it("never prefetches on unknown, offline or constrained paths",()=>{for(const n of ["unknown","offline","constrained"] as const)expect(allowedBytes(defaults(),n,"video",100*M,true)).toBe(0);});
 it("defaults to Wi-Fi only, including explicit full-source jobs",()=>{expect(allowedBytes(defaults(),"cellular","audio",100*M,true)).toBe(0);expect(allowedBytes(defaults(),"wifi","audio",100*M)).toBe(100*M);expect(allowedBytes(defaults(),"wifi","video",6*1024*M)).toBe(5*1024*M);expect(allowedBytes(defaults(),"wifi","audio",100*M,true)).toBe(100*M);});
 it("honors independent media limits and never exceeds file size",()=>{const p=defaults();p.cellular={enabled:true,image:2,audio:2,video:32};expect(allowedBytes(p,"cellular","audio",20*M)).toBe(2*M);expect(allowedBytes(p,"cellular","video",20*M)).toBe(20*M);expect(plannedBytes(p,"video",100*M)).toBe(100*M);p.wifi.enabled=false;expect(plannedBytes(p,"video",100*M)).toBe(32*M);});
});

it("enables image prefetch on Wi-Fi and retains cellular opt-in",()=>{expect(allowedBytes(defaults(),"wifi","image",5*M)).toBe(5*M);expect(allowedBytes(defaults(),"cellular","image",5*M)).toBe(0);});

it("keeps explicit jobs within the automatic mobile limit",()=>{const p=defaults();p.cellular.enabled=true;expect(allowedBytes(p,"cellular","image",5*M,true)).toBe(2*M);expect(allowedBytes(p,"wifi","image",5*M,true)).toBe(5*M);p.wifi.enabled=false;expect(plannedBytes(p,"image",5*M,true)).toBe(2*M);});

it("whole-source downloads obey Wi-Fi switch and disabled media",()=>{const p=defaults();p.wifi.enabled=false;expect(allowedBytes(p,"wifi","image",M,true)).toBe(0);expect(plannedBytes(p,"video",M,true)).toBe(0);p.wifi.enabled=true;p.wifi.image=0;expect(allowedBytes(p,"wifi","image",M,true)).toBe(0);expect(allowedBytes(p,"wifi","video",M,true)).toBe(M);});

it("uses the native Wi-Fi path even during a stale WebKit offline event",()=>{expect(resolveNetworkKind("wifi",false)).toBe("wifi");expect(allowedBytes(defaults(),resolveNetworkKind("wifi",false),"audio",410*M)).toBe(410*M);});
it("does not guess Wi-Fi or cellular when the native path is unknown",()=>{expect(resolveNetworkKind("unknown",true)).toBe("unknown");expect(resolveNetworkKind(undefined,false)).toBe("offline");expect(resolveNetworkKind("cellular",true)).toBe("cellular");expect(allowedBytes(defaults(),resolveNetworkKind("cellular",true),"audio",410*M)).toBe(0);});
