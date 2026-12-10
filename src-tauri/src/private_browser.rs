use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Step {
    Wait { seconds: u32 },
    Scroll { pixels: i32 },
    Click { selector: String },
}

fn validate(url: &str, steps: &[Step]) -> Result<(), String> {
    if !url.starts_with("https://") || url.len() > 2048 || url.chars().any(char::is_whitespace) {
        return Err("A valid HTTPS URL is required".into());
    }
    if steps.len() > 20 { return Err("At most 20 steps".into()); }
    let mut total = 0u32;
    for step in steps {
        match step {
            Step::Wait { seconds } if (1..=120).contains(seconds) => total += seconds,
            Step::Scroll { pixels } if *pixels != 0 && (-4000..=4000).contains(pixels) => (),
            Step::Click { selector } if !selector.trim().is_empty() && selector.len() <= 250 && !selector.chars().any(char::is_control) => (),
            _ => return Err("Invalid automation step".into()),
        }
    }
    if total > 600 { return Err("Total wait exceeds ten minutes".into()); }
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct BrowserRegion { x: f64, y: f64, width: f64, height: f64 }
impl BrowserRegion {
    fn valid(&self) -> bool {
        [self.x,self.y,self.width,self.height].iter().all(|v| v.is_finite() && *v >= 0.0 && *v <= 1.0)
        && self.width > 0.0 && self.height > 0.0 && self.x+self.width <= 1.000001 && self.y+self.height <= 1.000001
    }
}
#[tauri::command]
pub async fn open_private_browser(url: String, steps: serde_json::Value, vietnamese: bool, account: String, region: BrowserRegion) -> Result<(), String> {
    let steps: Vec<Step> = serde_json::from_value(steps).map_err(|_| "Invalid recipe")?;
    validate(&url, &steps)?;
    if !region.valid() { return Err("Invalid browser region".into()); }
    if account.is_empty() || account.len() > 128 { return Err("Invalid browser account".into()); }
    #[cfg(target_os = "ios")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            use std::ffi::{CString, c_char};
            use sha2::{Digest, Sha256};
            let scope = CString::new(format!("{:x}", Sha256::digest(format!("teledrive-browser-v1:{}", account).as_bytes()))).map_err(|_| "Invalid scope")?;
            extern "C" {
                fn td_open_private_browser(url: *const c_char, recipe: *const c_char, vi: bool, scope: *const c_char, x:f64,y:f64,width:f64,height:f64) -> i32;
            }
            let url = CString::new(url).map_err(|_| "Invalid URL")?;
            let recipe = CString::new(serde_json::to_string(&steps).map_err(|_| "Invalid recipe")?).map_err(|_| "Invalid recipe")?;
            if unsafe { td_open_private_browser(url.as_ptr(), recipe.as_ptr(), vietnamese, scope.as_ptr(),region.x,region.y,region.width,region.height) } == 1 {
                Ok(())
            } else { Err("Browser unavailable or invalid URL".into()) }
        }).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "ios"))]
    { let _ = vietnamese; Err("Private browser is currently iOS-only".into()) }
}

#[tauri::command]
pub async fn hide_private_browser() -> Result<(), String> {
    #[cfg(target_os = "ios")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            extern "C" { fn td_hide_private_browser(); }
            unsafe { td_hide_private_browser(); }
        }).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn close_private_browser() -> Result<(), String> {
    #[cfg(target_os = "ios")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            extern "C" { fn td_close_private_browser(); }
            unsafe { td_close_private_browser(); }
        }).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn region_limits() {
        assert!(BrowserRegion{x:0.0,y:0.1,width:1.0,height:0.7}.valid());
        assert!(!BrowserRegion{x:0.0,y:0.5,width:1.0,height:0.8}.valid());
        assert!(!BrowserRegion{x:f64::NAN,y:0.0,width:1.0,height:1.0}.valid());
    }
    #[test]
    fn recipe_limits() {
        assert!(validate("https://example.com", &[Step::Wait{seconds:90}, Step::Scroll{pixels:-300}]).is_ok());
        assert!(validate("http://example.com", &[]).is_err());
        assert!(validate("https://example.com", &[Step::Wait{seconds:121}]).is_err());
        assert!(validate("https://example.com", &[Step::Click{selector:String::new()}]).is_err());
        assert!(validate("https://example.com", &[Step::Scroll{pixels:0}]).is_err());
        assert!(validate("https://example.com", &(0..6).map(|_|Step::Wait{seconds:120}).collect::<Vec<_>>()).is_err());
    }
}
