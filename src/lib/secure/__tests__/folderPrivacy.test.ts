import { afterEach, describe, expect, it } from "vitest";
import { useFolderPrivacy, withinFolder, folderBlocked, fileBlocked, folderMutationBlocked, assertMessageAllowed } from "../folderPrivacy";
import type { TeleFile } from "@/lib/types";
const file=(folderPath:string, mime="text/plain", name="file.txt"):TeleFile=>({id:"1",channelId:"-100123",messageId:7,name,mime,folderPath,size:12,uploadedAt:0});
afterEach(()=>useFolderPrivacy.setState({account:null,roots:[],unlocked:[],error:false,revision:0}));
describe("folder privacy",()=>{
 it("matches nested paths but not similarly named siblings",()=>{
  expect(withinFolder("/Secret/Sub","/Secret")).toBe(true);
  expect(withinFolder("/Secret2","/Secret")).toBe(false);
  expect(withinFolder("/Secret//Sub/","/Secret")).toBe(true);
 });
 it("hides locked descendants and denies raw message access",()=>{
  useFolderPrivacy.setState({roots:["/Secret"]});
  expect(folderBlocked("/Secret")).toBe(true);
  expect(fileBlocked(file("/Secret/Sub"))).toBe(true);
  expect(fileBlocked(file("/Secret2"))).toBe(false);
  expect(()=>assertMessageAllowed([file("/Secret")],"123",7)).toThrow();
 });
 it("keeps parent folders protected from mutations even while unlocked",()=>{
  useFolderPrivacy.setState({roots:["/A/Secret"],unlocked:["/A/Secret"]});
  expect(folderBlocked("/A/Secret")).toBe(false);
  expect(folderMutationBlocked(file("/","inode/directory","A"))).toBe(true);
  expect(folderMutationBlocked(file("/A/Secret"))).toBe(false);
 });
 it("fails closed for unreadable configuration",()=>{
  useFolderPrivacy.setState({error:true});
  expect(folderBlocked("/")).toBe(true);
 });
});
