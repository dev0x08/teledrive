import { getPlatform } from "@/lib/platform";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { useAppLockStore } from "@/stores/appLockStore";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Play, Pause, X, Loader2, Music, ChevronUp, ChevronDown, RotateCcw, Maximize, Volume2, VolumeX, RotateCw, Minimize, SkipBack, SkipForward, Repeat, Shuffle, ListMusic, Trash2 } from "lucide-react";
import {resolveLibraryFile} from "@/lib/smart/collections";
import {usePlaylist,stepPlaylist,setPlaylistRepeat,clearPlaylist,togglePlaylistShuffle,jumpPlaylist,removeQueuedTrack} from "@/lib/smart/playlist";
import { Button } from "@/components/ui/button";
import { bufferedAhead,bufferRequired,enoughBuffer,BUFFER_TIMEOUT_MS } from "@/lib/telegram/playbackBuffer";
import { useMediaPlayback, closeMedia, playMedia, watchMediaPrivacy, nativeAudioAction } from "@/lib/telegram/mediaPlayback";
type FullscreenVideo=HTMLVideoElement&{webkitEnterFullscreen?:()=>void;webkitExitFullscreen?:()=>void;webkitDisplayingFullscreen?:boolean};
function stamp(n:number){const s=Math.max(0,Math.floor(Number.isFinite(n)?n:0));return (s>=3600?Math.floor(s/3600)+":":"")+String(Math.floor(s/60)%60).padStart(2,"0")+":"+String(s%60).padStart(2,"0");}
export default function TelegramMediaPlayer(){
 const {t,i18n}=useTranslation("drive");const state=useMediaPlayback();
 const playlist=usePlaylist(),vi=i18n.language.startsWith("vi");const el=useRef<HTMLMediaElement|null>(null);
 const [queueOpen,setQueueOpen]=useState(false);
 const [muted,setMuted]=useState(false);const [fullscreen,setFullscreen]=useState(false);
 const [volumeOpen,setVolumeOpen]=useState(false);const volumeArea=useRef<HTMLDivElement>(null);const previousVolume=useRef(1);const ios=getPlatform()==="ios"&&isTauriRuntime();
 const locked=useAppLockStore(s=>s.isLocked);
 const wantsPlay=useRef(false);const bufferingSince=useRef(0);const starting=useRef(false);const internalPause=useRef(false);const startPending=useRef(false);
 useEffect(()=>watchMediaPrivacy(),[]);
 const checkBuffer=()=>{
  const m=el.current,current=useMediaPlayback.getState();
  if(!m||!current.url||current.nativeToken||current.error||!wantsPlay.current||m.seeking)return;
  const ahead=bufferedAhead(m.buffered,m.currentTime);
  useMediaPlayback.setState({buffered:ahead});
  if(!starting.current)return;
  if(m.readyState>=2&&(current.localComplete||enoughBuffer(m.buffered,m.duration,m.currentTime,m.playbackRate))){
   if(startPending.current)return;startPending.current=true;
   const url=current.url;
   void m.play().then(()=>{if(el.current===m&&useMediaPlayback.getState().url===url&&wantsPlay.current){starting.current=false;useMediaPlayback.setState({loading:false});}else m.pause();}).catch(()=>{if(el.current===m&&useMediaPlayback.getState().url===url){wantsPlay.current=false;starting.current=false;useMediaPlayback.setState({loading:false,playing:false});}}).finally(()=>{startPending.current=false;});
  }else if(Date.now()-bufferingSince.current>BUFFER_TIMEOUT_MS){
   wantsPlay.current=false;starting.current=false;useMediaPlayback.setState({loading:false,playing:false,error:true,errorMessage:t("media.bufferTimeout")});
  }
 };
 const beginBuffer=()=>{
  const m=el.current,current=useMediaPlayback.getState();if(!m||!current.url||current.nativeToken||current.error)return;
  wantsPlay.current=true;
  if(!starting.current){starting.current=true;bufferingSince.current=Date.now();}
  if(!m.paused){internalPause.current=true;m.pause();}
  useMediaPlayback.setState({loading:true,playing:false});
  checkBuffer();
 };
 const toggleWeb=()=>{
  const m=el.current;if(!m)return;
  if(wantsPlay.current){wantsPlay.current=false;starting.current=false;m.pause();useMediaPlayback.setState({playing:false,loading:false});}
  else beginBuffer();
 };
 useEffect(()=>{if(!state.file||state.kind!=="audio"||(getPlatform()==="ios"&&isTauriRuntime())||!("mediaSession" in navigator))return;const session=navigator.mediaSession;try{session.metadata=new MediaMetadata({title:state.file.name,artist:"TeleDrive"});}catch{}try{session.setActionHandler("play",beginBuffer);}catch{}try{session.setActionHandler("pause",()=>{wantsPlay.current=false;starting.current=false;el.current?.pause();useMediaPlayback.setState({loading:false,playing:false});});}catch{}return()=>{try{session.metadata=null;session.setActionHandler("play",null);session.setActionHandler("pause",null);}catch{}};},[state.file,state.kind,state.nativeToken]);
 useEffect(()=>{
  wantsPlay.current=false;starting.current=false;startPending.current=false;internalPause.current=false;
  if(!state.url||state.nativeToken||!el.current)return;
  const m=el.current;m.playbackRate=state.rate;m.preload="auto";beginBuffer();
  const timer=setInterval(checkBuffer,250);
  return()=>{clearInterval(timer);wantsPlay.current=false;starting.current=false;m.pause();};
 },[state.url,state.nativeToken,locked]);
 useEffect(()=>{if(!state.toggleRequest)return;if(state.nativeToken){void nativeAudioAction(state.nativeToken,"toggle");return;}toggleWeb();},[state.toggleRequest]);
 useEffect(()=>{const token=state.nativeToken;if(!token)return;let pending=false;const refresh=()=>{if(document.hidden||pending)return;pending=true;void nativeAudioAction(token,"status").finally(()=>{pending=false;});};refresh();const timer=setInterval(refresh,700);document.addEventListener("visibilitychange",refresh);return()=>{clearInterval(timer);document.removeEventListener("visibilitychange",refresh);};},[state.nativeToken]);
 useEffect(()=>{setMuted(false);setVolumeOpen(false);setFullscreen(false);previousVolume.current=1;},[state.file?.id]);
 useEffect(()=>{
  if(state.kind!=="video"||!state.file||locked)return;
  const v=el.current as FullscreenVideo|null;if(!v)return;
  const sync=()=>setFullscreen(document.fullscreenElement===v||Boolean(v.webkitDisplayingFullscreen));
  const enter=()=>{setFullscreen(true);setVolumeOpen(false);};
  const exit=()=>setFullscreen(false);
  document.addEventListener("fullscreenchange",sync);
  v.addEventListener("webkitbeginfullscreen",enter);v.addEventListener("webkitendfullscreen",exit);
  sync();
  return()=>{document.removeEventListener("fullscreenchange",sync);v.removeEventListener("webkitbeginfullscreen",enter);v.removeEventListener("webkitendfullscreen",exit);};
 },[state.file?.id,state.kind,locked]);
 useEffect(()=>{setVolumeOpen(false);setQueueOpen(false);},[locked,state.expanded,playlist.playlist]);
 useEffect(()=>{if(!volumeOpen)return;const dismiss=(event:PointerEvent)=>{if(event.target instanceof Node&&!volumeArea.current?.contains(event.target))setVolumeOpen(false);};const escape=(event:KeyboardEvent)=>{if(event.key==="Escape"){event.stopPropagation();setVolumeOpen(false);}};const hide=()=>{if(document.hidden)setVolumeOpen(false);};document.addEventListener("pointerdown",dismiss);document.addEventListener("keydown",escape);document.addEventListener("visibilitychange",hide);return()=>{document.removeEventListener("pointerdown",dismiss);document.removeEventListener("keydown",escape);document.removeEventListener("visibilitychange",hide);};},[volumeOpen]);
 if(!state.file||locked)return null;
 const toggle=()=>{if(state.nativeToken){void nativeAudioAction(state.nativeToken,"toggle");return;}toggleWeb();};
 const seek=(v:number)=>{v=Math.max(0,Math.min(state.duration||0,v));if(state.nativeToken){void nativeAudioAction(state.nativeToken,"seek",v);return;}if(el.current&&Number.isFinite(v)){const resume=wantsPlay.current;el.current.currentTime=v;if(resume){starting.current=false;beginBuffer();}}};
 const volume=(v:number)=>{const n=Math.max(0,Math.min(1,v));if(state.nativeToken){void nativeAudioAction(state.nativeToken,"volume",n);return;}if(el.current){el.current.volume=n;useMediaPlayback.setState({volume:el.current.volume});}};
 const rate=()=>{const rates=[1,1.25,1.5,2,0.75];const r=rates[(rates.indexOf(state.rate)+1)%rates.length];if(state.nativeToken){void nativeAudioAction(state.nativeToken,"rate",r);return;}useMediaPlayback.setState({rate:r});if(el.current)el.current.playbackRate=r;};
 const props={src:state.url??undefined,preload:"auto" as const,muted,onVolumeChange:()=>{if(el.current)useMediaPlayback.setState({volume:el.current.volume});},
  onPlay:()=>{const m=el.current;if(!m)return;if(!wantsPlay.current){m.pause();return;}if(starting.current&&!useMediaPlayback.getState().localComplete&&!enoughBuffer(m.buffered,m.duration,m.currentTime,m.playbackRate)){internalPause.current=true;m.pause();return;}useMediaPlayback.setState({playing:true});},
  onPause:()=>{if(internalPause.current){internalPause.current=false;return;}if(!starting.current){wantsPlay.current=false;useMediaPlayback.setState({playing:false,loading:false});}},
  onEnded:()=>{wantsPlay.current=false;starting.current=false;useMediaPlayback.setState({playing:false,loading:false});if(!document.hidden&&!useAppLockStore.getState().isLocked)stepPlaylist(1);},
  onWaiting:()=>{if(wantsPlay.current&&!starting.current)beginBuffer();},
  onSeeking:()=>{if(wantsPlay.current)beginBuffer();},onSeeked:checkBuffer,onProgress:checkBuffer,onCanPlay:checkBuffer,
  onTimeUpdate:()=>{if(el.current)useMediaPlayback.setState({time:el.current.currentTime,buffered:bufferedAhead(el.current.buffered,el.current.currentTime)});},
  onLoadedMetadata:()=>{if(el.current)useMediaPlayback.setState({duration:Number.isFinite(el.current.duration)?el.current.duration:0});checkBuffer();},
  onError:()=>{if(state.url){wantsPlay.current=false;starting.current=false;useMediaPlayback.setState({error:true,loading:false,playing:false});}}};
 const toggleFullscreen=async()=>{
  const v=el.current as FullscreenVideo|null;if(!v||!state.url)return;
  setVolumeOpen(false);
  try{
   if(v.webkitDisplayingFullscreen&&v.webkitExitFullscreen){v.webkitExitFullscreen();return;}
   if(document.fullscreenElement===v){await document.exitFullscreen();return;}
   if(v.webkitEnterFullscreen){v.webkitEnterFullscreen();return;}
   if(v.requestFullscreen)await v.requestFullscreen();
  }catch{/* The platform may reject fullscreen before video metadata is ready. */}
 };
 const header=<div className="flex items-center gap-1 min-w-0"><div className="flex-1 min-w-0"><p className="truncate font-medium text-sm">{state.file.name}</p></div>{state.kind==="video"&&<>
  <Button type="button" variant="ghost" size="icon" className="size-11 text-white hover:bg-white/10 hover:text-white" aria-label={t(fullscreen?"media.exitFullscreen":"media.fullscreen")} title={t(fullscreen?"media.exitFullscreen":"media.fullscreen")} aria-pressed={fullscreen} disabled={!state.url||state.error} onClick={()=>void toggleFullscreen()}>{fullscreen?<Minimize className="size-5"/>:<Maximize className="size-5"/>}</Button>
 </>}<Button type="button" variant="ghost" size="icon" className={state.kind==="video"?"size-11 text-white hover:bg-white/10 hover:text-white":undefined} aria-label={t("media.close")} onClick={()=>{clearPlaylist();closeMedia();}}><X className="size-5"/></Button></div>;
 const progress=<input aria-label={t("media.seek")} type="range" min={0} max={state.duration||1} step={0.25} value={Math.min(state.time,state.duration||1)} disabled={!state.duration} onChange={e=>seek(Number(e.target.value))} className="w-full h-1 accent-blue-500"/>;
 const adjustableVolume=Boolean(state.nativeToken)||!ios;
 const silent=muted||state.volume===0;
 const mute=()=>{if(state.nativeToken){if(state.volume>0){previousVolume.current=state.volume;volume(0);}else volume(previousVolume.current||1);}else setMuted(v=>!v);};
 const transport=<div ref={volumeArea} className="relative grid grid-cols-5 items-center justify-items-center gap-0 w-full min-w-0 py-0.5">
  <Button type="button" variant="ghost" size="icon" className="size-11 max-w-full relative" aria-label={t("media.backward15")} disabled={!state.duration||state.error} onClick={()=>seek(state.time-15)}><RotateCcw className="size-6"/><span className="absolute text-[9px] font-bold">15</span></Button>
  <Button type="button" size="icon" className="size-11 max-w-full rounded-full" aria-label={t(state.playing||state.loading?"media.pause":"media.play")} disabled={!state.url||state.error} onClick={toggle}>{state.loading?<Loader2 className="size-5 animate-spin"/>:state.playing?<Pause className="size-5"/>:<Play className="size-5"/>}</Button>
  <Button type="button" variant="ghost" size="icon" className="size-11 max-w-full relative" aria-label={t("media.forward15")} disabled={!state.duration||state.error} onClick={()=>seek(state.time+15)}><RotateCw className="size-6"/><span className="absolute text-[9px] font-bold">15</span></Button>
  <Button type="button" size="icon" variant="ghost" className="size-11 max-w-full" aria-label={t("media.volume")} aria-expanded={volumeOpen} aria-controls="media-volume-panel" disabled={!state.url||state.error} onClick={()=>setVolumeOpen(v=>!v)}>{silent?<VolumeX className="size-5"/>:<Volume2 className="size-5"/>}</Button>
  <Button type="button" variant="ghost" className="h-11 w-full min-w-0 px-0.5 text-xs tabular-nums" aria-label={t("media.speed")+" "+state.rate+"×"} disabled={!state.url||state.error} onClick={rate}>{state.rate}×</Button>
  {volumeOpen&&<div id="media-volume-panel" role="group" aria-label={t("media.volume")} className="absolute right-0 bottom-full mb-2 z-10 w-64 max-w-full rounded-xl border border-border bg-card text-card-foreground shadow-lg p-2 flex items-center gap-2">
   <Button type="button" size="icon" variant="ghost" className="size-10 shrink-0" aria-label={t("media.mute")} aria-pressed={silent} onClick={mute}>{silent?<VolumeX className="size-5"/>:<Volume2 className="size-5"/>}</Button>
   {adjustableVolume?<><input aria-label={t("media.volume")} type="range" min={0} max={1} step={0.05} value={muted?0:state.volume} onChange={e=>{setMuted(false);volume(Number(e.target.value));}} className="min-w-0 flex-1 h-8 accent-blue-500"/><span className="text-xs tabular-nums w-9 text-right">{Math.round((muted?0:state.volume)*100)}%</span></>:<span className="text-xs flex-1 opacity-70">{t("media.systemVolume")}</span>}
  </div>}
 </div>;
 const timeline=<div className="space-y-1">{progress}<div className="flex justify-between text-[11px] opacity-70 tabular-nums"><span>{stamp(state.time)}</span>{state.loading&&!state.localComplete?<span role="status" className="text-[10px]">{t("media.buffering",{seconds:Math.floor(state.buffered),target:Math.ceil(bufferRequired(state.duration,state.time,state.rate))})}</span>:null}<span>{stamp(state.duration)}</span></div></div>;
 const error=state.error?<div className="flex items-center gap-2 text-xs text-red-500"><span className="flex-1">{state.errorMessage||t("media.error")}</span><Button size="sm" variant="outline" onClick={()=>state.file&&playMedia(state.file,state.offlineKey,state.offlineOnly,true)}><RotateCcw className="size-4"/>{t("media.retry")}</Button></div>:null;
 return createPortal(state.kind==="video"?<div className="fixed inset-0 z-[90] bg-black text-white flex flex-col pt-[var(--safe-area-top,24px)] pb-[var(--safe-area-bottom,16px)]">
 <div className="p-3">{header}</div><div className="flex-1 min-h-0 flex items-center justify-center"><video key={state.file.id} ref={node=>{el.current=node;}} {...props} playsInline className="max-w-full max-h-full w-full object-contain"/></div><div className="p-4 space-y-2">{timeline}{transport}{error}</div></div>:<div className="fixed z-[60] left-3 right-3 md:left-auto md:right-6 md:w-96 bottom-[calc(var(--mobile-nav-height,64px)+var(--safe-area-bottom,0px)+8px)] md:bottom-6 bg-card/95 backdrop-blur-xl border border-border shadow-lg rounded-2xl p-2 space-y-1">
 {!state.nativeToken&&<audio key={state.file.id} ref={node=>{el.current=node;}} {...props}/> }
 {state.expanded&&<div className="py-3 flex justify-center"><div className="size-16 rounded-2xl bg-blue-500/10 text-blue-500 flex items-center justify-center"><Music className="size-8"/></div></div>}
 <div className="flex items-center"><div className="flex-1 min-w-0">{header}</div><Button type="button" size="icon" variant="ghost" aria-label={t("media.expand")} aria-expanded={state.expanded} onClick={()=>useMediaPlayback.setState({expanded:!state.expanded})}>{state.expanded?<ChevronDown className="size-4"/>:<ChevronUp className="size-4"/>}</Button></div>
 {timeline}{transport}{playlist.playlist&&state.kind==="audio"&&state.file.id===playlist.ids[playlist.index]&&<div className="flex items-center justify-center gap-2"><Button size="icon" variant="ghost" disabled={playlist.index===0&&!playlist.repeat} aria-label={vi?"Bài trước":"Previous track"} onClick={()=>stepPlaylist(-1)}><SkipBack className="size-4"/></Button><span className="text-xs tabular-nums">{playlist.index+1}/{playlist.ids.length}</span><Button size="icon" variant="ghost" disabled={playlist.index===playlist.ids.length-1&&!playlist.repeat} aria-label={vi?"Bài tiếp":"Next track"} onClick={()=>stepPlaylist(1)}><SkipForward className="size-4"/></Button><Button size="icon" variant={playlist.repeat?"default":"ghost"} aria-pressed={playlist.repeat} aria-label={vi?"Lặp playlist":"Repeat playlist"} onClick={()=>setPlaylistRepeat(!playlist.repeat)}><Repeat className="size-4"/></Button><Button size="icon" variant={playlist.shuffle?"default":"ghost"} aria-label={vi?"Trộn bài":"Shuffle"} aria-pressed={playlist.shuffle} onClick={togglePlaylistShuffle}><Shuffle className="size-4"/></Button><Button size="icon" variant="ghost" aria-label={vi?"Hàng đợi":"Queue"} onClick={()=>setQueueOpen(v=>!v)}><ListMusic className="size-4"/></Button></div>}{queueOpen&&playlist.account&&<div className="max-h-52 overflow-y-auto border-t">{playlist.ids.map((id,i)=>{const file=resolveLibraryFile(playlist.account!,id);return file?<div key={id} className="flex items-center gap-1 py-1"><Button variant="ghost" className="flex-1 justify-start min-w-0 text-xs" onClick={()=>jumpPlaylist(id)}><span className="truncate">{i===playlist.index?"▶ ":""}{file.name}</span></Button><Button variant="ghost" size="icon" disabled={i===playlist.index} onClick={()=>removeQueuedTrack(id)} aria-label={vi?"Bỏ khỏi hàng đợi":"Remove from queue"}><Trash2 className="size-4"/></Button></div>:null;})}</div>}{error}</div>,document.body);
}
