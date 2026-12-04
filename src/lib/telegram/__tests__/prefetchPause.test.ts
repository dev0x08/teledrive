import {describe,it,expect} from "vitest";
import {createPrefetchPauseStore} from "../prefetchPause";
describe("persistent media pause",()=>{
 it("survives a new worker instance and stays isolated by account",()=>{
  const values=new Map<string,string>(),storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);}};
  const make=()=>createPrefetchPauseStore(()=>storage,a=>"pause:"+a);
  expect(make().write("a",true)).toBe(true);expect(make().read("a")).toBe(true);expect(make().read("b")).toBe(false);
  expect(make().write("a",false)).toBe(true);expect(make().read("a")).toBe(false);
 });
 it("retains pause in memory if persistence fails and fails closed on unavailable storage",()=>{
  const store=createPrefetchPauseStore(()=>({getItem:()=>{throw Error("unavailable");},setItem:()=>{throw Error("quota");}}),a=>a);
  expect(store.read("a")).toBe(true);expect(store.write("a",true)).toBe(false);expect(store.read("a")).toBe(true);
 });
});
