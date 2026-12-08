import {describe,it,expect} from "vitest";
import {archiveVersion,restoreVersion,duplicateGroups,smartCandidates,matchMetadata} from "../smartTools";
import type {TeleFile} from "@/lib/types";
const f=(id:string,patch:Partial<TeleFile>={}):TeleFile=>({id,name:id+".txt",mime:"text/plain",size:10,folderPath:"/",channelId:"-1001",messageId:1,uploadedAt:100,hash:"a".repeat(64),...patch});
describe("smart tools",()=>{
 it("only reports known hash duplicates, ignores versions and starred removal",()=>{const rows=[f("a",{starred:true}),f("b",{messageId:2}),f("c",{hash:undefined,messageId:3}),f("v",{versionOf:"a",messageId:4})];expect(duplicateGroups(rows)).toHaveLength(1);expect(smartCandidates(rows,"duplicates").map(x=>x.id)).toEqual(["b"]);});
 it("never suggests removing files with shared Telegram references",()=>{expect(smartCandidates([f("a"),f("b")],"duplicates")).toEqual([]);});
 it("preserves both content references during restore",()=>{const original=f("a",{messageId:2,hash:"b".repeat(64)}),version=archiveVersion(f("a"),"v",1000);const next=restoreVersion([original,version],"v","v2",2000);expect(next.map(x=>x.messageId).sort()).toEqual([1,2]);expect(next.find(x=>x.id==="a")?.hash).toEqual("a".repeat(64));expect(next.find(x=>x.id==="v2")?.versionOf).toEqual("a");});
 it("rejects versions moved to a different folder",()=>expect(()=>restoreVersion([f("a"),archiveVersion(f("a",{folderPath:"/other"}),"v",1000)],"v","v2",2000)).toThrow());
 it("filters by metadata and excludes trash",()=>{expect(matchMetadata(f("abc"),"abc","text/",0,0)).toBe(true);expect(matchMetadata(f("abc",{trashed:true}),"abc","",0,0)).toBe(false);});
});
