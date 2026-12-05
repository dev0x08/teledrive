import { describe, expect, it } from "vitest";
import { captureTransferDetails, historyMetadataAllowed, transferFileType } from "../historyMetadata";
describe("transfer history metadata",()=>{
 const open={roots:[],error:false};
 it("keeps original filenames and explicit format",()=>{
  expect(captureTransferDetails("IMG_2384.png","image/png",["/"],open)).toEqual({name:"IMG_2384.png",mime:"image/png",historyFolders:["/"]});
  expect(transferFileType("IMG_2384.png","image/png")).toEqual({category:"Images",format:"PNG"});
  expect(transferFileType("music.MP3","application/octet-stream")).toEqual({category:"Audio",format:"MP3"});
  expect(transferFileType("export.zip","application/zip")).toEqual({category:"Archives",format:"ZIP"});
 });
 it("does not fabricate names or formats for legacy history",()=>{
  expect(captureTransferDetails(undefined,undefined,undefined,open)).toEqual({});
  expect(transferFileType()).toBeNull();
  expect(transferFileType("unnamed","application/octet-stream")).toEqual({category:"Other",format:undefined});
 });
 it("redacts protected and unknown sources when private roots exist",()=>{
  const scope={roots:["/Private"],error:false};
  expect(captureTransferDetails("secret.png","image/png",["/Private/photos"],scope)).toEqual({hiddenName:true});
  expect(historyMetadataAllowed(undefined,scope)).toBe(false);
  expect(historyMetadataAllowed(["/Private-other"],scope)).toBe(true);
  expect(historyMetadataAllowed(["/","/Private/photos"],scope)).toBe(false);
  expect(historyMetadataAllowed(["/"],{roots:[],error:true})).toBe(false);
 });
});
