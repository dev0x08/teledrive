import {describe,it,expect} from "vitest";
import {parseSecurityPreferences,encryptSecurityPreferences,decryptSecurityPreferences,strongerPreferences} from "../securityBackup";
const p={account:"a".repeat(64),createdAt:100,appLock:true,autoLockMinutes:5,lockOnMinimize:true,privacyShield:true,encryptionConfigured:true,alerts:true};
describe("encrypted security preferences",()=>{
 it("strips credential fields",()=>{expect(parseSecurityPreferences({...p,pin:"123456",session:"secret"})).toEqual(p);});
 it("round trips and rejects wrong password",async()=>{const raw=await encryptSecurityPreferences(p,"long-test-password");expect(raw).not.toContain(p.account);expect(await decryptSecurityPreferences(raw,"long-test-password")).toEqual(p);await expect(decryptSecurityPreferences(raw,"wrong-password")).rejects.toThrow();},20000);
 it("never weakens existing settings",()=>{expect(strongerPreferences({autoLockMinutes:1,privacyShield:true,lockOnMinimize:true},{...p,autoLockMinutes:-1,privacyShield:false,lockOnMinimize:false})).toEqual({autoLockMinutes:1,privacyShield:true,lockOnMinimize:true});});
});
