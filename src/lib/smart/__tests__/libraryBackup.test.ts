import {describe,it,expect} from "vitest";
import {parseLibraryBackup,encryptLibraryBackup,decryptLibraryBackup} from "../libraryBackup";
import {shuffleQueue} from "../playlist";
const input={v:1,account:"a".repeat(64),at:1,library:{collections:[],pins:["a"],tags:{a:["work"]}},prefs:{theme:"dark",viewMode:"list",sortBy:"name_asc"},session:"never-export"};
describe("library backup",()=>{
 it("allowlists settings and excludes credentials",()=>{const b=parseLibraryBackup(input);expect(b).not.toHaveProperty("session");expect(b.library).not.toHaveProperty("history");});
 it("roundtrips encrypted data and rejects wrong password",async()=>{const b=parseLibraryBackup(input),text=await encryptLibraryBackup(b,"test-password-123");expect(text).not.toContain("work");expect(await decryptLibraryBackup(text,"test-password-123")).toEqual(b);await expect(decryptLibraryBackup(text,"wrong-password-123")).rejects.toThrow();},15000);
 it("shuffles without losing the current track",()=>{const ids=shuffleQueue(["a","b","c"],1,()=>0);expect(ids[0]).toBe("b");expect([...ids].sort()).toEqual(["a","b","c"]);});
});
