#import "browser_archive.h"
#import <zlib.h>
#import <stdint.h>
#import <string.h>

// CRX and ZIP layout adapted from BrownBear WebExtensionArchive.swift.
// MIT License, Copyright (c) 2026 BrownBear contributors.
// Hardened with limits, CRC, duplicate/path checks, and exact-size inflate.
static uint16_t U16(const uint8_t *p,NSUInteger i){return (uint16_t)p[i]|((uint16_t)p[i+1]<<8);}
static uint32_t U32(const uint8_t *p,NSUInteger i){return (uint32_t)p[i]|((uint32_t)p[i+1]<<8)|((uint32_t)p[i+2]<<16)|((uint32_t)p[i+3]<<24);}
static BOOL Fits(NSUInteger pos,NSUInteger length,NSUInteger size){return pos<=size&&length<=size-pos;}
static BOOL SafeName(NSString *name){
    if(!name.length||name.length>240||[name hasPrefix:@"/"]||[name containsString:@"\\"]||[name containsString:@":"]||
       [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound)return NO;
    NSArray *parts=[name componentsSeparatedByString:@"/"];
    for(NSUInteger i=0;i<parts.count;i++){
        NSString *part=parts[i];
        if(!part.length&&i==parts.count-1&&[name hasSuffix:@"/"])continue;
        if(!part.length||[part isEqual:@"."]||[part isEqual:@".."])return NO;
    }
    return YES;
}
static NSData *Inflate(const uint8_t *input,NSUInteger compressed,NSUInteger size){
    // One spare byte detects output beyond the declared size.
    NSMutableData *out=[NSMutableData dataWithLength:size+1];
    z_stream stream={0};stream.next_in=(Bytef *)input;stream.avail_in=(uInt)compressed;
    stream.next_out=out.mutableBytes;stream.avail_out=(uInt)(size+1);
    if(inflateInit2(&stream,-MAX_WBITS)!=Z_OK)return nil;
    int status=inflate(&stream,Z_FINISH);
    BOOL ok=status==Z_STREAM_END&&stream.total_out==size&&stream.total_in==compressed;
    inflateEnd(&stream);
    if(!ok)return nil;out.length=size;return out;
}
NSDictionary<NSString *,NSData *> *TDUnpackBrowserArchive(NSData *archive){
    if(archive.length<22||archive.length>8*1024*1024)return nil;
    const uint8_t *p=archive.bytes;NSUInteger n=archive.length;
    if(U32(p,0)==0x34327243){ // Cr24, CRX2/3 header; not a signature verification.
        if(n<12)return nil;
        NSUInteger offset=0;uint32_t version=U32(p,4);
        if(version==2){if(n<16)return nil;uint64_t start=16ull+U32(p,8)+U32(p,12);if(start>n)return nil;offset=(NSUInteger)start;}
        else if(version==3){uint64_t start=12ull+U32(p,8);if(start>n)return nil;offset=(NSUInteger)start;}
        else return nil;
        p+=offset;n-=offset;
    }
    if(n<22)return nil;
    NSUInteger eocd=NSNotFound,lower=n>65557?n-65557:0;
    for(NSUInteger i=n-22;;i--){
        if(U32(p,i)==0x06054b50&&i+22+U16(p,i+20)==n){eocd=i;break;}
        if(i==lower)break;
    }
    if(eocd==NSNotFound||U16(p,eocd+4)||U16(p,eocd+6))return nil;
    NSUInteger count=U16(p,eocd+10),cdSize=U32(p,eocd+12),cdStart=U32(p,eocd+16);
    if(!count||count>256||U16(p,eocd+8)!=count||!Fits(cdStart,cdSize,eocd)||cdStart+cdSize!=eocd)return nil;
    NSMutableDictionary *files=[NSMutableDictionary dictionary];NSMutableSet *names=[NSMutableSet set];
    NSUInteger cur=cdStart,total=0;
    for(NSUInteger k=0;k<count;k++){
        if(!Fits(cur,46,eocd)||U32(p,cur)!=0x02014b50)return nil;
        uint16_t flags=U16(p,cur+8),method=U16(p,cur+10);
        NSUInteger compressed=U32(p,cur+20),size=U32(p,cur+24),nameLen=U16(p,cur+28),extra=U16(p,cur+30),comment=U16(p,cur+32),local=U32(p,cur+42);
        uint32_t crc=U32(p,cur+16),mode=U32(p,cur+38)>>16;
        if((flags&0x2041)||U16(p,cur+34)||!Fits(cur+46,nameLen+extra+comment,eocd)||size>1024*1024||total+size>16*1024*1024)return nil;
        if((mode&0170000)==0120000)return nil; // symlink
        NSData *nameData=[NSData dataWithBytes:p+cur+46 length:nameLen];
        NSString *name=[[NSString alloc] initWithData:nameData encoding:NSUTF8StringEncoding];
        if(!name||!SafeName(name)||[names containsObject:name.lowercaseString])return nil;
        [names addObject:name.lowercaseString];cur+=46+nameLen+extra+comment;
        if(!Fits(local,30,cdStart)||U32(p,local)!=0x04034b50||U16(p,local+6)!=flags||U16(p,local+8)!=method)return nil;
        NSUInteger ln=U16(p,local+26),le=U16(p,local+28);
        if(ln!=nameLen||!Fits(local+30,ln+le,cdStart)||memcmp(p+local+30,nameData.bytes,ln)!=0)return nil;
        NSUInteger start=local+30+ln+le;
        if(!Fits(start,compressed,cdStart))return nil;
        if(!(flags&8)&&(U32(p,local+14)!=crc||U32(p,local+18)!=compressed||U32(p,local+22)!=size))return nil;
        if([name hasSuffix:@"/"]){if(size||compressed)return nil;continue;}
        NSData *data=nil;
        if(method==0&&compressed==size)data=[NSData dataWithBytes:p+start length:size];
        else if(method==8)data=Inflate(p+start,compressed,size);
        if(!data||crc32(0,data.bytes,(uInt)data.length)!=crc)return nil;
        files[name]=data;total+=size;
    }
    if(cur!=eocd)return nil;
    return [files copy];
}
