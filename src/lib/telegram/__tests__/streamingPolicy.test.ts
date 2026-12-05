import {describe,it,expect} from "vitest";
import {streamingDefaults,streamingDecision} from "../streamingPolicy";
describe("streaming policy",()=>{
 it("allows Wi-Fi independently of prefetch and blocks mobile by default",()=>{
  const p=streamingDefaults();
  expect(streamingDecision(p,"wifi")).toBe("allow");
  expect(streamingDecision(p,"cellular",true)).toBe("block");
 });
 it("requires explicit cellular consent when warnings are enabled",()=>{
  const p={...streamingDefaults(),cellular:true};
  expect(streamingDecision(p,"cellular")).toBe("warn");
  expect(streamingDecision(p,"cellular",true)).toBe("allow");
  expect(streamingDecision({...p,warn:false},"cellular")).toBe("allow");
 });
 it("honors a disabled Wi-Fi switch and fails closed on unknown networks",()=>{
  const p={...streamingDefaults(),wifi:false,cellular:true};
  expect(streamingDecision(p,"wifi",true)).toBe("block");
  for(const n of ["unknown","offline","constrained"] as const)expect(streamingDecision(p,n,true)).toBe("block");
 });
});
