//! Single-session loopback HTTP byte-range bridge. Telegram credentials remain in the webview.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, AtomicU64, Ordering}};
use std::time::Duration;
use tauri::{AppHandle,ipc::{Channel, InvokeBody, Request}};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::{TcpListener,TcpStream}, sync::{oneshot,Semaphore}, time::timeout};

const CHUNK:u64=512*1024;
static SESSION:OnceLock<Mutex<Option<Arc<Session>>>>=OnceLock::new();
static NEXT:AtomicU64=AtomicU64::new(1);
fn slot()->&'static Mutex<Option<Arc<Session>>>{SESSION.get_or_init(||Mutex::new(None))}
#[derive(Clone,serde::Serialize)]
#[serde(rename_all="camelCase")]
pub struct PartRequest{request_id:String,offset:u64,length:u64}
struct Session{
 token:String,port:u16,size:u64,mime:String,closed:AtomicBool,
 pending:Mutex<HashMap<String,oneshot::Sender<Vec<u8>>>>,
 channel:Channel<PartRequest>, limit:Semaphore,
 app:AppHandle, cache:Option<(String,String)>,
}
fn close(s:&Session){s.closed.store(true,Ordering::Release);if let Ok(mut p)=s.pending.lock(){p.clear();}}
fn range(value:Option<&str>,size:u64)->Option<(u64,u64,bool)>{
 if size==0{return None;}
 let Some(v)=value else{return Some((0,size-1,false));};
 let r=v.strip_prefix("bytes=")?;
 if r.contains(','){return None;}
 let (a,b)=r.split_once('-')?;
 if a.is_empty(){let n=b.parse::<u64>().ok()?;if n==0{return None;}return Some((size.saturating_sub(n),size-1,true));}
 let start=a.parse::<u64>().ok()?;
 let end=if b.is_empty(){size-1}else{b.parse::<u64>().ok()?.min(size-1)};
 if start>=size||end<start{return None;}
 Some((start,end,true))
}
async fn response(socket:&mut TcpStream,header:String)->Result<(),String>{
 timeout(Duration::from_secs(20),socket.write_all(header.as_bytes())).await.map_err(|_|"HTTP write timeout".to_string())?.map_err(|e|e.to_string())
}
async fn handle(mut socket:TcpStream,s:Arc<Session>)->Result<(),String>{
 let _permit=s.limit.try_acquire().map_err(|_|"Too many media requests".to_string())?;
 let mut header=Vec::new();let mut buf=[0u8;1024];
 while !header.windows(4).any(|w|w==b"\r\n\r\n"){
  if s.closed.load(Ordering::Acquire)||header.len()>8192{return Err("Invalid request".into());}
  let n=timeout(Duration::from_secs(10),socket.read(&mut buf)).await.map_err(|_|"Read timeout".to_string())?.map_err(|e|e.to_string())?;
  if n==0{return Ok(());}header.extend_from_slice(&buf[..n]);
 }
 let text=std::str::from_utf8(&header).map_err(|_|"Invalid request".to_string())?;
 let mut lines=text.split("\r\n");
 let first=lines.next().unwrap_or("");let mut words=first.split_whitespace();
 let method=words.next().unwrap_or("");let path=words.next().unwrap_or("");
 if path!=format!("/media/{}",s.token)||s.closed.load(Ordering::Acquire){
  return response(&mut socket,"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()).await;
 }
 if method!="GET"&&method!="HEAD"{return response(&mut socket,"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()).await;}
 let r=lines.find_map(|l|{let (k,v)=l.split_once(':')?;if k.eq_ignore_ascii_case("range"){Some(v.trim())}else{None}});
 let Some((start,end,partial))=range(r,s.size) else{
  return response(&mut socket,format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",s.size)).await;
 };
 let content_range=if partial{format!("Content-Range: bytes {}-{}/{}\r\n",start,end,s.size)}else{String::new()};
 response(&mut socket,format!("HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\n{}Accept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",if partial{"206 Partial Content"}else{"200 OK"},s.mime,end-start+1,content_range)).await?;
 if method=="HEAD"{return Ok(());}
 let mut offset=start;
 while offset<=end&&!s.closed.load(Ordering::Acquire){
  let length=CHUNK.min(end-offset+1);
  // A cache hit never needs a WebView callback (important during iOS background audio).
  if let Some((account,key))=&s.cache{
   let (app,account,key,total)=(s.app.clone(),account.clone(),key.clone(),s.size);
   let hit=tauri::async_runtime::spawn_blocking(move||crate::media_cache::read_cached_range(&app,&account,&key,total,offset,length)).await.ok().flatten();
   if s.closed.load(Ordering::Acquire){return Ok(());}
   if let Some(data)=hit{
    timeout(Duration::from_secs(20),socket.write_all(&data)).await.map_err(|_|"Media write timeout".to_string())?.map_err(|e|e.to_string())?;
    offset+=length;continue;
   }
  }
  let id=NEXT.fetch_add(1,Ordering::Relaxed).to_string();let (tx,rx)=oneshot::channel();
  {let mut p=s.pending.lock().map_err(|_|"Media lock".to_string())?;if s.closed.load(Ordering::Acquire){return Ok(());}p.insert(id.clone(),tx);}
  let sent=s.channel.send(PartRequest{request_id:id.clone(),offset,length});
  let part=if sent.is_ok(){timeout(Duration::from_secs(45),rx).await.ok().and_then(Result::ok)}else{None};
  if let Ok(mut p)=s.pending.lock(){p.remove(&id);}
  let data=part.ok_or_else(||"Media part unavailable".to_string())?;
  if data.len() as u64!=length||s.closed.load(Ordering::Acquire){return Err("Incomplete media part".into());}
  timeout(Duration::from_secs(20),socket.write_all(&data)).await.map_err(|_|"Media write timeout".to_string())?.map_err(|e|e.to_string())?;
  offset+=length;
 }
 Ok(())
}
#[tauri::command]
pub async fn start_media_stream(app:AppHandle,token:String,size:u64,mime:String,on_part:Channel<PartRequest>,cache_account:Option<String>,cache_key:Option<String>)->Result<String,String>{
 if token.len()!=64||!token.bytes().all(|b|b.is_ascii_hexdigit())||size==0||size>16*1024*1024*1024||!mime.starts_with("audio/")&&!mime.starts_with("video/")||mime.len()>100||!mime.bytes().all(|b|b.is_ascii_alphanumeric()||b"/-+.".contains(&b)){return Err("Invalid media session".into());}
 let cache=match (cache_account,cache_key){
  (Some(a),Some(k)) if crate::media_cache::valid(&a)&&crate::media_cache::valid(&k)=>Some((a,k)),
  (None,None)=>None,
  _=>return Err("Invalid media cache identity".into())
 };
 let listener=TcpListener::bind(("127.0.0.1",0)).await.map_err(|e|e.to_string())?;
 let port=listener.local_addr().map_err(|e|e.to_string())?.port();
 let s=Arc::new(Session{token:token.clone(),port,size,mime,closed:AtomicBool::new(false),pending:Mutex::new(HashMap::new()),channel:on_part,limit:Semaphore::new(4),app,cache});
 {let mut current=slot().lock().map_err(|_|"Media lock".to_string())?;if let Some(old)=current.replace(s.clone()){close(&old);}}
 tauri::async_runtime::spawn(async move{
  while !s.closed.load(Ordering::Acquire){
   if let Ok(Ok((socket,_)))=timeout(Duration::from_millis(500),listener.accept()).await{
    let next=s.clone();tauri::async_runtime::spawn(async move{let _=handle(socket,next).await;});
   }
  }
 });
 Ok(format!("http://127.0.0.1:{}/media/{}",port,token))
}
pub(crate) fn active_cache_key(account:&str)->Option<String>{
 slot().lock().ok().and_then(|s|s.as_ref().filter(|s|!s.closed.load(Ordering::Acquire)).and_then(|s|s.cache.as_ref()).filter(|(a,_)|a==account).map(|(_,k)|k.clone()))
}
pub(crate) fn is_current_url(token:&str,url:&str)->bool{
 slot().lock().ok().and_then(|s|s.as_ref().map(|s|s.token==token&&!s.closed.load(Ordering::Acquire)&&url==format!("http://127.0.0.1:{}/media/{}",s.port,s.token))).unwrap_or(false)
}
#[tauri::command]
pub fn stop_media_stream(token:String)->Result<(),String>{
 let mut current=slot().lock().map_err(|_|"Media lock".to_string())?;
 if current.as_ref().map(|s|s.token.as_str())==Some(token.as_str()){if let Some(s)=current.take(){close(&s);}}
 Ok(())
}
#[tauri::command]
pub fn respond_media_part(request:Request<'_>)->Result<(),String>{
 let header=|k:&str|request.headers().get(k).and_then(|v|v.to_str().ok()).unwrap_or("").to_string();
 let token=header("x-media-token");let id=header("x-media-request");
 let data=match request.body(){InvokeBody::Raw(b) if b.len()<=CHUNK as usize=>b.clone(),_=>return Err("Invalid media body".into())};
 let current=slot().lock().map_err(|_|"Media lock".to_string())?;
 if let Some(s)=current.as_ref().filter(|s|s.token==token&&!s.closed.load(Ordering::Acquire)){
  if let Some(tx)=s.pending.lock().map_err(|_|"Media lock".to_string())?.remove(&id){let _=tx.send(data);}
 }
 Ok(())
}
#[cfg(test)]
mod tests{
 use super::range;
 #[test]fn ranges(){assert_eq!(range(Some("bytes=0-1"),100),Some((0,1,true)));assert_eq!(range(Some("bytes=-10"),100),Some((90,99,true)));assert_eq!(range(Some("bytes=10-"),100),Some((10,99,true)));assert_eq!(range(Some("bytes=100-"),100),None);assert_eq!(range(Some("bytes=0-1,4-5"),100),None);}
}
