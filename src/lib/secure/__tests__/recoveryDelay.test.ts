import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({invoke:vi.fn(),rpc:vi.fn(),records:new Map<string,string>(),mono:1000,server:1800000000}));
vi.mock("@tauri-apps/api/core",()=>({invoke:m.invoke}));
vi.mock("../../platform",()=>({getPlatform:()=>"ios"}));
vi.mock("../../runtime/bridge",()=>({isTauriRuntime:()=>true}));
vi.mock("../../telegram/client",()=>({ensureConnected:async()=>({invoke:m.rpc})}));
vi.mock("telegram",()=>({Api:{help:{GetConfig:class{}}}}));
import {authorizeDelay,verifyDelay,recoveryStatus,clearRecoveryRequests,RECOVERY_WAIT_MS,recoveryLockId} from "../recoveryDelay";
import type {StoredAppLockConfig} from "../appLock";
const valid=()=>true;
describe("server-authorized recovery delay",()=>{
 beforeEach(()=>{
  vi.clearAllMocks();m.records.clear();m.mono=1000;m.server=1800000000;
  m.rpc.mockImplementation(async()=>({date:m.server,expires:m.server+600,testMode:false}));
  m.invoke.mockImplementation(async(cmd:string,args?:{op:string;key:string;value:string})=>{
   if(cmd==="recovery_monotonic_ms")return m.mono;
   if(cmd!=="recovery_keychain"||!args)throw Error("unexpected IPC");
   if(args.op==="get")return JSON.parse(m.records.get(args.key)??"null");
   if(args.op==="set"){m.records.set(args.key,args.value);return true;}
   if(args.op==="delete"){m.records.delete(args.key);return true;}
   throw Error("unexpected operation");
  });
 });
 afterEach(()=>vi.restoreAllMocks());
 it("uses real server 24h deadline despite changing the phone wall clock",async()=>{
  const first=await authorizeDelay("1001","lock","device_passcode",valid);
  expect(first.created).toBe(true);expect(first.ready).toBe(false);
  expect(first.record.due-first.record.started).toBe(RECOVERY_WAIT_MS.device_passcode);
  vi.spyOn(Date,"now").mockReturnValue(9999999999999);
  expect((await authorizeDelay("1001","lock","device_passcode",valid)).ready).toBe(false);
  m.server+=86400;
  expect((await authorizeDelay("1001","lock","device_passcode",valid)).ready).toBe(false);
  m.server++;
  const ready=await authorizeDelay("1001","lock","device_passcode",valid);
  expect(ready.ready).toBe(true);expect(ready.record.id).toBe(first.record.id);
  await expect(verifyDelay("1001",first.record,valid)).resolves.toBeUndefined();
 });
 it("uses 12h for OTP and keeps methods and accounts separate",async()=>{
  const otp=await authorizeDelay("1002","lock","telegram",valid);
  expect(otp.record.due-otp.record.started).toBe(43200000);
  const device=await authorizeDelay("1002","lock","device_passcode",valid);
  expect(device.record.id).not.toBe(otp.record.id);
  expect(await recoveryStatus("1003","lock")).toEqual([]);
  m.server+=43201;
  expect((await authorizeDelay("1002","lock","telegram",valid)).ready).toBe(true);
  expect((await authorizeDelay("1002","lock","device_passcode",valid)).ready).toBe(false);
 });
 it("counts offline using monotonic time but denies final reset without network",async()=>{
  const first=await authorizeDelay("1004","lock","telegram",valid);
  m.mono+=43201000;
  const rows=await recoveryStatus("1004","lock");
  expect(rows[0]).toMatchObject({remaining:0,ready:false});
  m.rpc.mockRejectedValue(Error("offline"));
  await expect(verifyDelay("1004",first.record,valid)).rejects.toThrow("RECOVERY_CLOCK");
  await expect(authorizeDelay("1004","lock","telegram",valid)).rejects.toThrow("RECOVERY_CLOCK");
 });
 it("preserves request across module restart but requires fresh time before showing countdown",async()=>{
  await authorizeDelay("1005","lock","device_passcode",valid);
  vi.resetModules();
  const fresh=await import("../recoveryDelay");
  expect(await fresh.recoveryStatus("1005","lock")).toEqual([{method:"device_passcode",remaining:null,ready:false}]);
  m.server+=86401;
  expect((await fresh.recoveryStatus("1005","lock",true))[0].ready).toBe(true);
 });
 it("invalidates cancelled requests, changed lock generation and storage errors",async()=>{
  const first=await authorizeDelay("1006","lock","telegram",valid);
  expect(await recoveryStatus("1006","other")).toEqual([]);
  await clearRecoveryRequests("1006");m.server+=43201;
  await expect(verifyDelay("1006",first.record,valid)).rejects.toThrow("RECOVERY_EXPIRED");
  m.invoke.mockRejectedValue(Error("Keychain unavailable"));
  await expect(authorizeDelay("1006","lock","telegram",valid)).rejects.toThrow();
 });
 it("binds to PIN epoch rather than mutable failure count",()=>{
  const cfg={mode:"custom_passcode",saltB64:"salt",canaryCiphertextB64:"canary",failedAttempts:0} as StoredAppLockConfig;
  expect(recoveryLockId({...cfg,failedAttempts:5})).toBe(recoveryLockId(cfg));
  expect(recoveryLockId({...cfg,recoveryEpoch:"next"})).not.toBe(recoveryLockId(cfg));
 });
});
