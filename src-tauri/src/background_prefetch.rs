#[cfg(target_os="ios")]
extern "C" { fn teledrive_prefetch_background(action:i32)->bool; }

#[tauri::command]
pub async fn media_background_task(action:String)->Result<bool,String>{
 let value=match action.as_str(){"end"=>0,"begin"=>1,"status"=>2,_=>return Err("Invalid background task action".into())};
 #[cfg(target_os="ios")]
 {tauri::async_runtime::spawn_blocking(move||unsafe{teledrive_prefetch_background(value)}).await.map_err(|e|e.to_string())}
 #[cfg(not(target_os="ios"))]
 {let _=value;Ok(false)}
}
