//! Persistent, bounded media byte cache. Only opaque hashed identifiers are accepted.
use std::{collections::HashMap,fs,path::{Path,PathBuf},sync::{Mutex,OnceLock},time::{SystemTime,Duration}};
use tauri::{AppHandle,Manager,ipc::{InvokeBody,Request,Response}};
const BLOCK:u64=512*1024;
const MAX:u64=64*1024*1024*1024;
static GUARD:OnceLock<Mutex<()>>=OnceLock::new();
fn guard()->&'static Mutex<()>{GUARD.get_or_init(||Mutex::new(()))}
pub(crate) fn valid(s:&str)->bool{s.len()==64&&s.bytes().all(|c|c.is_ascii_hexdigit())}
fn root(app:&AppHandle)->Result<PathBuf,String>{
 let path=app.path().app_cache_dir().map_err(|e|e.to_string())?.join("telegram_media_v1");
 fs::create_dir_all(&path).map_err(|e|e.to_string())?;Ok(path)
}
fn offline_root(app:&AppHandle)->Result<PathBuf,String>{
 let path=app.path().app_data_dir().map_err(|e|e.to_string())?.join("telegram_offline_v1");
 fs::create_dir_all(&path).map_err(|e|e.to_string())?;Ok(path)
}
fn media_dir(app:&AppHandle,account:&str,key:&str)->Result<PathBuf,String>{
 let offline=offline_root(app)?.join(account).join(key);
 if offline.is_dir(){Ok(offline)}else{Ok(root(app)?.join(account).join(key))}
}
fn entry(app:&AppHandle,account:&str,key:&str,index:u64)->Result<PathBuf,String>{
 if !valid(account)||!valid(key)||index>=32768{return Err("Invalid media cache key".into());}
 Ok(media_dir(app,account,key)?.join(format!("{index}.bin")))
}
fn size(path:&std::path::Path)->u64{
 let mut total=0u64;
 if let Ok(rows)=fs::read_dir(path){for r in rows.flatten(){if let Ok(t)=r.file_type(){if t.is_dir(){total=total.saturating_add(size(&r.path()));}else if t.is_file(){total=total.saturating_add(r.metadata().map(|m|m.len()).unwrap_or(0));}}}}
 total
}
const KINDS:[&str;4]=["image","audio","video","other"];
fn category(kind:&str)->&str{if KINDS.contains(&kind){kind}else{"other"}}
fn source_kind(source:&str)->&str{if source=="saved"{"saved"}else if source=="channel"{"channel"}else{"other"}}
fn meta(dir:&Path)->(String,String){
 let raw=fs::read_to_string(dir.join("category")).unwrap_or_default();
 let (k,s)=raw.trim().split_once('|').unwrap_or(("other","other"));
 (category(k).to_string(),source_kind(s).to_string())
}
fn mark(dir:&Path,kind:&str,source:&str){
 if dir.is_dir()&&kind!="other"{
  let value=format!("{}|{}",category(kind),source_kind(source));
  if fs::read_to_string(dir.join("category")).ok().as_deref()!=Some(value.as_str()){let _=fs::write(dir.join("category"),value);}
 }
}
fn touch(dir:&Path){
 let path=dir.join("access");
 let recent=fs::metadata(&path).and_then(|m|m.modified()).ok().and_then(|t|t.elapsed().ok()).map(|d|d<Duration::from_secs(3600)).unwrap_or(false);
 if !recent{let _=fs::write(path,b"1");}
}
fn block_bytes(dir:&Path)->u64{
 fs::read_dir(dir).ok().into_iter().flatten().flatten().filter_map(|r|{
  if r.path().extension().and_then(|e|e.to_str())==Some("bin")&&r.file_type().ok()?.is_file(){Some(r.metadata().ok()?.len())}else{None}
 }).fold(0u64,|a,b|a.saturating_add(b))
}
fn entries(app:&AppHandle,account:&str)->Result<Vec<(String,PathBuf)>,String>{
 if !valid(account){return Err("Invalid account".into());}
 let mut result=Vec::new();
 for base in [offline_root(app)?,root(app)?]{
  let dir=base.join(account);if !dir.exists(){continue;}
  for r in fs::read_dir(dir).map_err(|e|e.to_string())?{
   let r=r.map_err(|e|e.to_string())?;let key=r.file_name().to_string_lossy().into_owned();
   if valid(&key)&&r.file_type().map_err(|e|e.to_string())?.is_dir()&&!result.iter().any(|(k,_)|k==&key){result.push((key,r.path()));}
  }
 }
 Ok(result)
}
#[derive(serde::Serialize)]
pub struct CacheBreakdown{image:u64,audio:u64,video:u64,other:u64}
#[tauri::command]
pub async fn media_cache_breakdown(app:AppHandle,account:String)->Result<CacheBreakdown,String>{
 tauri::async_runtime::spawn_blocking(move||{
  let mut out=CacheBreakdown{image:0,audio:0,video:0,other:0};
  for (_,dir) in entries(&app,&account)?{let n=block_bytes(&dir);match meta(&dir).0.as_str(){"image"=>out.image+=n,"audio"=>out.audio+=n,"video"=>out.video+=n,_=>out.other+=n}}
  Ok(out)
 }).await.map_err(|e|e.to_string())?
}
#[derive(serde::Serialize)]
pub struct CacheGroups{temporary:u64,offline:u64,offline_keys:Vec<String>}
#[tauri::command]
pub async fn media_cache_groups(app:AppHandle,account:String)->Result<CacheGroups,String>{
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let mut result=CacheGroups{temporary:0,offline:0,offline_keys:Vec::new()};
  let persistent=offline_root(&app)?.join(&account);
  for (key,dir) in entries(&app,&account)?{
   let n=block_bytes(&dir);
   if dir.join("offline").is_file(){
    result.offline+=n;
    // Legacy pinned downloads used a one-byte marker. Verify every block
    // before migrating; never delete or overwrite the original on failure.
    let target=persistent.join(&key);
    if dir==target{result.offline_keys.push(key);}
    else if n>0&&n<=BLOCK*32768&&contiguous_prefix(&dir,n,n)==n&&!target.exists(){
     fs::create_dir_all(&persistent).map_err(|e|e.to_string())?;
     fs::rename(&dir,&target).map_err(|e|e.to_string())?;
     result.offline_keys.push(key);
    }
   }else{result.temporary+=n;}
  }
  Ok(result)
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn offline_media_keys(app:AppHandle,account:String,keys:Vec<String>)->Result<Vec<String>,String>{
 if !valid(&account)||keys.len()>500||keys.iter().any(|k|!valid(k)){return Err("Invalid offline identities".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let base=offline_root(&app)?.join(&account);
  Ok(keys.into_iter().filter(|k|base.join(k).join("offline").is_file()).collect())
 }).await.map_err(|e|e.to_string())?
}
#[derive(serde::Deserialize)]
pub struct CacheLabel{key:String,kind:String,source:String}
#[tauri::command]
pub async fn label_media_cache(app:AppHandle,account:String,labels:Vec<CacheLabel>)->Result<(),String>{
 if !valid(&account)||labels.len()>5000{return Err("Invalid cache labels".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  for l in labels{if valid(&l.key){mark(&media_dir(&app,&account,&l.key)?,&l.kind,&l.source);}}
  Ok(())
 }).await.map_err(|e|e.to_string())?
}
fn last_access(dir:&Path)->SystemTime{
 fs::metadata(dir.join("access")).and_then(|m|m.modified()).or_else(|_|fs::metadata(dir).and_then(|m|m.modified())).unwrap_or(SystemTime::UNIX_EPOCH)
}
fn eviction_marker(base:&Path,key:&str)->PathBuf{base.join(".evicted").join(key)}
fn evict_lru(base:&Path,mut candidates:Vec<(String,PathBuf)>,protected:&[&str],mut used:u64,needed:u64,budget:u64)->Result<u64,String>{
 candidates.retain(|(key,dir)|!protected.contains(&key.as_str())&&!dir.join("offline").is_file());
 candidates.sort_by_key(|(_,dir)|last_access(dir));
 for (key,dir) in candidates{
  if used.saturating_add(needed)<=budget{break;}
  let bytes=size(&dir);
  if bytes==0{continue;}
  let marker=eviction_marker(base,&key);
  fs::create_dir_all(marker.parent().ok_or("Invalid eviction path")?).map_err(|e|e.to_string())?;
  fs::write(&marker,b"").map_err(|e|e.to_string())?;
  if let Err(e)=fs::remove_dir_all(&dir){let _=fs::remove_file(marker);return Err(e.to_string());}
  used=used.saturating_sub(bytes);
 }
 Ok(used)
}
static PREFETCH_PIN:OnceLock<Mutex<Option<(String,String)>>>=OnceLock::new();
fn prefetch_pin()->&'static Mutex<Option<(String,String)>>{PREFETCH_PIN.get_or_init(||Mutex::new(None))}
#[tauri::command]
pub fn pin_media_prefetch(account:String,key:String,active:bool)->Result<(),String>{
 if !valid(&account)||!valid(&key){return Err("Invalid cache identity".into());}
 let _lock=guard().lock().map_err(|_|"Cache lock")?;
 let mut pin=prefetch_pin().lock().map_err(|_|"Cache pin")?;
 if active{*pin=Some((account,key));}else if pin.as_ref().map(|(a,k)|a==&account&&k==&key).unwrap_or(false){*pin=None;}
 Ok(())
}
fn expired(dir:&Path,days:u32)->bool{
 if days==0{return false;}
 let stamp=last_access(dir);
 stamp.elapsed().map(|d|d>=Duration::from_secs(u64::from(days)*86400)).unwrap_or(false)
}
#[tauri::command]
pub async fn remove_media_cache(app:AppHandle,account:String,kinds:Vec<String>,saved_days:Option<u32>,channel_days:Option<u32>,keys:Option<Vec<String>>)->Result<Vec<String>,String>{
 let keys=keys.unwrap_or_default();
 if keys.len()>500||keys.iter().any(|k|!valid(k))||kinds.iter().any(|k|!KINDS.contains(&k.as_str())&&k!="temporary"&&k!="offline")||saved_days.unwrap_or(0)>3650||channel_days.unwrap_or(0)>3650{return Err("Invalid cache removal".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let mut removed=Vec::new();
  // Invalidate accounting even if a later directory removal fails.
  usage().lock().map_err(|_|"Cache usage")?.remove(&account);
  for (key,dir) in entries(&app,&account)?{
   let (kind,source)=meta(&dir);
   let days=match source.as_str(){"saved"=>saved_days.unwrap_or(0),"channel"=>channel_days.unwrap_or(0),_=>0};
   let pinned=dir.join("offline").is_file();
   if keys.contains(&key)||(!pinned&&(kinds.contains(&kind)||kinds.iter().any(|k|k=="temporary")||expired(&dir,days)))||(pinned&&kinds.iter().any(|k|k=="offline")){fs::remove_dir_all(&dir).map_err(|e|e.to_string())?;removed.push(key);}
  }
  Ok(removed)
 }).await.map_err(|e|e.to_string())?
}
static USED:OnceLock<Mutex<HashMap<String,u64>>>=OnceLock::new();
fn usage()->&'static Mutex<HashMap<String,u64>>{USED.get_or_init(||Mutex::new(HashMap::new()))}
/// Verify every block up to the requested checkpoint, without transferring bytes to JS.
fn contiguous_prefix(dir:&Path,total:u64,limit:u64)->u64{
 let mut offset=0;
 while offset<limit.min(total){
  let len=BLOCK.min(total-offset);
  if offset+len>limit||!fs::metadata(dir.join(format!("{}.bin",offset/BLOCK))).map(|m|m.is_file()&&m.len()==len).unwrap_or(false){break;}
  offset+=len;
 }
 offset
}
#[derive(serde::Deserialize)]
pub struct CacheCheckpoint{key:String,total:u64,limit:u64}
#[tauri::command]
pub async fn verify_media_cache(app:AppHandle,account:String,checkpoints:Vec<CacheCheckpoint>)->Result<HashMap<String,i64>,String>{
 if !valid(&account)||checkpoints.len()>500||checkpoints.iter().any(|c|!valid(&c.key)||c.total==0||c.total>BLOCK*32768||c.limit>c.total){return Err("Invalid cache checkpoints".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let base=root(&app)?.join(&account);
  let mut result=HashMap::new();for c in checkpoints{let dir=media_dir(&app,&account,&c.key)?;let n=if !dir.is_dir()&&eviction_marker(&base,&c.key).is_file(){-1}else{contiguous_prefix(&dir,c.total,c.limit) as i64};result.insert(c.key,n);}Ok(result)
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn protect_offline_media(app:AppHandle,account:String,key:String,total:u64)->Result<(),String>{
 if !valid(&account)||!valid(&key)||total==0||total>BLOCK*32768{return Err("Invalid offline media".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let dir=media_dir(&app,&account,&key)?;
  if contiguous_prefix(&dir,total,total)!=total{return Err("Offline file incomplete".into());}
  fs::write(dir.join("offline"),total.to_string()).map_err(|e|e.to_string())?;
  let target=offline_root(&app)?.join(&account).join(&key);
  if dir!=target{
   fs::create_dir_all(target.parent().ok_or("Invalid offline path")?).map_err(|e|e.to_string())?;
   fs::rename(&dir,&target).map_err(|e|e.to_string())?;
  }
  usage().lock().map_err(|_|"Cache usage")?.remove(&account);Ok(())
 }).await.map_err(|e|e.to_string())?
}
#[cfg(test)]
mod checkpoint_tests{
 use super::*;
 #[test]
 fn lru_preserves_protected_keys_and_records_eviction(){
  let base=std::env::temp_dir().join(format!("teledrive-lru-{}-{}",std::process::id(),SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos()));
  let a="a".repeat(64);let b="b".repeat(64);
  for k in [&a,&b]{fs::create_dir_all(base.join(k)).unwrap();fs::write(base.join(k).join("0.bin"),vec![0;10]).unwrap();}
  let used=evict_lru(&base,vec![(a.clone(),base.join(&a)),(b.clone(),base.join(&b))],&[b.as_str()],20,10,20).unwrap();
  assert_eq!(used,10);assert!(!base.join(&a).exists());assert!(base.join(&b).exists());assert!(eviction_marker(&base,&a).is_file());
  fs::remove_dir_all(base).unwrap();
 }
 #[test]
 fn offline_marker_prevents_automatic_eviction(){
  let base=std::env::temp_dir().join(format!("td-offline-{}-{}",std::process::id(),SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos()));
  let key="c".repeat(64);let dir=base.join(&key);
  fs::create_dir_all(&dir).unwrap();fs::write(dir.join("0.bin"),vec![0;10]).unwrap();fs::write(dir.join("offline"),b"10").unwrap();
  let used=size(&dir);
  assert_eq!(evict_lru(&base,vec![(key,dir.clone())],&[],used,10,1).unwrap(),used);
  assert!(dir.join("0.bin").is_file());fs::remove_dir_all(base).unwrap();
 }
 #[test]
 fn stops_at_missing_or_incorrect_middle_block(){
  let dir=std::env::temp_dir().join(format!("teledrive-prefix-{}-{:?}",std::process::id(),SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos()));
  fs::create_dir_all(&dir).unwrap();
  fs::write(dir.join("0.bin"),vec![0;BLOCK as usize]).unwrap();
  fs::write(dir.join("2.bin"),vec![0;13]).unwrap();
  assert_eq!(contiguous_prefix(&dir,BLOCK*2+13,BLOCK*2+13),BLOCK);
  fs::write(dir.join("1.bin"),vec![0;10]).unwrap();
  assert_eq!(contiguous_prefix(&dir,BLOCK*2+13,BLOCK*2+13),BLOCK);
  fs::write(dir.join("1.bin"),vec![0;BLOCK as usize]).unwrap();
  assert_eq!(contiguous_prefix(&dir,BLOCK*2+13,BLOCK*2+13),BLOCK*2+13);
  fs::remove_dir_all(dir).unwrap();
 }
}
/// Read an arbitrary range only when every required block exists at its exact size.
pub(crate) fn read_cached_range(app:&AppHandle,account:&str,key:&str,total:u64,offset:u64,length:u64)->Option<Vec<u8>>{
 let _lock=guard().lock().ok()?;
 if length==0||length>BLOCK||offset.checked_add(length)?>total{return None;}
 let mut result=Vec::with_capacity(length as usize);
 let mut at=offset;
 while at<offset+length{
  let index=at/BLOCK;
  let start=index*BLOCK;
  let expected=BLOCK.min(total-start);
  let path=entry(app,account,key,index).ok()?;
  if fs::metadata(&path).ok()?.len()!=expected{return None;}
  let bytes=fs::read(&path).ok()?;
  if bytes.len() as u64!=expected{return None;}
  let within=(at-start) as usize;
  let take=(offset+length-at).min(expected-(at-start)) as usize;
  result.extend_from_slice(&bytes[within..within+take]);at+=take as u64;
  if let Some(dir)=path.parent(){touch(dir);}
 }
 Some(result)
}
fn read_block(app:&AppHandle,account:&str,key:&str,index:u64,expected:u64)->Result<Vec<u8>,String>{
 let _lock=guard().lock().map_err(|_|"Cache lock")?;
 if expected==0||expected>BLOCK{return Err("Invalid length".into());}
 let p=entry(app,account,key,index)?;
 let data=if fs::metadata(&p).map(|m|m.len()==expected).unwrap_or(false){fs::read(&p).unwrap_or_default()}else{Vec::new()};
 if data.len() as u64==expected{if let Some(dir)=p.parent(){touch(dir);}Ok(data)}else{Ok(Vec::new())}
}
#[tauri::command]
pub async fn read_media_cache(app:AppHandle,account:String,key:String,index:u64,expected:u64)->Result<Response,String>{
 tauri::async_runtime::spawn_blocking(move||read_block(&app,&account,&key,index,expected).map(Response::new)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn read_media_cache_bytes(app:AppHandle,account:String,key:String,index:u64,expected:u64)->Result<Vec<u8>,String>{
 tauri::async_runtime::spawn_blocking(move||read_block(&app,&account,&key,index,expected)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub fn write_media_cache(app:AppHandle,request:Request<'_>)->Result<bool,String>{
 let h=|k:&str|request.headers().get(k).and_then(|v|v.to_str().ok()).unwrap_or("").to_string();
 let account=h("x-cache-account");let key=h("x-cache-key");
 let kind=h("x-cache-kind");let source=h("x-cache-source");
 let index=h("x-cache-index").parse::<u64>().map_err(|_|"Invalid index")?;
 let budget=h("x-cache-budget").parse::<u64>().unwrap_or(16*1024*1024*1024).min(MAX);
 let data=match request.body(){InvokeBody::Raw(b) if !b.is_empty()&&b.len() as u64<=BLOCK=>b.clone(),_=>return Err("Invalid media bytes".into())};
 write_block(&app,account,key,index,budget,kind,source,data)
}
#[tauri::command]
pub async fn write_media_cache_bytes(app:AppHandle,account:String,key:String,index:u64,budget:u64,kind:String,source:String,data:Vec<u8>)->Result<bool,String>{
 tauri::async_runtime::spawn_blocking(move||write_block(&app,account,key,index,budget.min(MAX),kind,source,data)).await.map_err(|e|e.to_string())?
}
fn write_block(app:&AppHandle,account:String,key:String,index:u64,budget:u64,kind:String,source:String,data:Vec<u8>)->Result<bool,String>{
 if data.is_empty()||data.len() as u64>BLOCK{return Err("Invalid media bytes".into());}
 {
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let p=entry(&app,&account,&key,index)?;
  let old=fs::metadata(&p).map(|m|m.len()).unwrap_or(0);
  if old==data.len() as u64{if let Some(dir)=p.parent(){mark(dir,&kind,&source);touch(dir);}let _=fs::remove_file(eviction_marker(&root(&app)?.join(&account),&key));return Ok(true);}
  let mut u=usage().lock().map_err(|_|"Cache usage")?;
  let account_dir=root(&app)?.join(&account);
  let mut used=*u.entry(account.clone()).or_insert_with(||size(&account_dir).saturating_add(offline_root(&app).map(|r|size(&r.join(&account))).unwrap_or(0)));
  if used.saturating_sub(old).saturating_add(data.len() as u64)>budget{
   used=size(&account_dir).saturating_add(size(&offline_root(&app)?.join(&account)));u.insert(account.clone(),used);
   let needed=(data.len() as u64).saturating_sub(old);
   let playback=crate::media_stream::active_cache_key(&account);
   let prefetch=prefetch_pin().lock().map_err(|_|"Cache pin")?.as_ref().filter(|(a,_)|a==&account).map(|(_,k)|k.clone());
   let mut protected=vec![key.as_str()];
   if let Some(k)=playback.as_deref(){protected.push(k);}
   if let Some(k)=prefetch.as_deref(){protected.push(k);}
   u.remove(&account);
   used=evict_lru(&account_dir,entries(&app,&account)?,&protected,used,needed,budget)?;
   u.insert(account.clone(),used);
   if used.saturating_sub(old).saturating_add(data.len() as u64)>budget{return Ok(false);}
  }
  fs::create_dir_all(p.parent().ok_or("Invalid cache path")?).map_err(|e|e.to_string())?;
  let temp=p.with_extension("part");
  if let Err(e)=fs::write(&temp,&data).and_then(|_|fs::rename(&temp,&p)){let _=fs::remove_file(temp);return Err(e.to_string());}
  if let Some(dir)=p.parent(){mark(dir,&kind,&source);touch(dir);}
  let _=fs::remove_file(eviction_marker(&account_dir,&key));
  u.insert(account,used.saturating_sub(old).saturating_add(data.len() as u64));Ok(true)
 }
}
#[tauri::command]
pub async fn media_cache_size(app:AppHandle,account:String)->Result<u64,String>{
 if !valid(&account){return Err("Invalid account".into());}
 tauri::async_runtime::spawn_blocking(move||Ok(size(&root(&app)?.join(&account)).saturating_add(size(&offline_root(&app)?.join(&account))))).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn clear_media_cache(app:AppHandle,account:String)->Result<(),String>{
 if !valid(&account){return Err("Invalid account".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  for (_,dir) in entries(&app,&account)?{if !dir.join("offline").is_file(){fs::remove_dir_all(dir).map_err(|e|e.to_string())?;}}
  usage().lock().map_err(|_|"Cache usage")?.remove(&account);Ok(())
 }).await.map_err(|e|e.to_string())?
}

fn thumb_dir(app:&AppHandle,account:&str)->Result<PathBuf,String>{
 if !valid(account){return Err("Invalid thumbnail account".into());}
 Ok(app.path().app_cache_dir().map_err(|e|e.to_string())?.join("telegram_thumbnails_v1").join(account))
}
#[tauri::command]
pub async fn thumbnail_cache_size(app:AppHandle,account:String)->Result<u64,String>{
 let dir=thumb_dir(&app,&account)?;tauri::async_runtime::spawn_blocking(move||Ok(size(&dir))).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn read_thumbnail_cache(app:AppHandle,account:String,key:String)->Result<Vec<u8>,String>{
 if !valid(&key){return Err("Invalid thumbnail key".into());}
 let path=thumb_dir(&app,&account)?.join(key);
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  if fs::metadata(&path).map(|m|m.len()<=BLOCK&&m.is_file()).unwrap_or(false){Ok(fs::read(path).unwrap_or_default())}else{Ok(vec![])}
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn write_thumbnail_cache(app:AppHandle,account:String,key:String,data:Vec<u8>,budget:u64)->Result<(),String>{
 if !valid(&key)||data.len()<2||data.len() as u64>BLOCK||data[..2]!=[255,216]||![100,250,500,1024].contains(&(budget/(1024*1024)))||budget%(1024*1024)!=0{return Err("Invalid thumbnail".into());}
 let dir=thumb_dir(&app,&account)?;
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
  let path=dir.join(&key);let mut used=size(&dir).saturating_sub(fs::metadata(&path).map(|m|m.len()).unwrap_or(0));
  let mut rows:Vec<_>=fs::read_dir(&dir).map_err(|e|e.to_string())?.flatten().filter(|r|r.path()!=path&&r.file_type().map(|t|t.is_file()).unwrap_or(false)).collect();
  rows.sort_by_key(|r|r.metadata().and_then(|m|m.modified()).unwrap_or(SystemTime::UNIX_EPOCH));
  for r in rows{if used.saturating_add(data.len() as u64)<=budget{break;}let len=r.metadata().map(|m|m.len()).unwrap_or(0);fs::remove_file(r.path()).map_err(|e|e.to_string())?;used=used.saturating_sub(len);}
  if used.saturating_add(data.len() as u64)>budget{return Err("Thumbnail budget exceeded".into());}
  let tmp=path.with_extension("part");fs::write(&tmp,data).and_then(|_|fs::rename(&tmp,&path)).map_err(|e|e.to_string())
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn clear_thumbnail_cache(app:AppHandle,account:String)->Result<(),String>{
 let dir=thumb_dir(&app,&account)?;
 tauri::async_runtime::spawn_blocking(move||{let _lock=guard().lock().map_err(|_|"Cache lock")?;if dir.exists(){fs::remove_dir_all(dir).map_err(|e|e.to_string())?;}Ok(())}).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn trim_thumbnail_cache(app:AppHandle,account:String,budget:u64)->Result<(),String>{
 if ![100,250,500,1024].contains(&(budget/(1024*1024)))||budget%(1024*1024)!=0{return Err("Invalid thumbnail budget".into());}
 let dir=thumb_dir(&app,&account)?;
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  if !dir.exists(){return Ok(());}
  let mut used=size(&dir);let mut rows:Vec<_>=fs::read_dir(&dir).map_err(|e|e.to_string())?.flatten().filter(|r|r.file_type().map(|t|t.is_file()).unwrap_or(false)).collect();
  rows.sort_by_key(|r|r.metadata().and_then(|m|m.modified()).unwrap_or(SystemTime::UNIX_EPOCH));
  for r in rows{if used<=budget{break;}let len=r.metadata().map(|m|m.len()).unwrap_or(0);fs::remove_file(r.path()).map_err(|e|e.to_string())?;used=used.saturating_sub(len);}
  Ok(())
 }).await.map_err(|e|e.to_string())?
}
