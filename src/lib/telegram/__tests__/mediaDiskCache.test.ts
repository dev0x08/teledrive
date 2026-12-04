import { describe, expect, it } from "vitest";
import { cacheAccount, mediaContentKey, MEDIA_BLOCK, mediaCacheKind, mediaCacheSource } from "../mediaDiskCache";
import type { TeleFile } from "@/lib/types";
const file:TeleFile={id:"media",name:"song.mp3",mime:"audio/mpeg",channelId:"me",messageId:5,size:MEDIA_BLOCK,folderPath:"/",uploadedAt:0};
const segment=(id:string)=>({messageId:5,size:MEDIA_BLOCK,media:{document:{id}}});
describe("persistent media identity",()=>{
 it("uses distinct opaque account namespaces",()=>{expect(cacheAccount("a")).toMatch(/^[a-f0-9]{64}$/);expect(cacheAccount("a")).not.toBe(cacheAccount("b"));});
 it("does not reuse old blocks after a Telegram document changes",()=>{expect(mediaContentKey(file,[segment("10")])).not.toBe(mediaContentKey(file,[segment("11")]));});
 it("does not cache unknown document identity",()=>{expect(mediaContentKey(file,[{messageId:5,size:MEDIA_BLOCK,media:{}}])).toBeNull();});
});

describe("cache classification",()=>{
 it("classifies audio, video and legacy media",()=>{expect(mediaCacheKind(file)).toBe("audio");expect(mediaCacheKind({...file,name:"clip.mp4",mime:"application/octet-stream"})).toBe("video");expect(mediaCacheKind({...file,name:"document.pdf",mime:"application/pdf"})).toBe("other");});
 it("distinguishes Saved Messages from channels",()=>{expect(mediaCacheSource(file)).toBe("saved");expect(mediaCacheSource({...file,channelId:"-100123"})).toBe("channel");});
});

it("classifies images and distinguishes photo identities",()=>{expect(mediaCacheKind({...file,name:"x.jpg",mime:"image/jpeg"})).toBe("image");expect(mediaContentKey(file,[{messageId:5,size:MEDIA_BLOCK,media:{photo:{id:"10"}}}])).not.toBe(mediaContentKey(file,[segment("10")]));});

it("handles progressive and cached Telegram photo metadata",async()=>{const {telegramMediaSize}=await import("../mediaDiskCache");expect(telegramMediaSize({media:{photo:{sizes:[{className:"PhotoSize",size:10},{className:"PhotoSizeProgressive",sizes:[100,200,300]}]}}})).toBe(300);expect(telegramMediaSize({media:{photo:{sizes:[{className:"PhotoCachedSize",bytes:new Uint8Array(17)}]}}})).toBe(17);});
