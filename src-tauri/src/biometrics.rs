use serde::Serialize;

#[derive(Serialize)]
pub struct BiometricInfo {
    pub available: bool,
    pub biometry_type: String, // "touch_id", "face_id", "optic_id", "system_password", "none"
}

#[cfg(target_os = "ios")]
extern "C" {
    fn teledrive_can_authenticate_biometrics(out_biometry_type: *mut i32) -> bool;
    fn teledrive_authenticate_device_owner(reason_utf8: *const std::os::raw::c_char, biometrics_only: bool, passcode_only: bool) -> bool;
}

#[tauri::command]
pub async fn check_biometrics_available() -> Result<BiometricInfo, String> {
    #[cfg(target_os = "ios")]
    {
        let mut biometry_type_code: i32 = 0;
        let available = unsafe { teledrive_can_authenticate_biometrics(&mut biometry_type_code) };
        let biometry_type = match biometry_type_code {
            1 => "touch_id",
            2 => "face_id",
            4 => "optic_id",
            _ => {
                if available {
                    "system_password"
                } else {
                    "none"
                }
            }
        };
        Ok(BiometricInfo {
            available,
            biometry_type: biometry_type.to_string(),
        })
    }

    #[cfg(not(target_os = "ios"))]
    {
        Ok(BiometricInfo {
            available: false,
            biometry_type: "none".to_string(),
        })
    }
}

#[tauri::command]
pub async fn authenticate_device_owner(reason: Option<String>, biometrics_only: Option<bool>, passcode_only: Option<bool>) -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        let reason_str = reason.unwrap_or_else(|| "Unlock TeleDrive".to_string());
        let c_reason = std::ffi::CString::new(reason_str)
            .map_err(|e| format!("Invalid UTF-8 in reason: {e}"))?;

        let success = tauri::async_runtime::spawn_blocking(move || {
            unsafe { teledrive_authenticate_device_owner(c_reason.as_ptr(), biometrics_only.unwrap_or(false), passcode_only.unwrap_or(false)) }
        })
        .await
        .map_err(|e| format!("Task join error: {e}"))?;

        Ok(success)
    }

    #[cfg(not(target_os = "ios"))]
    {
        let _ = (reason, biometrics_only, passcode_only);
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_biometrics_returns_valid_info() {
        let info = tauri::async_runtime::block_on(check_biometrics_available())
            .expect("query succeeds");
        #[cfg(target_os = "ios")]
        {
            assert!(matches!(
                info.biometry_type.as_str(),
                "touch_id" | "face_id" | "optic_id" | "system_password" | "none"
            ));
        }
        #[cfg(not(target_os = "ios"))]
        {
            assert_eq!(info.biometry_type, "none");
        }
    }
}


#[cfg(target_os="ios")]
extern "C" {
 fn teledrive_recovery_record(op:*const std::os::raw::c_char,key:*const std::os::raw::c_char,value:*const std::os::raw::c_char)->*mut std::os::raw::c_char;
 fn teledrive_recovery_free(p:*mut std::os::raw::c_char);
 fn teledrive_recovery_monotonic_ms()->f64;
 fn teledrive_notify_recovery(vietnamese:bool);
}
#[tauri::command]
pub async fn recovery_keychain(op:String,key:String,value:Option<String>)->Result<serde_json::Value,String>{
 #[cfg(target_os="ios")]{
  if !["get","set","delete"].contains(&op.as_str())||key.len()!=64||!key.bytes().all(|b|b.is_ascii_hexdigit())||value.as_ref().map_or(false,|v|v.len()>8192){return Err("Invalid recovery record".into());}
  tauri::async_runtime::spawn_blocking(move||{
   use std::ffi::{CString,CStr};
   let op=CString::new(op).map_err(|e|e.to_string())?;
   let key=CString::new(key).map_err(|e|e.to_string())?;
   let val=value.map(CString::new).transpose().map_err(|e|e.to_string())?;
   let ptr=unsafe{teledrive_recovery_record(op.as_ptr(),key.as_ptr(),val.as_ref().map_or(std::ptr::null(),|v|v.as_ptr()))};
   if ptr.is_null(){return Err("Recovery Keychain unavailable".into());}
   let result=unsafe{let s=CStr::from_ptr(ptr).to_string_lossy().into_owned();teledrive_recovery_free(ptr);s};
   serde_json::from_str(&result).map_err(|e|e.to_string())
  }).await.map_err(|e|e.to_string())?
 }
 #[cfg(not(target_os="ios"))]{let _=(op,key,value);Err("Secure recovery storage unavailable".into())}
}
#[tauri::command]
pub fn recovery_monotonic_ms()->Result<f64,String>{
 #[cfg(target_os="ios")]{Ok(unsafe{teledrive_recovery_monotonic_ms()})}
 #[cfg(not(target_os="ios"))]{Err("Native clock unavailable".into())}
}
#[tauri::command]
pub fn notify_recovery_requested(vietnamese:bool){
 #[cfg(target_os="ios")]{unsafe{teledrive_notify_recovery(vietnamese);}}
 #[cfg(not(target_os="ios"))]{let _=vietnamese;}
}
