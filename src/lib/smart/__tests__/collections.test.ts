import {describe,it,expect} from "vitest";
import {parseLibrary,appendVisit,libraryEligible} from "../collections";
import {nextPlaylistIndex} from "../playlist";
import type {TeleFile} from "@/lib/types";
const file:TeleFile={id:"a",name:"song.mp3",folderPath:"/Music",channelId:"-1001",messageId:1,size:10,mime:"audio/mpeg",uploadedAt:1};
describe("media collections",()=>{
 it("rejects malformed lists and deduplicates references",()=>{const s=parseLibrary({collections:[{id:"1",name:"Album",kind:"album",items:["a","a",42]},{id:"1",name:"Copy",kind:"album",items:[]}],pins:["a","a"],tags:{a:["work","work"]}});expect(s.collections[0].items).toEqual(["a"]);expect(s.collections).toHaveLength(1);expect(s.pins).toEqual(["a"]);expect(s.tags.a).toEqual(["work"]);});
 it("never includes protected folders, trashed items or device backups",()=>{expect(libraryEligible(file,["/Music"])).toBe(false);expect(libraryEligible({...file,trashed:true},[])).toBe(false);expect(libraryEligible({...file,folderPath:"/TeleDrive Backups/iPhone"},[])).toBe(false);expect(libraryEligible(file,[])).toBe(true);});
 it("does not record when disabled and keeps most recent unique visits",()=>{let s=parseLibrary({});s=appendVisit(appendVisit(appendVisit(s,"a",1),"b",2),"a",3);expect(s.history).toEqual([{id:"a",at:3},{id:"b",at:2}]);expect(appendVisit({...s,historyEnabled:false,history:[]},"c",4).history).toEqual([]);});
 it("advances, stops at boundaries and supports repeat",()=>{expect(nextPlaylistIndex(0,3,1,false)).toBe(1);expect(nextPlaylistIndex(2,3,1,false)).toBe(-1);expect(nextPlaylistIndex(2,3,1,true)).toBe(0);expect(nextPlaylistIndex(0,3,-1,true)).toBe(2);});
});
