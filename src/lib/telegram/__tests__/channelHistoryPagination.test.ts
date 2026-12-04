import {describe,it,expect} from "vitest";
import {hasNewHistoryWindow,newHistoryPage} from "../channelHistoryPagination";
describe("incremental channel history pagination",()=>{
 it("stops adjacent bounds",()=>{
  expect(hasNewHistoryWindow(101,100)).toBe(false);
  expect(hasNewHistoryWindow(100,100)).toBe(false);
  expect(hasNewHistoryWindow(0,100)).toBe(true);
  expect(newHistoryPage([104,103,101],0,100)).toEqual({ids:[104,103,101],cursor:101,done:true});
 });
 it("stops at cached head",()=>{
  expect(newHistoryPage([108,105,100,97],0,100)).toEqual({ids:[108,105],cursor:105,done:true});
  expect(newHistoryPage([100,99],0,100).done).toBe(true);
 });
 it("allows sparse history and rejects nonadvancing pages",()=>{
  expect(newHistoryPage([200,170],0,100)).toEqual({ids:[200,170],cursor:170,done:false});
  expect(()=>newHistoryPage([170,200],170,100)).toThrow();
 });
});
