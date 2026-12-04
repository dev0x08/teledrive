/** Use a common rendition for size discovery and range reads. */
export function photoRendition(photo:any):{size:number;type:string;bytes?:Uint8Array}|null{
 if(!Array.isArray(photo?.sizes))return null;
 for(const s of [...photo.sizes].reverse()){
  let size=0;
  if(s?.className==="PhotoSizeProgressive")size=Math.max(0,...(s.sizes??[]).map(Number));
  else if(s?.className==="PhotoSize")size=Number(s.size);
  else if(s?.className==="PhotoCachedSize"&&s.bytes?.length)size=Number(s.bytes.length);
  if(Number.isSafeInteger(size)&&size>0)return {size,type:typeof s.type==="string"?s.type:"",...(s.className==="PhotoCachedSize"?{bytes:new Uint8Array(s.bytes)}:{})};
 }
 return null;
}
