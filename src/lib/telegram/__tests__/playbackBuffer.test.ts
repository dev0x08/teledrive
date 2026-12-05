import {describe,it,expect} from "vitest";
import {bufferedAhead,bufferRequired,enoughBuffer,readAheadWindow} from "../playbackBuffer";
const ranges=(values:[number,number][])=>({length:values.length,start:(i:number)=>values[i][0],end:(i:number)=>values[i][1]});
describe("playback buffer",()=>{
 it("requires actual contiguous 30 seconds, not disconnected ranges",()=>{
  expect(bufferedAhead(ranges([[0,12],[20,90]]),0)).toBe(12);
  expect(enoughBuffer(ranges([[0,12],[20,90]]),120,0)).toBe(false);
  expect(enoughBuffer(ranges([[0,30]]),120,0)).toBe(true);
 });
 it("does not require more than remaining media and scales with playback speed",()=>{
  expect(bufferRequired(20,0)).toBe(20);
  expect(bufferRequired(100,10,2)).toBe(60);
  expect(enoughBuffer(ranges([[70,100]]),100,85)).toBe(true);
  expect(enoughBuffer(ranges([[0,30]]),100,50)).toBe(false);
 });
 it("bounds read-ahead at EOF and per media budget",()=>{
  const M=1024**2,B=512*1024;
  expect(readAheadWindow(100*M,1000,0,1,"audio",B)).toEqual({start:0,end:24});
  expect(readAheadWindow(1000*M,100,0,2,"video",B)).toEqual({start:0,end:256});
  expect(readAheadWindow(10*M,100,99,1,"audio",B)).toEqual({start:19,end:20});
  expect(readAheadWindow(10*M,NaN,0,1,"audio",B)).toBeNull();
 });
});
