use serde_json::Value;

#[cfg(target_os="ios")]
mod native {
 use std::{ffi::{CStr,CString,c_char},path::{Path,PathBuf},sync::{Mutex,OnceLock}};
 use serde_json::Value;
 extern "C" {
  fn teledrive_ios_backup(json:*const c_char,cache:*const c_char)->*mut c_char;
  fn teledrive_ios_backup_free(p:*mut c_char);
 }
 static ROOTS:OnceLock<Mutex<Vec<PathBuf>>>=OnceLock::new();
 fn roots()->&'static Mutex<Vec<PathBuf>>{ROOTS.get_or_init(||Mutex::new(Vec::new()))}
 pub fn allowed(path:&Path)->bool {
  if path.components().any(|c|matches!(c,std::path::Component::ParentDir)){return false;}
  roots().lock().map(|r|r.iter().any(|p|p==path)).unwrap_or(false)
 }
 pub fn call(req:Value,cache:PathBuf)->Result<Value,String>{
  let op=req["op"].as_str().ok_or("Missing backup operation")?;
  let account=req["account"].as_str().ok_or("Missing backup account")?;
  if account.len()!=64||!account.bytes().all(|c|c.is_ascii_hexdigit()&&!c.is_ascii_uppercase()){return Err("Invalid account".into());}
  if !["pick","permission","begin","end","inventory","export","exportFolder","forget","release"].contains(&op){return Err("Unknown backup operation".into());}
  if op=="release"{
   let path=PathBuf::from(req["path"].as_str().ok_or("Missing staged path")?);
   let dir=cache.join("ios_backup_stage_v1");
   if path.parent()!=Some(dir.as_path())||!path.file_name().and_then(|x|x.to_str()).map(|s|s.len()==36&&s.bytes().all(|b|b.is_ascii_hexdigit()||b==b'-')).unwrap_or(false){return Err("Invalid staged file".into());}
   if path.exists(){std::fs::remove_file(path).map_err(|e|e.to_string())?;}return Ok(serde_json::json!({"ok":true}));
  }
  let paths=if op=="begin" {
   let p=req["paths"].as_array().ok_or("Missing source folders")?;
   if p.is_empty()||p.len()>7{return Err("Invalid source count".into());}
   let mut real=Vec::new();
   for v in p {
    let raw=v.as_str().ok_or("Invalid source")?;
    if raw=="/__td_ios_photos__/Photos"||raw=="/__td_ios_photos__/Videos"{continue;}
    let path=PathBuf::from(raw);
    if !path.is_absolute()||path.components().any(|x|matches!(x,std::path::Component::ParentDir)){return Err("Invalid source path".into());}
    real.push(path);
   }
   if real.len()>5{return Err("Too many source folders".into());}
   roots().lock().map_err(|_|"Backup scope lock")?.clear();
   real
  }else{Vec::new()};
  if ["export","exportFolder","forget"].contains(&op)&&req["path"].as_str().filter(|s|!s.is_empty()).is_none(){return Err("Missing resource path".into());}
  if op=="exportFolder"&&(req["size"].as_u64().is_none()||req["mtimeMs"].as_i64().is_none()){return Err("Invalid source metadata".into());}
  let raw=CString::new(req.to_string()).map_err(|_|"Invalid request")?;
  let cache=CString::new(cache.to_string_lossy().as_bytes()).map_err(|_|"Invalid cache path")?;
  let p=unsafe{teledrive_ios_backup(raw.as_ptr(),cache.as_ptr())};
  if p.is_null(){return Err("Native backup returned no response".into());}
  let result=unsafe{let s=CStr::from_ptr(p).to_string_lossy().into_owned();teledrive_ios_backup_free(p);s};
  let value:Value=serde_json::from_str(&result).map_err(|e|e.to_string())?;
  if let Some(error)=value["error"].as_str(){return Err(error.to_string());}
  if op=="begin"{*roots().lock().map_err(|_|"Backup scope lock")?=paths;}
  if op=="end"{roots().lock().map_err(|_|"Backup scope lock")?.clear();}
  Ok(value)
 }
}
#[cfg(target_os="ios")]
pub fn allows_folder(path:&std::path::Path)->bool{native::allowed(path)}

#[tauri::command]
pub async fn ios_backup_action(app:tauri::AppHandle,request:Value)->Result<Value,String>{
 #[cfg(target_os="ios")]{
  use tauri::Manager;
  let cache=app.path().app_cache_dir().map_err(|e|e.to_string())?;
  tauri::async_runtime::spawn_blocking(move||native::call(request,cache)).await.map_err(|e|e.to_string())?
 }
 #[cfg(not(target_os="ios"))]{let _=(app,request);Err("iOS backup source is unavailable on this platform".into())}
}
