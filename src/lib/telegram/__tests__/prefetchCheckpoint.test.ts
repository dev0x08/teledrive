import {describe,it,expect} from "vitest";
import {reconcilePrefetchCheckpoint} from "../prefetchCheckpoint";
const job={next:1024,limit:1024};
describe("prefetch checkpoint recovery",()=>{
 it("restores missing cache without treating OS cleanup as LRU eviction",()=>expect(reconcilePrefetchCheckpoint(job,0)).toEqual({next:0,done:false,evicted:false}));
 it("does not automatically refill intentionally evicted data",()=>expect(reconcilePrefetchCheckpoint(job,-1)).toEqual({next:0,done:false,evicted:true}));
 it("honors an explicit full-source refill after LRU eviction",()=>expect(reconcilePrefetchCheckpoint({...job,refill:true},-1)).toEqual({next:0,done:false,evicted:false}));
 it("rejects malformed or unexpected checkpoint values",()=>{for(const n of [NaN,-2,1.5,1024,1025])expect(reconcilePrefetchCheckpoint(job,n)).toBeNull();});
});
