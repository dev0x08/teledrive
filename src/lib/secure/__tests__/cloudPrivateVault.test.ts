import { describe, expect, it, vi } from "vitest";
import { Api } from "telegram";
import { getClient } from "@/lib/telegram/client";
vi.mock("@/lib/telegram/client",()=>({getClient:vi.fn()}));
vi.mock("@/lib/telegram/uploader",()=>({uploadFileToTelegram:vi.fn()}));
import { encodeVaultRecord, decodeVaultRecord, makeVaultTombstone, checkTombstone, discoverCloudVault, updateCloudVaultPassword, PRIVATE_VAULT_CHANNEL } from "../cloudPrivateVault";
import { changeVaultPassword } from "../privateVaultPassword";
import { bytesToBase64, derivePasscodeKey, createCanary } from "../appLock";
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


it("discovers a valid cloud vault beyond 20,000 messages", async () => {
  const channel = Object.assign(Object.create(Api.Channel.prototype), {
    creator: true, broadcast: true, title: PRIVATE_VAULT_CHANNEL,
  });
  const config = {
    salt: bytesToBase64(new Uint8Array(32)),
    ivB64: bytesToBase64(new Uint8Array(12)),
    ciphertextB64: bytesToBase64(new Uint8Array(16)),
  };
  vi.mocked(getClient).mockReturnValue({
    async *iterDialogs({ folder }: { folder: number }) {
      if (folder === 0) yield { title: channel.title, entity: channel, id: "-1001234" };
    },
    getEntity: async () => channel,
    async *iterMessages() {
      for (let i = 0; i < 20_000; i++) yield { message: "" };
      yield { message: "tdv1:config:" + JSON.stringify(config) };
    },
  } as unknown as ReturnType<typeof getClient>);

  await expect(discoverCloudVault(() => {})).resolves.toEqual(config);
});

it("uses the first cloud configuration even when a competing device publishes later", async () => {
  const channel = Object.assign(Object.create(Api.Channel.prototype), {
    creator: true, broadcast: true, title: PRIVATE_VAULT_CHANNEL,
  });
  const first = {
    salt: bytesToBase64(new Uint8Array(32)),
    ivB64: bytesToBase64(new Uint8Array(12)),
    ciphertextB64: bytesToBase64(new Uint8Array(16)),
  };
  const second = { ...first, salt: bytesToBase64(new Uint8Array(32).fill(1)) };
  vi.mocked(getClient).mockReturnValue({
    async *iterDialogs({ folder }: { folder: number }) {
      if (folder === 0) yield { title: channel.title, entity: channel, id: "-1001234" };
    },
    getEntity: async () => channel,
    async *iterMessages() {
      yield { id: 11, message: "tdv1:config:" + JSON.stringify(second) };
      yield { id: 10, message: "tdv1:config:" + JSON.stringify(first) };
    },
  } as unknown as ReturnType<typeof getClient>);

  await expect(discoverCloudVault(() => {})).resolves.toEqual(first);
});

it("updates only the authoritative config message and verifies read-back without deleting files",async()=>{
 const channel=Object.assign(Object.create(Api.Channel.prototype),{creator:true,broadcast:true,title:PRIVATE_VAULT_CHANNEL});
 const salt=crypto.getRandomValues(new Uint8Array(32)),key=await derivePasscodeKey("old vault password",salt,600000);
 const cfg={salt:bytesToBase64(salt),...await createCanary(key)};
 const next=await changeVaultPassword("old vault password","new vault password",cfg);
 let caption="tdv1:config:"+JSON.stringify(cfg);
 const edit=vi.fn(async(_channel:string,params:{message:number;text:string})=>{caption=params.text;});
 const remove=vi.fn();
 vi.mocked(getClient).mockReturnValue({getEntity:async()=>channel,async *iterMessages(){yield {id:10,message:caption};},editMessage:edit,deleteMessages:remove} as unknown as ReturnType<typeof getClient>);
 const vault={...cfg,revision:0,items:[],cloudChannel:"-1001234"};
 await updateCloudVaultPassword(vault,next,key,()=>{});
 expect(edit).toHaveBeenCalledWith("-1001234",{message:10,text:expect.stringMatching(/^tdv1:config:/)});
 expect(JSON.parse(caption.slice("tdv1:config:".length))).toEqual(next);
 expect(remove).not.toHaveBeenCalled();
 await expect(updateCloudVaultPassword(vault,next,key,()=>{})).rejects.toThrow("Cloud vault changed");
});
