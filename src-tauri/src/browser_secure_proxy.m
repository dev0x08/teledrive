#import "browser_secure_proxy.h"
#import "browser_tls_first_flight.h"
#import <Network/Network.h>
#import <Availability.h>

#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
// Small bounded relay. No TLS interception, no request logging, no system VPN.
@interface TDSecureTunnel : NSObject
@property(nonatomic,strong) nw_connection_t client;
@property(nonatomic,strong) nw_connection_t upstream;
@property(nonatomic,strong) NSMutableData *header;
@property(nonatomic,strong) NSMutableData *firstFlight;
@property(nonatomic,assign) BOOL firstFlightDone;
@property(nonatomic,copy) NSString *authorization;
@property(nonatomic,copy) void (^onClose)(void);
@property(nonatomic,assign) BOOL closed;
@property(nonatomic,assign) BOOL established;
@property(nonatomic,assign) BOOL started;
- (void)start;
- (void)close;
- (void)receiveHeader;
- (void)reject:(NSString *)response;
- (void)connectHost:(NSString *)host early:(NSData *)early;
- (void)pump:(nw_connection_t)source to:(nw_connection_t)destination;
- (void)readFirstFlight:(NSData *)early;
- (void)receiveFirstFlight;
- (void)processFirstFlight;
- (void)writeFirstFlight:(NSData *)data;
@end

static dispatch_data_t TDProxyData(NSData *data) {
    return dispatch_data_create(data.bytes,data.length,dispatch_get_main_queue(),^{(void)data;});
}
static NSString *TDProxyHost(NSString *authority) {
    // Browser HTTPS only; no local port forwarding or raw IP targets.
    if(![authority hasSuffix:@":443"]||authority.length>257)return nil;
    NSString *host=[[authority substringToIndex:authority.length-4] lowercaseString];
    if(![host containsString:@"."]||[host hasSuffix:@".local"]||[host hasSuffix:@".localhost"]||[host hasSuffix:@".internal"]||[host hasSuffix:@".lan"]||[host hasSuffix:@".home.arpa"])return nil;
    NSArray *labels=[host componentsSeparatedByString:@"."];
    NSCharacterSet *nonLabel=[[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyz0123456789-"] invertedSet];
    for(NSString *label in labels)if(!label.length||label.length>63||[label hasPrefix:@"-"]||[label hasSuffix:@"-"]||[label rangeOfCharacterFromSet:nonLabel].location!=NSNotFound)return nil;
    if([labels.lastObject rangeOfCharacterFromSet:[NSCharacterSet letterCharacterSet]].location==NSNotFound)return nil;
    return host;
}

@implementation TDSecureTunnel
- (void)close {
    if(self.closed)return;
    self.closed=YES;
    if(self.client){nw_connection_set_state_changed_handler(self.client,nil);nw_connection_cancel(self.client);self.client=nil;}
    if(self.upstream){nw_connection_set_state_changed_handler(self.upstream,nil);nw_connection_cancel(self.upstream);self.upstream=nil;}
    self.header=nil;self.firstFlight=nil;self.authorization=nil;
    void (^callback)(void)=self.onClose;self.onClose=nil;if(callback)callback();
}
- (void)reject:(NSString *)response {
    if(self.closed)return;
    __weak typeof(self) weakSelf=self;
    nw_connection_send(self.client,TDProxyData([response dataUsingEncoding:NSASCIIStringEncoding]),NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT,true,^(nw_error_t error){(void)error;[weakSelf close];});
}
- (void)start {
    self.header=[NSMutableData data];
    __weak typeof(self) weakSelf=self;
    nw_connection_set_queue(self.client,dispatch_get_main_queue());
    nw_connection_set_state_changed_handler(self.client,^(nw_connection_state_t state,nw_error_t error){
        (void)error;TDSecureTunnel *o=weakSelf;if(!o||o.closed)return;
        if(state==nw_connection_state_ready&&!o.started){o.started=YES;[o receiveHeader];}
        else if(state==nw_connection_state_failed||state==nw_connection_state_cancelled)[o close];
    });
    nw_connection_start(self.client);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,20*NSEC_PER_SEC),dispatch_get_main_queue(),^{TDSecureTunnel *o=weakSelf;if(o&&!o.established)[o close];});
}
- (void)receiveHeader {
    if(self.closed)return;
    __weak typeof(self) weakSelf=self;
    nw_connection_receive(self.client,1,16384,^(dispatch_data_t content,nw_content_context_t context,bool complete,nw_error_t error){
        (void)context;TDSecureTunnel *o=weakSelf;if(!o||o.closed)return;
        if(error||complete||!content){[o close];return;}
        dispatch_data_apply(content,^bool(dispatch_data_t region,size_t offset,const void *buffer,size_t size){(void)region;(void)offset;[o.header appendBytes:buffer length:size];return true;});
        NSData *separator=[@"\r\n\r\n" dataUsingEncoding:NSASCIIStringEncoding];
        NSRange end=[o.header rangeOfData:separator options:0 range:NSMakeRange(0,o.header.length)];
        if(end.location==NSNotFound){if(o.header.length>=16384)[o close];else [o receiveHeader];return;}
        NSUInteger length=NSMaxRange(end);if(length>16384){[o close];return;}
        NSString *head=[[NSString alloc] initWithData:[o.header subdataWithRange:NSMakeRange(0,end.location)] encoding:NSASCIIStringEncoding];
        NSArray *lines=[head componentsSeparatedByString:@"\r\n"];
        NSArray *first=[lines.firstObject componentsSeparatedByString:@" "];
        if(first.count!=3||![first[0] isEqual:@"CONNECT"]||![@[@"HTTP/1.1",@"HTTP/1.0"] containsObject:first[2]]){[o reject:@"HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"];return;}
        NSString *host=TDProxyHost(first[1]);if(!host){[o close];return;}
        NSUInteger authCount=0;BOOL validAuth=NO;
        for(NSUInteger i=1;i<lines.count;i++){
            NSString *line=lines[i];NSRange colon=[line rangeOfString:@":"];
            if(colon.location==NSNotFound){[o close];return;}
            if([[[line substringToIndex:colon.location] lowercaseString] isEqual:@"proxy-authorization"]){
                authCount++;NSString *value=[[line substringFromIndex:NSMaxRange(colon)] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];validAuth=[value isEqual:o.authorization];
            }
        }
        if(authCount!=1||!validAuth){[o reject:@"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"TeleDrive\"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"];return;}
        NSData *early=[o.header subdataWithRange:NSMakeRange(length,o.header.length-length)];o.header=nil;
        [o connectHost:host early:early];
    });
}
- (void)connectHost:(NSString *)host early:(NSData *)early {
    if(self.closed)return;
    if(@available(iOS 17.0,*)){
        nw_parameters_t parameters=nw_parameters_create_secure_tcp(NW_PARAMETERS_DISABLE_PROTOCOL,NW_PARAMETERS_DEFAULT_CONFIGURATION);
        nw_privacy_context_t privacy=nw_privacy_context_create("TeleDrive Secure DNS");
        nw_resolver_config_t resolver=nw_resolver_config_create_https(nw_endpoint_create_url("https://cloudflare-dns.com/dns-query"));
        if(!privacy||!resolver){[self close];return;}
        nw_resolver_config_add_server_address(resolver,nw_endpoint_create_host("1.1.1.1","443"));
        nw_resolver_config_add_server_address(resolver,nw_endpoint_create_host("1.0.0.1","443"));
        nw_privacy_context_require_encrypted_name_resolution(privacy,true,resolver);
        nw_parameters_set_privacy_context(parameters,privacy);
        self.upstream=nw_connection_create(nw_endpoint_create_host(host.UTF8String,"443"),parameters);
        if(!self.upstream){[self close];return;}
        __weak typeof(self) weakSelf=self;
        nw_connection_set_queue(self.upstream,dispatch_get_main_queue());
        nw_connection_set_state_changed_handler(self.upstream,^(nw_connection_state_t state,nw_error_t error){
            (void)error;TDSecureTunnel *o=weakSelf;if(!o||o.closed)return;
            if(state==nw_connection_state_ready&&!o.established){
                o.established=YES;
                nw_connection_send(o.client,TDProxyData([@"HTTP/1.1 200 Connection Established\r\n\r\n" dataUsingEncoding:NSASCIIStringEncoding]),NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT,false,^(nw_error_t sendError){
                    TDSecureTunnel *p=weakSelf;if(!p||p.closed)return;if(sendError){[p close];return;}
                    [p pump:p.upstream to:p.client];
                    [p readFirstFlight:early];
                });
            }else if(state==nw_connection_state_failed||state==nw_connection_state_cancelled)[o close];
        });
        nw_connection_start(self.upstream);
    }else [self close];
}
- (void)readFirstFlight:(NSData *)early {
    if(self.closed)return;
    self.firstFlight=[early mutableCopy]?:[NSMutableData data];
    __weak typeof(self) weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC),dispatch_get_main_queue(),^{TDSecureTunnel *o=weakSelf;if(o&&!o.firstFlightDone)[o close];});
    [self processFirstFlight];
}
- (void)processFirstFlight {
    if(self.closed||self.firstFlightDone)return;
    NSData *data=self.firstFlight;size_t record=0,split=0;
    int decision=td_tls_first_flight(data.bytes,data.length,&record,&split);
    if(decision==0){[self receiveFirstFlight];return;}
    if(decision!=2){[self writeFirstFlight:data];return;}
    // Preserve handshake payload and record version. Only split the initial
    // unencrypted handshake record; preserve all subsequent bytes verbatim.
    const uint8_t *bytes=data.bytes;
    size_t left=split-5,right=record-split;
    uint8_t h1[5]={bytes[0],bytes[1],bytes[2],(uint8_t)(left>>8),(uint8_t)left};
    uint8_t h2[5]={bytes[0],bytes[1],bytes[2],(uint8_t)(right>>8),(uint8_t)right};
    NSMutableData *output=[NSMutableData dataWithCapacity:data.length+5];
    [output appendBytes:h1 length:5];[output appendBytes:bytes+5 length:left];
    [output appendBytes:h2 length:5];[output appendBytes:bytes+split length:right];
    if(data.length>record)[output appendBytes:bytes+record length:data.length-record];
    [self writeFirstFlight:output];
}
- (void)receiveFirstFlight {
    if(self.closed||self.firstFlightDone)return;
    // Read at most one TLS record. Already pipelined bytes are retained above.
    NSUInteger remaining=16389-self.firstFlight.length;
    if(!remaining){[self writeFirstFlight:self.firstFlight];return;}
    __weak typeof(self) weakSelf=self;
    nw_connection_receive(self.client,1,(uint32_t)remaining,^(dispatch_data_t content,nw_content_context_t context,bool complete,nw_error_t error){
        (void)context;TDSecureTunnel *o=weakSelf;if(!o||o.closed||o.firstFlightDone)return;
        if(error||complete||!content||!dispatch_data_get_size(content)){[o close];return;}
        dispatch_data_apply(content,^bool(dispatch_data_t region,size_t offset,const void *buffer,size_t size){(void)region;(void)offset;[o.firstFlight appendBytes:buffer length:size];return true;});
        [o processFirstFlight];
    });
}
- (void)writeFirstFlight:(NSData *)data {
    if(self.closed||self.firstFlightDone)return;
    self.firstFlightDone=YES;self.firstFlight=nil;
    __weak typeof(self) weakSelf=self;
    nw_connection_send(self.upstream,TDProxyData(data),NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT,false,^(nw_error_t error){
        TDSecureTunnel *o=weakSelf;if(!o||o.closed)return;
        if(error)[o close];else [o pump:o.client to:o.upstream];
    });
}
- (void)pump:(nw_connection_t)source to:(nw_connection_t)destination {
    if(self.closed||!source||!destination)return;
    __weak typeof(self) weakSelf=self;
    nw_connection_receive(source,1,65536,^(dispatch_data_t content,nw_content_context_t context,bool complete,nw_error_t error){
        (void)context;TDSecureTunnel *o=weakSelf;if(!o||o.closed)return;
        if(error){[o close];return;}
        if(!content||!dispatch_data_get_size(content)){[o close];return;}
        // Backpressure: only one pending write per direction. Subsequent TLS bytes are untouched.
        nw_connection_send(destination,content,NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT,false,^(nw_error_t sendError){
            TDSecureTunnel *p=weakSelf;if(!p||p.closed)return;
            if(sendError||complete)[p close];else [p pump:source to:destination];
        });
    });
}
@end
#endif

@interface TDSecureBrowserProxy ()
@property(nonatomic,readwrite) BOOL ready;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
@property(nonatomic,strong) nw_listener_t listener;
@property(nonatomic,strong) NSMutableSet<TDSecureTunnel *> *tunnels;
@property(nonatomic,copy) NSString *password;
#endif
@property(nonatomic,assign) NSUInteger generation;
@property(nonatomic,copy) void (^completion)(NSArray *,NSString *);
- (void)fail:(NSString *)reason;
@end
@implementation TDSecureBrowserProxy
- (void)startWithCompletion:(void (^)(NSArray *,NSString *))completion {
    [self stop];self.completion=completion;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(@available(iOS 17.0,*)){
        NSUInteger token=++self.generation;
        self.tunnels=[NSMutableSet set];self.password=NSUUID.UUID.UUIDString;
        nw_parameters_t params=nw_parameters_create_secure_tcp(NW_PARAMETERS_DISABLE_PROTOCOL,NW_PARAMETERS_DEFAULT_CONFIGURATION);
        nw_parameters_set_local_endpoint(params,nw_endpoint_create_host("127.0.0.1","0"));
        self.listener=nw_listener_create(params);
        if(!self.listener){[self fail:@"listener"];return;}
        __weak typeof(self) weakSelf=self;
        nw_listener_set_queue(self.listener,dispatch_get_main_queue());
        nw_listener_set_new_connection_handler(self.listener,^(nw_connection_t connection){
            TDSecureBrowserProxy *o=weakSelf;
            if(!o||o.generation!=token||!o.ready||o.tunnels.count>=48){nw_connection_cancel(connection);return;}
            TDSecureTunnel *t=[TDSecureTunnel new];t.client=connection;
            NSString *credentials=[@"teledrive:" stringByAppendingString:o.password];
            t.authorization=[@"Basic " stringByAppendingString:[[credentials dataUsingEncoding:NSUTF8StringEncoding] base64EncodedStringWithOptions:0]];
            __weak TDSecureTunnel *weakTunnel=t;
            t.onClose=^{TDSecureBrowserProxy *p=weakSelf;TDSecureTunnel *closed=weakTunnel;if(closed)[p.tunnels removeObject:closed];};
            [o.tunnels addObject:t];[t start];
        });
        nw_listener_set_state_changed_handler(self.listener,^(nw_listener_state_t state,nw_error_t error){
            (void)error;TDSecureBrowserProxy *o=weakSelf;if(!o||o.generation!=token)return;
            if(state==nw_listener_state_ready&&!o.ready){
                uint16_t port=nw_listener_get_port(o.listener);if(!port){[o fail:@"port"];return;}
                NSString *number=[NSString stringWithFormat:@"%u",(unsigned)port];
                nw_proxy_config_t proxy=nw_proxy_config_create_http_connect(nw_endpoint_create_host("127.0.0.1",number.UTF8String),nil);
                if(!proxy){[o fail:@"configuration"];return;}
                nw_proxy_config_set_username_and_password(proxy,"teledrive",o.password.UTF8String);
                nw_proxy_config_set_failover_allowed(proxy,false);
                o.ready=YES;void (^cb)(NSArray *,NSString *)=o.completion;o.completion=nil;if(cb)cb(@[proxy],nil);
            }else if(state==nw_listener_state_failed||state==nw_listener_state_cancelled)[o fail:@"listener"];
        });
        nw_listener_start(self.listener);
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,8*NSEC_PER_SEC),dispatch_get_main_queue(),^{TDSecureBrowserProxy *o=weakSelf;if(o&&o.generation==token&&!o.ready)[o fail:@"timeout"];});
        return;
    }
#endif
    [self fail:@"unsupported"];
}
- (void)fail:(NSString *)reason {
    void (^cb)(NSArray *,NSString *)=self.completion;[self stop];if(cb)cb(nil,reason);
}
- (void)stop {
    self.generation++;self.ready=NO;self.completion=nil;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(self.listener){nw_listener_set_state_changed_handler(self.listener,nil);nw_listener_cancel(self.listener);self.listener=nil;}
    for(TDSecureTunnel *t in [self.tunnels.allObjects copy])[t close];
    [self.tunnels removeAllObjects];self.tunnels=nil;self.password=nil;
#endif
}
- (void)dealloc {[self stop];}
@end
