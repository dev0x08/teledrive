#[derive(Default, serde::Serialize)]
#[repr(C)]
pub struct AudioStatus { time:f64,duration:f64,rate:f64,volume:f64,buffered:f64,playing:bool,loading:bool,error:bool,ended:bool }
#[cfg(target_os="ios")]
extern "C" {
 fn teledrive_audio_command(token:*const std::os::raw::c_char,action:*const std::os::raw::c_char,url:*const std::os::raw::c_char,title:*const std::os::raw::c_char,value:f64,out:*mut AudioStatus)->bool;
}
#[tauri::command]
pub async fn native_audio_action(token:String,action:String,url:Option<String>,title:Option<String>,value:Option<f64>)->Result<AudioStatus,String>{
 #[cfg(target_os="ios")]
 {
  if token.len()!=64||!token.bytes().all(|b|b.is_ascii_hexdigit()){return Err("Invalid audio token".into());}
  if action=="start"&&!crate::media_stream::is_current_url(&token,url.as_deref().unwrap_or("")){return Err("Invalid audio stream".into());}
  tauri::async_runtime::spawn_blocking(move||{
   use std::ffi::CString;
   let c=|s:String|CString::new(s).map_err(|_|"Invalid audio argument".to_string());
   let token=c(token)?;let action=c(action)?;let url=c(url.unwrap_or_default())?;let title=c(title.unwrap_or_default())?;
   let mut status=AudioStatus::default();
   if unsafe{teledrive_audio_command(token.as_ptr(),action.as_ptr(),url.as_ptr(),title.as_ptr(),value.unwrap_or(0.0),&mut status)}{Ok(status)}else{Err("Native audio action failed".into())}
  }).await.map_err(|e|e.to_string())?
 }
 #[cfg(not(target_os="ios"))]
 {let _=(token,action,url,title,value);Err("Native background audio is iOS only".into())}
}
