type Checkpoint={next:number;limit:number;refill?:boolean};
export function reconcilePrefetchCheckpoint(job:Checkpoint,verified:number){
 if(!Number.isSafeInteger(verified)||verified< -1||verified>=job.next)return null;
 const next=Math.max(0,verified);
 return {next,done:next>=job.limit,evicted:verified===-1&&!job.refill};
}
