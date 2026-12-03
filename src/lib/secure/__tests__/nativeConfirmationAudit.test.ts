import { describe,it,expect } from "vitest";
import { readdirSync,readFileSync } from "node:fs";
import { join } from "node:path";
function walk(dir:string):string[]{
 return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.name==="__tests__"?[]:entry.isDirectory()?walk(join(dir,entry.name)):/\.tsx?$/.test(entry.name)?[join(dir,entry.name)]:[]);
}
describe("native confirmation regression",()=>{
 it("does not call legacy window.confirm in application source",()=>{
  const violations=walk("src").filter(file=>/\b(?:window|globalThis)\s*\.\s*confirm\s*\(/.test(readFileSync(file,"utf8")));
  expect(violations).toEqual([]);
 });
});
