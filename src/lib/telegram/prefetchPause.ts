type PauseStorage=Pick<Storage,"getItem"|"setItem">;
/** Independent of the large queue, preserving the user's pause preference. */
export function createPrefetchPauseStore(storage:()=>PauseStorage,key:(account:string)=>string){
 const overrides=new Map<string,boolean>();
 return {
  read(account:string):boolean{
   if(overrides.has(account))return overrides.get(account)!;
   try{return storage().getItem(key(account))==="1";}catch{return true;}
  },
  write(account:string,paused:boolean):boolean{
   overrides.set(account,paused);
   try{storage().setItem(key(account),paused?"1":"0");overrides.delete(account);return true;}catch{return false;}
  }
 };
}
