import {describe,it,expect} from "vitest";
import {diskStatus,uniqueOfflineJobs,filterOfflineJobs,safeExportName,type OfflineJob} from "../offlineLibrary";
const job:OfflineJob={file:{id:"1",name:"a.mp3",mime:"audio/mpeg",channelId:"-1001",messageId:1,size:100,uploadedAt:1,folderPath:"/"},key:"key",done:true,paused:false,next:100};
describe("offline library",()=>{
 it("never trusts the queue completion flag without a disk check and offline marker",()=>{expect(diskStatus(job,{},new Set())).toBe("unchecked");expect(diskStatus(job,{key:-1},new Set())).toBe("missing");expect(diskStatus(job,{key:100},new Set())).toBe("partial");expect(diskStatus(job,{key:100},new Set(["key"]))).toBe("ready");});
 it("deduplicates equivalent canonical peers",()=>{expect(uniqueOfflineJobs([job,{...job,file:{...job.file,channelId:"1"}}])).toHaveLength(1);});
 it("filters by type and name",()=>{expect(filterOfflineJobs([job],"A.MP3","audio/")).toEqual([job]);expect(filterOfflineJobs([job],"","video/")).toEqual([]);});
 it("sanitizes export names",()=>{expect(safeExportName("../a/b")).not.toMatch(/\//);expect(safeExportName("...")).toBe("TeleDrive-file");});
});
