import {beforeEach,describe,expect,it,vi} from "vitest";
import {retainSecurityRecords,readSecurityHistory,recordSecurityEvent,setSecurityRetention,readSecurityRetention} from "../securityHistory";
const day=86400000;
describe("security history retention",()=>{
 beforeEach(()=>{const data=new Map<string,string>();vi.stubGlobal("localStorage",{getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k),clear:()=>data.clear()});});
 it("expires records at exactly 1, 3 or 7 days",()=>{
  const now=10*day;const rows=[{at:now-day},{at:now-3*day},{at:now-7*day},{at:now-1000}];
  expect(retainSecurityRecords(rows,1,now)).toEqual([rows[3]]);
  expect(retainSecurityRecords(rows,3,now)).toEqual([rows[0],rows[3]]);
  expect(retainSecurityRecords(rows,7,now)).toEqual([rows[0],rows[1],rows[3]]);
  expect(retainSecurityRecords(rows,0,now)).toEqual(rows);
 });
 it("preserves legacy records by default and physically deletes expired security history only for the selected account",()=>{
  const now=Date.now(),old={id:"old",kind:"security",status:"locked",at:now-4*day};
  localStorage.setItem("td-history-v1:a:security",JSON.stringify([old]));
  localStorage.setItem("td-history-v1:b:security",JSON.stringify([old]));
  localStorage.setItem("td-history-v1:a:transfer",JSON.stringify([old]));
  expect(readSecurityRetention("a")).toBe(0);
  expect(readSecurityHistory("a")).toEqual([old]);
  setSecurityRetention("a",3);
  expect(readSecurityHistory("a")).toEqual([]);
  expect(JSON.parse(localStorage.getItem("td-history-v1:a:security")!)).toEqual([]);
  expect(readSecurityHistory("b")).toEqual([old]);
  expect(JSON.parse(localStorage.getItem("td-history-v1:a:transfer")!)).toEqual([old]);
 });
 it("stores only audit metadata and distinguishes failed PIN and successful biometric unlock",()=>{
  recordSecurityEvent("a","failed",{method:"pin",attempts:3,cooldownSec:60});
  recordSecurityEvent("a","unlocked",{method:"face_id"});
  expect(readSecurityHistory("a").map(r=>[r.status,r.detail])).toEqual([["unlocked",{method:"face_id"}],["failed",{method:"pin",attempts:3,cooldownSec:60}]]);
 });
});
