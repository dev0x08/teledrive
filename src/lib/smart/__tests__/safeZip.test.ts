import {describe,it,expect} from "vitest";
import {zipSync,strToU8} from "fflate";
import {extractBoundedZip,safeZipPath} from "../safeZip";
describe("bounded ZIP",()=>{
 it("extracts nested entries and checks CRC",()=>{const zip=zipSync({"folder/a.txt":strToU8("hello")});expect(extractBoundedZip(zip).map(x=>[x.path,new TextDecoder().decode(x.bytes)])).toEqual([["folder/a.txt","hello"]]);});
 it("rejects traversal, absolute paths and duplicate case-folded entries",()=>{expect(()=>safeZipPath("../x")).toThrow();expect(()=>safeZipPath("/x")).toThrow();expect(()=>extractBoundedZip(zipSync({"A.txt":strToU8("a"),"a.txt":strToU8("b")}))).toThrow();});
});
