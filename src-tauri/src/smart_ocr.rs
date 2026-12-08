#[tauri::command]
pub async fn recognize_image_text(image_b64: String) -> Result<String,String> {
    if image_b64.is_empty() || image_b64.len() > 11_184_812 || !image_b64.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=') {
        return Err("Invalid or oversized OCR image".into());
    }
    #[cfg(target_os="ios")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            use std::ffi::{CStr,CString,c_char};
            extern "C" {
                fn teledrive_recognize_image_text(image:*const c_char)->*mut c_char;
                fn teledrive_free_ocr_text(text:*mut c_char);
            }
            let input=CString::new(image_b64).map_err(|_|"Invalid image")?;
            let result=unsafe{teledrive_recognize_image_text(input.as_ptr())};
            if result.is_null(){return Err("OCR failed or unsupported image".into());}
            let text=unsafe{let s=CStr::from_ptr(result).to_string_lossy().into_owned();teledrive_free_ocr_text(result);s};
            Ok(text)
        }).await.map_err(|e|e.to_string())?
    }
    #[cfg(not(target_os="ios"))]
    { let _=image_b64; Err("OCR is only available on iOS".into()) }
}
