import {Unzip,UnzipInflate} from "fflate";
export const ZIP_INPUT_LIMIT=16*1024**2,ZIP_OUTPUT_LIMIT=64*1024**2,ZIP_ENTRY_LIMIT=16*1024**2,ZIP_COUNT_LIMIT=200;
export type ExtractedEntry={path:string;bytes:Uint8Array<ArrayBuffer>};
export function safeZipPath(raw:string){
 if(raw.length>240||raw.startsWith("/")||raw.includes("\\")||/[:\x00-\x1f\x7f]/.test(raw))throw Error("Unsafe ZIP path");
 const parts=raw.replace(/\/$/,"").split("/");if(parts.length>12||parts.some(p=>!p||p==="."||p===".."||p!==p.trim()||p.length>180))throw Error("Unsafe ZIP path");
 return parts.join("/");
}
const table=Uint32Array.from({length:256},(_,i)=>{let x=i;for(let j=0;j<8;j++)x=(x&1)?(0xedb88320^(x>>>1)):(x>>>1);return x>>>0;});
function crc32(b:Uint8Array){let n=0xffffffff;for(const x of b)n=table[(n^x)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
type Meta={path:string;dir:boolean;size:number;crc:number;compressed:number;method:number};
function centralDirectory(bytes:Uint8Array){
 if(bytes.length<22||bytes.length>ZIP_INPUT_LIMIT)throw Error("ZIP size limit");
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u16=(i:number)=>d.getUint16(i,true),u32=(i:number)=>d.getUint32(i,true);
 let e=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(u32(i)===0x06054b50&&i+22+u16(i+20)===bytes.length){e=i;break;}
 if(e<0||u16(e+4)||u16(e+6)||u16(e+8)!==u16(e+10))throw Error("Unsupported ZIP layout");
 const count=u16(e+10),start=u32(e+16),size=u32(e+12);if(count>ZIP_COUNT_LIMIT||start+size!==e)throw Error("ZIP directory limit");
 const map=new Map<string,Meta>(),paths=new Set<string>();let p=start,total=0;
 for(let i=0;i<count;i++){
  if(p+46>e||u32(p)!==0x02014b50)throw Error("Invalid ZIP directory");
  const flags=u16(p+8),method=u16(p+10),crc=u32(p+16),compressed=u32(p+20),plain=u32(p+24),n=u16(p+28),extra=u16(p+30),comment=u16(p+32),disk=u16(p+34),attrs=u32(p+38),local=u32(p+42);
  if(disk||(flags&0x41)||![0,8].includes(method)||p+46+n+extra+comment>e||local+30>start||u32(local)!==0x04034b50||u16(local+8)!==method||plain>ZIP_ENTRY_LIMIT||compressed>ZIP_INPUT_LIMIT||((attrs>>>16)&0xf000)===0xa000)throw Error("Unsupported ZIP entry");
  const localName=u16(local+26),localExtra=u16(local+28),dataOffset=local+30+localName+localExtra;if(dataOffset+compressed>start||u16(local+6)!==flags)throw Error("Invalid local ZIP entry");
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(p+46,p+46+n)),localRaw=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(local+30,local+30+localName)),dir=raw.endsWith("/"),path=safeZipPath(raw),key=path.normalize("NFC").toLowerCase();if(raw!==localRaw)throw Error("ZIP name mismatch");
  if(paths.has(key)||dir&&plain!==0)throw Error("Duplicate or invalid ZIP entry");paths.add(key);
  total+=plain;if(total>ZIP_OUTPUT_LIMIT)throw Error("ZIP expansion limit");
  map.set(raw,{path,dir,size:plain,crc,compressed,method});p+=46+n+extra+comment;
 }
 if(p!==e)throw Error("Invalid central directory");
 const nonDirs=new Set([...map.values()].filter(m=>!m.dir).map(m=>m.path.normalize("NFC").toLowerCase()));
 for(const m of map.values()){const parts=m.path.normalize("NFC").toLowerCase().split("/");for(let i=1;i<parts.length;i++)if(nonDirs.has(parts.slice(0,i).join("/")))throw Error("ZIP path conflict");}
 return map;
}
export function extractBoundedZip(bytes:Uint8Array):ExtractedEntry[]{
 const metadata=centralDirectory(bytes),seen=new Set<string>(),output:ExtractedEntry[]=[];let total=0,completed=0;
 const unzip=new Unzip(file=>{
  const m=metadata.get(file.name);if(!m||seen.has(file.name)||file.compression!==m.method)throw Error("ZIP entry mismatch");seen.add(file.name);
  if(file.originalSize!==undefined&&file.originalSize!==m.size)throw Error("ZIP size mismatch");
  const result=new Uint8Array(m.size);let at=0;
  file.ondata=(err,chunk,final)=>{if(err)throw err;if(at+chunk.length>m.size||total+chunk.length>ZIP_OUTPUT_LIMIT)throw Error("ZIP expansion limit");result.set(chunk,at);at+=chunk.length;total+=chunk.length;
   if(final){if(at!==m.size||crc32(result)!==m.crc)throw Error("ZIP integrity mismatch");completed++;if(!m.dir)output.push({path:m.path,bytes:result});}};
  file.start();
 });unzip.register(UnzipInflate);
 for(let i=0;i<bytes.length;i+=4096)unzip.push(bytes.subarray(i,Math.min(bytes.length,i+4096)),i+4096>=bytes.length);
 if(seen.size!==metadata.size||completed!==metadata.size)throw Error("Incomplete ZIP");
 return output.sort((a,b)=>a.path.localeCompare(b.path));
}
