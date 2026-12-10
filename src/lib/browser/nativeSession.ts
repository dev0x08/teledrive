// Serialize native visibility changes across route unmounts, remounts and security transitions.
let tail:Promise<unknown>=Promise.resolve();
export function queueBrowserCommand<T>(run:()=>Promise<T>):Promise<T>{
 const next=tail.then(run,run);
 tail=next.catch(()=>{});
 return next;
}
