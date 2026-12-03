import { describe, expect, it } from "vitest";
import { cacheAccount, mediaContentKey, MEDIA_BLOCK } from "../mediaDiskCache";
import type { TeleFile } from "@/lib/types";
const file:TeleFile={id:"media",name:"song.mp3",mime:"audio/mpeg",channelId:"me",messageId:5,size:MEDIA_BLOCK,folderPath:"/",uploadedAt:0};
const segment=(id:string)=>({messageId:5,size:MEDIA_BLOCK,media:{document:{id}}});
describe("persistent media identity",()=>{
 it("uses distinct opaque account namespaces",()=>{expect(cacheAccount("a")).toMatch(/^[a-f0-9]{64}$/);expect(cacheAccount("a")).not.toBe(cacheAccount("b"));});
 it("does not reuse old blocks after a Telegram document changes",()=>{expect(mediaContentKey(file,[segment("10")])).not.toBe(mediaContentKey(file,[segment("11")]));});
 it("does not cache unknown document identity",()=>{expect(mediaContentKey(file,[{messageId:5,size:MEDIA_BLOCK,media:{}}])).toBeNull();});
});
