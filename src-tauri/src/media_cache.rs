//! Persistent, bounded media byte cache. Only opaque hashed identifiers are accepted.
use std::{fs,path::PathBuf,sync::{Mutex,OnceLock}};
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
fn entry(app:&AppHandle,account:&str,key:&str,index:u64)->Result<PathBuf,String>{
 if !valid(account)||!valid(key)||index>=32768{return Err("Invalid media cache key".into());}
 Ok(root(app)?.join(account).join(key).join(format!("{index}.bin")))
}
fn size(path:&std::path::Path)->u64{
 let mut total=0u64;
 if let Ok(rows)=fs::read_dir(path){for r in rows.flatten(){if let Ok(t)=r.file_type(){if t.is_dir(){total=total.saturating_add(size(&r.path()));}else if t.is_file(){total=total.saturating_add(r.metadata().map(|m|m.len()).unwrap_or(0));}}}}
 total
}
static USED:OnceLock<Mutex<Option<u64>>>=OnceLock::new();
fn usage()->&'static Mutex<Option<u64>>{USED.get_or_init(||Mutex::new(None))}
/// Read an arbitrary range only when every required block exists at its exact size.
pub(crate) fn read_cached_range(app:&AppHandle,account:&str,key:&str,total:u64,offset:u64,length:u64)->Option<Vec<u8>>{
 if length==0||length>BLOCK||offset.checked_add(length)?>total{return None;}
 let mut result=Vec::with_capacity(length as usize);
 let mut at=offset;
 while at<offset+length{
  let index=at/BLOCK;
  let start=index*BLOCK;
  let expected=BLOCK.min(total-start);
  let path=entry(app,account,key,index).ok()?;
  if fs::metadata(&path).ok()?.len()!=expected{return None;}
  let bytes=fs::read(path).ok()?;
  if bytes.len() as u64!=expected{return None;}
  let within=(at-start) as usize;
  let take=(offset+length-at).min(expected-(at-start)) as usize;
  result.extend_from_slice(&bytes[within..within+take]);at+=take as u64;
 }
 Some(result)
}
#[tauri::command]
pub async fn read_media_cache(app:AppHandle,account:String,key:String,index:u64,expected:u64)->Result<Response,String>{
 if expected==0||expected>BLOCK{return Err("Invalid length".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let p=entry(&app,&account,&key,index)?;
  let data=if fs::metadata(&p).map(|m|m.len()==expected).unwrap_or(false){fs::read(p).unwrap_or_default()}else{Vec::new()};
  Ok(Response::new(if data.len() as u64==expected{data}else{Vec::new()}))
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub fn write_media_cache(app:AppHandle,request:Request<'_>)->Result<bool,String>{
 let h=|k:&str|request.headers().get(k).and_then(|v|v.to_str().ok()).unwrap_or("").to_string();
 let account=h("x-cache-account");let key=h("x-cache-key");
 let index=h("x-cache-index").parse::<u64>().map_err(|_|"Invalid index")?;
 let budget=h("x-cache-budget").parse::<u64>().unwrap_or(2*1024*1024*1024).min(MAX);
 let data=match request.body(){InvokeBody::Raw(b) if !b.is_empty()&&b.len() as u64<=BLOCK=>b.clone(),_=>return Err("Invalid media bytes".into())};
 {
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let p=entry(&app,&account,&key,index)?;
  let old=fs::metadata(&p).map(|m|m.len()).unwrap_or(0);
  if old==data.len() as u64{return Ok(true);}
  let mut u=usage().lock().map_err(|_|"Cache usage")?;
  let mut used=*u.get_or_insert_with(||root(&app).map(|r|size(&r)).unwrap_or(MAX));
  if used.saturating_sub(old).saturating_add(data.len() as u64)>budget{
   used=size(&root(&app)?);*u=Some(used);
   if used.saturating_sub(old).saturating_add(data.len() as u64)>budget{return Ok(false);}
  }
  fs::create_dir_all(p.parent().ok_or("Invalid cache path")?).map_err(|e|e.to_string())?;
  let temp=p.with_extension("part");
  if let Err(e)=fs::write(&temp,&data).and_then(|_|fs::rename(&temp,&p)){let _=fs::remove_file(temp);return Err(e.to_string());}
  *u=Some(used.saturating_sub(old).saturating_add(data.len() as u64));Ok(true)
 }
}
#[tauri::command]
pub async fn media_cache_size(app:AppHandle,account:String)->Result<u64,String>{
 if !valid(&account){return Err("Invalid account".into());}
 tauri::async_runtime::spawn_blocking(move||Ok(size(&root(&app)?.join(account)))).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn clear_media_cache(app:AppHandle,account:String)->Result<(),String>{
 if !valid(&account){return Err("Invalid account".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let _lock=guard().lock().map_err(|_|"Cache lock")?;
  let p=root(&app)?.join(account);
  if p.exists(){fs::remove_dir_all(p).map_err(|e|e.to_string())?;}
  *usage().lock().map_err(|_|"Cache usage")?=None;Ok(())
 }).await.map_err(|e|e.to_string())?
}
