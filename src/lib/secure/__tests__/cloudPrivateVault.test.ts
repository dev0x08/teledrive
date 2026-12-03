import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/telegram/client",()=>({getClient:vi.fn()}));
vi.mock("@/lib/telegram/uploader",()=>({uploadFileToTelegram:vi.fn()}));
import { encodeVaultRecord, decodeVaultRecord, makeVaultTombstone, checkTombstone } from "../cloudPrivateVault";
import { bytesToBase64 } from "../appLock";
const id="12345678-1234-4234-8234-123456789abc";
const other="12345678-1234-4234-8234-123456789abd";
const enc=new TextEncoder();
describe("encrypted cloud private vault",()=>{
 it("round trips authenticated ciphertext without exposing filename or plaintext",async()=>{
  const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const ni=crypto.getRandomValues(new Uint8Array(12)),bi=crypto.getRandomValues(new Uint8Array(12));
  const nameCipher=await crypto.subtle.encrypt({name:"AES-GCM",iv:ni,additionalData:enc.encode(id+":name")},key,enc.encode("secret.pdf"));
  const body=await crypto.subtle.encrypt({name:"AES-GCM",iv:bi,additionalData:enc.encode(id+":body")},key,enc.encode("private contents"));
  const blob=await encodeVaultRecord({id,bodyIv:bytesToBase64(bi),nameIv:bytesToBase64(ni),nameCipher},body,key);
  const raw=await blob.arrayBuffer();
  expect(new TextDecoder().decode(raw)).not.toContain("secret.pdf");
  expect(new TextDecoder().decode(raw)).not.toContain("private contents");
  expect((await decodeVaultRecord(id,raw,key)).name).toBe("secret.pdf");
  await expect(decodeVaultRecord(other,raw,key)).rejects.toThrow();
  const corrupt=new Uint8Array(raw.slice(0));corrupt[corrupt.length-1]^=1;
  await expect(decodeVaultRecord(id,corrupt.buffer,key)).rejects.toThrow();
  const wrong=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  await expect(decodeVaultRecord(id,raw,wrong)).rejects.toThrow();
 });
 it("rejects a deletion marker moved to a different ID or key",async()=>{
  const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const mark=await makeVaultTombstone(id,key);
  await expect(checkTombstone(id,mark,key)).resolves.toBeUndefined();
  await expect(checkTombstone(other,mark,key)).rejects.toThrow();
 });
});
