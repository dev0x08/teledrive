export function hasNewHistoryWindow(cursor:number,minId:number):boolean{
 return cursor===0||cursor>minId+1;
}
export function newHistoryPage(rawIds:number[],previousCursor:number,minId:number){
 const valid=rawIds.filter(id=>Number.isSafeInteger(id)&&id>0);
 const ids=[...new Set(valid.filter(id=>id>minId))];
 if(!ids.length)return {ids,cursor:previousCursor,done:true};
 const cursor=Math.min(...ids);
 if(previousCursor&&cursor>=previousCursor)throw Error("History pagination did not advance");
 return {ids,cursor,done:valid.some(id=>id<=minId)||!hasNewHistoryWindow(cursor,minId)};
}
