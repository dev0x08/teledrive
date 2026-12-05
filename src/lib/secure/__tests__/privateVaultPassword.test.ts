import {describe,it,expect} from "vitest";
import {derivePasscodeKey,createCanary,bytesToBase64} from "../appLock";
import {changeVaultPassword,unlockVaultPassword,sameVaultContentKey} from "../privateVaultPassword";
describe("vault password change",()=>{
 it("keeps existing encrypted data readable after migration and repeated password changes",async()=>{
  const old="original password",next="replacement password",last="third safe password";
  const salt=crypto.getRandomValues(new Uint8Array(32));
  const key=await derivePasscodeKey(old,salt,600000);
  const cfg={salt:bytesToBase64(salt),...await createCanary(key)};
  const iv=crypto.getRandomValues(new Uint8Array(12)),plain=new TextEncoder().encode("private contents");
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,plain);
  const changed=await changeVaultPassword(old,next,cfg);
  expect(sameVaultContentKey(cfg,changed)).toBe(true);
  await expect(unlockVaultPassword(old,changed)).rejects.toThrow();
  const newKey=await unlockVaultPassword(next,changed);
  expect(new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv},newKey,ciphertext))).toEqual(plain);
  const again=await changeVaultPassword(next,last,changed);
  await expect(unlockVaultPassword(next,again)).rejects.toThrow();
  expect(new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv},await unlockVaultPassword(last,again),ciphertext))).toEqual(plain);
 });
 it("rejects wrong old password, unchanged password and invalid new password",async()=>{
  const salt=crypto.getRandomValues(new Uint8Array(32)),old="original password";
  const cfg={salt:bytesToBase64(salt),...await createCanary(await derivePasscodeKey(old,salt,600000))};
  await expect(changeVaultPassword("incorrect password","replacement password",cfg)).rejects.toThrow();
  await expect(changeVaultPassword(old,old,cfg)).rejects.toThrow();
  await expect(changeVaultPassword(old,"short",cfg)).rejects.toThrow();
 });
});
