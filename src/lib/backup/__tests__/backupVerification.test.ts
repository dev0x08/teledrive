import {describe,it,expect} from "vitest";
import {documentFingerprint,mediaMatches,verifyOriginalChunks} from "../backupVerification";
const known="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
async function* parts(...values:string[]){for(const value of values)yield new TextEncoder().encode(value);}
describe("iOS backup verification",()=>{
 it("accepts exact original bytes across arbitrary chunks",async()=>{await expect(verifyOriginalChunks(parts("a","bc"),3,known)).resolves.toBeUndefined();});
 it("rejects corruption even when file size matches",async()=>{await expect(verifyOriginalChunks(parts("axc"),3,known)).rejects.toThrow("hash mismatch");});
 it("rejects truncated and oversized remote data",async()=>{await expect(verifyOriginalChunks(parts("ab"),3,known)).rejects.toThrow("size mismatch");await expect(verifyOriginalChunks(parts("abcd"),3,known)).rejects.toThrow("size mismatch");});
 it("requires the verified document identity of every segment",()=>{const fp=documentFingerprint({document:{id:123n,size:99n}});expect(fp).toBe("123:99");expect(documentFingerprint({document:{id:0,size:99}})).toBeNull();expect(mediaMatches({"1":fp!,"2":"124:10"},[1,2],{"1":fp!})).toBe(false);expect(mediaMatches({"1":fp!},[1],{"1":"456:99"})).toBe(false);expect(mediaMatches({"1":fp!},[1],{"1":fp!})).toBe(true);});
});
