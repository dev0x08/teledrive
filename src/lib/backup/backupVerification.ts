import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
export type VerifiedMedia=Record<string,string>;
export function documentFingerprint(media:unknown):string|null{
 const doc=(media as {document?:{id?:unknown;size?:unknown}}|null)?.document;
 if(doc?.id==null||doc.size==null)return null;
 const id=String(doc.id),size=String(doc.size);
 return /^-?\d+$/.test(id)&&id!=="0"&&/^\d+$/.test(size)&&size!=="0"?id+":"+size:null;
}
export function mediaMatches(expected:VerifiedMedia|undefined,ids:number[],actual:VerifiedMedia):boolean{
 return !!expected&&ids.length>0&&ids.every(id=>Boolean(expected[String(id)])&&expected[String(id)]===actual[String(id)]);
}
export async function verifyOriginalChunks(chunks:AsyncIterable<Uint8Array>,size:number,hash:string):Promise<void>{
 if(!Number.isSafeInteger(size)||size<0||!/^[a-f0-9]{64}$/i.test(hash))throw Error("Invalid backup verification metadata");
 const hasher=sha256.create();let received=0;
 for await(const chunk of chunks){received+=chunk.length;if(received>size)throw Error("Backup verification size mismatch");hasher.update(chunk);}
 if(received!==size)throw Error("Backup verification size mismatch");
 if(bytesToHex(hasher.digest())!==hash.toLowerCase())throw Error("Backup verification hash mismatch");
}
