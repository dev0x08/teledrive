import { beforeEach,describe,expect,it,vi } from "vitest";
const mocks=vi.hoisted(()=>({invoke:vi.fn(),save:vi.fn(),load:vi.fn(),create:vi.fn(),setState:vi.fn(),lock:{} as any,auth:{} as any,audit:vi.fn(),authorize:vi.fn(),verifyDelay:vi.fn(),mono:vi.fn()}));
vi.mock("@tauri-apps/api/core",()=>({invoke:mocks.invoke}));
vi.mock("@/stores/appLockStore",()=>({useAppLockStore:{getState:()=>mocks.lock,setState:mocks.setState}}));
vi.mock("@/stores/authStore",()=>({useAuthStore:{getState:()=>mocks.auth}}));
vi.mock("../appLock",()=>({createPasscodeConfig:mocks.create,saveAppLockConfig:mocks.save,loadAppLockConfig:mocks.load}));
vi.mock("../securityHistory",()=>({recordSecurityEvent:mocks.audit}));
vi.mock("../../telegram/client",()=>({createRecoveryClient:vi.fn(),ensureConnected:vi.fn()}));
vi.mock("../../telegram/srp-helper",()=>({safeComputeCheck:vi.fn(),toBuffer:vi.fn()}));
vi.mock("../../platform",()=>({getPlatform:()=>"ios"}));
vi.mock("../../runtime/bridge",()=>({isTauriRuntime:()=>true}));
vi.mock("@/i18n",()=>({default:{language:"vi"}}));
vi.mock("../recoveryDelay",()=>({authorizeDelay:mocks.authorize,verifyDelay:mocks.verifyDelay,monotonicMs:mocks.mono,recoveryLockId:()=>"lock",recoveryStatus:vi.fn(async()=>[]),clearRecoveryRequests:vi.fn(async()=>{}),serverRecoveryTime:vi.fn(async()=>1000)}));
import {createPasscodeRecovery} from "../passcodeRecovery";
describe("PIN recovery",()=>{
 beforeEach(()=>{
  vi.clearAllMocks();
  mocks.auth={isAuthenticated:true,phoneNumber:"+84000000000",sessionString:"session"};
  mocks.lock={enabled:true,isLocked:true,storedConfig:{enabled:true,canaryCiphertextB64:"old"}};
  mocks.invoke.mockResolvedValue(true);
  mocks.mono.mockResolvedValue(1000);
  mocks.authorize.mockResolvedValue({ready:true,created:false,record:{id:"request"}});
  mocks.verifyDelay.mockResolvedValue(undefined);
  const next={enabled:true,canaryCiphertextB64:"new"};
  mocks.create.mockResolvedValue(next);mocks.save.mockResolvedValue(undefined);mocks.load.mockResolvedValue(next);
 });
 it("requires passcode-only native authentication, then saves a new PIN without disabling lock",async()=>{
  const r=createPasscodeRecovery();
  await expect(r.save("123456","123456")).rejects.toThrow("RECOVERY_EXPIRED");
  expect(await r.device("Reset PIN")).toBe("verified");
  expect(mocks.invoke).toHaveBeenCalledWith("authenticate_device_owner",{reason:"Reset PIN",passcodeOnly:true,biometricsOnly:false});
  expect(mocks.setState).not.toHaveBeenCalled();
  await r.save("123456","123456");
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({allowBiometricFallback:false}));
  expect(mocks.setState).toHaveBeenCalledWith(expect.objectContaining({enabled:true,isLocked:false,pinLength:6,failedAttempts:0}));
  await expect(r.save("654321","654321")).rejects.toThrow();
 });
 it("does not grant PIN creation during the waiting period",async()=>{
  mocks.authorize.mockResolvedValueOnce({ready:false,created:true,record:{id:"request"}});
  const r=createPasscodeRecovery();expect(await r.device("Reset PIN")).toBe("waiting");
  await expect(r.save("123456","123456")).rejects.toThrow("RECOVERY_EXPIRED");expect(mocks.save).not.toHaveBeenCalled();
 });
 it("refuses saving if final server verification fails",async()=>{
  const r=createPasscodeRecovery();await r.device("Reset PIN");mocks.verifyDelay.mockRejectedValueOnce(Error("RECOVERY_CLOCK"));
  await expect(r.save("123456","123456")).rejects.toThrow("RECOVERY_CLOCK");expect(mocks.save).not.toHaveBeenCalled();
 });
 it("never grants recovery after failed native authentication",async()=>{
  mocks.invoke.mockResolvedValue(false);
  const r=createPasscodeRecovery();expect(await r.device("Reset PIN")).toBe(false);
  await expect(r.save("123456","123456")).rejects.toThrow();
  expect(mocks.save).not.toHaveBeenCalled();
 });
 it("rejects stale account, cancellation, mismatched PIN and failed persistence",async()=>{
  const r=createPasscodeRecovery();await r.device("Reset PIN");
  await expect(r.save("123456","123457")).rejects.toThrow();
  mocks.save.mockRejectedValueOnce(Error("disk failure"));
  await expect(r.save("123456","123456")).rejects.toThrow("disk failure");
  expect(mocks.setState).not.toHaveBeenCalled();
  mocks.auth={...mocks.auth,sessionString:"changed"};
  await expect(r.save("123456","123456")).rejects.toThrow();
  const other=createPasscodeRecovery();await other.device("Reset PIN");await other.close();
  await expect(other.save("123456","123456")).rejects.toThrow();
 });
});
