import {create} from "zustand";
import {useEffect} from "react";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFolderPrivacy} from "@/lib/secure/folderPrivacy";
import {useMediaPlayback,playMedia,canStreamMedia} from "@/lib/telegram/mediaPlayback";
import {readLibrary,resolveLibraryFile,libraryAccess,recordMediaVisit,LIBRARY_EVENT} from "./collections";
type Queue={account:string|null;session:string|null;playlist:string|null;ids:string[];index:number;repeat:boolean;shuffle:boolean};
const empty:Queue={account:null,session:null,playlist:null,ids:[],index:-1,repeat:false,shuffle:false};
export const usePlaylist=create<Queue>(()=>empty);
export function nextPlaylistIndex(index:number,total:number,direction:1|-1,repeat:boolean){
 if(total<=0||index<0||index>=total)return -1;
 const n=index+direction;return n>=0&&n<total?n:repeat?(n+total)%total:-1;
}
export function clearPlaylist(){usePlaylist.setState(empty);}
function playIndex(q:Queue,index:number,direction:1|-1){
 if(!q.account||!libraryAccess(q.account,q.session))return false;
 const live=readLibrary(q.account).collections.find(c=>c.id===q.playlist&&c.kind==="playlist");
 if(!live){clearPlaylist();return false;}
 for(let i=0;i<q.ids.length&&index>=0;i++){
  const id=q.ids[index],file=live.items.includes(id)?resolveLibraryFile(q.account,id):undefined;
  if(file&&file.mime.startsWith("audio/")&&canStreamMedia(file)){
   const previous=usePlaylist.getState();usePlaylist.setState({...q,index});if(playMedia(file,undefined,false,true))return true;usePlaylist.setState(previous);
  }
  index=nextPlaylistIndex(index,q.ids.length,direction,q.repeat);
 }
 return false;
}
export function startPlaylist(id:string,first?:string){
 const a=useAuthStore.getState(),account=a.phoneNumber;if(!account||!libraryAccess(account,a.sessionString))return false;
 const list=readLibrary(account).collections.find(c=>c.id===id&&c.kind==="playlist");if(!list?.items.length)return false;
 const index=first?list.items.indexOf(first):0;if(index<0)return false;
 return playIndex({account,session:a.sessionString,playlist:id,ids:list.items,index,repeat:false,shuffle:false},index,1);
}
export function stepPlaylist(direction:1|-1){
 const q=usePlaylist.getState(),playing=useMediaPlayback.getState();
 if(!q.playlist||playing.file?.id!==q.ids[q.index])return false;
 const index=nextPlaylistIndex(q.index,q.ids.length,direction,q.repeat);
 if(index<0)return false;return playIndex(q,index,direction);
}
export function shuffleQueue(ids:string[],index:number,random:()=>number=Math.random){if(index<0||index>=ids.length)return ids.slice();const rest=ids.filter((_,i)=>i!==index);for(let i=rest.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[rest[i],rest[j]]=[rest[j],rest[i]];}return [ids[index],...rest];}
export function togglePlaylistShuffle(){const q=usePlaylist.getState();if(!q.account||!q.playlist||!libraryAccess(q.account,q.session))return;const id=q.ids[q.index];if(q.shuffle){const c=readLibrary(q.account).collections.find(x=>x.id===q.playlist);if(!c)return;const ids=c.items.filter(x=>q.ids.includes(x));const index=ids.indexOf(id);if(index>=0)usePlaylist.setState({ids,index,shuffle:false});}else{usePlaylist.setState({ids:shuffleQueue(q.ids,q.index),index:0,shuffle:true});}}
export function jumpPlaylist(id:string){const q=usePlaylist.getState(),index=q.ids.indexOf(id);return index>=0&&playIndex(q,index,1);}
export function removeQueuedTrack(id:string){const q=usePlaylist.getState();if(!q.account||!libraryAccess(q.account,q.session)||id===q.ids[q.index])return;const current=q.ids[q.index],ids=q.ids.filter(x=>x!==id);usePlaylist.setState({ids,index:ids.indexOf(current)});}
export function setPlaylistRepeat(repeat:boolean){if(usePlaylist.getState().playlist)usePlaylist.setState({repeat});}
export function usePlaylistLifecycle(){
 useEffect(()=>{
 let lastVisit="",lastEnd="";
 const auth=useAuthStore.subscribe((n,p)=>{if(n.phoneNumber!==p.phoneNumber||n.sessionString!==p.sessionString||!n.isAuthenticated){clearPlaylist();lastVisit="";lastEnd="";}});
 const lock=useAppLockStore.subscribe(n=>{if(n.isLocked)clearPlaylist();});
 const privacy=useFolderPrivacy.subscribe((n,p)=>{if(n.revision!==p.revision)clearPlaylist();});
 const changed=()=>{const q=usePlaylist.getState();if(q.account&&q.playlist&&!readLibrary(q.account).collections.some(c=>c.id===q.playlist))clearPlaylist();};
 window.addEventListener(LIBRARY_EVENT,changed);
 const playback=useMediaPlayback.subscribe((n,p)=>{
  if(!n.file){lastVisit="";lastEnd="";return;}
  if(n.nativeToken&&!n.ended&&p.ended)lastEnd="";
  const q=usePlaylist.getState();
  if(q.playlist&&n.file.id!==q.ids[q.index])clearPlaylist();
  if(n.playing&&lastVisit!==n.file.id){lastVisit=n.file.id;recordMediaVisit(n.file.id);}
  // The native AVPlayer end notification is authoritative; a manual pause
  // near the end is not a completed track. Foreground only.
  const ended=n.nativeToken&&n.nativeToken===p.nativeToken&&n.ended&&!p.ended&&!n.error;
  if(ended&&lastEnd!==n.nativeToken){lastEnd=n.nativeToken??"";queueMicrotask(()=>{if(!document.hidden&&!useAppLockStore.getState().isLocked&&useMediaPlayback.getState().nativeToken===n.nativeToken)stepPlaylist(1);});}
 });
 return()=>{auth();lock();privacy();playback();window.removeEventListener(LIBRARY_EVENT,changed);clearPlaylist();};
 },[]);
}
