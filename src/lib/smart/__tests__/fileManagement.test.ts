import {describe,it,expect} from "vitest";
import {fileKind,expiredTrash,planRename,fileStats,DAY} from "../fileManagement";
import type {TeleFile} from "@/lib/types";
const f=(id:string,p:Partial<TeleFile>={}):TeleFile=>({id,name:id+".txt",mime:"text/plain",size:10,folderPath:"/",messageId:Number(id)||1,channelId:"-1001",uploadedAt:1,...p});
describe("file management",()=>{
 it("expires only timestamped unprotected independent trash entries",()=>{const rows=[f("1",{trashed:true,trashedAt:DAY}),f("2",{trashed:true}),f("3",{trashed:true,trashedAt:DAY,folderPath:"/Private"}),f("4",{trashed:true,trashedAt:DAY,starred:true}),f("5",{trashed:true,trashedAt:DAY}),f("6",{messageId:5})];expect(expiredTrash(rows,7,9*DAY,["/Private"]).map(x=>x.id)).toEqual(["1"]);});
 it("keeps extensions and rejects collisions",()=>{const rows=[f("1"),f("2"),f("3",{name:"Doc_001.txt"})];expect(planRename(rows,["1","2"],{mode:"number",text:"File",replacement:"",start:1},[]).map(x=>x.name)).toEqual(["File_001.txt","File_002.txt"]);expect(()=>planRename(rows,["1"],{mode:"number",text:"Doc",replacement:"",start:1},[])).toThrow();});
 it("classifies without moving data and excludes protected stats",()=>{expect(fileKind(f("1",{name:"a.zip"}))).toBe("archive");expect(fileStats([f("1"),f("2",{folderPath:"/Private"}),f("3",{trashed:true})],["/Private"]).active).toBe(10);});
});
