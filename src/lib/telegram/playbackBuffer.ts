export const START_BUFFER_SECONDS=30;
export const FORWARD_BUFFER_SECONDS=120;
export const BUFFER_TIMEOUT_MS=120_000;
export function bufferRequired(duration:number,time:number,rate=1){
 const target=START_BUFFER_SECONDS*Math.max(1,Number.isFinite(rate)?rate:1);
 return Number.isFinite(duration)&&duration>0?Math.min(target,Math.max(0,duration-time)):target;
}
export function bufferedAhead(ranges:Pick<TimeRanges,"length"|"start"|"end">,time:number){
 if(!Number.isFinite(time)||time<0)return 0;
 let end=time;
 for(let i=0;i<ranges.length;i++){
  const start=ranges.start(i),finish=ranges.end(i);
  if(Number.isFinite(start)&&Number.isFinite(finish)&&start<=end+0.05&&finish>end)end=finish;
 }
 return Math.max(0,end-time);
}
export function enoughBuffer(ranges:Pick<TimeRanges,"length"|"start"|"end">,duration:number,time:number,rate=1){
 return bufferedAhead(ranges,time)+0.05>=bufferRequired(duration,time,rate);
}
