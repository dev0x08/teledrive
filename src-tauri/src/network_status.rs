#[cfg(target_os="ios")]
extern "C" { fn teledrive_network_status()->i32; }
#[tauri::command]
pub fn media_network_status()->&'static str {
 #[cfg(target_os="ios")]
 { match unsafe { teledrive_network_status() } {1=>"offline",2=>"wifi",3=>"cellular",4=>"constrained",_=>"unknown"} }
 #[cfg(not(target_os="ios"))]
 { "unknown" }
}
