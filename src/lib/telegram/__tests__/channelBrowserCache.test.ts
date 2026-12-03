import { describe, expect, it, vi } from "vitest";
import { emptyCache, emptyScan, scanTargets, peekBrowserCache, loadBrowserCache, saveBrowserCache, flushBrowserCache } from "../channelBrowserCache";
describe("channel browser cache",()=>{
 it("includes Saved Messages in the all-sources scan without duplicate peers",()=>{
  expect(scanTargets("*",[{id:"-100123",title:"Files"},{id:"me",title:"Saved"}])).toEqual(["me","-100123"]);
  expect(scanTargets("me",[])).toEqual(["me"]);
  expect(scanTargets("",[])).toEqual([]);
 });
 it("restores cached selection, result rows, cursor and filters for the same account only",async()=>{
  vi.useFakeTimers();
  try{
   const row={managed:false,channelId:"me",id:123,name:"track.mp3",kind:"audio/mpeg",size:1000,date:1};
   const saved={...emptyCache(),selected:"me",query:"track",filter:"audio",scans:{me:{...emptyScan(),entries:[row],targets:["me"],cursor:123,scanned:100,scrollTop:240}}};
   saveBrowserCache("cache-test-A",saved);
   expect(peekBrowserCache("cache-test-A")).toEqual(saved);
   expect(await loadBrowserCache("cache-test-A")).toEqual(saved);
   expect(peekBrowserCache("cache-test-B")).toBeUndefined();
   expect(await loadBrowserCache("cache-test-B")).toEqual(emptyCache());
   flushBrowserCache("cache-test-A");
  }finally{vi.useRealTimers();}
 });
});
