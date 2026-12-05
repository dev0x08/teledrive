import { describe, expect, it } from "vitest";
import { cacheStatus } from "../../../components/preview/ChannelCacheBadge";
describe("channel cache status",()=>{
 const key="a".repeat(64);
 it("does not report complete when a network limit is reached",()=>{
  expect(cacheStatus(1000,100,key,true,false,true)).toMatchObject({percent:10,bytes:100,complete:false,active:true});
  expect(cacheStatus(1000,999,key)).toMatchObject({percent:99,complete:false});
 });
 it("only reports device icon for the exact full verified byte length",()=>{
  expect(cacheStatus(1000,1000,key)).toMatchObject({percent:100,complete:true,active:false});
  for(const value of [undefined,-1,NaN,1001,1.2])expect(cacheStatus(1000,value,key)).toMatchObject({percent:0,complete:false});
  expect(cacheStatus(1000,1000)).toMatchObject({percent:0,complete:false});
 });
 it("distinguishes complete temporary bytes from protected offline bytes",()=>{
  expect(cacheStatus(1000,1000,key,false,false,false,false)).toMatchObject({complete:true,offline:false,requested:false});
  expect(cacheStatus(1000,1000,key,false,false,true,true)).toMatchObject({complete:true,offline:true,requested:true});
  expect(cacheStatus(1000,999,key,false,false,true,true)).toMatchObject({complete:false,offline:false});
 });
 it("shows paused progress without active animation",()=>{
  expect(cacheStatus(1000,720,key,true,true,true)).toMatchObject({percent:72,complete:false,active:false,paused:true,requested:true});
 });
});
