#[cfg(target_os="ios")]
extern "C" { fn teledrive_prefetch_background(action:i32)->bool; fn teledrive_prefetch_continued(action:i32,done:i64,total:i64)->bool; }

#[tauri::command]
pub async fn media_background_task(action:String,done:Option<i64>,total:Option<i64>)->Result<bool,String>{
 let long=match action.as_str(){"longEnd"=>Some(0),"longBegin"=>Some(1),"longStatus"=>Some(2),"longProgress"=>Some(3),"longComplete"=>Some(4),_=>None};
 if let Some(value)=long{
  #[cfg(target_os="ios")]
  {return tauri::async_runtime::spawn_blocking(move||unsafe{teledrive_prefetch_continued(value,done.unwrap_or(0),total.unwrap_or(0))}).await.map_err(|e|e.to_string());}
  #[cfg(not(target_os="ios"))]
  {let _=(value,done,total);return Ok(false);}
 }
 let value=match action.as_str(){"end"=>0,"begin"=>1,"status"=>2,_=>return Err("Invalid background task action".into())};
 #[cfg(target_os="ios")]
 {tauri::async_runtime::spawn_blocking(move||unsafe{teledrive_prefetch_background(value)}).await.map_err(|e|e.to_string())}
 #[cfg(not(target_os="ios"))]
 {let _=value;Ok(false)}
}
