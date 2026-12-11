//! Authenticated, browser-only HTTPS CONNECT. Never intercept TLS or log queries.
use base64::{engine::general_purpose::STANDARD,Engine};
use bytes::Bytes;
use hickory_proto::{op::{Message,MessageType,Query,ResponseCode},rr::{Name,RData,RecordType}};
use odoh_rs::{compose,decrypt_response,encrypt_query,parse,ObliviousDoHConfigs,ObliviousDoHConfigContents,ObliviousDoHMessage,ObliviousDoHMessagePlaintext};
use std::{net::{IpAddr,SocketAddr},sync::{Arc,Mutex},time::{Duration,Instant}};
use tokio::{io::{AsyncReadExt,AsyncWriteExt},net::{TcpListener,TcpStream},sync::{oneshot,Semaphore},time::timeout};
type Result<T> = std::result::Result<T,()>;
const DOH:&str="https://cloudflare-dns.com/dns-query";
const CONFIG:&str="https://odoh.cloudflare-dns.com/.well-known/odohconfigs";
const RELAY:&str="https://odoh-relay.numa.rs/relay?targethost=odoh.cloudflare-dns.com&targetpath=%2Fdns-query";
const DNS:&str="application/dns-message";
const ODOH:&str="application/oblivious-dns-message";
static SERVER:Mutex<Option<oneshot::Sender<()>>>=Mutex::new(None);
struct Resolver {
    client:reqwest::Client,
    oblivious:bool,
    config:tokio::sync::Mutex<Option<(Instant,ObliviousDoHConfigContents)>>,
}
impl Resolver {
    fn new(oblivious:bool)->Result<Self>{
        let client=reqwest::Client::builder().no_proxy()
            .redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(10))
            .resolve("cloudflare-dns.com",SocketAddr::from(([1,1,1,1],443)))
            .build().map_err(|_|())?;
        Ok(Self{client,oblivious,config:tokio::sync::Mutex::new(None)})
    }
    async fn body(mut r:reqwest::Response,mime:Option<&str>)->Result<Bytes>{
        if !r.status().is_success()||r.content_length().unwrap_or(0)>65535{return Err(())}
        if let Some(m)=mime{
            let actual=r.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v|v.to_str().ok()).unwrap_or("");
            if !actual.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case(m){return Err(())}
        }
        let mut out=Vec::new();
        while let Some(c)=r.chunk().await.map_err(|_|())?{
            if out.len()+c.len()>65535{return Err(())}
            out.extend_from_slice(&c);
        }
        Ok(Bytes::from(out))
    }
    async fn config(&self)->Result<ObliviousDoHConfigContents>{
        let mut cache=self.config.lock().await;
        if let Some((t,c))=cache.as_ref(){if t.elapsed()<Duration::from_secs(300){return Ok(c.clone())}}
        let mut b=Self::body(self.client.get(CONFIG).send().await.map_err(|_|())?,None).await?;
        let configs:ObliviousDoHConfigs=parse(&mut b).map_err(|_|())?;
        let c:ObliviousDoHConfigContents=configs.into_iter().next().ok_or(())?.into();
        *cache=Some((Instant::now(),c.clone()));Ok(c)
    }
    async fn exchange(&self,wire:&[u8])->Result<Bytes>{
        if !self.oblivious{
            let r=self.client.post(DOH).header("Content-Type",DNS).header("Accept",DNS)
                .body(wire.to_vec()).send().await.map_err(|_|())?;
            return Self::body(r,Some(DNS)).await
        }
        let c=self.config().await?;
        let q=ObliviousDoHMessagePlaintext::new(wire,(128-(wire.len()+4)%128)%128);
        let (enc,secret)={let mut rng=rand::rng();encrypt_query(&q,&c,&mut rng).map_err(|_|())?};
        let body=compose(&enc).map_err(|_|())?.to_vec();
        let result=async{
            let r=self.client.post(RELAY).header("Content-Type",ODOH).header("Accept",ODOH)
                .body(body).send().await.map_err(|_|())?;
            let mut b=Self::body(r,Some(ODOH)).await?;
            let response:ObliviousDoHMessage=parse(&mut b).map_err(|_|())?;
            if !b.is_empty(){return Err(())}
            Ok(decrypt_response(&q,&response,secret).map_err(|_|())?.into_msg())
        }.await;
        if result.is_err(){*self.config.lock().await=None}
        result // deliberately no downgrade
    }
    async fn lookup(&self,mut name:Name,kind:RecordType)->Result<Vec<IpAddr>>{
        for _ in 0..8{
            let q=Query::query(name.clone(),kind);
            let mut m=Message::new();m.set_id(0).set_recursion_desired(true).add_query(q.clone());
            let wire=m.to_vec().map_err(|_|())?;
            let response=self.exchange(&wire).await?;
            let r=Message::from_vec(&response).map_err(|_|())?;
            if r.id()!=0||r.message_type()!=MessageType::Response||r.truncated()||
                r.response_code()!=ResponseCode::NoError||r.queries()!=&[q]{return Err(())}
            let original=name.clone();
            for _ in 0..8{
                let mut ips=Vec::new();let mut alias=None;
                for record in r.answers().iter().filter(|r|r.name()==&name){
                    match record.data(){
                        Some(RData::A(a)) if kind==RecordType::A=>ips.push(IpAddr::V4(a.0)),
                        Some(RData::AAAA(a)) if kind==RecordType::AAAA=>ips.push(IpAddr::V6(a.0)),
                        Some(RData::CNAME(c))=>alias=Some(c.0.clone()),_=>{}
                    }
                }
                if !ips.is_empty(){ips.retain(public_ip);ips.sort_unstable();ips.dedup();ips.truncate(8);return Ok(ips)}
                match alias{Some(next) if next!=name=>name=next,_=>break}
            }
            if name==original{return Ok(vec![])}
        }
        Err(())
    }
    async fn addresses(&self,host:&str)->Result<Vec<IpAddr>>{
        if let Ok(ip)=host.parse::<IpAddr>(){return if public_ip(&ip){Ok(vec![ip])}else{Err(())}}
        let host=host.trim_end_matches('.');
        if host.len()>253||!host.is_ascii()||!host.split('.').all(|s|!s.is_empty()&&s.len()<=63&&
            !s.starts_with('-')&&!s.ends_with('-')&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-')){return Err(())}
        let name=Name::from_ascii(format!("{host}.")).map_err(|_|())?;
        let (a,b)=tokio::join!(self.lookup(name.clone(),RecordType::A),self.lookup(name,RecordType::AAAA));
        let a=a.unwrap_or_default();let b=b.unwrap_or_default();let mut out=Vec::new();
        for i in 0..a.len().max(b.len()){if let Some(ip)=a.get(i){out.push(*ip)}if let Some(ip)=b.get(i){out.push(*ip)}}
        if out.is_empty(){Err(())}else{Ok(out)}
    }
}
fn public_ip(ip:&IpAddr)->bool{
    match ip{
        IpAddr::V4(v)=>{let [a,b,c,_]=v.octets();!(a==0||a==10||a==127||a>=224||
            (a==100&&(64..=127).contains(&b))||(a==169&&b==254)||(a==172&&(16..=31).contains(&b))||
            (a==192&&(b==168||(b==0&&(c==0||c==2))))||(a==198&&(b==18||b==19||(b==51&&c==100)))||
            (a==203&&b==0&&c==113))},
        IpAddr::V6(v)=>{let s=v.segments();(s[0]&0xe000)==0x2000&&s[0]!=0x2002&&
            !(s[0]==0x2001&&(s[1]==0||s[1]==0xdb8))}
    }
}
fn authority_host(authority:&str)->Result<&str>{
    let host=authority.strip_suffix(":443").ok_or(())?;
    if let Some(v6)=host.strip_prefix('[').and_then(|s|s.strip_suffix(']')){
        v6.parse::<std::net::Ipv6Addr>().map_err(|_|())?;return Ok(v6)
    }
    if host.is_empty()||host.contains(':')||host.contains('/')||host.contains('@'){Err(())}else{Ok(host)}
}
async fn header(s:&mut TcpStream)->Result<Vec<u8>>{
    let mut h=Vec::with_capacity(512);
    while h.len()<8192{h.push(s.read_u8().await.map_err(|_|())?);if h.ends_with(b"\r\n\r\n"){return Ok(h)}}
    Err(())
}
async fn reply(s:&mut TcpStream,b:&[u8])->Result<()>{
    timeout(Duration::from_secs(3),s.write_all(b)).await.map_err(|_|())?.map_err(|_|())
}
async fn serve(mut s:TcpStream,r:Arc<Resolver>,auth:Arc<String>)->Result<()>{
    let h=timeout(Duration::from_secs(5),header(&mut s)).await.map_err(|_|())??;
    let text=std::str::from_utf8(&h).map_err(|_|())?;let mut lines=text.split("\r\n");
    let mut req=lines.next().ok_or(())?.split_ascii_whitespace();
    let method=req.next().ok_or(())?;let authority=req.next().ok_or(())?;let version=req.next().ok_or(())?;
    if method!="CONNECT"||!matches!(version,"HTTP/1.1"|"HTTP/1.0")||req.next().is_some(){return Err(())}
    if !lines.filter_map(|l|l.split_once(':')).any(|(k,v)|k.eq_ignore_ascii_case("Proxy-Authorization")&&v.trim()==auth.as_str()){
        return reply(&mut s,b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"TeleDrive\"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await
    }
    let result=timeout(Duration::from_secs(25),async{
        for ip in r.addresses(authority_host(authority)?).await?{
            if let Ok(Ok(remote))=timeout(Duration::from_secs(4),TcpStream::connect(SocketAddr::new(ip,443))).await{return Ok(remote)}
        }
        Err(())
    }).await;
    let mut remote=match result{Ok(Ok(remote))=>remote,_=>return reply(&mut s,b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await};
    reply(&mut s,b"HTTP/1.1 200 Connection Established\r\n\r\n").await?;
    let _=tokio::io::copy_bidirectional(&mut s,&mut remote).await;Ok(())
}
/// Native caller provides a writable 49-byte password buffer.
#[no_mangle]
pub unsafe extern "C" fn td_browser_dns_start(mode:u32,password:*mut u8,capacity:usize)->u16{
    if !matches!(mode,1|2)||password.is_null()||capacity<49{return 0}
    let mut random=[0u8;24];if getrandom::fill(&mut random).is_err(){return 0}
    let secret=random.iter().map(|b|format!("{b:02x}")).collect::<Vec<_>>().join("");
    let auth=Arc::new(format!("Basic {}",STANDARD.encode(format!("teledrive:{secret}"))));
    let Ok(listener)=std::net::TcpListener::bind(("127.0.0.1",0))else{return 0};
    let Ok(address)=listener.local_addr()else{return 0};
    if listener.set_nonblocking(true).is_err(){return 0}
    let (stop,mut stopped)=oneshot::channel();let (ready,started)=std::sync::mpsc::sync_channel(1);
    let spawned=std::thread::Builder::new().name("td-browser-dns".into()).spawn(move||{
        let Ok(rt)=tokio::runtime::Builder::new_current_thread().enable_all().build()else{return};
        rt.block_on(async move{
            let Ok(listener)=TcpListener::from_std(listener)else{return};
            let Ok(resolver)=Resolver::new(mode==2)else{return};
            let resolver=Arc::new(resolver);let limit=Arc::new(Semaphore::new(128));
            if ready.send(()).is_err(){return}
            loop{tokio::select!{
                _=&mut stopped=>break,
                result=listener.accept()=>{
                    let Ok((stream,_))=result else{break};
                    if let Ok(permit)=limit.clone().try_acquire_owned(){
                        let r=resolver.clone();let a=auth.clone();
                        tokio::spawn(async move{let _permit=permit;let _=serve(stream,r,a).await;});
                    }
                }
            }}
        });
    });
    if spawned.is_err()||started.recv_timeout(Duration::from_secs(2)).is_err(){return 0}
    let Ok(mut server)=SERVER.lock()else{return 0};
    *server=Some(stop);
    unsafe{std::ptr::copy_nonoverlapping(secret.as_ptr(),password,48);*password.add(48)=0;}
    address.port()
}
#[no_mangle]
pub extern "C" fn td_browser_dns_stop(){if let Ok(mut s)=SERVER.lock(){*s=None}}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn authority(){assert_eq!(authority_host("reddit.com:443"),Ok("reddit.com"));assert_eq!(authority_host("[2606:4700::1111]:443"),Ok("2606:4700::1111"));for bad in ["host:80","host:8443","foo@bar:443","::1:443"]{assert!(authority_host(bad).is_err())}}
    #[test]fn address_filter(){for bad in ["127.0.0.1","192.168.1.1","100.64.0.1","::1","::ffff:127.0.0.1","fc00::1","fe80::1","2001:db8::1"]{assert!(!public_ip(&bad.parse().unwrap()))}assert!(public_ip(&"1.1.1.1".parse().unwrap()));}
}
